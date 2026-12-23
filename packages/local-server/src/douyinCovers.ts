import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { withVerifiedDirectNetworkRoute } from './networkProxyRuntime.js';

const host = 'p3-dy.byteimg.com';
const maxBytes = 1024 * 1024;
const lifetimeMs = 5 * 60_000;
const blocked = new BlockList();
for (const cidr of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
]) {
  const [address, prefix] = cidr.split('/');
  blocked.addSubnet(address, Number(prefix), 'ipv4');
}
type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue | undefined => (value && typeof value === 'object' && !Array.isArray(value) ? (value as RecordValue) : undefined);
const pick = (value: RecordValue | undefined, keys: readonly string[]) => keys.map((key) => value?.[key]).find((item) => item !== undefined && item !== null);
const coverFields = ['cover', 'Cover', 'cover_url', 'coverUrl', 'CoverUrl', 'CoverURL'];
const listFields = ['AwemeList', 'aweme_list', 'Items', 'item_list', 'list', 'items', 'videos', 'video_list', 'publish_list', 'collect_list', 'data_list', 'results', 'records'];
export const isDouyinCoverField = (key: string) => /^(?:cover(?:_?url|_?ref|_?image)?|origin_?cover|dynamic_?cover)$/iu.test(key);

export function trustedDouyinCover(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 1024 || !/^https:\/\/p3-dy\.byteimg\.com\/img\/[A-Za-z0-9_~./-]+\.(?:jpe?g|png)$/u.test(value)) return undefined;
  const url = new URL(value);
  if (url.host !== host || url.href !== value || url.pathname.split('/').some((segment) => segment === '.' || segment === '..')) return undefined;
  return url.pathname;
}

function coverPath(item: RecordValue): string | undefined {
  const info = record(pick(item, ['ItemInfo', 'item_info', 'AwemeInfo', 'aweme_info']));
  const base = record(pick(info, ['BaseInfo', 'base_info']));
  const identity = pick(base, ['Id', 'item_id', 'itemId', 'aweme_id', 'awemeId', 'video_id', 'videoId', 'id']) ?? pick(item, ['Id', 'item_id', 'itemId', 'aweme_id', 'awemeId', 'video_id', 'videoId', 'id']);
  if (!(typeof identity === 'string' && /^[1-9]\d{0,31}$/u.test(identity)) && !(typeof identity === 'number' && Number.isSafeInteger(identity) && identity > 0)) return undefined;
  for (const source of [base, info, item]) {
    for (const field of coverFields) {
      const value = source?.[field];
      const direct = trustedDouyinCover(value);
      if (direct) return direct;
      const nested = record(value);
      if (!nested) continue;
      const url = trustedDouyinCover(pick(nested, ['url', 'Url', 'URL']));
      if (url) return url;
      const urls = pick(nested, ['url_list', 'urlList', 'UrlList']);
      if (Array.isArray(urls) && urls.length <= 8) {
        for (const entry of urls) {
          const candidate = trustedDouyinCover(entry);
          if (candidate) return candidate;
        }
      }
    }
  }
  return undefined;
}

function page(value: unknown, depth = 0): { items: unknown[]; cursor?: string } | undefined {
  if (Array.isArray(value)) return { items: value };
  const obj = record(value);
  if (!obj || depth > 5) return undefined;
  const rawCursor = pick(obj, ['Cursor', 'cursor', 'next_cursor', 'nextCursor']);
  const cursor = (typeof rawCursor === 'string' && /^[1-9]\d{0,18}$/u.test(rawCursor)) || (typeof rawCursor === 'number' && Number.isSafeInteger(rawCursor) && rawCursor > 0) ? String(rawCursor) : undefined;
  const items = pick(obj, listFields);
  if (Array.isArray(items)) return { items, cursor };
  for (const key of ['data', 'Data', 'result']) {
    const nested = page(obj[key], depth + 1);
    if (nested) return { ...nested, cursor: cursor ?? nested.cursor };
  }
  return undefined;
}

function dimensionOK(width: number, height: number) {
  return width > 0 && height > 0 && width <= 2048 && height <= 2048;
}
export function safeCoverDataUrl(bytes: Buffer, mime: string): string | undefined {
  if (bytes.length < 24 || bytes.length > maxBytes) return undefined;
  if (mime === 'image/png') {
    if (
      !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      bytes.readUInt32BE(8) !== 13 ||
      bytes.toString('ascii', 12, 16) !== 'IHDR' ||
      !dimensionOK(bytes.readUInt32BE(16), bytes.readUInt32BE(20)) ||
      bytes.toString('ascii', bytes.length - 8, bytes.length - 4) !== 'IEND'
    )
      return undefined;
  } else if (mime === 'image/jpeg') {
    if (bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return undefined;
    let offset = 2,
      dimensions = false;
    while (offset + 4 <= bytes.length) {
      if (bytes[offset++] !== 0xff) return undefined;
      while (bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++];
      if (marker === 0xda) break;
      if (offset + 2 > bytes.length) return undefined;
      const length = bytes.readUInt16BE(offset);
      if (length < 2 || offset + length > bytes.length) return undefined;
      if ([0xc0, 0xc1, 0xc2].includes(marker)) {
        if (length < 8 || !dimensionOK(bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3))) return undefined;
        dimensions = true;
      }
      offset += length;
    }
    if (!dimensions) return undefined;
  } else return undefined;
  return `data:${mime};base64,${bytes.toString('base64')}`;
}

async function download(path: string, signal: AbortSignal): Promise<string | undefined> {
  const target = new URL(`https://${host}${path}`);
  // Core 的回环代理环境即使直连也存在。以实际运行的出口规则为准，不读取该桥接变量猜测策略。
  return withVerifiedDirectNetworkRoute(target, signal, async (signal, verify) => {
    const addresses = await lookup(host, { all: true, family: 4 });
    if (!(await verify()) || signal.aborted || !addresses.length || addresses.some(({ address, family }) => family !== 4 || isIP(address) !== 4 || blocked.check(address, 'ipv4'))) return undefined;
    return new Promise<string | undefined>((resolve) => {
      const req = request(
        { hostname: addresses[0].address, servername: host, rejectUnauthorized: true, port: 443, path, method: 'GET', headers: { Host: host, Accept: 'image/png,image/jpeg', 'Accept-Encoding': 'identity' }, agent: false, signal },
        (response) => {
          const mime = response.headers['content-type'];
          const length = response.headers['content-length'];
          if (
            response.statusCode !== 200 ||
            (mime !== 'image/png' && mime !== 'image/jpeg') ||
            (length !== undefined && (!/^\d+$/u.test(length) || Number(length) > maxBytes)) ||
            (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity')
          ) {
            response.destroy();
            resolve(undefined);
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > maxBytes) {
              response.destroy();
              resolve(undefined);
            } else chunks.push(chunk);
          });
          response.on('end', () => resolve(response.complete ? safeCoverDataUrl(Buffer.concat(chunks), mime) : undefined));
          response.on('error', () => resolve(undefined));
          response.on('aborted', () => resolve(undefined));
        },
      );
      req.on('error', () => resolve(undefined));
      req.end();
    });
  });
}

export function createDouyinCoverRegistry(fetchCover = download) {
  const entries = new Map<string, { path: string; expires: number; kind: string; controller?: AbortController; image?: string }>();
  const queries = new Map<string, { min?: string; count?: string; cursor?: string }>();
  let running = 0;
  function remove(ref: string) {
    entries.get(ref)?.controller?.abort();
    entries.delete(ref);
  }
  function clear(kind?: string) {
    for (const [ref, entry] of entries) if (!kind || entry.kind === kind) remove(ref);
    if (kind) queries.delete(kind);
    else queries.clear();
  }
  function prune() {
    for (const [ref, entry] of entries) if (entry.expires <= Date.now()) remove(ref);
  }
  function register(data: unknown, args: string[]): WeakMap<object, string> {
    const tags = new WeakMap<object, string>();
    const kind = args[0],
      result = page(data);
    const arg = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
    const previous = queries.get(kind),
      min = arg('--min-time'),
      count = arg('--count');
    if (!previous?.cursor || previous.cursor !== arg('--max-time') || previous.min !== min || previous.count !== count) clear(kind);
    queries.set(kind, { min, count, cursor: result?.cursor });
    prune();
    for (const value of result?.items.slice(0, 30) ?? []) {
      const item = record(value),
        path = item && coverPath(item);
      if (!item || !path) continue;
      while (entries.size >= 180) {
        const oldest = entries.keys().next().value;
        if (!oldest) break;
        remove(oldest);
      }
      const ref = randomBytes(16).toString('hex');
      entries.set(ref, { path, expires: Date.now() + lifetimeMs, kind });
      tags.set(item, ref);
    }
    return tags;
  }
  async function get(ref: string): Promise<string | undefined> {
    prune();
    const entry = entries.get(ref);
    if (!entry || entry.controller || running >= 4) return undefined;
    if (entry.image) return entry.image;
    const controller = new AbortController();
    entry.controller = controller;
    running++;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const image = await Promise.race([
        fetchCover(entry.path, controller.signal),
        new Promise<undefined>((resolve) => {
          timeout = setTimeout(() => {
            controller.abort();
            resolve(undefined);
          }, 6000);
        }),
      ]);
      if (controller.signal.aborted || entries.get(ref) !== entry || entry.expires <= Date.now()) return undefined;
      // 不缓存失败，缓存最多 180 条短期能力；实际图片只保留当前有限几张。
      if (image && [...entries.values()].filter((item) => item.image).length < 12) entry.image = image;
      return image;
    } catch {
      return undefined;
    } finally {
      if (timeout) clearTimeout(timeout);
      entry.controller = undefined;
      running--;
    }
  }
  return { register, clear, get };
}
