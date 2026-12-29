import { createWriteReview, reviewNewOssWrite, reviewOssWrite, targetChanged, writeUnverified, writePaused, type AskWrite, type WriteReview } from './ossWriteReview.js';
import { validOssHeaderPatch, ossBatchEntryLimit, ossTransferEntryLimit } from '@astra/shared';
import { connectionConfigCode, connectionNetworkCode, OssConnectionFailure } from './ossConnectionDiagnostic.js';
import { createOssMutationGuard, OssMutationBlocked, ossMutationBusy, ossMutationPending, ossMutationCheckpoint, type OssMutationTarget } from './ossMutationGuard.js';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { link, lstat, open, realpath, unlink, type FileHandle } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { Readable } from 'node:stream';
import { assertPrivatePathSync, ensurePrivatePathSync, publishPrivateFile, readPrivateFileSync } from '@astra/storage/platform-security';
import type {
  FileManagerEntry,
  FileManagerLocation,
  FileManagerPreview,
  FileManagerRemoteInput,
  FileManagerRequest,
  FileManagerResponse,
  FileManagerTransfer,
  OssBatchRequest,
  OssManagementRequest,
  OssManagementResponse,
  OssVersionRequest,
  OssVersionResponse,
  OssStorageClass,
  OssRestorePriority,
  OssRestoreBatchResult,
  OssTransferSettings,
  OssTransferSettingsView,
} from '@astra/shared';
import { throwIfAborted, validateLocation, validateResourceName, type FileManagerAdapter } from './adapter.js';
import { createLocalFileManagerAdapter } from './localAdapter.js';
import { createWebDavFileManagerAdapter } from './webdavAdapter.js';
import { createOssBatchManager, enumerateOssDownload, ossBatchInvalid, ossBatchLimit, type OssBatchContext } from './ossBatch.js';
import { createOssVersionFence } from './ossVersionFence.js';
import type { OssVersionScope } from './ossVersions.js';
import { createOssFileManagerAdapter, ossPageScopeChanged, maxOssPageCursorLength, ossRequestTimeout } from './ossAdapter.js';
import { createOssTextEditVault, collectOssEditableText, maxOssEditableBytes, ossTextEditExpired, ossTextEditUnavailable, type OssTextEditBinding } from './ossTextEditor.js';
import { boundedMediaPreview, imagePixelLimit } from './boundedPreview.js';
import { restoreParameters, ossRestoreInvalid } from './ossObjectFacts.js';
import { createOssAuthorizationCode, assertOssCredentialCurrent } from './ossAccount.js';
import {
  checkpointBusy,
  checkpointCanClear,
  completedDownloadPath,
  checkpointCanResume,
  checkpointError,
  checkpointItems,
  checkpointStoreError,
  checkpointTotal,
  checkpointUnknown,
  createOssCheckpointStore,
  executeOssCheckpoint,
  executeOssCopyCheckpoint,
  checkpointMoveReview,
  confirmOssCopyMove,
  planOssCopy,
  planOssDownload,
  planOssUpload,
  splitOssCheckpoint,
  collisionKey,
  transferEntryLimitError,
  sameBinding,
  type CheckpointBinding,
  type OssCheckpoint,
} from './ossCheckpoint.js';
import { browseScopeFor, createFileManagerProfileStore, type FileManagerStoredProfile } from './profileStore.js';
import { createOssTransferSettingsStore, decodeOssTransferSettings, defaultOssTransferSettings, transferSettingsView, invalidTransferSettings, transferSettingsStorageError } from './ossTransferSettings.js';

type Store = ReturnType<typeof createFileManagerProfileStore>;
export interface FileManagerDialogs {
  askWrite?: AskWrite;
  confirmDroppedFiles?(target: FileManagerLocation): Promise<string[]>;
  revealDownload?(path: string): void;
  chooseRoot(): Promise<string | null>;
  confirmOfficePreview?(sourceId: string, entry: FileManagerEntry): Promise<boolean>;
  openOfficePreview?(sourceId: string, preview: { url: string; region: string; identity: string }, signal: AbortSignal): Promise<{ status: 'opened' | 'failed' | 'unknown'; message: string }>;
  chooseUploadFiles(): Promise<string[]>;
  chooseDownload(name: string): Promise<string | null>;
  chooseUploadDirectory?(): Promise<string | null>;
  chooseDownloadDirectory?(): Promise<string | null>;
}
const maxJobs = 200;
const transferQueueFull = '传输队列剩余容量不足，请清理已结束的记录或减少本次选择。';
const maxConcurrent = 2;
const maxTransfer = 1024 * 1024 * 1024;
const maxFileCount = 32;
const maxImage = 4 * 1024 * 1024;
const maxText = 256 * 1024;
const maxJobFile = 2 * 1024 * 1024;
const noFollow = constants.O_NOFOLLOW ?? 0;
const genericError = '文件操作未完成，请检查来源、权限和资源状态后重试。';
const uncertainError = '传输已中断或无法确认写入结果，请核对目标文件；不会自动重试。';
const changedError = '来源或文件已变化，请刷新后重试。';
const invalidError = '文件工作台请求无效。';
const knownMessages = new Set([
  ossMutationBusy,
  ossMutationPending,
  ossMutationCheckpoint,
  'OSS 版本响应格式异常。',
  'OSS 版本身份无效。',
  'OSS 未返回明确的当前版本标识。',
  'OSS 版本时间无效。',
  'OSS 版本大小无效。',
  'OSS 版本查询范围不一致。',
  'OSS 版本身份重复。',
  'OSS 返回多个当前版本。',
  '版本游标已失效。',
  'OSS 版本分页没有前进。',
  '历史版本不存在。',
  '该历史版本已经不存在。',
  '仅当前删除标记可恢复。',
  'null 版本无法安全永久删除。',
  '仅已开启版本控制的桶支持安全保留旧版本写入。',
  '桶版本控制已变化，请另存。',
  '原位编辑需要当前版本，请另存或重新打开。',
  '版本或当前状态已变化，请刷新确认。',
  'OSS 版本操作结果待核对，已冻结自动重放。',
  '此对象存在尚未核对的 OSS 版本操作，禁止再次写入。',
  '该对象类型或 ACL 无法完整保留。',
  '对象内容类型或存储类型未完整核验。',
  '此对象不是可安全原位保存的普通文本。',
  'OSS 历史版本存在不支持的元数据。',
  'OSS 历史版本 ACL 或标签不可核验。',
  'OSS 历史版本范围不可核验。',
  'OSS 版本控制状态不可核验。',

  invalidTransferSettings,
  ossPageScopeChanged,
  ossRequestTimeout,
  ossTextEditExpired,
  ossTextEditUnavailable,
  ossRestoreInvalid,
  transferSettingsStorageError,
  transferEntryLimitError,
  transferQueueFull,
  targetChanged,
  writeUnverified,
  writePaused,
  '所选文件中有重名或仅大小写不同的目标，请分别上传。',
  checkpointBusy,
  checkpointError,
  checkpointStoreError,
  checkpointUnknown,
  'OSS 对象属性无法完整核验，不能移动源对象。',
  genericError,
  ossBatchInvalid,
  ossBatchLimit,
  uncertainError,
  changedError,
  invalidError,
  '同名文件或目录已存在，未覆盖。',
  'WebDAV 目标已存在或源版本已变化，未请求覆盖。',
  'WebDAV 认证失败，请检查账号和密码。',
  'WebDAV 权限不足。',
  '文件来源配置无效或无法核验。',
  '系统安全凭据存储不可用，现有来源未更改。',
  '旧连接凭据需要重新授权，原资料已保留。',
  '文件来源已移除或不存在。',
  '更改 WebDAV 主机时，请重新填写密码。',
  '更改 OSS 区域或端点时，请重新填写访问凭据。',
  'OSS 账户或授权码格式无效。',
  '导入授权码前请选择并确认 OSS HTTPS 连接方式；不会自动信任授权码中的地址。',
  'OSS STS 已过期或有效期未知，请重新配置临时凭据。',
  '更改 OSS 访问范围或费用设置时，请重新填写访问凭据。',
  '启用请求者付费前请明确确认相关费用。',
  '使用自定义域名前请确认其为你授权的 OSS HTTPS 端点。',
  '当前仅支持 RAM AK 假定既有角色，不支持 STS 链式授权。',
  'OSS 临时授权未能确认，请核对既有 RAM 角色与 AssumeRole 权限。',
  '授权请求已取消，未显示授权码。',
  'OSS 请求路径超出授权前缀。',
  '固定目录授权不允许修改整个 Bucket。',
  '请求者付费来源暂不签发分享链接。',
  '分享链接有效期不能超过 STS 凭据有效期。',
  '请先关闭 OSS SDK 的敏感调试输出。',
  'OSS 目标已存在或写入冲突，未覆盖现有对象。',
  'OSS 对象版本已经变化，请刷新目录。',
  'OSS 拒绝本次访问，请核对 RAM 权限、授权和 STS 有效期。',
  'OSS 资源不存在或当前地址无法访问，请刷新目录。',
  'OSS 地址返回重定向，已停止；请核对地域或域名配置。',
  '当前有文件操作正在进行，请等待完成或取消传输后再修改来源。',
  '传输记录已达上限。',
  '请等待当前传输结束后再清理记录。',
  '此中断记录已不存在或尚未结束，请刷新。',
  '传输记录保存未能确认，请重启后核对；不会自动清除或继续传输。',
  '所选文件不是可核验的普通文件，或文件过大。',
  '文件大小超过传输限制。',
  '选中的文件名称重复，请分别上传。',
  '当前资源无法安全执行此操作。',
  '文件版本无法核验，请刷新后重试。',
  '文件传输长度发生变化，请核对来源。',
  '操作已取消。',
]);
function fail(message = invalidError): never {
  throw new Error(message);
}
function safeError(error: unknown): string {
  if (error && typeof error === 'object' && (error as NodeJS.ErrnoException).code === 'EEXIST') return '同名文件或目录已存在，未覆盖。';
  if (error instanceof Error && knownMessages.has(error.message)) return error.message;
  return genericError;
}
// 这里只处理未进入写入阶段的传输和批量计划，避免向界面透传 SDK 异常。
const planErrors = new Map<string, Extract<FileManagerResponse, { kind: 'oss-plan-failure' }>['code']>([
  [writePaused, 'cancelled'],
  [transferEntryLimitError, 'transfer_limit'],
  [ossBatchLimit, 'batch_limit'],
  [transferQueueFull, 'queue_full'],
  ['所选文件中有重名或仅大小写不同的目标，请分别上传。', 'name_conflict'],
  [changedError, 'changed'],
  [targetChanged, 'changed'],
  [ossMutationBusy, 'busy'],
  [ossMutationPending, 'busy'],
  [ossMutationCheckpoint, 'busy'],
  [checkpointBusy, 'busy'],
  ['OSS 对象属性无法完整核验，不能移动源对象。', 'attributes'],
  [checkpointStoreError, 'storage'],
  [writeUnverified, 'unverified'],
]);
function knownConflict(error: unknown): boolean {
  const message = safeError(error);
  return message === '同名文件或目录已存在，未覆盖。' || message === 'WebDAV 目标已存在或源版本已变化，未请求覆盖。' || message === 'OSS 目标已存在或写入冲突，未覆盖现有对象。';
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail();
  return value as Record<string, unknown>;
}
function exact(value: Record<string, unknown>, fields: readonly string[]) {
  if (Object.keys(value).some((key) => !fields.includes(key))) fail();
}
function string(value: unknown, maximum: number, empty = false): string {
  if (typeof value !== 'string' || value.length > maximum || (!empty && !value.trim()) || value.includes('\0')) fail();
  return value;
}
function identifier(value: unknown): string {
  const result = string(value, 160);
  if (!/^[a-zA-Z0-9_-]+$/u.test(result)) fail();
  return result;
}
function location(value: unknown): FileManagerLocation {
  const item = object(value);
  exact(item, ['container', 'path']);
  return validateLocation(item);
}
function entry(value: unknown): FileManagerEntry {
  const item = object(value);
  exact(item, ['name', 'kind', 'location', 'size', 'modifiedAt', 'identity', 'canRead', 'canRename', 'canDelete', 'canCopy', 'storageClass', 'versionId']);
  const kind = item.kind;
  if (kind !== 'file' && kind !== 'directory' && kind !== 'bucket' && kind !== 'link' && kind !== 'other') fail();
  if (item.size !== null && (!Number.isSafeInteger(item.size) || (item.size as number) < 0)) fail();
  if (item.modifiedAt !== null && typeof item.modifiedAt !== 'string') fail();
  const identity = item.identity === null ? null : string(item.identity, 1024);
  if (typeof item.canRead !== 'boolean' || typeof item.canRename !== 'boolean' || typeof item.canDelete !== 'boolean' || (item.canCopy !== undefined && typeof item.canCopy !== 'boolean')) fail();
  return {
    name: string(item.name, 4096),
    kind,
    location: location(item.location),
    size: item.size as number | null,
    modifiedAt: item.modifiedAt as string | null,
    identity,
    canRead: item.canRead,
    canRename: item.canRename,
    canDelete: item.canDelete,
    ...(item.canCopy === undefined ? {} : { canCopy: item.canCopy }),
    ...(item.storageClass === undefined ? {} : { storageClass: string(item.storageClass, 128) }),
    ...(item.versionId === undefined ? {} : { versionId: string(item.versionId, 512) }),
  };
}
function remote(value: unknown): FileManagerRemoteInput {
  const item = object(value);
  if (item.confirmSecureCredentialMigration !== undefined && item.confirmSecureCredentialMigration !== true) fail();
  const common = { ...(item.id === undefined ? {} : { id: identifier(item.id) }), ...(item.confirmSecureCredentialMigration === true ? { confirmSecureCredentialMigration: true as const } : {}) };
  if (item.kind === 'webdav') {
    exact(item, ['id', 'kind', 'name', 'endpoint', 'username', 'password', 'certificatePem', 'confirmSecureCredentialMigration']);
    return {
      ...common,
      kind: 'webdav',
      name: string(item.name, 128),
      endpoint: string(item.endpoint, 2048),
      username: string(item.username, 512, true),
      ...(item.password === undefined ? {} : { password: string(item.password, 8192, true) }),
      ...(item.certificatePem === undefined ? {} : { certificatePem: string(item.certificatePem, 65536, true) }),
    };
  }
  if (item.kind === 'oss') {
    exact(item, [
      'id',
      'kind',
      'name',
      'region',
      'endpoint',
      'bucket',
      'accessKeyId',
      'accessKeySecret',
      'stsToken',
      'prefix',
      'endpointMode',
      'requesterPays',
      'expiresAt',
      'credentialKind',
      'authorizationCode',
      'acceptRequesterPays',
      'confirmEndpoint',
      'confirmSecureCredentialMigration',
    ]);
    if (
      (item.endpointMode !== undefined && !['public', 'internal', 'cname'].includes(String(item.endpointMode))) ||
      (item.requesterPays !== undefined && typeof item.requesterPays !== 'boolean') ||
      (item.credentialKind !== undefined && !['ak', 'sts'].includes(String(item.credentialKind))) ||
      (item.acceptRequesterPays !== undefined && item.acceptRequesterPays !== true) ||
      (item.confirmEndpoint !== undefined && item.confirmEndpoint !== true)
    )
      fail();
    return {
      ...common,
      kind: 'oss',
      ...(item.name === undefined ? {} : { name: string(item.name, 128) }),
      ...(item.region === undefined ? {} : { region: string(item.region, 128, Boolean(item.authorizationCode)) }),
      ...(item.endpoint === undefined ? {} : { endpoint: string(item.endpoint, 2048, true) }),
      ...(item.bucket === undefined ? {} : { bucket: string(item.bucket, 255, true) }),
      ...(item.accessKeyId === undefined ? {} : { accessKeyId: string(item.accessKeyId, 512, true) }),
      ...(item.accessKeySecret === undefined ? {} : { accessKeySecret: string(item.accessKeySecret, 8192, true) }),
      ...(item.stsToken === undefined ? {} : { stsToken: string(item.stsToken, 16384, true) }),
      ...(item.prefix === undefined ? {} : { prefix: string(item.prefix, 4096, true) }),
      ...(item.endpointMode === undefined ? {} : { endpointMode: item.endpointMode as 'public' | 'internal' | 'cname' }),
      ...(item.requesterPays === undefined ? {} : { requesterPays: item.requesterPays as boolean }),
      ...(item.expiresAt === undefined ? {} : { expiresAt: string(item.expiresAt, 64, true) }),
      ...(item.credentialKind === undefined ? {} : { credentialKind: item.credentialKind as 'ak' | 'sts' }),
      ...(item.authorizationCode === undefined ? {} : { authorizationCode: string(item.authorizationCode, 65536, true) }),
      ...(item.acceptRequesterPays === true ? { acceptRequesterPays: true as const } : {}),
      ...(item.confirmEndpoint === true ? { confirmEndpoint: true as const } : {}),
    };
  }
  return fail();
}
function storageClass(value: unknown): OssStorageClass {
  if (!['Standard', 'IA', 'Archive', 'ColdArchive', 'DeepColdArchive'].includes(String(value))) fail();
  return value as OssStorageClass;
}
function ossBucket(value: unknown): string {
  const name = string(value, 63);
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/u.test(name)) fail();
  return name;
}
function restoreDays(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 365) fail(ossRestoreInvalid);
  return value;
}
function restorePriority(value: unknown): OssRestorePriority | undefined {
  if (value === undefined) return undefined;
  if (value !== 'Expedited' && value !== 'Standard' && value !== 'Bulk') fail(ossRestoreInvalid);
  return value;
}
function ossOperation(raw: unknown): OssManagementRequest {
  const x = object(raw),
    kind = x.kind;
  const confirm = () => {
    if (x.confirmed !== true) fail();
    return true as const;
  };
  const cursor = () => (x.cursor == null ? null : string(x.cursor, 8192));
  const exposure = () => {
    if (x.acceptPublicExposure !== undefined && x.acceptPublicExposure !== true) fail();
    return x.acceptPublicExposure === true ? { acceptPublicExposure: true as const } : {};
  };
  const nonAtomic = () => {
    if (x.acceptNonAtomic !== true) fail();
    return true as const;
  };
  switch (kind) {
    case 'share-domains':
      exact(x, ['kind', 'bucket', 'entry']);
      return { kind, bucket: ossBucket(x.bucket), entry: entry(x.entry) };
    case 'bucket-info':
      exact(x, ['kind', 'bucket']);
      return { kind, bucket: ossBucket(x.bucket) };
    case 'bucket-create':
      exact(x, ['kind', 'bucket', 'region', 'storageClass', 'acl', 'confirmed']);
      if (x.acl !== 'private') fail();
      return { kind, bucket: ossBucket(x.bucket), region: string(x.region, 64), storageClass: storageClass(x.storageClass), acl: 'private', confirmed: confirm() };
    case 'bucket-delete':
      exact(x, ['kind', 'bucket', 'confirmed']);
      return { kind, bucket: ossBucket(x.bucket), confirmed: confirm() };
    case 'bucket-acl':
      exact(x, ['kind', 'bucket', 'acl', 'confirmed', 'acceptPublicExposure']);
      if (x.acl !== 'private' && x.acl !== 'public-read' && x.acl !== 'public-read-write') fail();
      if (x.acl !== 'private' && x.acceptPublicExposure !== true) fail();
      return { kind, bucket: ossBucket(x.bucket), acl: x.acl, confirmed: confirm(), ...exposure() };
    case 'search':
      exact(x, ['kind', 'location', 'cursor', 'delimiter']);
      if (x.delimiter !== undefined && x.delimiter !== '/') fail();
      return { kind, location: location(x.location), cursor: x.cursor == null ? null : string(x.cursor, maxOssPageCursorLength), delimiter: x.delimiter };
    case 'object-info':
      exact(x, ['kind', 'entry']);
      return { kind, entry: entry(x.entry) };
    case 'object-acl':
      exact(x, ['kind', 'entry', 'acl', 'confirmed', 'acceptPublicExposure']);
      if (x.acl !== 'private' && x.acl !== 'public-read' && x.acl !== 'public-read-write' && x.acl !== 'default') fail();
      if (x.acl !== 'private' && x.acceptPublicExposure !== true) fail();
      return { kind, entry: entry(x.entry), acl: x.acl, confirmed: confirm(), ...exposure() };
    case 'copy':
      exact(x, ['kind', 'entry', 'destination', 'confirmed']);
      return { kind, entry: entry(x.entry), destination: location(x.destination), confirmed: confirm() };
    case 'delete':
    case 'hide-versioned':
      exact(x, ['kind', 'entry', 'confirmed', 'acceptNonAtomic']);
      return { kind, entry: entry(x.entry), confirmed: confirm(), acceptNonAtomic: nonAtomic() };
    case 'delete-version':
      exact(x, ['kind', 'entry', 'versionId', 'confirmed']);
      return { kind, entry: entry(x.entry), versionId: string(x.versionId, 512), confirmed: confirm() };
    case 'metadata': {
      exact(x, ['kind', 'entry', 'headers', 'removeHeaders', 'storageClass', 'confirmed', 'acceptNonAtomic']);
      const headers = object(x.headers);
      if (!validOssHeaderPatch(headers, x.removeHeaders)) fail();
      const removed = x.removeHeaders as string[] | undefined;
      if (!Object.keys(headers).length && !removed?.length && x.storageClass === undefined) fail();
      return {
        kind,
        entry: entry(x.entry),
        headers: Object.fromEntries(Object.entries(headers)) as Record<string, string>,
        ...(removed?.length ? { removeHeaders: [...removed] } : {}),
        ...(x.storageClass === undefined ? {} : { storageClass: storageClass(x.storageClass) }),
        confirmed: confirm(),
        acceptNonAtomic: nonAtomic(),
      };
    }
    case 'restore':
      exact(x, ['kind', 'entry', 'days', 'priority', 'confirmed']);
      return { kind, entry: entry(x.entry), ...(x.days === undefined ? {} : { days: restoreDays(x.days) }), ...(x.priority === undefined ? {} : { priority: restorePriority(x.priority) }), confirmed: confirm() };
    case 'symlink':
      exact(x, ['kind', 'location', 'target', 'confirmed']);
      return { kind, location: location(x.location), target: string(x.target, 4096), confirmed: confirm() };
    case 'share':
      exact(x, ['kind', 'entry', 'persistent', 'expiresSeconds', 'domain']);
      if (typeof x.persistent !== 'boolean') fail();
      if (x.persistent ? x.expiresSeconds !== undefined : !Number.isInteger(x.expiresSeconds) || Number(x.expiresSeconds) < 1 || Number(x.expiresSeconds) > 604800) fail();
      return {
        kind,
        entry: entry(x.entry),
        persistent: x.persistent,
        ...(x.persistent ? {} : { expiresSeconds: Number(x.expiresSeconds) }),
        ...(x.domain === undefined ? {} : { domain: string(x.domain, 253) }),
      };
    case 'multipart-list':
      exact(x, ['kind', 'bucket', 'prefix', 'cursor']);
      return { kind, bucket: ossBucket(x.bucket), ...(x.prefix === undefined ? {} : { prefix: string(x.prefix, 1023, true) }), cursor: cursor() };
    case 'multipart-abort':
      exact(x, ['kind', 'bucket', 'key', 'uploadId', 'confirmed']);
      return { kind, bucket: ossBucket(x.bucket), key: string(x.key, 4096), uploadId: string(x.uploadId, 4096), confirmed: confirm() };
    default:
      return fail();
  }
}
function ossBatchOperation(raw: unknown): OssBatchRequest {
  const x = object(raw);
  switch (x.kind) {
    case 'plan':
      exact(x, ['kind', 'action', 'entries', 'destination', 'renameTo']);
      if ((x.action !== 'copy' && x.action !== 'move' && x.action !== 'delete') || !Array.isArray(x.entries) || !x.entries.length || x.entries.length > ossBatchEntryLimit) fail();
      return {
        kind: x.kind,
        action: x.action,
        entries: x.entries.map(entry),
        ...(x.destination === undefined ? {} : { destination: location(x.destination) }),
        ...(x.renameTo === undefined ? {} : { renameTo: validateResourceName(x.renameTo) }),
      };
    case 'execute':
      exact(x, ['kind', 'planId', 'confirmed', 'acceptNonAtomicRisk']);
      if (x.confirmed !== true || (x.acceptNonAtomicRisk !== undefined && x.acceptNonAtomicRisk !== true)) fail();
      return { kind: x.kind, planId: identifier(x.planId), confirmed: true, ...(x.acceptNonAtomicRisk === true ? { acceptNonAtomicRisk: true as const } : {}) };
    case 'confirm-move-delete':
      exact(x, ['kind', 'moveReviewId', 'confirmed', 'acceptNonAtomicRisk']);
      if (x.confirmed !== true || x.acceptNonAtomicRisk !== true) fail();
      return { kind: x.kind, moveReviewId: identifier(x.moveReviewId), confirmed: true, acceptNonAtomicRisk: true };
    case 'status':
    case 'cancel':
      exact(x, ['kind', 'planId']);
      return { kind: x.kind, planId: identifier(x.planId) };
    default:
      return fail();
  }
}
function requestValue(value: unknown): FileManagerRequest {
  const x = object(value);
  const action = x.action;
  if (action === 'jobs') {
    exact(x, ['action', 'summaryOnly']);
    if (x.summaryOnly !== undefined && x.summaryOnly !== true) fail();
    return { action, ...(x.summaryOnly ? { summaryOnly: true as const } : {}) };
  }
  if (action === 'sources' || action === 'choose-local' || action === 'oss-transfer-settings') {
    exact(x, ['action']);
    return { action };
  }
  if (action === 'save-oss-transfer-settings') {
    exact(x, ['action', 'settings']);
    return { action, settings: decodeOssTransferSettings(x.settings) };
  }
  if (action === 'test-oss-source') {
    exact(x, ['action', 'input', 'confirmed']);
    const input = remote(x.input);
    if (input.kind !== 'oss' || x.confirmed !== true) return fail();
    return { action, input, confirmed: true };
  }
  if (action === 'save-source') {
    exact(x, ['action', 'input']);
    return { action, input: remote(x.input) };
  }
  if (action === 'pause') {
    exact(x, ['action', 'jobId']);
    return { action, jobId: identifier(x.jobId) };
  }
  if (action === 'resume') {
    exact(x, ['action', 'jobId', 'confirmed']);
    if (x.confirmed !== true) fail();
    return { action, jobId: identifier(x.jobId), confirmed: true };
  }
  if (action === 'oss-confirm-move-delete') {
    exact(x, ['action', 'jobId', 'confirmed', 'acceptNonAtomic', 'acceptAttributeLoss']);
    if (x.confirmed !== true || x.acceptNonAtomic !== true || x.acceptAttributeLoss !== true) fail();
    return { action, jobId: identifier(x.jobId), confirmed: true, acceptNonAtomic: true, acceptAttributeLoss: true };
  }
  if (action === 'cancel') {
    exact(x, ['action', 'jobId']);
    return { action, jobId: identifier(x.jobId) };
  }
  if (action === 'clear-finished-jobs') {
    exact(x, ['action', 'confirmed', 'jobIds']);
    if (x.confirmed !== true) fail();
    if (x.jobIds === undefined) return { action, confirmed: true };
    if (!Array.isArray(x.jobIds) || !x.jobIds.length || x.jobIds.length > maxJobs) fail();
    return { action, confirmed: true, jobIds: [...new Set(x.jobIds.map(identifier))] };
  }
  if (action === 'keep-move-originals') {
    exact(x, ['action', 'jobId', 'confirmed']);
    if (x.confirmed !== true) fail();
    return { action, jobId: identifier(x.jobId), confirmed: true };
  }
  if (action === 'reveal-oss-download') {
    exact(x, ['action', 'jobId', 'itemId']);
    return { action, jobId: identifier(x.jobId), itemId: identifier(x.itemId) };
  }
  if (action === 'acknowledge-interrupted-job') {
    exact(x, ['action', 'jobId', 'confirmed']);
    if (x.confirmed !== true) fail();
    return { action, jobId: identifier(x.jobId), confirmed: true };
  }
  if (action === 'browse-favorites') {
    exact(x, ['action']);
    return { action };
  }
  if (action === 'cancel-preview') {
    exact(x, ['action', 'requestId']);
    return { action, requestId: identifier(x.requestId) };
  }
  const sourceId = identifier(x.sourceId);
  const scope = (value: unknown) => {
    const seal = string(value, 64);
    if (!/^[a-f0-9]{64}$/u.test(seal)) fail();
    return seal;
  };
  switch (action) {
    case 'oss-office-preview':
      exact(x, ['action', 'sourceId', 'entry', 'confirmed', 'acceptCosts']);
      if (x.confirmed !== true || x.acceptCosts !== true) fail();
      return { action, sourceId, entry: entry(x.entry), confirmed: true, acceptCosts: true };
    case 'oss-versions': {
      exact(x, ['action', 'sourceId', 'operation']);
      const op = object(x.operation),
        loc = location(op.location),
        kind = op.kind;
      let operation: OssVersionRequest;
      if (kind === 'list') {
        exact(op, ['kind', 'location', 'cursor']);
        operation = { kind, location: loc, ...(op.cursor == null ? {} : { cursor: string(op.cursor, maxOssPageCursorLength) }) };
      } else if (kind === 'info' || kind === 'download') {
        exact(op, ['kind', 'location', 'versionId']);
        operation = { kind, location: loc, versionId: string(op.versionId, 1024) };
      } else if (kind === 'prepare') {
        exact(op, ['kind', 'location', 'versionId', 'operation']);
        if (op.operation !== 'permanent-delete' && op.operation !== 'restore-marker' && op.operation !== 'restore-version') fail();
        operation = { kind, location: loc, versionId: string(op.versionId, 1024), operation: op.operation };
      } else if (kind === 'execute') {
        exact(op, ['kind', 'location', 'token', 'confirmed', 'acceptNonAtomic']);
        if (op.confirmed !== true || op.acceptNonAtomic !== true) fail();
        operation = { kind, location: loc, token: string(op.token, 32768), confirmed: true, acceptNonAtomic: true };
      } else return fail();
      return { action, sourceId, operation };
    }
    case 'oss-text-save-version':
      exact(x, ['action', 'sourceId', 'editId', 'text', 'confirmed', 'acceptNonAtomic']);
      if (x.confirmed !== true || x.acceptNonAtomic !== true || typeof x.text !== 'string' || Buffer.byteLength(x.text, 'utf8') > maxOssEditableBytes) fail(ossTextEditUnavailable);
      return { action, sourceId, editId: identifier(x.editId), text: x.text, confirmed: true, acceptNonAtomic: true };

    case 'oss-text-open':
      exact(x, ['action', 'sourceId', 'entry']);
      return { action, sourceId, entry: entry(x.entry) };
    case 'oss-text-save-as':
      exact(x, ['action', 'sourceId', 'editId', 'destination', 'name', 'text', 'confirmed']);
      if (x.confirmed !== true || typeof x.text !== 'string' || x.text.length > maxOssEditableBytes || Buffer.byteLength(x.text, 'utf8') > maxOssEditableBytes) fail(ossTextEditUnavailable);
      return { action, sourceId, editId: identifier(x.editId), destination: location(x.destination), name: validateResourceName(x.name), text: x.text, confirmed: true };
    case 'oss-restore-batch':
      exact(x, ['action', 'sourceId', 'entries', 'days', 'priority', 'confirmed', 'acceptCosts']);
      if (x.confirmed !== true || x.acceptCosts !== true || !Array.isArray(x.entries) || !x.entries.length || x.entries.length > 100) fail(ossRestoreInvalid);
      return { action, sourceId, entries: x.entries.map(entry), days: restoreDays(x.days), ...(x.priority === undefined ? {} : { priority: restorePriority(x.priority) }), confirmed: true, acceptCosts: true };
    case 'oss-transfer-copy':
      exact(x, ['action', 'sourceId', 'browseScope', 'destinationBrowseScope', 'entries', 'destinationSourceId', 'destination', 'name', 'move', 'confirmed', 'acceptCosts']);
      if (x.confirmed !== true || x.acceptCosts !== true || typeof x.move !== 'boolean' || !Array.isArray(x.entries) || !x.entries.length || x.entries.length > ossTransferEntryLimit) fail();
      return {
        action,
        sourceId,
        entries: x.entries.map(entry),
        browseScope: scope(x.browseScope),
        destinationBrowseScope: scope(x.destinationBrowseScope),
        destinationSourceId: identifier(x.destinationSourceId),
        destination: location(x.destination),
        ...(x.name === undefined ? {} : { name: validateResourceName(x.name) }),
        move: x.move,
        confirmed: true,
        acceptCosts: true,
      };
    case 'oss-upload':
      exact(x, ['action', 'sourceId', 'location', 'selection', 'browseScope']);
      if (x.selection !== 'directory' && x.selection !== 'files' && x.selection !== 'drop') fail();
      return { action, sourceId, location: location(x.location), selection: x.selection, browseScope: scope(x.browseScope) };
    case 'oss-download':
      exact(x, ['action', 'sourceId', 'entries', 'selection']);
      if ((x.selection !== 'directory' && x.selection !== 'file') || !Array.isArray(x.entries) || !x.entries.length || x.entries.length > ossTransferEntryLimit) fail();
      return { action, sourceId, entries: x.entries.map(entry), selection: x.selection };
    case 'oss-grant':
      exact(x, ['action', 'sourceId', 'roleArn', 'directory', 'browseScope', 'ttlSeconds', 'permission', 'confirmed']);
      if (x.confirmed !== true || !Number.isInteger(x.ttlSeconds) || !['read', 'read-write', 'read-write-delete'].includes(String(x.permission))) fail();
      return {
        action,
        sourceId,
        roleArn: string(x.roleArn, 128),
        directory: entry(x.directory),
        browseScope: scope(x.browseScope),
        ttlSeconds: x.ttlSeconds as number,
        permission: x.permission as 'read' | 'read-write' | 'read-write-delete',
        confirmed: true,
      };
    case 'oss-batch':
      exact(x, ['action', 'sourceId', 'operation', 'expectedBrowseScope']);
      return { action, sourceId, operation: ossBatchOperation(x.operation), ...(x.expectedBrowseScope === undefined ? {} : { expectedBrowseScope: scope(x.expectedBrowseScope) }) };
    case 'oss-manage':
      exact(x, ['action', 'sourceId', 'operation', 'expectedBrowseScope']);
      return { action, sourceId, operation: ossOperation(x.operation), ...(x.expectedBrowseScope === undefined ? {} : { expectedBrowseScope: scope(x.expectedBrowseScope) }) };
    case 'remove-source':
      exact(x, ['action', 'sourceId']);
      return { action, sourceId };
    case 'set-oss-home':
      exact(x, ['action', 'sourceId', 'location', 'browseScope']);
      return { action, sourceId, location: x.location === null ? null : location(x.location), browseScope: scope(x.browseScope) };
    case 'toggle-favorite':
      exact(x, ['action', 'sourceId', 'location', 'browseScope', 'favorite']);
      if (typeof x.favorite !== 'boolean') fail();
      return { action, sourceId, location: location(x.location), browseScope: scope(x.browseScope), favorite: x.favorite };
    case 'list':
      exact(x, ['action', 'sourceId', 'location', 'cursor', 'expectedBrowseScope']);
      return {
        action,
        sourceId,
        location: location(x.location),
        cursor: x.cursor == null ? null : string(x.cursor, maxOssPageCursorLength),
        ...(x.expectedBrowseScope === undefined ? {} : { expectedBrowseScope: scope(x.expectedBrowseScope) }),
      };
    case 'preview':
      exact(x, ['action', 'sourceId', 'entry', 'requestId', 'mode', 'expectedBrowseScope']);
      if (x.mode !== undefined && x.mode !== 'thumbnail' && x.mode !== 'full') fail();
      return {
        action,
        sourceId,
        entry: entry(x.entry),
        ...(x.requestId === undefined ? {} : { requestId: identifier(x.requestId) }),
        ...(x.mode === undefined ? {} : { mode: x.mode }),
        ...(x.expectedBrowseScope === undefined ? {} : { expectedBrowseScope: scope(x.expectedBrowseScope) }),
      };
    case 'download':
      exact(x, ['action', 'sourceId', 'entry']);
      return { action, sourceId, entry: entry(x.entry) };
    case 'mkdir':
      exact(x, ['action', 'sourceId', 'location', 'name']);
      return { action, sourceId, location: location(x.location), name: validateResourceName(x.name) };
    case 'rename':
      exact(x, ['action', 'sourceId', 'entry', 'name']);
      return { action, sourceId, entry: entry(x.entry), name: validateResourceName(x.name) };
    case 'delete':
      exact(x, ['action', 'sourceId', 'entry', 'confirmed']);
      if (x.confirmed !== true) fail();
      return { action, sourceId, entry: entry(x.entry), confirmed: true };
    case 'upload':
      exact(x, ['action', 'sourceId', 'location']);
      return { action, sourceId, location: location(x.location) };
    case 'copy':
      exact(x, ['action', 'sourceId', 'entry', 'destinationSourceId', 'destination', 'name']);
      return { action, sourceId, entry: entry(x.entry), destinationSourceId: identifier(x.destinationSourceId), destination: location(x.destination), name: validateResourceName(x.name) };
    default:
      return fail();
  }
}
function adapterFor(profile: FileManagerStoredProfile): FileManagerAdapter {
  if (profile.source.kind === 'local' && profile.localRoot) return createLocalFileManagerAdapter(profile.localRoot);
  if (profile.source.kind === 'webdav' && profile.webdav) return createWebDavFileManagerAdapter(profile.webdav);
  if (profile.source.kind === 'oss' && profile.oss) return createOssFileManagerAdapter(profile.oss);
  return fail(genericError);
}
function keyFor(item: FileManagerLocation) {
  return JSON.stringify([item.container, item.path]);
}
function cloneJob(job: FileManagerTransfer): FileManagerTransfer {
  return structuredClone(job);
}
function sameObject(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino;
}
function sameFile(a: BigIntStats, b: BigIntStats) {
  return sameObject(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}
function ordinary(stat: BigIntStats) {
  return stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1n;
}
function isMissing(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}
async function absent(path: string) {
  try {
    await lstat(path);
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
  fail('同名文件或目录已存在，未覆盖。');
}
async function unlinkOwned(path: string, stat: BigIntStats | undefined) {
  if (!stat) return;
  try {
    const current = await lstat(path, { bigint: true });
    if (current.isFile() && sameObject(current, stat)) await unlink(path);
  } catch {
    /* 不删除身份不明的文件。 */
  }
}
interface SelectedFile {
  path: string;
  name: string;
  stat: BigIntStats;
  size: number;
}
async function selectedFile(path: string): Promise<SelectedFile> {
  if (!isAbsolute(path)) fail();
  const original = await lstat(path, { bigint: true });
  if (!ordinary(original) || original.size > BigInt(maxTransfer)) fail('所选文件不是可核验的普通文件，或文件过大。');
  const canonical = await realpath(path);
  const actual = await lstat(canonical, { bigint: true });
  if (!ordinary(actual) || !sameFile(original, actual)) fail(changedError);
  return { path: canonical, name: validateResourceName(basename(path)), stat: actual, size: Number(actual.size) };
}
async function verifySelected(file: SelectedFile, handle: FileHandle) {
  const actual = await handle.stat({ bigint: true });
  const atPath = await lstat(file.path, { bigint: true });
  if (!ordinary(actual) || !sameFile(actual, file.stat) || !sameFile(atPath, file.stat) || (await realpath(file.path)) !== file.path) fail(changedError);
}
function selectedStream(file: SelectedFile, handle: FileHandle, signal: AbortSignal): Readable {
  return Readable.from(
    (async function* () {
      let offset = 0;
      while (offset < file.size) {
        throwIfAborted(signal);
        const bytes = Buffer.allocUnsafe(Math.min(64 * 1024, file.size - offset));
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, offset);
        if (!bytesRead) fail('文件传输长度发生变化，请核对来源。');
        offset += bytesRead;
        yield bytes.subarray(0, bytesRead);
      }
      throwIfAborted(signal);
    })(),
  );
}
interface DownloadTarget {
  path: string;
  parent: string;
  stat: BigIntStats;
}
async function downloadTarget(path: string): Promise<DownloadTarget> {
  if (!isAbsolute(path)) fail();
  const original = await lstat(dirname(path), { bigint: true });
  if (!original.isDirectory() || original.isSymbolicLink()) fail(changedError);
  const parent = await realpath(dirname(path)),
    stat = await lstat(parent, { bigint: true });
  if (!stat.isDirectory() || !sameObject(stat, original)) fail(changedError);
  const target = join(parent, validateResourceName(basename(path)));
  await absent(target);
  return { path: target, parent, stat };
}
async function verifyDestination(target: DownloadTarget) {
  const stat = await lstat(target.parent, { bigint: true });
  if (!stat.isDirectory() || !sameObject(stat, target.stat) || (await realpath(target.parent)) !== target.parent) fail(changedError);
}
function picture(bytes: Buffer): string | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.length >= 6 && ['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'))) return 'image/gif';
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}
async function preview(adapter: FileManagerAdapter, item: FileManagerEntry, signal: AbortSignal): Promise<FileManagerPreview> {
  if (/\.(pdf|xlsx?|docx?|pptx?|svg|html?|xml|mhtml)$/iu.test(item.name)) return { kind: 'unavailable', reason: '此格式请下载后使用本机应用查看。' };
  const read = await adapter.read(item, signal);
  const chunks: Buffer[] = [];
  let length = 0,
    truncated = false;
  try {
    for await (const raw of read.stream) {
      throwIfAborted(signal);
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      const limit = maxImage + 1;
      const take = Math.min(chunk.length, Math.max(0, limit - length));
      if (take) chunks.push(chunk.subarray(0, take));
      length += take;
      if (length >= limit) {
        truncated = true;
        break;
      }
    }
  } finally {
    read.stream.destroy();
  }
  const bytes = Buffer.concat(chunks, length),
    mime = picture(bytes);
  if (mime) return length > maxImage || truncated || !imagePixelLimit(bytes, mime) ? { kind: 'unavailable', reason: '图片超过预览大小限制，请下载查看。' } : { kind: 'image', mime, base64: bytes.toString('base64') };
  if (!/\.(txt|md|csv|tsv|json|ya?ml|log|ini|conf|js|ts|css|py|sh|sql|toml)$/iu.test(item.name)) return { kind: 'unavailable', reason: '此格式请下载后使用本机应用查看。' };
  const clipped = bytes.subarray(0, maxText);
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const text = decoder.decode(clipped, { stream: bytes.length > maxText || truncated });
    if (
      Array.from(text).some((character) => {
        const code = character.charCodeAt(0);
        return (code < 32 && ![9, 10, 13].includes(code)) || code === 127;
      })
    )
      throw new Error();
    return { kind: 'text', text, truncated: truncated || bytes.length > maxText };
  } catch {
    return { kind: 'unavailable', reason: '此文件不是可安全预览的 UTF-8 文本，请下载查看。' };
  }
}

type Job = {
  view: FileManagerTransfer;
  sources: string[];
  controller: AbortController;
  work: (job: Job) => Promise<void>;
  writing: boolean;
  published: boolean;
  lastPersist: number;
  ready: boolean;
  checkpoint?: OssCheckpoint;
  review?: WriteReview;
  reserved?: Set<string>;
  pauseRequested?: boolean;
  cancelRequested?: boolean;
};
const now = () => new Date().toISOString();
const statuses = ['queued', 'running', 'pausing', 'paused', 'completed', 'failed', 'cancelled', 'interrupted'];
function restoredJob(raw: unknown): FileManagerTransfer {
  const x = object(raw);
  exact(x, ['id', 'title', 'sourceId', 'direction', 'status', 'transferred', 'total', 'createdAt', 'updatedAt', 'error', 'resumable', 'destinationSourceId', 'moveReview']);
  const id = identifier(x.id),
    sourceId = identifier(x.sourceId),
    title = string(x.title, 512);
  if (x.direction !== 'upload' && x.direction !== 'download' && x.direction !== 'copy') fail();
  if (typeof x.status !== 'string' || !statuses.includes(x.status) || !Number.isSafeInteger(x.transferred) || (x.transferred as number) < 0 || (x.total !== null && (!Number.isSafeInteger(x.total) || (x.total as number) < 0))) fail();
  const createdAt = string(x.createdAt, 40),
    updatedAt = string(x.updatedAt, 40);
  if (!Number.isFinite(Date.parse(createdAt)) || !Number.isFinite(Date.parse(updatedAt))) fail();
  const status = x.status as FileManagerTransfer['status'];
  if (x.resumable !== undefined && x.resumable !== true) fail();
  return {
    id,
    title,
    sourceId,
    direction: x.direction,
    status: ['queued', 'running', 'pausing'].includes(status) ? 'interrupted' : status,
    ...(x.resumable === true ? { resumable: true } : {}),
    ...(x.destinationSourceId === undefined ? {} : { destinationSourceId: identifier(x.destinationSourceId) }),
    ...(x.moveReview === true ? { moveReview: true } : {}),
    transferred: x.transferred as number,
    total: x.total as number | null,
    createdAt,
    updatedAt: status === 'queued' || status === 'running' ? now() : updatedAt,
    ...(['queued', 'running', 'pausing'].includes(status) ? { error: uncertainError } : typeof x.error === 'string' ? { error: knownMessages.has(x.error) ? x.error : genericError } : {}),
  };
}

export function createFileManagerService(options: { root: string; store?: Store; createAdapter?: (profile: FileManagerStoredProfile) => FileManagerAdapter; createGrant?: typeof createOssAuthorizationCode }) {
  const store = options.store ?? createFileManagerProfileStore({ root: options.root });
  const ossBatch = createOssBatchManager();
  const ossText = createOssTextEditVault();
  const versionText = new Map<string, { versionId: string; expires: number }>();
  const versionSecret = randomBytes(32);
  const versionFence = createOssVersionFence(join(options.root, 'oss-version-operations'), { encryptCheckpoint: (plain) => store.encryptCheckpoint(plain), decryptCheckpoint: (encrypted) => store.decryptCheckpoint(encrypted) });
  const mutationGuard = createOssMutationGuard(assertVersionWriteClear);

  const batchBindingSecret = randomBytes(32);
  const adapterGenerations = new WeakMap<FileManagerAdapter, string>();
  const adapters = new Map<string, FileManagerAdapter>();
  const adapterProfileRevisions = new Map<string, string>();
  const ossScopes = new Map<string, { fixedBucket?: string; prefix?: string; buckets: Set<string>; versions: Map<string, { versionId: string; identity: string | null }>; uploads: Set<string> }>();

  const issued = new Map<string, Map<string, FileManagerEntry>>();
  const browsed = new Map<string, Set<string>>();
  const previews = new Map<string, AbortController>();
  const testingConnections = new Map<string, AbortController>();
  function currentBrowseScope(id: string) {
    const revision = adapterProfileRevisions.get(id);
    if (!revision) fail(changedError);
    return browseScopeFor(id, revision);
  }
  const activity = new Map<string, number>();
  const changing = new Set<string>();
  const live = new Map<string, Job>();
  const controllers = new Set<AbortController>();
  const records: FileManagerTransfer[] = [];
  const checkpointStore = createOssCheckpointStore(join(options.root, 'oss-checkpoints'), { encryptCheckpoint: (plain) => store.encryptCheckpoint(plain), decryptCheckpoint: (encrypted) => store.decryptCheckpoint(encrypted) });
  const checkpoints = new Map<string, OssCheckpoint>();
  const checkpointLocks = new Set<string>();

  const active = new Set<Promise<void>>();
  const activeJobs = new Set<Job>();
  const transferSettingsStore = createOssTransferSettingsStore(options.root);
  let transferSettings = { ...defaultOssTransferSettings };
  let transferSettingsFailed = false;
  let settingsMutation: Promise<OssTransferSettingsView> | undefined;
  let closing = false;
  let persistenceFailed = false;
  let historyMutation: Promise<FileManagerTransfer[]> | undefined;
  let serial = Promise.resolve();
  const rootPath = options.root;
  let rootStat: BigIntStats | undefined;
  let rootCanonical: string | undefined;
  const ledger = () => join(rootCanonical!, 'transfer-jobs.json');
  async function verifyRoot() {
    if (!rootCanonical || !rootStat) fail(genericError);
    assertPrivatePathSync(rootCanonical, 'directory');
    const actual = await lstat(rootCanonical, { bigint: true });
    if (!actual.isDirectory() || actual.isSymbolicLink() || !sameObject(actual, rootStat) || (await realpath(rootCanonical)) !== rootCanonical) fail(genericError);
  }
  async function persistNow(snapshot?: readonly FileManagerTransfer[]) {
    await verifyRoot();
    const file = ledger(),
      temporary = join(rootCanonical!, '.transfer-' + randomUUID());
    let handle: FileHandle | undefined, owned: BigIntStats | undefined;
    try {
      let replace = false;
      try {
        const stat = await lstat(file, { bigint: true });
        if (!ordinary(stat)) fail(genericError);
        assertPrivatePathSync(file, 'file');
        replace = true;
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
      handle = await open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollow, 0o600);
      owned = await handle.stat({ bigint: true });
      const contents = JSON.stringify(
        (snapshot ?? records).map(({ items, ...record }) => {
          void items;
          return record;
        }),
      );
      if (Buffer.byteLength(contents) > maxJobFile) fail(genericError);
      await handle.writeFile(contents);
      await handle.sync();
      await handle.close();
      handle = undefined;
      await verifyRoot();
      const temp = await lstat(temporary, { bigint: true });
      if (!ordinary(temp) || !sameObject(temp, owned)) fail(genericError);
      ensurePrivatePathSync(temporary, 'file');
      await publishPrivateFile(temporary, file, { replace });
    } finally {
      await handle?.close().catch(() => {});
      await unlinkOwned(temporary, owned);
    }
  }
  const initialized = (async () => {
    if (!isAbsolute(rootPath)) fail();
    ensurePrivatePathSync(rootPath, 'directory');
    rootCanonical = await realpath(rootPath);
    rootStat = await lstat(rootCanonical, { bigint: true });
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) fail(genericError);
    try {
      transferSettings = await transferSettingsStore.read();
    } catch {
      transferSettingsFailed = true;
    }
    try {
      const file = ledger(),
        before = await lstat(file, { bigint: true });
      if (!ordinary(before) || before.size > BigInt(maxJobFile)) fail(genericError);
      const raw: unknown = JSON.parse(readPrivateFileSync(file, maxJobFile).toString('utf8'));
      if (!Array.isArray(raw) || raw.length > maxJobs) fail(genericError);
      const restored = raw.map(restoredJob);
      if (new Set(restored.map((x) => x.id)).size !== restored.length) fail(genericError);
      records.push(...restored);
      for (const record of records.filter((item) => item.resumable)) {
        try {
          const cp = await checkpointStore.get(record.id);
          if (!cp || cp.binding.sourceId !== record.sourceId || cp.direction !== record.direction) fail(checkpointStoreError);
          checkpoints.set(record.id, cp);
          record.items = checkpointItems(cp);
          record.transferred = cp.items.reduce((sum, item) => sum + item.view.transferred, 0);
          record.destinationSourceId = cp.destinationBinding?.sourceId;
          record.moveReview = checkpointMoveReview(cp);
          if (cp.items.some((item) => ['deleting', 'unknown'].includes(item.sourceDeletion ?? ''))) {
            record.status = 'interrupted';
            record.error = checkpointUnknown;
          } else if (cp.items.every((item) => item.phase === 'done')) record.status = 'completed';
          else if (cp.items.every((item) => ['done', 'cancelled', 'failed'].includes(item.phase))) record.status = cp.items.some((item) => item.phase === 'failed') ? 'failed' : 'cancelled';
          else if (checkpointCanResume(cp)) {
            record.status = 'paused';
            delete record.error;
          } else {
            record.status = 'interrupted';
            record.error = checkpointUnknown;
          }
        } catch {
          record.status = 'interrupted';
          record.error = checkpointStoreError;
        }
      }
      await persistNow();
    } catch (error) {
      if (!isMissing(error)) throw new Error(genericError);
    }
  })();
  // 初始化错误在请求时以固定文案返回，不制造未处理 Promise。
  void initialized.catch(() => {});
  function persist(snapshot?: readonly FileManagerTransfer[]): Promise<void> {
    const next = serial.then(() => persistNow(snapshot));
    serial = next.catch(() => {
      persistenceFailed = true;
    });
    return next;
  }
  async function mutateHistory(request: Extract<FileManagerRequest, { action: 'clear-finished-jobs' | 'keep-move-originals' | 'acknowledge-interrupted-job' }>): Promise<FileManagerTransfer[]> {
    const jobId = request.action === 'acknowledge-interrupted-job' ? request.jobId : undefined;
    const selected = request.action === 'clear-finished-jobs' && request.jobIds ? new Set(request.jobIds) : null;
    if (historyMutation || active.size || live.size || checkpointLocks.size) fail('请等待当前传输结束后再清理记录。');
    if (persistenceFailed) fail('传输记录保存未能确认，请重启后核对；不会自动清除或继续传输。');
    // 等待最后一个已结束作业的持久化回执；期间新的 enqueue 必须拒绝。
    const operation = (async () => {
      await serial;
      if (persistenceFailed) fail('传输记录保存未能确认，请重启后核对；不会自动清除或继续传输。');
      if (jobId && !records.some((record) => record.id === jobId && record.status === 'interrupted')) fail('此中断记录已不存在或尚未结束，请刷新。');
      if (jobId && records.some((record) => record.id === jobId && record.resumable && !checkpointCanClear(checkpoints.get(jobId) ?? fail(checkpointStoreError)))) fail(checkpointBusy);
      // 普通清理只处理用户看到的已结束项。移动复核与结果未知项均须逐项明确处理。
      if (request.action === 'keep-move-originals' && !records.some((r) => r.id === request.jobId && r.status === 'completed' && r.moveReview)) fail(changedError);
      const next = records.filter((record) => {
        if (request.action !== 'clear-finished-jobs') return record.id !== request.jobId;
        return record.moveReview || (selected && !selected.has(record.id)) || !['completed', 'failed', 'cancelled'].includes(record.status);
      });
      const removed = records.filter((record) => !next.includes(record) && record.resumable);
      for (const record of removed) {
        const cp = checkpoints.get(record.id);
        if (!cp || !checkpointCanClear(cp)) fail(checkpointBusy);
      }

      if (next.length === records.length) return records.map(cloneJob);
      try {
        await persist(next);
      } catch {
        fail('传输记录保存未能确认，请重启后核对；不会自动清除或继续传输。');
      }
      records.splice(0, records.length, ...next);
      for (const record of removed) {
        await checkpointStore.remove(record.id).catch(() => {});
        checkpoints.delete(record.id);
      }
      return records.map(cloneJob);
    })();
    historyMutation = operation;
    try {
      return await operation;
    } finally {
      if (historyMutation === operation) historyMutation = undefined;
    }
  }
  function currentTransferSettings(): OssTransferSettings {
    if (transferSettingsFailed) fail(transferSettingsStorageError);
    return { ...transferSettings };
  }
  async function saveTransferSettings(next: OssTransferSettings): Promise<OssTransferSettingsView> {
    if (settingsMutation || closing) fail(transferSettingsStorageError);
    const operation = (async () => {
      await transferSettingsStore.write(next);
      transferSettings = { ...next };
      transferSettingsFailed = false;
      pump();
      return transferSettingsView(next);
    })();
    settingsMutation = operation;
    try {
      return await operation;
    } finally {
      if (settingsMutation === operation) settingsMutation = undefined;
    }
  }
  function retain(ids: string[]) {
    const unique = [...new Set(ids)];
    if (closing || unique.some((id) => changing.has(id))) fail('当前有文件操作正在进行，请等待完成或取消传输后再修改来源。');
    for (const id of unique) activity.set(id, (activity.get(id) ?? 0) + 1);
    return () => {
      for (const id of unique) {
        const count = (activity.get(id) ?? 1) - 1;
        if (count) activity.set(id, count);
        else activity.delete(id);
      }
    };
  }
  function scopedAdapter(base: FileManagerAdapter): FileManagerAdapter {
    if (!base.withOssSettings) return base;
    const scoped = base.withOssSettings(currentTransferSettings());
    adapterGenerations.set(scoped, adapterGenerations.get(base)!);
    return scoped;
  }
  async function adapter(id: string) {
    const profile = await store.get(id);
    if (profile.source.id !== id) fail();
    if (profile.oss) assertOssCredentialCurrent(profile.oss);
    const revision = JSON.stringify([profile.configRevision, profile.credentialEpoch]);
    const current = adapters.get(id);
    if (current && adapterProfileRevisions.get(id) === revision) return scopedAdapter(current);
    if (current) {
      adapters.delete(id);
      issued.delete(id);
      browsed.delete(id);
      ossScopes.delete(id);
      ossText.invalidateSource(id);
    }
    const value = (options.createAdapter ?? adapterFor)(profile);
    const concurrent = adapters.get(id);
    if (concurrent) return scopedAdapter(concurrent);
    adapters.set(id, value);
    adapterProfileRevisions.set(id, revision);
    adapterGenerations.set(value, randomUUID());
    if (profile.source.kind === 'oss') ossScopes.set(id, { fixedBucket: profile.oss?.bucket ?? profile.source.bucket, prefix: profile.oss?.prefix ?? profile.source.prefix, buckets: new Set(), versions: new Map(), uploads: new Set() });
    return scopedAdapter(value);
  }
  function trustedEntry(id: string, input: FileManagerEntry, operation: 'read' | 'copy' | 'rename' | 'delete' | 'oss' | 'oss-batch') {
    const scope = ossScopes.get(id);
    if (scope?.prefix && (!input.location.path.startsWith(scope.prefix) || input.location.container !== scope.fixedBucket)) fail(changedError);
    const trusted = issued.get(id)?.get(keyFor(input.location));
    if (!trusted || (!ossScopes.has(id) && trusted.name !== input.name) || trusted.kind !== input.kind || trusted.identity !== input.identity || trusted.size !== input.size) fail(changedError);
    if (operation === 'oss' && (!trusted.identity || /^W\//iu.test(trusted.identity) || !['file', 'link'].includes(trusted.kind))) fail('文件版本无法核验，请刷新后重试。');
    if (operation === 'read' && (!trusted.canRead || trusted.kind !== 'file')) fail('当前资源无法安全执行此操作。');
    if (operation === 'copy' && (!trusted.canRead || trusted.canCopy !== true || trusted.kind !== 'file' || !trusted.identity || /^W\//iu.test(trusted.identity))) fail('文件版本无法核验，请刷新后重试。');
    if (operation === 'rename' && (!trusted.canRename || !trusted.identity)) fail('当前资源无法安全执行此操作。');
    if (operation === 'delete' && (!trusted.canDelete || !trusted.identity)) fail('当前资源无法安全执行此操作。');
    return { ...trusted, location: { ...trusted.location } };
  }
  function remember(id: string, entries: FileManagerEntry[]) {
    const cache = issued.get(id) ?? new Map<string, FileManagerEntry>();
    issued.set(id, cache);
    for (const item of entries) {
      const scope = ossScopes.get(id);
      if (scope?.prefix && (!item.location.path.startsWith(scope.prefix) || item.location.container !== scope.fixedBucket)) fail(changedError);
      const key = keyFor(item.location);
      cache.delete(key);
      cache.set(key, { ...item, location: { ...item.location } });
      if (item.kind === 'bucket' && item.location.container) ossScopes.get(id)?.buckets.add(item.location.container);
    }
    while (cache.size > 20_000) cache.delete(cache.keys().next().value!);
  }

  async function textBinding(sourceId: string, item: FileManagerEntry): Promise<OssTextEditBinding> {
    const profile = await store.get(sourceId);
    if (profile.source.kind !== 'oss' || !profile.oss || !profile.configRevision || !profile.credentialEpoch || !item.identity || item.kind !== 'file' || item.size === null || item.size > maxOssEditableBytes) fail(ossTextEditUnavailable);
    assertOssCredentialCurrent(profile.oss);
    return { sourceId, profileRevision: profile.configRevision, credentialEpoch: profile.credentialEpoch, container: item.location.container, path: item.location.path, identity: item.identity, size: item.size };
  }
  async function readEditable(src: FileManagerAdapter, item: FileManagerEntry, signal: AbortSignal) {
    if (item.kind !== 'file' || item.size === null || item.size > maxOssEditableBytes) fail(ossTextEditUnavailable);
    const opened = await src.read(item, signal);
    try {
      if (opened.size !== item.size) fail(ossTextEditUnavailable);
      return await collectOssEditableText(opened.stream, item.size, signal);
    } finally {
      opened.stream.destroy();
    }
  }

  async function versionAccess(sourceId: string, src: FileManagerAdapter, loc: FileManagerLocation, signal: AbortSignal) {
    const sc = ossScopes.get(sourceId),
      profile = await store.get(sourceId);
    if (
      !src.ossVersions ||
      !sc ||
      profile.source.kind !== 'oss' ||
      !profile.oss ||
      !profile.configRevision ||
      !profile.credentialEpoch ||
      !loc.container ||
      !loc.path ||
      (sc.fixedBucket ? loc.container !== sc.fixedBucket : !sc.buckets.has(loc.container)) ||
      (sc.prefix && !loc.path.startsWith(sc.prefix))
    )
      fail(changedError);
    if (adapterProfileRevisions.get(sourceId) !== JSON.stringify([profile.configRevision, profile.credentialEpoch]) || adapterGenerations.get(src) !== adapterGenerations.get(adapters.get(sourceId)!)) fail(changedError);
    const scope: OssVersionScope = { sourceId, bucket: loc.container, prefix: sc.prefix, configRevision: profile.configRevision, credentialEpoch: profile.credentialEpoch };
    const current = async (expected: OssVersionScope) => {
      const latest = await store.get(sourceId);
      if (latest.source.id !== sourceId || !latest.oss || latest.configRevision !== expected.configRevision || latest.credentialEpoch !== expected.credentialEpoch) fail(changedError);
      assertOssCredentialCurrent(latest.oss);
      throwIfAborted(signal);
    };
    await current(scope);
    return src.ossVersions(loc, scope, versionFence, versionSecret, current, signal);
  }
  function versionFailure(error: unknown): OssVersionResponse {
    const unknown = error instanceof Error && /冻结|待核对|尚未核对/.test(error.message);
    return { kind: 'oss-version-result', status: unknown ? 'unknown' : 'failed', message: unknown ? 'OSS 版本操作结果待核对，已冻结自动重放。' : safeError(error) };
  }

  async function assertVersionWriteClear(sourceId: string, input: FileManagerLocation | FileManagerLocation[]): Promise<void> {
    // If a legacy checkpoint could not be authenticated, its precise object keys are unknown.
    if (records.some((record) => record.resumable && !checkpoints.has(record.id) && (record.sourceId === sourceId || record.destinationSourceId === sourceId))) throw new OssMutationBlocked(ossMutationCheckpoint);
    const p = await store.get(sourceId);
    if (!p.configRevision || !p.credentialEpoch || !p.oss) fail(changedError);
    for (const loc of Array.isArray(input) ? input : [input]) {
      const scope: OssVersionScope = { sourceId, bucket: loc.container, prefix: p.oss.prefix, configRevision: p.configRevision, credentialEpoch: p.credentialEpoch };
      if (await versionFence.pending?.(scope, loc.path)) fail(ossMutationPending);
    }
  }
  // 版本写入与既有断点任务双向互斥；只读任务和已确认结束的项目不占用对象。
  function assertVersionCheckpointClear(sourceId: string, loc: FileManagerLocation) {
    if (records.some((record) => record.resumable && !checkpoints.has(record.id) && (record.sourceId === sourceId || record.destinationSourceId === sourceId))) throw new OssMutationBlocked(ossMutationCheckpoint);

    const exact = (candidate: FileManagerLocation | undefined) => candidate?.container === loc.container && candidate.path === loc.path;
    for (const cp of checkpoints.values()) {
      if (cp.direction === 'download') continue;
      const destinationId = cp.destinationBinding?.sourceId ?? cp.binding.sourceId;
      for (const item of cp.items) {
        const active = !['done', 'cancelled', 'failed'].includes(item.phase);
        const movePending = cp.direction === 'copy' && cp.move && ['pending', 'deleting', 'unknown'].includes(item.sourceDeletion ?? '');
        if (destinationId === sourceId && exact(item.view.location) && (active || movePending)) throw new OssMutationBlocked(ossMutationCheckpoint);
        if (cp.direction === 'copy' && cp.move && cp.binding.sourceId === sourceId && exact(item.entry?.location) && (active || movePending)) throw new OssMutationBlocked(ossMutationCheckpoint);
      }
    }
  }
  function runVersionWrite<T>(sourceId: string, loc: FileManagerLocation, operation: () => Promise<T>) {
    return mutationGuard.run([{ sourceId, location: loc }], async () => {
      assertVersionCheckpointClear(sourceId, loc);
      return operation();
    });
  }
  async function manageOss(id: string, src: FileManagerAdapter, original: OssManagementRequest, signal: AbortSignal, ask?: AskWrite): Promise<OssManagementResponse> {
    const scope = ossScopes.get(id);
    if (!scope || !src.manage) fail('当前资源无法安全执行此操作。');
    if (original.kind === 'delete-version') return { kind: 'mutation', operation: original.kind, status: 'failed', message: '请在版本历史中核对并确认单项永久删除。' };
    const authorizedBucket = (bucket: string) => {
      if (scope.fixedBucket ? bucket !== scope.fixedBucket : !scope.buckets.has(bucket)) fail(changedError);
    };
    let operation = original;
    if (original.kind === 'bucket-create') {
      if (scope.fixedBucket) fail('当前资源无法安全执行此操作。');
    } else if ('bucket' in original) authorizedBucket(original.bucket);
    else if ('location' in original) authorizedBucket(original.location.container);
    if ('entry' in original) {
      authorizedBucket(original.entry.location.container);
      const canonical = trustedEntry(id, original.entry, original.kind === 'copy' ? 'copy' : 'oss');
      operation = { ...original, entry: canonical };
    }
    if (original.kind === 'metadata' || original.kind === 'share') {
      // 这两类动作必需当前对象的真实属性/身份，不能依赖旧列表的显示字段。
      if (!('entry' in operation)) fail(changedError);
      const inspected = await src.manage({ kind: 'object-info', entry: operation.entry }, signal);
      if (inspected.kind !== 'object-info' || inspected.entry.identity !== operation.entry.identity || inspected.entry.size !== operation.entry.size || keyFor(inspected.entry.location) !== keyFor(operation.entry.location))
        fail(changedError);
    }
    if (original.kind === 'copy') authorizedBucket(original.destination.container);
    if (original.kind === 'symlink') {
      const target = issued.get(id)?.get(keyFor({ container: original.location.container, path: original.target }));
      if (!target || target.kind !== 'file' || !target.identity) fail(changedError);
    }
    const multipartKey = (bucket: string, key: string, uploadId: string) => JSON.stringify([bucket, key, uploadId]);
    if (original.kind === 'multipart-abort' && !scope.uploads.has(multipartKey(original.bucket, original.key, original.uploadId))) fail(changedError);
    if (
      original.kind === 'multipart-abort' &&
      [...checkpoints.values()].some(
        (cp) =>
          (cp.destinationBinding?.sourceId ?? cp.binding.sourceId) === id &&
          cp.items.some((item) => item.uploadId === original.uploadId && item.view.location.container === original.bucket && item.view.location.path === original.key && !['done', 'cancelled', 'failed'].includes(item.phase)),
      )
    )
      fail(checkpointBusy);

    // 旧对象管理入口不能绕过版本待核对屏障；另一个 key 与历史只读仍可用。
    let check;
    if (operation.kind === 'copy') {
      if (!src.ossTransfer || keyFor(operation.entry.location) === keyFor(operation.destination)) fail(changedError);
      check = await reviewOssWrite(src.ossTransfer, operation.destination, signal, createWriteReview(ask), true, new Set([operation.entry.location.path]));
      if (!check) return { kind: 'mutation', operation: 'copy', status: 'failed', message: '已跳过同名目标，原文件保留。' };
      operation = { ...operation, destination: check.location };
    } else if (operation.kind === 'symlink') {
      if (!src.ossTransfer) fail(changedError);
      check = await reviewNewOssWrite(src.ossTransfer, operation.location, signal, createWriteReview(ask));
    }
    const result = await mutationGuard.adapter(id, src).manage!(operation, signal, check ? { write: check } : undefined);
    if (result.kind === 'search') remember(id, result.entries);
    if (result.kind === 'object-info') {
      if (result.versionId) scope.versions.set(keyFor(result.entry.location), { versionId: result.versionId, identity: result.entry.identity });
      else scope.versions.delete(keyFor(result.entry.location));
      // Keep the listing name/capabilities stable; only immutable information is issued here.
      const stored = issued.get(id)?.get(keyFor(result.entry.location));
      if (stored && stored.identity === result.entry.identity) remember(id, [{ ...stored, versionId: result.versionId ?? undefined, storageClass: result.storageClass ?? undefined }]);
    }
    if (result.kind === 'multipart-list' && original.kind === 'multipart-list') {
      for (const upload of result.uploads) scope.uploads.add(multipartKey(original.bucket, upload.key, upload.uploadId));
      while (scope.uploads.size > 20_000) scope.uploads.delete(scope.uploads.values().next().value!);
    }
    while (scope.versions.size > 20_000) scope.versions.delete(scope.versions.keys().next().value!);
    if (result.kind === 'mutation') {
      if (result.operation !== original.kind) fail(genericError);
      if (result.status === 'completed' && original.kind === 'bucket-create') scope.buckets.add(original.bucket);
      if (result.status !== 'failed') {
        if (original.kind === 'bucket-delete') {
          scope.buckets.delete(original.bucket);
          for (const [key, value] of issued.get(id) ?? []) if (value.location.container === original.bucket) issued.get(id)?.delete(key);
          scope.versions.clear();
          scope.uploads.clear();
        }
        if ('entry' in original && original.kind !== 'copy' && original.kind !== 'restore') {
          issued.get(id)?.delete(keyFor(original.entry.location));
          scope.versions.delete(keyFor(original.entry.location));
        }
        if (original.kind === 'multipart-abort') scope.uploads.delete(multipartKey(original.bucket, original.key, original.uploadId));
      }
      if (result.status === 'completed' && result.copiedEntry) remember(id, [result.copiedEntry]);
    }
    return result;
  }
  async function ossBatchContext(sourceId: string, src: FileManagerAdapter, askWrite?: AskWrite): Promise<OssBatchContext> {
    const scope = ossScopes.get(sourceId);
    if (!scope || !src.manage || !src.ossTransfer) fail('当前资源无法安全执行此操作。');
    const profile = await store.get(sourceId);
    if (profile.source.id !== sourceId || profile.source.kind !== 'oss' || !profile.oss) fail(changedError);
    assertOssCredentialCurrent(profile.oss);
    // 代身份只保存在主进程计划中，密码/STS或连接范围变化立即使旧复核失效。
    const binding = createHmac('sha256', batchBindingSecret)
      .update(JSON.stringify([sourceId, adapterGenerations.get(src), profile.configRevision, profile.credentialEpoch]))
      .digest('hex');
    return {
      binding,
      port: src.ossTransfer,
      review: createWriteReview(askWrite),
      authorizeBucket(bucket) {
        if (scope.fixedBucket ? scope.fixedBucket !== bucket : !scope.buckets.has(bucket)) fail(changedError);
      },
      trusted(input) {
        return trustedEntry(sourceId, input, 'oss-batch');
      },
      manage(operation, signal, review) {
        return mutationGuard.adapter(sourceId, src).manage!(operation, signal, review);
      },
      withMutation(locations, work) {
        return mutationGuard.run(
          locations.map((location) => ({ sourceId, location })),
          work,
        );
      },
      remember(item) {
        remember(sourceId, [item]);
      },
      invalidate(item) {
        issued.get(sourceId)?.delete(keyFor(item));
        scope.versions.delete(keyFor(item));
      },
    };
  }
  async function currentCheckpointBinding(sourceId: string): Promise<CheckpointBinding> {
    const profile = await store.get(sourceId);
    if (profile.source.kind !== 'oss' || !profile.oss || !profile.configRevision || !profile.credentialEpoch) fail(checkpointError);
    assertOssCredentialCurrent(profile.oss);
    return { sourceId, configRevision: profile.configRevision, credentialEpoch: profile.credentialEpoch };
  }
  async function verifyBoundScope(binding: CheckpointBinding, locations: FileManagerLocation[], src: FileManagerAdapter, signal: AbortSignal) {
    if (!sameBinding(binding, await currentCheckpointBinding(binding.sourceId)) || !src.ossTransfer) fail(checkpointError);
    const sourceId = binding.sourceId,
      scope = ossScopes.get(sourceId);
    if (!scope) fail(checkpointError);
    if (!scope.fixedBucket && locations.some((loc) => !scope.buckets.has(loc.container))) {
      // 重启后仅在用户显式继续/取消时，重新验证账号范围中的 bucket。
      let cursor: string | null = null,
        pages = 0;
      const seen = new Set<string>();
      do {
        if (++pages > 100) fail(checkpointError);
        const page = await src.list({ container: '', path: '' }, cursor, signal);
        remember(sourceId, page.entries);
        cursor = page.nextCursor;
        if (cursor) {
          if (seen.has(cursor)) fail(checkpointError);
          seen.add(cursor);
        }
      } while (cursor && locations.some((loc) => !scope.buckets.has(loc.container)));
    }
    for (const loc of locations) {
      if (scope.fixedBucket ? loc.container !== scope.fixedBucket : !scope.buckets.has(loc.container)) fail(checkpointError);
      if (scope.prefix && !loc.path.startsWith(scope.prefix)) fail(checkpointError);
    }
  }
  async function verifyCheckpointScope(cp: OssCheckpoint, src: FileManagerAdapter, signal: AbortSignal) {
    await verifyBoundScope(
      cp.binding,
      cp.items.map((item) => (cp.direction === 'copy' ? item.entry!.location : item.view.location)),
      src,
      signal,
    );
    if (cp.destinationBinding)
      await verifyBoundScope(
        cp.destinationBinding,
        cp.items.map((item) => item.view.location),
        await adapter(cp.destinationBinding.sourceId),
        signal,
      );
  }
  async function syncCheckpoint(job: Job, cp: OssCheckpoint) {
    await checkpointStore.put(cp);
    update(job, { items: checkpointItems(cp), transferred: cp.items.reduce((sum, item) => sum + item.view.transferred, 0) });
    await persist();
  }
  async function queueCheckpoint(dialogs: FileManagerDialogs, plan: OssCheckpoint, existing?: FileManagerTransfer, cancel = false): Promise<FileManagerTransfer> {
    currentTransferSettings();
    const chunks = existing ? [plan] : splitOssCheckpoint(plan);
    const full = () => !existing && records.length + chunks.length > maxJobs;
    if (historyMutation || persistenceFailed || closing || chunks.some((cp) => checkpointLocks.has(cp.id) || live.has(cp.id))) fail(checkpointBusy);
    if (full()) fail(transferQueueFull);
    if (!checkpointCanResume(plan)) fail(checkpointUnknown);
    const sourceIds = [...new Set([plan.binding.sourceId, ...(plan.destinationBinding ? [plan.destinationBinding.sourceId] : [])])];
    const prior = existing && cloneJob(existing);
    const review = createWriteReview(dialogs.askWrite, true);
    const reserved = new Set(plan.items.map((item) => (plan.direction === 'download' ? collisionKey(item.target!.relative.join('/')) : item.view.location.path)));
    if (plan.direction === 'copy') {
      for (const item of plan.items) if (item.entry?.location.container === item.view.location.container) reserved.add(item.entry.location.path);
    }
    const jobs = chunks.map((cp, index): Job => {
      const title = cp.items.length === 1 ? cp.items[0]!.view.name : `${cp.items.length} 个 OSS 项目`;
      const view = existing ?? {
        id: cp.id,
        title: (chunks.length > 1 ? `[${index + 1}/${chunks.length}] ${title}` : title).slice(0, 512),
        sourceId: cp.binding.sourceId,
        destinationSourceId: cp.destinationBinding?.sourceId,
        direction: cp.direction,
        status: 'queued',
        transferred: 0,
        total: checkpointTotal(cp),
        createdAt: now(),
        updatedAt: now(),
        resumable: true,
      };
      return { view, sources: sourceIds, controller: new AbortController(), work: async () => {}, writing: false, published: false, lastPersist: 0, ready: false, checkpoint: cp, review, reserved, cancelRequested: cancel };
    });
    const release = jobs.map(() => retain(sourceIds));
    for (const cp of chunks) checkpointLocks.add(cp.id);
    const saved: string[] = [];
    try {
      const src = await adapter(plan.binding.sourceId);
      await verifyCheckpointScope(plan, src, jobs[0]!.controller.signal);
      // 所有分批断点和队列索引持久化成功后才能执行，避免部分提交。
      if (!existing)
        for (const cp of chunks) {
          if (closing) fail(checkpointBusy);
          await checkpointStore.put(cp);
          saved.push(cp.id);
        }
      if (closing || persistenceFailed) fail(checkpointBusy);
      if (full()) fail(transferQueueFull);
      for (const job of jobs) {
        const cp = job.checkpoint!;
        checkpoints.set(cp.id, cp);
        Object.assign(job.view, { status: 'queued', resumable: true, items: checkpointItems(cp), transferred: cp.items.reduce((sum, item) => sum + item.view.transferred, 0), error: undefined, updatedAt: now() });
        live.set(cp.id, job);
      }
      if (!existing) records.unshift(...jobs.map((job) => job.view));
      await persist();
      for (const job of jobs) job.ready = true;
      queueMicrotask(pump);
      const response = cloneJob(jobs[0]!.view);
      if (chunks.length > 1) response.queuedIds = chunks.map((cp) => cp.id);
      return response;
    } catch (error) {
      for (const job of jobs) {
        live.delete(job.view.id);
        if (prior) Object.assign(job.view, prior);
        else {
          const index = records.indexOf(job.view);
          if (index >= 0) records.splice(index, 1);
          checkpoints.delete(job.view.id);
        }
      }
      for (const id of saved) await checkpointStore.remove(id).catch(() => {});
      for (const done of release) done();
      throw error;
    } finally {
      for (const cp of chunks) checkpointLocks.delete(cp.id);
    }
  }
  function update(job: Job, changes: Partial<FileManagerTransfer>) {
    if (closing && !['running', 'queued', 'pausing'].includes(job.view.status)) return;
    Object.assign(job.view, changes, { updatedAt: now() });
  }
  function progress(job: Job, bytes: number) {
    update(job, { transferred: job.view.transferred + bytes });
    if (Date.now() - job.lastPersist >= 500) {
      job.lastPersist = Date.now();
      void persist().catch(() => {});
    }
  }
  function counted(job: Job, stream: Readable, expected: number | null): Readable {
    const signal = job.controller.signal;
    return Readable.from(
      (async function* () {
        let count = 0;
        const abort = () => stream.destroy(new Error('操作已取消。'));
        signal.addEventListener('abort', abort, { once: true });
        try {
          throwIfAborted(signal);
          for await (const raw of stream) {
            throwIfAborted(signal);
            const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
            count += bytes.length;
            if (count > maxTransfer || (expected !== null && count > expected)) fail('文件传输长度发生变化，请核对来源。');
            yield bytes;
            progress(job, bytes.length);
          }
          if (expected !== null && count !== expected) fail('文件传输长度发生变化，请核对来源。');
          throwIfAborted(signal);
        } finally {
          signal.removeEventListener('abort', abort);
          stream.destroy();
        }
      })(),
    );
  }
  async function run(job: Job) {
    const signal = job.controller.signal;
    update(job, { status: 'running' });
    try {
      await persist();
      throwIfAborted(signal);
      if (job.checkpoint) {
        const cp = job.checkpoint,
          src = await adapter(cp.binding.sourceId);
        await verifyCheckpointScope(cp, src, signal);
        const control = { signal, review: job.review!, reserved: job.reserved!, pause: () => Boolean(job.pauseRequested || closing), cancel: () => Boolean(job.cancelRequested), save: () => syncCheckpoint(job, cp) };
        const guardedSrc = mutationGuard.adapter(cp.binding.sourceId, src);
        const status =
          cp.direction === 'copy'
            ? await executeOssCopyCheckpoint(cp, guardedSrc, mutationGuard.adapter(cp.destinationBinding!.sourceId, await adapter(cp.destinationBinding!.sourceId)), control)
            : await executeOssCheckpoint(cp, guardedSrc, control);
        update(job, {
          status,
          moveReview: checkpointMoveReview(cp),
          items: checkpointItems(cp),
          ...(status === 'interrupted' ? { error: checkpointUnknown } : status === 'paused' ? { error: cp.items.find((item) => item.view.status === 'paused')?.view.error } : { error: undefined }),
        });
        return;
      }
      await job.work(job);
      if (signal.aborted) {
        update(job, { status: job.writing || job.published ? 'interrupted' : 'cancelled', ...(job.writing || job.published ? { error: uncertainError } : {}) });
      } else update(job, { status: 'completed', ...(job.view.total === null ? { total: job.view.transferred } : {}) });
    } catch (error) {
      if (job.checkpoint) update(job, { status: 'interrupted', error: checkpointError });
      else if ((job.writing && !knownConflict(error) && !(error instanceof OssMutationBlocked)) || job.published) update(job, { status: 'interrupted', error: uncertainError });
      else if (signal.aborted) update(job, { status: 'cancelled' });
      else update(job, { status: 'failed', error: safeError(error) });
    } finally {
      live.delete(job.view.id);
      for (const id of job.sources) {
        const count = (activity.get(id) ?? 1) - 1;
        if (count > 0) activity.set(id, count);
        else activity.delete(id);
      }
      await persist().catch(() => {});
    }
  }
  function pump() {
    if (closing) return;
    // 旧本机/WebDAV仍最多2个；OSS上传下载独立有界，全局最多6个。
    while (active.size < 10) {
      const legacy = [...activeJobs].filter((job) => !job.checkpoint).length;
      const uploads = [...activeJobs].filter((job) => job.checkpoint?.direction === 'upload' || job.checkpoint?.direction === 'copy').length;
      const downloads = [...activeJobs].filter((job) => job.checkpoint?.direction === 'download' || job.checkpoint?.direction === 'copy').length;
      const next = [...live.values()].find(
        (job) =>
          job.ready &&
          job.view.status === 'queued' &&
          (!job.checkpoint
            ? legacy < maxConcurrent
            : !transferSettingsFailed &&
              (job.checkpoint.direction === 'copy'
                ? uploads < transferSettings.uploadConcurrency && downloads < transferSettings.downloadConcurrency
                : job.checkpoint.direction === 'upload'
                  ? uploads < transferSettings.uploadConcurrency
                  : downloads < transferSettings.downloadConcurrency)),
      );
      if (!next) break;
      const promise = run(next);
      active.add(promise);
      activeJobs.add(next);
      void promise.finally(() => {
        active.delete(promise);
        activeJobs.delete(next);
        pump();
      });
    }
  }
  async function enqueue(input: { sourceId: string; direction: FileManagerTransfer['direction']; title: string; total: number | null; sources: string[]; work: (job: Job) => Promise<void> }) {
    if (historyMutation) fail('请等待当前传输结束后再清理记录。');
    if (persistenceFailed) fail('传输记录保存未能确认，请重启后核对；不会自动清除或继续传输。');
    if (records.length >= maxJobs) fail('传输记录已达上限。');
    const release = retain(input.sources);
    const view: FileManagerTransfer = { id: randomUUID(), title: input.title.slice(0, 512), sourceId: input.sourceId, direction: input.direction, status: 'queued', total: input.total, transferred: 0, createdAt: now(), updatedAt: now() };
    const job: Job = { view, sources: [...new Set(input.sources)], controller: new AbortController(), work: input.work, writing: false, published: false, lastPersist: 0, ready: false };
    records.unshift(view);
    live.set(view.id, job);
    try {
      await persist();
    } catch (error) {
      live.delete(view.id);
      records.splice(records.indexOf(view), 1);
      release();
      throw error;
    }
    job.ready = true;
    const result = cloneJob(view);
    queueMicrotask(pump);
    return result;
  }
  async function withSources<T>(ids: string[], action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const release = retain(ids),
      controller = new AbortController();
    controllers.add(controller);
    try {
      return await action(controller.signal);
    } finally {
      controllers.delete(controller);
      release();
    }
  }
  async function configure<T>(sourceId: string | undefined, action: () => Promise<T>) {
    if (sourceId && records.some((record) => (record.sourceId === sourceId || record.destinationSourceId === sourceId) && record.resumable && !['completed', 'cancelled', 'failed'].includes(record.status))) fail(checkpointBusy);
    if (sourceId && (activity.get(sourceId) || changing.has(sourceId))) fail('当前有文件操作正在进行，请等待完成或取消传输后再修改来源。');
    if (sourceId) changing.add(sourceId);
    try {
      const result = await action();
      if (sourceId) {
        adapters.delete(sourceId);
        adapterProfileRevisions.delete(sourceId);
        issued.delete(sourceId);
        browsed.delete(sourceId);
        ossScopes.delete(sourceId);
        ossText.invalidateSource(sourceId);
      }
      return result;
    } finally {
      if (sourceId) changing.delete(sourceId);
    }
  }
  async function probeOss(input: Extract<FileManagerRemoteInput, { kind: 'oss' }>, ownerId: string) {
    if (testingConnections.has(ownerId) || testingConnections.size >= 3) throw new OssConnectionFailure('busy');
    const controller = new AbortController();
    testingConnections.set(ownerId, controller);
    const deadline = setTimeout(() => controller.abort(), 20000);
    deadline.unref();
    try {
      const profile = await store.prepareOssTest(input);
      if (controller.signal.aborted || closing) throw new OssConnectionFailure('timeout');
      const ephemeral = (options.createAdapter ?? adapterFor)(profile);
      const code = await ephemeral.testOssConnection?.(controller.signal);
      if (controller.signal.aborted || closing) throw new OssConnectionFailure('timeout');
      if (code !== 'ok' || !profile.oss) throw new OssConnectionFailure(code ?? 'unknown');
      return profile.oss;
    } catch (error) {
      const configCode = connectionConfigCode(error);
      throw new OssConnectionFailure(configCode !== 'unknown' ? configCode : connectionNetworkCode(error));
    } finally {
      clearTimeout(deadline);
      testingConnections.delete(ownerId);
    }
  }
  async function perform(raw: unknown, dialogs: FileManagerDialogs, ownerId: string): Promise<FileManagerResponse> {
    await initialized;
    if (closing) fail();
    let req: FileManagerRequest;
    try {
      req = requestValue(raw);
    } catch (error) {
      // 仅对已辨认的 OSS 配置表单回传常量分类；其他非法 IPC 保持原拒绝。
      if (
        raw &&
        typeof raw === 'object' &&
        !Array.isArray(raw) &&
        'action' in raw &&
        (raw.action === 'save-source' || raw.action === 'test-oss-source') &&
        'input' in raw &&
        raw.input &&
        typeof raw.input === 'object' &&
        'kind' in raw.input &&
        raw.input.kind === 'oss'
      ) {
        return { kind: 'oss-connection-diagnostic', stage: raw.action === 'save-source' ? 'save' : 'test', code: 'configuration' };
      }
      throw error;
    }
    switch (req.action) {
      case 'sources':
        return store.list();
      case 'browse-favorites':
        return store.favorites();
      case 'cancel-preview':
        previews.get(ownerId + ':' + req.requestId)?.abort();
        return { ok: true };
      case 'choose-local': {
        const root = await dialogs.chooseRoot();
        return root ? store.addLocal(root) : null;
      }
      case 'save-source':
      case 'test-oss-source': {
        const input = req.input;
        if (input.kind !== 'oss') return configure(input.id, () => store.saveRemote(input));
        let stage: 'test' | 'save' = 'test';
        const permission = input.bucket || input.authorizationCode ? 'list-objects' : 'list-buckets';
        try {
          if (req.action === 'test-oss-source') {
            await probeOss(input, ownerId);
            return { kind: 'oss-connection-diagnostic', stage, code: 'ok', permission };
          }
          return await configure(input.id, async () => {
            const checked = await probeOss(input, ownerId);
            stage = 'save';
            return store.saveRemote(input, checked);
          });
        } catch (error) {
          return { kind: 'oss-connection-diagnostic', stage, code: error instanceof Error && error.message === checkpointBusy ? 'busy' : connectionConfigCode(error), permission };
        }
      }
      case 'remove-source':
        return configure(req.sourceId, async () => {
          await store.remove(req.sourceId);
          return { ok: true };
        });
      case 'jobs':
        // 队列收起时只返回任务摘要，避免定时把大目录的全部对象明细送入渲染进程。
        return req.summaryOnly ? records.map((job) => ({ ...job, items: undefined, queuedIds: undefined })) : records.map(cloneJob);
      case 'oss-transfer-settings':
        return transferSettingsView(currentTransferSettings());
      case 'save-oss-transfer-settings':
        return saveTransferSettings(req.settings);
      case 'clear-finished-jobs':
      case 'keep-move-originals':
      case 'acknowledge-interrupted-job':
        return mutateHistory(req);
      case 'reveal-oss-download': {
        const cp = checkpoints.get(req.jobId);
        if (!cp || !dialogs.revealDownload || !records.some((item) => item.id === req.jobId && item.direction === 'download')) fail(changedError);
        const path = await completedDownloadPath(cp, req.itemId);
        if (historyMutation || checkpoints.get(req.jobId) !== cp) fail(changedError);
        dialogs.revealDownload(path);
        return { ok: true };
      }
      case 'oss-batch':
        if (req.operation.kind === 'status') return ossBatch.status(req.sourceId, req.operation.planId);
        if (req.operation.kind === 'cancel') return ossBatch.cancel(req.sourceId, req.operation.planId);
        break;
      case 'oss-confirm-move-delete': {
        const record = records.find((item) => item.id === req.jobId),
          cp = checkpoints.get(req.jobId);
        if (!record || !cp || record.status !== 'completed' || !checkpointMoveReview(cp) || !cp.destinationBinding || historyMutation || checkpointLocks.has(cp.id) || live.has(cp.id)) fail(checkpointError);
        checkpointLocks.add(cp.id);
        try {
          return await withSources([cp.binding.sourceId, cp.destinationBinding.sourceId], async (signal) => {
            const src = await adapter(cp.binding.sourceId),
              dst = await adapter(cp.destinationBinding!.sourceId);
            await verifyCheckpointScope(cp, src, signal);
            try {
              const targets: OssMutationTarget[] = cp.items
                .filter((item) => item.sourceDeletion === 'pending')
                .flatMap((item) => [
                  { sourceId: cp.binding.sourceId, location: item.entry!.location },
                  { sourceId: cp.destinationBinding!.sourceId, location: item.view.location },
                ]);
              await mutationGuard.run(targets, () =>
                confirmOssCopyMove(cp, mutationGuard.adapter(cp.binding.sourceId, src), mutationGuard.adapter(cp.destinationBinding!.sourceId, dst), signal, async () => {
                  await checkpointStore.put(cp);
                  record.moveReview = checkpointMoveReview(cp);
                  record.items = checkpointItems(cp);
                  record.updatedAt = now();
                  await persist();
                }),
              );
            } catch (error) {
              if (cp.items.some((item) => ['deleting', 'unknown'].includes(item.sourceDeletion ?? ''))) {
                record.status = 'interrupted';
                record.error = checkpointUnknown;
                record.moveReview = false;
                await persist();
              }
              throw error;
            }
            record.moveReview = false;
            record.updatedAt = now();
            await persist();
            return cloneJob(record);
          });
        } finally {
          checkpointLocks.delete(cp.id);
        }
      }
      case 'pause': {
        const job = live.get(req.jobId);
        if (!job?.checkpoint || !job.ready) fail(checkpointError);
        job.pauseRequested = true;
        if (job.view.status === 'queued') {
          live.delete(job.view.id);
          for (const id of job.sources) {
            const count = (activity.get(id) ?? 1) - 1;
            if (count > 0) activity.set(id, count);
            else activity.delete(id);
          }
          update(job, { status: 'paused' });
          await persist();
          pump();
        } else update(job, { status: 'pausing' });
        return cloneJob(job.view);
      }
      case 'resume': {
        const record = records.find((item) => item.id === req.jobId);
        const cp = checkpoints.get(req.jobId);
        if (!record?.resumable || record.status !== 'paused' || !cp) fail(checkpointError);
        return queueCheckpoint(dialogs, cp, record);
      }
      case 'cancel': {
        const existing = records.find((item) => item.id === req.jobId);
        const job = live.get(req.jobId);
        if (existing?.resumable) {
          if (job?.checkpoint) {
            job.cancelRequested = true;
            job.pauseRequested = false;
            return cloneJob(job.view);
          }
          const cp = checkpoints.get(req.jobId);
          if (!cp || existing.status !== 'paused') fail(checkpointError);
          return queueCheckpoint(dialogs, cp, existing, true);
        }
        if (!job || !job.ready) fail('当前资源无法安全执行此操作。');
        job.controller.abort();
        if (job.view.status === 'queued') {
          update(job, { status: 'cancelled' });
          live.delete(job.view.id);
          for (const id of job.sources) {
            const count = (activity.get(id) ?? 1) - 1;
            if (count > 0) activity.set(id, count);
            else activity.delete(id);
          }
          await persist();
          pump();
        }
        return cloneJob(job.view);
      }
      default:
        break;
    }
    const ids = req.action === 'copy' || req.action === 'oss-transfer-copy' ? [req.sourceId, req.destinationSourceId] : [req.sourceId];
    const operation = withSources<FileManagerResponse>(ids, async (signal) => {
      const src = await adapter(req.sourceId);
      switch (req.action) {
        case 'oss-office-preview': {
          const canonical = trustedEntry(req.sourceId, req.entry, 'read');
          if (!src.ossOfficePreview || !ossScopes.has(req.sourceId) || !dialogs.confirmOfficePreview || !dialogs.openOfficePreview)
            return { kind: 'oss-office-preview', status: 'failed', message: 'Office 在线预览不可用。需要已配置同地域 IMM 和 HTTPS 自定义域名。' };
          if (!(await dialogs.confirmOfficePreview(req.sourceId, canonical))) return { kind: 'oss-office-preview', status: 'cancelled', message: '未发起 Office 预览。' };
          try {
            const preview = await src.ossOfficePreview(trustedEntry(req.sourceId, req.entry, 'read'), signal);
            throwIfAborted(signal);
            const result = await dialogs.openOfficePreview(req.sourceId, preview, signal);
            return { kind: 'oss-office-preview', status: result.status, message: result.message };
          } catch {
            return { kind: 'oss-office-preview', status: 'failed', message: '无法核验 Office 预览条件。请检查同地域 IMM 绑定、HTTPS 自定义域名和权限。' };
          }
        }
        case 'oss-versions': {
          const op = req.operation,
            session = await versionAccess(req.sourceId, src, op.location, signal);
          if (op.kind === 'list') {
            const page = await session.page(op.location.path, op.cursor ?? undefined, currentTransferSettings().objectsPerPage);
            const status = await session.status().catch(() => null);
            const pending = await session.pending(op.location.path);
            return { kind: 'oss-version-page', ...page, ...(pending ? { pending } : {}), versioning: status === 'Enabled' ? 'enabled' : status === 'Suspended' ? 'suspended' : status === 'Disabled' ? 'disabled' : 'unknown' };
          }
          if (op.kind === 'prepare') return { kind: 'oss-version-prepare', ...(await session.prepare(op.location.path, op.versionId, op.operation, randomUUID())) };
          if (op.kind === 'execute') {
            try {
              const result = await runVersionWrite(req.sourceId, op.location, () => session.execute(op.token, true, undefined, op.location.path));
              issued.get(req.sourceId)?.delete(keyFor(op.location));
              ossScopes.get(req.sourceId)?.versions.delete(keyFor(op.location));
              return {
                kind: 'oss-version-result',
                status: 'completed',
                message: result.result === 'new-version' ? (result.current ? '已核验新版本，旧版本保留。' : '已核验新版本及旧版本；当前版本已由其他写入改变。') : '已核验指定版本不再存在。',
                versionId: result.versionId,
                current: result.current,
              };
            } catch (error) {
              return versionFailure(error);
            }
          }
          const found = await session.find(op.location.path, op.versionId);
          if (!found || found.kind !== 'object' || !found.etag || found.size === undefined) fail(changedError);
          if (op.kind === 'info') {
            const facts = await session.inspect(op.location.path, op.versionId);
            return { kind: 'oss-version-info', entry: found, headers: facts.metadata, acl: facts.acl };
          }
          // 独立非 null 历史版本可以复用耐久 Range 检查点；始终携带该版本 ID，绝不取当前对象。
          if (found.versionId !== 'null' && src.ossTransfer) {
            if (op.location.path.endsWith('/') || !Number.isSafeInteger(found.size) || found.size < 0 || !/^"?(?:[a-fA-F0-9]{16,128}(?:-\d{1,12})?)"?$/u.test(found.etag)) fail(changedError);
            const name = op.location.path.split('/').at(-1)!.replace(/[\\/]/g, '_').slice(0, 255) || 'download';
            const selected = await dialogs.chooseDownload(name);
            if (!selected) return null;
            // 冷启动由既有绑定和实际 Range 的 versionId/ETag/Content-Range 回执重新核验。
            const entry: FileManagerEntry = {
              name,
              kind: 'file',
              location: { ...op.location },
              size: found.size,
              modifiedAt: found.modifiedAt,
              identity: found.etag,
              versionId: found.versionId,
              canRead: true,
              canCopy: false,
              canRename: false,
              canDelete: false,
            };
            const settings = currentTransferSettings();
            return queueCheckpoint(
              dialogs,
              await planOssDownload([{ entry, relative: name, historicalVersionId: found.versionId }], selected, false, await currentCheckpointBinding(req.sourceId), settings.partSizeMiB, settings.downloadPartConcurrency),
            );
          }
          // null 版本在暂停启用的桶中并非不可变；保留原单次有界精确读，不将其授权为可冷启动的历史读。
          if (!src.ossVersionRead || found.size > maxTransfer) fail('文件大小超过传输限制。');
          const selected = await dialogs.chooseDownload(op.location.path.split('/').at(-1)!.replace(/[\\/]/g, '_').slice(0, 255) || 'download');
          if (!selected) return null;
          const target = await downloadTarget(selected);
          const expected = found.size,
            etag = found.etag,
            versionId = found.versionId;
          return enqueue({
            sourceId: req.sourceId,
            direction: 'download',
            title: op.location.path.split('/').at(-1)!,
            total: expected,
            sources: ids,
            work: async (job) => {
              const jobSignal = job.controller.signal;
              const bound = await versionAccess(req.sourceId, src, op.location, jobSignal),
                current = await bound.find(op.location.path, versionId);
              if (!current || current.etag !== etag || current.size !== expected || current.kind !== 'object') fail(changedError);
              await verifyDestination(target);
              await absent(target.path);
              const temporary = join(target.parent, '.astra-download-' + randomUUID());
              let owned: BigIntStats | undefined, handle: FileHandle | undefined, stream: Readable | undefined, rawStream: Readable | undefined;
              try {
                const read = await src.ossVersionRead!(op.location, versionId, etag, expected, jobSignal);
                rawStream = read.stream;
                if (read.size !== expected) fail(changedError);
                stream = counted(job, read.stream, expected);
                handle = await open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollow, 0o600);
                owned = await handle.stat({ bigint: true });
                for await (const bytes of stream) {
                  throwIfAborted(jobSignal);
                  let offset = 0;
                  while (offset < bytes.length) {
                    const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset);
                    if (!bytesWritten) fail(genericError);
                    offset += bytesWritten;
                  }
                }
                await handle.sync();
                const actual = await handle.stat({ bigint: true });
                if (!ordinary(actual) || !sameObject(actual, owned) || actual.size !== BigInt(expected)) fail(changedError);
                await handle.close();
                handle = undefined;
                await verifyDestination(target);
                throwIfAborted(jobSignal);
                const atPath = await lstat(temporary, { bigint: true });
                if (!ordinary(atPath) || !sameObject(atPath, actual)) fail(changedError);
                await link(temporary, target.path);
                job.published = true;
              } finally {
                stream?.destroy();
                rawStream?.destroy();
                await handle?.close().catch(() => {});
                await unlinkOwned(temporary, owned);
              }
            },
          });
        }
        case 'oss-text-save-version': {
          const version = versionText.get(req.editId);
          if (!version || version.expires < Date.now()) fail(ossTextEditExpired);
          const previous = ossText.readBinding(req.editId, req.sourceId);
          const loc = { container: previous.container, path: previous.path };
          const original = issued.get(req.sourceId)?.get(keyFor(loc));
          if (!original || original.kind !== 'file' || !original.identity) fail(ossTextEditExpired);
          const binding = await textBinding(req.sourceId, original),
            claim = ossText.claim(req.editId, binding, req.text);
          let attempted = false;
          try {
            const session = await versionAccess(req.sourceId, src, loc, signal);
            ossText.verifyOriginal(claim, await session.download(loc.path, version.versionId));
            const plan = await session.prepare(loc.path, version.versionId, 'save-text', randomUUID());
            attempted = true;
            const result = await runVersionWrite(req.sourceId, loc, () => session.execute(plan.token, true, claim.bytes, loc.path));
            issued.get(req.sourceId)?.delete(keyFor(loc));
            ossScopes.get(req.sourceId)?.versions.delete(keyFor(loc));
            const entry: FileManagerEntry = { ...original, versionId: result.versionId, identity: null, size: claim.bytes.length };
            return { kind: 'oss-text-save', status: 'completed', message: result.current ? '已核验新的文本版本，旧版本保留。' : '已核验新版本；当前版本已因远端并发变化。', entry };
          } catch (error) {
            const failure = versionFailure(error);
            return { kind: 'oss-text-save', status: failure.kind === 'oss-version-result' ? failure.status : 'failed', message: failure.kind === 'oss-version-result' ? failure.message : '无法保存版本。' };
          } finally {
            ossText.finish(claim, attempted ? 'write-attempted' : 'not-sent');
            if (attempted) versionText.delete(req.editId);
          }
        }
        case 'oss-text-open': {
          if (!src.ossWriteText || !ossScopes.has(req.sourceId)) fail(ossTextEditUnavailable);
          const canonical = trustedEntry(req.sourceId, req.entry, 'read');
          const binding = await textBinding(req.sourceId, canonical);
          let bytes: Uint8Array | undefined, versionId: string | undefined;
          if (src.ossVersions && src.manage)
            try {
              const info = await src.manage({ kind: 'object-info', entry: canonical }, signal);
              if (info.kind === 'object-info' && info.versionId && info.entry.identity === canonical.identity) {
                const session = await versionAccess(req.sourceId, src, canonical.location, signal);
                await session.prepare(canonical.location.path, info.versionId, 'save-text', randomUUID());
                bytes = await session.download(canonical.location.path, info.versionId);
                versionId = info.versionId;
              }
            } catch {
              /* 原位条件不可核验，保留原来的安全另存方式。 */
            }
          const draft = ossText.open(binding, bytes ?? (await readEditable(src, canonical, signal)));
          for (const [id, current] of versionText) if (current.expires < Date.now()) versionText.delete(id);
          if (versionId && versionText.size < 32) versionText.set(draft.editId, { versionId, expires: Date.now() + 10 * 60_000 });
          return { kind: 'oss-text-open', ...draft, canOverwrite: versionText.has(draft.editId) };
        }
        case 'oss-text-save-as': {
          if (!src.ossWriteText || !ossScopes.has(req.sourceId)) fail(ossTextEditUnavailable);
          const previous = ossText.readBinding(req.editId, req.sourceId);
          const original = issued.get(req.sourceId)?.get(keyFor({ container: previous.container, path: previous.path }));
          if (!original || !original.canRead || original.kind !== 'file') fail(ossTextEditExpired);
          const binding = await textBinding(req.sourceId, original);
          const dest = src.child(req.destination, req.name, 'file');
          if (keyFor(dest) === keyFor(original.location)) fail(ossTextEditUnavailable);
          await assertVersionWriteClear(req.sourceId, dest);
          if (!src.ossTransfer) fail(ossTextEditUnavailable);
          const check = await reviewNewOssWrite(src.ossTransfer, dest, signal, createWriteReview(dialogs.askWrite));
          const claim = ossText.claim(req.editId, binding, req.text);
          let attempted = false;
          try {
            ossText.verifyOriginal(claim, await readEditable(src, original, signal));
            throwIfAborted(signal);
            attempted = true;
            const saved = await mutationGuard.adapter(req.sourceId, src).ossWriteText!(original, dest, claim.bytes, signal, check);
            if (saved.kind !== 'oss-text-save') fail(genericError);
            if (saved.status === 'completed' && saved.entry) remember(req.sourceId, [saved.entry]);
            return saved;
          } finally {
            ossText.finish(claim, attempted ? 'write-attempted' : 'not-sent');
          }
        }
        case 'oss-restore-batch': {
          if (!src.manage || !ossScopes.has(req.sourceId)) fail(ossRestoreInvalid);
          const canonical = req.entries.map((item) => trustedEntry(req.sourceId, item, 'oss'));
          const keys = new Set<string>();
          for (const item of canonical) {
            const key = keyFor(item.location);
            if (keys.has(key) || item.kind !== 'file') fail(ossRestoreInvalid);
            keys.add(key);
            const info = await manageOss(req.sourceId, src, { kind: 'object-info', entry: item }, signal);
            if (info.kind !== 'object-info') fail(ossRestoreInvalid);
            restoreParameters(info.storageClass, req.days, req.priority);
          }
          const items: OssRestoreBatchResult['items'] = [];
          for (const item of canonical) {
            if (signal.aborted) {
              items.push({ entry: item, status: 'skipped', message: '操作已取消，未提交。' });
              continue;
            }
            try {
              const result = await manageOss(req.sourceId, src, { kind: 'restore', entry: item, days: req.days, priority: req.priority, confirmed: true }, signal);
              if (result.kind !== 'mutation' || result.operation !== 'restore') fail(ossRestoreInvalid);
              items.push({ entry: item, status: result.status, message: result.message });
            } catch (e) {
              items.push({ entry: item, status: 'unknown', message: safeError(e) });
            }
          }
          return { kind: 'oss-restore-batch', items };
        }

        case 'oss-transfer-copy': {
          if (!src.ossTransfer?.stat) fail(checkpointError);
          const dst = await adapter(req.destinationSourceId);
          if (currentBrowseScope(req.sourceId) !== req.browseScope || currentBrowseScope(req.destinationSourceId) !== req.destinationBrowseScope) fail(changedError);
          if (!dst.ossTransfer?.stat) fail(checkpointError);
          if (req.destinationSourceId === req.sourceId) {
            const targetRegion = dst.ossTransfer.bucketRegion(req.destination.container);
            for (const bucket of new Set(req.entries.map((entry) => entry.location.container))) {
              if (targetRegion === src.ossTransfer.bucketRegion(bucket)) fail(checkpointError);
            }
          }
          const context = await ossBatchContext(req.sourceId, src);
          const inputs = await enumerateOssDownload(context, req.entries, signal);
          if (req.name !== undefined && (inputs.length !== 1 || req.entries[0]?.kind !== 'file')) fail(checkpointError);
          const verified = [];
          for (const item of inputs) {
            const actual = await src.ossTransfer.stat(item.entry.location, signal);
            if (actual.identity !== item.entry.identity || actual.size !== item.entry.size) fail(changedError);
            const attributeDigest = req.move ? await src.ossTransfer.attributeDigest?.(actual, signal) : undefined;
            if (req.move && !attributeDigest) fail('OSS 对象属性无法完整核验，不能移动源对象。');
            verified.push({ entry: actual, relative: req.name ?? item.relative, attributeDigest });
          }
          const cp = planOssCopy(verified, req.destination, await currentCheckpointBinding(req.sourceId), await currentCheckpointBinding(req.destinationSourceId), req.move, currentTransferSettings().partSizeMiB);
          await verifyCheckpointScope(cp, src, signal);
          await assertVersionWriteClear(
            req.destinationSourceId,
            cp.items.map((item) => item.view.location),
          );
          return queueCheckpoint(dialogs, cp);
        }
        case 'oss-upload': {
          if (!src.ossTransfer) fail(checkpointError);
          if (currentBrowseScope(req.sourceId) !== req.browseScope || !browsed.get(req.sourceId)?.has(keyFor(req.location))) fail(changedError);
          const scope = ossScopes.get(req.sourceId);
          if (!scope || (scope.fixedBucket ? req.location.container !== scope.fixedBucket : !scope.buckets.has(req.location.container)) || (scope.prefix && !req.location.path.startsWith(scope.prefix))) fail(checkpointError);
          const paths =
            req.selection === 'drop'
              ? ((await dialogs.confirmDroppedFiles?.(req.location)) ?? fail())
              : req.selection === 'directory'
                ? [await dialogs.chooseUploadDirectory?.()].filter((path): path is string => Boolean(path))
                : await dialogs.chooseUploadFiles();
          if (!paths.length) return null;
          const cp = await planOssUpload(paths, req.selection === 'drop' ? 'drop' : req.selection === 'directory', req.location, await currentCheckpointBinding(req.sourceId), currentTransferSettings().partSizeMiB);
          await assertVersionWriteClear(
            req.sourceId,
            cp.items.map((item) => item.view.location),
          );
          return queueCheckpoint(dialogs, cp);
        }
        case 'oss-download': {
          if (!src.ossTransfer) fail(checkpointError);
          const context = await ossBatchContext(req.sourceId, src);
          const input = await enumerateOssDownload(context, req.entries, signal);
          if (req.selection === 'file' && (input.length !== 1 || req.entries[0]?.kind !== 'file')) fail(checkpointError);
          const selected = req.selection === 'directory' ? await dialogs.chooseDownloadDirectory?.() : await dialogs.chooseDownload(input[0]!.entry.name.split('/').at(-1) ?? 'download');
          if (!selected) return null;
          return queueCheckpoint(
            dialogs,
            await planOssDownload(input, selected, req.selection === 'directory', await currentCheckpointBinding(req.sourceId), currentTransferSettings().partSizeMiB, currentTransferSettings().downloadPartConcurrency),
          );
        }
        case 'oss-grant': {
          const scope = ossScopes.get(req.sourceId),
            profile = await store.get(req.sourceId);
          if (!scope || !profile.oss || !src.ossTransfer || profile.source.id !== req.sourceId) fail(changedError);
          // 只为列表签发的单个目录授权，禁止将缺失、空白或不匹配的目录回退为桶根。
          if (profile.oss.stsToken || currentBrowseScope(req.sourceId) !== req.browseScope) fail(changedError);
          const directory = trustedEntry(req.sourceId, req.directory, 'oss-batch');
          const { container: bucket, path } = directory.location;
          if (directory.kind !== 'directory' || !path.endsWith('/') || (scope.fixedBucket ? scope.fixedBucket !== bucket : !scope.buckets.has(bucket))) fail(changedError);
          const region = src.ossTransfer.bucketRegion(bucket);
          return (options.createGrant ?? createOssAuthorizationCode)({ ...profile.oss, region }, { roleArn: req.roleArn, ttlSeconds: req.ttlSeconds, permission: req.permission, location: directory.location }, signal);
        }
        case 'oss-batch': {
          if (req.expectedBrowseScope && req.expectedBrowseScope !== currentBrowseScope(req.sourceId)) fail(changedError);
          const operation = req.operation;
          if (operation.kind === 'status' || operation.kind === 'cancel') return fail();
          const context = await ossBatchContext(req.sourceId, src, dialogs.askWrite);
          if (operation.kind === 'plan') return ossBatch.prepare(req.sourceId, operation, context, signal);
          if (operation.kind === 'execute') return ossBatch.execute(req.sourceId, operation, context, signal);
          return ossBatch.confirmMoveDelete(req.sourceId, operation, context, signal);
        }
        case 'oss-manage':
          if (req.expectedBrowseScope && currentBrowseScope(req.sourceId) !== req.expectedBrowseScope) fail(changedError);
          return manageOss(req.sourceId, src, req.operation, signal, dialogs.askWrite);
        case 'set-oss-home': {
          if (!ossScopes.has(req.sourceId) || currentBrowseScope(req.sourceId) !== req.browseScope || (req.location && !browsed.get(req.sourceId)?.has(keyFor(req.location)))) fail(changedError);
          return store.setOssHome(req.sourceId, req.browseScope, req.location);
        }
        case 'toggle-favorite': {
          if (currentBrowseScope(req.sourceId) !== req.browseScope || (req.favorite && !browsed.get(req.sourceId)?.has(keyFor(req.location)))) fail(changedError);
          return store.toggleFavorite({ sourceId: req.sourceId, location: req.location, browseScope: req.browseScope }, req.favorite);
        }
        case 'list': {
          const scope = currentBrowseScope(req.sourceId);
          if (req.expectedBrowseScope && scope !== req.expectedBrowseScope) fail(changedError);
          const ossScope = ossScopes.get(req.sourceId);
          if (req.expectedBrowseScope && ossScope && !ossScope.fixedBucket && req.location.container && !ossScope.buckets.has(req.location.container)) {
            // 恢复收藏时必须经真实 Bucket 列表重新确认地域和权限，不能信任旧缓存的路由。
            let cursor: string | null = null;
            for (let pages = 0; pages < 100; pages++) {
              const page = await src.list({ container: '', path: '' }, cursor, signal);
              remember(req.sourceId, page.entries);
              if (ossScope.buckets.has(req.location.container)) break;
              if (!page.nextCursor || page.nextCursor === cursor) fail(changedError);
              cursor = page.nextCursor;
            }
            if (!ossScope.buckets.has(req.location.container)) fail(changedError);
          }
          const result = await src.list(req.location, req.cursor ?? null, signal);
          remember(req.sourceId, result.entries);
          const cache = browsed.get(req.sourceId) ?? new Set<string>();
          cache.add(keyFor(req.location));
          browsed.set(req.sourceId, cache);
          while (cache.size > 1000) cache.delete(cache.values().next().value!);
          return { ...result, browseScope: scope };
        }
        case 'preview': {
          const scope = currentBrowseScope(req.sourceId);
          if (req.expectedBrowseScope && req.expectedBrowseScope !== scope) fail(changedError);
          const item = trustedEntry(req.sourceId, req.entry, 'read');
          const id = ownerId + ':' + (req.requestId ?? randomUUID());
          if (previews.size >= 2 || previews.has(id)) return { kind: 'unavailable', reason: '预览繁忙，请稍后重试。' };
          const controller = new AbortController();
          previews.set(id, controller);
          const combined = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(30_000)]);
          try {
            const result = await boundedMediaPreview(src, item, combined, req.mode === 'thumbnail');
            const value = result ?? (req.mode === 'thumbnail' ? { kind: 'unavailable' as const, reason: '该图片不支持缩略图。' } : await preview(src, item, combined));
            const profile = await store.get(req.sourceId);
            if (combined.aborted || browseScopeFor(req.sourceId, JSON.stringify([profile.configRevision, profile.credentialEpoch])) !== scope) fail(changedError);
            return value;
          } finally {
            previews.delete(id);
          }
        }
        case 'mkdir': {
          const guarded = mutationGuard.adapter(req.sourceId, src);
          if (guarded.ossTransfer) {
            const target = guarded.child(req.location, req.name, 'directory');
            const check = await reviewOssWrite(guarded.ossTransfer, target, signal, createWriteReview(dialogs.askWrite), false);
            if (!check) fail('同名文件或目录已存在，未覆盖。');
            await guarded.write(target, { stream: Readable.from([]), size: 0, signal, ossCheck: check });
          } else await guarded.mkdir(req.location, req.name, signal);
          return { ok: true };
        }
        case 'rename':
          await src.rename(trustedEntry(req.sourceId, req.entry, 'rename'), req.name, signal);
          issued.get(req.sourceId)?.delete(keyFor(req.entry.location));
          return { ok: true };
        case 'delete':
          await src.remove(trustedEntry(req.sourceId, req.entry, 'delete'), signal);
          issued.get(req.sourceId)?.delete(keyFor(req.entry.location));
          return { ok: true };
        case 'upload': {
          const paths = await dialogs.chooseUploadFiles();
          if (!paths.length) return null;
          if (paths.length > maxFileCount) fail('文件大小超过传输限制。');
          const files = await Promise.all(paths.map(selectedFile));
          const total = files.reduce((sum, file) => sum + file.size, 0);
          if (total > maxTransfer) fail('文件大小超过传输限制。');
          if (new Set(files.map((file) => file.name.toLowerCase())).size !== files.length) fail('选中的文件名称重复，请分别上传。');
          const targets = files.map((file) => src.child(req.location, file.name, 'file'));
          return enqueue({
            sourceId: req.sourceId,
            direction: 'upload',
            title: files.length === 1 ? files[0]!.name : `${files.length} 个文件`,
            total,
            sources: ids,
            work: async (job) => {
              for (let index = 0; index < files.length; index++) {
                throwIfAborted(job.controller.signal);
                const file = files[index]!,
                  handle = await open(file.path, constants.O_RDONLY | noFollow);
                let stream: Readable | undefined;
                try {
                  await verifySelected(file, handle);
                  stream = counted(job, selectedStream(file, handle, job.controller.signal), file.size);
                  job.writing = true;
                  await mutationGuard.adapter(req.sourceId, src).write(targets[index]!, { stream, size: file.size, signal: job.controller.signal });
                  job.published = true;
                  if (job.view.transferred !== files.slice(0, index + 1).reduce((sum, entry) => sum + entry.size, 0)) fail('文件传输长度发生变化，请核对来源。');
                  await verifySelected(file, handle);
                } finally {
                  stream?.destroy();
                  await handle.close();
                }
              }
            },
          });
        }
        case 'download': {
          const item = trustedEntry(req.sourceId, req.entry, 'read');
          const selected = await dialogs.chooseDownload(
            Array.from(item.name, (character) => {
              const code = character.charCodeAt(0);
              return code < 32 || code === 127 || '\\/'.includes(character) ? '_' : character;
            })
              .join('')
              .slice(0, 255) || 'download',
          );
          if (!selected) return null;
          const target = await downloadTarget(selected);
          if (item.size !== null && item.size > maxTransfer) fail('文件大小超过传输限制。');
          return enqueue({
            sourceId: req.sourceId,
            direction: 'download',
            title: item.name,
            total: item.size,
            sources: ids,
            work: async (job) => {
              const jobSignal = job.controller.signal;
              await verifyDestination(target);
              await absent(target.path);
              const temporary = join(target.parent, '.astra-download-' + randomUUID());
              let owned: BigIntStats | undefined, handle: FileHandle | undefined, stream: Readable | undefined, rawStream: Readable | undefined;
              try {
                const read = await src.read(item, jobSignal);
                rawStream = read.stream;
                const expected = read.size ?? item.size;
                if (expected !== null && expected > maxTransfer) {
                  read.stream.destroy();
                  fail('文件大小超过传输限制。');
                }
                if (item.size !== null && read.size !== null && item.size !== read.size) {
                  read.stream.destroy();
                  fail(changedError);
                }
                update(job, { total: expected });
                stream = counted(job, read.stream, expected);
                handle = await open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollow, 0o600);
                owned = await handle.stat({ bigint: true });
                for await (const bytes of stream) {
                  throwIfAborted(jobSignal);
                  let offset = 0;
                  while (offset < bytes.length) {
                    const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset);
                    if (!bytesWritten) fail(genericError);
                    offset += bytesWritten;
                  }
                }
                await handle.sync();
                const actual = await handle.stat({ bigint: true });
                if (!ordinary(actual) || !sameObject(actual, owned) || actual.size !== BigInt(job.view.transferred)) fail(changedError);
                await handle.close();
                handle = undefined;
                await verifyDestination(target);
                throwIfAborted(jobSignal);
                const atPath = await lstat(temporary, { bigint: true });
                if (!ordinary(atPath) || !sameObject(atPath, actual)) fail(changedError);
                await link(temporary, target.path);
                job.published = true;
              } finally {
                stream?.destroy();
                rawStream?.destroy();
                await handle?.close().catch(() => {});
                await unlinkOwned(temporary, owned);
              }
            },
          });
        }
        case 'copy': {
          const item = trustedEntry(req.sourceId, req.entry, 'copy');
          const dest = await adapter(req.destinationSourceId);
          if (item.size === null || (item.size > maxTransfer && !(src.ossTransfer && dest.ossTransfer))) fail('文件大小超过传输限制。');
          if (src.ossTransfer && dest.ossTransfer && req.sourceId !== req.destinationSourceId) fail(checkpointError);
          const target = dest.child(req.destination, req.name, 'file');
          if (src.ossTransfer && dest.ossTransfer && keyFor(item.location) === keyFor(target)) fail('同名文件或目录已存在，未覆盖。');
          const check = dest.ossTransfer ? await reviewOssWrite(dest.ossTransfer, target, signal, createWriteReview(dialogs.askWrite), true, new Set([item.location.path])) : undefined;
          if (check === null) return null;
          return enqueue({
            sourceId: req.sourceId,
            direction: 'copy',
            title: item.name,
            total: item.size,
            sources: ids,
            work: async (job) => {
              if (src.ossTransfer && check) {
                const result = await mutationGuard.adapter(req.sourceId, src).manage!({ kind: 'copy', entry: item, destination: check.location, confirmed: true }, job.controller.signal, { write: check });
                if (result.kind !== 'mutation' || result.status !== 'completed') {
                  job.writing = result.kind !== 'mutation' || result.status === 'unknown';
                  fail(job.writing ? uncertainError : genericError);
                }
                job.published = true;
                if (result.copiedEntry) remember(req.sourceId, [result.copiedEntry]);
                progress(job, item.size!);
                return;
              }
              const read = await src.read(item, job.controller.signal);
              if (read.size !== null && read.size !== item.size) {
                read.stream.destroy();
                fail(changedError);
              }
              const stream = counted(job, read.stream, item.size);
              try {
                job.writing = true;
                await mutationGuard.adapter(req.destinationSourceId, dest).write(check?.location ?? target, { stream, size: item.size!, signal: job.controller.signal, ossCheck: check });
                job.published = true;
                if (job.view.transferred !== item.size) fail('文件传输长度发生变化，请核对来源。');
              } finally {
                stream.destroy();
                read.stream.destroy();
              }
            },
          });
        }
        default:
          return fail();
      }
    });
    // 浏览只能返回固定分类。不要将 SDK 错误、签名头或原始响应带入 IPC，也不能把写入失败当成可重试的读取。
    if (req.action === 'list' || (req.action === 'oss-manage' && ['search', 'bucket-info', 'object-info', 'multipart-list', 'share-domains'].includes(req.operation.kind))) {
      return operation.catch((error: unknown): FileManagerResponse => {
        if (error instanceof OssConnectionFailure) return { kind: 'browse-failure', code: error.diagnostic };
        if (error instanceof Error && error.message === changedError) return { kind: 'browse-failure', code: 'location_changed' };
        if (error instanceof Error && error.message === ossPageScopeChanged) return { kind: 'browse-failure', code: 'page_changed' };
        const code = connectionConfigCode(error);
        if (code === 'sts' || code === 'storage' || code === 'credentials') return { kind: 'browse-failure', code };
        throw error;
      });
    }
    if (req.action === 'oss-upload' || req.action === 'oss-download' || req.action === 'oss-transfer-copy' || (req.action === 'oss-batch' && req.operation.kind === 'plan')) {
      return operation.catch((error: unknown): FileManagerResponse => {
        const code = planErrors.get(safeError(error));
        if (code) return { kind: 'oss-plan-failure', code };
        throw error;
      });
    }
    return operation;
  }
  return {
    async request(raw: unknown, dialogs: FileManagerDialogs, ownerId = 'fixture'): Promise<FileManagerResponse> {
      try {
        return await perform(raw, dialogs, ownerId);
      } catch (error) {
        throw new Error(safeError(error));
      }
    },
    cancelPreviews(ownerId: string) {
      testingConnections.get(ownerId)?.abort();
      for (const [key, controller] of previews) if (key.startsWith(ownerId + ':')) controller.abort();
    },
    async close() {
      for (const controller of testingConnections.values()) controller.abort();
      for (const controller of previews.values()) controller.abort();
      if (closing) return;
      closing = true;
      try {
        await initialized;
      } catch {
        return;
      }
      await historyMutation?.catch(() => {});
      await settingsMutation?.catch(() => {});
      for (const controller of controllers) controller.abort();
      for (const job of live.values()) {
        if (job.checkpoint) {
          job.pauseRequested = true;
          if (job.view.status === 'queued') update(job, { status: 'paused' });
          continue;
        }
        job.controller.abort();
        if (job.view.status === 'queued' || job.view.status === 'running') update(job, { status: 'interrupted', error: uncertainError });
      }
      if (!persistenceFailed || live.size) await persist().catch(() => {});
      await Promise.race([Promise.allSettled([...active]), new Promise<void>((resolve) => setTimeout(resolve, 5000))]);
      for (const job of live.values())
        if (job.checkpoint && ['running', 'pausing'].includes(job.view.status)) {
          job.controller.abort();
          update(job, { status: 'interrupted', error: checkpointUnknown });
        }
      if (live.size) await persist().catch(() => {});
      await serial;
    },
  };
}
