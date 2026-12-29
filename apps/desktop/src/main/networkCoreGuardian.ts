import { spawn } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { networkRouteFromConfig } from './networkSystemProxy.js';

const coreDirectoryPattern = /^core-[A-Za-z0-9]+$/u;
const configLimit = 128 * 1024;
const startupTimeoutMs = 4500;
const shutdownTimeoutMs = 5000;

type NetworkCoreGuardianExit = { confirmed: boolean };
export type NetworkCoreGuardian = {
  route: ReturnType<typeof networkRouteFromConfig>;
  ready: Promise<number>;
  exited: Promise<NetworkCoreGuardianExit>;
  close(): Promise<void>;
};

/** 核心配置仅来自已验签 worker。主进程复核固定的安全开关，并持有租约唯一可写端。 */
function encodeConfig(value: unknown) {
  if (typeof value !== 'string' || !value.length || Buffer.byteLength(value, 'utf8') > configLimit) throw new Error('网络核心配置无效。');
  const config = JSON.parse(value) as Record<string, unknown>;
  const nested = (field: string) => {
    const entry = config[field];
    return entry && typeof entry === 'object' && !Array.isArray(entry) ? (entry as Record<string, unknown>) : undefined;
  };
  const listener = config?.authentication === undefined ? 'mixed-port' : 'port';
  const keys = [listener, 'allow-lan', 'bind-address', 'ipv6', 'mode', 'log-level', 'external-controller', 'secret', 'geo-auto-update', 'find-process-mode', 'tun', 'dns', 'sniffer', 'profile', 'proxies', 'proxy-groups', 'rules'];
  if (config?.authentication !== undefined) keys.push('authentication');
  const validPort = (port: unknown) => typeof port === 'number' && Number.isInteger(port) && port >= 1024 && port <= 65_535;
  const controller = typeof config?.['external-controller'] === 'string' && /^127\.0\.0\.1:(\d{4,5})$/u.exec(config['external-controller']);
  if (
    !config ||
    typeof config !== 'object' ||
    Array.isArray(config) ||
    Object.keys(config).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(config, key)) ||
    config['allow-lan'] !== false ||
    config['bind-address'] !== '127.0.0.1' ||
    config.ipv6 !== false ||
    config.mode !== 'rule' ||
    config['log-level'] !== 'silent' ||
    !validPort(config[listener]) ||
    !controller ||
    !validPort(Number(controller[1])) ||
    Number(controller[1]) === config[listener] ||
    typeof config.secret !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(config.secret) ||
    config['geo-auto-update'] !== false ||
    config['find-process-mode'] !== 'off' ||
    !['tun', 'dns', 'sniffer'].every((field) => Object.keys(nested(field) ?? {}).length === 1 && nested(field)?.enable === false) ||
    Object.keys(nested('profile') ?? {}).length !== 2 ||
    nested('profile')?.['store-selected'] !== false ||
    nested('profile')?.['store-fake-ip'] !== false ||
    !Array.isArray(config.proxies) ||
    config.proxies.length !== 1 ||
    !Array.isArray(config['proxy-groups']) ||
    config['proxy-groups'].length !== 1 ||
    !Array.isArray(config.rules) ||
    config.rules.at(-1) !== 'MATCH,REJECT'
  ) {
    throw new Error('网络核心配置不符合本机代理实验权限。');
  }
  const payload = Buffer.allocUnsafe(4 + Buffer.byteLength(value, 'utf8'));
  payload.writeUInt32BE(payload.length - 4, 0);
  payload.write(value, 4, 'utf8');
  return { payload, route: networkRouteFromConfig(config) };
}

export async function launchNetworkCoreGuardian(options: { helper: string; coreFile: string; root: string; directory: unknown; config: unknown; allowed(): boolean }): Promise<NetworkCoreGuardian> {
  if (typeof options.directory !== 'string' || !coreDirectoryPattern.test(options.directory)) throw new Error('网络核心工作目录无效。');
  const root = await realpath(options.root);
  const directory = join(root, options.directory);
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0 || (await realpath(directory)) !== directory) throw new Error('网络核心工作目录无效。');
  const executable = await realpath(options.coreFile);
  const { payload, route } = encodeConfig(options.config);
  if (!options.allowed()) throw new Error('网络插件进程已退出。');
  // 真正的执行文件和 helper 仅由宿主发行路径确定，Renderer 或 worker 均不能指定。
  const child = spawn(options.helper, [executable, directory], {
    cwd: directory,
    env: { LANG: 'C', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
    stdio: ['pipe', 'pipe', 'ignore'],
    shell: false,
  });
  let resolveReady!: (pid: number) => void;
  let rejectReady!: (error: Error) => void;
  let resolveExit!: (status: NetworkCoreGuardianExit) => void;
  const ready = new Promise<number>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const exited = new Promise<NetworkCoreGuardianExit>((resolve) => {
    resolveExit = resolve;
  });
  let started = false;
  let releasing = false;
  let stdout = '';
  let closing: Promise<void> | undefined;
  function release() {
    if (!releasing) {
      releasing = true;
      child.stdin.end();
    }
  }
  function rejectStartup() {
    release();
    rejectReady(new Error('未能确认网络核心安全启动。'));
  }
  const startup = setTimeout(rejectStartup, startupTimeoutMs);
  startup.unref();
  child.stdin.on('error', rejectStartup);
  child.stdout.on('data', (chunk: Buffer) => {
    if (started || stdout.length + chunk.length > 32) return rejectStartup();
    stdout += chunk.toString('ascii');
    if (!stdout.includes('\n')) return;
    const reply = /^READY ([1-9]\d{0,8})\n$/u.exec(stdout);
    if (!reply || releasing) return rejectStartup();
    clearTimeout(startup);
    started = true;
    resolveReady(Number(reply[1]));
  });
  let spawnError = false;
  child.once('error', () => {
    spawnError = !child.pid;
    rejectStartup();
  });
  child.once('close', (code, signal) => {
    clearTimeout(startup);
    if (!started) rejectReady(new Error('网络核心回收助手未就绪。'));
    // 0：租约正常结束并回收；20：核心自行退出且已回收；21：启动前失败/已清理。信号退出从不当作回收。
    resolveExit({ confirmed: spawnError || (signal === null && (code === 0 || code === 20 || code === 21)) });
  });
  child.stdin.write(payload, () => payload.fill(0));

  return {
    route,
    ready,
    exited,
    close() {
      if (closing) return closing;
      release();
      closing = Promise.race([exited, delay(shutdownTimeoutMs, null, { ref: false })])
        .then((status) => {
          if (!status?.confirmed) throw new Error('网络核心停止尚未确认，已暂停插件运行。');
        })
        .catch((error: unknown) => {
          closing = undefined;
          throw error;
        });
      return closing;
    },
  };
}
