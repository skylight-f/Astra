import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { parseNetworkExtensionRoute, type NetworkExtensionRoute } from '@astra/local-server/network-proxy-runtime';

export class NetworkScopeError extends Error {
  constructor(readonly reason: 'permission' | 'conflict' | 'failed' | 'restore') {
    super('无法确认网络插件使用范围。');
  }
}

/** 只从实际交给守护助手的固定规则提取域名。界面不能向宿主提交 PAC、端口或口令。 */
export function networkRouteFromConfig(config: Record<string, unknown>): NetworkExtensionRoute {
  const publicDomains: string[] = [];
  const excludedDomains: string[] = [];
  for (const rule of config.rules as unknown[]) {
    if (typeof rule !== 'string') throw new NetworkScopeError('failed');
    const match = /^(DOMAIN|DOMAIN-SUFFIX),([^,]+),(ASTRA_PUBLIC|REJECT)$/u.exec(rule);
    if (!match) continue;
    const domains = match[3] === 'ASTRA_PUBLIC' ? publicDomains : excludedDomains;
    domains.push((match[1] === 'DOMAIN' ? '' : '.') + match[2]);
  }
  const authentication = config.authentication;
  if (authentication !== undefined && (!Array.isArray(authentication) || authentication.length !== 1 || typeof authentication[0] !== 'string' || !/^astra:[0-9a-f]{64}$/u.test(authentication[0]))) throw new NetworkScopeError('failed');
  return parseNetworkExtensionRoute({ port: authentication ? config.port : config['mixed-port'], password: authentication ? authentication[0].slice(6) : null, publicDomains, excludedDomains });
}

/** 其他应用常已开放本机端口。保留其原始设置，并让优先处理 PAC 的客户端沿用既有代理及绕过规则。 */
function previousRoutes(input: unknown, port: number) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new NetworkScopeError('conflict');
  const original = input as Record<string, unknown>;
  function agent(kind: 'HTTP' | 'HTTPS' | 'SOCKS') {
    const entry = original[kind];
    if (entry === undefined) return '';
    if (!Array.isArray(entry) || entry.length !== 2 || !['127.0.0.1', 'localhost', '::1'].includes(entry[0]) || !Number.isInteger(entry[1]) || entry[1] < 1 || entry[1] > 65535 || entry[1] === port) throw new NetworkScopeError('conflict');
    const address = (entry[0] === '::1' ? '[::1]' : entry[0]) + ':' + entry[1];
    return kind === 'SOCKS' ? 'SOCKS5 ' + address + '; SOCKS ' + address : 'PROXY ' + address;
  }
  const socks = agent('SOCKS');
  const chain = (kind: 'HTTP' | 'HTTPS') => [agent(kind), socks].filter(Boolean).join('; ') || 'DIRECT';
  const patterns: string[] = [];
  const ranges: Array<[string, string]> = [];
  const exceptions = original.exceptions ?? [];
  if (!Array.isArray(exceptions) || exceptions.length > 512) throw new NetworkScopeError('conflict');
  for (const rule of exceptions) {
    if (typeof rule !== 'string' || rule.length > 255) throw new NetworkScopeError('conflict');
    // macOS 仅通过 ExcludeSimpleHostnames 跳过单段主机名。Windows 的 <local> 不是这一开关。
    if (rule.toLowerCase() === '<local>') continue;
    if (/^[a-z0-9_.*?:-]+$/iu.test(rule)) {
      patterns.push(rule.toLowerCase());
      continue;
    }
    const cidr = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/u.exec(rule);
    if (!cidr || cidr[1].split('.').some((part) => Number(part) > 255) || Number(cidr[2]) > 32) throw new NetworkScopeError('conflict');
    const bits = Number(cidr[2]);
    const mask = [0, 8, 16, 24].map((offset) => 256 - 2 ** (8 - Math.min(8, Math.max(0, bits - offset)))).join('.');
    ranges.push([cidr[1], mask]);
  }
  return { http: chain('HTTP'), https: chain('HTTPS'), other: socks || 'DIRECT', patterns, ranges, simple: original.simple === true };
}

/** 只把放行域名交给回环代理。生成脚本时不拼接外来表达式，也不对域名执行 DNS 查询。 */
export function networkPacScript(route: NetworkExtensionRoute, original: unknown = {}) {
  const { publicDomains, excludedDomains, port, password } = parseNetworkExtensionRoute(route);
  if (password || !publicDomains.length) throw new NetworkScopeError('failed');
  const previous = previousRoutes(original, port);
  return `function FindProxyForURL(url, host) {
  host = host.toLowerCase().replace(/\\.$/, "");
  function matches(rules) {
    for (var i = 0; i < rules.length; i++) {
      var s = rules[i];
      if (s.charAt(0) === "." ? host === s.slice(1) || host.slice(-s.length) === s : host === s) return true;
    }
    return false;
  }
  if (!matches(${JSON.stringify(excludedDomains)}) && matches(${JSON.stringify(publicDomains)})) return "PROXY 127.0.0.1:${port}";
  var previous = ${JSON.stringify(previous)};
  if (host === "::1" || host === "[::1]" || host === "localhost" || host === "127.0.0.1") return "DIRECT";
  if (previous.simple && isPlainHostName(host)) return "DIRECT";
  for (var j = 0; j < previous.patterns.length; j++) if (shExpMatch(host, previous.patterns[j])) return "DIRECT";
  if (/^\\d+\\.\\d+\\.\\d+\\.\\d+$/.test(host)) {
    for (var k = 0; k < previous.ranges.length; k++) if (isInNet(host, previous.ranges[k][0], previous.ranges[k][1])) return "DIRECT";
  }
  if (/^(https|wss):/i.test(url)) return previous.https;
  if (/^(http|ws):/i.test(url)) return previous.http;
  return previous.other;
}\n`;
}

async function shareWithSystem(helper: string, route: NetworkExtensionRoute, signal: AbortSignal, lost: (unsafe: boolean) => void) {
  let script = '';
  const path = '/astra-' + randomBytes(24).toString('hex') + '.pac';
  const pac = createServer({ maxHeaderSize: 8192, requestTimeout: 5000, keepAliveTimeout: 1000 }, (request, response) => {
    if (!script || request.method !== 'GET' || request.url !== path || request.headers.host !== authority) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'application/x-ns-proxy-autoconfig', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(script) });
    response.end(script);
  });
  pac.maxConnections = 32;
  pac.listen(0, '127.0.0.1');
  await once(pac, 'listening');
  const address = pac.address();
  if (!address || typeof address === 'string' || signal.aborted) {
    pac.close();
    throw new NetworkScopeError('failed');
  }
  const authority = '127.0.0.1:' + address.port;
  const child = spawn(helper, [], { stdio: ['pipe', 'pipe', 'ignore'], env: { LANG: 'C', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' } });
  let committed = false;
  let ready = false;
  let closing = false;
  let finished = false;
  let resolveExit!: (code: number | null) => void;
  const exit = new Promise<number | null>((resolve) => {
    resolveExit = resolve;
  });
  let rejectStart!: (error: NetworkScopeError) => void;
  const end = () => {
    if (closing) return;
    closing = true;
    child.stdin.end();
    if (!ready) rejectStart(new NetworkScopeError('failed'));
  };
  async function close() {
    end();
    // 授权对话框可以比用户操作持续更久。没有回传 APPLY 的助手即使稍后获准也不能修改系统。
    if (!committed) {
      pac.close();
      pac.closeAllConnections();
      return;
    }
    const code = await Promise.race([exit, delay(6500, undefined, { ref: false })]);
    if (code === null || code === undefined || code === 15) throw new NetworkScopeError('restore');
  }
  const started = new Promise<void>((resolve, reject) => {
    rejectStart = reject;
    let reply = '';
    const timer = setTimeout(end, 70_000);
    timer.unref();
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      reply += chunk;
      if (closing || reply.length > 32769 || ready) return end();
      if (!reply.includes('\n')) return;
      if (!script) {
        try {
          script = networkPacScript(route, JSON.parse(reply));
          reply = '';
          child.stdin.write('http://' + authority + path + '\n');
        } catch {
          reject(new NetworkScopeError('conflict'));
          end();
        }
      } else if (!committed && reply === 'LOCKED\n' && !signal.aborted) {
        reply = '';
        committed = true;
        child.stdin.write('APPLY\n');
      } else if (committed && reply === 'READY\n') {
        ready = true;
        clearTimeout(timer);
        resolve();
      } else end();
    });
    child.once('error', () => reject(new NetworkScopeError('failed')));
    child.stdin.on('error', () => {
      if (!ready) end();
    });
    child.once('close', (code) => {
      finished = true;
      clearTimeout(timer);
      if (pac.listening) {
        pac.close();
        pac.closeAllConnections();
      }
      resolveExit(code);
      if (!ready) reject(new NetworkScopeError(code === 10 ? 'conflict' : code === 11 ? 'permission' : code === 15 ? 'restore' : 'failed'));
      else if (!closing) lost(code === null || code === 15);
    });
  });
  signal.addEventListener('abort', end, { once: true });
  try {
    await started;
    if (finished || signal.aborted) throw new NetworkScopeError('failed');
    return { close };
  } catch (error) {
    if (!finished) await close();
    throw error;
  } finally {
    signal.removeEventListener('abort', end);
  }
}

export type NetworkRouteOptions = {
  systemHelper: string;
  setRoute(route: NetworkExtensionRoute | null): Promise<void>;
};

/** 生效范围跟随 worker 生命周期。故障转移保持同一规则和端口的系统租约，不重复请求授权。 */
export function createNetworkRouteManager(options: NetworkRouteOptions, lost: (unsafe: boolean) => void) {
  let sharing: Awaited<ReturnType<typeof shareWithSystem>> | undefined;
  let sharedRoute = '';
  let attached = false;
  let tail = Promise.resolve();
  let pending: AbortController | undefined;
  const enqueue = (operation: () => Promise<void>) => {
    const result = tail.then(operation);
    tail = result.catch(() => undefined);
    return result;
  };
  const release = async () => {
    try {
      await sharing?.close();
      sharing = undefined;
      sharedRoute = '';
    } finally {
      if (attached) {
        await options.setRoute(null);
        attached = false;
      }
    }
  };
  return {
    release() {
      pending?.abort();
      return enqueue(release);
    },
    activate(scope: unknown, route: NetworkExtensionRoute, approved: boolean, signal: AbortSignal) {
      return enqueue(async () => {
        signal.throwIfAborted();
        if (scope === 'manual' && !route.password) return release();
        if ((scope !== 'system' && scope !== 'astra') || Boolean(route.password) !== (scope === 'astra')) throw new NetworkScopeError('failed');
        const identity = scope === 'system' ? JSON.stringify(route) : '';
        if (identity && identity !== sharedRoute && !approved) throw new NetworkScopeError('permission');
        if (sharing && identity !== sharedRoute) await release();
        const controller = new AbortController();
        pending = controller;
        const combined = AbortSignal.any([signal, controller.signal]);
        try {
          combined.throwIfAborted();
          attached = true;
          await options.setRoute(route);
          combined.throwIfAborted();
          if (identity && !sharing) {
            sharing = await shareWithSystem(options.systemHelper, route, combined, lost);
            sharedRoute = identity;
          }
          combined.throwIfAborted();
        } catch (error) {
          await release();
          throw error;
        } finally {
          pending = undefined;
        }
      });
    },
  };
}
