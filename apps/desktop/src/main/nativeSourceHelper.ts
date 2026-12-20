import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const maximumOutputBytes = 16 * 1024 * 1024;

/** 原生源码助手随桌面构建输出；打包版由 Main 通过环境变量指定真实资源路径。 */
export function sourceHelperPath(): string {
  const configured = process.env.ASTRA_SOURCE_HELPER?.trim();
  if (configured) return configured;
  const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  return join(desktopRoot, 'dist', 'native', process.platform === 'win32' ? 'AstraSourceHelper.exe' : 'AstraSourceHelper');
}

interface PendingRequest {
  resolve(value: unknown): void;
  reject(error: Error): void;
  cleanup(): void;
}

let helperProcess: ChildProcessWithoutNullStreams | null = null;
let stdoutBuffer = '';
let nextRequestId = 1;
const pendingRequests = new Map<number, PendingRequest>();

function setHelperReferenced(referenced: boolean): void {
  const child = helperProcess;
  if (!child) return;
  const handles = [child, child.stdout, child.stderr, child.stdin] as Array<{ ref?: () => void; unref?: () => void }>;
  for (const handle of handles) {
    if (referenced) handle.ref?.();
    else handle.unref?.();
  }
}

function removePending(id: number): PendingRequest | undefined {
  const request = pendingRequests.get(id);
  if (!request) return undefined;
  pendingRequests.delete(id);
  if (pendingRequests.size === 0) setHelperReferenced(false);
  return request;
}

function rejectAllPending(error: Error): void {
  for (const [id, request] of pendingRequests) {
    pendingRequests.delete(id);
    request.cleanup();
    request.reject(error);
  }
}

function handleResponseLine(line: string): void {
  type HelperResponse = { id?: unknown; ok?: boolean; result?: unknown; error?: { code?: string; message?: string } };
  let payload: HelperResponse | null = null;
  try {
    payload = JSON.parse(line) as HelperResponse;
  } catch {
    return;
  }
  if (!payload || typeof payload.id !== 'number') return;
  const request = pendingRequests.get(payload.id);
  if (!request) return;
  removePending(payload.id);
  request.cleanup();
  if (payload.ok === true) {
    request.resolve(payload.result);
    return;
  }
  const message = payload.error?.message?.trim() || '源码原生助手执行失败。';
  request.reject(Object.assign(new Error(message), { code: payload.error?.code }));
}

function ensureHelperProcess(): ChildProcessWithoutNullStreams {
  if (helperProcess && helperProcess.exitCode === null && !helperProcess.killed) return helperProcess;
  const helperPath = sourceHelperPath();
  if (!existsSync(helperPath)) throw new Error(`源码原生助手尚未构建：${helperPath}`);
  const child = spawn(helperPath, ['--serve'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  helperProcess = child;
  stdoutBuffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    stdoutBuffer += chunk;
    let newline = stdoutBuffer.indexOf('\n');
    while (newline >= 0) {
      const line = stdoutBuffer.slice(0, newline);
      stdoutBuffer = stdoutBuffer.slice(newline + 1);
      if (line.trim()) handleResponseLine(line);
      newline = stdoutBuffer.indexOf('\n');
    }
    if (stdoutBuffer.length > maximumOutputBytes) {
      stdoutBuffer = '';
      child.kill();
    }
  });
  child.stderr.on('data', () => undefined);
  child.once('error', (error) => {
    if (helperProcess === child) helperProcess = null;
    rejectAllPending(error);
  });
  child.once('exit', (code) => {
    if (helperProcess === child) helperProcess = null;
    rejectAllPending(new Error(`源码原生助手已退出（退出码 ${String(code)}）。`));
  });
  setHelperReferenced(pendingRequests.size > 0);
  return child;
}

/** 主进程复用常驻原生助手；并发请求按 id 匹配，目录浏览不再承担进程启动开销。 */
export function invokeSourceHelper<T>(request: Record<string, unknown>, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<T> {
  const signal = options.signal;
  if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('搜索已取消。'));
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const id = nextRequestId++;
    let settled = false;
    const cleanup = () => {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
    };
    const finishReject = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectPromise(error);
    };
    const onAbort = () => {
      if (removePending(id)) finishReject(signal?.reason ?? new Error('搜索已取消。'));
    };
    const timeout = setTimeout(() => {
      if (removePending(id)) finishReject(new Error('源码原生助手请求超时。'));
    }, options.timeoutMs ?? 60_000);
    pendingRequests.set(id, {
      resolve: (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolvePromise(value as T);
      },
      reject: finishReject,
      cleanup,
    });
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const child = ensureHelperProcess();
      setHelperReferenced(true);
      child.stdin.write(`${JSON.stringify({ ...request, id })}\n`, (error) => {
        if (!error) return;
        if (pendingRequests.delete(id)) finishReject(error);
      });
    } catch (error) {
      pendingRequests.delete(id);
      finishReject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

process.once('exit', () => {
  helperProcess?.kill();
});
