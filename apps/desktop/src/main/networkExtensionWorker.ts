import { utilityProcess } from 'electron';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';

type Pending = { done(value: unknown): void; fail(error: Error): void; timeout: ReturnType<typeof setTimeout> };

export async function launchNetworkExtensionWorker(options: {
  workerFile: string;
  coreFile: string;
  coreSha256: string;
  root: string;
  demo: boolean;
  profile?: { load(): Promise<unknown>; save(value: unknown): Promise<void> };
  onExit(): void;
}) {
  const initialProfile = options.profile ? await options.profile.load() : null;
  const directory = await mkdtemp(join(options.root, '.running-'));
  let child: Electron.UtilityProcess;
  try {
    const args = [`--network-core-path=${options.coreFile}`, `--network-core-sha256=${options.coreSha256}`, `--network-run-dir=${directory}`, ...(options.demo ? ['--network-demo'] : [])];
    /** 不继承 HOME、账户认证、代理、节点或调试环境。子进程只收到当前安装路径及固定目的。 */
    child = utilityProcess.fork(options.workerFile, args, { serviceName: 'Astra Network', cwd: directory, env: { LANG: 'C', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, stdio: ['ignore', 'ignore', 'ignore'] });
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  let lastId = 0;
  let lastSaveId = 0;
  let saving = false;
  let exited = false;
  let closing: Promise<void> | undefined;
  const pending = new Map<number, Pending>();
  const exit = new Promise<void>((resolve) => {
    child.once('exit', () => {
      exited = true;
      for (const request of pending.values()) {
        clearTimeout(request.timeout);
        request.fail(new Error('本机代理进程已退出。'));
      }
      pending.clear();
      options.onExit();
      void rm(directory, { recursive: true, force: true }).catch(() => undefined);
      resolve();
    });
  });
  child.on('message', (value: unknown) => {
    if (!value || typeof value !== 'object') return;
    const { type, id, ok, error, value: result } = value as Record<string, unknown>;
    if (type === 'profile-save') {
      // 只有此安装的已验签 utility process 能发送这条私有消息，配置信息绝不回传 Renderer。
      if (!options.profile || typeof id !== 'number' || !Number.isSafeInteger(id) || id <= lastSaveId || saving || exited) return;
      lastSaveId = id;
      saving = true;
      void options.profile.save(result).then(
        () => finishSave(true),
        () => finishSave(false),
      );
      function finishSave(success: boolean) {
        saving = false;
        if (exited) return;
        try {
          child.postMessage({ type: 'profile-save-result', id, ok: success });
        } catch {
          // 已落盘但回执丢失时，Worker 保守处理并在重新启动后从受保护的记录恢复。
        }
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
  function send(action: string, input?: unknown, timeoutMs = 22_000): Promise<unknown> {
    if (exited || pending.size >= 16) return Promise.reject(new Error('网络插件进程不可用或操作过多。'));
    const id = ++lastId;
    return new Promise((done, fail) => {
      const timeout = setTimeout(() => {
        pending.delete(id);
        fail(new Error('操作未收到回执，请重新查看连接状态。'));
      }, timeoutMs);
      timeout.unref();
      pending.set(id, { done, fail, timeout });
      try {
        child.postMessage({ id, action, input });
      } catch {
        pending.delete(id);
        clearTimeout(timeout);
        fail(new Error('无法联系网络插件进程。'));
      }
    });
  }
  if (options.profile) {
    try {
      await send('initializeProfile', initialProfile, 15_000);
    } catch (error) {
      // 尚未获得启动能力并且没有接收控制操作，可直接退出此未就绪的后台进程。
      if (!exited) child.kill();
      await exit;
      throw error;
    }
  }
  return {
    request(action: string, input?: unknown) {
      const timeout = ['start', 'apply'].includes(action) ? 55_000 : 32_000;
      return closing ? Promise.reject(new Error('网络插件正在停止。')) : send(action, input, timeout);
    },
    close(): Promise<void> {
      closing ??= (async () => {
        if (exited) return;
        try {
          await send('shutdown', undefined, 9_000);
        } catch (error) {
          if (exited) return;
          // 未得到回执时不删除运行文件，也不强杀可能仍在收尾的 worker。
          throw error;
        }
        if (!exited) child.kill();
        await exit;
      })().catch((error: unknown) => {
        closing = undefined;
        throw error;
      });
      return closing;
    },
  };
}
