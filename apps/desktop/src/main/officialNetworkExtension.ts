import { app, BrowserWindow, dialog, ipcMain, protocol } from 'electron';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { distributionVersion } from './desktopDistribution.js';
import {
  downloadNetworkArtifact,
  networkCatalogUrl,
  networkExtensionScheme,
  openNetworkBundle,
  openNetworkCore,
  readNetworkFile,
  verifyNetworkBytes,
  verifyNetworkRelease,
  type NetworkArchitecture,
  type NetworkAssets,
  type OfficialNetworkRelease,
} from './officialNetworkArtifact.js';
import { launchNetworkExtensionWorker } from './networkExtensionWorker.js';
import { createNetworkExtensionProfile } from './networkExtensionProfile.js';
import type { NetworkRouteOptions } from './networkSystemProxy.js';
import type { SecretStore } from '@astra/local-server/security-core';
import workbenchTrust from './workbenchRelease.json' with { type: 'json' };

const fileTypes = { 'index.html': 'text/html; charset=utf-8', 'plugin.css': 'text/css; charset=utf-8', 'plugin.js': 'text/javascript; charset=utf-8' } as const;
const recordLimit = 96 * 1024;
/** 仅 Apple Silicon 的包支持签名实验通道；不会开放正式市场的稳定版目录。 */
const experimentalArch = 'arm64';
const actionNames = new Set([
  'getState',
  'loadSubscription',
  'loadExample',
  'setRules',
  'selectNode',
  'probeNodes',
  'cancelProbes',
  'setFailover',
  'setScope',
  'start',
  'stop',
  'diagnose',
  'refreshSubscription',
  'renameSubscription',
  'deleteSubscription',
  'setPort',
  'apply',
  'explainRule',
  'testConnection',
]);
type Installed = { release: OfficialNetworkRelease; assets: NetworkAssets; folder: string; index: Buffer; enabled: boolean };
type Candidate = { index: Buffer; release: OfficialNetworkRelease };
type Worker = Awaited<ReturnType<typeof launchNetworkExtensionWorker>>;

function inside(parent: string, child: string): boolean {
  const part = relative(parent, child);
  return part !== '' && part !== '..' && !part.startsWith('..' + sep) && !part.startsWith(sep);
}

/** 独立测试实例才可用临时目录和一次性签名根；正式包永远使用宿主公钥与固定市场。 */
async function demoConfig() {
  if (app.isPackaged || process.env.ASTRA_DEV_MODE !== 'test' || process.env.ASTRA_NETWORK_ISOLATED_DEMO !== '1' || !process.env.ASTRA_NETWORK_DEMO_ROOT || !process.env.ASTRA_NETWORK_DEMO_KEY) return null;
  const root = await realpath(process.env.ASTRA_NETWORK_DEMO_ROOT);
  const profile = await realpath(app.getPath('userData'));
  const fixtures = await realpath(join(root, 'fixtures'));
  if (!/^\/(?:private\/)?tmp\/astra-network-demo\.[A-Za-z0-9]+$/u.test(root) || !inside(root, profile) || !inside(root, fixtures) || inside(profile, fixtures)) {
    throw new Error('网络插件演示必须使用独立临时数据目录。');
  }
  return { fixtures, key: process.env.ASTRA_NETWORK_DEMO_KEY };
}

function inputFor(action: string, input: unknown, scoped: boolean): unknown {
  if (['setScope', 'probeNodes', 'setFailover', 'cancelProbes'].includes(action) && !scoped) throw new Error('请更新网络插件。');
  if (scoped && ['start', 'apply', 'setScope', 'probeNodes', 'setFailover'].includes(action)) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('网络插件请求无效。');
    const { scope, ids, enabled, target } = input as Record<string, unknown>;
    const size = Object.keys(input).length;
    if (action === 'probeNodes') {
      if (size === 1 && Array.isArray(ids) && ids.length > 0 && ids.length <= 2048 && ids.every((id) => typeof id === 'string' && /^[a-f0-9]{24}:[a-f0-9]{24}(?:-\d{1,3})?$/u.test(id))) return { ids };
    } else if (action === 'setFailover') {
      if (size === 2 && typeof enabled === 'boolean' && typeof target === 'string' && target.length <= 253 && /^[a-z0-9.-]*$/u.test(target)) return { enabled, target };
    } else if (size === 1 && (scope === 'manual' || scope === 'astra' || scope === 'system')) return { scope };
    throw new Error('网络插件请求无效。');
  }
  const expected =
    action === 'loadSubscription'
      ? ['url', 'label']
      : action === 'renameSubscription'
        ? ['id', 'label']
        : action === 'setRules'
          ? ['publicDomains', 'enterpriseDomains', 'enterpriseCidrs']
          : action === 'setPort'
            ? ['port']
            : ['explainRule', 'testConnection'].includes(action)
              ? ['target']
              : ['selectNode', 'refreshSubscription', 'deleteSubscription'].includes(action)
                ? ['id']
                : [];
  if (!expected.length) {
    if (input !== undefined) throw new Error('网络插件请求无效。');
    return undefined;
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('网络插件请求无效。');
  const object = input as Record<string, unknown>;
  if (Object.keys(object).some((key) => !expected.includes(key))) throw new Error('网络插件请求无效。');
  const field = (key: string, size: number) => {
    const value = object[key];
    if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > size || value.includes('\0')) throw new Error('网络插件请求无效。');
    return value;
  };
  if (action === 'setPort') {
    if (typeof object.port !== 'number' || !Number.isInteger(object.port) || object.port < 1024 || object.port > 65_535) throw new Error('本机端口必须为 1024–65535 的整数。');
    return { port: object.port };
  }
  if (action === 'loadSubscription') return { url: field('url', 4096), ...(object.label !== undefined ? { label: field('label', 300) } : {}) };
  if (action === 'renameSubscription') return { id: field('id', 100), label: field('label', 300) };
  if (['explainRule', 'testConnection'].includes(action)) return { target: field('target', 300) };
  if (action === 'setRules') return { publicDomains: field('publicDomains', 32_768), enterpriseDomains: field('enterpriseDomains', 32_768), enterpriseCidrs: field('enterpriseCidrs', 32_768) };
  return { id: field('id', 120) };
}

/** 只读检查属于本插件的崩溃标记，不扫描系统进程，不猜 PID。 */
async function hasUnconfirmedCore(root: string): Promise<boolean> {
  const list = await readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const running of list) {
    if (!running.isDirectory() || !/^\.running-[A-Za-z0-9]+$/u.test(running.name)) continue;
    const run = join(root, running.name);
    const entries = await readdir(run, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const core of entries) {
      if (!core.isDirectory() || !/^core-[A-Za-z0-9]+$/u.test(core.name)) continue;
      try {
        await lstat(join(run, core.name, '.guardian-live'));
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  }
  return false;
}

/** 只有已信任的顶层窗口可以调用权限边界；沙盒插件只用带来源检查的渲染器消息桥。 */
export function registerOfficialNetworkExtension(options: { isTrusted(window: BrowserWindow): boolean; readOnly(): boolean; keychain(): SecretStore; coreHelper: string; routes: NetworkRouteOptions; zh(): boolean }) {
  const arch: NetworkArchitecture | null = process.platform === 'darwin' && (process.arch === 'arm64' || process.arch === 'x64') ? process.arch : null;
  const root = join(app.getPath('userData'), 'official-network-extension');
  const pointer = join(root, 'installation.json');
  const candidates = new WeakMap<BrowserWindow, Candidate>();
  let installation: Installed | null = null;
  let initializing: Promise<void> | undefined;
  let test: Awaited<ReturnType<typeof demoConfig>> = null;
  let profile: ReturnType<typeof createNetworkExtensionProfile> | undefined;
  let broken = false;
  let helperAvailable = false;
  let runtimeUncertain = false;
  let accepted: Candidate | undefined;
  let endpoint: string | undefined;
  let starting: Promise<Worker> | undefined;
  let processEpoch = 0;
  let busy = false;
  let quitting = false;
  let confirming = false;
  let stopEpoch = 0;

  // 隔离演示的信任根必须已经由 demoConfig 校验，正式版不存在环境变量绕过。
  const releaseAvailable = () => helperAvailable && (arch === experimentalArch || Boolean(test));
  const activate = () => {
    endpoint = releaseAvailable() && !runtimeUncertain && installation?.enabled ? `${networkExtensionScheme}://${randomUUID()}/index.html` : undefined;
  };
  const publicState = () => ({
    supported: Boolean(arch) && !options.readOnly() && releaseAvailable(),
    demo: Boolean(test),
    ...(releaseAvailable() ? { channel: 'experimental' as const } : {}),
    version: installation?.release.version,
    enabled: installation?.enabled ?? false,
    entry: endpoint,
    broken: broken || runtimeUncertain,
  });
  function notify() {
    const state = publicState();
    for (const window of BrowserWindow.getAllWindows()) {
      if (options.isTrusted(window) && !window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('astra:official-network-changed', state);
    }
  }
  function parseRelease(index: Uint8Array, online: boolean) {
    if (!arch) throw new Error('当前平台不支持网络插件。');
    return verifyNetworkRelease(index, test?.key ?? workbenchTrust.publisher, { architecture: arch, hostVersion: distributionVersion, online, demo: Boolean(test) });
  }
  async function initialize() {
    if (!arch || options.readOnly()) return;
    test = await demoConfig();
    if (arch !== experimentalArch && !test) return;
    const helperFile = await lstat(options.coreHelper).catch(() => undefined);
    helperAvailable = Boolean(helperFile?.isFile() && (helperFile.mode & 0o111) !== 0);
    if (!releaseAvailable()) return;
    // 刚重启时旧助手有短暂的回收窗口。最终仍存在标记就锁定运行，不删目录也不碰进程。
    try {
      if (await hasUnconfirmedCore(root)) {
        await delay(2400);
        runtimeUncertain = await hasUnconfirmedCore(root);
      }
    } catch {
      runtimeUncertain = true;
    }
    profile = createNetworkExtensionProfile({ root, demo: Boolean(test), keychain: options.keychain });
    let recorded = false;
    try {
      const saved = await readNetworkFile(pointer, recordLimit);
      recorded = true;
      const parsed = JSON.parse(saved.toString('utf8')) as { folder?: unknown; index?: unknown; enabled?: unknown };
      if (typeof parsed.index !== 'string' || typeof parsed.enabled !== 'boolean') throw new Error('安装记录无效。');
      const index = Buffer.from(parsed.index, 'base64');
      const release = parseRelease(index, false);
      accepted = { index, release };
      if (parsed.folder === null && !parsed.enabled) return;
      if (typeof parsed.folder !== 'string' || !/^release-[A-Za-z0-9]+$/u.test(parsed.folder)) throw new Error('安装记录无效。');
      const folder = join(root, parsed.folder);
      if (!(await lstat(folder)).isDirectory()) throw new Error('安装记录无效。');
      const assets = openNetworkBundle(await readNetworkFile(join(folder, 'plugin.astraplugin'), release.artifact.bytes), release);
      verifyNetworkBytes(await readNetworkFile(join(folder, 'core'), release.core.bytes), release.core);
      installation = { folder, index, release, assets, enabled: parsed.enabled };
      activate();
    } catch (error) {
      if (recorded || (error as NodeJS.ErrnoException).code !== 'ENOENT') broken = true;
    }
  }
  function ready() {
    initializing ??= initialize();
    return initializing;
  }
  function assertEnabled(): Installed {
    if (!releaseAvailable() || runtimeUncertain || !installation?.enabled || !endpoint || quitting) throw new Error('当前未开放网络插件安装或运行。');
    return installation;
  }
  async function writeStateFile(path: string, data: string | Buffer) {
    const next = join(root, `.installation-${randomUUID()}.json`);
    try {
      await writeFile(next, data, { flag: 'wx', mode: 0o600 });
      await rename(next, path);
    } finally {
      await rm(next, { force: true }).catch(() => undefined);
    }
  }
  function writePointer(record: Installed) {
    return writeStateFile(pointer, JSON.stringify({ folder: relative(root, record.folder), index: record.index.toString('base64'), enabled: record.enabled }));
  }
  async function discover(window: BrowserWindow) {
    if (!arch || !releaseAvailable()) throw new Error('网络插件尚未正式开放。');
    const index = test ? await readNetworkFile(join(test.fixtures, 'index.json'), 48 * 1024) : await downloadNetworkArtifact(networkCatalogUrl(arch));
    const release = parseRelease(index, true);
    candidates.set(window, { index, release });
    return { version: release.version, sequence: release.sequence, bytes: release.artifact.bytes + release.core.compressedBytes, coreVersion: release.core.version, channel: release.channel };
  }
  async function install(window: BrowserWindow, sequence: unknown) {
    const candidate = candidates.get(window);
    if (!candidate || sequence !== candidate.release.sequence || candidate.release.sequence <= (installation?.release.sequence ?? 0)) throw new Error('请先重新核对可安装版本。');
    const release = parseRelease(candidate.index, true);
    const previousRelease = accepted?.release;
    if (
      broken ||
      runtimeUncertain ||
      (previousRelease &&
        (release.sequence < previousRelease.sequence || (release.sequence === previousRelease.sequence && (release.artifact.sha256 !== previousRelease.artifact.sha256 || release.core.sha256 !== previousRelease.core.sha256))))
    ) {
      throw new Error('安装记录或发行顺序无法核验，请检查官方版本。');
    }
    const bundle = test ? await readNetworkFile(join(test.fixtures, 'plugin.astraplugin'), release.artifact.bytes) : await downloadNetworkArtifact(release.artifact.url, release.artifact.bytes);
    const assets = openNetworkBundle(bundle, release);
    const compressed = test ? await readNetworkFile(join(test.fixtures, 'core.gz'), release.core.compressedBytes) : await downloadNetworkArtifact(release.core.url, release.core.compressedBytes);
    const core = await openNetworkCore(compressed, release);
    await mkdir(root, { recursive: true, mode: 0o700 });
    if (!(await lstat(root)).isDirectory()) throw new Error('网络插件安装目录无效。');
    const folder = await mkdtemp(join(root, 'release-'));
    const previous = installation;
    try {
      await writeFile(join(folder, 'plugin.astraplugin'), bundle, { flag: 'wx', mode: 0o600 });
      await writeFile(join(folder, 'core'), core, { flag: 'wx', mode: 0o700 });
      const next = { folder, index: candidate.index, release, assets, enabled: previous?.enabled ?? true };
      await closeWorker();
      if (!previous && accepted) await profile?.clear();
      await writePointer(next);
      accepted = candidate;
      installation = next;
      broken = false;
      activate();
      candidates.delete(window);
    } catch (error) {
      await rm(folder, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
    if (previous) await rm(previous.folder, { recursive: true, force: true }).catch(() => undefined);
    notify();
    return publicState();
  }
  async function changeEnabled(action: 'enable' | 'disable' | 'remove') {
    if (runtimeUncertain) throw new Error('不能确认上一代网络核心已停止，无法安全变更插件。');
    if (action !== 'enable') await closeWorker();
    if (action === 'remove') {
      // 以同一原子记录保留最近的签名，允许重装同一产物，不允许借正常卸载降级。
      if (accepted) await writeStateFile(pointer, JSON.stringify({ folder: null, index: accepted.index.toString('base64'), enabled: false }));
      else await rm(pointer, { force: true });
      if (installation) await rm(installation.folder, { recursive: true, force: true }).catch(() => undefined);
      installation = null;
      broken = false;
      activate();
      notify();
      await profile?.clear();
      return publicState();
    } else if (installation) {
      const next = { ...installation, enabled: action === 'enable' };
      await writePointer(next);
      installation = next;
    }
    activate();
    notify();
    return publicState();
  }
  function lockRuntime() {
    if (runtimeUncertain) return;
    runtimeUncertain = true;
    activate();
    notify();
  }
  function worker() {
    const current = assertEnabled();
    if (!starting) {
      const epoch = ++processEpoch;
      const target = checkAndLaunch(current, epoch).catch((error: unknown) => {
        if (epoch === processEpoch) starting = undefined;
        throw error;
      });
      starting = target;
    }
    return starting;
  }
  async function checkAndLaunch(record: Installed, epoch: number) {
    const coreFile = join(record.folder, 'core');
    const verifyInstalledCore = async () => verifyNetworkBytes(await readNetworkFile(coreFile, record.release.core.bytes), record.release.core);
    await verifyInstalledCore();
    if (!profile) throw new Error('网络插件配置尚未就绪。');
    const folder = await mkdtemp(join(root, 'worker-'));
    const workerFile = join(folder, 'worker.cjs');
    try {
      await writeFile(workerFile, record.assets['worker.cjs'], { flag: 'wx', mode: 0o600 });
      return await launchNetworkExtensionWorker({
        workerFile,
        coreFile,
        coreHelper: options.coreHelper,
        routes: record.release.apiVersion === 4 && !test ? options.routes : null,
        verifyInstalledCore,
        root,
        demo: Boolean(test),
        profile,
        onUnsafe: lockRuntime,
        onExit(confirmed) {
          if (epoch === processEpoch) starting = undefined;
          if (!confirmed) lockRuntime();
          void rm(folder, { recursive: true, force: true }).catch(() => undefined);
        },
      });
    } catch (error) {
      await rm(folder, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }
  async function closeWorker() {
    const active = starting;
    if (active) await (await active.catch(() => undefined))?.close();
  }
  protocol.handle(networkExtensionScheme, (request) => {
    const target = new URL(request.url);
    const entry = endpoint ? new URL(endpoint) : null;
    const name = target.pathname.slice(1);
    if (!releaseAvailable() || !entry || !installation?.enabled || request.method !== 'GET' || target.host !== entry.host || target.search || target.hash || !Object.hasOwn(fileTypes, name)) return new Response(null, { status: 404 });
    const file = name as keyof typeof fileTypes;
    const policy = "sandbox allow-scripts; default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; connect-src 'none'; object-src 'none'; worker-src 'none'";
    return new Response(installation.assets[file], { headers: { 'Content-Type': fileTypes[file], 'Content-Security-Policy': policy, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
  });
  ipcMain.handle('astra:official-network', async (event, action: unknown, input: unknown) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || window.isDestroyed() || !options.isTrusted(window) || event.senderFrame !== event.sender.mainFrame) throw new Error('网络插件请求来自不受信窗口。');
    await ready();
    if (action === 'status') return publicState();
    if (!arch || options.readOnly() || quitting || !releaseAvailable()) throw new Error('此窗口不支持当前网络插件操作。');
    if (busy) throw new Error('网络插件正在更新，请稍候。');
    if (action === 'discover') return discover(window);
    if (action === 'control') {
      assertEnabled();
      if (!input || typeof input !== 'object') throw new Error('网络插件请求无效。');
      const { entry, method, value } = input as Record<string, unknown>;
      if (!endpoint || entry !== endpoint || typeof method !== 'string' || !actionNames.has(method) || (method === 'loadExample' && !test)) throw new Error('此网络操作不受支持。');
      const safeInput = inputFor(method, value, installation?.release.apiVersion === 4);
      const system = ['start', 'apply'].includes(method) && (safeInput as { scope?: string } | undefined)?.scope === 'system';
      if (method === 'stop') stopEpoch++;
      const epoch = stopEpoch;
      if (system) {
        if (test || confirming) throw new Error('当前不能启用系统共享。');
        confirming = true;
        try {
          const zh = options.zh();
          const { response } = await dialog.showMessageBox(window, {
            type: 'warning',
            message: zh ? '将本机代理共享给系统？' : 'Share the local proxy with macOS?',
            detail: zh
              ? 'Astra 将为当前无线或有线网络临时设置自动代理。遵循系统设置的应用会通过 Astra 访问放行域名，其他目标沿用原路径。本机其他程序也可以使用该端口。停止后恢复原设置。已有自动配置或远端代理时不会启用共享。'
              : 'Astra will temporarily set automatic proxy configuration on the current Wi-Fi or Ethernet service. Apps using system settings will proxy allowed domains through Astra and keep their usual route elsewhere. Other local apps can also use this port. Stopping restores previous settings. Existing PAC files or remote proxies prevent sharing.',
            buttons: zh ? ['取消', '共享给系统'] : ['Cancel', 'Share with macOS'],
            defaultId: 0,
            cancelId: 0,
          });
          if (response !== 1 || window.isDestroyed() || !options.isTrusted(window) || endpoint !== entry || busy || quitting || epoch !== stopEpoch || options.readOnly()) throw new Error('已取消系统共享。');
        } finally {
          confirming = false;
        }
      }
      const runtime = await worker();
      if (['start', 'apply'].includes(method) && (epoch !== stopEpoch || endpoint !== entry || busy || quitting || options.readOnly())) throw new Error('已取消代理启动。');
      return runtime.request(method, safeInput, system);
    }
    busy = true;
    try {
      if (action === 'install') return await install(window, input);
      if (action === 'enable' || action === 'disable' || action === 'remove') return await changeEnabled(action);
      throw new Error('此网络操作不受支持。');
    } finally {
      busy = false;
    }
  });
  return {
    async close() {
      quitting = true;
      try {
        await closeWorker();
      } catch (error) {
        quitting = false;
        throw error;
      }
    },
  };
}
