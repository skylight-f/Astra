import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstat, realpath, mkdtemp, chmod, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer, connect } from 'node:net';
import { basename, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const loopback = '127.0.0.1';

export class NetworkRuntimeError extends Error {}
export type ProxyScope = 'manual' | 'astra' | 'system';

export interface NetworkCoreOptions {
  runDir: string;
  demo: boolean;
}

/** 参数只能来自宿主的固定私有通道，不允许 Renderer 指定可执行文件或启动参数。 */
export function readNetworkCoreOptions(args: readonly string[]): NetworkCoreOptions {
  const value = (key: string) => {
    const entries = args.filter((arg) => arg.startsWith(`--${key}=`));
    if (entries.length !== 1) throw new NetworkRuntimeError('网络核心启动参数不完整。');
    return entries[0]!.slice(key.length + 3);
  };
  const runDir = value('network-run-dir');
  if (process.platform !== 'darwin' || !isAbsolute(runDir)) throw new NetworkRuntimeError('仅支持已验证的 macOS 网络核心。');
  return { runDir, demo: args.includes('--network-demo') };
}

async function privateDirectory(path: string): Promise<string> {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) throw new NetworkRuntimeError('网络核心临时目录不是当前用户的私有目录。');
  return realpath(path);
}

export interface NetworkCoreLease {
  readonly ready: Promise<number>;
  /** true 表示守护助手已确认回收，而非仅仅关闭了 IPC。 */
  readonly exited: Promise<boolean>;
  activate(scope: ProxyScope, requestId?: number): Promise<void>;
  stop(): Promise<void>;
}
export type NetworkCoreLauncher = (directory: string, config: string) => NetworkCoreLease;

/** 临时占位只为挑选随机端口，不将探测成功误认为内核已经绑定。 */
async function reservePort(port = 0): Promise<number> {
  const server = createServer();
  return new Promise<number>((resolve, reject) => {
    server.once('error', () => reject(new NetworkRuntimeError(port ? '指定的本机代理端口已被占用或无法绑定，请修改端口后重试。' : '无法选择本机控制端口。')));
    server.listen({ host: loopback, port, exclusive: true }, () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new NetworkRuntimeError('无法选择本机端口。'));
        return;
      }
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
}

// 即便启动途中失败，也保留当前实际子进程的清理能力，拒绝孤儿进程。
const pendingStops = new Set<() => Promise<void>>();
export async function stopPendingNetworkCores(): Promise<void> {
  for (const stop of [...pendingStops]) await stop();
}

export interface RunningNetworkCore {
  readonly port: number;
  readonly stopped: boolean;
  readonly authorization?: string;
  activate(requestId?: number): Promise<void>;
  health(signal?: AbortSignal): Promise<boolean>;
  stop(): Promise<void>;
}

/** 不接受任意 Mihomo 配置：只有一个经过 policy 校验的节点和固定规则。 */
function configuration(port: number, controller: number, secret: string, proxy: Record<string, unknown>, rules: readonly string[], credential?: string) {
  return {
    // Astra 的出口只用 HTTP CONNECT。内部模式不开 SOCKS 或 UDP 入口。
    ...(credential ? { port, authentication: [credential] } : { 'mixed-port': port }),
    'allow-lan': false,
    'bind-address': loopback,
    ipv6: false,
    mode: 'rule',
    'log-level': 'silent',
    'external-controller': `${loopback}:${controller}`,
    secret,
    'geo-auto-update': false,
    'find-process-mode': 'off',
    tun: { enable: false },
    dns: { enable: false },
    sniffer: { enable: false },
    profile: { 'store-selected': false, 'store-fake-ip': false },
    proxies: [proxy],
    'proxy-groups': [{ name: 'ASTRA_PUBLIC', type: 'select', proxies: [proxy.name] }],
    rules,
  };
}

/** 校验本进程 PID 的监听所有权；同端口上别的服务响应成功也不能标为 ready。 */
async function ownsListeners(pid: number, ports: readonly number[], signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    execFile('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fpn'], { timeout: 1500, maxBuffer: 64 * 1024, signal }, (error, stdout) => {
      if (error) return resolve(false);
      const lines = stdout.split('\n');
      if (!lines.includes(`p${pid}`)) return resolve(false);
      const names = lines.filter((line) => line.startsWith('n')).map((line) => line.slice(1).replace(/ \(LISTEN\)$/u, ''));
      const expected = ports.map((port) => `${loopback}:${port}`);
      resolve(names.length === expected.length && expected.every((name) => names.includes(name)));
    });
  });
}

/** 认证控制面的本机 GET 不访问外部地址，也不把控制面或密钥返回给宿主。 */
async function controllerHealthy(port: number, secret: string, proxyPort: number, internal: boolean, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    let ended = false;
    const finish = (ok: boolean) => {
      if (ended) return;
      ended = true;
      resolve(ok);
    };
    const req = request({ host: loopback, port, method: 'GET', path: '/configs', headers: { authorization: `Bearer ${secret}` }, timeout: 1200, signal, agent: false }, (res) => {
      let size = 0;
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 128 * 1024) {
          res.destroy();
          finish(false);
        } else chunks.push(chunk);
      });
      res.on('error', () => finish(false));
      res.on('aborted', () => finish(false));
      res.on('end', () => {
        try {
          const data = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
          const tun = data.tun as { enable?: unknown } | undefined;
          const dns = data.dns as { enable?: unknown } | undefined;
          const listening = internal ? data.port === proxyPort && !data['mixed-port'] && !data['socks-port'] : data['mixed-port'] === proxyPort;
          finish(res.statusCode === 200 && listening && data['allow-lan'] !== true && tun?.enable !== true && dns?.enable !== true && (data.mode === undefined || data.mode === 'rule'));
        } catch {
          finish(false);
        }
      });
    });
    const timer = setTimeout(() => req.destroy(new Error('timeout')), 1600);
    timer.unref?.();
    req.once('timeout', () => req.destroy(new Error('timeout')));
    req.once('error', () => finish(false));
    req.once('close', () => clearTimeout(timer));
    req.end();
  });
}

/** HTTP 使用不可路由的回环目标；SOCKS 只发协议问候，不发 CONNECT。 */
async function localProtocol(port: number, protocol: 'http' | 'socks' | 'challenge', signal?: AbortSignal, authorization?: string): Promise<boolean> {
  if (signal?.aborted) return false;
  return new Promise<boolean>((resolve) => {
    const socket = connect({ host: loopback, port });
    let bytes = Buffer.alloc(0);
    let finished = false;
    const finish = (ok: boolean) => {
      if (finished) return;
      finished = true;
      signal?.removeEventListener('abort', abort);
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const abort = () => finish(false);
    const timer = setTimeout(abort, 1500);
    timer.unref?.();
    signal?.addEventListener('abort', abort, { once: true });
    socket.once('error', abort);
    socket.once('close', abort);
    const authHeader = authorization ? `Proxy-Authorization: ${authorization}\r\n` : '';
    // 认证握手也使用 CONNECT，只有正确凭据的 200 和无凭据的 407 同时成立才允许内部路由。
    const method = authorization || protocol === 'challenge' ? 'CONNECT 127.0.0.1:1' : 'GET http://127.0.0.1:1/';
    socket.once('connect', () => socket.write(protocol === 'socks' ? Buffer.from([5, 1, 0]) : `${method} HTTP/1.1\r\nHost: 127.0.0.1:1\r\n${authHeader}Connection: close\r\n\r\n`));
    socket.on('data', (chunk: Buffer) => {
      bytes = Buffer.concat([bytes, chunk]);
      if (protocol === 'socks' && bytes.length >= 2) finish(bytes[0] === 5 && bytes[1] === 0);
      else if (protocol === 'challenge' && bytes.includes(10)) finish(/^HTTP\/1\.[01] 407(?: |\r)/u.test(bytes.toString('ascii')));
      else if (authorization && bytes.includes(10)) finish(/^HTTP\/1\.[01] 200(?: |\r)/u.test(bytes.toString('ascii')));
      else if (protocol === 'http' && bytes.includes(10)) finish(/^HTTP\/1\.[01] (?!407)[1-5]\d{2}(?: |\r)/u.test(bytes.toString('ascii')));
      else if (bytes.length > 4096) finish(false);
    });
  });
}

export async function startNetworkCore(
  options: NetworkCoreOptions,
  launch: NetworkCoreLauncher,
  proxy: Record<string, unknown>,
  rules: readonly string[],
  requestedPort: number,
  scope: ProxyScope,
  signal: AbortSignal,
  onUnexpectedExit: () => void,
): Promise<RunningNetworkCore> {
  if (!Number.isInteger(requestedPort) || requestedPort < 1024 || requestedPort > 65535) throw new NetworkRuntimeError('本机代理端口必须在 1024–65535 之间。');
  const root = await privateDirectory(options.runDir);
  signal.throwIfAborted();
  const dir = await mkdtemp(join(root, 'core-'));
  let lease: NetworkCoreLease | undefined;
  let pid: number | undefined;
  let exited = false;
  let lost = false;
  let stopping = false;
  let ready = false;
  let cleanupPromise: Promise<void> | undefined;
  const cleanup = () => (cleanupPromise ??= rm(dir, { recursive: true, force: true }));
  let stopPromise: Promise<void> | undefined;
  const stop = async () => {
    stopping = true;
    if (lease && !exited) await lease.stop();
    exited = true;
    await cleanup();
  };
  const close = () => {
    if (!stopPromise) {
      stopPromise = stop()
        .then(() => {
          pendingStops.delete(close);
        })
        .catch((error) => {
          stopPromise = undefined;
          throw error;
        });
    }
    return stopPromise;
  };
  try {
    await chmod(dir, 0o700);
    const port = await reservePort(requestedPort);
    let controller = await reservePort();
    for (let i = 0; controller === port && i < 4; i += 1) controller = await reservePort();
    if (controller === port) throw new NetworkRuntimeError('无法选择独立的本机控制端口。');
    const secret = randomBytes(32).toString('hex');
    signal.throwIfAborted();
    pendingStops.add(close);
    const credential = scope === 'astra' ? `astra:${randomBytes(32).toString('hex')}` : undefined;
    const authorization = credential ? 'Basic ' + Buffer.from(credential).toString('base64') : undefined;
    lease = launch(basename(dir), JSON.stringify(configuration(port, controller, secret, proxy, rules, credential)));
    void lease.exited.then((confirmed) => {
      if (confirmed) exited = true;
      else lost = true;
      if (confirmed && !stopping) void cleanup().catch(() => undefined);
      if (ready && !stopping) onUnexpectedExit();
    });
    pid = await lease.ready;
    const health = async (checkSignal?: AbortSignal) => {
      if (exited || lost || !pid || stopping || checkSignal?.aborted || !(await ownsListeners(pid, [port, controller], checkSignal))) return false;
      const verified = await Promise.all([
        controllerHealthy(controller, secret, port, Boolean(authorization), checkSignal),
        localProtocol(port, 'http', checkSignal, authorization),
        localProtocol(port, authorization ? 'challenge' : 'socks', checkSignal),
      ]);
      return !exited && !lost && !stopping && !checkSignal?.aborted && verified.every(Boolean);
    };
    const deadline = Date.now() + 10_000;
    while (!exited && !lost && Date.now() < deadline) {
      signal.throwIfAborted();
      if (await health(signal)) {
        ready = true;
        return {
          port,
          authorization,
          activate: (requestId) => lease!.activate(scope, requestId),
          get stopped() {
            return exited;
          },
          health,
          stop: close,
        };
      }
      await delay(150, undefined, { signal });
    }
    throw new NetworkRuntimeError(exited ? '网络核心已退出，未建立本机代理。' : '无法确认本机代理协议及监听所有权。');
  } catch (error) {
    await close();
    throw error;
  }
}
