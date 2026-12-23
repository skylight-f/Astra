import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { DouyinCliInstallProgress, DouyinCliResult } from '@astra/shared';

/** 抖音开放平台公布的 CLI 发行目录与版本接口。 */
const releaseBase = 'https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli/';
const versionEndpoint = 'https://open.douyin.com/api/douyin/v1/cli/version/';
const allowedHosts = new Set(['lf-aihub.douyinpic.com', 'open.douyin.com']);

const maximumArchiveBytes = 256 * 1024 * 1024;
const maximumControlBytes = 256 * 1024;
const maximumOutputBytes = 4 * 1024 * 1024;

function binaryName(): string {
  return process.platform === 'win32' ? 'douyin-open-cli.exe' : 'douyin-open-cli';
}

/** Astra 受管安装位置；与用户通过官方安装脚本装到 PATH 的版本相互独立。 */
export function managedDouyinBinary(dataRoot: string): string {
  return join(dataRoot, 'douyin', 'bin', binaryName());
}

function isExecutable(path: string): boolean {
  try {
    if (!isAbsolute(path) || !statSync(path).isFile()) return false;
    accessSync(path, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** 查找可用的抖音开放 CLI：受管安装优先，其次官方默认安装目录与 PATH。 */
export function findDouyinCli(dataRoot: string): { path: string; managed: boolean } | null {
  const managed = managedDouyinBinary(dataRoot);
  if (isExecutable(managed)) {
    try {
      return { path: realpathSync(managed), managed: true };
    } catch {
      /* 正在替换时不误报。 */
    }
  }
  const name = binaryName();
  const home = homedir();
  const candidates = [join(home, '.local', 'bin', name)];
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) candidates.push(join(process.env.LOCALAPPDATA, 'douyin-open-cli', 'bin', name));
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (directory) candidates.push(join(directory, name));
  }
  for (const candidate of candidates) {
    if (isExecutable(candidate)) {
      try {
        return { path: realpathSync(candidate), managed: false };
      } catch {
        /* 文件已变化。 */
      }
    }
  }
  return null;
}

export interface DouyinCliExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted?: boolean;
  truncated?: boolean;
  error?: string;
}

export interface DouyinCliRunOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** 仅登录流程使用本机临时私有目录；保留正常 Keychain 和用户已有的 CLI 配置环境。 */
  scratchDirectory?: string;
  /** 安装校验仅使用私有空凭据环境，不读取用户现有 CLI 授权。 */
  isolatedVersionProbe?: boolean;
}

/** 不继承其它 Provider 的凭据环境。仍保留系统账号、已存在的官方配置选择和连接所需环境。 */
function douyinEnvironment(scratchDirectory?: string, isolatedVersionProbe?: boolean): NodeJS.ProcessEnv {
  if (isolatedVersionProbe) {
    if (!scratchDirectory) throw new Error('安装版本校验缺少私有临时目录。');
    const root = process.env.SystemRoot ?? 'C:\\Windows';
    return {
      ...(process.platform === 'win32' ? { SystemRoot: root, WINDIR: root, PATH: join(root, 'System32') } : { PATH: '/usr/bin:/bin' }),
      HOME: scratchDirectory,
      USERPROFILE: scratchDirectory,
      APPDATA: scratchDirectory,
      LOCALAPPDATA: scratchDirectory,
      DOUYIN_OPEN_CLI_AUTH_DIR: scratchDirectory,
      DOUYIN_OPEN_CLI_CONFIG_DIR: scratchDirectory,
      TMPDIR: scratchDirectory,
      TMP: scratchDirectory,
      TEMP: scratchDirectory,
    };
  }
  const allowed = [
    'HOME',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
    'SystemRoot',
    'WINDIR',
    'PATH',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'TMPDIR',
    'TMP',
    'TEMP',
    'USER',
    'LOGNAME',
    'HTTPS_PROXY',
    'HTTP_PROXY',
    'NO_PROXY',
    'https_proxy',
    'http_proxy',
    'no_proxy',
    'SSL_CERT_FILE',
    'SSL_CERT_DIR',
    'DOUYIN_OPEN_CLI_CONFIG_DIR',
    'DOUYIN_OPEN_CLI_AUTH_DIR',
  ];
  const env: NodeJS.ProcessEnv = Object.fromEntries(allowed.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]])));
  if (scratchDirectory) Object.assign(env, { TMPDIR: scratchDirectory, TMP: scratchDirectory, TEMP: scratchDirectory });
  return env;
}

/** 有界字节读取，取消/超时/截断一律不解析成功回执。业务命令不自动重复。 */
export function runDouyinCli(binary: string, args: string[], options: DouyinCliRunOptions = {}): Promise<DouyinCliExecResult> {
  if (options.signal?.aborted) return Promise.resolve({ code: null, stdout: '', stderr: '', timedOut: false, aborted: true });
  const timeoutMs = options.timeoutMs ?? 30_000;
  return new Promise((resolve) => {
    const stdout: Buffer[] = [],
      stderr: Buffer[] = [];
    let stdoutBytes = 0,
      stderrBytes = 0,
      timedOut = false,
      aborted = false,
      truncated = false,
      settled = false;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(binary, args, { cwd: options.scratchDirectory ?? homedir(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: douyinEnvironment(options.scratchDirectory, options.isolatedVersionProbe) });
    } catch {
      resolve({ code: null, stdout: '', stderr: '', timedOut: false, error: '无法启动抖音 CLI。' });
      return;
    }
    const finish = (code: number | null, error?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      resolve({ code, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8'), timedOut, aborted, truncated, ...(error ? { error } : {}) });
    };
    const kill = () => {
      if (!child.killed) child.kill('SIGKILL');
    };
    const onAbort = () => {
      aborted = true;
      kill();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    timer.unref();
    if (options.signal?.aborted) onAbort();
    else options.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > maximumOutputBytes) {
        truncated = true;
        kill();
        return;
      }
      stdout.push(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes > maximumControlBytes) {
        truncated = true;
        kill();
        return;
      }
      stderr.push(chunk);
    });
    child.once('error', () => finish(null, '无法启动抖音 CLI。'));
    child.once('close', (code) => finish(code));
  });
}
/** 把 JSON 中超出安全精度的长整数（作品 ID 等）改写为字符串，避免 JSON.parse 舍入后无法回传文案查询。 */
function quoteLargeIntegers(source: string): string {
  let out = '';
  let index = 0;
  let inString = false;
  while (index < source.length) {
    const ch = source[index] ?? '';
    if (inString) {
      out += ch;
      if (ch === '\\') {
        out += source[index + 1] ?? '';
        index += 2;
      } else {
        if (ch === '"') inString = false;
        index += 1;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      index += 1;
      continue;
    }
    if (ch === '-' || (ch >= '0' && ch <= '9')) {
      let end = index + 1;
      while (end < source.length && /[0-9eE+\-.]/u.test(source[end] ?? '')) end += 1;
      const token = source.slice(index, end);
      out += /^-?\d{16,}$/u.test(token) ? `"${token}"` : token;
      index = end;
      continue;
    }
    out += ch;
    index += 1;
  }
  return out;
}

/** 解析 CLI 统一 JSON 信封；无法识别时返回 null，由调用方结合退出码给出诊断。 */
export function parseDouyinEnvelope<T>(stdout: string): DouyinCliResult<T> | null {
  const text = stdout.trim();
  if (!text) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(quoteLargeIntegers(text));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as { ok?: unknown; data?: unknown; error?: unknown; log_id?: unknown };
  if (typeof record.ok !== 'boolean') return null;
  if (record.ok) return { ok: true, data: record.data as T };
  const errorRecord = (record.error && typeof record.error === 'object' && !Array.isArray(record.error) ? record.error : {}) as {
    code?: unknown;
    message?: unknown;
    retryable?: unknown;
    details?: { log_id?: unknown };
  };
  const details = errorRecord.details && typeof errorRecord.details === 'object' ? errorRecord.details : undefined;
  const logId = typeof details?.log_id === 'string' ? details.log_id : typeof record.log_id === 'string' ? record.log_id : undefined;
  return {
    ok: false,
    error: {
      code: typeof errorRecord.code === 'string' && /^[A-Za-z0-9_.-]{1,96}$/u.test(errorRecord.code) ? errorRecord.code : typeof errorRecord.code === 'number' && Number.isSafeInteger(errorRecord.code) ? String(errorRecord.code) : undefined,
      message: safeDouyinErrorMessage(errorRecord.message),
      retryable: typeof errorRecord.retryable === 'boolean' ? errorRecord.retryable : undefined,
    },
    logId: logId && /^[A-Za-z0-9_-]{1,128}$/u.test(logId) ? logId : undefined,
  };
}

function safeDouyinErrorMessage(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return '抖音开放接口请求失败。';
  return value
    .replace(/Bearer\s+[^\s,;]+/giu, 'Bearer <redacted>')
    .replace(/(?:access_token|refresh_token|token|secret|password|private_key|authorization|cookie)\s*["']?\s*[:=]\s*["']?[^\s,;"}]+/giu, '<redacted>')
    .replace(/https?:\/\/[^\s"'<>]+/giu, '<url>')
    .replace(/(?:\/(?:Users|home|private\/tmp|tmp|var\/folders)\/|[A-Za-z]:\\)[^\s"'<>]+/gu, '<path>')
    .replace(/-----BEGIN[^]*?-----END [^-]+-----/gu, '<redacted>')
    .replace(/[\r\n]+/gu, ' ')
    .slice(0, 400);
}

/** 执行一条业务命令并返回解析后的结果，不把 stderr 中的升级提示当作业务失败。 */
export async function runDouyinJson<T>(binary: string, args: string[], options: DouyinCliRunOptions = {}): Promise<DouyinCliResult<T>> {
  const result = await runDouyinCli(binary, args, options);
  if (result.aborted) return { ok: false, error: { code: 'CANCELLED', message: '已停止本机操作，请核对当前状态。' } };
  if (result.timedOut) return { ok: false, error: { code: 'TIMEOUT', message: '抖音 CLI 执行超时，请核对状态后再决定是否继续。' } };
  if (result.truncated) return { ok: false, error: { code: 'OUTPUT_TOO_LARGE', message: '抖音 CLI 输出超过安全上限。' } };
  if (result.error) return { ok: false, error: { message: result.error } };
  const parsed = parseDouyinEnvelope<T>(result.stdout);
  if (parsed && (!parsed.ok || result.code === 0)) return parsed;
  if (result.code !== 0) return { ok: false, error: { message: `抖音 CLI 执行未确认（退出码 ${result.code ?? '未知'}），请核对当前状态。` } };
  return { ok: false, error: { message: '无法解析抖音 CLI 的输出。' } };
}

/** 读取 CLI 版本；失败时返回 undefined，不阻断状态展示。 */
export async function readDouyinCliVersion(binary: string, options: DouyinCliRunOptions = {}): Promise<string | undefined> {
  const result = await runDouyinCli(binary, ['--version'], { ...options, timeoutMs: 8_000 });
  if (result.code !== 0 || result.truncated || result.timedOut || result.aborted) return undefined;
  const match = result.stdout.trim().match(/^douyin-open-cli\s+version\s+(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.+-]+)?)\s*$/iu);
  return match?.[1];
}

function releaseTarget(): { os: 'darwin' | 'linux' | 'windows'; arch: 'amd64' | 'arm64'; extension: string } | null {
  if (!['darwin', 'win32', 'linux'].includes(process.platform) || !['x64', 'arm64'].includes(process.arch)) return null;
  const os = process.platform === 'darwin' ? 'darwin' : process.platform === 'win32' ? 'windows' : 'linux';
  const arch = process.arch === 'x64' ? 'amd64' : 'arm64';
  return { os, arch, extension: os === 'windows' ? 'zip' : 'tar.gz' };
}

function guardedUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== 'https:' || !allowedHosts.has(url.hostname)) throw new Error('抖音 CLI 发布地址不在允许来源内。');
  return url;
}

async function guardedFetch(url: string, signal: AbortSignal): Promise<Response> {
  guardedUrl(url);
  let response: Response;
  try {
    response = await fetch(url, { signal, redirect: 'error' });
  } catch (cause) {
    if (signal.aborted) throw new Error('抖音 CLI 安装已取消或超时。', { cause });
    throw new Error('无法连接抖音 CLI 发布服务，请检查网络后重试。', { cause });
  }
  if (response.url) guardedUrl(response.url);
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`抖音 CLI 发布服务返回 HTTP ${response.status}。`);
  }
  return response;
}

async function fetchText(url: string, signal: AbortSignal, maximumBytes: number): Promise<string> {
  const response = await guardedFetch(url, signal);
  const chunks: Buffer[] = [];
  let total = 0;
  if (!response.body) throw new Error('抖音 CLI 发布响应为空。');
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.byteLength;
    if (total > maximumBytes) {
      await response.body.cancel().catch(() => undefined);
      throw new Error('抖音 CLI 发布响应超过大小上限。');
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function fetchLatestVersion(signal: AbortSignal): Promise<string> {
  const text = await fetchText(versionEndpoint, signal, maximumControlBytes);
  const version = (JSON.parse(text) as { data?: { latest_version?: unknown } }).data?.latest_version;
  if (typeof version !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/u.test(version.trim())) {
    throw new Error('无法获取抖音 CLI 的最新版本号。');
  }
  return version.trim();
}

/** 读取官方校验清单中当前归档的 SHA-256。 */
async function fetchChecksum(version: string, archiveName: string, signal: AbortSignal): Promise<string> {
  const text = await fetchText(`${releaseBase}SHA256SUMS-${encodeURIComponent(version)}`, signal, maximumControlBytes);
  const entries = text
    .split(/\r?\n/u)
    .map((line) => line.trim().split(/\s+/u))
    .filter((parts) => parts.length >= 2 && parts[1]?.replace(/^\*/u, '') === archiveName);
  if (entries.length !== 1 || entries[0].length !== 2 || !/^[a-f0-9]{64}$/iu.test(entries[0][0] ?? '')) throw new Error('抖音 CLI 官方校验清单缺少唯一有效的当前平台校验值。');
  return entries[0][0];
}

/** 下载归档并流式校验 SHA-256，进度按实际读取字节报告。 */
async function downloadArchive(url: string, target: string, checksum: string, signal: AbortSignal, report: (progress: DouyinCliInstallProgress) => void): Promise<void> {
  const response = await guardedFetch(url, signal);
  const encoding = response.headers.get('content-encoding')?.toLowerCase();
  const contentLength = Number(response.headers.get('content-length'));
  const totalBytes = (!encoding || encoding === 'identity') && Number.isSafeInteger(contentLength) && contentLength > 0 && contentLength <= maximumArchiveBytes ? contentLength : null;
  report({ stage: 'downloading', receivedBytes: 0, totalBytes });
  const digest = createHash('sha256');
  if (!response.body) throw new Error('抖音 CLI 下载响应为空。');
  let receivedBytes = 0;
  async function* payload(): AsyncGenerator<Uint8Array> {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      receivedBytes += chunk.byteLength;
      if (receivedBytes > maximumArchiveBytes) throw new Error('抖音 CLI 下载内容超过大小上限。');
      digest.update(chunk);
      yield chunk;
      report({ stage: 'downloading', receivedBytes, totalBytes });
    }
  }
  await pipeline(payload(), createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal });
  report({ stage: 'verifying' });
  if (digest.digest('hex').toLowerCase() !== checksum.toLowerCase()) throw new Error('抖音 CLI 下载校验失败，请重试。');
}

/** 官方归档有精确根目录可执行文件。只输出这个普通成员，不解压其它文件、目录或链接。 */
async function extractBinary(archive: string, target: string, signal: AbortSignal, staging: string, version: string): Promise<void> {
  const tar = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar';
  const member = binaryName();
  const list = await runDouyinCli(tar, ['-tvf', archive], { signal, timeoutMs: 30000 });
  if (list.code !== 0 || list.truncated || list.timedOut || list.aborted) throw new Error('无法核验抖音 CLI 归档目录。');
  const matches = list.stdout.split(/\r?\n/u).filter((line) => line.trimEnd().endsWith(' ' + member));
  if (matches.length !== 1 || !matches[0].startsWith('-')) throw new Error('抖音 CLI 归档中缺少唯一普通可执行文件。');
  const extracted = join(staging, member);
  const child = spawn(tar, ['-xOf', archive, member], { stdio: ['ignore', 'pipe', 'ignore'], signal });
  const done = new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => (code === 0 ? resolve() : reject(new Error('解出抖音 CLI 文件失败。'))));
  });
  let total = 0;
  async function* bounded(): AsyncGenerator<Uint8Array> {
    if (!child.stdout) throw new Error('抖音 CLI 归档输出为空。');
    for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
      total += chunk.byteLength;
      if (total > maximumArchiveBytes) {
        child.kill('SIGKILL');
        throw new Error('抖音 CLI 解压内容超过大小上限。');
      }
      yield chunk;
    }
  }
  try {
    await Promise.all([pipeline(bounded(), createWriteStream(extracted, { flags: 'wx', mode: 0o700 }), { signal }), done]);
  } catch (error) {
    child.kill('SIGKILL');
    await done.catch(() => undefined);
    throw error;
  }
  const info = await stat(extracted);
  if (!info.isFile() || info.size < 1 || info.size !== total) throw new Error('抖音 CLI 解压文件无效。');
  await chmod(extracted, 0o700);
  signal.throwIfAborted();
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  // 同一文件系统内先将已验证的二进制写进目标目录，再一次 rename；失败不会删除原安装。
  const replacement = await mkdtemp(join(dirname(target), '.astra-douyin-install-'));
  try {
    const candidate = join(replacement, member);
    await pipeline(createReadStream(extracted), createWriteStream(candidate, { flags: 'wx', mode: 0o700 }), { signal });
    // 使用实际待替换文件和私有临时环境探测版本；错误平台、不可执行或版本不符均保留原安装。
    const verifiedVersion = await readDouyinCliVersion(candidate, { signal, scratchDirectory: replacement, isolatedVersionProbe: true });
    if (verifiedVersion !== version) throw new Error('抖音 CLI 候选无法执行或版本与官方发布不一致，已保留原安装。');
    signal.throwIfAborted();
    await rename(candidate, target);
  } finally {
    await rm(replacement, { recursive: true, force: true });
  }
}

/**
 * 从官方发行目录安装或更新 Astra 受管的抖音 CLI。
 * 只使用官方版本接口、归档与 SHA-256 清单，不执行下载的安装脚本。
 */
export async function installManagedDouyin(dataRoot: string, cancellation: AbortSignal, report: (progress: DouyinCliInstallProgress) => void, options: { force?: boolean } = {}): Promise<string> {
  const target = managedDouyinBinary(dataRoot);
  if (!options.force && isExecutable(target)) {
    const version = await readDouyinCliVersion(target);
    if (version) return version;
  }
  const platform = releaseTarget();
  if (!platform) throw new Error('抖音 CLI 受管安装支持 macOS、Linux 与 Windows 的 x64 和 ARM64。');
  const signal = AbortSignal.any([cancellation, AbortSignal.timeout(5 * 60_000)]);
  report({ stage: 'preparing' });
  const version = await fetchLatestVersion(signal);
  const archiveName = `douyin-open-cli-${version}-${platform.os}-${platform.arch}.${platform.extension}`;
  const checksum = await fetchChecksum(version, archiveName, signal);
  const staging = await mkdtemp(join(tmpdir(), 'astra-douyin-cli-'));
  try {
    const archive = join(staging, archiveName);
    await downloadArchive(`${releaseBase}${archiveName}`, archive, checksum, signal, report);
    report({ stage: 'installing' });
    await extractBinary(archive, target, signal, staging, version);
    return version;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
