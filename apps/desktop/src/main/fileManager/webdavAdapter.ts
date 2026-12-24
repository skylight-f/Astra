import { request, type RequestOptions } from 'node:https';
import type { IncomingMessage } from 'node:http';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { SaxesParser } from 'saxes';
import type { FileManagerEntry, FileManagerListing, FileManagerLocation } from '@astra/shared';
import { requireIdentity, throwIfAborted, validateLocation, validateResourceName, type FileManagerAdapter, type FileManagerWriteInput } from './adapter.js';

type Config = { endpoint: string; username: string; password: string; certificatePem?: string };
type DavMethod = 'PROPFIND' | 'GET' | 'PUT' | 'MKCOL' | 'MOVE' | 'DELETE';
const maxXmlBytes = 12 * 1024 * 1024;
const maxChildren = 5000;
const davNamespace = 'DAV:';
const xmlBody = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getlastmodified/><d:getetag/></d:prop></d:propfind>';

function pathSegments(path: string): string[] {
  if (path === '/') return [];
  if (!path.startsWith('/')) throw new Error('WebDAV 路径无效。');
  const parts = path.slice(1).replace(/\/$/u, '').split('/');
  return parts.map((part) => {
    let decoded: string;
    try {
      decoded = decodeURIComponent(part);
    } catch {
      throw new Error('WebDAV 路径编码无效。');
    }
    return validateResourceName(decoded);
  });
}
function splitLocation(location: FileManagerLocation): string[] {
  const value = validateLocation(location);
  if (value.container) throw new Error('WebDAV 来源不支持独立容器。');
  if (!value.path) return [];
  return value.path.split('/').map(validateResourceName);
}
function hasControl(value: string, includeSpace = false) {
  return Array.from(value).some((character) => {
    const code = character.codePointAt(0)!;
    return code < 32 || code === 127 || (includeSpace && code === 32);
  });
}
function rawPath(url: string): string {
  // URL 构造器会规范化点路径，校验原始字符串后方可使用 URL。
  const match = /^https:\/\/[^/?#]+(\/[^?#]*)?$/iu.exec(url);
  if (!match || url.includes('\\') || hasControl(url, true)) throw new Error('WebDAV 需要无查询参数、片段或账号的 HTTPS 地址。');
  return match[1] || '/';
}
function endpointUrl(raw: string) {
  const baseParts = pathSegments(rawPath(raw));
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('WebDAV HTTPS 地址无效。');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !url.hostname) throw new Error('WebDAV 需要最终 HTTPS 地址，账号请单独配置。');
  const basePath = '/' + baseParts.map(encodeURIComponent).join('/') + (baseParts.length ? '/' : '');
  url.pathname = basePath;
  return { url, baseParts };
}
function strongEtag(value: string | undefined): string | null {
  return value && value.length <= 1024 && /^"[\x21\x23-\x7e\x80-\xff]*"$/u.test(value) ? value : null;
}
function contentSize(value: string | string[] | undefined): number | null {
  if (typeof value !== 'string' || !/^\d+$/u.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}
function safeError(status?: number): Error {
  const specific: Record<number, string> = {
    401: 'WebDAV 认证失败，请检查账号和密码。',
    403: 'WebDAV 权限不足。',
    404: 'WebDAV 资源不存在，请刷新。',
    405: 'WebDAV 服务不支持此操作。',
    409: 'WebDAV 父目录不存在或目标状态已变化，请刷新。',
    412: 'WebDAV 目标已存在或源版本已变化，未请求覆盖。',
    423: 'WebDAV 资源已锁定。',
    429: 'WebDAV 服务请求过多，请稍后重试。',
    507: 'WebDAV 存储空间不足。',
  };
  return new Error(
    status && status >= 300 && status < 400 ? 'WebDAV 地址返回重定向。请直接配置最终 HTTPS 地址。' : (specific[status ?? 0] ?? (status ? `WebDAV 服务请求失败（HTTP ${status}）。` : 'WebDAV 请求失败，请检查连接、TLS 证书与服务器状态。')),
  );
}
function status200(text: string) {
  return /^HTTP\/\d(?:\.\d)?\s+200(?:\s|$)/u.test(text.trim());
}

type DavProps = { collection?: boolean; resourceType?: boolean; unsupportedType?: boolean; size?: string; modified?: string; etag?: string };
type DavResponse = { href?: string; status?: string; props: DavProps; goodPropstat: boolean };
/** 有界流式解析，只处理 DAV 命名空间和响应/propstat/prop 的标准层级。 */
async function parseDav(res: IncomingMessage, signal: AbortSignal): Promise<DavResponse[]> {
  const results: DavResponse[] = [];
  const tags: string[] = [];
  let response: DavResponse | null = null;
  let propstat: { status?: string; props: DavProps } | null = null;
  let active: { depth: number; name: string; value: string; target: 'response' | 'propstat' | 'props' } | null = null;
  let bytes = 0;
  let rooted = false;
  const invalid = () => new Error('WebDAV 目录响应不符合受支持的 DAV XML 格式。');
  const parser = new SaxesParser({ xmlns: true });
  parser.on('doctype', () => {
    throw invalid();
  });
  parser.on('error', () => {
    throw invalid();
  });
  parser.on('opentag', (tag) => {
    tags.push(tag.uri === davNamespace ? tag.local : '');
    const depth = tags.length;
    if (depth > 32) throw invalid();
    const path = tags.join('/');
    if (depth === 1) {
      if (path !== 'multistatus' || rooted) throw invalid();
      rooted = true;
    } else if (path === 'multistatus/response') {
      if (response || results.length >= maxChildren + 1) throw new Error('WebDAV 目录条目过多，标准 WebDAV 不支持可靠分页；请缩小目录范围。');
      response = { props: {}, goodPropstat: false };
    } else if (path === 'multistatus/response/propstat' && response) {
      propstat = { props: {} };
    } else if (response && (path === 'multistatus/response/href' || path === 'multistatus/response/status')) {
      active = { depth, name: tag.local, value: '', target: 'response' };
    } else if (propstat && path === 'multistatus/response/propstat/status') {
      active = { depth, name: 'status', value: '', target: 'propstat' };
    } else if (propstat && path === 'multistatus/response/propstat/prop/resourcetype') {
      propstat.props.resourceType = true;
      propstat.props.collection = false;
    } else if (propstat && path === 'multistatus/response/propstat/prop/resourcetype/collection') {
      propstat.props.collection = true;
    } else if (propstat && path.startsWith('multistatus/response/propstat/prop/resourcetype/')) {
      propstat.props.unsupportedType = true;
    } else if (propstat && /^multistatus\/response\/propstat\/prop\/(getcontentlength|getlastmodified|getetag)$/u.test(path)) {
      active = { depth, name: tag.local, value: '', target: 'props' };
    } else if (active && depth > active.depth) throw invalid();
  });
  const append = (value: string) => {
    if (!active) return;
    active.value += value;
    if (active.value.length > 8192) throw invalid();
  };
  parser.on('text', append);
  parser.on('cdata', append);
  parser.on('closetag', () => {
    const path = tags.join('/');
    if (active && active.depth === tags.length) {
      const { target, name, value } = active;
      const trimmed = value.trim();
      if (target === 'response' && response && (name === 'href' || name === 'status')) {
        if (response[name] !== undefined) throw invalid();
        response[name] = trimmed;
      } else if (target === 'propstat' && propstat) {
        if (propstat.status !== undefined) throw invalid();
        propstat.status = trimmed;
      } else if (propstat) {
        const key = name === 'getetag' ? 'etag' : name === 'getcontentlength' ? 'size' : 'modified';
        if (propstat.props[key] !== undefined) throw invalid();
        propstat.props[key] = trimmed;
      }
      active = null;
    }
    if (path === 'multistatus/response/propstat' && response && propstat) {
      if (propstat.status && status200(propstat.status)) {
        for (const [key, value] of Object.entries(propstat.props)) {
          const old = response.props[key as keyof DavProps];
          if (old !== undefined && old !== value) throw invalid();
        }
        Object.assign(response.props, propstat.props);
        response.goodPropstat = true;
      }
      propstat = null;
    } else if (path === 'multistatus/response' && response) {
      if (!response.href) throw invalid();
      results.push(response);
      response = null;
    }
    tags.pop();
  });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  try {
    for await (const chunk of res) {
      throwIfAborted(signal);
      bytes += Buffer.byteLength(chunk);
      if (bytes > maxXmlBytes) throw new Error('WebDAV 目录响应过大；请缩小目录范围。');
      parser.write(decoder.decode(chunk, { stream: true }));
    }
    parser.write(decoder.decode()).close();
    if (!rooted || tags.length) throw invalid();
    return results;
  } catch (error) {
    res.destroy();
    throwIfAborted(signal);
    if (error instanceof Error && error.message.startsWith('WebDAV 目录')) throw error;
    throw invalid();
  }
}

export function createWebDavFileManagerAdapter(config: Config): FileManagerAdapter {
  const { url: base, baseParts } = endpointUrl(config.endpoint);
  if (typeof config.username !== 'string' || typeof config.password !== 'string' || config.username.includes(':') || hasControl(config.username + config.password)) throw new Error('WebDAV 账号或密码格式无效。');
  if (config.certificatePem !== undefined && (typeof config.certificatePem !== 'string' || config.certificatePem.length > 128 * 1024 || !/^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----\s*$/u.test(config.certificatePem)))
    throw new Error('WebDAV 自定义证书必须为 PEM 格式的受信 CA 证书。');
  const auth = 'Basic ' + Buffer.from(config.username + ':' + config.password, 'utf8').toString('base64');
  const pathFor = (parts: string[], directory: boolean) => '/' + [...baseParts, ...parts].map(encodeURIComponent).join('/') + (directory && (baseParts.length || parts.length) ? '/' : '');
  function locationUrl(location: FileManagerLocation, directory = false) {
    const parts = splitLocation(location);
    const result = new URL(base);
    result.pathname = pathFor(parts, directory || !parts.length);
    return result;
  }
  function hrefLocation(href: string): string[] {
    let pathname: string;
    if (href.startsWith('/') && !href.startsWith('//')) {
      if (/[?#\\]/u.test(href) || hasControl(href, true)) throw new Error('WebDAV 目录包含无效资源地址。');
      pathname = href;
    } else {
      pathname = rawPath(href);
      const parsed = endpointUrl(href).url;
      if (parsed.origin !== base.origin) throw new Error('WebDAV 目录包含跨来源资源地址，已拒绝。');
    }
    const parts = pathSegments(pathname);
    if (baseParts.some((part, index) => parts[index] !== part)) throw new Error('WebDAV 目录包含授权根之外的资源地址，已拒绝。');
    return parts.slice(baseParts.length);
  }
  function send(method: DavMethod, target: URL, signal: AbortSignal, headers: RequestOptions['headers'] = {}, body?: string | FileManagerWriteInput): Promise<IncomingMessage> {
    throwIfAborted(signal);
    if (target.origin !== base.origin) throw new Error('WebDAV 请求目标不属于配置来源。');
    return new Promise((resolve, reject) => {
      let req: ReturnType<typeof request>;
      let settled = false;
      let outgoing: Promise<void> | undefined;
      const failure = () => {
        if (!settled) {
          settled = true;
          reject(signal.aborted ? new Error('操作已取消。') : safeError());
        }
      };
      try {
        req = request(target, { method, headers: { Authorization: auth, ...headers }, signal, rejectUnauthorized: true, ...(config.certificatePem ? { ca: config.certificatePem } : {}) }, (res) => {
          res.on('error', () => {
            /* 调用方流式读取时接收错误，避免未消费响应触发进程异常。 */
          });
          res.setTimeout(30_000, () => res.destroy());
          if (settled) {
            res.destroy();
            return;
          }
          if (typeof body === 'object' && (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300) {
            void (outgoing ?? Promise.resolve()).then(
              () => {
                if (settled) res.destroy();
                else {
                  settled = true;
                  resolve(res);
                }
              },
              () => {
                res.destroy();
                failure();
              },
            );
          } else {
            settled = true;
            resolve(res);
          }
        });
        req.on('error', failure);
        req.setTimeout(30_000, () => req.destroy());
        if (typeof body === 'string') req.end(body);
        else if (body) {
          let actual = 0;
          const count = new Transform({
            transform(chunk, _encoding, cb) {
              actual += Buffer.byteLength(chunk);
              if (actual > body.size) {
                cb(new Error('文件大小发生变化。'));
                return;
              }
              cb(null, chunk);
            },
            flush(cb) {
              cb(actual === body.size ? undefined : new Error('文件大小发生变化。'));
            },
          });
          outgoing = pipeline(body.stream, count, req, { signal });
          void outgoing.catch(failure);
        } else req.end();
      } catch {
        failure();
      }
    });
  }
  async function verifyStatus(res: IncomingMessage, expected: number[]) {
    if (!expected.includes(res.statusCode ?? 0)) {
      const error = safeError(res.statusCode);
      res.destroy();
      throw error;
    }
  }
  async function list(location: FileManagerLocation, cursor: string | null, signal: AbortSignal): Promise<FileManagerListing> {
    if (cursor !== null) throw new Error('标准 WebDAV 不支持通用分页。请返回目录重新加载。');
    const parent = splitLocation(location);
    const res = await send('PROPFIND', locationUrl(location, true), signal, { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8', 'Content-Length': Buffer.byteLength(xmlBody) }, xmlBody);
    await verifyStatus(res, [207]);
    const rows = await parseDav(res, signal);
    const entries: FileManagerEntry[] = [];
    const seen = new Set<string>();
    let foundParent = false;
    let skipped = false;
    for (const row of rows) {
      const path = hrefLocation(row.href!);
      if (parent.some((part, index) => path[index] !== part) || path.length < parent.length || path.length > parent.length + 1) throw new Error('WebDAV 目录响应包含非直接子资源，已拒绝。');
      const key = path.join('/');
      if (seen.has(key)) throw new Error('WebDAV 目录响应包含重复资源，已拒绝。');
      seen.add(key);
      if (path.length === parent.length) {
        if ((row.status && !status200(row.status)) || !row.goodPropstat || row.props.collection !== true || row.props.unsupportedType) throw new Error('WebDAV 当前目录无法核验。');
        foundParent = true;
        continue;
      }
      if ((row.status && !status200(row.status)) || !row.goodPropstat || !row.props.resourceType || row.props.unsupportedType) {
        skipped = true;
        continue;
      }
      const directory = row.props.collection === true;
      const identity = strongEtag(row.props.etag);
      const parsedDate = row.props.modified ? Date.parse(row.props.modified) : NaN;
      const readable = !directory;
      const mutable = readable && Boolean(identity);
      entries.push({
        name: path.at(-1)!,
        kind: directory ? 'directory' : 'file',
        location: { container: '', path: key },
        size: directory ? null : contentSize(row.props.size),
        modifiedAt: Number.isFinite(parsedDate) ? new Date(parsedDate).toISOString() : null,
        identity,
        canRead: readable,
        canRename: mutable,
        canDelete: mutable,
        canCopy: mutable,
      });
    }
    if (!foundParent) throw new Error('WebDAV 未返回可核验的当前目录。');
    return {
      entries,
      nextCursor: null,
      canCreateDirectory: true,
      canUpload: true,
      notice:
        skipped || entries.some((entry) => entry.kind === 'file' && !entry.identity)
          ? '部分资源属性不可读取或缺少强 ETag；无强版本的文件仅读取当前内容，不可跨来源复制、移动或删除。WebDAV 不支持标准分页。'
          : 'WebDAV 不支持标准分页；目录移动及递归删除未开放。',
    };
  }
  function child(parent: FileManagerLocation, name: string): FileManagerLocation {
    return { container: '', path: [...splitLocation(parent), validateResourceName(name)].join('/') };
  }
  function fileEtag(entry: FileManagerEntry) {
    const etag = strongEtag(entry.identity ?? undefined);
    if (entry.kind !== 'file' || !splitLocation(entry.location).length || !etag) throw new Error('WebDAV 文件版本无法核验，请刷新；目录操作不支持递归修改。');
    return etag;
  }
  async function read(entry: FileManagerEntry, signal: AbortSignal) {
    if (entry.kind !== 'file' || !splitLocation(entry.location).length || !entry.canRead) throw new Error('WebDAV 当前资源不可读取。');
    const etag = strongEtag(entry.identity ?? undefined);
    if (entry.identity !== null && !etag) throw new Error('WebDAV 文件版本无效，请刷新。');
    const res = await send('GET', locationUrl(entry.location), signal, { ...(etag ? { 'If-Match': etag } : {}), 'Accept-Encoding': 'identity' });
    await verifyStatus(res, [200]);
    try {
      if (etag) requireIdentity(strongEtag(typeof res.headers.etag === 'string' ? res.headers.etag : undefined), etag);
      if (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity') throw new Error('WebDAV 返回了无法核验的内容编码。');
      const size = contentSize(res.headers['content-length']);
      if (etag && entry.size !== null && size !== null && entry.size !== size) throw new Error('WebDAV 文件大小已变化，请刷新。');
      // 响应截断、取消或长度不一致不会被当成正常流结束。
      let actual = 0;
      const expected = size ?? (etag ? entry.size : null);
      const stream = Readable.from(
        (async function* () {
          try {
            for await (const chunk of res) {
              throwIfAborted(signal);
              actual += Buffer.byteLength(chunk);
              if (expected !== null && actual > expected) throw new Error('WebDAV 文件长度已变化。');
              yield chunk;
            }
            if (expected !== null && actual !== expected) throw new Error('WebDAV 文件传输不完整。');
          } catch {
            throwIfAborted(signal);
            throw new Error('WebDAV 文件读取中断或长度不匹配。');
          } finally {
            res.destroy();
          }
        })(),
      );
      stream.on('close', () => res.destroy());
      return { stream, size: expected, ...(typeof res.headers['content-type'] === 'string' ? { contentType: res.headers['content-type'] } : {}) };
    } catch (error) {
      res.destroy();
      throw error;
    }
  }
  async function write(location: FileManagerLocation, input: FileManagerWriteInput) {
    if (!splitLocation(location).length || !Number.isSafeInteger(input.size) || input.size < 0) throw new Error('WebDAV 上传目标或大小无效。');
    const res = await send('PUT', locationUrl(location), input.signal, { 'If-None-Match': '*', 'Content-Length': input.size, 'Content-Type': 'application/octet-stream' }, input);
    if (res.statusCode === 204) {
      res.destroy();
      throw new Error('WebDAV 服务未返回排他新建确认，结果待核验。请刷新目标，不要直接重试。');
    }
    await verifyStatus(res, [201]);
    res.destroy();
  }
  async function mkdir(parent: FileManagerLocation, name: string, signal: AbortSignal) {
    const res = await send('MKCOL', locationUrl(child(parent, name), true), signal, { 'If-None-Match': '*', 'Content-Length': 0 });
    await verifyStatus(res, [201]);
    res.destroy();
  }
  async function rename(entry: FileManagerEntry, name: string, signal: AbortSignal) {
    if (!entry.canRename) throw new Error('WebDAV 当前资源不可安全移动。');
    const etag = fileEtag(entry);
    const source = splitLocation(entry.location);
    const destination = child({ container: '', path: source.slice(0, -1).join('/') }, name);
    if (destination.path === entry.location.path) return;
    const res = await send('MOVE', locationUrl(entry.location), signal, { 'If-Match': etag, Destination: locationUrl(destination).href, Overwrite: 'F', 'Content-Length': 0 });
    if (res.statusCode === 204) {
      res.destroy();
      throw new Error('WebDAV 服务未返回排他新建确认，结果待核验。请刷新目标，不要直接重试。');
    }
    await verifyStatus(res, [201]);
    res.destroy();
  }
  async function remove(entry: FileManagerEntry, signal: AbortSignal) {
    const etag = fileEtag(entry);
    if (!entry.canDelete) throw new Error('WebDAV 当前资源不可安全删除。');
    const res = await send('DELETE', locationUrl(entry.location), signal, { 'If-Match': etag, 'Content-Length': 0 });
    await verifyStatus(res, [200, 204]);
    res.destroy();
  }
  return { list, child, read, write, mkdir, rename, remove };
}
