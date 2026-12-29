import { OssConnectionFailure, checkedConnection } from './ossConnectionDiagnostic.js';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { lstat, open, realpath, readdir, unlink, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { assertPrivatePathSync, ensurePrivatePathSync, publishPrivateFile, readPrivateFileSync } from '@astra/storage/platform-security';
import type { FileManagerFavorite, FileManagerFavorites, FileManagerRemoteInput, FileManagerSource } from '@astra/shared';
import type { SecretStore } from '@astra/local-server/security-core';
import { createFileManagerCredentialCipher, isSecureFileManagerCiphertext } from './fileManagerCredentialCipher.js';
import { validateLocation, validateResourceName } from './adapter.js';
import { decodeOssAuthorizationCode, ossEndpoint, ossExpiry, ossPrefix, ossRegion, assertOssCredentialCurrent, type OssAccountConfig } from './ossAccount.js';

export type FileManagerStoredProfile = {
  source: FileManagerSource;
  configRevision?: string;
  credentialEpoch?: string;
  localRoot?: string;
  webdav?: { endpoint: string; username: string; password: string; certificatePem?: string };
  oss?: OssAccountConfig;
};
type Cipher = { available(): Promise<boolean>; encrypt(plain: string): Promise<Buffer>; decrypt(cipher: Buffer): Promise<string | { plain: string; shouldReEncrypt: boolean }> };
type RecordFile = { version: 1; source: FileManagerSource; localRoot?: string; encrypted?: string; configRevision?: string; credentialEpoch?: string };
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const maxFile = 512 * 1024;
const maxProfiles = 128;
const maxFavorites = 100;
const maxFavoritesBytes = 1024 * 1024;
/** 配置和凭据代次本身为随机 UUID；不对任何密钥、账户内容或地址进行摘要。 */
export function browseScopeFor(id: string, revisions: string): string {
  return createHash('sha256')
    .update(JSON.stringify([id, revisions]))
    .digest('hex');
}
function scopeOf(value: RecordFile) {
  return browseScopeFor(value.source.id, JSON.stringify([value.configRevision, value.credentialEpoch]));
}
function favoriteValue(value: unknown): FileManagerFavorite {
  if (!object(value)) throw invalid();
  const input = value;
  if (
    Object.keys(input).some((key) => !['sourceId', 'location', 'browseScope'].includes(key)) ||
    typeof input.sourceId !== 'string' ||
    !idPattern.test(input.sourceId) ||
    typeof input.browseScope !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(input.browseScope)
  )
    throw invalid();
  const location = validateLocation(input.location);
  if (/^(?:https?|file|blob|data):/iu.test(location.container) || /^(?:https?|file|blob|data):/iu.test(location.path) || Array.from(location.container + location.path).some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127))
    throw invalid();
  return { sourceId: input.sourceId, browseScope: input.browseScope, location };
}
function sameFavorite(a: FileManagerFavorite, b: FileManagerFavorite) {
  return a.sourceId === b.sourceId && a.browseScope === b.browseScope && a.location.container === b.location.container && a.location.path === b.location.path;
}
const invalid = () => new Error('文件来源配置无效或无法核验。');
const unavailable = () => new Error('系统安全凭据存储不可用，现有来源未更改。');
const missing = () => new Error('文件来源已移除或不存在。');
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function text(value: unknown, max: number, allowEmpty = false) {
  if (typeof value !== 'string' || value.length > max || (!allowEmpty && !value.trim()) || /\p{Cc}/u.test(value)) throw invalid();
  return value;
}
function endpoint(value: unknown, oss = false): string {
  const raw = text(value, 2048);
  // 必须先验证原始路径，URL() 会自动吞掉点路径或替换斜杠。
  const match = /^https:\/\/[^/?#]+(\/[^?#]*)?$/iu.exec(raw);
  if (!match || raw.includes('\\') || /\s/u.test(raw)) throw invalid();
  const path = match[1] ?? '/';
  if (path !== '/')
    for (const part of path.slice(1).replace(/\/$/u, '').split('/')) {
      try {
        const decoded = decodeURIComponent(part);
        validateResourceName(decoded);
        if (/%(?:2e|2f|5c)/iu.test(decoded)) throw invalid();
      } catch {
        throw invalid();
      }
    }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw invalid();
  }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.search || url.hash || /[?#]/u.test(raw) || /\\/u.test(raw) || (oss && url.pathname !== '/')) throw invalid();
  return url.href;
}
function bucket(value: unknown) {
  const result = text(value, 63);
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/u.test(result)) throw invalid();
  return result;
}
function certificate(value: unknown): string {
  if (typeof value !== 'string' || value.length > 128 * 1024) throw invalid();
  const blocks = value.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/gu) ?? [];
  if (!blocks.length || blocks.length > 8 || value.replace(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/gu, '').trim()) throw invalid();
  try {
    for (const block of blocks) new X509Certificate(block);
  } catch {
    throw invalid();
  }
  return blocks.join('\n');
}
function optional(value: unknown, check: (input: unknown) => string): string | undefined {
  return value === undefined || value === '' ? undefined : check(value);
}
function validateSource(value: unknown): FileManagerSource {
  if (!object(value) || typeof value.id !== 'string' || !idPattern.test(value.id) || !['local', 'webdav', 'oss'].includes(String(value.kind)) || typeof value.hasCredential !== 'boolean') throw invalid();
  const name = text(value.name, 200),
    id = value.id;
  if (value.kind === 'local') {
    if (value.hasCredential !== false || typeof value.detail !== 'string' || !isAbsolute(value.detail) || value.detail.length > 4096) throw invalid();
    return { id, kind: 'local', name, detail: value.detail, hasCredential: false };
  }
  if (value.hasCredential !== true) throw invalid();
  if (value.kind === 'webdav') {
    if (typeof value.hasTrustedCertificate !== 'boolean') throw invalid();
    const url = endpoint(value.endpoint),
      username = text(value.username, 256, true);
    return { id, kind: 'webdav', name, detail: url, endpoint: url, username, hasCredential: true, hasTrustedCertificate: value.hasTrustedCertificate };
  }
  const zone = ossRegion(value.region),
    url = optional(value.endpoint, (v) => endpoint(v, true)),
    container = optional(value.bucket, bucket);
  const prefix = ossPrefix(value.prefix);
  if (prefix && !container) throw invalid();
  const expiresAt = ossExpiry(value.expiresAt);
  if (value.requesterPays !== undefined && typeof value.requesterPays !== 'boolean') throw invalid();
  if (value.credentialKind !== undefined && value.credentialKind !== 'ak' && value.credentialKind !== 'sts') throw invalid();
  const policy = ossEndpoint({ region: zone, endpoint: url, bucket: container, endpointMode: value.endpointMode as FileManagerSource['endpointMode'] });
  return {
    id,
    kind: 'oss',
    name,
    detail: [zone, container, prefix].filter(Boolean).join(' · '),
    region: zone,
    ...(url ? { endpoint: url } : {}),
    ...(container ? { bucket: container } : {}),
    ...(prefix ? { prefix } : {}),
    endpointMode: policy.mode,
    requesterPays: value.requesterPays === true,
    ...(expiresAt ? { expiresAt } : {}),
    ...(value.credentialKind ? { credentialKind: value.credentialKind } : {}),
    hasCredential: true,
  };
}
function decodeRecord(bytes: Buffer, id: string): RecordFile {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw invalid();
  }
  if (!object(value) || value.version !== 1) throw invalid();
  const source = validateSource(value.source);
  const revisions = {
    configRevision: optional(value.configRevision, (v) => {
      if (typeof v !== 'string' || !idPattern.test(v)) throw invalid();
      return v;
    }),
    credentialEpoch: optional(value.credentialEpoch, (v) => {
      if (typeof v !== 'string' || !idPattern.test(v)) throw invalid();
      return v;
    }),
  };
  if (source.id !== id) throw invalid();
  if (source.kind === 'local') {
    if (value.localRoot !== source.detail || value.encrypted !== undefined) throw invalid();
    return { version: 1, source, localRoot: source.detail, ...revisions };
  }
  if (value.localRoot !== undefined || typeof value.encrypted !== 'string' || !value.encrypted || value.encrypted.length > maxFile || Buffer.from(value.encrypted, 'base64').toString('base64') !== value.encrypted) throw invalid();
  return { version: 1, source, encrypted: value.encrypted, ...revisions };
}
const profileQueues = new Map<string, Promise<unknown>>();

export function createFileManagerProfileStore(options: { root: string; crypto?: Cipher; secrets?: SecretStore }) {
  const secureCipher = createFileManagerCredentialCipher(options.root, options.secrets);
  const cipher = options.crypto ?? secureCipher;
  const isLegacy = (value: RecordFile) => !options.crypto && value.source.kind !== 'local' && !isSecureFileManagerCiphertext(Buffer.from(value.encrypted!, 'base64'));
  const reauthorizationRequired = () => new Error('旧连接凭据需要重新授权，原资料已保留。');
  const queueKey = resolve(options.root);
  let rootIdentity: { dev: bigint; ino: bigint; path: string } | undefined;
  function serial<T>(operation: () => Promise<T>): Promise<T> {
    const next = (profileQueues.get(queueKey) ?? Promise.resolve()).then(operation);
    const settled = next.catch(() => undefined);
    profileQueues.set(queueKey, settled);
    void settled.then(() => {
      if (profileQueues.get(queueKey) === settled) profileQueues.delete(queueKey);
    });
    return next;
  }
  async function ensureRoot(readOnly = false) {
    if (!isAbsolute(options.root)) throw invalid();
    // 测试已有连接只核验目录权限，不能创建目录、调整权限或迁移资料。
    if (readOnly) assertPrivatePathSync(options.root, 'directory');
    else ensurePrivatePathSync(options.root, 'directory');
    const stat = await lstat(options.root, { bigint: true }),
      path = await realpath(options.root);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw invalid();
    if (rootIdentity && (rootIdentity.dev !== stat.dev || rootIdentity.ino !== stat.ino || rootIdentity.path !== path)) throw invalid();
    rootIdentity = { dev: stat.dev, ino: stat.ino, path };
    return path;
  }
  function filePath(root: string, id: string) {
    if (!idPattern.test(id)) throw missing();
    return join(root, `${id}.json`);
  }
  async function record(id: string, readOnly = false): Promise<RecordFile> {
    const root = await ensureRoot(readOnly);
    try {
      const loaded = decodeRecord(readPrivateFileSync(filePath(root, id), maxFile), id);
      if (!readOnly && !isLegacy(loaded) && (!loaded.configRevision || !loaded.credentialEpoch)) {
        const migrated = { ...loaded, configRevision: loaded.configRevision ?? randomUUID(), credentialEpoch: loaded.credentialEpoch ?? randomUUID() };
        await persist(migrated, true);
        return migrated;
      }
      return loaded;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw missing();
      throw invalid();
    }
  }
  async function ids() {
    const root = await ensureRoot();
    const entries = await readdir(root, { withFileTypes: true });
    const results = entries.flatMap((entry) => (/\.json$/u.test(entry.name) && idPattern.test(entry.name.slice(0, -5)) ? [entry.name.slice(0, -5)] : []));
    if (results.length > maxProfiles) throw invalid();
    return results;
  }
  async function persist(value: RecordFile, replace: boolean) {
    const root = await ensureRoot(),
      target = filePath(root, value.source.id),
      tmp = join(root, `.profile-${randomUUID()}.tmp`);
    const bytes = Buffer.from(JSON.stringify(value));
    if (bytes.length > maxFile) throw invalid();
    let identity: { dev: bigint; ino: bigint } | undefined;
    try {
      await writeFile(tmp, bytes, { flag: 'wx', mode: 0o600 });
      identity = await lstat(tmp, { bigint: true });
      ensurePrivatePathSync(tmp, 'file');
      await ensureRoot();
      if (replace) assertPrivatePathSync(target, 'file');
      await publishPrivateFile(tmp, target, { replace });
    } finally {
      if (identity) {
        const current = await lstat(tmp, { bigint: true }).catch(() => undefined);
        if (current?.dev === identity.dev && current.ino === identity.ino) await unlink(tmp).catch(() => undefined);
      }
    }
  }
  async function unlock(value: RecordFile, resealAllowed = true): Promise<FileManagerStoredProfile> {
    const revisions = { configRevision: value.configRevision!, credentialEpoch: value.credentialEpoch! };
    if (value.source.kind === 'local') return { source: value.source, localRoot: value.localRoot, ...revisions };
    if (isLegacy(value)) throw reauthorizationRequired();
    if (!(await cipher.available())) throw unavailable();
    let payload: unknown,
      rotate = false;
    try {
      const result = await cipher.decrypt(Buffer.from(value.encrypted!, 'base64'));
      rotate = typeof result === 'object' && result.shouldReEncrypt === true;
      payload = JSON.parse(typeof result === 'string' ? result : result.plain);
    } catch {
      throw unavailable();
    }
    async function reseal(secret: Record<string, unknown>) {
      if (!rotate || !resealAllowed) return;
      let encrypted: Buffer;
      try {
        encrypted = await cipher.encrypt(JSON.stringify(secret));
      } catch {
        throw unavailable();
      }
      if (!Buffer.isBuffer(encrypted) || !encrypted.length) throw unavailable();
      await persist({ ...value, encrypted: encrypted.toString('base64') }, true);
    }
    if (!object(payload) || payload.id !== value.source.id || payload.kind !== value.source.kind) throw invalid();
    const source = value.source;
    if (source.kind === 'webdav') {
      const url = endpoint(payload.endpoint),
        username = text(payload.username, 256, true),
        password = text(payload.password, 16 * 1024, true),
        pem = optional(payload.certificatePem, certificate);
      if (url !== source.endpoint || username !== source.username || Boolean(pem) !== source.hasTrustedCertificate) throw invalid();
      const webdav = { endpoint: url, username, password, ...(pem ? { certificatePem: pem } : {}) };
      await reseal({ id: source.id, kind: source.kind, ...webdav });
      return { source, webdav, ...revisions };
    }
    const zone = ossRegion(payload.region),
      url = optional(payload.endpoint, (v) => endpoint(v, true)),
      container = optional(payload.bucket, bucket),
      accessKeyId = text(payload.accessKeyId, 256),
      accessKeySecret = text(payload.accessKeySecret, 2048),
      stsToken = optional(payload.stsToken, (v) => text(v, 16 * 1024));
    const prefix = ossPrefix(payload.prefix),
      expiresAt = ossExpiry(payload.expiresAt);
    const endpointMode = ossEndpoint({ region: zone, endpoint: url, bucket: container, endpointMode: payload.endpointMode as FileManagerSource['endpointMode'] }).mode;
    const requesterPays = payload.requesterPays === true;
    const credentialKind = stsToken ? ('sts' as const) : ('ak' as const);
    if (
      zone !== source.region ||
      url !== source.endpoint ||
      container !== source.bucket ||
      prefix !== source.prefix ||
      endpointMode !== source.endpointMode ||
      requesterPays !== source.requesterPays ||
      expiresAt !== source.expiresAt ||
      (source.credentialKind !== undefined && source.credentialKind !== credentialKind)
    )
      throw invalid();
    const oss: OssAccountConfig = { region: zone, endpoint: url, bucket: container, prefix, endpointMode, requesterPays, accessKeyId, accessKeySecret, stsToken, expiresAt, credentialKind };
    await reseal({ id: source.id, kind: source.kind, ...oss });
    return { source, oss, ...revisions };
  }
  async function currentFavorites(): Promise<FileManagerFavorites> {
    const root = await ensureRoot();
    let raw: unknown;
    try {
      const target = join(root, 'browse-favorites.json');
      await lstat(target); // Windows 原生私有文件读取的缺失错误并非 POSIX ENOENT。
      raw = JSON.parse(readPrivateFileSync(target, maxFavoritesBytes).toString('utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'browse-favorites', items: [], homes: [] };
      throw invalid();
    }
    if (!object(raw)) throw invalid();
    const value = raw;
    const starts = value.homes ?? [];
    if (value.version !== 1 || !Array.isArray(value.items) || value.items.length > maxFavorites || !Array.isArray(starts) || starts.length > maxProfiles) throw invalid();
    const scopes = new Map<string, string>();
    for (const id of await ids()) scopes.set(id, scopeOf(await record(id)));
    const result: FileManagerFavorite[] = [];
    for (const candidate of value.items) {
      const favorite = favoriteValue(candidate);
      if (scopes.get(favorite.sourceId) === favorite.browseScope && !result.some((x) => sameFavorite(x, favorite))) result.push(favorite);
    }
    const homes: FileManagerFavorite[] = [];
    for (const candidate of starts) {
      const home = favoriteValue(candidate);
      if (scopes.get(home.sourceId) === home.browseScope && !homes.some((x) => x.sourceId === home.sourceId)) homes.push(home);
    }
    return { kind: 'browse-favorites', items: result, homes };
  }
  async function persistFavorites({ items, homes }: FileManagerFavorites) {
    const root = await ensureRoot();
    const target = join(root, 'browse-favorites.json'),
      temporary = join(root, '.favorites-' + randomUUID() + '.tmp');
    const bytes = Buffer.from(JSON.stringify({ version: 1, items, homes }));
    if (items.length > maxFavorites || homes.length > maxProfiles || bytes.length > maxFavoritesBytes) throw invalid();
    let identity: { dev: bigint; ino: bigint } | undefined;
    try {
      let replace = false;
      try {
        await lstat(target);
        assertPrivatePathSync(target, 'file');
        replace = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
      identity = await lstat(temporary, { bigint: true });
      ensurePrivatePathSync(temporary, 'file');
      await ensureRoot();
      const current = await lstat(temporary, { bigint: true });
      if (current.dev !== identity.dev || current.ino !== identity.ino || current.isSymbolicLink()) throw invalid();
      await publishPrivateFile(temporary, target, { replace });
    } finally {
      if (identity) {
        const current = await lstat(temporary, { bigint: true }).catch(() => null);
        if (current?.dev === identity.dev && current.ino === identity.ino) await unlink(temporary).catch(() => {});
      }
    }
  }
  // 在串行保存时分配显示名，不使用 AccessKey 或令牌片段。只读测试不枚举资料。
  async function nextOssName(profileIds: string[]) {
    const used = new Set<string>();
    for (const id of profileIds) {
      const { source } = await record(id, true);
      if (source.kind === 'oss') used.add(source.name.toLowerCase());
    }
    if (!used.has('oss')) return 'OSS';
    let suffix = 2;
    while (used.has('oss ' + suffix)) suffix++;
    return 'OSS ' + suffix;
  }
  async function prepareRemote(input: FileManagerRemoteInput, test: boolean) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || !['webdav', 'oss'].includes(String(input.kind))) throw invalid();
    const existing = input.id === undefined ? undefined : await record(input.id, test);
    if (existing && existing.source.kind !== input.kind) throw invalid();
    const profileIds = !test && !existing ? await ids() : [];
    if (profileIds.length >= maxProfiles) throw invalid();
    if ((!test || existing) && !(await cipher.available())) throw unavailable();
    const legacy = Boolean(existing && isLegacy(existing));
    if (legacy && !test && input.confirmSecureCredentialMigration !== true) throw reauthorizationRequired();
    if (!legacy && input.confirmSecureCredentialMigration !== undefined) throw invalid();
    if (legacy && input.kind === 'webdav' && (input.password === undefined || (existing!.source.hasTrustedCertificate && !input.certificatePem))) throw reauthorizationRequired();
    if (legacy && input.kind === 'oss' && !input.authorizationCode && (!input.accessKeyId || !input.accessKeySecret || (existing!.source.credentialKind === 'sts' && (!input.stsToken || !input.expiresAt)))) throw reauthorizationRequired();
    if (legacy && input.kind === 'webdav' && !input.password && input.username) throw reauthorizationRequired();
    const old = existing && !legacy ? await unlock(existing, !test) : undefined,
      id = existing?.source.id ?? randomUUID(),
      name = input.kind === 'oss' && input.name === undefined ? (existing?.source.name ?? (await nextOssName(profileIds))) : text(input.name, 200).trim();
    let source: FileManagerSource, secret: Record<string, unknown>;
    let configChanged = !old,
      credentialChanged = !old;
    if (input.kind === 'webdav') {
      const url = endpoint(input.endpoint),
        username = text(input.username, 256, true);
      const prior = old?.webdav;
      const changedHost = Boolean(prior && new URL(prior.endpoint).origin !== new URL(url).origin);
      if ((changedHost || (prior && username !== prior.username)) && !input.password) throw new Error('更改 WebDAV 主机或账号时，请重新填写密码。匿名来源可重新添加。');
      const password = input.password === undefined || input.password === '' ? (prior?.password ?? '') : text(input.password, 16 * 1024, true),
        pem = input.certificatePem === undefined ? (changedHost ? undefined : prior?.certificatePem) : optional(input.certificatePem, certificate);
      source = { id, kind: 'webdav', name, detail: url, endpoint: url, username, hasCredential: true, hasTrustedCertificate: Boolean(pem) };
      secret = { id, kind: 'webdav', endpoint: url, username, password, ...(pem ? { certificatePem: pem } : {}) };
      credentialChanged ||= Boolean(prior && (username !== prior.username || password !== prior.password));
      configChanged ||= credentialChanged || Boolean(prior && (url !== prior.endpoint || pem !== prior.certificatePem));
    } else if (input.kind === 'oss') {
      const imported = input.authorizationCode ? decodeOssAuthorizationCode(input.authorizationCode) : undefined;
      const prior = old?.oss;
      if (imported && (input.confirmEndpoint !== true || input.endpointMode === undefined)) throw new Error('导入授权码前请选择并确认 OSS HTTPS 连接方式；不会自动信任授权码中的地址。');
      if (imported && (input.accessKeyId || input.accessKeySecret || input.stsToken)) throw invalid();
      const container = imported?.bucket ?? checkedConnection('bucket', () => optional(input.bucket, bucket)),
        prefix = imported ? imported.prefix : checkedConnection('prefix', () => ossPrefix(input.prefix === undefined ? prior?.prefix : input.prefix));
      if (prefix && !container) throw new OssConnectionFailure('prefix');
      // 无预设路径的公网账号用 SDK 默认地域为 ListBuckets 签名。进入 Bucket 后由列表回执决定实际地域。
      const listAccount = !container && !input.endpoint && (input.endpointMode ?? 'public') === 'public';
      const entryRegion = listAccount ? (!existing?.source.bucket && existing?.source.region) || 'oss-cn-hangzhou' : undefined;
      const zone = checkedConnection('region', () => ossRegion(imported?.region ?? input.region ?? entryRegion));
      if (imported && ((input.bucket && input.bucket !== container) || (input.prefix !== undefined && ossPrefix(input.prefix) !== prefix) || (input.region && ossRegion(input.region) !== zone))) throw invalid();
      const url = checkedConnection('endpoint', () => optional(input.endpoint, (v) => endpoint(v, true)));
      const selected = checkedConnection('endpoint', () => ossEndpoint({ region: zone, endpoint: url, bucket: container, endpointMode: input.endpointMode }));
      const endpointMode = selected.mode,
        requesterPays = input.requesterPays ?? prior?.requesterPays ?? false;
      if (typeof requesterPays !== 'boolean' || (requesterPays && !prior?.requesterPays && input.acceptRequesterPays !== true)) throw new Error('启用请求者付费前请明确确认相关费用。');
      if (endpointMode === 'cname' && (!prior || prior.endpoint !== url || prior.endpointMode !== endpointMode) && input.confirmEndpoint !== true) throw new Error('使用自定义域名前请确认其为你授权的 OSS HTTPS 端点。');
      const scopeChanged = Boolean(prior && (zone !== prior.region || url !== prior.endpoint || container !== prior.bucket || prefix !== prior.prefix || endpointMode !== prior.endpointMode || requesterPays !== prior.requesterPays));
      if (scopeChanged && !imported && (!input.accessKeyId || !input.accessKeySecret)) throw new Error('更改 OSS 访问范围或费用设置时，请重新填写访问凭据。');
      if (prior && input.accessKeyId && input.accessKeyId !== prior.accessKeyId && !input.accessKeySecret) throw invalid();
      const accessKeyId = imported?.accessKeyId ?? checkedConnection('credentials', () => text(input.accessKeyId || prior?.accessKeyId, 256)),
        accessKeySecret = imported?.accessKeySecret ?? checkedConnection('credentials', () => text(input.accessKeySecret || prior?.accessKeySecret, 2048));
      if (accessKeyId.trim() !== accessKeyId || accessKeySecret.trim() !== accessKeySecret) throw new OssConnectionFailure('credentials');
      const keysChanged = Boolean(prior && (accessKeyId !== prior.accessKeyId || accessKeySecret !== prior.accessKeySecret));
      const stsToken = imported ? imported.stsToken : input.stsToken === undefined ? (keysChanged ? undefined : prior?.stsToken) : optional(input.stsToken, (v) => text(v, 16 * 1024));
      const expiresAt = imported ? imported.expiresAt : checkedConnection('sts', () => ossExpiry(input.expiresAt === undefined ? (keysChanged || stsToken !== prior?.stsToken ? undefined : prior?.expiresAt) : input.expiresAt));
      const credentialKind = stsToken ? ('sts' as const) : ('ak' as const);
      if (Boolean(stsToken) !== accessKeyId.startsWith('STS.') || (!stsToken && expiresAt) || (input.credentialKind && input.credentialKind !== credentialKind)) throw new OssConnectionFailure('sts');
      const oss: OssAccountConfig = { region: zone, endpoint: url, bucket: container, prefix, endpointMode, requesterPays, accessKeyId, accessKeySecret, stsToken, expiresAt, credentialKind };
      checkedConnection('sts', () => assertOssCredentialCurrent(oss));
      credentialChanged ||= Boolean(prior && (keysChanged || stsToken !== prior.stsToken || expiresAt !== prior.expiresAt));
      configChanged ||= scopeChanged || credentialChanged;
      source = {
        id,
        kind: 'oss',
        name,
        detail: [zone, container, prefix].filter(Boolean).join(' · '),
        region: zone,
        endpoint: url,
        bucket: container,
        prefix,
        endpointMode,
        requesterPays,
        expiresAt,
        credentialKind,
        hasCredential: true,
      };
      secret = { id, kind: 'oss', ...oss };
    } else throw invalid();
    if (legacy && existing) {
      const prior = existing.source;
      if (source.kind === 'webdav' && (source.endpoint !== prior.endpoint || source.username !== prior.username || source.hasTrustedCertificate !== prior.hasTrustedCertificate)) throw reauthorizationRequired();
      if (
        source.kind === 'oss' &&
        (source.region !== prior.region ||
          source.endpoint !== prior.endpoint ||
          source.bucket !== prior.bucket ||
          source.prefix !== prior.prefix ||
          source.endpointMode !== prior.endpointMode ||
          source.requesterPays !== prior.requesterPays ||
          (prior.credentialKind && source.credentialKind !== prior.credentialKind))
      )
        throw reauthorizationRequired();
    }
    return {
      source,
      secret,
      configRevision: configChanged ? randomUUID() : (existing?.configRevision ?? randomUUID()),
      credentialEpoch: credentialChanged ? randomUUID() : (existing?.credentialEpoch ?? randomUUID()),
      replace: Boolean(existing),
      legacy,
    };
  }
  return {
    favorites: () => serial(currentFavorites),
    toggleFavorite: (input: FileManagerFavorite, favorite: boolean) =>
      serial(async () => {
        const ref = favoriteValue(input),
          recordValue = await record(ref.sourceId);
        if (scopeOf(recordValue) !== ref.browseScope) throw invalid();
        const state = await currentFavorites();
        state.items = state.items.filter((item) => !sameFavorite(item, ref));
        if (favorite) state.items.unshift(ref);
        await persistFavorites(state);
        return state;
      }),
    setOssHome: (sourceId: string, browseScope: string, location: FileManagerFavorite['location'] | null) =>
      serial(async () => {
        const profile = await record(sourceId);
        if (profile.source.kind !== 'oss' || scopeOf(profile) !== browseScope) throw invalid();
        const state = await currentFavorites();
        state.homes = state.homes.filter((item) => item.sourceId !== sourceId);
        if (location) {
          const home = favoriteValue({ sourceId, location, browseScope });
          if (!location.container || (location.path && !location.path.endsWith('/')) || (profile.source.bucket && profile.source.bucket !== location.container) || !location.path.startsWith(profile.source.prefix ?? '')) throw invalid();
          state.homes.push(home);
        }
        await persistFavorites(state);
        return state;
      }),
    list: () =>
      serial(async () => {
        const list: FileManagerSource[] = [];
        for (const id of await ids()) {
          const value = await record(id);
          list.push({ ...value.source, ...(isLegacy(value) ? { hasCredential: false, requiresSecureReauthorization: true } : {}), browseScope: scopeOf(value) });
        }
        return list.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      }),
    get: (id: string) => serial(async () => unlock(await record(id))),
    encryptCheckpoint: async (plain: string) => {
      if (typeof plain !== 'string' || Buffer.byteLength(plain) > 8 * 1024 * 1024 || !(await cipher.available())) throw unavailable();
      try {
        return await cipher.encrypt(plain);
      } catch {
        throw unavailable();
      }
    },
    decryptCheckpoint: async (encrypted: Buffer) => {
      if (!Buffer.isBuffer(encrypted) || encrypted.length > 16 * 1024 * 1024 || !(await cipher.available())) throw unavailable();
      try {
        const result = await cipher.decrypt(encrypted);
        return typeof result === 'string' ? result : result.plain;
      } catch {
        throw unavailable();
      }
    },
    addLocal: (rootPath: string) =>
      serial(async () => {
        if (!isAbsolute(rootPath)) throw invalid();
        const localRoot = await realpath(rootPath),
          stat = await lstat(localRoot);
        if (!stat.isDirectory() || stat.isSymbolicLink() || localRoot.length > 4096) throw invalid();
        const existing = await ids();
        for (const id of existing) {
          const saved = await record(id);
          if (saved.source.kind === 'local' && saved.localRoot === localRoot) return saved.source;
        }
        if (existing.length >= maxProfiles) throw invalid();
        const source: FileManagerSource = {
          id: randomUUID(),
          kind: 'local',
          name:
            (basename(localRoot) || localRoot)
              .replace(/\p{Cc}/gu, '')
              .slice(0, 200)
              .trim() || '本地目录',
          detail: localRoot,
          hasCredential: false,
        };
        await persist({ version: 1, source, localRoot, configRevision: randomUUID(), credentialEpoch: randomUUID() }, false);
        return source;
      }),
    prepareOssTest: (input: Extract<FileManagerRemoteInput, { kind: 'oss' }>) =>
      serial(async () => {
        const { source, secret, configRevision, credentialEpoch } = await prepareRemote(input, true);
        if (source.kind !== 'oss') throw invalid();
        return { source, oss: secret as unknown as OssAccountConfig, configRevision, credentialEpoch } satisfies FileManagerStoredProfile;
      }),
    saveRemote: (input: FileManagerRemoteInput, verifiedOss?: OssAccountConfig) =>
      serial(async () => {
        const { source, secret, configRevision, credentialEpoch, replace, legacy } = await prepareRemote(input, false);
        // 探测在资料锁外执行。再次读取后只允许保存实际验证过的凭据和范围，新建时忽略两次分配的本地 ID。
        if (source.kind === 'oss' && (!verifiedOss || !isDeepStrictEqual(secret, { ...verifiedOss, id: source.id, kind: 'oss' }))) throw new OssConnectionFailure('configuration');
        if (!options.crypto) {
          try {
            await secureCipher.initialize(legacy);
          } catch {
            throw unavailable();
          }
        }
        if (legacy) {
          const root = await ensureRoot();
          const original = readPrivateFileSync(filePath(root, source.id), maxFile);
          // Legacy bytes are opaque. Never decrypt or create another weakly protected copy.
          const archivePlain = JSON.stringify({ version: 1, recordBase64: original.toString('base64') });
          try {
            const archive = await secureCipher.encrypt(archivePlain);
            if ((await secureCipher.decrypt(archive)) !== archivePlain) throw unavailable();
            const backup = join(root, '.legacy-profile-' + source.id + '-' + randomUUID() + '.bak');
            const handle = await open(backup, 'wx', 0o600);
            try {
              ensurePrivatePathSync(backup, 'file');
              await handle.writeFile(archive);
              await handle.sync();
            } finally {
              await handle.close();
            }
            if (!readPrivateFileSync(backup, 4 * 1024 * 1024).equals(archive)) throw unavailable();
          } catch {
            // Do not replace the original if backup verification, encryption, or publication failed.
            throw unavailable();
          }
        }
        let encrypted: Buffer;
        try {
          encrypted = await cipher.encrypt(JSON.stringify(secret));
        } catch {
          throw unavailable();
        }
        if (!Buffer.isBuffer(encrypted) || !encrypted.length) throw unavailable();
        try {
          await persist({ version: 1, source, encrypted: encrypted.toString('base64'), configRevision, credentialEpoch }, replace);
        } catch (error) {
          if (source.kind === 'oss') throw new OssConnectionFailure('save_unknown');
          throw error;
        }
        return source;
      }),
    remove: (id: string) =>
      serial(async () => {
        const existing = await record(id);
        if (isLegacy(existing)) throw reauthorizationRequired();
        const root = await ensureRoot(),
          target = filePath(root, id);
        assertPrivatePathSync(target, 'file');
        await unlink(target);
      }),
  };
}
