import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { constants, rmSync } from 'node:fs';
import { lstat, open, realpath, mkdtemp, chmod, writeFile, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer, connect } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const loopback = '127.0.0.1';
const machOMagic = new Set(['feedface', 'cefaedfe', 'feedfacf', 'cffaedfe', 'cafebabe', 'bebafeca', 'cafebabf', 'bfbafeca']);

export class NetworkRuntimeError extends Error {}

export interface NetworkCoreOptions {
  corePath: string;
  sha256: string;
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
  const corePath = value('network-core-path');
  const sha256 = value('network-core-sha256').toLowerCase();
  const runDir = value('network-run-dir');
  if (process.platform !== 'darwin' || !isAbsolute(corePath) || !isAbsolute(runDir) || !/^[a-f0-9]{64}$/u.test(sha256)) throw new NetworkRuntimeError('仅支持已验证的 macOS 网络核心。');
  return { corePath, sha256, runDir, demo: args.includes('--network-demo') };
}

async function privateDirectory(path: string): Promise<string> {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) throw new NetworkRuntimeError('网络核心临时目录不是当前用户的私有目录。');
  return realpath(path);
}

/** 打开真实 Mach-O 文件后对同一文件描述符计算哈希，拒绝脚本和符号链接。 */
async function verifiedCore(options: NetworkCoreOptions, signal: AbortSignal): Promise<string> {
  const path = await realpath(options.corePath);
  const entry = await lstat(options.corePath);
  if (!entry.isFile() || entry.isSymbolicLink() || (entry.mode & 0o111) === 0) throw new NetworkRuntimeError('网络核心不是受支持的原生可执行文件。');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.ino !== entry.ino || stat.dev !== entry.dev || stat.size < 4) throw new NetworkRuntimeError('网络核心文件身份已变化。');
    const first = Buffer.alloc(4);
    const read = await file.read(first, 0, 4, 0);
    if (read.bytesRead !== 4 || !machOMagic.has(first.toString('hex'))) throw new NetworkRuntimeError('网络核心必须是原生 Mach-O，不接受脚本。');
    const hash = createHash('sha256');
    const stream = file.createReadStream({ autoClose: false, start: 0 });
    const abort = () => stream.destroy(new Error('cancelled'));
    signal.addEventListener('abort', abort, { once: true });
    try {
      signal.throwIfAborted();
      for await (const chunk of stream) hash.update(chunk as Buffer);
    } finally {
      signal.removeEventListener('abort', abort);
      stream.destroy();
    }
    const after = await lstat(path);
    if (after.isSymbolicLink() || after.dev !== stat.dev || after.ino !== stat.ino || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs || hash.digest('hex') !== options.sha256)
      throw new NetworkRuntimeError('网络核心完整性校验未通过。');
    return path;
  } finally {
    await file.close();
  }
}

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
const liveChildren = new Map<ChildProcess, string>();
// 正常退出最后一道清理只针对本进程亲自启动的 PID 和生成的私有目录。
process.once('exit', () => {
  for (const [child, dir] of liveChildren) {
    try {
      child.kill('SIGKILL');
    } catch {
      /* 已退出的进程无须清理。 */
    }
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 宿主仍保留私有运行目录。 */
    }
  }
});
export async function stopPendingNetworkCores(): Promise<void> {
  for (const stop of [...pendingStops]) await stop();
}

export interface RunningNetworkCore {
  readonly port: number;
  readonly stopped: boolean;
  health(signal?: AbortSignal): Promise<boolean>;
  stop(): Promise<void>;
}

/** 不接受任意 Mihomo 配置：只有一个经过 policy 校验的节点和固定规则。 */
function configuration(port: number, controller: number, secret: string, proxy: Record<string, unknown>, rules: readonly string[]) {
  return {
    'mixed-port': port,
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
async function controllerHealthy(port: number, secret: string, mixedPort: number, signal?: AbortSignal): Promise<boolean> {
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
          finish(res.statusCode === 200 && data['mixed-port'] === mixedPort && data['allow-lan'] !== true && tun?.enable !== true && dns?.enable !== true && (data.mode === undefined || data.mode === 'rule'));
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
async function localProtocol(port: number, protocol: 'http' | 'socks', signal?: AbortSignal): Promise<boolean> {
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
    socket.once('connect', () => socket.write(protocol === 'socks' ? Buffer.from([5, 1, 0]) : 'GET http://127.0.0.1:1/ HTTP/1.1\r\nHost: 127.0.0.1:1\r\nConnection: close\r\n\r\n'));
    socket.on('data', (chunk: Buffer) => {
      bytes = Buffer.concat([bytes, chunk]);
      if (protocol === 'socks' && bytes.length >= 2) finish(bytes[0] === 5 && bytes[1] === 0);
      else if (protocol === 'http' && bytes.includes(10)) finish(/^HTTP\/1\.[01] [1-5]\d{2}(?: |\r)/u.test(bytes.toString('ascii')));
      else if (bytes.length > 4096) finish(false);
    });
  });
}

export async function startNetworkCore(options: NetworkCoreOptions, proxy: Record<string, unknown>, rules: readonly string[], requestedPort: number, signal: AbortSignal, onUnexpectedExit: () => void): Promise<RunningNetworkCore> {
  if (!Number.isInteger(requestedPort) || requestedPort < 1024 || requestedPort > 65535) throw new NetworkRuntimeError('本机代理端口必须在 1024–65535 之间。');
  const executable = await verifiedCore(options, signal);
  const root = await privateDirectory(options.runDir);
  signal.throwIfAborted();
  const dir = await mkdtemp(join(root, 'core-'));
  let child: ChildProcess | undefined;
  let exited = false;
  let stopping = false;
  let ready = false;
  let cleanupPromise: Promise<void> | undefined;
  let exitResolve: (() => void) | undefined;
  const exit = new Promise<void>((resolve) => (exitResolve = resolve));
  const cleanup = () => (cleanupPromise ??= rm(dir, { recursive: true, force: true }));
  let stopPromise: Promise<void> | undefined;
  const stop = async () => {
    stopping = true;
    if (!child || exited) {
      await cleanup();
      return;
    }
    child.kill('SIGTERM');
    await Promise.race([exit, delay(1500)]);
    if (!exited) {
      child.kill('SIGKILL');
      await Promise.race([exit, delay(1500)]);
    }
    if (!exited) throw new NetworkRuntimeError('无法确认网络核心进程已停止。');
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
    const config = join(dir, 'config.json');
    await writeFile(config, JSON.stringify(configuration(port, controller, secret, proxy, rules)), { mode: 0o600, flag: 'wx' });
    signal.throwIfAborted();
    pendingStops.add(close);
    child = spawn(executable, ['-d', dir, '-f', config], { cwd: dir, env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: dir, TMPDIR: dir, LANG: 'C', LC_ALL: 'C' }, stdio: 'ignore', shell: false });
    liveChildren.set(child, dir);
    const onExit = () => {
      if (exited) return;
      exited = true;
      if (child) liveChildren.delete(child);
      exitResolve?.();
      if (ready && !stopping) {
        void cleanup().catch(() => undefined);
        onUnexpectedExit();
      }
    };
    child.once('exit', onExit);
    child.once('error', () => {
      if (!child?.pid) onExit();
    });
    child.once('close', onExit);
    const health = async (checkSignal?: AbortSignal) => {
      if (exited || !child?.pid || stopping || checkSignal?.aborted || !(await ownsListeners(child.pid, [port, controller], checkSignal))) return false;
      const verified = await Promise.all([controllerHealthy(controller, secret, port, checkSignal), localProtocol(port, 'http', checkSignal), localProtocol(port, 'socks', checkSignal)]);
      return !exited && !stopping && !checkSignal?.aborted && verified.every(Boolean);
    };
    const deadline = Date.now() + 10_000;
    while (!exited && Date.now() < deadline) {
      signal.throwIfAborted();
      if (await health(signal)) {
        ready = true;
        return {
          port,
          get stopped() {
            return exited;
          },
          health,
          stop: close,
        };
      }
      await delay(150, undefined, { signal });
    }
    throw new NetworkRuntimeError(exited ? '网络核心已退出，未建立本机代理。' : '无法确认本机 HTTP/SOCKS 代理及监听所有权。');
  } catch (error) {
    await close();
    throw error;
  }
}
