import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { domainToASCII } from 'node:url';
import { isMap, isSeq, parseDocument } from 'yaml';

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
  if (typeof rawUrl !== 'string' || rawUrl.length > 8192 || hasControl(rawUrl) || /[\s\\]/u.test(rawUrl)) throw new Error('订阅地址格式无效。');
  const authority = rawUrl.match(/^https:\/\/([^/?#]+)/iu)?.[1];
  if (!authority || authority.includes('@')) throw new Error('订阅地址格式无效。');
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('订阅地址格式无效。');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || rawUrl.includes('#') || !url.hostname) throw new Error('订阅必须使用无账号密码和片段的 HTTPS 地址。');
  // 标准 HTTPS 端口以外的地址不纳入 V1，避免把订阅读取器作为任意端口探针。
  if (url.port && url.port !== '443') throw new Error('订阅只支持标准 HTTPS 端口。');
  publicHost(url.hostname);
  return url;
}

/** 只接受全部解析结果均为公网的域名，并固定一个已校验地址。DNS 查询本身不可中止，但超时后其回执不再可用。 */
async function selectPublicAddress(host: string, signal: AbortSignal, rules?: NetworkRulesInput): Promise<{ address: string; family: number }> {
  const enterprise = rules ? enterpriseEndpoints(rules) : undefined;
  if (signal.aborted || enterprise?.matchesDomain(host) || enterprise?.matchesAddress(host, isIP(host))) throw new Error('invalid address');
  const resolveHost = isIP(host) ? Promise.resolve([{ address: host, family: isIP(host) }]) : lookup(`${host}.`, { all: true, verbatim: true });
  let abort: (() => void) | undefined;
  try {
    const answers = await Promise.race([
      resolveHost,
      new Promise<never>((_resolve, reject) => {
        abort = () => reject(new Error('aborted'));
        signal.addEventListener('abort', abort, { once: true });
      }),
    ]);
    if (signal.aborted || !answers.length || answers.some((answer) => !publicAddress(answer.address) || isIP(answer.address) !== answer.family || enterprise?.matchesAddress(answer.address, answer.family)))
      throw new Error('invalid address');
    return answers[0];
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
  }
}

/** 只解析公网 DNS 一次，HTTPS socket 使用同一已校验地址，不能在建立连接时重新解析。 */
export async function fetchNetworkSubscription(rawUrl: string, signal?: AbortSignal, rules?: NetworkRulesInput): Promise<string> {
  const url = subscriptionUrl(rawUrl);
  const host = publicHost(url.hostname);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), subscriptionTimeoutMs);
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  try {
    const selected = await selectPublicAddress(host, controller.signal, rules);
    return await new Promise<string>((resolve, reject) => {
      const client = request(
        url,
        {
          method: 'GET',
          agent: false,
          rejectUnauthorized: true,
          signal: controller.signal,
          family: selected.family,
          maxHeaderSize: 16 * 1024,
          // TLS 原始主机名仍由 https.request 校验证书；仅 TCP DNS 地址固定。
          lookup: (_hostname, options, callback) => {
            if (options.all) callback(null, [{ address: selected.address, family: selected.family }]);
            else callback(null, selected.address, selected.family);
          },
          headers: { Accept: 'application/yaml, text/yaml, text/plain, application/octet-stream', 'Accept-Encoding': 'identity', 'User-Agent': 'Astra-Network/1.0' },
        },
        (response) => {
          if (response.statusCode !== 200 || (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity')) {
            response.destroy();
            reject(new Error('response unavailable'));
            return;
          }
          const declaredLength = response.headers['content-length'];
          if (declaredLength && (!/^\d+$/u.test(declaredLength) || Number(declaredLength) > maximumSubscriptionBytes)) {
            response.destroy();
            reject(new Error('response too large'));
            return;
          }
          const parts: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > maximumSubscriptionBytes) {
              response.destroy();
              reject(new Error('response too large'));
              return;
            }
            parts.push(chunk);
          });
          response.once('error', reject);
          response.once('aborted', () => reject(new Error('response incomplete')));
          response.once('end', () => {
            if (!response.complete || !size) {
              reject(new Error('response incomplete'));
              return;
            }
            try {
              resolve(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)));
            } catch {
              reject(new Error('response encoding'));
            }
          });
        },
      );
      client.once('error', reject);
      client.end();
    });
  } catch {
    // 不向日志、界面或异常链暴露订阅 URL、查询令牌、DNS 答案或响应原文。
    throw new Error('无法安全读取订阅，请检查公网 HTTPS 地址、连接状态及订阅大小。');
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
  const sni = raw.get('servername') ?? raw.get('sni');
  if (sni !== undefined) {
    if (!tls) invalid();
    config[type === 'trojan' ? 'sni' : 'servername'] = publicHost(text(sni, 253));
  }
  if (raw.has('servername') && raw.has('sni') && raw.get('servername') !== raw.get('sni')) invalid();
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
      if (headers.size !== 1) invalid();
      options.headers = { Host: publicHost(text(host, 253)) };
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
    port: integer(raw.get('port'), 1, 65535),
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
    exactKeys(raw, new Set([...commonFields, ...transportFields, 'uuid', 'flow']));
    config.uuid = uuid(raw.get('uuid'));
    constrainedTransport(raw, config, type);
    // VLESS 本身不加密认证或目标元数据，实验通道拒绝无 TLS/Reality 的节点。
    if (config.tls !== true) invalid();
    if (raw.has('flow')) {
      if (raw.get('flow') !== 'xtls-rprx-vision' || config.network !== 'tcp') invalid();
      config.flow = raw.get('flow');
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

/** 支持 Clash/Mihomo YAML 的 proxies 列表；其他顶层字段从不被转换成配置。三个计数互斥。 */
export function parseNetworkSubscriptionWithStats(text: string): NetworkSubscriptionParseResult {
  if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text, 'utf8') > maximumSubscriptionBytes) throw new Error('订阅内容为空或超过大小限制。');
  const equivalent = new Map<string, PreparedNetworkNode>();
  let skipped = 0;
  let duplicates = 0;
  try {
    const doc = parseDocument(text, { version: '1.2', schema: 'core', merge: false, strict: true, uniqueKeys: true, prettyErrors: false });
    if (doc.errors.length || doc.warnings.length || !isMap(doc.contents)) throw new Error('invalid YAML');
    const proxies = doc.get('proxies', true);
    if (!isSeq(proxies) || proxies.items.length > maximumNodes) throw new Error('invalid proxies');
    for (const [order, node] of proxies.items.entries()) {
      try {
        if (!isMap(node)) {
          skipped += 1;
          continue;
        }
        const prepared = prepareNode(mapping(node.toJS(doc, { mapAsMap: true, maxAliasCount: 0 })));
        const name = safeDisplayName(prepared.name, prepared.config);
        const comparison = comparableConfiguration(prepared.config);
        const previous = equivalent.get(comparison);
        if (previous) {
          duplicates += 1;
          // 等价配置若有多个别名，采用稳定的安全名称，而不是依赖订阅排列。
          if (lexical(name, previous.name) < 0) previous.name = name;
          continue;
        }
        equivalent.set(comparison, { ...prepared, name, comparison, order });
      } catch {
        // 节点错误可能包含凭据，只排除无效节点，不公开或记录底层异常。
        skipped += 1;
      }
    }
  } catch {
    throw new Error('订阅格式不受支持。请使用有限大小的 Clash/Mihomo YAML 代理列表。');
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
