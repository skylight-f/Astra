import type { FileManagerEntry, FileManagerLocation } from './fileManager.js';

/** 浏览、编辑与写入回读使用同一组允许修改的 HTTP 头。 */
export const ossEditableHeaders: readonly string[] = ['content-type', 'content-encoding', 'content-language', 'content-disposition', 'cache-control', 'expires'];
export function isOssHeaderName(name: string) {
  return ossEditableHeaders.includes(name) || /^x-oss-meta-[a-z0-9_-]{1,128}$/u.test(name);
}
export function isOssHeaderValue(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 2048 && !/[^ -~]/u.test(value);
}
export function validOssHeaderPatch(headers: Record<string, unknown>, remove: unknown = []) {
  const entries = Object.entries(headers);
  return (
    Array.isArray(remove) &&
    entries.length + remove.length <= 100 &&
    new Set(remove).size === remove.length &&
    remove.every((name) => typeof name === 'string' && name !== 'content-type' && isOssHeaderName(name) && !Object.hasOwn(headers, name)) &&
    entries.every(([name, value]) => isOssHeaderName(name) && isOssHeaderValue(value) && !!value.trim())
  );
}
export type OssRestorePriority = 'Expedited' | 'Standard' | 'Bulk';
export type OssStorageClass = 'Standard' | 'IA' | 'Archive' | 'ColdArchive' | 'DeepColdArchive';
export type OssBucketAcl = 'private' | 'public-read' | 'public-read-write';
export type OssObjectAcl = OssBucketAcl | 'default';
export type OssVersioning = 'disabled' | 'enabled' | 'suspended' | 'unknown';
export type OssManagementRequest =
  | { kind: 'bucket-info'; bucket: string }
  | { kind: 'bucket-create'; bucket: string; region: string; storageClass: OssStorageClass; acl: 'private'; confirmed: true }
  | { kind: 'bucket-delete'; bucket: string; confirmed: true }
  | { kind: 'bucket-acl'; bucket: string; acl: OssBucketAcl; confirmed: true; acceptPublicExposure?: true }
  | { kind: 'search'; location: FileManagerLocation; cursor?: string | null; delimiter?: '/' }
  | { kind: 'object-info'; entry: FileManagerEntry }
  | { kind: 'object-acl'; entry: FileManagerEntry; acl: OssObjectAcl; confirmed: true; acceptPublicExposure?: true }
  | { kind: 'copy'; entry: FileManagerEntry; destination: FileManagerLocation; confirmed: true }
  | { kind: 'delete'; entry: FileManagerEntry; confirmed: true; acceptNonAtomic: true }
  | { kind: 'hide-versioned'; entry: FileManagerEntry; confirmed: true; acceptNonAtomic: true }
  | { kind: 'delete-version'; entry: FileManagerEntry; versionId: string; confirmed: true }
  | { kind: 'metadata'; entry: FileManagerEntry; headers: Record<string, string>; removeHeaders?: string[]; storageClass?: OssStorageClass; confirmed: true; acceptNonAtomic: true }
  | { kind: 'restore'; entry: FileManagerEntry; days?: number; priority?: OssRestorePriority; confirmed: true }
  | { kind: 'symlink'; location: FileManagerLocation; target: string; confirmed: true }
  | { kind: 'share-domains'; bucket: string; entry: FileManagerEntry }
  | { kind: 'share'; entry: FileManagerEntry; persistent: boolean; expiresSeconds?: number; domain?: string }
  | { kind: 'multipart-list'; bucket: string; prefix?: string; cursor?: string | null }
  | { kind: 'multipart-abort'; bucket: string; key: string; uploadId: string; confirmed: true };

export interface OssMultipartUpload {
  key: string;
  uploadId: string;
  initiatedAt: string | null;
  storageClass: string | null;
}
export type OssManagementResponse =
  | { kind: 'bucket-info'; bucket: string; region: string; storageClass: string | null; acl: OssBucketAcl | null; versioning: OssVersioning; createdAt: string | null }
  | { kind: 'object-info'; entry: FileManagerEntry; acl: OssObjectAcl | null; versionId: string | null; storageClass: string | null; restoreStatus: string | null; crc64?: string | null; headers: Record<string, string> }
  | { kind: 'search'; entries: FileManagerEntry[]; nextCursor: string | null }
  | { kind: 'multipart-list'; uploads: OssMultipartUpload[]; nextCursor: string | null }
  | { kind: 'share-domains'; defaultDomain: string; alternatives: string[]; persistent: boolean; warning?: 'access_denied' | 'unavailable' }
  | { kind: 'share'; url: string; expiresAt: string | null; persistent: boolean }
  | { kind: 'mutation'; operation: OssManagementRequest['kind']; status: 'completed' | 'failed' | 'unknown'; message: string; destination?: FileManagerLocation; copiedEntry?: FileManagerEntry; region?: string; versionId?: string };

export interface OssTextOpen {
  kind: 'oss-text-open';
  editId: string;
  text: string;
  size: number;
  identity: string;
  encoding: 'utf-8';
  canOverwrite: boolean;
}
export interface OssTextSave {
  kind: 'oss-text-save';
  status: 'completed' | 'failed' | 'unknown';
  message: string;
  entry?: FileManagerEntry;
}
export interface OssRestoreBatchResult {
  kind: 'oss-restore-batch';
  items: Array<{ entry: FileManagerEntry; status: 'completed' | 'failed' | 'unknown' | 'skipped'; message: string }>;
}

/** 历史版本只读身份与确认的单项操作，版本 ID 不作路径或数字解释。 */
export interface OssVersionEntry {
  key: string;
  versionId: string;
  kind: 'object' | 'delete-marker';
  isLatest: boolean;
  modifiedAt: string;
  etag?: string;
  size?: number;
}
export type OssVersionAction = 'permanent-delete' | 'restore-marker' | 'restore-version';
export type OssVersionRequest =
  | { kind: 'list'; location: FileManagerLocation; cursor?: string | null }
  | { kind: 'info' | 'download'; location: FileManagerLocation; versionId: string }
  | { kind: 'prepare'; location: FileManagerLocation; versionId: string; operation: OssVersionAction }
  | { kind: 'execute'; location: FileManagerLocation; token: string; confirmed: true; acceptNonAtomic: true };
export type OssVersionResponse =
  | { kind: 'oss-version-page'; entries: OssVersionEntry[]; nextCursor: string | null; versioning: OssVersioning; pending?: { action?: string; versionId?: string; observedVersionId?: string } }
  | { kind: 'oss-version-info'; entry: OssVersionEntry; headers: Record<string, string>; acl: OssObjectAcl | null }
  | { kind: 'oss-version-prepare'; token: string; entry: OssVersionEntry }
  | { kind: 'oss-version-result'; status: 'completed' | 'failed' | 'unknown'; message: string; versionId?: string; current?: boolean };
