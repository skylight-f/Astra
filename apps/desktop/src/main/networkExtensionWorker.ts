import { utilityProcess } from 'electron';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { launchNetworkCoreGuardian, type NetworkCoreGuardian } from './networkCoreGuardian.js';
import { createNetworkRouteManager, NetworkScopeError, type NetworkRouteOptions } from './networkSystemProxy.js';

type Pending = { done(value: unknown): void; fail(error: Error): void; timeout: ReturnType<typeof setTimeout>; approved: boolean };

export async function launchNetworkExtensionWorker(options: {
  workerFile: string;
  coreFile: string;
  coreHelper: string;
  routes: NetworkRouteOptions | null;
  verifyInstalledCore(): Promise<void>;
  root: string;
  demo: boolean;
  profile: { load(): Promise<unknown>; save(value: unknown): Promise<void> };
  onExit(confirmed: boolean): void;
  onUnsafe(): void;
}) {
  const initialProfile = await options.profile.load();
  const directory = await mkdtemp(join(options.root, '.running-'));
  let child: Electron.UtilityProcess;
  try {
    const args = [`--network-run-dir=${directory}`, ...(options.demo ? ['--network-demo'] : [])];
    /** 不继承 HOME、账户认证、代理、节点或调试环境。子进程只收到当前安装路径及固定目的。 */
    child = utilityProcess.fork(options.workerFile, args, { serviceName: 'Astra Network', cwd: directory, env: { LANG: 'C', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, stdio: ['ignore', 'ignore', 'ignore'] });
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  let lastId = 0;
  let lastSaveId = 0;
  let lastCoreId = 0;
  let confirmedLease = 0;
  let saving: Promise<void> | undefined;
  let exited = false;
  let uncertain = false;
  let closing: Promise<void> | undefined;
  const pending = new Map<number, Pending>();
  type Core = { id: number; controller: AbortController; activated: boolean; opening: Promise<NetworkCoreGuardian> };
  let core: Core | undefined;
  const routes =
    options.routes &&
    createNetworkRouteManager(options.routes, (unsafe) => {
      if (unsafe) markUnsafe();
      void releaseRoute().catch(markUnsafe);
      void stopCore().catch(markUnsafe);
    });
  async function releaseRoute() {
    await routes?.release();
  }
  async function activateRoute(lease: unknown, scope: unknown, requestId: unknown) {
    const current = core;
    if (!current || current.id !== lease || current.activated || closing || uncertain || exited) throw new NetworkScopeError('failed');
    if (options.demo && scope === 'manual') return;
    if (!routes || options.demo) throw new NetworkScopeError('failed');
    const guardian = await current.opening;
    await guardian.ready;
    if (core !== current || current.controller.signal.aborted) throw new NetworkScopeError('failed');
    // 共享确认只属于发起本次切换的同一条用户命令，后台巡检只能复用现有共享。
    const request = typeof requestId === 'number' ? pending.get(requestId) : undefined;
    const approved = scope === 'system' && request?.approved === true;
    if (approved) request.approved = false;
    current.activated = true;
    await routes.activate(scope, guardian.route, approved, current.controller.signal);
  }

  function reply(value: Record<string, unknown>) {
    if (exited) return;
    try {
      child.postMessage(value);
    } catch {
      // Worker 退出事件将释放本代租约，并在确认回收之后解除阻塞。
    }
  }
  function markUnsafe() {
    if (uncertain) return;
    uncertain = true;
    options.onUnsafe();
  }
  function finishCore(record: Core, confirmed: boolean) {
    if (core !== record) return;
    // 同端口切换期间保留路由。核心自行退出时，即使设置页已关闭也必须撤销。
    if (record.activated && !record.controller.signal.aborted) void releaseRoute().catch(markUnsafe);
    record.controller.abort();
    if (confirmed) {
      confirmedLease = record.id;
      core = undefined;
    } else markUnsafe();
    reply({ type: 'core-exit', lease: record.id, confirmed });
  }
  async function startCore(id: number, name: unknown, config: unknown) {
    if (exited || closing || core || uncertain) return reply({ type: 'core-result', id, ok: false });
    const controller = new AbortController();
    const record: Core = {
      id,
      controller,
      activated: false,
      opening: Promise.resolve().then(async () => {
        await options.verifyInstalledCore();
        return launchNetworkCoreGuardian({
          helper: options.coreHelper,
          coreFile: options.coreFile,
          root: directory,
          directory: name,
          config,
          allowed: () => !exited && !controller.signal.aborted && core === record,
        });
      }),
    };
    core = record;
    try {
      const lease = await record.opening;
      void lease.exited.then(({ confirmed }) => finishCore(record, confirmed));
      const pid = await lease.ready;
      reply({ type: 'core-result', id, pid, ok: !controller.signal.aborted && !uncertain });
    } catch {
      // 仅当助手尚未创建，或已直接确认回收时，允许此 worker 开启下一代。
      const lease = await record.opening.catch(() => undefined);
      if (lease) await lease.close().catch(markUnsafe);
      else finishCore(record, true);
      reply({ type: 'core-result', id, ok: false });
    }
  }
  async function stopCore(record: Core | undefined = core) {
    if (!record) return;
    record.controller.abort();
    const lease = await record.opening.catch(() => undefined);
    if (lease) await lease.close();
    finishCore(record, true);
  }
  const exit = new Promise<boolean>((resolve) => {
    child.once('exit', () => {
      exited = true;
      for (const request of pending.values()) {
        clearTimeout(request.timeout);
        request.fail(new Error('本机代理进程已退出。'));
      }
      pending.clear();
      void (async () => {
        // utility 被 SIGKILL 也会走这里。主进程自身退出则由内核关闭匿名管道。
        const cleanup = await Promise.allSettled([releaseRoute(), stopCore()]);
        const confirmed = !uncertain && cleanup.every((result) => result.status === 'fulfilled');
        await saving;
        if (confirmed) await rm(directory, { recursive: true, force: true }).catch(() => undefined);
        options.onExit(confirmed);
        resolve(confirmed);
      })();
    });
  });
  child.on('message', (value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const data = value as Record<string, unknown>;
    const { type, id, ok, error, value: result } = data;
    if (type === 'core-control') {
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= lastCoreId || exited) return;
      lastCoreId = id;
      if (data.action === 'start') void startCore(id, data.directory, data.config);
      else if (data.action === 'activate' || data.action === 'release') {
        const operation = data.action === 'activate' ? activateRoute(data.lease, data.scope, data.requestId) : releaseRoute();
        void operation.then(
          () => reply({ type: 'core-result', id, ok: true }),
          (error: unknown) => {
            if (error instanceof NetworkScopeError && error.reason === 'restore') markUnsafe();
            reply({ type: 'core-result', id, ok: false, reason: error instanceof NetworkScopeError ? error.reason : 'failed' });
          },
        );
      } else if (data.action === 'stop') {
        const active = core;
        const promise =
          active && data.lease === active.id
            ? stopCore(active).then(
                () => !uncertain,
                () => false,
              )
            : Promise.resolve(!uncertain && typeof data.lease === 'number' && data.lease === confirmedLease);
        void promise.then((success) => reply({ type: 'core-result', id, ok: success }));
      }
      return;
    }
    if (type === 'profile-save') {
      // 只有此安装的已验签 utility process 能发送这条私有消息，配置信息绝不回传 Renderer。
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= lastSaveId || saving || exited) return;
      lastSaveId = id;
      saving = options.profile.save(result).then(
        () => finishSave(true),
        () => finishSave(false),
      );
      function finishSave(success: boolean) {
        saving = undefined;
        reply({ type: 'profile-save-result', id, ok: success });
      }
      return;
    }
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || typeof ok !== 'boolean') return;
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    clearTimeout(request.timeout);
    if (ok) request.done(result);
    else request.fail(new Error(typeof error === 'string' && error.length <= 240 && !/https?:\/\/|password|token|secret/iu.test(error) ? error : '网络插件操作失败。'));
  });
  function send(action: string, input?: unknown, timeoutMs = 22_000, approved = false): Promise<unknown> {
    if (exited || pending.size >= 16) return Promise.reject(new Error('网络插件进程不可用或操作过多。'));
    const id = ++lastId;
    return new Promise((done, fail) => {
      const timeout = setTimeout(() => {
        pending.delete(id);
        fail(new Error('操作未收到回执，请重新查看连接状态。'));
      }, timeoutMs);
      timeout.unref();
      pending.set(id, { done, fail, timeout, approved });
      try {
        child.postMessage({ id, action, input });
      } catch {
        pending.delete(id);
        clearTimeout(timeout);
        fail(new Error('无法联系网络插件进程。'));
      }
    });
  }
  try {
    await send('initializeProfile', initialProfile, 15_000);
  } catch (error) {
    if (!exited) child.kill();
    await exit;
    throw error;
  }
  return {
    request(action: string, input?: unknown, approved = false) {
      const timeout = ['start', 'apply'].includes(action) ? (approved ? 150_000 : 65_000) : 32_000;
      return closing ? Promise.reject(new Error('网络插件正在停止。')) : send(action, input, timeout, approved);
    },
    close(): Promise<void> {
      closing ??= (async () => {
        if (!exited) {
          try {
            await send('shutdown', undefined, 9_000);
          } catch {
            // Worker 不响应时仍由独立租约主动停止，确认回收后才可以结束 worker。
          }
          await Promise.all([releaseRoute(), stopCore()]);
          if (!uncertain && !exited) child.kill();
          else if (uncertain) throw new Error('未能确认网络核心停止，无法安全更新插件。');
        }
        if (!(await exit)) throw new Error('未能确认网络核心停止，已暂停插件运行。');
      })().catch((error: unknown) => {
        closing = undefined;
        throw error;
      });
      return closing;
    },
  };
}
