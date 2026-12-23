import { isIP } from 'node:net';

type Candidate = Map<string, unknown>;
const maximumBytes = 1024 * 1024;
const maximumLineBytes = 16 * 1024;
const schemes = /^(?:ss|ssr|vless|vmess|trojan|hysteria2?|hy2|tuic|socks5?|http|https|wireguard|wg|snell|anytls|ssh):\/\//iu;
function invalidCharacters(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || (code >= 0xd800 && code <= 0xdfff)) return true;
  }
  return false;
}
const invalid = (): never => {
  throw new Error('链接参数不受支持。');
};

function decoded(value: string): string {
  const result = decodeURIComponent(value);
  if (invalidCharacters(result)) invalid();
  return result;
}

/** Node 的 Buffer 解码默认忽略无效字符。先检查标准/URL-safe 字母表和唯一编码，再严格验证 UTF-8。 */
function base64(value: string, limit: number): string {
  if (!value || value.length > Math.ceil(limit / 3) * 4 + 4 || !/^[A-Za-z0-9+/_-]+={0,2}$/u.test(value) || (/[+/]/u.test(value) && /[_-]/u.test(value))) return invalid();
  const normalized = value.replace(/-/gu, '+').replace(/_/gu, '/');
  const bytes = Buffer.from(normalized, 'base64');
  const canonical = bytes.toString('base64');
  if (bytes.length > limit || (normalized !== canonical && normalized !== canonical.replace(/=+$/u, ''))) return invalid();
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

function endpoint(value: string): { server: string; port: number } {
  const match = /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+):(\d{1,5})$/u.exec(value);
  if (!match) return invalid();
  const server = match[1];
  const port = Number(match[2]);
  if (server.startsWith('[') && isIP(server.slice(1, -1)) !== 6) return invalid();
  if (port < 1 || port > 65535) return invalid();
  return { server, port };
}

function query(value: string | undefined): Map<string, string> {
  const result = new Map<string, string>();
  if (value === undefined) return result;
  for (const entry of value.split('&')) {
    const separator = entry.indexOf('=');
    if (separator < 1) return invalid();
    const key = decoded(entry.slice(0, separator));
    const item = decoded(entry.slice(separator + 1));
    if (!/^[A-Za-z][A-Za-z0-9]*$/u.test(key) || result.has(key)) return invalid();
    result.set(key, item);
  }
  return result;
}

function requireKeys(raw: Map<string, unknown>, keys: readonly string[]): void {
  for (const key of raw.keys()) if (!keys.includes(key)) invalid();
}

function name(value: string | undefined, type: string): string {
  const label = value === undefined ? '' : decoded(value).trim();
  return label || `节点 ${type.toUpperCase()}`;
}

function candidate(type: string, host: { server: string; port: number }, label: string): Candidate {
  return new Map<string, unknown>([
    ['type', type],
    ['name', label],
    ['server', host.server],
    ['port', host.port],
  ]);
}

function setOptional(raw: Candidate, key: string, value: string | undefined): void {
  if (value !== undefined) {
    if (!value) invalid();
    raw.set(key, value);
  }
}

function transport(raw: Candidate, q: Map<string, string>, type: 'vless' | 'trojan'): void {
  const network = q.get('type') ?? 'tcp';
  if (network !== 'tcp' && network !== 'ws') invalid();
  const security = q.get('security') ?? (type === 'trojan' ? 'tls' : undefined);
  if (security !== 'tls' && !(type === 'vless' && security === 'reality' && network === 'tcp')) invalid();
  if (q.has('headerType') && q.get('headerType') !== 'none') invalid();
  if (q.has('allowInsecure') && q.get('allowInsecure') !== '0' && q.get('allowInsecure') !== 'false') invalid();
  raw.set('network', network);
  raw.set('tls', true);
  setOptional(raw, 'servername', q.get('sni'));
  setOptional(raw, 'client-fingerprint', q.get('fp'));
  if (q.has('alpn')) raw.set('alpn', q.get('alpn')!.split(','));
  if (network === 'ws') {
    const ws = new Map<string, unknown>();
    ws.set('path', q.get('path') ?? '/');
    if (q.has('host')) ws.set('headers', new Map([['Host', q.get('host')]]));
    raw.set('ws-opts', ws);
  } else if (q.has('host') || q.has('path')) invalid();
  if (security === 'reality') {
    const reality = new Map<string, unknown>();
    setOptional(reality, 'public-key', q.get('pbk'));
    if (!reality.has('public-key') || !raw.has('servername')) invalid();
    reality.set('short-id', q.get('sid') ?? '');
    raw.set('reality-opts', reality);
  } else if (q.has('pbk') || q.has('sid')) invalid();
  if (type === 'vless') {
    if (q.has('encryption') && q.get('encryption') !== 'none') invalid();
    if (q.has('flow') && q.get('flow') !== '') raw.set('flow', q.get('flow'));
  }
}

const ssCiphers = new Set(['aes-128-gcm', 'aes-192-gcm', 'aes-256-gcm', 'chacha20-ietf-poly1305', 'xchacha20-ietf-poly1305', '2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm', '2022-blake3-chacha20-poly1305']);

/** 只接受 SIP002 单节点 URI。拒绝插件、额外路径、覆盖参数和不明确的认证形式。 */
function parseAuthority(type: 'ss' | 'vless' | 'trojan', value: string): Candidate {
  const match = /^([^@/?#]+)@([^/?#]+)(\/?)(?:\?([^#]*))?(?:#([^#]*))?$/u.exec(value);
  if (!match) return invalid();
  const [, auth, authority, path, queryText, fragment] = match;
  if (type !== 'ss' && path) return invalid();
  const raw = candidate(type, endpoint(authority), name(fragment, type));
  const q = query(queryText);
  if (type === 'ss') {
    if (q.size) return invalid();
    const userinfo = auth.includes(':') ? auth.split(':').map(decoded).join(':') : base64(decoded(auth), 8192);
    const separator = userinfo.indexOf(':');
    if (separator < 1) return invalid();
    const cipher = userinfo.slice(0, separator);
    const password = userinfo.slice(separator + 1);
    if (!ssCiphers.has(cipher) || !password || invalidCharacters(password)) return invalid();
    // SIP002 的 AEAD 2022 不允许将整个认证串作为 Base64 userinfo。
    if (cipher.startsWith('2022-') && !auth.includes(':')) return invalid();
    raw.set('cipher', cipher);
    raw.set('password', password);
  } else {
    const shared = ['type', 'security', 'sni', 'fp', 'alpn', 'host', 'path', 'headerType', 'allowInsecure'];
    requireKeys(q, type === 'vless' ? [...shared, 'encryption', 'flow', 'pbk', 'sid'] : shared);
    if (auth.includes(':')) return invalid();
    raw.set(type === 'vless' ? 'uuid' : 'password', decoded(auth));
    transport(raw, q, type);
  }
  return raw;
}

/** VMess v2 是平面 JSON。逐个读取 JSON token，避免 JSON.parse 静默接受重复认证/传输字段。 */
function flatJson(value: string): Map<string, string | number> {
  const token = /\s*("(?:[^"\\]|\\(?:["\\/bfnrt]|u[a-fA-F0-9]{4}))*"|-?(?:0|[1-9]\d*)|[{}:,])\s*/uy;
  const next = () => token.exec(value)?.[1] ?? invalid();
  const result = new Map<string, string | number>();
  if (next() !== '{') return invalid();
  let key = next();
  if (key === '}') return invalid();
  for (;;) {
    if (!key.startsWith('"')) return invalid();
    const field: string = JSON.parse(key);
    if (result.has(field) || invalidCharacters(field) || next() !== ':') return invalid();
    const encoded = next();
    if (!encoded.startsWith('"') && !/^-?\d+$/u.test(encoded)) return invalid();
    const item: string | number = JSON.parse(encoded);
    if ((typeof item === 'string' && invalidCharacters(item)) || (typeof item === 'number' && !Number.isSafeInteger(item))) return invalid();
    result.set(field, item);
    const punctuation = next();
    if (punctuation === '}') break;
    if (punctuation !== ',') return invalid();
    key = next();
  }
  if (token.lastIndex !== value.length) return invalid();
  return result;
}

function parseVmess(value: string): Candidate {
  const json = flatJson(base64(value, 8192));
  requireKeys(json, ['v', 'ps', 'add', 'port', 'id', 'aid', 'scy', 'net', 'type', 'host', 'path', 'tls', 'sni', 'alpn', 'fp']);
  const str = (key: string): string | undefined => {
    const item = json.get(key);
    return item === undefined ? undefined : typeof item === 'string' ? item : invalid();
  };
  const numberText = (key: string): string => String(json.get(key) ?? '');
  if (numberText('v') !== '2' || numberText('aid') !== '0') return invalid();
  const cipher = str('scy') ?? 'auto';
  if (!['auto', 'aes-128-gcm', 'chacha20-poly1305'].includes(cipher)) return invalid();
  const network = str('net');
  if (network !== 'tcp' && network !== 'ws') return invalid();
  if (str('type') !== undefined && str('type') !== 'none') return invalid();
  const host = str('add');
  if (!host) return invalid();
  const port = numberText('port');
  const authority = isIP(host) === 6 ? `[${host}]:${port}` : `${host}:${port}`;
  const raw = candidate('vmess', endpoint(authority), str('ps')?.trim() || '节点 VMESS');
  const tls = str('tls') ?? '';
  if (tls !== 'tls' && tls !== '') return invalid();
  raw.set('uuid', str('id'));
  raw.set('alterId', 0);
  raw.set('cipher', cipher);
  raw.set('network', network);
  raw.set('tls', tls === 'tls');
  if (str('sni')) setOptional(raw, 'servername', str('sni'));
  if (str('fp')) setOptional(raw, 'client-fingerprint', str('fp'));
  if (str('alpn')) raw.set('alpn', str('alpn')!.split(','));
  if (network === 'ws') {
    const ws = new Map<string, unknown>([['path', str('path') || '/']]);
    if (str('host')) ws.set('headers', new Map([['Host', str('host')]]));
    raw.set('ws-opts', ws);
  } else if (str('host') || str('path')) return invalid();
  return raw;
}

function parseLine(line: string): Candidate | null {
  if (Buffer.byteLength(line, 'utf8') > maximumLineBytes || invalidCharacters(line) || /[\s\\]/u.test(line)) return null;
  try {
    const match = /^(ss|vless|trojan|vmess):\/\/(.+)$/u.exec(line);
    if (!match) return null;
    const [, type, value] = match;
    if (type === 'vmess') return parseVmess(value);
    return parseAuthority(type as 'ss' | 'vless' | 'trojan', value);
  } catch {
    // 异常可能包含 URI、密码、UUID 或响应数据，不得向外传播。
    return null;
  }
}

/** 识别逐行 URI 或单层 Base64 URI 列表，不解析 URL 指向的资源。YAML 等其它格式由调用方处理。 */
export function readSubscriptionLinkList(text: string, maxNodes: number): (Candidate | null)[] | undefined {
  const tooLarge = () => new Error('订阅链接数量或大小超过限制。');
  if (Buffer.byteLength(text, 'utf8') > maximumBytes || !Number.isSafeInteger(maxNodes) || maxNodes < 1 || maxNodes > 4096) throw tooLarge();
  const cleaned = text.replace(/^\uFEFF/u, '').trim();
  const looksLikeList = (value: string) => schemes.test(value);
  let content = cleaned;
  if (!looksLikeList(content)) {
    // 仅允许 Base64 文本自然换行，不接受第二层展开、混合字母表或任意前缀。
    try {
      content = base64(cleaned.replace(/\r?\n/gu, ''), maximumBytes);
    } catch {
      return undefined;
    }
    if (!looksLikeList(content)) return undefined;
  }
  const results: (Candidate | null)[] = [];
  for (const line of content.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (results.length >= maxNodes) throw tooLarge();
    results.push(parseLine(trimmed));
  }
  return results;
}
