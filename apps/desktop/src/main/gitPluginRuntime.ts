import { app, utilityProcess } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import type { Writable } from 'node:stream';
import { gunzipSync } from 'node:zlib';
import type { RunningGitServer, startGitServer } from '@astragit/workbench-host';

type Models = NonNullable<Parameters<typeof startGitServer>[0]['hostModels']>;
export type GitService = Pick<RunningGitServer, 'apiToken' | 'baseUrl' | 'close' | 'resolveGitFileLocation' | 'previewGitArchive' | 'writeGitArchive'>;
type Entry = [string, string, boolean?];
const entry = 'node_modules/@astragit/git-server/dist/pluginWorker.js';

// 只处理已通过官方市场、发行签名和整包摘要检查的程序。入口由宿主固定。
export function decodeGitRuntime(runtime: { api: number; digest: string; contents: string }): Entry[] {
  if (runtime?.api !== 1 || typeof runtime.contents !== 'string') throw Error('请更新 Astra 以运行此插件。');
  const compressed = Buffer.from(runtime.contents, 'base64');
  if (createHash('sha256').update(compressed).digest('hex') !== runtime.digest) throw Error('Git 服务内容损坏。');
  const files: Entry[] = JSON.parse(gunzipSync(compressed, { maxOutputLength: 48 * 1024 * 1024 }).toString());
  if (!Array.isArray(files) || files.length > 10000) throw Error('Git 服务文件数量无效。');
  const paths = new Set<string>();
  for (const [path, bytes, executable] of files) {
    if (
      typeof path !== 'string' ||
      !/^(node_modules|git-flow-avh)\/[\w@./+-]+$/.test(path) ||
      path.split('/').some((part) => !part || part.endsWith('.') || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)) ||
      paths.has(path.toLowerCase()) ||
      typeof bytes !== 'string' ||
      Boolean(executable) !== (path === 'git-flow-avh/git-flow')
    ) {
      throw Error('Git 服务文件清单无效。');
    }
    paths.add(path.toLowerCase());
  }
  if (!files.some(([path]) => path === entry) || !paths.has('git-flow-avh/git-flow')) throw Error('Git 服务入口缺失。');
  return files;
}

type Options = { dataDirectory: string; root: string; name: string; models: Models };
type FileRequest = { resolve: (value: unknown) => void; reject: (error: Error) => void; output?: Writable };
type Started = { service: GitService; local: { id: string }; exited: Promise<void> };

export async function launchGitRuntime(files: Entry[], options: Options): Promise<Started>;
export async function launchGitRuntime(files: Entry[]): Promise<void>;
export async function launchGitRuntime(files: Entry[], options?: Options): Promise<Started | void> {
  // 每个进程仅使用本次从签名包还原的文件，不重用磁盘上的可执行缓存。
  const parent = join(app.getPath('userData'), 'git-runtime');
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(join(parent, 'run-'));
  const cleanup = () => rm(directory, { force: true, recursive: true, maxRetries: 3 }).catch(() => undefined);
  let child: Electron.UtilityProcess;
  try {
    for (const [name, bytes, executable] of files) {
      const file = join(directory, name);
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(file, Buffer.from(bytes, 'base64'), { flag: 'wx', mode: executable ? 0o700 : 0o600 });
    }
    const env: Record<string, string> = { ASTRA_GIT_RUNTIME: '1' };
    for (const [key, value] of Object.entries(process.env)) {
      if (value && /^(PATH|HOME|USER|LOGNAME|LANG|LC_ALL|TMPDIR|TEMP|TMP|SSH_AUTH_SOCK|SYSTEMROOT|COMSPEC|PATHEXT|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|HOMEDRIVE|HOMEPATH)$/i.test(key)) env[key] = value;
    }
    child = utilityProcess.fork(join(directory, entry), [], { serviceName: 'Astra Git', cwd: directory, env, stdio: 'pipe' });
  } catch (error) {
    await cleanup();
    throw error;
  }
  child.stdout?.resume();
  child.stderr?.resume();
  const token = randomUUID();
  const calls = new Map<number, FileRequest>();
  const models = new Map<number, AbortController>();
  let serial = 0;
  let closed = false;
  let available = false;
  let complete!: () => void;
  const exited = new Promise<void>((resolve) => {
    complete = resolve;
  });
  function close() {
    if (!closed) {
      closed = true;
      child.postMessage({ type: 'close' });
      const timer = setTimeout(() => child.kill(), 5000).unref();
      void exited.then(() => clearTimeout(timer));
    }
    return exited;
  }
  async function call<T>(method: string, args: unknown[], signal?: AbortSignal, output?: Writable) {
    if (closed) throw Error('Git 服务已退出，请重新打开工作台。');
    signal?.throwIfAborted();
    const id = ++serial;
    const abort = () => child.postMessage({ type: 'abort', id });
    signal?.addEventListener('abort', abort, { once: true });
    try {
      return (await new Promise<unknown>((resolve, reject) => {
        calls.set(id, { resolve, reject, output });
        child.postMessage({ type: 'file', method, args, id });
      })) as T;
    } finally {
      calls.delete(id);
      signal?.removeEventListener('abort', abort);
    }
  }
  return new Promise<Started | void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(Error('Git 服务启动超时。'));
      void close();
    }, 30000);
    // 不转发可能包含进程环境的诊断报告。退出事件统一撤销会话和清理文件。
    child.on('error', () => {
      reject(Error('Git 服务运行异常，请重新打开工作台。'));
      child.kill();
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      closed = true;
      const error = Error('Git 服务已退出，请重新打开工作台。');
      for (const request of calls.values()) request.reject(error);
      for (const model of models.values()) model.abort();
      if (available && code === 0) resolve();
      else reject(error);
      complete();
      void cleanup();
    });
    child.on('message', (message) => {
      if (closed || !message || typeof message !== 'object') return;
      const { type, id, result, error, chunk, api, project, baseUrl, task } = message;
      if (type === 'available' && api === 1 && !options) {
        clearTimeout(timer);
        available = true;
        void close();
        return;
      }
      if (!options) return;
      if (type === 'ready' && api === 1 && typeof project === 'string' && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(baseUrl)) {
        clearTimeout(timer);
        const service: GitService = {
          baseUrl,
          apiToken: token,
          close,
          resolveGitFileLocation: (_, ...args) => call('resolve', args),
          previewGitArchive: (_, repo, input, signal) => call('preview', [repo, input], signal),
          writeGitArchive: (_, repo, input, output, signal) => call('archive', [repo, input], signal, output),
        };
        resolve({ service, local: { id: project }, exited });
        return;
      }
      if (!Number.isSafeInteger(id)) return;
      if (type === 'result') {
        const request = calls.get(id);
        if (error) request?.reject(Error(String(error)));
        else request?.resolve(result);
      } else if (type === 'chunk') {
        calls.get(id)?.output?.write(Buffer.from(chunk), (failure) => {
          if (!closed) child.postMessage({ type: failure ? 'abort' : 'ack', id });
        });
      } else if (type === 'cancelModel') models.get(id)?.abort();
      else if (type === 'model' && !models.has(id)) {
        if (models.size >= 48) {
          child.postMessage({ type: 'modelResult', id, error: '模型请求过多，请稍后重试。' });
          return;
        }
        const controller = new AbortController();
        models.set(id, controller);
        const reply = (data: object) => {
          if (!closed) child.postMessage({ type: 'modelResult', id, ...data });
        };
        const work =
          task === null
            ? options.models.list()
            : options.models.generate(task, controller.signal, {
                onText: (delta) => reply({ delta }),
                onThinking: () => undefined,
              });
        void work
          .then(
            (value) => reply({ result: value }),
            () => reply({ error: '模型请求失败或已取消。' }),
          )
          .finally(() => models.delete(id));
      }
    });
    child.once('spawn', () =>
      child.postMessage(
        options
          ? {
              type: 'start',
              api: 1,
              root: options.root,
              name: options.name,
              dataDirectory: options.dataDirectory,
              apiToken: token,
            }
          : { type: 'probe' },
      ),
    );
  });
}
