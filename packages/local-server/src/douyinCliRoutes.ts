import { createHmac, randomBytes } from 'node:crypto';
import { constants, lstatSync } from 'node:fs';
import { lstat, mkdtemp, open, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { DouyinCliAuthSnapshot, DouyinCliAuthStatus, DouyinCliCapabilities, DouyinCliLoginState, DouyinCliResult, DouyinCliStatus } from '@astra/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { createDouyinCoverRegistry, isDouyinCoverField } from './douyinCovers.js';
import { findDouyinCli, installManagedDouyin, readDouyinCliVersion, runDouyinCli, runDouyinJson } from './douyinCli.js';

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function textField(record: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = record?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function numberField(record: Record<string, unknown> | undefined, key: string): number | undefined {
  const value = record?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && /^[A-Za-z0-9_.-]{1,128}$/u.test(item)) : [];
}

function safeExpiry(value: unknown): string | undefined {
  const millis = typeof value === 'number' && Number.isFinite(value) ? (value < 1_000_000_000_000 ? value * 1000 : value) : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(millis) && Math.abs(millis) <= 8.64e15 ? new Date(millis).toISOString() : undefined;
}
function safeDiagnostic(data: Record<string, unknown>, key: string): string | undefined {
  const value = textField(data, key);
  return value && /^[A-Za-z0-9_.-]{1,120}$/u.test(value) ? value : undefined;
}
function mapAuthStatus(data: unknown, identityKey: Buffer): DouyinCliAuthStatus {
  const record = asRecord(data) ?? {};
  const id = textField(record, 'open_id');
  return {
    loggedIn: record.logged_in === true,
    credentialStatus: safeDiagnostic(record, 'credential_status'),
    ...(id ? { accountKey: createHmac('sha256', identityKey).update(id).digest('hex'), accountLabel: id.length > 8 ? `${id.slice(0, 4)}…${id.slice(-4)}` : '已授权账号' } : {}),
    expiresAt: safeExpiry(record.expires_at),
    tokenExpired: record.token_expired === true,
    missingScopes: stringList(record.missing_scopes).slice(0, 64),
    requiredScopes: stringList(record.required_scopes).slice(0, 64),
    requestedScopes: stringList(record.requested_scopes).slice(0, 64),
    reauthorizationRequired: record.reauthorization_required === true,
    reauthorizationReason: safeDiagnostic(record, 'reauthorization_reason'),
    scopeVerification: safeDiagnostic(record, 'scope_verification'),
  };
}

/** 不读取任意位置或符号链接；二维码仅允许在当前私有登录临时目录中以 PNG 形式回传。 */
async function readQrDataUrl(path: string | undefined, scratch: string): Promise<string | undefined> {
  if (!path || !isAbsolute(path)) return undefined;
  let file: Awaited<ReturnType<typeof open>> | undefined;
  try {
    const root = await realpath(scratch);
    const actual = await realpath(path);
    const rel = relative(root, actual);
    if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) || (await lstat(path)).isSymbolicLink()) return undefined;
    file = await open(actual, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 24 || stat.size > 2 * 1024 * 1024) return undefined;
    const bytes = Buffer.alloc(stat.size + 1);
    let bytesRead = 0;
    while (bytesRead < bytes.length) {
      const next = await file.read(bytes, bytesRead, bytes.length - bytesRead, bytesRead);
      if (!next.bytesRead) break;
      bytesRead += next.bytesRead;
    }
    if (bytesRead !== stat.size || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) || bytes.toString('ascii', 12, 16) !== 'IHDR') return undefined;
    if (bytes.readUInt32BE(16) < 1 || bytes.readUInt32BE(16) > 4096 || bytes.readUInt32BE(20) < 1 || bytes.readUInt32BE(20) > 4096) return undefined;
    return `data:image/png;base64,${bytes.subarray(0, bytesRead).toString('base64')}`;
  } catch {
    return undefined;
  } finally {
    await file?.close().catch(() => undefined);
  }
}
function verificationUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && (url.hostname === 'douyin.com' || url.hostname.endsWith('.douyin.com')) ? url.href : undefined;
  } catch {
    return undefined;
  }
}
function timestampParam(value: unknown): string | null {
  if (value === undefined) return null;
  const result = typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? String(value) : typeof value === 'string' && /^\d{1,19}$/u.test(value) ? value : '';
  if (!result || BigInt(result) > 9223372036854775807n) return '';
  return BigInt(result).toString();
}
function listArgs(value: unknown, kind: 'video' | 'favorites'): string[] | null {
  const body = asRecord(value);
  if (!body || Object.keys(body).some((key) => !['count', 'minTime', 'maxTime'].includes(key))) return null;
  const count = body.count;
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 30) return null;
  const min = timestampParam(body.minTime),
    max = timestampParam(body.maxTime);
  if (min === '' || max === '' || max === '0' || (min !== null && max !== null && BigInt(min) >= BigInt(max))) return null;
  const args = kind === 'video' ? ['video', 'list'] : ['user', 'favorites'];
  args.push('--count', String(count), '--output', 'json');
  if (min !== null) args.push('--min-time', min);
  if (max !== null) args.push('--max-time', max);
  return args;
}
function videoIdentity(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 2048 || input.trim() !== input) return null;
  if (/^[1-9]\d{0,31}$/u.test(input)) return input;
  try {
    const url = new URL(input);
    if (url.protocol !== 'https:' || !['www.douyin.com', 'douyin.com'].includes(url.hostname) || url.username || url.password || url.port) return null;
    return /^\/(?:video|note)\/([1-9]\d{0,31})\/?$/u.exec(url.pathname)?.[1] ?? null;
  } catch {
    return null;
  }
}
/** 仅保留实际业务数据及游标；任何未知返回中的认证/私钥字段均不得进入 renderer。 */
function publicBusinessData(value: unknown, depth = 0, covers?: WeakMap<object, string>): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth >= 16) return undefined;
  if (Array.isArray(value)) return value.map((entry) => publicBusinessData(entry, depth + 1, covers)).filter((entry) => entry !== undefined);
  const object = asRecord(value);
  if (!object) return undefined;
  const projected = Object.fromEntries(
    Object.entries(object).flatMap(([key, item]) => {
      if (isDouyinCoverField(key) || /token|authorization|cookie|credential|password|secret|private[_-]?key|session[_-]?key|open[_-]?id/iu.test(key)) return [];
      const projected = publicBusinessData(item, depth + 1, covers);
      return projected === undefined ? [] : [[key, projected]];
    }),
  );
  const coverRef = covers?.get(object);
  return coverRef ? { ...projected, coverRef } : projected;
}
const referenceCommands: DouyinCliCapabilities['commands'] = [
  { command: 'auth login', label: '扫码登录与授权', kind: 'auth' },
  { command: 'auth status', label: '授权状态', kind: 'read' },
  { command: 'auth logout', label: '退出当前授权', kind: 'auth' },
  { command: 'video list', label: '本人发布作品', kind: 'read' },
  { command: 'video text', label: '高质量作品文案', kind: 'read' },
  { command: 'video parse', label: '文案查询同接口别名', kind: 'read' },
  { command: 'user favorites', label: '本人收藏', kind: 'read' },
  { command: 'self update --check', label: '检查版本', kind: 'read' },
  { command: 'self update', label: '升级 CLI', kind: 'maintenance' },
  { command: 'help', label: '命令帮助与版本', kind: 'read' },
];
const unavailableCommands = ['video publish/upload/delete', 'comment', 'message', 'search', 'avatar'];
/** 抖音开放 CLI 的本地管理接口：受管安装、扫码登录、作品与收藏查询、版本更新。 */
export function registerDouyinCliRoutes(options: { server: FastifyInstance; dataRoot: string; enabled: boolean }): void {
  const { server, dataRoot, enabled } = options;
  let status: DouyinCliStatus = { status: 'missing' };
  let abort: AbortController | null = null;
  let operation: Promise<void> | null = null;
  let revision = 0;
  let versionCache: { path: string; stamp: string; version?: string } | null = null;
  let loginState: DouyinCliLoginState = { status: 'idle' };
  const accountIdentityKey = randomBytes(32);
  let authOperation: AbortController | null = null;
  let authOperationKind: 'login' | 'logout' | null = null;
  let authRevision = 0;
  let loginScratch: string | null = null;
  let pendingDeadline = 0;
  let pendingBinary: { path: string; stamp: string } | null = null;
  let businessBusy = false;
  const covers = createDouyinCoverRegistry();
  let coverAccount: string | undefined;
  function clearCovers() {
    covers.clear();
    coverAccount = undefined;
  }
  let externalUpdating = false;
  const busy = () => Boolean(operation || authOperation || businessBusy || externalUpdating);
  const removeScratch = (path: string | null) => (path ? rm(path, { recursive: true, force: true }).catch(() => undefined) : Promise.resolve());
  const busyReply = (reply: FastifyReply) => reply.code(409).send({ ok: false, error: { code: 'ASTRA_DOUYIN_BUSY', message: '当前已有抖音操作，请等待完成后重试。' } });

  const unavailable = (reply: FastifyReply) => reply.code(403).send({ code: 'ASTRA_DOUYIN_UNAVAILABLE', message: '当前运行环境暂不可操作抖音 CLI。' });

  function binaryStamp(path: string): string | null {
    try {
      const file = lstatSync(path);
      return file.isFile() ? `${file.size}:${file.mtimeMs}:${file.ino}` : null;
    } catch {
      return null;
    }
  }

  async function current(): Promise<DouyinCliStatus> {
    if (status.status === 'installing') return status;
    const found = findDouyinCli(dataRoot);
    if (!found) return status.status === 'error' ? status : { status: 'missing' };
    const stamp = binaryStamp(found.path);
    if (!stamp) return { status: 'missing' };
    if (!versionCache || versionCache.path !== found.path || versionCache.stamp !== stamp) versionCache = { path: found.path, stamp, version: await readDouyinCliVersion(found.path) };
    if (!versionCache.version) return { status: 'error', managed: found.managed, message: '抖音 CLI 无法执行或读取版本，请重新安装。' };
    return { ...status, status: 'ready', managed: found.managed, version: versionCache.version };
  }

  function startInstall(force: boolean): DouyinCliStatus {
    if (operation) return status;
    clearCovers();
    const controller = new AbortController();
    const currentRevision = ++revision;
    abort = controller;
    status = { status: 'installing', installation: { stage: 'preparing' } };
    const pending = (async () => {
      try {
        const version = await installManagedDouyin(
          dataRoot,
          controller.signal,
          (installation) => {
            if (revision === currentRevision) status = { status: 'installing', installation };
          },
          { force },
        );
        if (revision !== currentRevision) return;
        const found = findDouyinCli(dataRoot);
        versionCache = null;
        status = { status: 'ready', managed: found?.managed, version };
      } catch (cause) {
        if (revision !== currentRevision) return;
        status = controller.signal.aborted ? { status: 'missing' } : { status: 'error', message: cause instanceof Error && cause.message ? cause.message : '安装抖音 CLI 失败。' };
      } finally {
        if (abort === controller) {
          abort = null;
          operation = null;
        }
      }
    })();
    operation = pending;
    return status;
  }

  server.get('/api/douyin-cli/status', async (_, reply) => (enabled ? current() : unavailable(reply)));
  server.get('/api/douyin-cli/capabilities', async (_, reply) => {
    if (!enabled) return unavailable(reply);
    const found = findDouyinCli(dataRoot);
    const installedVersion = found ? await readDouyinCliVersion(found.path) : undefined;
    let verified = false;
    if (found && installedVersion === '1.0.12') {
      const help = await runDouyinCli(found.path, ['--help'], { timeoutMs: 8000 });
      verified = help.code === 0 && !help.truncated && ['auth', 'self', 'user', 'video'].every((name) => new RegExp('^\\s*' + name + '\\s+', 'mu').test(help.stdout));
    }
    return { referenceVersion: '1.0.12', installedVersion, availability: !found ? 'missing' : verified ? 'verified' : 'unknown', commands: referenceCommands, unavailable: unavailableCommands } satisfies DouyinCliCapabilities;
  });

  server.post('/api/douyin-cli/install', async (_, reply) => {
    if (!enabled) return unavailable(reply);
    const found = findDouyinCli(dataRoot);
    if (operation) return current();
    if (busy()) return busyReply(reply);
    if (found) {
      const existing = await current();
      if (existing.status === 'ready') return existing;
      if (busy()) return busyReply(reply);
    }
    return startInstall(Boolean(found?.managed));
  });

  server.post('/api/douyin-cli/cancel', async (_, reply) => {
    if (!enabled) return unavailable(reply);
    if (abort) {
      revision += 1;
      abort.abort();
      status = { status: 'missing' };
      const pending = operation;
      if (pending) await pending;
    }
    return current();
  });

  server.get('/api/douyin-cli/update/check', async (_, reply) => {
    if (!enabled) return unavailable(reply);
    if (busy()) return busyReply(reply);
    const found = findDouyinCli(dataRoot);
    if (!found) return { updateAvailable: false, error: '未安装抖音 CLI。' };
    businessBusy = true;
    let result: DouyinCliResult<Record<string, unknown>>;
    try {
      result = await runDouyinJson<Record<string, unknown>>(found.path, ['self', 'update', '--check'], { timeoutMs: 15_000 });
    } finally {
      businessBusy = false;
    }
    if (!result.ok) return { updateAvailable: false, error: result.error?.message ?? '无法检查抖音 CLI 更新。' };
    const data = asRecord(result.data);
    return {
      currentVersion: textField(data, 'current_version'),
      latestVersion: textField(data, 'latest_version'),
      updateAvailable: data?.update_available === true,
    };
  });

  server.post('/api/douyin-cli/update', async (_, reply) => {
    if (!enabled) return unavailable(reply);
    if (busy() || loginState.status === 'pending') return busyReply(reply);
    const found = findDouyinCli(dataRoot);
    if (!found) return reply.code(409).send({ status: 'missing', message: '未安装抖音 CLI。' } satisfies DouyinCliStatus);
    if (found.managed) {
      startInstall(true);
      return current();
    }
    /** 用户自行安装的版本由 CLI 自己的安装记录完成更新。 */
    if (process.platform === 'win32') return { ...(await current()), message: 'Windows 自装 CLI 不支持 self update，请通过官方安装器更新。' };
    clearCovers();
    externalUpdating = true;
    let result: DouyinCliResult<Record<string, unknown>>;
    try {
      result = await runDouyinJson<Record<string, unknown>>(found.path, ['self', 'update'], { timeoutMs: 120_000 });
    } finally {
      externalUpdating = false;
    }
    versionCache = null;
    const next = await current();
    return result.ok ? next : { ...next, message: result.error?.message ?? '更新抖音 CLI 失败。' };
  });

  server.get('/api/douyin-cli/auth/status', async (_, reply) => {
    if (!enabled) return unavailable(reply);
    if (busy()) return busyReply(reply);
    clearCovers();
    const found = findDouyinCli(dataRoot);
    if (!found) return { ok: false, error: '未安装抖音 CLI。' } satisfies DouyinCliAuthSnapshot;
    businessBusy = true;
    try {
      const result = await runDouyinJson(found.path, ['auth', 'status'], { timeoutMs: 15000 });
      if (!result.ok) return { ok: false, error: result.error?.message ?? '无法读取抖音登录状态。' };
      const auth = mapAuthStatus(result.data, accountIdentityKey);
      if (auth.loggedIn && !auth.tokenExpired && !auth.reauthorizationRequired) coverAccount = auth.accountKey;
      return { ok: true, status: auth };
    } finally {
      businessBusy = false;
    }
  });

  async function runLogin(begin: boolean, force: boolean, reply: FastifyReply) {
    if (!enabled) return unavailable(reply);
    if (busy()) return busyReply(reply);
    if (!begin && (loginState.status !== 'pending' || !loginScratch)) return { status: 'idle' } satisfies DouyinCliLoginState;
    if (begin && loginState.status === 'pending' && !force && Date.now() < pendingDeadline && (!loginState.expiresAt || Date.parse(loginState.expiresAt) > Date.now())) return loginState;
    const found = findDouyinCli(dataRoot);
    if (!found) return { status: 'error', message: '未安装抖音 CLI，请先安装。' } satisfies DouyinCliLoginState;
    if (!begin && loginState.status === 'pending' && ((loginState.expiresAt && Date.parse(loginState.expiresAt) <= Date.now()) || Date.now() >= pendingDeadline)) {
      const stale = loginScratch;
      loginScratch = null;
      pendingBinary = null;
      const expired = { status: 'error', message: '二维码已过期，请重新发起登录。' } satisfies DouyinCliLoginState;
      loginState = expired;
      await removeScratch(stale);
      return expired;
    }
    if (!begin && (!pendingBinary || pendingBinary.path !== found.path || pendingBinary.stamp !== binaryStamp(found.path))) {
      const stale = loginScratch;
      loginScratch = null;
      pendingBinary = null;
      const changed = { status: 'error', message: 'CLI 安装或版本已发生变化，请重新开始授权。' } satisfies DouyinCliLoginState;
      loginState = changed;
      await removeScratch(stale);
      return changed;
    }
    clearCovers();
    const controller = new AbortController();
    authOperation = controller;
    authOperationKind = 'login';
    const identity = ++authRevision;
    let scratch = loginScratch;
    try {
      if (begin) {
        await removeScratch(scratch);
        scratch = await mkdtemp(join(tmpdir(), 'astra-douyin-qr-'));
        loginScratch = scratch;
        pendingBinary = null;
        pendingDeadline = Date.now() + 5 * 60000;
      }
      if (!scratch || identity !== authRevision) return { status: 'idle' } satisfies DouyinCliLoginState;
      const args = ['auth', 'login', begin ? '--begin' : '--complete', ...(begin && force ? ['--force'] : [])];
      const result = await runDouyinJson<Record<string, unknown>>(found.path, args, { signal: controller.signal, scratchDirectory: scratch, timeoutMs: begin ? 90000 : 60000 });
      if (identity !== authRevision) return { status: 'idle' } satisfies DouyinCliLoginState;
      if (!result.ok) {
        loginState = { status: 'error', message: result.error?.message ?? '登录状态未确认，请重新检查。' };
        return loginState;
      }
      const data = asRecord(result.data),
        phase = textField(data, 'status');
      if (phase === 'success' || phase === 'completed' || phase === 'authorized') {
        loginState = { status: 'succeeded' };
        return loginState;
      }
      if (phase !== 'pending') {
        loginState = { status: 'error', message: '抖音 CLI 未返回可确认的登录状态。' };
        return loginState;
      }
      const existing = loginState.status === 'pending' ? loginState : undefined;
      const qrDataUrl = (await readQrDataUrl(textField(data, 'qr_image_path'), scratch)) ?? (!begin ? existing?.qrDataUrl : undefined);
      if (identity !== authRevision) return { status: 'idle' } satisfies DouyinCliLoginState;
      const safeLink = verificationUrl(data?.verification_url) ?? (!begin ? existing?.verificationUrl : undefined);
      if (!qrDataUrl && !safeLink) {
        loginState = { status: 'error', message: '未能安全读取本次二维码或官方链接。请使用同一系统账号在终端手动运行 douyin-open-cli auth login，再回到 Astra 核对状态。' };
        return loginState;
      }
      const stamp = binaryStamp(found.path);
      if (!stamp || identity !== authRevision) return { status: 'idle' } satisfies DouyinCliLoginState;
      pendingBinary = { path: found.path, stamp };
      loginState = {
        status: 'pending',
        qrDataUrl,
        expiresAt: safeExpiry(data?.expires_at) ?? existing?.expiresAt,
        retryAfterSeconds: Math.max(1, Math.min(60, numberField(data, 'retry_after_seconds') ?? existing?.retryAfterSeconds ?? 5)),
        verificationUrl: safeLink,
      };
      return loginState;
    } catch {
      if (identity === authRevision) loginState = { status: 'error', message: '本机登录流程未确认，请重新检查。' };
      return loginState;
    } finally {
      if (authOperation === controller) {
        authOperation = null;
        authOperationKind = null;
      }
      if (identity !== authRevision || loginState.status !== 'pending') {
        if (loginScratch === scratch) {
          loginScratch = null;
          pendingBinary = null;
        }
        await removeScratch(scratch);
      }
    }
  }
  server.post('/api/douyin-cli/auth/login/begin', async (request, reply) => {
    const body = request.body === undefined ? {} : asRecord(request.body);
    if (!body || Object.keys(body).some((key) => key !== 'force') || (body.force !== undefined && typeof body.force !== 'boolean')) return reply.code(400).send({ status: 'error', message: '登录参数无效。' });
    return runLogin(true, body.force === true, reply);
  });
  server.post('/api/douyin-cli/auth/login/complete', async (_, reply) => runLogin(false, false, reply));
  server.post('/api/douyin-cli/auth/login/cancel', async (_, reply) => {
    if (!enabled) return unavailable(reply);
    if (authOperationKind === 'logout') return busyReply(reply);
    clearCovers();
    authRevision += 1;
    const current = loginScratch;
    if (authOperation) authOperation.abort();
    else {
      loginScratch = null;
      await removeScratch(current);
    }
    pendingBinary = null;
    loginState = { status: 'idle' };
    return loginState;
  });
  server.post('/api/douyin-cli/auth/logout', async (_, reply) => {
    if (!enabled) return unavailable(reply);
    if (busy()) return busyReply(reply);
    const found = findDouyinCli(dataRoot);
    if (!found) return reply.code(409).send({ ok: false, error: { message: '未安装抖音 CLI。' } } satisfies DouyinCliResult);
    clearCovers();
    const controller = new AbortController();
    authOperation = controller;
    authOperationKind = 'logout';
    const identity = ++authRevision;
    try {
      const result = await runDouyinJson(found.path, ['auth', 'logout'], { signal: controller.signal, timeoutMs: 20000 });
      if (result.ok && identity === authRevision) {
        loginState = { status: 'idle' };
        await removeScratch(loginScratch);
        loginScratch = null;
        pendingBinary = null;
      }
      return result;
    } finally {
      if (authOperation === controller) {
        authOperation = null;
        authOperationKind = null;
      }
    }
  });

  async function query(args: string[] | null, reply: FastifyReply) {
    if (!enabled) return unavailable(reply);
    if (!args) return reply.code(400).send({ ok: false, error: { code: 'ASTRA_DOUYIN_INVALID_ARGUMENT', message: '查询参数无效，请核对数量、时间范围或作品 ID。' } } satisfies DouyinCliResult);
    if (busy() || loginState.status === 'pending') return busyReply(reply);
    const found = findDouyinCli(dataRoot);
    if (!found) return reply.code(409).send({ ok: false, error: { message: '未安装抖音 CLI。' } } satisfies DouyinCliResult);
    businessBusy = true;
    try {
      const isList = args[1] === 'list' || args[1] === 'favorites';
      const verifiedAccount = async () => {
        const result = await runDouyinJson(found.path, ['auth', 'status'], { timeoutMs: 15000 });
        if (!result.ok) return undefined;
        const auth = mapAuthStatus(result.data, accountIdentityKey);
        return auth.loggedIn && !auth.tokenExpired && !auth.reauthorizationRequired ? auth.accountKey : undefined;
      };
      const account = isList ? await verifiedAccount() : undefined;
      if (isList && (!account || account !== coverAccount)) {
        covers.clear();
        coverAccount = account;
      }
      const result = await runDouyinJson(found.path, args, { timeoutMs: 45000 });
      if (!result.ok) return result;
      let tags: WeakMap<object, string> | undefined;
      if (isList && account) {
        const after = await verifiedAccount();
        if (after === account && coverAccount === account) tags = covers.register(result.data, args);
        else {
          clearCovers();
          if (after && after !== account) return reply.code(409).send({ error: 'ASTRA_DOUYIN_ACCOUNT_CHANGED', message: '查询期间抖音账号已切换，请刷新授权后重新查询。' });
        }
      }
      return { ...result, data: publicBusinessData(result.data, 0, tags) };
    } finally {
      businessBusy = false;
    }
  }
  server.get<{ Params: { ref: string } }>('/api/douyin-cli/covers/:ref', async (request, reply) => {
    if (!enabled) return unavailable(reply);
    reply.header('Cache-Control', 'no-store');
    const ref = request.params.ref;
    if (!coverAccount || loginState.status === 'pending' || !/^[a-f0-9]{32}$/u.test(ref)) return { ok: false };
    const dataUrl = await covers.get(ref);
    return dataUrl ? { ok: true, dataUrl } : { ok: false };
  });
  server.post('/api/douyin-cli/videos/list', async (request, reply) => query(listArgs(request.body, 'video'), reply));
  server.post('/api/douyin-cli/favorites/list', async (request, reply) => query(listArgs(request.body, 'favorites'), reply));
  const textArgs = (value: unknown, command: 'text' | 'parse') => {
    const body = asRecord(value);
    if (!body || Object.keys(body).some((key) => key !== 'videoId')) return null;
    const id = videoIdentity(body.videoId);
    // 官方 --data 使用字符串 item_id；只构造这个固定字段，不允许外部传递任意 JSON/文件参数。
    return id ? ['video', command, '--data', JSON.stringify({ item_id: id }), '--output', 'json'] : null;
  };
  server.post('/api/douyin-cli/videos/text', async (request, reply) => query(textArgs(request.body, 'text'), reply));
  server.post('/api/douyin-cli/videos/parse', async (request, reply) => query(textArgs(request.body, 'parse'), reply));

  server.addHook('preClose', async () => {
    clearCovers();
    revision += 1;
    abort?.abort();
    authRevision += 1;
    authOperation?.abort();
    if (!authOperation) {
      await removeScratch(loginScratch);
      loginScratch = null;
    }
    abort = null;
    const pending = operation;
    if (pending) await pending;
  });
}
