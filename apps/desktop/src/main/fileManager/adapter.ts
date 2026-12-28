import type { OssWriteCheck, OssMutationReview } from './ossWriteReview.js';
import type { OssConnectionCode } from '@astra/shared';
import type { OssVersionSession, OssVersionScope, OssVersionWriteFence } from './ossVersions.js';
import type { Readable } from 'node:stream';
import type { FileManagerEntry, FileManagerListing, FileManagerLocation, OssManagementRequest, OssManagementResponse, OssTransferSettings, OssTextSave } from '@astra/shared';

export interface FileManagerStream {
  stream: Readable;
  size: number | null;
  contentType?: string;
}
export interface FileManagerWriteInput {
  ossCheck?: OssWriteCheck;
  stream: Readable;
  size: number;
  /** 本机选择文件或已经授权的适配器读流。不得使用渲染端提供的本机路径。 */
  signal: AbortSignal;
}
/** 仅供主进程持久传输任务，禁止直接暴露 IPC。Range 的 end 含边界。 */
export interface OssPart {
  number: number;
  etag: string;
  size: number;
}
export interface OssTransferPort {
  attributeDigest?(entry: FileManagerEntry, signal: AbortSignal): Promise<string>;
  stat?(location: FileManagerLocation, signal: AbortSignal): Promise<FileManagerEntry>;
  bucketRegion(bucket: string): string;
  bucketState(bucket: string, signal: AbortSignal): Promise<{ region: string; versioning: import('@astra/shared').OssVersioning }>;
  inspectWrite(location: FileManagerLocation, signal: AbortSignal): Promise<OssWriteCheck>;
  beginUpload(location: FileManagerLocation, signal: AbortSignal, check: OssWriteCheck): Promise<string>;
  uploadPart(location: FileManagerLocation, uploadId: string, partNo: number, bytes: Buffer | Readable, size: number, signal: AbortSignal): Promise<OssPart>;
  listParts(location: FileManagerLocation, uploadId: string, cursor: number | null, signal: AbortSignal): Promise<{ parts: OssPart[]; nextCursor: number | null }>;
  completeUpload(location: FileManagerLocation, uploadId: string, parts: OssPart[], signal: AbortSignal, check: OssWriteCheck): Promise<{ entry: FileManagerEntry }>;
  abortUpload(location: FileManagerLocation, uploadId: string, signal: AbortSignal): Promise<void>;
  readRange(entry: FileManagerEntry, start: number, end: number, signal: AbortSignal): Promise<FileManagerStream>;
}
export interface FileManagerAdapter {
  /** 主进程为单次操作固定传输设置；保留同一已授权连接身份。 */
  withOssSettings?(settings: Pick<OssTransferSettings, 'objectsPerPage' | 'requestTimeoutSeconds'>): FileManagerAdapter;
  ossTransfer?: OssTransferPort;
  testOssConnection?(signal: AbortSignal): Promise<OssConnectionCode>;
  /** 主进程专用：签名地址不得经 IPC 返回。 */
  ossOfficePreview?(entry: FileManagerEntry, signal: AbortSignal): Promise<{ url: string; region: string; identity: string }>;
  /** 仅主进程已确认的文本另存，禁止覆盖原对象。 */
  ossWriteText?(entry: FileManagerEntry, destination: FileManagerLocation, bytes: Buffer, signal: AbortSignal, check: OssWriteCheck): Promise<OssTextSave>;
  ossVersions?(location: FileManagerLocation, scope: OssVersionScope, fence: OssVersionWriteFence, secret: Buffer, assertCurrent: (scope: OssVersionScope) => Promise<void>, signal: AbortSignal): OssVersionSession;
  ossVersionRead?(location: FileManagerLocation, versionId: string, etag: string, size: number, signal: AbortSignal): Promise<FileManagerStream>;
  manage?(request: OssManagementRequest, signal: AbortSignal, review?: OssMutationReview): Promise<OssManagementResponse>;
  list(location: FileManagerLocation, cursor: string | null, signal: AbortSignal): Promise<FileManagerListing>;
  child(parent: FileManagerLocation, name: string, kind: 'file' | 'directory'): FileManagerLocation;
  read(entry: FileManagerEntry, signal: AbortSignal): Promise<FileManagerStream>;
  /** 默认排他创建。OSS 仅允许主进程明确复核的指定目标执行替换。 */
  write(location: FileManagerLocation, input: FileManagerWriteInput): Promise<void>;
  mkdir(parent: FileManagerLocation, name: string, signal: AbortSignal): Promise<void>;
  /** 不可覆盖目标，源版本不匹配则拒绝。 */
  rename(entry: FileManagerEntry, name: string, signal: AbortSignal): Promise<void>;
  /** 只有 canDelete 且用户确认的具体对象。不可隐藏递归删除。 */
  remove(entry: FileManagerEntry, signal: AbortSignal): Promise<void>;
}
export const emptyLocation: FileManagerLocation = { container: '', path: '' };
/** 用户创建/重命名的新名称为单个路径段，已有 OSS 对象 key 另由 OSS 适配器处理。 */
export function validateResourceName(name: unknown): string {
  if (typeof name !== 'string' || !name.trim() || name === '.' || name === '..' || name.length > 255 || /[\\/]/u.test(name) || Array.from(name).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127))
    throw new Error('资源名称无效：请输入单一文件或目录名称。');
  return name;
}
export function validateLocation(value: unknown): FileManagerLocation {
  if (!value || typeof value !== 'object') throw new Error('资源位置无效。');
  const location = value as Record<string, unknown>;
  if (typeof location.container !== 'string' || typeof location.path !== 'string' || location.container.length > 255 || location.path.length > 4096 || (location.container + location.path).includes(String.fromCharCode(0)))
    throw new Error('资源位置无效。');
  return { container: location.container, path: location.path };
}
export function requireIdentity(actual: string | null, expected: string | null): void {
  if (!actual || !expected || actual !== expected) throw new Error('文件已变化或无法核验版本，请刷新后重试。');
}
export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new Error('操作已取消。');
}
