import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP, type TcpNetConnectOpts } from 'node:net';
import { domainToASCII } from 'node:url';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { isMap, isSeq, parseDocument } from 'yaml';
import { readSubscriptionLinkList } from './subscriptionLinks.js';
import { NetworkSubscriptionError, subscriptionFailure, type SubscriptionFailure } from './subscriptionErrors.js';

export interface NetworkNode {
  id: string;
  name: string;
  type: string;
  config: Record<string, unknown>;
}

const maximumSubscriptionBytes = 1024 * 1024;
const maximumNodes = 512;
const maximumRules = 512;
const subscriptionTimeoutMs = 12_000;
const unpackSubscription = promisify(gunzip);
// 保留自身应用名，并明确声明可接收的配置族，避免通用入口默认返回其他客户端的配置。
const subscriptionUserAgent = 'Astra-Network/1.1 (clashmeta; mihomo)';
const addressFamilyOptions: Pick<TcpNetConnectOpts, 'autoSelectFamily'> = { autoSelectFamily: true };

/** 这些非全球可路由和保留范围不允许作为订阅或代理节点的目标。 */
const blockedIpv4 = [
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
];
// 显式拒绝全球单播范围以外的 IPv6（包括映射 IPv4、私网、链路本地、组播和 NAT64），以及特殊/文档地址。
const blockedIpv6 = ['::/3', '4000::/2', '8000::/1', '2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20'];
// Node BlockList 会将 IPv4 地址映射成 IPv6。分别建表，避免 IPv6 非公网前缀误伤全部公网 IPv4。
const nonPublicIpv4 = new BlockList();
const nonPublicIpv6 = new BlockList();
for (const [cidrs, family, list] of [
  [blockedIpv4, 'ipv4', nonPublicIpv4],
  [blockedIpv6, 'ipv6', nonPublicIpv6],
] as const) {
  for (const cidr of cidrs) {
    const [address, prefix] = cidr.split('/');
    list.addSubnet(address, Number(prefix), family);
  }
}

function publicAddress(address: string): boolean {
  const family = isIP(address);
  return family === 4 ? !nonPublicIpv4.check(address, 'ipv4') : family === 6 ? !nonPublicIpv6.check(address, 'ipv6') : false;
}

function normalizeDomain(value: string): string {
  if (value.length > 253 || /[\s/@:?#%\\,;*]/u.test(value)) throw new Error('域名格式无效。');
  const ascii = domainToASCII(value.toLowerCase().replace(/\.$/u, ''));
  if (!ascii || ascii.length > 253 || isIP(ascii) || !ascii.includes('.') || ascii.split('.').some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label))) throw new Error('请输入完整域名。');
  if (/^\d+$/u.test(ascii.split('.').at(-1)!)) throw new Error('域名格式无效。');
  return ascii;
}

const localDomainSuffixes = ['localhost', 'local', 'internal', 'lan', 'home.arpa', 'localdomain', 'test', 'example', 'invalid', 'onion'];
function localDomain(value: string): boolean {
  return localDomainSuffixes.some((suffix) => value === suffix || value.endsWith(`.${suffix}`));
}

function publicHost(value: string): string {
  const host = value
    .replace(/^\[|\]$/gu, '')
    .replace(/\.$/u, '')
    .toLowerCase();
  if (isIP(host)) {
    if (!publicAddress(host)) throw new Error('不支持非公网代理地址。');
    return host;
  }
  const domain = normalizeDomain(host);
  if (localDomain(domain)) throw new Error('不支持本地域名。');
  return domain;
}

function hasControl(value: string, allowLineWhitespace = false): boolean {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return (code < 32 && !(allowLineWhitespace && [9, 10, 13].includes(code))) || code === 127;
  });
}
function subscriptionUrl(rawUrl: string): URL {
  if (typeof rawUrl !== 'string' || rawUrl.length > 4096 || hasControl(rawUrl) || /[\s\\]/u.test(rawUrl)) return subscriptionFailure('ADDRESS');
  const authority = rawUrl.match(/^https:\/\/([^/?#]+)/iu)?.[1];
  if (!authority || authority.includes('@')) return subscriptionFailure('ADDRESS');
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return subscriptionFailure('ADDRESS');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || rawUrl.includes('#') || !url.hostname || (url.port && url.port !== '443')) return subscriptionFailure('ADDRESS');
  return url;
}

/** 一次解析、先拒绝全部含非公网结果的域名；HTTPS 连接只允许本次已复验的同主机地址。 */
async function selectPublicAddresses(host: string, signal: AbortSignal, rules?: NetworkRulesInput): Promise<{ address: string; family: number }[]> {
  const enterprise = rules ? enterpriseEndpoints(rules) : undefined;
  if (signal.aborted) return subscriptionFailure('CANCELLED');
  if (enterprise?.matchesDomain(host) || enterprise?.matchesAddress(host, isIP(host))) return subscriptionFailure('DESTINATION');
  const resolveHost = isIP(host) ? Promise.resolve([{ address: host, family: isIP(host) }]) : lookup(`${host}.`, { all: true, verbatim: true });
  let abort: (() => void) | undefined;
  try {
    const answers = await Promise.race([
      resolveHost,
      new Promise<never>((_resolve, reject) => {
        abort = () => reject(new NetworkSubscriptionError('CANCELLED'));
        signal.addEventListener('abort', abort, { once: true });
      }),
    ]);
    if (signal.aborted) return subscriptionFailure('CANCELLED');
    if (!answers.length) return subscriptionFailure('DNS');
    if (answers.some((answer) => !publicAddress(answer.address) || isIP(answer.address) !== answer.family || enterprise?.matchesAddress(answer.address, answer.family))) return subscriptionFailure('DESTINATION');
    // 双栈保留两族，连接择路交给 Node，同一个 HTTPS 请求不因响应码重复发出。
    return [...answers.filter((answer) => answer.family === 4).slice(0, 4), ...answers.filter((answer) => answer.family === 6).slice(0, 4)].sort((left, right) => answers.indexOf(left) - answers.indexOf(right));
  } catch (error) {
    if (error instanceof NetworkSubscriptionError) throw error;
    return subscriptionFailure('DNS');
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
  }
}

async function selectPublicAddress(host: string, signal: AbortSignal, rules?: NetworkRulesInput) {
  return (await selectPublicAddresses(host, signal, rules))[0]!;
}

function subscriptionStatus(status?: number): SubscriptionFailure | undefined {
  if (status === 200) return undefined;
  if (status === 204) return 'EMPTY';
  if (status === 401 || status === 403) return 'AUTH';
  if (status === 404 || status === 410) return 'NOT_FOUND';
  if (status === 408) return 'TIMEOUT';
  if (status === 413) return 'TOO_LARGE';
  if (status === 429) return 'RATE_LIMIT';
  if (status && status >= 300 && status < 400) return 'REDIRECT';
  if (status && status >= 500) return 'SERVER';
  return 'HTTP';
}

function subscriptionNetworkError(error: unknown): NetworkSubscriptionError {
  if (error instanceof NetworkSubscriptionError) return error;
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : '';
  if (/^(?:ERR_TLS_|ERR_SSL_|CERT_|DEPTH_ZERO_SELF_SIGNED_CERT$|SELF_SIGNED_CERT_IN_CHAIN$|UNABLE_TO_VERIFY_LEAF_SIGNATURE$|UNABLE_TO_GET_ISSUER_CERT(?:_LOCALLY)?$|INVALID_CA$)/u.test(code)) {
    return new NetworkSubscriptionError('TLS');
  }
  if (code === 'ETIMEDOUT') return new NetworkSubscriptionError('TIMEOUT');
  return new NetworkSubscriptionError('NETWORK');
}

/** 只向用户输入的原 HTTPS 地址发送一次 GET，不跟随跳转，不借道第三方转换或代理。 */
export async function fetchNetworkSubscription(rawUrl: string, signal?: AbortSignal, rules?: NetworkRulesInput): Promise<string> {
  const url = subscriptionUrl(rawUrl);
  let host: string;
  try {
    host = publicHost(url.hostname);
  } catch {
    return subscriptionFailure('DESTINATION');
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), subscriptionTimeoutMs);
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  try {
    const addresses = await selectPublicAddresses(host, controller.signal, rules);
    const { wire, gzip } = await new Promise<{ wire: Buffer; gzip: boolean }>((resolve, reject) => {
      const client = request(
        url,
        {
          method: 'GET',
          agent: false,
          rejectUnauthorized: true,
          signal: controller.signal,
          ...addressFamilyOptions,
          maxHeaderSize: 16 * 1024,
          // TLS 仍用原始主机名校验证书，只有 TCP 连接地址改为已白名单验证的 DNS 快照。
          lookup: (_hostname, options, callback) => {
            const selected = options.family ? addresses.filter((entry) => entry.family === options.family) : addresses;
            const first = selected[0];
            if (!first) return callback(new NetworkSubscriptionError('DESTINATION'), '', 0);
            if (options.all) callback(null, selected);
            else callback(null, first.address, first.family);
          },
          headers: { Accept: 'application/yaml, text/yaml, text/plain, application/octet-stream', 'Accept-Encoding': 'gzip, identity', 'User-Agent': subscriptionUserAgent },
        },
        (response) => {
          const fail = (reason: SubscriptionFailure) => {
            reject(new NetworkSubscriptionError(reason));
            response.destroy();
          };
          response.once('error', reject);
          response.once('aborted', () => reject(new NetworkSubscriptionError('NETWORK')));
          const status = subscriptionStatus(response.statusCode);
          if (status) return fail(status);
          const encoding = response.headers['content-encoding']?.trim().toLowerCase();
          const gzip = encoding === 'gzip' || encoding === 'x-gzip';
          if (encoding && !gzip && encoding !== 'identity') return fail('ENCODING');
          const declaredLength = response.headers['content-length'];
          if (declaredLength && (!/^\d+$/u.test(declaredLength) || Number(declaredLength) > maximumSubscriptionBytes)) return fail('TOO_LARGE');
          const parts: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > maximumSubscriptionBytes) fail('TOO_LARGE');
            else parts.push(chunk);
          });
          response.once('end', () => {
            if (!response.complete) return fail('NETWORK');
            if (!size) return fail('EMPTY');
            resolve({ wire: Buffer.concat(parts), gzip });
          });
        },
      );
      client.once('error', reject);
      client.end();
    });
    let bytes = wire;
    if (gzip || (wire[0] === 0x1f && wire[1] === 0x8b)) {
      try {
        bytes = await unpackSubscription(wire, { maxOutputLength: maximumSubscriptionBytes });
      } catch (error) {
        const exceedsLimit = (error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE';
        return subscriptionFailure(exceedsLimit ? 'TOO_LARGE' : 'ENCODING');
      }
    }
    controller.signal.throwIfAborted();
    if (!bytes.length) return subscriptionFailure('EMPTY');
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return subscriptionFailure('ENCODING');
    }
  } catch (error) {
    if (signal?.aborted) return subscriptionFailure('CANCELLED');
    if (controller.signal.aborted) return subscriptionFailure('TIMEOUT');
    throw subscriptionNetworkError(error);
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

type Mapping = Map<unknown, unknown>;
const allowedTypes = new Set(['ss', 'trojan', 'http', 'socks5', 'vmess', 'vless']);
const commonFields = new Set(['name', 'type', 'server', 'port', 'udp', 'tfo', 'ip-version', 'dialer-proxy', 'interface-name', 'routing-mark', 'mptcp']);
const transportFields = new Set(['network', 'tls', 'servername', 'sni', 'skip-cert-verify', 'alpn', 'client-fingerprint', 'ws-opts', 'reality-opts']);
const authenticationFields = new Set(['username', 'password']);
const invalid = (): never => {
  throw new Error('代理节点参数不受支持。');
};

function mapping(value: unknown): Mapping {
  if (!(value instanceof Map) || [...value.keys()].some((key) => typeof key !== 'string')) return invalid();
  return value;
}
function text(value: unknown, max = 4096): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || hasControl(value)) return invalid();
  return value;
}
function optionalText(value: unknown, max = 4096): string | undefined {
  return value === undefined ? undefined : text(value, max);
}
function bool(value: unknown): boolean {
  return typeof value === 'boolean' ? value : invalid();
}
function integer(value: unknown, min: number, max: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max ? value : invalid();
}
function nodePort(value: unknown): number {
  return integer(typeof value === 'string' && /^[1-9]\d{0,4}$/u.test(value) ? Number(value) : value, 1, 65_535);
}
function exactKeys(record: Mapping, allowed: Set<string>): void {
  for (const key of record.keys()) if (!allowed.has(String(key))) invalid();
}
function uuid(value: unknown): string {
  const id = text(value, 36);
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/iu.test(id)) return invalid();
  return id.toLowerCase();
}
function assignOptional(config: Record<string, unknown>, key: string, value: unknown): void {
  if (value !== undefined) config[key] = value;
}

function constrainedTransport(raw: Mapping, config: Record<string, unknown>, type: string): void {
  const network = raw.get('network') ?? 'tcp';
  if (network !== 'tcp' && network !== 'ws') invalid();
  if (type !== 'trojan' || raw.has('network')) config.network = network;
  const tls = raw.has('tls') ? bool(raw.get('tls')) : type === 'trojan';
  if (type === 'trojan' && !tls) invalid();
  if (raw.has('tls') || type !== 'trojan') config.tls = tls;
  if (raw.has('skip-cert-verify') && bool(raw.get('skip-cert-verify'))) invalid();
  // 常见生成器会写空的可选 TLS 服务器名，空值按没提供处理，连接时仍校验原主机名。
  const tlsName = (value: unknown) => (value === undefined || value === null || value === '' ? undefined : publicHost(text(value, 253)));
  const servername = tlsName(raw.get('servername'));
  const explicitSni = tlsName(raw.get('sni'));
  if (servername && explicitSni && servername !== explicitSni) invalid();
  const sni = servername ?? explicitSni;
  if (sni) {
    if (!tls) invalid();
    config[type === 'trojan' ? 'sni' : 'servername'] = sni;
  }
  if (raw.has('alpn')) {
    const alpn = raw.get('alpn');
    if (!tls || !Array.isArray(alpn) || !alpn.length || alpn.length > 4 || alpn.some((item) => item !== 'h2' && item !== 'http/1.1')) invalid();
    config.alpn = alpn;
  }
  if (raw.has('client-fingerprint')) {
    const fingerprint = text(raw.get('client-fingerprint'), 30);
    if (!tls || !['chrome', 'firefox', 'safari', 'ios', 'android', 'edge', 'qq', '360', 'random'].includes(fingerprint)) invalid();
    config['client-fingerprint'] = fingerprint;
  }
  if (raw.has('ws-opts')) {
    if (network !== 'ws') invalid();
    const ws = mapping(raw.get('ws-opts'));
    exactKeys(ws, new Set(['path', 'headers']));
    const path = ws.has('path') ? text(ws.get('path'), 1024) : '/';
    if (!path.startsWith('/') || path.startsWith('//') || /[\s\\#]/u.test(path)) invalid();
    const options: Record<string, unknown> = { path };
    if (ws.has('headers')) {
      const headers = mapping(ws.get('headers'));
      exactKeys(headers, new Set(['Host', 'host']));
      const host = headers.get('Host') ?? headers.get('host');
      if (headers.size > 1) invalid();
      if (headers.size === 1) options.headers = { Host: publicHost(text(host, 253)) };
    }
    config['ws-opts'] = options;
  }
  if (raw.has('reality-opts')) {
    if (type !== 'vless' || !tls || network !== 'tcp' || !sni) invalid();
    const reality = mapping(raw.get('reality-opts'));
    exactKeys(reality, new Set(['public-key', 'short-id']));
    const key = text(reality.get('public-key'), 43);
    if (!/^[A-Za-z0-9_-]{43}$/u.test(key) || Buffer.from(key, 'base64url').length !== 32) invalid();
    const shortId = reality.get('short-id') ?? '';
    if (typeof shortId !== 'string' || !/^(?:[a-f0-9]{2}){0,8}$/iu.test(shortId)) invalid();
    config['reality-opts'] = { 'public-key': key, 'short-id': shortId };
  }
}

/** 从节点字段白名单构建全新配置。没有未知传输、跨节点跳转、外部插件或禁用 TLS 验证。 */
function prepareNode(raw: Mapping): Omit<NetworkNode, 'id'> {
  const type = text(raw.get('type'), 16);
  if (!allowedTypes.has(type)) invalid();
  const name = text(raw.get('name'), 120).trim();
  const config: Record<string, unknown> = {
    type,
    server: publicHost(text(raw.get('server'), 253)),
    port: nodePort(raw.get('port')),
  };
  // V1 只使用 TCP 代理请求，不开放 UDP 流量；不要接受会控制本机路由或串联其他节点的字段。
  for (const key of ['dialer-proxy', 'interface-name', 'routing-mark', 'mptcp', 'ip-version']) if (raw.has(key)) invalid();
  if (raw.has('udp')) bool(raw.get('udp'));
  if (raw.has('tfo')) bool(raw.get('tfo'));
  config.udp = false;
  if (type === 'ss') {
    exactKeys(raw, new Set([...commonFields, 'cipher', 'password']));
    const cipher = text(raw.get('cipher'), 64);
    if (!['aes-128-gcm', 'aes-192-gcm', 'aes-256-gcm', 'chacha20-ietf-poly1305', 'xchacha20-ietf-poly1305', '2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm', '2022-blake3-chacha20-poly1305'].includes(cipher)) invalid();
    config.cipher = cipher;
    const password = text(raw.get('password'));
    if (cipher.startsWith('2022-')) {
      const required = cipher === '2022-blake3-aes-128-gcm' ? 16 : 32;
      if (password.split(':').some((key) => !/^[A-Za-z0-9+/]+={0,2}$/u.test(key) || Buffer.from(key, 'base64').length !== required)) invalid();
    }
    config.password = password;
  } else if (type === 'http' || type === 'socks5') {
    exactKeys(raw, new Set([...commonFields, ...authenticationFields, 'tls', 'sni', 'skip-cert-verify']));
    assignOptional(config, 'username', optionalText(raw.get('username'), 1024));
    assignOptional(config, 'password', optionalText(raw.get('password'), 1024));
    if (raw.has('tls')) config.tls = bool(raw.get('tls'));
    // V1 拒绝将认证材料通过明文 HTTP/SOCKS5 链路发送。
    if ((raw.has('username') || raw.has('password')) && config.tls !== true) invalid();
    if (raw.has('skip-cert-verify') && bool(raw.get('skip-cert-verify'))) invalid();
    if (raw.has('sni')) {
      if (config.tls !== true) invalid();
      config.sni = publicHost(text(raw.get('sni'), 253));
    }
  } else if (type === 'trojan') {
    exactKeys(raw, new Set([...commonFields, ...transportFields, 'password']));
    config.password = text(raw.get('password'));
    constrainedTransport(raw, config, type);
  } else if (type === 'vmess') {
    exactKeys(raw, new Set([...commonFields, ...transportFields, 'uuid', 'alterId', 'cipher']));
    config.uuid = uuid(raw.get('uuid'));
    config.alterId = integer(raw.get('alterId') ?? 0, 0, 0);
    const cipher = text(raw.get('cipher') ?? 'auto', 64);
    if (!['auto', 'aes-128-gcm', 'chacha20-poly1305'].includes(cipher)) invalid();
    config.cipher = cipher;
    constrainedTransport(raw, config, type);
  } else {
    exactKeys(raw, new Set([...commonFields, ...transportFields, 'uuid', 'flow', 'alterId', 'cipher', 'encryption']));
    // v2board/Xboard 可能给 VLESS 冗余输出这些默认值；不将它们加入运行配置。
    if ((raw.has('alterId') && raw.get('alterId') !== 0) || (raw.has('cipher') && raw.get('cipher') !== 'auto') || (raw.has('encryption') && raw.get('encryption') !== 'none')) invalid();
    config.uuid = uuid(raw.get('uuid'));
    constrainedTransport(raw, config, type);
    // VLESS 本身不加密认证或目标元数据，实验通道拒绝无 TLS/Reality 的节点。
    if (config.tls !== true) invalid();
    const flow = raw.get('flow');
    if (flow !== undefined && flow !== null && flow !== '') {
      if (flow !== 'xtls-rprx-vision' || config.network !== 'tcp') invalid();
      config.flow = flow;
    }
  }
  return { name, type, config };
}

export interface NetworkSubscriptionParseResult {
  nodes: NetworkNode[];
  imported: number;
  skipped: number;
  duplicates: number;
}

/** 仅内存使用的完整等价键；不能将该字符串或其哈希用作 ID、日志或任何持久公开字段。 */
function comparableConfiguration(config: Record<string, unknown>): string {
  const normalized = { ...config };
  delete normalized.name;
  if (normalized.type === 'trojan') {
    normalized.network ??= 'tcp';
    normalized.tls = true;
  }
  if (normalized.type === 'http' || normalized.type === 'socks5') normalized.tls ??= false;
  if (normalized.tls === true && typeof normalized.server === 'string' && !isIP(normalized.server)) {
    const sni = normalized.type === 'vmess' || normalized.type === 'vless' ? 'servername' : 'sni';
    normalized[sni] ??= normalized.server;
  }
  if (normalized.network === 'ws') normalized['ws-opts'] ??= { path: '/' };
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.entries(value)
          .sort(([a], [b]) => lexical(a, b))
          .map(([key, item]) => [key, canonical(item)]),
      );
    return value;
  };
  return JSON.stringify(canonical(normalized));
}
function lexical(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 不输出比较键。刷新时只在内存比较已选节点配置，防止碰撞组变化后旧选择指向不同认证。 */
export function sameNetworkNodeConfiguration(left: NetworkNode, right: NetworkNode): boolean {
  return comparableConfiguration(left.config) === comparableConfiguration(right.config);
}

function nodeFingerprint(config: Record<string, unknown>): string {
  // 只依赖公开端点身份，不包含原始名称、用户名、UUID、密码或其他可能携带秘密的字段。
  return createHash('sha256')
    .update(JSON.stringify([config.type, config.server, config.port]))
    .digest('hex')
    .slice(0, 24);
}

/** 名称可能来自不可信订阅；不能将端点或任何已知凭据复制到公开列表。 */
function safeDisplayName(name: string, config: Record<string, unknown>): string {
  const normalized = name.trim();
  const sensitive = ['server', 'servername', 'sni', 'password', 'username', 'uuid'].map((key) => config[key]).filter((value): value is string => typeof value === 'string' && Boolean(value));
  const ws = config['ws-opts'] as { headers?: { Host?: unknown } } | undefined;
  const reality = config['reality-opts'] as { 'public-key'?: unknown; 'short-id'?: unknown } | undefined;
  for (const value of [ws?.headers?.Host, reality?.['public-key'], reality?.['short-id']]) if (typeof value === 'string' && value) sensitive.push(value);
  const exposesKnownValue = (label: string): boolean => sensitive.some((value) => (value.length >= 4 ? label.toLowerCase().includes(value.toLowerCase()) : label.toLowerCase() === value.toLowerCase()));
  const fallback = [`节点 ${String(config.type).toUpperCase()}`, '代理节点', '已导入', 'Proxy', '网络节点', '•', '—'].find((label) => !exposesKnownValue(label)) ?? '◇';
  if (!normalized || normalized.length > 120 || hasControl(normalized) || /:\/\/|[\u202a-\u202e\u2066-\u2069]/u.test(normalized) || exposesKnownValue(normalized)) return fallback;
  return normalized;
}

interface PreparedNetworkNode extends Omit<NetworkNode, 'id'> {
  order: number;
  comparison: string;
}

/** 同一公开身份的不同认证配置按其私有等价键排序，固定订阅集合重排不改变 ID。
 * 认证节点集合发生增删时，同端点碰撞组的序号可能改变；调用方需以 sameNetworkNodeConfiguration 核对旧选择。
 */
function assignNetworkNodeIdentities(prepared: readonly PreparedNetworkNode[]): NetworkNode[] {
  const groups = new Map<string, PreparedNetworkNode[]>();
  for (const node of prepared) {
    const fingerprint = nodeFingerprint(node.config);
    const group = groups.get(fingerprint) ?? [];
    group.push(node);
    groups.set(fingerprint, group);
  }
  const resolved: Array<NetworkNode & { order: number }> = [];
  for (const [fingerprint, group] of groups) {
    group.sort((a, b) => lexical(a.comparison, b.comparison));
    group.forEach((node, index) => {
      const id = index === 0 ? fingerprint : `${fingerprint}-${index + 1}`;
      resolved.push({ id, name: safeDisplayName(node.name, node.config), type: node.type, config: { ...node.config, name: `ASTRA_${id}` }, order: node.order });
    });
  }
  // 同名的不同端点/认证全部保留，用无端点、无秘密的序号区分显示。即使订阅重排也稳定。
  const usedNames = new Set<string>();
  for (const node of [...resolved].sort((a, b) => lexical(a.id, b.id))) {
    const base = node.name;
    let suffix = 1;
    while (usedNames.has(node.name)) {
      suffix += 1;
      node.name = `${base.slice(0, 108)}（${suffix}）`;
    }
    usedNames.add(node.name);
  }
  return resolved.sort((a, b) => a.order - b.order).map(({ id, name, type, config }) => ({ id, name, type, config }));
}

function subscriptionCandidates(text: string): (Mapping | null)[] {
  let links: ReturnType<typeof readSubscriptionLinkList>;
  try {
    links = readSubscriptionLinkList(text, maximumNodes);
  } catch {
    return subscriptionFailure('TOO_LARGE');
  }
  if (links) return links;
  let doc;
  try {
    doc = parseDocument(text, { version: '1.2', schema: 'core', merge: false, strict: true, uniqueKeys: true, prettyErrors: false });
  } catch {
    return subscriptionFailure('FORMAT');
  }
  if (doc.errors.length || doc.warnings.length || !isMap(doc.contents)) return subscriptionFailure('FORMAT');
  const proxies = doc.get('proxies', true);
  if ((!proxies || (isSeq(proxies) && !proxies.items.length)) && doc.has('proxy-providers')) return subscriptionFailure('REFERENCES');
  if (!isSeq(proxies)) return subscriptionFailure('FORMAT');
  if (proxies.items.length > maximumNodes) return subscriptionFailure('TOO_LARGE');
  return proxies.items.map((node) => {
    try {
      if (isMap(node)) return mapping(node.toJS(doc, { mapAsMap: true, maxAliasCount: 0 }));
    } catch {
      // 不回传 YAML 节点异常；单个不能安全解析的节点只计为跳过。
    }
    return null;
  });
}

/** Clash/Mihomo 内嵌节点及受支持的链接列表走同一限制。不导入顶层配置或间接地址。 */
export function parseNetworkSubscriptionWithStats(text: string): NetworkSubscriptionParseResult {
  if (typeof text !== 'string' || !text.trim()) return subscriptionFailure('EMPTY');
  if (Buffer.byteLength(text, 'utf8') > maximumSubscriptionBytes) return subscriptionFailure('TOO_LARGE');
  // 供应商可能用 text/html 返回正常 YAML，按内容检测登录/拦截网页，不按 MIME 误拒订阅。
  if (/^\s*</u.test(text)) return subscriptionFailure('WEBPAGE');
  const equivalent = new Map<string, PreparedNetworkNode>();
  let skipped = 0;
  let duplicates = 0;
  for (const [order, candidate] of subscriptionCandidates(text).entries()) {
    try {
      if (!candidate) {
        skipped += 1;
        continue;
      }
      const prepared = prepareNode(candidate);
      const name = safeDisplayName(prepared.name, prepared.config);
      const comparison = comparableConfiguration(prepared.config);
      const previous = equivalent.get(comparison);
      if (previous) {
        duplicates += 1;
        if (lexical(name, previous.name) < 0) previous.name = name;
      } else equivalent.set(comparison, { ...prepared, name, comparison, order });
    } catch {
      skipped += 1;
    }
  }
  const nodes = assignNetworkNodeIdentities([...equivalent.values()]);
  return { nodes, imported: nodes.length, skipped, duplicates };
}

/** 保留旧导出及空订阅错误语义。 */
export function parseNetworkSubscription(text: string): NetworkNode[] {
  const { nodes } = parseNetworkSubscriptionWithStats(text);
  if (!nodes.length) throw new Error('订阅中没有 Astra 支持的安全代理节点。');
  return nodes;
}

/** 内部运行配置在启动前按同一白名单重新核验，防止持久化节点被篡改绕过导入校验。 */
function configMapping(value: unknown, depth = 0): unknown {
  if (depth > 6) return invalid();
  if (Array.isArray(value)) {
    if (value.length > 32) return invalid();
    return value.map((item) => configMapping(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return invalid();
    const values = Object.entries(value);
    if (values.length > 40) return invalid();
    return new Map(values.map(([key, item]) => [key, configMapping(item, depth + 1)]));
  }
  return value;
}

/** 只用于恢复经过加密保存的白名单节点。导入及恢复各自校验，绝不信任持久化的任意配置或控制字段。 */
export function validateNetworkNodes(value: unknown): NetworkNode[] {
  try {
    if (!Array.isArray(value) || value.length > maximumNodes) return invalid();
    const candidates: PreparedNetworkNode[] = [];
    const received = new Map<string, NetworkNode>();
    const comparisons = new Set<string>();
    const displayNames = new Set<string>();
    for (const [order, item] of value.entries()) {
      if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).length !== 4 || !['id', 'name', 'type', 'config'].every((key) => Object.hasOwn(item, key))) invalid();
      if (typeof item.id !== 'string') invalid();
      const id = item.id as string;
      if (!/^[a-f0-9]{24}(?:-[2-9]|-[1-9]\d{1,2})?$/u.test(id) || received.has(id) || !item.config || item.config.name !== `ASTRA_${id}` || item.config.type !== item.type) invalid();
      const checked = prepareNode(mapping(configMapping(item.config)));
      if (comparableConfiguration(item.config) !== comparableConfiguration(checked.config)) invalid();
      const safeName = safeDisplayName(text(item.name, 120), checked.config);
      if (safeName !== item.name || displayNames.has(safeName)) invalid();
      displayNames.add(safeName);
      const comparison = comparableConfiguration(checked.config);
      if (comparisons.has(comparison)) invalid();
      comparisons.add(comparison);
      candidates.push({ ...checked, name: safeName, order, comparison });
      received.set(id, { id, name: safeName, type: checked.type, config: { ...checked.config, name: `ASTRA_${id}` } });
    }
    // 重新计算同一端点碰撞组的确定顺序。此处不采纳新生成的显示名，只核对配置与 ID。
    const expected = assignNetworkNodeIdentities(candidates);
    const nodes = expected.map((node) => {
      const original = received.get(node.id);
      if (!original || !sameNetworkNodeConfiguration(node, original)) return invalid();
      return original;
    });
    return nodes;
  } catch {
    throw new Error('已保存代理节点无效或无法通过安全复检。');
  }
}

/** 运行时代理端点固定为已校验公网地址；TLS 仍验证原始主机或订阅明确指定的 SNI。 */
export async function resolveNetworkNode(node: NetworkNode, rules?: NetworkRulesInput): Promise<Record<string, unknown>> {
  try {
    if (!/^[a-f0-9]{24}(?:-[2-9]|-[1-9]\d{1,2})?$/u.test(node.id) || node.config.name !== `ASTRA_${node.id}` || node.config.type !== node.type) invalid();
    const checked = prepareNode(mapping(configMapping(node.config)));
    const host = String(checked.config.server);
    if (rules) {
      const enterprise = enterpriseEndpoints(rules);
      // TLS 身份与 Host 头同样不得指向显式企业目标，即使节点连接地址另设了公网字面 IP。
      const ws = checked.config['ws-opts'] as { headers?: { Host?: string } } | undefined;
      const identities = [checked.config.servername, checked.config.sni, ws?.headers?.Host];
      if (identities.some((value) => typeof value === 'string' && (enterprise.matchesDomain(value) || enterprise.matchesAddress(value, isIP(value))))) invalid();
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), subscriptionTimeoutMs);
    try {
      const selected = await selectPublicAddress(host, controller.signal, rules);
      const config: Record<string, unknown> = { ...checked.config, server: selected.address, name: node.config.name };
      const tls = checked.type === 'trojan' || config.tls === true;
      if (tls) {
        const tlsKey = checked.type === 'vmess' || checked.type === 'vless' ? 'servername' : 'sni';
        // 对于域名节点，显式保留原始 TLS 身份，不把固定 IP 当作新证书身份。
        if (!config[tlsKey] && !isIP(host)) config[tlsKey] = host;
        config['skip-cert-verify'] = false;
      }
      return config;
    } finally {
      clearTimeout(timeout);
    }
  } catch {
    throw new Error('代理节点不受支持或未能核验公网连接地址。');
  }
}

function tokens(raw: string): string[] {
  if (typeof raw !== 'string' || raw.length > 32_768 || hasControl(raw, true)) throw new Error('网络规则格式或长度无效。');
  const values = raw.split(/[\s,;]+/u).filter(Boolean);
  if (values.length > maximumRules) throw new Error('网络规则条数超过限制。');
  return values;
}

function domainRules(raw: string, publicOnly: boolean): string[] {
  return [
    ...new Set(
      tokens(raw).map((value) => {
        const suffix = value.startsWith('.') || value.startsWith('*.');
        const domain = normalizeDomain(value.replace(/^\*?\./u, ''));
        if (publicOnly && localDomain(domain)) throw new Error('公开域名规则不允许本地域名。');
        return suffix ? `.${domain}` : domain;
      }),
    ),
  ];
}

function cidrRules(raw: string): string[] {
  return [
    ...new Set(
      tokens(raw).map((value) => {
        const [address, prefix, extra] = value.split('/');
        const family = isIP(address);
        if (extra !== undefined || !/^(?:0|[1-9]\d{0,2})$/u.test(prefix ?? '') || !family || Number(prefix) > (family === 4 ? 32 : 128)) throw new Error('企业地址范围必须是有效的 IPv4/IPv6 CIDR。');
        return `${address.toLowerCase()}/${Number(prefix)}`;
      }),
    ),
  ];
}

function enterpriseEndpoints(rules: NetworkRulesInput) {
  const domains = domainRules(rules.enterpriseDomains, false);
  const addresses = { 4: new BlockList(), 6: new BlockList() };
  for (const cidr of cidrRules(rules.enterpriseCidrs)) {
    const [ip, mask] = cidr.split('/');
    const family = isIP(ip);
    if (family === 4 || family === 6) addresses[family].addSubnet(ip, Number(mask), family === 4 ? 'ipv4' : 'ipv6');
  }
  return {
    matchesDomain(host: string) {
      return domains.some((domain) => (domain.startsWith('.') ? host === domain.slice(1) || host.endsWith(domain) : host === domain));
    },
    matchesAddress(address: string, family: number) {
      return (family === 4 || family === 6) && addresses[family].check(address, family === 4 ? 'ipv4' : 'ipv6');
    },
  };
}

/** 仅生成自有、显式的公开代理许可规则；任何未匹配、企业及非公网目标都失败关闭。 */
export interface NetworkRulesInput {
  publicDomains: string;
  enterpriseDomains: string;
  enterpriseCidrs: string;
}

export function prepareNetworkRules(input: NetworkRulesInput): { publicDomains: string[]; enterpriseDomains: string[]; enterpriseCidrs: string[]; rules: string[] } {
  const publicDomains = domainRules(input.publicDomains, true);
  const enterpriseDomains = domainRules(input.enterpriseDomains, false);
  const enterpriseCidrs = cidrRules(input.enterpriseCidrs);
  const domain = (value: string, action: 'ASTRA_PUBLIC' | 'REJECT') => (value.startsWith('.') ? `DOMAIN-SUFFIX,${value.slice(1)},${action}` : `DOMAIN,${value},${action}`);
  const cidr = (value: string) => `${isIP(value.split('/')[0]) === 6 ? 'IP-CIDR6' : 'IP-CIDR'},${value},REJECT,no-resolve`;
  const rules = [
    ...enterpriseDomains.map((value) => domain(value, 'REJECT')),
    ...[...new Set([...enterpriseCidrs, ...blockedIpv4, ...blockedIpv6])].map(cidr),
    ...localDomainSuffixes.map((value) => `DOMAIN-SUFFIX,${value},REJECT`),
    ...publicDomains.map((value) => domain(value, 'ASTRA_PUBLIC')),
    'MATCH,REJECT',
  ];
  return { publicDomains, enterpriseDomains, enterpriseCidrs, rules };
}

/** 本机纯规则解释，不尝试解析域名或连接目标。 */
export interface NetworkRuleExplanation {
  action: 'ASTRA_PUBLIC' | 'REJECT';
  reason: 'enterprise_domain' | 'enterprise_cidr' | 'non_public' | 'public_domain' | 'default_reject';
  matchedRule: string;
  hostname: string;
  /** no-resolve 时仅使用传入的目标身份；域名解析后地址可能由企业或代理侧 DNS 决定。 */
  dnsNotResolved: boolean;
}

function explanationTarget(target: string): string {
  if (typeof target !== 'string' || !target.trim() || target.length > 4096 || hasControl(target) || /[\\\s]/u.test(target.trim())) throw new Error('请输入有效域名、IP 或 HTTP/HTTPS 地址。');
  const value = target.trim();
  const literal = value.replace(/^\[|\]$/gu, '');
  if (isIP(literal)) return literal.toLowerCase();
  try {
    const explicitUrl = /^https?:\/\//iu.test(value);
    const authority = explicitUrl ? value.match(/^https?:\/\/([^/?#]+)/iu)?.[1] : value;
    if (!authority || authority.includes('@') || (!explicitUrl && /[/?#]/u.test(value))) throw new Error();
    const url = new URL(explicitUrl ? value : `http://${value}`);
    const host = url.hostname
      .replace(/^\[|\]$/gu, '')
      .replace(/\.$/u, '')
      .toLowerCase();
    if (isIP(host)) return host;
    // 单标签内网名称不会与任何公开域名匹配，但仍可解释为本地或默认拒绝。
    if (/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(host)) return host;
    return normalizeDomain(host);
  } catch {
    throw new Error('请输入有效域名、IP 或 HTTP/HTTPS 地址。');
  }
}

/** 直接使用实际编译规则的顺序，域名严格边界匹配；IP-CIDR,* no-resolve 对只有名称的目标不触发 DNS。 */
export function explainNetworkRule(input: NetworkRulesInput, target: string): NetworkRuleExplanation {
  const prepared = prepareNetworkRules(input);
  const hostname = explanationTarget(target);
  const family = isIP(hostname);
  const enterpriseRuleCount = prepared.enterpriseDomains.length;
  const enterpriseCidrs = new Set(prepared.enterpriseCidrs);
  function result(action: NetworkRuleExplanation['action'], reason: NetworkRuleExplanation['reason'], matchedRule: string): NetworkRuleExplanation {
    return { action, reason, matchedRule, hostname, dnsNotResolved: family === 0 };
  }
  for (const [index, rule] of prepared.rules.entries()) {
    const [kind, value, action] = rule.split(',');
    if (kind === 'MATCH') return result('REJECT', 'default_reject', rule);
    if (kind === 'DOMAIN' || kind === 'DOMAIN-SUFFIX') {
      if (family || (kind === 'DOMAIN' ? hostname !== value : hostname !== value && !hostname.endsWith(`.${value}`))) continue;
      if (index < enterpriseRuleCount) return result('REJECT', 'enterprise_domain', rule);
      return action === 'ASTRA_PUBLIC' ? result('ASTRA_PUBLIC', 'public_domain', rule) : result('REJECT', 'non_public', rule);
    }
    if ((kind === 'IP-CIDR' && family === 4) || (kind === 'IP-CIDR6' && family === 6)) {
      const addressType = family === 4 ? 'ipv4' : 'ipv6';
      const [address, prefix] = value.split('/');
      const list = new BlockList();
      list.addSubnet(address, Number(prefix), addressType);
      if (list.check(hostname, addressType)) return result('REJECT', enterpriseCidrs.has(value) ? 'enterprise_cidr' : 'non_public', rule);
    }
  }
  return result('REJECT', 'default_reject', 'MATCH,REJECT');
}
