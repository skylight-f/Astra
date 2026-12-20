import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const maximumOutputBytes = 16 * 1024 * 1024;

/** 原生源码助手由桌面构建输出；执行宿主从 Main 继承环境变量，源码探针回退到工作树产物。 */
export function sourceHelperPath(): string {
  const configured = process.env.ASTRA_SOURCE_HELPER?.trim();
  if (configured) return configured;
  const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  return join(repositoryRoot, 'apps', 'desktop', 'dist', 'native', process.platform === 'win32' ? 'AstraSourceHelper.exe' : 'AstraSourceHelper');
}

/** 每次请求启动一个原生助手进程，通过 stdin/stdout 交换单份 JSON。 */
export function invokeSourceHelper<T>(request: Record<string, unknown>, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<T> {
  const helperPath = sourceHelperPath();
  if (!existsSync(helperPath)) return Promise.reject(new Error(`源码原生助手尚未构建：${helperPath}`));
  const signal = options.signal;
  if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('搜索已取消。'));
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const child = spawn(helperPath, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, options.timeoutMs ?? 30_000);
    const cleanup = () => {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
    };
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback();
    };
    const onAbort = () => {
      child.kill();
      finish(() => rejectPromise(signal?.reason ?? new Error('搜索已取消。')));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.once('error', (error) => finish(() => rejectPromise(error)));
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (stdout.length + chunk.length > maximumOutputBytes) {
        child.kill();
        finish(() => rejectPromise(new Error('源码原生助手输出超过上限。')));
        return;
      }
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      if (stderr.length < 4096) stderr += chunk;
    });
    child.once('close', (code) => {
      if (settled) return;
      if (timedOut) {
        finish(() => rejectPromise(new Error('源码原生助手请求超时。')));
        return;
      }
      type HelperPayload = { ok?: boolean; result?: T; error?: { code?: string; message?: string } } | null;
      let payload: HelperPayload = null;
      try {
        payload = JSON.parse(stdout) as HelperPayload;
      } catch {
        payload = null;
      }
      if (payload?.ok === true) {
        finish(() => resolvePromise(payload.result as T));
        return;
      }
      const message = payload?.error?.message?.trim() || stderr.trim() || `源码原生助手执行失败（退出码 ${String(code)}）。`;
      const failure = Object.assign(new Error(message), { code: payload?.error?.code });
      finish(() => rejectPromise(failure));
    });
    child.stdin.end(JSON.stringify(request));
  });
}
