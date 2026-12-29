import { connectionNetworkCode, OssConnectionFailure } from './ossConnectionDiagnostic.js';
import OSS from 'ali-oss';
import { isOfficePreviewObject, signOfficePreview, officePreviewTtlSeconds, maxOfficePreviewBytes } from './officePreviewPolicy.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import type { IncomingHttpHeaders, ClientRequest } from 'node:http';
import { Readable, Transform } from 'node:stream';
import { createRequire } from 'node:module';
import { isOssHeaderName, isOssHeaderValue, validOssHeaderPatch } from '@astra/shared';
import type { FileManagerEntry, FileManagerLocation, OssManagementRequest, OssManagementResponse, OssVersioning, OssObjectAcl, OssBucketAcl, OssTransferSettings, OssTextSave } from '@astra/shared';
import { isDeepStrictEqual } from 'node:util';
import { OssMutationBlocked } from './ossMutationGuard.js';
import { targetChanged, writeUnverified, type OssMutationReview, type OssWriteCheck } from './ossWriteReview.js';
import { type FileManagerAdapter, type FileManagerWriteInput, type OssTransferPort, type OssPart, validateResourceName, throwIfAborted } from './adapter.js';

import { ossCrc64, restoreParameters, parseOssRestore, ossMetadataPreservation, ossRestoreInvalid } from './ossObjectFacts.js';
import { decodeOssEditableText, collectOssEditableText, ossTextDigest } from './ossTextEditor.js';
import { assertOssCredentialCurrent, ossEndpoint, ossPrefix, type OssAccountConfig } from './ossAccount.js';
import { OssVersionSession, type OssVersionScope, type OssVersionWriteFence, type RawVersionPage, type VersionFacts } from './ossVersions.js';
type Config = OssAccountConfig;
type SdkRequest = { method: string; headers: Record<string, string>; content?: Buffer; stream?: Readable; customResponse?: boolean };
type SdkResponse = { status: number; headers: IncomingHttpHeaders; data: Buffer | null; res: Readable & { status: number; headers: IncomingHttpHeaders } };
/** 仅供宿主内部隔离验收注入，正式入口固定使用 HTTPS 传输，不接受 IPC 传输实现。 */
type Transport = (url: string, options: SdkRequest, signal: AbortSignal, timeoutMs: number) => Promise<SdkResponse>;
type BucketCname = { Domain?: unknown; Status?: unknown; IsWildCard?: unknown };
type ServiceClient = OSS & {
  listBuckets(query: OSS.ListBucketsQueryType): Promise<unknown>;
  getObjectTagging(name: string, options?: { versionId?: string }): Promise<{ tag: Record<string, string>; status: number }>;
  _objectRequestParams(method: string, name: string, options: { headers: Record<string, string>; subres?: Record<string, string | number> }): Record<string, unknown>;
  request(params: Record<string, unknown>): Promise<{ status: number; data?: { ETag?: string; Bucket?: string; Key?: string; Cname?: BucketCname | BucketCname[] }; headers: IncomingHttpHeaders }>;
  getBucketVersioning(bucket: string): Promise<{ status: number; versionStatus?: string }>;
};
const bucketName = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/u;
const cnameDomain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const regionName = /^oss-[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const maxObjectBytes = 5 * 1024 ** 3;
class OssSafeError extends Error {}
const safeError = (message: string) => new OssSafeError(message);
export const ossPageScopeChanged = 'OSS 分页范围或设置已变化，请从第一页刷新。';
export const ossRequestTimeout = 'OSS 请求首响应或传输空闲超时。';
export const maxOssPageCursorLength = 32 * 1024;
type BrowserSettings = Pick<OssTransferSettings, 'objectsPerPage' | 'requestTimeoutSeconds'>;
const defaults: BrowserSettings = { objectsPerPage: 100, requestTimeoutSeconds: 60 };
function checkedSettings(settings: BrowserSettings): Readonly<BrowserSettings> {
  if (
    !Number.isInteger(settings.objectsPerPage) ||
    settings.objectsPerPage < 30 ||
    settings.objectsPerPage > 1000 ||
    !Number.isInteger(settings.requestTimeoutSeconds) ||
    settings.requestTimeoutSeconds < 15 ||
    settings.requestTimeoutSeconds > 180
  )
    throw safeError('OSS 传输设置无效。');
  return Object.freeze({ ...settings });
}

function region(value: string): string {
  const normalized = value.startsWith('oss-') ? value : 'oss-' + value;
  if (normalized.length > 64 || !regionName.test(normalized)) throw safeError('OSS 地域无效。');
  return normalized;
}
function bucket(value: string): string {
  if (!bucketName.test(value)) throw safeError('OSS Bucket 名称无效。');
  return value;
}
// ali-oss 的 V4 签名会将空字符串序列化为 prefix=，而 OSS 对无值参数按 prefix 验签。
// 根目录无需指定前缀，必须在 SDK 签名前省略。非空对象键按原样传递。
function prefixQuery(prefix: string | undefined) {
  return prefix ? { prefix } : {};
}
function eligibleKey(key: string): boolean {
  // SDK 会剥掉前导斜线；点段在 HTTP URL 解析中也可能被归一化。保留浏览结果，不操作可能变换的既有键。
  return Boolean(key && Buffer.byteLength(key, 'utf8') <= 1023 && !key.startsWith('/') && !key.split('/').some((part) => part === '.' || part === '..') && !Array.from(key).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127));
}
function checkedEtag(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^"?([a-fA-F0-9]{16,128}(?:-\d{1,12})?)"?$/u.exec(value);
  return match ? '"' + match[1] + '"' : null;
}
function date(value: unknown): string | null {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
}
function noticeFor(error: unknown, writing = false): Error {
  if (error instanceof OssSafeError && error.message === ossPageScopeChanged) return error;
  if (!writing && error instanceof Error && error.message === ossRequestTimeout) return safeError(ossRequestTimeout);
  const status = error && typeof error === 'object' && 'status' in error ? (error as { status?: number }).status : undefined;
  if (status === 401 || status === 403) return safeError('OSS 拒绝本次访问，请核对 RAM 权限、授权和 STS 有效期。');
  if (status === 404) return safeError('OSS 资源不存在或当前地址无法访问，请刷新目录。');
  if (status === 409) return safeError('OSS 目标已存在或写入冲突，未覆盖现有对象。');
  if (status === 412) return safeError('OSS 对象版本已经变化，请刷新目录。');
  if (status && status >= 300 && status < 400) return safeError('OSS 地址返回重定向，已停止；请核对地域或域名配置。');
  return safeError(writing ? 'OSS 写入结果未能确认，请刷新目录核对，不要直接重复上传。' : 'OSS 请求未完成，请核对网络、地域和授权设置。');
}

/** 固定生产 HTTPS 实现；可在隔离测试中注入本机 TLS 请求，不由 IPC 提供。 */
export const createOssHttpsTransport =
  (request: typeof httpsRequest = httpsRequest): Transport =>
  (raw, options, signal, timeoutMs) =>
    new Promise((resolve, reject) => {
      // 使用原始 SDK 已签名 URL 的 path，不经 WHATWG pathname 重新拼接对象键。
      const target = new URL(raw);
      const rawPath = raw.slice(raw.indexOf('/', raw.indexOf('://') + 3));
      if (target.protocol !== 'https:' || rawPath !== target.pathname + target.search) return reject(safeError('OSS 对象路径无法安全传输。'));
      let req: ClientRequest;
      let firstResponse: ReturnType<typeof setTimeout> | undefined;
      let gotHeaders = false,
        finished = false;
      function clearDeadline() {
        if (firstResponse) clearTimeout(firstResponse);
        firstResponse = undefined;
      }
      function armDeadline() {
        clearDeadline();
        if (!gotHeaders) {
          firstResponse = setTimeout(() => req.destroy(safeError(ossRequestTimeout)), timeoutMs);
          firstResponse.unref();
        }
      }
      try {
        req = request({ hostname: target.hostname, port: 443, method: options.method, path: rawPath, headers: options.headers, rejectUnauthorized: true, signal }, (response) => {
          gotHeaders = true;
          clearDeadline();
          response.setTimeout(timeoutMs, () => response.destroy(safeError(ossRequestTimeout)));
          const status = response.statusCode ?? 0;
          const res = Object.assign(response, { status });
          if (options.customResponse && (status === 200 || status === 206)) {
            resolve({ status, headers: response.headers, data: null, res });
            return;
          }
          // 列表 XML 和错误响应均有界，不跟随重定向。
          const chunks: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > 8 * 1024 * 1024) {
              response.destroy();
              reject(safeError('OSS 响应超出安全限制。'));
            } else chunks.push(chunk);
          });
          response.on('error', reject);
          response.on('aborted', () => reject(safeError('OSS 响应中断。')));
          response.on('end', () => resolve({ status, headers: response.headers, data: Buffer.concat(chunks), res }));
        });
        // 首连接覆盖 DNS/TLS；建立连接后上传大文件只限无进展时长，发送完成后才开始等待服务端首响应。
        armDeadline();
        req.once('socket', (socket) => {
          const connected = () => {
            if (!gotHeaders) {
              if (finished) armDeadline();
              else clearDeadline();
            }
          };
          if (req.reusedSocket) connected();
          else socket.once('secureConnect', connected);
        });
        req.once('finish', () => {
          finished = true;
          armDeadline();
        });
        req.setTimeout(timeoutMs, () => req.destroy(safeError(ossRequestTimeout)));
        req.once('close', clearDeadline);
        req.on('error', (error) => {
          clearDeadline();
          reject(error);
        });
        if (options.stream) {
          options.stream.on('error', (error) => req.destroy(error));
          options.stream.pipe(req);
        } else req.end(options.content);
      } catch (error) {
        clearDeadline();
        reject(error);
      }
    });
const defaultTransport = createOssHttpsTransport();

function boundedSize(value: unknown): number | null {
  const size = typeof value === 'string' && /^\d+$/u.test(value) ? Number(value) : value;
  return typeof size === 'number' && Number.isSafeInteger(size) && size >= 0 ? size : null;
}

export function createOssFileManagerAdapter(config: Config, transport: Transport = defaultTransport): FileManagerAdapter {
  const settingsContext = new AsyncLocalStorage<Readonly<BrowserSettings>>();
  const connectionProbeContext = new AsyncLocalStorage<{ network?: ReturnType<typeof connectionNetworkCode> }>();
  // SDK 重新包装网络异常时可能丢失错误码。并发请求分别保留本次传输的固定分类。
  function browseFailure(error: unknown): Error {
    const code = connectionProbeContext.getStore()?.network ?? connectionNetworkCode(error);
    return code === 'unknown' ? noticeFor(error) : new OssConnectionFailure(code);
  }
  const cursorKey = randomBytes(32);
  const settings = () => settingsContext.getStore() ?? defaults;
  type QueryKind = 'list' | 'prefix' | 'search';
  const validToken = (token: unknown): token is string => typeof token === 'string' && token.length > 0 && token.length <= 8192 && !Array.from(token).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
  function cursorFor(kind: QueryKind, loc: FileManagerLocation, pageSize: number, token: unknown): string {
    if (!validToken(token)) throw safeError('OSS 分页回执无效。');
    const body = Buffer.from(JSON.stringify([1, kind, loc.container, loc.path, pageSize, token]), 'utf8').toString('base64url');
    const result = body + '.' + createHmac('sha256', cursorKey).update(body).digest('base64url');
    if (result.length > maxOssPageCursorLength) throw safeError('OSS 分页回执过长。');
    return result;
  }
  function cursorToken(kind: QueryKind, loc: FileManagerLocation, pageSize: number, cursor: string | null | undefined): string | null {
    if (cursor == null) return null;
    if (typeof cursor !== 'string' || !cursor || cursor.length > maxOssPageCursorLength || !/^[-_a-zA-Z0-9]+\.[-_a-zA-Z0-9]+$/u.test(cursor)) throw safeError(ossPageScopeChanged);
    try {
      const [body, tag] = cursor.split('.');
      const actual = Buffer.from(tag!, 'base64url'),
        expected = createHmac('sha256', cursorKey).update(body!).digest();
      if (actual.length !== expected.length || actual.toString('base64url') !== tag || !timingSafeEqual(actual, expected)) throw safeError(ossPageScopeChanged);
      const payload: unknown = JSON.parse(Buffer.from(body!, 'base64url').toString('utf8'));
      if (!Array.isArray(payload) || payload.length !== 6 || payload[0] !== 1 || payload[1] !== kind || payload[2] !== loc.container || payload[3] !== loc.path || payload[4] !== pageSize || !validToken(payload[5]))
        throw safeError(ossPageScopeChanged);
      return payload[5];
    } catch {
      throw safeError(ossPageScopeChanged);
    }
  }
  const initialRegion = region(config.region);
  const fixedBucket = config.bucket ? bucket(config.bucket) : undefined;
  const connection = ossEndpoint(config);
  const fixedPrefix = ossPrefix(config.prefix);
  if (fixedPrefix && !fixedBucket) throw safeError('OSS 固定前缀必须指定 Bucket。');
  const custom = connection.mode === 'cname' ? { endpoint: 'https://' + connection.hostname, cname: true, hostname: connection.hostname } : undefined;
  const suffix = connection.mode === 'internal' ? '-internal.aliyuncs.com' : '.aliyuncs.com';
  function scopedPath(path: string, allowRoot = false) {
    if (fixedPrefix && !path.startsWith(fixedPrefix) && !(allowRoot && !path)) throw safeError('OSS 请求路径超出授权前缀。');
    return fixedPrefix && allowRoot && !path ? fixedPrefix : path;
  }
  if (!config.accessKeyId || !config.accessKeySecret) throw safeError('OSS 凭据未配置。');
  const buckets = new Map<string, string>();
  if (fixedBucket) buckets.set(fixedBucket, initialRegion);
  function location(input: FileManagerLocation): FileManagerLocation {
    const name = input.container || fixedBucket || '';
    if (name) {
      bucket(name);
      if (fixedBucket && name !== fixedBucket) throw safeError('此 OSS 来源只授权指定 Bucket。');
      if (!buckets.has(name)) throw safeError('请先刷新 Bucket 列表，再打开此存储桶。');
    } else if (input.path) throw safeError('请先选择 Bucket。');
    if (input.path.includes('\0') || Buffer.byteLength(input.path) > 4096) throw safeError('OSS 路径无效。');
    return { container: name, path: scopedPath(input.path) };
  }
  function client(name: string, signal: AbortSignal, { createRegion, signOnlyHost }: { createRegion?: string; signOnlyHost?: string } = {}): ServiceClient {
    throwIfAborted(signal);
    assertOssCredentialCurrent(config);
    // SDK 的 debug 输出包含签名头，绝不能在开启这些调试命名空间时发请求。
    const sdkRequire = createRequire(createRequire(import.meta.url).resolve('ali-oss'));
    const debug = sdkRequire('debug') as { enabled(name: string): boolean };
    if (debug.enabled('ali-oss') || debug.enabled('ali-oss:object')) throw safeError('请先关闭 OSS SDK 的敏感调试输出。');
    const selectedRegion = createRegion ?? (name ? buckets.get(name)! : initialRegion);
    const cname = signOnlyHost ?? custom?.hostname;
    const expectedHost = custom?.hostname ?? (name ? name + '.' : '') + selectedRegion + suffix;
    const timeoutMs = settings().requestTimeoutSeconds * 1000;
    const options = {
      region: selectedRegion,
      endpoint: 'https://' + (cname ?? selectedRegion + suffix),
      ...(name ? { bucket: name } : {}),
      ...(cname ? { cname: true } : {}),
      accessKeyId: config.accessKeyId,
      accessKeySecret: config.accessKeySecret,
      ...(config.stsToken ? { stsToken: config.stsToken } : {}),
      secure: true,
      authorizationV4: true,
      isRequestPay: config.requesterPays === true,
      retryMax: 0,
      timeout: timeoutMs,
      urllib: {
        request: async (raw: string, args: SdkRequest) => {
          // 备选域名只用于本地 V4 签名，不允许把 API 请求和认证头发往分享域名。
          if (signOnlyHost) throw safeError('OSS 签名客户端禁止发送请求。');
          const url = new URL(raw);
          if (url.protocol !== 'https:' || url.hostname !== expectedHost || url.port || url.username || url.password || url.hash) throw safeError('OSS 请求目标超出授权范围。');
          throwIfAborted(signal);
          assertOssCredentialCurrent(config);
          let response: SdkResponse;
          try {
            response = await transport(raw, args, signal, timeoutMs);
          } catch (error) {
            const probe = connectionProbeContext.getStore();
            if (probe) probe.network = connectionNetworkCode(error);
            throw error;
          }
          if (url.searchParams.has('versioning') && response.status === 200) {
            // SDK 只返回 Status；其他 XML 根节点或畸形回执也可能变成 undefined。只有官方空配置才表示未启用。
            const xml = response.data?.toString('utf8').trim() ?? '';
            if (
              !/^(?:<\?xml[^<>]*\?>\s*)?<VersioningConfiguration(?:\s+xmlns=["']http:\/\/doc\.oss-cn-hangzhou\.aliyuncs\.com["'])?\s*(?:\/>|>\s*(?:<Status>(?:Enabled|Suspended|Disabled)<\/Status>\s*)?<\/VersioningConfiguration>)$/u.test(
                xml,
              )
            )
              throw safeError('OSS 版本控制回执无法核验。');
          }
          return response;
        },
      },
    };
    return new OSS(options) as ServiceClient;
  }
  async function versioning(oss: ServiceClient, name: string, strict = false): Promise<OssVersioning> {
    try {
      const status = await oss.getBucketVersioning(name);
      if (status.status !== 200) return 'unknown';
      if (status.versionStatus === 'Enabled') return 'enabled';
      if (status.versionStatus === 'Suspended') return 'suspended';
      return status.versionStatus === undefined || status.versionStatus === '' || status.versionStatus === 'Disabled' ? 'disabled' : 'unknown';
    } catch (error) {
      if (strict && rawStatus(error) !== 403) throw error;
      return 'unknown';
    }
  }
  async function versioningDisabled(oss: ServiceClient, name: string): Promise<boolean> {
    return (await versioning(oss, name)) === 'disabled';
  }
  function child(parent: FileManagerLocation, name: string, kind: 'file' | 'directory'): FileManagerLocation {
    const p = location({ ...parent, path: scopedPath(parent.path, true) });
    if (!p.container || (p.path && !p.path.endsWith('/'))) throw safeError('请选择 OSS 目录。');
    const key = p.path + validateResourceName(name) + (kind === 'directory' ? '/' : '');
    if (!eligibleKey(key)) throw safeError('新 OSS 对象名称无效。');
    return { container: p.container, path: key };
  }
  async function inspectWrite(target: FileManagerLocation, signal: AbortSignal): Promise<OssWriteCheck> {
    const loc = checkedUpload(target);
    const oss = client(loc.container, signal);
    try {
      const mode = await versioning(oss, loc.container, true);
      throwIfAborted(signal);
      let response;
      try {
        response = await oss.head(loc.path);
      } catch (error) {
        if (rawStatus(error) === 404) return { location: loc, versioning: mode, existing: null };
        throw error;
      }
      const headers = response.res.headers as IncomingHttpHeaders;
      const etag = checkedEtag(headers.etag);
      const size = boundedSize(headers['content-length']);
      const modified = date(headers['last-modified']);
      const version = headers['x-oss-version-id'] ?? null;
      if (response.res.status !== 200 || !etag || size === null || !modified || (version !== null && typeof version !== 'string')) throw new OssMutationBlocked(writeUnverified);
      return { location: loc, versioning: mode, existing: { etag, size, modified, version } };
    } catch {
      throw new OssMutationBlocked(writeUnverified);
    }
  }
  async function verifyWrite(loc: FileManagerLocation, signal: AbortSignal, check: OssWriteCheck) {
    const fresh = await inspectWrite(loc, signal);
    if (!isDeepStrictEqual(fresh, check)) throw new OssMutationBlocked(targetChanged);
    throwIfAborted(signal);
    return { 'x-oss-forbid-overwrite': check.existing ? 'false' : 'true' };
  }
  function writtenVersion(headers: IncomingHttpHeaders, mode: OssVersioning) {
    const raw = headers['x-oss-version-id'];
    const id = typeof raw === 'string' && raw !== 'null' && raw.length > 0 && raw.length <= 512 && !/\p{Cc}/u.test(raw) ? raw : undefined;
    if ((mode === 'enabled' && !id) || (mode === 'disabled' && raw !== undefined) || (mode === 'suspended' && id)) throw safeError('无法确认 OSS 写入版本。');
    return id;
  }
  // SDK 的 completeMultipartUpload 只取响应头中的 ETag，合并结果以 OSS 返回的 XML 为准。
  async function completeParts(oss: ServiceClient, loc: FileManagerLocation, uploadId: string, parts: OssPart[], headers: Record<string, string>) {
    if (parts.some((part, index) => part.number !== index + 1 || checkedEtag(part.etag) !== part.etag)) throw safeError('合并分片清单无效。');
    const xml = '<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUpload>' + parts.map((part) => '<Part><PartNumber>' + part.number + '</PartNumber><ETag>' + part.etag + '</ETag></Part>').join('') + '</CompleteMultipartUpload>';
    const result = await oss.request({
      ...oss._objectRequestParams('POST', loc.path, { subres: { uploadId }, headers }),
      mime: 'xml',
      content: xml,
      xmlResponse: true,
      successStatuses: [200],
    });
    const etag = checkedEtag(result.data?.ETag);
    if (result.status !== 200 || !etag || result.data?.Bucket !== loc.container || result.data.Key !== loc.path || (result.headers.etag !== undefined && checkedEtag(result.headers.etag) !== etag)) throw safeError('合并回执不可核验。');
    return { etag, headers: result.headers };
  }
  async function put(target: FileManagerLocation, stream: Readable, size: number, signal: AbortSignal, check?: OssWriteCheck): Promise<void> {
    const loc = location(target);
    if (!loc.container || !eligibleKey(loc.path) || !Number.isSafeInteger(size) || size < 0 || size > maxObjectBytes) throw safeError('OSS 对象或上传大小无效；一期单次上传上限 5GB。');
    const oss = client(loc.container, signal);
    if (!check && !(await versioningDisabled(oss, loc.container))) throw new OssMutationBlocked(writeUnverified);
    const headers = check ? await verifyWrite(loc, signal, check) : { 'x-oss-forbid-overwrite': 'true' };
    throwIfAborted(signal);
    let bytes = 0;
    const checked = new Transform({
      transform(chunk, _encoding, callback) {
        bytes += Buffer.byteLength(chunk);
        if (bytes > size) callback(safeError('上传文件大小已变化。'));
        else callback(null, chunk);
      },
      flush(callback) {
        callback(bytes === size ? undefined : safeError('上传文件大小已变化。'));
      },
    });
    const abort = () => {
      stream.destroy();
      checked.destroy();
    };
    signal.addEventListener('abort', abort, { once: true });
    let acknowledged = false;
    try {
      let result;
      if (size === 0) {
        // SDK putStream 对零长度走 chunked；使用固定空 Buffer 建立目录标记或空文件。
        for await (const chunk of stream) {
          if (Buffer.byteLength(chunk) !== 0) throw safeError('上传文件大小已变化。');
          throwIfAborted(signal);
        }
        throwIfAborted(signal);
        result = await oss.put(loc.path, Buffer.alloc(0), { headers });
      } else {
        stream.on('error', (error) => checked.destroy(error));
        stream.pipe(checked);
        result = await oss.putStream(loc.path, checked, { contentLength: size, headers, timeout: settings().requestTimeoutSeconds * 1000, mime: 'application/octet-stream', meta: {}, callback: undefined } as unknown as OSS.PutStreamOptions);
      }
      acknowledged = true;
      if (check) {
        const receipt = result.res.headers as IncomingHttpHeaders;
        const version = writtenVersion(receipt, check.versioning);
        const identity = checkedEtag(receipt.etag);
        if (result.res.status !== 200 || !identity) throw safeError('无法确认 OSS 写入回执。');
        await verifyWrittenHead(oss, loc.path, identity, size, version);
      }
      throwIfAborted(signal);
    } catch (error) {
      stream.destroy();
      checked.destroy();
      if (check && !acknowledged && rawStatus(error) === 409) throw new OssMutationBlocked(targetChanged);
      throw noticeFor(error, true);
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }

  const aclValues = ['private', 'public-read', 'public-read-write', 'default'];
  const classes = ['Standard', 'IA', 'Archive', 'ColdArchive', 'DeepColdArchive'];
  function safeHeaders(headers: IncomingHttpHeaders): Record<string, string> {
    return Object.fromEntries(Object.entries(headers).filter(([key, value]) => isOssHeaderName(key) && isOssHeaderValue(value))) as Record<string, string>;
  }
  function aclValue(value: unknown, object: false): OssBucketAcl | null;
  function aclValue(value: unknown, object: true): OssObjectAcl | null;
  function aclValue(value: unknown, object: boolean): OssObjectAcl | null {
    return typeof value === 'string' && aclValues.includes(value) && (object || value !== 'default') ? (value as OssObjectAcl) : null;
  }
  function exactBucket(name: string): string {
    const loc = location({ container: name, path: fixedPrefix ?? '' });
    if (!loc.container || !name) throw safeError('请选择 Bucket。');
    return loc.container;
  }
  function exactObject(entry: FileManagerEntry): FileManagerLocation {
    const loc = location(entry.location);
    if (!loc.container || !eligibleKey(loc.path) || !checkedEtag(entry.identity) || !['file', 'link'].includes(entry.kind)) throw safeError('请选择有可核验标识的单个 OSS 对象。');
    return loc;
  }
  async function headChecked(oss: ServiceClient, entry: Pick<FileManagerEntry, 'identity'>, key: string, versionId?: string): Promise<IncomingHttpHeaders> {
    const etag = checkedEtag(entry.identity);
    const head = await oss.head(key, { headers: { 'If-Match': etag! }, ...(versionId ? { versionId } : {}) });
    const headers = head.res.headers as IncomingHttpHeaders;
    if (head.res.status !== 200 || checkedEtag(headers.etag) !== etag || (versionId && headers['x-oss-version-id'] !== versionId)) throw safeError('OSS 对象已变化，请刷新并重新确认。');
    return headers;
  }
  // 读回当前对象并核对写入回执的版本。读取历史版本需要额外权限，也无法判断目标是否已被再次替换。
  async function verifyWrittenHead(oss: ServiceClient, key: string, identity: string, size: number, version?: string) {
    const head = await headChecked(oss, { identity }, key);
    const current = head['x-oss-version-id'];
    if (boundedSize(head['content-length']) !== size || (current === 'null' ? undefined : current) !== version) throw safeError('无法确认 OSS 写入版本或大小。');
    return head;
  }
  function rawStatus(error: unknown): number | undefined {
    return typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number' ? error.status : undefined;
  }
  function bucketDomain(name: string) {
    return name + '.' + buckets.get(name) + suffix;
  }
  function objectAddress(host: string, loc: FileManagerLocation, versionId: string | null) {
    const encoded = loc.path
      .split('/')
      .map((part) => encodeURIComponent(part))
      .join('/');
    return 'https://' + host + '/' + encoded + (versionId ? '?versionId=' + encodeURIComponent(versionId) : '');
  }
  // 公开地址以匿名 HEAD 实测为准，同时覆盖 ACL、Bucket Policy 与公开回源的 CDN 域名。
  async function publicReadable(host: string, loc: FileManagerLocation, versionId: string | null, signal: AbortSignal): Promise<boolean> {
    try {
      throwIfAborted(signal);
      const response = await transport(objectAddress(host, loc, versionId), { method: 'HEAD', headers: { host } }, signal, settings().requestTimeoutSeconds * 1000);
      throwIfAborted(signal);
      return response.status === 200;
    } catch {
      throwIfAborted(signal);
      return false;
    }
  }
  async function boundDomains(oss: ServiceClient, name: string): Promise<string[]> {
    // ali-oss 未提供 ListCname 封装，沿用 SDK 的 Bucket 子资源签名和 XML 解析。
    const { data } = await oss.request({ method: 'GET', bucket: name, subres: 'cname', xmlResponse: true, successStatuses: [200] });
    if (data?.Bucket !== name) throw safeError('OSS 域名列表与当前 Bucket 不匹配。');
    const rows = Array.isArray(data.Cname) ? data.Cname : data.Cname ? [data.Cname] : [];
    const domains: string[] = [];
    for (const row of rows) {
      // 泛域名返回的是基础域名，不能据此为基础域名签发链接。
      if (row?.Status !== 'Enabled' || (row.IsWildCard !== undefined && row.IsWildCard !== 'false') || typeof row.Domain !== 'string') continue;
      const domain = row.Domain.toLowerCase();
      if (domain.length <= 253 && cnameDomain.test(domain) && !domain.endsWith('.aliyuncs.com')) domains.push(domain);
    }
    return domains;
  }
  /** 所有高级变更串行化仅保护此适配器；OSS 不提供针对当前对象的原子条件删除。 */
  let mutationBusy = false;
  const readKinds = new Set(['bucket-info', 'object-info', 'search', 'multipart-list', 'share-domains', 'share']);
  async function manage(request: OssManagementRequest, signal: AbortSignal, review?: OssMutationReview): Promise<OssManagementResponse> {
    if (!request || typeof request !== 'object' || typeof request.kind !== 'string') throw safeError('OSS 管理请求无效。');
    const mutation = !readKinds.has(request.kind);
    if (mutation && mutationBusy) throw safeError('已有 OSS 管理操作正在进行。');
    if (mutation && (!('confirmed' in request) || request.confirmed !== true)) throw safeError('请明确确认 OSS 管理操作。');
    if (mutation) mutationBusy = true;
    let sent = false;
    let acknowledged = false;
    const result = (status: 'completed' | 'failed' | 'unknown', message: string, extra: Partial<Extract<OssManagementResponse, { kind: 'mutation' }>> = {}): OssManagementResponse => ({
      kind: 'mutation',
      operation: request.kind,
      status,
      message,
      ...extra,
    });
    try {
      throwIfAborted(signal);
      assertOssCredentialCurrent(config);
      if (fixedPrefix && ['bucket-create', 'bucket-delete', 'bucket-acl'].includes(request.kind)) throw safeError('固定目录授权不允许修改整个 Bucket。');
      switch (request.kind) {
        case 'share-domains': {
          if (config.requesterPays) throw safeError('请求者付费来源暂不签发分享链接。');
          const name = exactBucket(request.bucket);
          const standard = bucketDomain(name);
          const defaultDomain = custom?.hostname ?? standard;
          const alternatives = new Set([standard]);
          let warning: 'access_denied' | 'unavailable' | undefined;
          try {
            for (const domain of await boundDomains(client(name, signal), name)) alternatives.add(domain);
          } catch (error) {
            throwIfAborted(signal);
            // 未绑定域名时 OSS 也可能直接返回 NoSuchCname。缺少列举权限不影响默认域名签发。
            if (!(rawStatus(error) === 404 && error && typeof error === 'object' && 'code' in error && error.code === 'NoSuchCname')) {
              warning = connectionNetworkCode(error) === 'access_denied' ? 'access_denied' : 'unavailable';
            }
          }
          alternatives.delete(defaultDomain);
          let persistent = false;
          if (request.entry) {
            const loc = exactObject(request.entry);
            if (loc.container !== name) throw safeError('分享对象与 Bucket 不匹配。');
            const oss = client(name, signal);
            const head = await headChecked(oss, request.entry, loc.path);
            const versionId = typeof head['x-oss-version-id'] === 'string' ? head['x-oss-version-id'] : null;
            persistent = await publicReadable(defaultDomain, loc, versionId, signal);
            if (!persistent && defaultDomain !== standard) persistent = await publicReadable(standard, loc, versionId, signal);
          }
          return { kind: 'share-domains', defaultDomain, alternatives: [...alternatives], persistent, warning };
        }
        case 'bucket-info': {
          const name = exactBucket(request.bucket),
            oss = client(name, signal);
          const response = (await oss.getBucketInfo(name)) as { bucket?: { Name?: string; Location?: string; StorageClass?: string; CreationDate?: string; AccessControlList?: { Grant?: string } } };
          if (response.bucket?.Name !== name || !response.bucket.Location || region(response.bucket.Location) !== buckets.get(name)) throw safeError('Bucket 信息无法核验。');
          return {
            kind: 'bucket-info',
            bucket: name,
            region: buckets.get(name)!,
            storageClass: classes.includes(response.bucket.StorageClass ?? '') ? response.bucket.StorageClass! : null,
            acl: aclValue(response.bucket.AccessControlList?.Grant, false),
            versioning: await versioning(oss, name),
            createdAt: date(response.bucket.CreationDate),
          };
        }
        case 'bucket-create': {
          if (fixedBucket || custom?.cname || request.acl !== 'private' || !classes.includes(request.storageClass)) throw safeError('当前来源不支持创建该 Bucket。');
          const name = bucket(request.bucket),
            r = region(request.region);
          if (buckets.has(name)) throw safeError('该 Bucket 已存在。');
          const proposed = client(name, signal, { createRegion: r });
          try {
            await proposed.getBucketInfo(name);
            throw safeError('该 Bucket 已存在。');
          } catch (error) {
            if (rawStatus(error) !== 404) throw error;
          }
          sent = true;
          await proposed.putBucket(name, { acl: 'private', storageClass: request.storageClass } as OSS.PutBucketOptions);
          acknowledged = true;
          buckets.set(name, r);
          const created = (await client(name, signal).getBucketInfo(name)) as { bucket?: { Name?: string; Location?: string; StorageClass?: string; AccessControlList?: { Grant?: string } } };
          if (created.bucket?.Name !== name || created.bucket.StorageClass !== request.storageClass || created.bucket.AccessControlList?.Grant !== 'private') throw safeError('创建 Bucket 后回读不一致。');
          return result('completed', 'OSS 已核验新 Bucket。', { region: r });
        }
        case 'bucket-delete': {
          const name = exactBucket(request.bucket);
          // 仅请求删除空桶，绝不枚举并清空对象或碎片。
          sent = true;
          await client(name, signal).deleteBucket(name);
          buckets.delete(name);
          return result('completed', 'OSS 已确认删除空 Bucket。');
        }
        case 'bucket-acl': {
          const name = exactBucket(request.bucket),
            oss = client(name, signal),
            acl = aclValue(request.acl, false);
          if (!acl || (acl !== 'private' && request.acceptPublicExposure !== true)) throw safeError('公开访问需要额外明确确认。');
          sent = true;
          await oss.putBucketACL(name, acl);
          acknowledged = true;
          if ((await oss.getBucketACL(name)).acl !== acl) throw safeError('无法确认 ACL 实际变更。');
          return result('completed', 'Bucket ACL 已重新读取核验。');
        }
        case 'search': {
          const loc = location({ ...request.location, path: scopedPath(request.location.path, true) });
          if (!loc.container) throw safeError('搜索范围无效。');
          const result = await objectPage(client(loc.container, signal), loc, request.delimiter ? 'prefix' : 'search', request.cursor);
          return { kind: 'search', ...result };
        }
        case 'multipart-list': {
          const name = exactBucket(request.bucket),
            prefix = scopedPath(request.prefix ?? '', true);
          if (typeof prefix !== 'string' || prefix.length > 1023 || prefix.includes('\0')) throw safeError('分片前缀无效。');
          let keyMarker: string | undefined, uploadMarker: string | undefined;
          if (request.cursor) {
            if (request.cursor.length > 8192) throw safeError('无效的分片分页游标。');
            const decoded: unknown = JSON.parse(Buffer.from(request.cursor, 'base64url').toString('utf8'));
            if (!Array.isArray(decoded) || decoded.length !== 2 || decoded.some((x) => typeof x !== 'string' || x.length > 4096)) throw safeError('无效的分片分页游标。');
            [keyMarker, uploadMarker] = decoded;
            if (keyMarker) scopedPath(keyMarker);
          }
          const response = await client(name, signal).listUploads({ ...prefixQuery(prefix), 'max-uploads': 100, ...(keyMarker ? { 'key-marker': keyMarker } : {}), ...(uploadMarker ? { 'upload-id-marker': uploadMarker } : {}) });
          if (response.bucket !== name) throw safeError('分片列表 Bucket 不匹配。');
          const uploads = response.uploads
            .map((up) => ({ key: up.name, uploadId: up.uploadId, initiatedAt: date(up.initiated), storageClass: null }))
            .filter((up) => up.key.startsWith(prefix) && eligibleKey(up.key) && typeof up.uploadId === 'string' && up.uploadId.length <= 4096);
          const next =
            response.isTruncated && typeof response.nextKeyMarker === 'string' && typeof response.nextUploadIdMarker === 'string'
              ? Buffer.from(JSON.stringify([response.nextKeyMarker, response.nextUploadIdMarker])).toString('base64url')
              : null;
          if (response.isTruncated && (!next || next === request.cursor)) throw safeError('分片分页回执无效。');
          return { kind: 'multipart-list', uploads, nextCursor: next };
        }
        case 'multipart-abort': {
          const name = exactBucket(request.bucket),
            oss = client(name, signal);
          if (!eligibleKey(scopedPath(request.key)) || typeof request.uploadId !== 'string' || !request.uploadId || request.uploadId.length > 4096) throw safeError('分片标识无效。');
          const parts = await oss.listParts(request.key, request.uploadId, { 'max-parts': 1, 'part-number-marker': 0, 'encoding-type': 'url' });
          if (parts.bucket !== name || decodeURIComponent(parts.name) !== request.key || parts.uploadId !== request.uploadId) throw safeError('无法核验分片上传任务。');
          sent = true;
          await oss.abortMultipartUpload(request.key, request.uploadId);
          return result('completed', 'OSS 已确认终止该上传任务。');
        }
        case 'symlink': {
          const loc = location(request.location),
            oss = client(loc.container, signal);
          if (!loc.container || !eligibleKey(loc.path) || !eligibleKey(scopedPath(request.target)) || request.target === loc.path || !review?.write || review.write.existing) throw safeError('软链接目标或排他写入条件无效。');
          const target = await oss.head(request.target);
          if (target.res.status !== 200 || !['Normal', 'Multipart', 'Appendable'].includes(String((target.res.headers as IncomingHttpHeaders)['x-oss-object-type']))) throw safeError('无法核验软链接目标。');
          const headers = await verifyWrite(loc, signal, review.write);
          sent = true;
          const created = await oss.putSymlink(loc.path, request.target, { headers });
          acknowledged = true;
          const id = writtenVersion(created.res.headers as IncomingHttpHeaders, review.write.versioning);
          const actual = await oss.getSymlink(loc.path, id ? ({ versionId: id } as OSS.RequestOptions) : {});
          if (actual.targetName !== request.target) throw safeError('软链接回执无法核验。');
          return result('completed', 'OSS 软链接已创建并重新核验。');
        }
        default:
          break;
      }
      if (!('entry' in request)) throw safeError('不支持的 OSS 管理操作。');
      if (
        request.kind === 'delete-version' &&
        (typeof request.versionId !== 'string' || !request.versionId || request.versionId === 'null' || request.versionId.length > 512 || Array.from(request.versionId).some((c) => c.charCodeAt(0) < 32))
      )
        throw safeError('缺少可核验的不可变版本 ID。');
      const loc = exactObject(request.entry),
        oss = client(loc.container, signal);
      const headers = await headChecked(oss, request.entry, loc.path, request.kind === 'delete-version' ? request.versionId : undefined);
      const storageClass = typeof headers['x-oss-storage-class'] === 'string' && classes.includes(headers['x-oss-storage-class']) ? headers['x-oss-storage-class'] : null;
      const versionId = typeof headers['x-oss-version-id'] === 'string' ? headers['x-oss-version-id'] : null;
      switch (request.kind) {
        case 'object-info': {
          let acl: OssObjectAcl | null = null;
          try {
            acl = aclValue((await oss.getACL(loc.path)).acl, true);
          } catch {
            /* 未授权读取 ACL 不猜测。 */
          }
          return {
            kind: 'object-info',
            entry: { ...request.entry, storageClass: storageClass ?? undefined, versionId: versionId ?? undefined, size: boundedSize(headers['content-length']), modifiedAt: date(headers['last-modified']) },
            acl,
            versionId,
            storageClass,
            restoreStatus: typeof headers['x-oss-restore'] === 'string' ? headers['x-oss-restore'].slice(0, 256) : null,
            crc64: ossCrc64(headers['x-oss-hash-crc64ecma']),
            headers: safeHeaders(headers),
          };
        }
        case 'share': {
          if (config.requesterPays) throw safeError('请求者付费来源暂不签发分享链接。');
          const standard = bucketDomain(loc.container);
          const defaultDomain = custom?.hostname ?? standard;
          const host = request.domain ?? defaultDomain;
          // 签发时重新核对绑定关系，不信任渲染进程提交的域名或之前读取的列表。
          if (host !== defaultDomain && host !== standard && !(await boundDomains(oss, loc.container)).includes(host)) throw safeError('所选域名未绑定到当前 Bucket 或已停用。');
          throwIfAborted(signal);
          assertOssCredentialCurrent(config);
          if (request.persistent) {
            const url = objectAddress(host, loc, versionId);
            const parsed = new URL(url);
            if (
              parsed.protocol !== 'https:' ||
              parsed.hostname !== host ||
              parsed.port ||
              parsed.hash ||
              parsed.username ||
              parsed.password ||
              decodeURIComponent(parsed.pathname.slice(1)) !== loc.path ||
              [...parsed.searchParams.keys()].some((key) => key !== 'versionId') ||
              (parsed.searchParams.has('versionId') ? parsed.searchParams.get('versionId') !== versionId : Boolean(versionId))
            )
              throw safeError('公开地址无法核验。');
            if (!(await publicReadable(host, loc, versionId, signal))) throw safeError('当前地址不是公开可读，无法获取长期地址，请改用签名链接。');
            return { kind: 'share', url, expiresAt: null, persistent: true };
          }
          const expiresSeconds = request.expiresSeconds;
          if (typeof expiresSeconds !== 'number' || !Number.isInteger(expiresSeconds) || expiresSeconds < 1 || expiresSeconds > 604800) throw safeError('分享链接有效期必须为 1–604800 秒。');
          if (config.expiresAt && Date.now() + expiresSeconds * 1000 >= Date.parse(config.expiresAt)) throw safeError('分享链接有效期不能超过 STS 凭据有效期。');
          const signer = host === defaultDomain ? oss : client(loc.container, signal, { signOnlyHost: host });
          const url = await signer.signatureUrlV4('GET', expiresSeconds, { headers: { host }, queries: versionId ? { versionId } : {} }, loc.path, ['host']);
          const parsed = new URL(url);
          if (
            parsed.protocol !== 'https:' ||
            parsed.hostname !== host ||
            parsed.port ||
            parsed.hash ||
            decodeURIComponent(parsed.pathname.slice(1)) !== loc.path ||
            parsed.username ||
            parsed.password ||
            parsed.searchParams.get('versionId') !== versionId ||
            parsed.searchParams.get('x-oss-additional-headers') !== 'host' ||
            parsed.searchParams.get('x-oss-signature-version') !== 'OSS4-HMAC-SHA256'
          )
            throw safeError('签名链接无法核验。');
          return { kind: 'share', url, expiresAt: new Date(Date.now() + expiresSeconds * 1000).toISOString(), persistent: false };
        }
        case 'object-acl': {
          const acl = aclValue(request.acl, true);
          if (!acl || (acl !== 'private' && request.acceptPublicExposure !== true)) throw safeError('公开或继承访问需要额外明确确认。');
          if (request.entry.versionId && request.entry.versionId !== versionId) throw safeError('对象版本已变化，请重新确认权限。');
          const options = versionId ? ({ versionId } as OSS.RequestOptions) : {};
          const before = await headChecked(oss, request.entry, loc.path);
          if ((before['x-oss-version-id'] ?? null) !== versionId) throw safeError('对象版本已变化，请重新确认权限。');
          sent = true;
          await oss.putACL(loc.path, acl as OSS.ACLType, options);
          acknowledged = true;
          const after = await headChecked(oss, request.entry, loc.path, versionId ?? undefined);
          if ((after['x-oss-version-id'] ?? null) !== versionId || (await oss.getACL(loc.path, versionId ? ({ versionId } as OSS.RequestOptions) : {})).acl !== acl) throw safeError('对象 ACL 回读不一致。');
          return result('completed', '对象 ACL 已重新读取核验。');
        }
        case 'delete':
        case 'hide-versioned': {
          if (request.acceptNonAtomic !== true) throw safeError('OSS 删除无法原子核对 ETag，必须明确确认该风险。');
          const mode = await versioning(oss, loc.container, true);
          const expected = review?.deletion ?? (request.kind === 'delete' ? 'disabled' : 'enabled');
          if (mode !== expected || (request.kind === 'hide-versioned') !== (mode === 'enabled')) throw safeError('版本控制状态已变化，请重新确认删除。');
          const latest = await headChecked(oss, request.entry, loc.path);
          if ((latest['x-oss-version-id'] ?? null) !== versionId || (request.entry.versionId && request.entry.versionId !== versionId)) throw safeError('源对象已变化，请重新确认删除。');
          sent = true;
          const deleted = await oss.delete(loc.path);
          acknowledged = true;
          const reply = deleted.res.headers as IncomingHttpHeaders;
          if ((mode === 'enabled' || mode === 'suspended') && (reply['x-oss-delete-marker'] !== 'true' || typeof reply['x-oss-version-id'] !== 'string')) throw safeError('删除标记回执无法核验。');
          try {
            await oss.head(loc.path);
          } catch (error) {
            if (rawStatus(error) === 404)
              return result('completed', 'OSS 已确认请求，当前对象路径不可见；不保证删除前后的远端并发版本。', { versionId: typeof reply['x-oss-version-id'] === 'string' ? reply['x-oss-version-id'] : undefined });
            throw error;
          }
          throw safeError('删除后路径仍可见，可能有并发写入。');
        }
        case 'delete-version': {
          if (typeof request.versionId !== 'string' || !request.versionId || request.versionId === 'null' || request.versionId.length > 512 || versionId !== request.versionId) throw safeError('缺少明确可核验的不可变版本 ID。');
          sent = true;
          await oss.delete(loc.path, { versionId } as OSS.RequestOptions);
          acknowledged = true;
          try {
            await oss.head(loc.path, { versionId } as OSS.HeadObjectOptions);
          } catch (error) {
            if (rawStatus(error) === 404) return result('completed', '指定版本已永久删除，其他版本未操作。', { versionId });
            throw error;
          }
          throw safeError('无法核验指定版本删除。');
        }
        case 'restore': {
          if (request.entry.kind !== 'file') throw safeError(ossRestoreInvalid);
          let options: ReturnType<typeof restoreParameters>;
          try {
            options = restoreParameters(storageClass, request.days, request.priority);
          } catch {
            throw safeError(ossRestoreInvalid);
          }
          if (parseOssRestore(headers['x-oss-restore']).state === 'restoring') return result('completed', '该对象已在解冻处理中，未重复提交。');
          const xml = '<RestoreRequest><Days>' + options.days + '</Days>' + (options.tier ? '<JobParameters><Tier>' + options.tier + '</Tier></JobParameters>' : '') + '</RestoreRequest>';
          sent = true;
          try {
            const restored = await oss.request({ ...oss._objectRequestParams('POST', loc.path, { headers: {}, subres: { restore: '', ...(versionId ? { versionId } : {}) } }), mime: 'xml', content: xml, successStatuses: [200, 202] });
            if (restored.status !== 200 && restored.status !== 202) throw safeError('解冻回执无法核验。');
            acknowledged = true;
            return result('completed', restored.status === 200 ? 'OSS 已接受恢复期限调整，请刷新实际状态。' : 'OSS 已接受解冻请求，实际解冻仍需等待并刷新状态。');
          } catch (error) {
            if (rawStatus(error) === 409) {
              const actual = await headChecked(oss, request.entry, loc.path, versionId ?? undefined);
              if (parseOssRestore(actual['x-oss-restore']).state === 'restoring') return result('completed', '该对象已有解冻任务，未新增解冻任务。');
            }
            throw error;
          }
        }
        case 'copy':
        case 'metadata': {
          const metadata = request.kind === 'metadata';
          const dest = metadata ? loc : location(request.destination);
          if (!dest.container || !eligibleKey(dest.path) || (!metadata && dest.container === loc.container && dest.path === loc.path) || buckets.get(dest.container) !== buckets.get(loc.container))
            throw safeError('仅支持同地域的不同对象复制，或当前对象元数据修改。');
          const destination = client(dest.container, signal);
          const check = review?.write ?? (await inspectWrite(dest, signal));
          if (!review?.write && !metadata && (check.existing || check.versioning !== 'disabled')) throw safeError('请先确认复制目标及同名处理方式。');
          if (metadata && (!check.existing || check.existing.etag !== checkedEtag(request.entry.identity) || check.existing.version !== versionId)) throw safeError('待修改的对象已变化。');
          if (request.entry.versionId && request.entry.versionId !== versionId) throw safeError('源对象版本已变化。');
          if (metadata && request.acceptNonAtomic !== true) throw safeError('必须明确确认元数据修改可能与远端并发修改冲突。');
          const size = boundedSize(headers['content-length']);
          if (size === null || size > maxObjectBytes * 10_000 || !storageClass || !['Standard', 'IA'].includes(storageClass) || !['Normal', 'Multipart'].includes(String(headers['x-oss-object-type'])))
            throw safeError('仅支持可核验的非归档普通对象。');
          const sourceAcl = aclValue((await oss.getACL(loc.path)).acl, true);
          if (!sourceAcl || !['private', 'default'].includes(sourceAcl)) throw safeError('不自动复制公开 ACL 对象。');
          if (sourceAcl === 'default' && ((await oss.getBucketACL(loc.container)).acl !== 'private' || (await destination.getBucketACL(dest.container)).acl !== 'private')) throw safeError('源或目标继承的 Bucket ACL 不可核验为私有。');
          const encryption = headers['x-oss-server-side-encryption'];
          if (encryption !== undefined && encryption !== 'AES256') throw safeError('此加密方式的属性无法安全保留。');
          if (headers['x-oss-object-worm-mode'] || headers['x-oss-object-worm-retain-until-date']) throw safeError('对象保留策略不允许此处修改。');
          const beforeTags = await oss.getObjectTagging(loc.path, versionId ? { versionId } : {});
          if (beforeTags.status !== 200 || !beforeTags.tag || typeof beforeTags.tag !== 'object') throw safeError('无法核验对象标签。');
          const preserved = ossMetadataPreservation(headers);
          if (preserved.unsupported.length) throw safeError('对象含无法安全保留的自定义元数据或属性。');
          const beforeMeta = preserved.editable;
          const afterMeta = { ...beforeMeta };
          let requestedClass = storageClass;
          if (request.kind === 'metadata') {
            if (!request.headers || typeof request.headers !== 'object' || Array.isArray(request.headers) || !validOssHeaderPatch(request.headers, request.removeHeaders)) throw safeError('元数据无效。');
            if (request.entry.modifiedAt && date(headers['last-modified']) !== request.entry.modifiedAt) throw safeError('对象修改时间已变化，请刷新后重新确认。');
            for (const key of request.removeHeaders ?? []) delete afterMeta[key];
            Object.assign(afterMeta, request.headers);
            if (request.storageClass) {
              if (!classes.includes(request.storageClass)) throw safeError('存储类型无效。');
              requestedClass = request.storageClass;
            }
            if (requestedClass === storageClass && JSON.stringify(afterMeta) === JSON.stringify(beforeMeta)) return result('completed', '对象已符合设置，未重复写入。');
          }
          if (metadata && size > 1024 ** 3 && requestedClass !== storageClass) throw safeError('大于1GiB的存储类型变更需要分片改写，本次不执行。');
          // SDK copy() 会为每个 header 自动追加 x-oss-copy-source-*。这里走同一固定 SDK 的签名请求器，精确设置官方字段。
          const copyHeaders: Record<string, string> = {
            'x-oss-copy-source': '/' + loc.container + '/' + encodeURIComponent(loc.path) + (versionId ? '?versionId=' + encodeURIComponent(versionId) : ''),
            'x-oss-copy-source-if-match': checkedEtag(request.entry.identity)!,
            'x-oss-object-acl': sourceAcl,
            'x-oss-storage-class': requestedClass,
            'x-oss-metadata-directive': metadata ? 'REPLACE' : 'COPY',
            'x-oss-tagging-directive': 'Copy',
            ...(encryption ? { 'x-oss-server-side-encryption': encryption } : {}),
            ...(metadata ? afterMeta : { 'x-oss-forbid-overwrite': check.existing ? 'false' : 'true' }),
          };
          // 在任何真实 PUT 前重新读目标版本模式和源身份。
          const fresh = await headChecked(oss, request.entry, loc.path);
          const freshMeta = ossMetadataPreservation(fresh);
          const freshTags = await oss.getObjectTagging(loc.path, versionId ? { versionId } : {});
          if (
            freshMeta.unsupported.length ||
            JSON.stringify(Object.entries(freshMeta.editable).sort()) !== JSON.stringify(Object.entries(beforeMeta).sort()) ||
            boundedSize(fresh['content-length']) !== size ||
            fresh['x-oss-storage-class'] !== storageClass ||
            fresh['x-oss-server-side-encryption'] !== encryption ||
            (fresh['x-oss-version-id'] ?? null) !== versionId ||
            aclValue((await oss.getACL(loc.path)).acl, true) !== sourceAcl ||
            freshTags.status !== 200 ||
            JSON.stringify(Object.entries(freshTags.tag).sort()) !== JSON.stringify(Object.entries(beforeTags.tag).sort())
          )
            throw safeError('对象属性已变化，请刷新后重新确认。');
          let returnedEtag: string | null;
          let returnedVersion: string | undefined;
          await verifyWrite(dest, signal, check);
          if (!metadata && size > 1024 ** 3) {
            // OSS 1.x 界面过去限制 5GB，服务端分片复制支持最多 10000 个 5GiB 分片。
            // 采用固定有界片数，服务端复制，无需本地缓存大文件。
            const partSize = Math.max(64 * 1024 ** 2, Math.ceil(size / 10000 / 1024 ** 2) * 1024 ** 2);
            if (partSize > maxObjectBytes || Math.ceil(size / partSize) > 10000) throw safeError('对象超出 OSS 分片复制上限。');
            try {
              await destination.head(dest.path);
              throw safeError('目标对象已存在。');
            } catch (error) {
              if (rawStatus(error) !== 404) throw error;
            }
            let uploadId: string | undefined;
            let completeSent = false;
            const tags = Object.entries(beforeTags.tag);
            if (tags.length > 10 || tags.some(([key, value]) => typeof value !== 'string' || key.length > 128 || value.length > 256)) throw safeError('对象标签无法无损复制。');
            const same = (left: Record<string, string>, right: Record<string, string>) => JSON.stringify(Object.entries(left).sort()) === JSON.stringify(Object.entries(right).sort());
            try {
              const initHeaders: Record<string, string> = {
                ...beforeMeta,
                'x-oss-forbid-overwrite': check.existing ? 'false' : 'true',
                'x-oss-storage-class': requestedClass,
                ...(encryption ? { 'x-oss-server-side-encryption': encryption } : {}),
                ...(tags.length ? { 'x-oss-tagging': tags.map(([key, value]) => encodeURIComponent(key) + '=' + encodeURIComponent(value)).join('&') } : {}),
              };
              sent = true;
              const init = await destination.initMultipartUpload(dest.path, { headers: initHeaders });
              if (init.bucket !== dest.container || init.name !== dest.path) throw safeError('分片复制初始化回执无法核验。');
              checkedUpload(dest, init.uploadId);
              uploadId = init.uploadId;
              const parts: OssPart[] = [];
              for (let start = 0, number = 1; start < size; start += partSize, number++) {
                throwIfAborted(signal);
                const end = Math.min(size - 1, start + partSize - 1);
                const part = await destination.request({
                  ...destination._objectRequestParams('PUT', dest.path, {
                    subres: { partNumber: number, uploadId },
                    headers: {
                      'x-oss-copy-source': copyHeaders['x-oss-copy-source'],
                      'x-oss-copy-source-if-match': copyHeaders['x-oss-copy-source-if-match'],
                      'x-oss-copy-source-range': 'bytes=' + start + '-' + end,
                    },
                  }),
                  xmlResponse: true,
                  successStatuses: [200],
                });
                const etag = checkedEtag(part.data?.ETag);
                // 官方说明错误范围可能返回整个源对象而不是报错，必须核对范围实际回执。
                if (
                  part.status !== 200 ||
                  !etag ||
                  part.headers['content-range'] !== 'bytes ' + start + '-' + end + '/' + size ||
                  (versionId && part.headers['x-oss-copy-source-version-id'] !== versionId) ||
                  (encryption && part.headers['x-oss-server-side-encryption'] !== encryption)
                )
                  throw safeError('分片复制回执不匹配。');
                parts.push({ number, etag, size: end - start + 1 });
              }
              let cursor: number | null = null;
              let count = 0;
              do {
                const page = await ossTransfer.listParts(dest, uploadId, cursor, signal);
                for (const actual of page.parts) {
                  const expected = parts[count++];
                  if (!expected || actual.number !== expected.number || actual.size !== expected.size || actual.etag !== expected.etag) throw safeError('实际分片与复制计划不匹配。');
                }
                cursor = page.nextCursor;
              } while (cursor !== null);
              if (count !== parts.length) throw safeError('复制分片不完整。');
              // 再次核验源当前对象与属性，防止元数据/ACL/标签仅更新而 ETag 不变。
              const current = await headChecked(oss, request.entry, loc.path);
              const currentTags = await oss.getObjectTagging(loc.path, versionId ? { versionId } : {});
              if (
                boundedSize(current['content-length']) !== size ||
                current['x-oss-storage-class'] !== storageClass ||
                current['x-oss-server-side-encryption'] !== encryption ||
                (current['x-oss-version-id'] ?? null) !== versionId ||
                !same(safeHeaders(current), beforeMeta) ||
                aclValue((await oss.getACL(loc.path)).acl, true) !== sourceAcl ||
                currentTags.status !== 200 ||
                !same(currentTags.tag, beforeTags.tag)
              )
                throw safeError('源对象属性已变化。');
              if (sourceAcl === 'default' && ((await oss.getBucketACL(loc.container)).acl !== 'private' || (await destination.getBucketACL(dest.container)).acl !== 'private')) throw safeError('继承的 Bucket ACL 已变化。');
              const writeHeaders = await verifyWrite(dest, signal, check);
              throwIfAborted(signal);
              completeSent = true;
              const completed = await completeParts(destination, dest, uploadId, parts, { ...writeHeaders, 'x-oss-object-acl': sourceAcl });
              acknowledged = true;
              returnedVersion = writtenVersion(completed.headers, check.versioning);
              returnedEtag = completed.etag;
            } catch (error) {
              // 在发起合并前才可尝试清理本次已核验的 uploadId。合并响应丢失时可能已成功，绝不盲目终止或删除源。
              if (uploadId && !completeSent) {
                const cleanup = new AbortController();
                const timer = setTimeout(() => cleanup.abort(), 5000);
                try {
                  await ossTransfer.abortUpload(dest, uploadId, cleanup.signal);
                  sent = false;
                  return result('failed', signal.aborted ? '复制已取消，已清理本次分片；源对象未删除。' : '复制未完成，本次分片已清理；源对象未删除。');
                } catch {
                  return result('unknown', '复制未完成，分片清理未确认；请在碎片管理中核对，源对象未删除。');
                } finally {
                  clearTimeout(timer);
                }
              }
              if (completeSent) {
                const status = rawStatus(error);
                if (!acknowledged && status && [400, 401, 403, 404, 409, 412].includes(status)) return result('failed', 'OSS 拒绝合并，可能仍有碎片；请核对目标和碎片，源对象未删除。');
                return result('unknown', '分片合并结果未确认，请刷新并核对目标与碎片；不会自动重试或删除源对象。');
              }
              throw error;
            }
          } else {
            sent = true;
            const copyResult = await destination.request({ ...destination._objectRequestParams('PUT', dest.path, { headers: copyHeaders }), xmlResponse: true, successStatuses: [200] });
            acknowledged = true;
            returnedVersion = writtenVersion(copyResult.headers, check.versioning);
            returnedEtag = checkedEtag(copyResult.data?.ETag);
            if (copyResult.status !== 200 || !returnedEtag) throw safeError('复制回执无法核验。');
          }
          const copiedEntry: FileManagerEntry = {
            name: dest.path.split('/').at(-1)!,
            kind: 'file',
            location: dest,
            size,
            identity: returnedEtag,
            versionId: returnedVersion,
            modifiedAt: null,
            storageClass: requestedClass,
            canRead: true,
            canCopy: true,
            canRename: false,
            canDelete: false,
          };
          const actual = await verifyWrittenHead(destination, dest.path, returnedEtag, size, returnedVersion);
          const actualTags = await destination.getObjectTagging(dest.path);
          const tagsEqual = JSON.stringify(Object.entries(beforeTags.tag).sort()) === JSON.stringify(Object.entries(actualTags.tag).sort());
          if (
            ossMetadataPreservation(actual).unsupported.length > 0 ||
            (typeof headers['x-oss-hash-crc64ecma'] === 'string' && typeof actual['x-oss-hash-crc64ecma'] === 'string' && headers['x-oss-hash-crc64ecma'] !== actual['x-oss-hash-crc64ecma']) ||
            actual['x-oss-storage-class'] !== requestedClass ||
            actual['x-oss-server-side-encryption'] !== encryption ||
            aclValue((await destination.getACL(dest.path)).acl, true) !== sourceAcl ||
            !tagsEqual ||
            JSON.stringify(Object.entries(safeHeaders(actual)).sort()) !== JSON.stringify(Object.entries(afterMeta).sort())
          )
            throw safeError('复制后属性无法完整核验；保留对象并刷新，不执行删除。');
          copiedEntry.modifiedAt = date(actual['last-modified']);
          return result('completed', metadata ? '对象属性已重新读取核验。' : '复制已核验，源对象未删除。', { destination: dest, copiedEntry, region: buckets.get(dest.container) });
        }
        default:
          throw safeError('不支持的 OSS 管理操作。');
      }
    } catch (error) {
      if (!mutation) throw browseFailure(error);
      const status = rawStatus(error);
      const known = Boolean(status && [400, 401, 403, 404, 409, 412].includes(status));
      return result(
        !sent || (!acknowledged && known) ? 'failed' : 'unknown',
        !sent && (error instanceof OssSafeError || error instanceof OssMutationBlocked)
          ? error.message
          : acknowledged
            ? 'OSS 已受理写入，但最终结果未核验；请刷新并核对，勿直接重试。'
            : sent
              ? noticeFor(error, true).message
              : 'OSS 管理操作未执行写入，请刷新并核对参数、权限与版本状态。',
      );
    } finally {
      if (mutation) mutationBusy = false;
    }
  }

  function checkedUpload(loc: FileManagerLocation, uploadId?: string) {
    const target = location(loc);
    if (!target.container || !eligibleKey(target.path) || (uploadId !== undefined && (!uploadId || typeof uploadId !== 'string' || uploadId.length > 4096 || Array.from(uploadId).some((c) => c.charCodeAt(0) < 32))))
      throw safeError('分片上传标识无效。');
    return target;
  }
  function parsePart(value: unknown): OssPart {
    if (!value || typeof value !== 'object') throw safeError('分片回执无法核验。');
    const raw = value as { PartNumber?: unknown; ETag?: unknown; Size?: unknown };
    const number = boundedSize(raw.PartNumber),
      etag = checkedEtag(raw.ETag),
      size = boundedSize(raw.Size);
    if (number === null || number < 1 || number > 10000 || !etag || size === null || size < 1 || size > maxObjectBytes) throw safeError('分片回执无法核验。');
    return { number, etag, size };
  }
  const ossTransfer: OssTransferPort = {
    inspectWrite,
    // 只取当前连接已核验的固定 Bucket 或列表中的地域，避免为目录授权额外请求桶级权限。
    bucketRegion: (name) => buckets.get(exactBucket(name))!,
    async bucketState(bucket, signal) {
      const name = exactBucket(bucket);
      return { region: buckets.get(name)!, versioning: await versioning(client(name, signal), name, true) };
    },
    async attributeDigest(entry, signal) {
      const loc = exactObject(entry),
        oss = client(loc.container, signal);
      const headers = await headChecked(oss, entry, loc.path, entry.versionId);
      const acl = aclValue((await oss.getACL(loc.path, entry.versionId ? ({ versionId: entry.versionId } as OSS.RequestOptions) : {})).acl, true);
      const tags = await oss.getObjectTagging(loc.path, entry.versionId ? { versionId: entry.versionId } : {});
      const meta = ossMetadataPreservation(headers),
        storage = headers['x-oss-storage-class'];
      if (
        !acl ||
        typeof storage !== 'string' ||
        !classes.includes(storage) ||
        tags.status !== 200 ||
        !tags.tag ||
        typeof tags.tag !== 'object' ||
        meta.unsupported.length ||
        headers['x-oss-object-worm-mode'] ||
        headers['x-oss-object-worm-retain-until-date']
      )
        throw safeError('OSS 对象属性无法完整核验，不能移动源对象。');
      const entries = Object.entries(tags.tag);
      if (entries.length > 10 || entries.some(([key, value]) => typeof value !== 'string' || key.length > 128 || value.length > 256)) throw safeError('OSS 对象属性无法完整核验，不能移动源对象。');
      const digest = createHash('sha256')
        .update(
          JSON.stringify([acl, storage, headers['x-oss-server-side-encryption'] ?? null, headers['x-oss-server-side-encryption-key-id'] ?? null, headers['x-oss-expiration'] ?? null, Object.entries(meta.editable).sort(), entries.sort()]),
        )
        .digest('hex');
      await headChecked(oss, entry, loc.path, entry.versionId);
      return digest;
    },
    async stat(input, signal) {
      const loc = checkedUpload(input);
      const response = await client(loc.container, signal).head(loc.path);
      const headers = response.res.headers as IncomingHttpHeaders;
      const identity = checkedEtag(headers.etag),
        size = boundedSize(headers['content-length']);
      if (!identity || size === null) throw safeError('OSS 对象版本已经变化，请刷新目录。');
      const versionId = typeof headers['x-oss-version-id'] === 'string' && headers['x-oss-version-id'] !== 'null' ? headers['x-oss-version-id'] : undefined;
      return {
        name: loc.path.split('/').filter(Boolean).at(-1)!,
        kind: 'file',
        location: loc,
        size,
        identity,
        modifiedAt: date(headers['last-modified']),
        canRead: true,
        canCopy: true,
        canRename: false,
        canDelete: false,
        ...(versionId ? { versionId } : {}),
      };
    },
    async beginUpload(input, signal, check) {
      const loc = checkedUpload(input),
        oss = client(loc.container, signal);
      if (check.location.container !== loc.container || check.location.path !== loc.path) throw new OssMutationBlocked(targetChanged);
      try {
        const initialized = await oss.initMultipartUpload(loc.path, { mime: 'application/octet-stream' });
        if (initialized.bucket !== loc.container || initialized.name !== loc.path) throw safeError('无法核验创建的上传任务。');
        checkedUpload(loc, initialized.uploadId);
        return initialized.uploadId;
      } catch (error) {
        throw noticeFor(error, true);
      }
    },
    async uploadPart(input, uploadId, partNo, bytes, size, signal) {
      const loc = checkedUpload(input, uploadId);
      if (!Number.isInteger(partNo) || partNo < 1 || partNo > 10000 || !Number.isSafeInteger(size) || size < 1 || size > maxObjectBytes || (Buffer.isBuffer(bytes) && bytes.length !== size)) throw safeError('分片数量或大小无效。');
      let data: Buffer | Readable = bytes;
      let checked: Transform | undefined;
      if (!Buffer.isBuffer(bytes)) {
        let count = 0;
        checked = new Transform({
          transform(chunk, _encoding, cb) {
            count += Buffer.byteLength(chunk);
            if (count > size) cb(safeError('分片源大小变化。'));
            else cb(null, chunk);
          },
          flush(cb) {
            cb(count === size ? undefined : safeError('分片源大小变化。'));
          },
        });
        bytes.once('error', (error) => checked!.destroy(error));
        data = bytes.pipe(checked);
      }
      const abort = () => {
        if (!Buffer.isBuffer(bytes)) bytes.destroy();
        checked?.destroy();
      };
      signal.addEventListener('abort', abort, { once: true });
      try {
        const uploaded = await client(loc.container, signal).uploadPart(loc.path, uploadId, partNo, data, 0, size);
        const etag = checkedEtag(uploaded.etag);
        if (!etag || uploaded.res.status !== 200 || uploaded.name !== loc.path) throw safeError('分片回执不可核验。');
        throwIfAborted(signal);
        return { number: partNo, etag, size };
      } catch (error) {
        abort();
        throw noticeFor(error, true);
      } finally {
        signal.removeEventListener('abort', abort);
      }
    },
    async listParts(input, uploadId, cursor, signal) {
      const loc = checkedUpload(input, uploadId);
      if (cursor !== null && (!Number.isInteger(cursor) || cursor < 1 || cursor > 10000)) throw safeError('分片游标无效。');
      try {
        const response = await client(loc.container, signal).listParts(loc.path, uploadId, { 'max-parts': 1000, 'part-number-marker': cursor ?? 0, 'encoding-type': 'url' });
        if (response.bucket !== loc.container || decodeURIComponent(response.name) !== loc.path || response.uploadId !== uploadId) throw safeError('分片上传标识无法核验。');
        const raw: unknown = response.parts;
        const parts = (Array.isArray(raw) ? raw : raw ? [raw] : []).map(parsePart);
        let last = cursor ?? 0;
        for (const part of parts) {
          if (part.number <= last) throw safeError('分片回执顺序无效。');
          last = part.number;
        }
        const truncated: unknown = response.isTruncated;
        if (![true, false, 'true', 'false'].includes(truncated as never)) throw safeError('分片分页状态无效。');
        const next = truncated === true || truncated === 'true' ? boundedSize(response.nextPartNumberMarker) : null;
        if ((truncated === true || truncated === 'true') && (next === null || next !== last || next <= (cursor ?? 0))) throw safeError('分片分页游标无效。');
        return { parts, nextCursor: next };
      } catch (error) {
        throw noticeFor(error);
      }
    },
    async completeUpload(input, uploadId, parts, signal, check) {
      const loc = checkedUpload(input, uploadId);
      if (!Array.isArray(parts) || parts.length < 1 || parts.length > 10000) throw safeError('分片清单无效。');
      let total = 0;
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        if (part.number !== i + 1 || checkedEtag(part.etag) !== part.etag || !Number.isSafeInteger(part.size) || part.size < 1 || part.size > maxObjectBytes || (i < parts.length - 1 && part.size < 100 * 1024))
          throw safeError('分片清单无效。');
        total += part.size;
      }
      const actual: OssPart[] = [];
      let cursor: number | null = null;
      do {
        const page = await ossTransfer.listParts(loc, uploadId, cursor, signal);
        actual.push(...page.parts);
        cursor = page.nextCursor;
        if (actual.length > parts.length) throw safeError('服务器分片清单已变化。');
      } while (cursor !== null);
      if (actual.length !== parts.length || actual.some((part, i) => part.number !== parts[i].number || part.etag !== parts[i].etag || part.size !== parts[i].size)) throw safeError('服务器分片清单与任务不一致。');
      const oss = client(loc.container, signal);
      const headers = await verifyWrite(loc, signal, check);
      let acknowledged = false;
      try {
        const completed = await completeParts(oss, loc, uploadId, parts, headers);
        acknowledged = true;
        const etag = completed.etag;
        const entry: FileManagerEntry = { name: loc.path.split('/').at(-1)!, kind: 'file', location: loc, size: total, modifiedAt: null, identity: etag, canRead: true, canCopy: true, canRename: false, canDelete: false };
        entry.versionId = writtenVersion(completed.headers, check.versioning);
        const head = await verifyWrittenHead(oss, loc.path, etag, total, entry.versionId);
        entry.modifiedAt = date(head['last-modified']);
        return { entry };
      } catch (error) {
        if (!acknowledged && rawStatus(error) === 409) throw new OssMutationBlocked(targetChanged);
        throw noticeFor(error, true);
      }
    },
    async abortUpload(input, uploadId, signal) {
      const loc = checkedUpload(input, uploadId);
      await ossTransfer.listParts(loc, uploadId, null, signal);
      try {
        await client(loc.container, signal).abortMultipartUpload(loc.path, uploadId);
      } catch (error) {
        throw noticeFor(error, true);
      }
    },
    async readRange(entry, start, end, signal) {
      const loc = exactObject(entry),
        etag = checkedEtag(entry.identity);
      if (entry.kind !== 'file' || !Number.isSafeInteger(entry.size) || entry.size === null || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end >= entry.size)
        throw safeError('下载分片范围无效。');
      const expected = end - start + 1;
      try {
        const response = await client(loc.container, signal).getStream(loc.path, { headers: { 'If-Match': etag!, Range: 'bytes=' + start + '-' + end }, ...(entry.versionId ? { subres: { versionId: entry.versionId } } : {}) });
        const headers = response.res.headers as IncomingHttpHeaders,
          stream = response.stream as Readable;
        if (
          !stream ||
          response.res.status !== 206 ||
          headers['content-range'] !== 'bytes ' + start + '-' + end + '/' + entry.size ||
          boundedSize(headers['content-length']) !== expected ||
          checkedEtag(headers.etag) !== etag ||
          (entry.versionId && headers['x-oss-version-id'] !== entry.versionId)
        ) {
          stream?.destroy();
          throw safeError('下载分片回执无法核验。');
        }
        let count = 0;
        const checked = new Transform({
          transform(chunk, _encoding, cb) {
            count += Buffer.byteLength(chunk);
            if (count > expected) cb(safeError('下载分片字节数不一致。'));
            else cb(null, chunk);
          },
          flush(cb) {
            cb(count === expected ? undefined : safeError('下载分片字节数不一致。'));
          },
        });
        const abort = () => {
          stream.destroy();
          checked.destroy(safeError('操作已取消。'));
        };
        signal.addEventListener('abort', abort, { once: true });
        stream.once('error', (error) => checked.destroy(error));
        checked.once('close', () => {
          signal.removeEventListener('abort', abort);
          stream.destroy();
        });
        if (signal.aborted) {
          stream.destroy();
          checked.destroy();
          throw safeError('操作已取消。');
        }
        stream.pipe(checked);
        return { stream: checked, size: expected, contentType: typeof headers['content-type'] === 'string' ? headers['content-type'] : undefined };
      } catch (error) {
        throw noticeFor(error);
      }
    },
  };

  async function writeText(entry: FileManagerEntry, destination: FileManagerLocation, bytes: Buffer, signal: AbortSignal, check: OssWriteCheck): Promise<OssTextSave> {
    const result = (status: OssTextSave['status'], message: string, created?: FileManagerEntry): OssTextSave => ({ kind: 'oss-text-save', status, message, ...(created ? { entry: created } : {}) });
    if (mutationBusy) return result('failed', '已有 OSS 管理操作正在进行。');
    mutationBusy = true;
    let sent = false,
      ack = false;
    try {
      decodeOssEditableText(bytes);
      const loc = exactObject(entry),
        dest = location(destination);
      if (entry.kind !== 'file' || !dest.container || !eligibleKey(dest.path) || (dest.container === loc.container && dest.path === loc.path) || buckets.get(dest.container) !== buckets.get(loc.container))
        throw safeError('另存目标必须为同地域的新对象，不能覆盖原文件。');
      const source = client(loc.container, signal),
        target = client(dest.container, signal),
        head = await headChecked(source, entry, loc.path),
        sourceMeta = ossMetadataPreservation(head);
      const storage = head['x-oss-storage-class'],
        encryption = head['x-oss-server-side-encryption'];
      if (
        sourceMeta.unsupported.length ||
        !['Normal', 'Multipart'].includes(String(head['x-oss-object-type'])) ||
        !['Standard', 'IA'].includes(String(storage)) ||
        (encryption !== undefined && encryption !== 'AES256') ||
        head['x-oss-object-worm-mode'] ||
        head['x-oss-object-worm-retain-until-date'] ||
        (head['content-encoding'] && head['content-encoding'] !== 'identity')
      )
        throw safeError('原文件的对象类型、加密或元数据无法安全保留。');
      const acl = aclValue((await source.getACL(loc.path)).acl, true);
      if (acl !== 'private' && !(acl === 'default' && (await source.getBucketACL(loc.container)).acl === 'private')) throw safeError('仅允许另存私有文本对象。');
      const tags = await source.getObjectTagging(loc.path);
      if (tags.status !== 200 || !tags.tag || typeof tags.tag !== 'object') throw safeError('无法核验源对象标签。');
      const list = Object.entries(tags.tag);
      if (list.length > 10 || list.some(([k, v]) => k.length > 128 || typeof v !== 'string' || v.length > 256)) throw safeError('无法保留源对象标签。');
      if (check.existing) throw safeError('另存目标已存在。');
      await verifyWrite(dest, signal, check);
      await headChecked(source, entry, loc.path);
      // 新对象明确私有、按纯 UTF-8 文本提供；原文件不改，也不会继承目标 Bucket 的公开 ACL。
      const newMeta: Record<string, string> = { ...sourceMeta.editable, 'content-type': 'text/plain; charset=utf-8' };
      delete newMeta['content-encoding'];
      sent = true;
      const created = await target.put(dest.path, bytes, {
        mime: 'text/plain; charset=utf-8',
        headers: {
          ...newMeta,
          'x-oss-object-acl': 'private',
          'x-oss-storage-class': String(storage),
          'x-oss-forbid-overwrite': 'true',
          ...(encryption ? { 'x-oss-server-side-encryption': encryption } : {}),
          ...(list.length ? { 'x-oss-tagging': list.map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&') } : {}),
        },
      });
      ack = true;
      const etag = checkedEtag((created.res.headers as IncomingHttpHeaders).etag);
      if (created.res.status !== 200 || !etag) throw safeError('无法核验文本写入回执。');
      const copied: FileManagerEntry = {
        name: dest.path.split('/').at(-1)!,
        kind: 'file',
        location: dest,
        size: bytes.length,
        identity: etag,
        versionId: writtenVersion(created.res.headers as IncomingHttpHeaders, check.versioning),
        modifiedAt: null,
        storageClass: String(storage),
        canRead: true,
        canCopy: true,
        canRename: false,
        canDelete: false,
      };
      const actual = await headChecked(target, copied, dest.path),
        actualMeta = ossMetadataPreservation(actual),
        actualTags = await target.getObjectTagging(dest.path);
      if (
        (copied.versionId && actual['x-oss-version-id'] !== copied.versionId) ||
        boundedSize(actual['content-length']) !== bytes.length ||
        actual['x-oss-server-side-encryption'] !== encryption ||
        actual['x-oss-storage-class'] !== storage ||
        actualMeta.unsupported.length ||
        JSON.stringify(Object.entries(actualMeta.editable).sort()) !== JSON.stringify(Object.entries(newMeta).sort()) ||
        aclValue((await target.getACL(dest.path)).acl, true) !== 'private' ||
        actualTags.status !== 200 ||
        JSON.stringify(Object.entries(actualTags.tag).sort()) !== JSON.stringify(list.sort())
      )
        throw safeError('新文本对象的属性未能完整核验。');
      const stream = await target.getStream(dest.path, { headers: { 'If-Match': etag } });
      if (stream.res.status !== 200 || checkedEtag((stream.res.headers as IncomingHttpHeaders).etag) !== etag || !stream.stream) {
        (stream.stream as Readable | undefined)?.destroy();
        throw safeError('文本对象回读不可核验。');
      }
      const actualBytes = await collectOssEditableText(stream.stream as Readable, bytes.length, signal);
      if (ossTextDigest(actualBytes) !== ossTextDigest(bytes)) throw safeError('文本内容回读不一致。');
      copied.modifiedAt = date(actual['last-modified']);
      return result('completed', '已另存为私有 UTF-8 文本并核验内容，原文件未修改。', copied);
    } catch (error) {
      const status = rawStatus(error),
        known = Boolean(status && [400, 401, 403, 404, 409, 412].includes(status));
      return result(!sent || (!ack && known) ? 'failed' : 'unknown', !sent && error instanceof OssSafeError ? error.message : sent ? noticeFor(error, true).message : '无法核验另存条件，原文件未修改。');
    } finally {
      mutationBusy = false;
    }
  }

  async function officePreview(entry: FileManagerEntry, signal: AbortSignal) {
    if (!custom?.cname || config.requesterPays || entry.kind !== 'file' || !entry.canRead || !isOfficePreviewObject(entry.location.path)) throw safeError('Office 预览需要已经绑定 IMM 的同地域 OSS HTTPS 自定义域名。');
    const loc = exactObject(entry),
      oss = client(loc.container, signal),
      identity = checkedEtag(entry.identity)!;
    if (config.expiresAt && Date.now() + officePreviewTtlSeconds * 1000 >= Date.parse(config.expiresAt)) throw safeError('OSS 凭据即将过期，请更新后重试。');
    if (entry.size === null || entry.size > maxOfficePreviewBytes) throw safeError('Office 在线预览仅支持不超过 200 MB 的可核验对象。');
    const head = await headChecked(oss, entry, loc.path);
    if (boundedSize(head['content-length']) !== entry.size) throw safeError('Office 预览对象大小已变化，刷新后重试。');
    if (!['Normal', 'Multipart', 'Appendable'].includes(String(head['x-oss-object-type']))) throw safeError('Office 预览对象类型不可核验。');
    const actualVersion = typeof head['x-oss-version-id'] === 'string' && head['x-oss-version-id'] !== 'null' ? head['x-oss-version-id'] : undefined;
    const selectedRegion = buckets.get(loc.container)!;
    throwIfAborted(signal);
    const url = await signOfficePreview({ endpoint: custom.endpoint, key: loc.path, region: selectedRegion, identity, versionId: actualVersion }, (method, ttl, options, key, headers) =>
      oss.signatureUrlV4(method, ttl, options, key, headers),
    );
    throwIfAborted(signal);
    return { url, region: selectedRegion, identity };
  }

  async function versionRead(input: FileManagerLocation, versionId: string, etagValue: string, size: number, signal: AbortSignal) {
    const loc = location(input),
      etag = checkedEtag(etagValue);
    if (!loc.container || !eligibleKey(loc.path) || !etag || !versionId || versionId.length > 1024 || !Number.isSafeInteger(size) || size < 0) throw safeError('OSS 历史版本读取不可核验。');
    const result = await client(loc.container, signal).getStream(loc.path, { subres: { versionId }, headers: { 'If-Match': etag } } as OSS.GetStreamOptions & { subres: Record<string, string> });
    const headers = result.res.headers as IncomingHttpHeaders,
      stream = result.stream as Readable | undefined;
    if (!stream || result.res.status !== 200 || headers['x-oss-version-id'] !== versionId || checkedEtag(headers.etag) !== etag || boundedSize(headers['content-length']) !== size) {
      stream?.destroy();
      throw safeError('OSS 历史版本读取不可核验。');
    }
    const abort = () => stream.destroy(safeError('操作已取消。'));
    signal.addEventListener('abort', abort, { once: true });
    stream.once('close', () => signal.removeEventListener('abort', abort));
    return { stream, size, contentType: typeof headers['content-type'] === 'string' ? headers['content-type'] : undefined };
  }
  function versionSession(input: FileManagerLocation, scope: OssVersionScope, fence: OssVersionWriteFence, secret: Buffer, assertCurrent: (scope: OssVersionScope) => Promise<void>, signal: AbortSignal) {
    const loc = location(input);
    if (!loc.container || !eligibleKey(loc.path) || loc.path.endsWith('/') || scope.bucket !== loc.container || scope.prefix !== fixedPrefix) throw safeError('OSS 历史版本范围不可核验。');
    async function verify(key = loc.path) {
      if (key !== loc.path) throw safeError('OSS 历史版本范围不可核验。');
      throwIfAborted(signal);
      await assertCurrent(scope);
      assertOssCredentialCurrent(config);
    }
    const snapshot = settings();
    async function vl() {
      await verify();
      return settingsContext.run(snapshot, () => client(loc.container, signal));
    }
    async function facts(key: string, id: string): Promise<VersionFacts> {
      await verify(key);
      const oss = await vl();
      const head = await oss.head(key, { versionId: id } as OSS.HeadObjectOptions);
      const h = head.res.headers as IncomingHttpHeaders,
        etag = checkedEtag(h.etag),
        size = boundedSize(h['content-length']),
        typ = h['x-oss-object-type'];
      if (head.res.status !== 200 || h['x-oss-version-id'] !== id || !etag || size === null || !['Normal', 'Multipart'].includes(String(typ)) || h['x-oss-object-worm-mode'] || h['x-oss-object-worm-retain-until-date'])
        throw safeError('OSS 历史版本属性不可核验。');
      const filtered = ossMetadataPreservation(h);
      if (filtered.unsupported.length) throw safeError('OSS 历史版本存在不支持的元数据。');
      const metadata: Record<string, string> = { ...filtered.editable };
      for (const name of ['x-oss-storage-class', 'x-oss-server-side-encryption', 'x-oss-server-side-encryption-key-id']) {
        const value = h[name];
        if (value !== undefined) {
          if (typeof value !== 'string') throw safeError('OSS 历史版本属性不可核验。');
          metadata[name] = value;
        }
      }
      const acl = aclValue((await oss.getACL(key, { versionId: id } as OSS.RequestOptions)).acl, true);
      const tagging = await oss.getObjectTagging(key, { versionId: id });
      if (acl === 'default' && (await oss.getBucketACL(loc.container)).acl !== 'private') throw safeError('OSS 版本默认访问权限未能核验为私有。');
      if (!acl || tagging.status !== 200 || !tagging.tag || Object.entries(tagging.tag).some(([k, v]) => k.length > 128 || typeof v !== 'string' || v.length > 256)) throw safeError('OSS 历史版本 ACL 或标签不可核验。');
      return { versionId: id, etag, size, type: typ as 'Normal' | 'Multipart', metadata, acl, tags: tagging.tag };
    }
    return new OssVersionSession(
      scope,
      {
        assertCurrent: async () => verify(),
        listRaw: async (key, marker, maxKeys) => {
          await verify(key);
          const oss = await vl();
          const params = oss._objectRequestParams('GET', '', { headers: {}, subres: { versions: '' } });
          const result = await oss.request({
            ...params,
            query: { prefix: key, 'max-keys': maxKeys, ...(marker ? { 'key-marker': marker.keyMarker, 'version-id-marker': marker.versionIdMarker } : {}) },
            xmlResponse: true,
            successStatuses: [200],
          });
          if (result.status !== 200 || !result.data) throw safeError('OSS 历史版本列表不可核验。');
          return result.data as unknown as RawVersionPage;
        },
        versionStatus: async () => {
          const mode = await versioning(await vl(), loc.container);
          if (mode === 'unknown') throw safeError('OSS 版本控制状态不可核验。');
          return mode === 'enabled' ? 'Enabled' : mode === 'suspended' ? 'Suspended' : 'Disabled';
        },
        headVersion: facts,
        getVersion: async (key, id, etag) => {
          await verify(key);
          const info = await facts(key, id);
          if (info.size > 5 * 1024 * 1024) throw safeError('OSS 文本大小超过上限。');
          const read = await versionRead(loc, id, etag, info.size, signal);
          try {
            const bytes = await collectOssEditableText(read.stream, info.size, signal);
            return { bytes, versionId: id, etag: info.etag };
          } finally {
            read.stream.destroy();
          }
        },
        removeVersion: async (key, id) => {
          await verify(key);
          const result = await (await vl()).delete(key, { versionId: id } as OSS.RequestOptions);
          const h = result.res.headers as IncomingHttpHeaders;
          if (result.res.status !== 204 || typeof h['x-oss-version-id'] !== 'string') throw safeError('OSS 版本删除回执不可核验。');
          return { versionId: h['x-oss-version-id'], deleteMarker: h['x-oss-delete-marker'] === 'true' };
        },
        copyVersion: async (key, id, headers) => {
          await verify(key);
          const oss = await vl();
          const result = await oss.request({
            ...oss._objectRequestParams('PUT', key, { headers: { ...headers, 'x-oss-copy-source': '/' + loc.container + '/' + encodeURIComponent(key) + '?versionId=' + encodeURIComponent(id) } }),
            xmlResponse: true,
            successStatuses: [200],
          });
          const versionId = result.headers['x-oss-version-id'],
            etag = checkedEtag(result.data?.ETag);
          if (result.status !== 200 || typeof versionId !== 'string' || result.headers['x-oss-copy-source-version-id'] !== id || !etag) throw safeError('OSS 历史恢复回执不可核验。');
          return { versionId, etag };
        },
        putVersion: async (key, bytes, headers) => {
          await verify(key);
          decodeOssEditableText(bytes);
          const result = await (await vl()).put(key, Buffer.from(bytes), { mime: headers['content-type'], headers });
          const h = result.res.headers as IncomingHttpHeaders,
            versionId = h['x-oss-version-id'],
            etag = checkedEtag(h.etag);
          if (result.res.status !== 200 || typeof versionId !== 'string' || !etag) throw safeError('OSS 文本版本回执不可核验。');
          return { versionId, etag };
        },
      },
      fence,
      secret,
    );
  }

  // 目录与前缀查询使用同一套解码规则。递归枚举保留完整 key 和目录标记，供批量操作逐项核验。
  async function objectPage(oss: ServiceClient, loc: FileManagerLocation, kind: QueryKind, cursor?: string | null) {
    const pageSize = settings().objectsPerPage;
    const token = cursorToken(kind, loc, pageSize, cursor);
    const grouped = kind !== 'search';
    const page = await oss.listV2({
      ...prefixQuery(loc.path),
      ...(grouped ? { delimiter: '/' } : {}),
      'max-keys': pageSize,
      'encoding-type': 'url',
      ...(token ? { 'continuation-token': token } : {}),
    });
    const parent = grouped ? loc.path.slice(0, loc.path.lastIndexOf('/') + 1) : '';
    const entries: FileManagerEntry[] = [];
    const seen = new Set<string>();
    const addPrefix = (key: string) => {
      if (!key.startsWith(loc.path) || key === parent || key === '/' || !key.endsWith('/') || key.slice(parent.length, -1).includes('/') || seen.has(key)) return;
      seen.add(key);
      entries.push({ name: key.slice(parent.length, -1) || '/', kind: 'directory', location: { container: loc.container, path: key }, size: null, modifiedAt: null, identity: null, canRead: true, canRename: false, canDelete: false });
    };
    if (grouped) for (const prefix of page.prefixes ?? []) addPrefix(decodeURIComponent(prefix));
    for (const obj of page.objects ?? []) {
      const key = decodeURIComponent(obj.name);
      if (!key.startsWith(loc.path)) throw safeError('OSS 列表回执超出指定前缀。');
      if (grouped) {
        if (key === parent) continue;
        if (key.endsWith('/') && obj.size === 0) {
          addPrefix(key);
          continue;
        }
        if (key.slice(parent.length).includes('/')) continue;
      }
      const identity = checkedEtag(obj.etag);
      const readable = Boolean(identity && eligibleKey(key) && ['Normal', 'Multipart', 'Appendable'].includes(obj.type));
      entries.push({
        name: key.slice(parent.length),
        kind: obj.type === 'Symlink' && identity && eligibleKey(key) ? 'link' : readable ? 'file' : 'other',
        location: { container: loc.container, path: key },
        size: boundedSize(obj.size),
        modifiedAt: date(obj.lastModified),
        identity,
        storageClass: obj.storageClass,
        canRead: readable,
        canCopy: readable,
        canRename: false,
        canDelete: false,
      });
    }
    if (page.isTruncated && (!page.nextContinuationToken || page.nextContinuationToken === token)) throw safeError('OSS 分页回执无效。');
    return { entries, nextCursor: page.isTruncated ? cursorFor(kind, loc, pageSize, page.nextContinuationToken) : null };
  }

  const list: FileManagerAdapter['list'] = async (input, cursor, signal) => {
    const loc = location({ ...input, path: scopedPath(input.path, true) });
    try {
      if (!loc.container) {
        if (cursor && !validToken(cursor)) throw safeError('OSS Bucket 分页游标无效。');
        const result = (await client('', signal).listBuckets({ 'max-keys': 100, ...(cursor ? { marker: cursor } : {}) })) as unknown as { buckets: OSS.Bucket[] | null; isTruncated: boolean; nextMarker?: string };
        const entries: FileManagerEntry[] = [];
        for (const row of result.buckets ?? []) {
          const id = bucket(row.name);
          const r = region(row.region);
          buckets.set(id, r);
          entries.push({
            name: id,
            kind: 'bucket',
            location: { container: id, path: '' },
            region: r,
            createdAt: date(row.creationDate),
            storageClass: classes.includes(row.StorageClass) ? row.StorageClass : undefined,
            size: null,
            modifiedAt: null,
            identity: null,
            canRead: true,
            canRename: false,
            canDelete: false,
          });
        }
        throwIfAborted(signal);
        if (result.isTruncated && (!result.nextMarker || result.nextMarker === cursor)) throw safeError('OSS Bucket 分页回执无效。');
        return { entries, nextCursor: result.isTruncated ? result.nextMarker! : null, canCreateDirectory: false, canUpload: false };
      }
      if (loc.path && !loc.path.endsWith('/')) throw safeError('OSS 前缀无效。');
      const oss = client(loc.container, signal);
      const page = await objectPage(oss, loc, 'list', cursor);
      const canWrite = !loc.path || eligibleKey(loc.path);
      throwIfAborted(signal);
      return {
        ...page,
        canCreateDirectory: canWrite,
        canUpload: canWrite,
        region: buckets.get(loc.container),
        ...(canWrite ? {} : { notice: '当前 OSS 路径无法安全写入。' }),
      };
    } catch (error) {
      if (signal.aborted) throw safeError('操作已取消。');
      throw browseFailure(error);
    }
  };
  const baseAdapter: FileManagerAdapter = {
    manage: (request, signal, review) => connectionProbeContext.run({}, () => manage(request, signal, review)),
    async testOssConnection(signal) {
      const probe: { network?: ReturnType<typeof connectionNetworkCode> } = {};
      return connectionProbeContext.run(probe, async () => {
        try {
          // 只验证实际浏览所需的权限，不请求版本控制信息或任何对象正文。
          if (fixedBucket) {
            const page = await client(fixedBucket, signal).listV2({ ...prefixQuery(fixedPrefix), delimiter: '/', 'max-keys': 1, 'encoding-type': 'url' });
            if (page.res.status !== 200 || !Number.isSafeInteger(page.keyCount) || page.keyCount < 0 || page.keyCount > 1 || typeof page.isTruncated !== 'boolean') return 'unknown';
          } else {
            const page = (await client('', signal).listBuckets({ 'max-keys': 1 })) as { buckets?: unknown; isTruncated?: unknown; res?: { status?: number } };
            if (page.res?.status !== 200 || typeof page.isTruncated !== 'boolean' || (page.buckets !== null && (!Array.isArray(page.buckets) || page.buckets.length > 1))) return 'unknown';
          }
          return signal.aborted ? 'timeout' : 'ok';
        } catch (error) {
          return signal.aborted ? 'timeout' : (probe.network ?? connectionNetworkCode(error));
        }
      });
    },
    ossVersions: versionSession,
    ossVersionRead: versionRead,
    ossTransfer,
    ossOfficePreview: officePreview,
    ossWriteText: writeText,
    list: (input, cursor, signal) => connectionProbeContext.run({}, () => list(input, cursor, signal)),
    child,
    async read(entry, signal) {
      const loc = location(entry.location);
      const etag = checkedEtag(entry.identity);
      if (!loc.container || entry.kind !== 'file' || !eligibleKey(loc.path) || !etag) throw safeError('当前 OSS 对象无法安全读取。');
      try {
        const result = await client(loc.container, signal).getStream(loc.path, { headers: { 'If-Match': etag }, ...(entry.versionId ? { subres: { versionId: entry.versionId } } : {}) });
        const headers = result.res.headers as IncomingHttpHeaders;
        const stream = result.stream as Readable | undefined;
        if (signal.aborted || result.res.status !== 200 || !stream || checkedEtag(headers.etag) !== etag || (entry.versionId && headers['x-oss-version-id'] !== entry.versionId)) {
          stream?.destroy();
          throw safeError('OSS 对象已变化或下载回执不可核验。');
        }
        const abort = () => stream.destroy(safeError('操作已取消。'));
        signal.addEventListener('abort', abort, { once: true });
        stream.once('close', () => signal.removeEventListener('abort', abort));
        return { stream, size: boundedSize(headers['content-length']), contentType: typeof headers['content-type'] === 'string' ? headers['content-type'] : undefined };
      } catch (error) {
        if (signal.aborted) throw safeError('操作已取消。');
        throw noticeFor(error);
      }
    },
    write: (target: FileManagerLocation, input: FileManagerWriteInput) => put(target, input.stream, input.size, input.signal, input.ossCheck),
    mkdir: (parent, name, signal) => put(child(parent, name, 'directory'), Readable.from([]), 0, signal),
    async rename() {
      throw safeError('OSS 暂不支持可验证、无覆盖的安全重命名。');
    },
    async remove() {
      throw safeError('OSS 暂不支持可核验版本条件的安全删除。');
    },
  };
  baseAdapter.withOssSettings = (input) => {
    const snapshot = checkedSettings(input);
    const run = <T>(fn: () => T): T => settingsContext.run(snapshot, fn);
    return {
      ...baseAdapter,
      list: (loc, cursor, signal) => run(() => baseAdapter.list(loc, cursor, signal)),
      manage: (request, signal, review) => run(() => baseAdapter.manage!(request, signal, review)),
      ossVersions: (loc, scope, fence, secret, current, signal) => run(() => versionSession(loc, scope, fence, secret, current, signal)),
      ossVersionRead: (loc, id, etag, size, signal) => run(() => versionRead(loc, id, etag, size, signal)),
      ossWriteText: (entry, dest, bytes, signal, check) => run(() => writeText(entry, dest, bytes, signal, check)),
      ossOfficePreview: (entry, signal) => run(() => officePreview(entry, signal)),
      read: (entry, signal) => run(() => baseAdapter.read(entry, signal)),
      write: (loc, input) => run(() => baseAdapter.write(loc, input)),
      mkdir: (loc, name, signal) => run(() => baseAdapter.mkdir(loc, name, signal)),
      ossTransfer: {
        attributeDigest: (entry, signal) => run(() => ossTransfer.attributeDigest!(entry, signal)),
        stat: (loc, signal) => run(() => ossTransfer.stat!(loc, signal)),
        bucketRegion: ossTransfer.bucketRegion,
        bucketState: (bucket, signal) => run(() => ossTransfer.bucketState(bucket, signal)),
        inspectWrite: (loc, signal) => run(() => inspectWrite(loc, signal)),
        beginUpload: (loc, signal, check) => run(() => ossTransfer.beginUpload(loc, signal, check)),
        uploadPart: (loc, id, no, bytes, size, signal) => run(() => ossTransfer.uploadPart(loc, id, no, bytes, size, signal)),
        listParts: (loc, id, cursor, signal) => run(() => ossTransfer.listParts(loc, id, cursor, signal)),
        completeUpload: (loc, id, parts, signal, check) => run(() => ossTransfer.completeUpload(loc, id, parts, signal, check)),
        abortUpload: (loc, id, signal) => run(() => ossTransfer.abortUpload(loc, id, signal)),
        readRange: (entry, start, end, signal) => run(() => ossTransfer.readRange(entry, start, end, signal)),
      },
    };
  };
  return baseAdapter;
}
