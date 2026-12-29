import type { OssBatchRequest, OssBatchView } from './ossBatch.js';
import type { OssManagementRequest, OssManagementResponse, OssRestorePriority, OssTextOpen, OssTextSave, OssRestoreBatchResult, OssVersionRequest, OssVersionResponse } from './ossManagement.js';

/** 文件工作台的引用只由已授权的来源和适配器位置构成，不携带认证信息或任意本机绝对文件路径。 */
export const ossTransferEntryLimit = 10_000;
export const ossBatchEntryLimit = 1_000;

export type FileManagerSourceKind = 'local' | 'webdav' | 'oss';
export type FileManagerEntryKind = 'file' | 'directory' | 'bucket' | 'link' | 'other';
export interface FileManagerLocation {
  /** 本地/WebDAV 为 ''；OSS 为 Bucket 名。 */
  container: string;
  /** 来源内路径。OSS 对象 key/prefix 保留原始字节语义，不按本地路径 normalize。 */
  path: string;
}
export type OssEndpointMode = 'public' | 'internal' | 'cname';
export type OssGrantPermission = 'read' | 'read-write' | 'read-write-delete';
export interface OssConnectionFields {
  prefix?: string;
  endpointMode?: OssEndpointMode;
  requesterPays?: boolean;
  expiresAt?: string;
  credentialKind?: 'ak' | 'sts';
}
export interface FileManagerSource extends OssConnectionFields {
  id: string;
  kind: FileManagerSourceKind;
  name: string;
  /** 本地授权目录或 WebDAV/OSS 连接描述，仅用于显示。 */
  detail: string;
  endpoint?: string;
  username?: string;
  region?: string;
  bucket?: string;
  hasCredential: boolean;
  requiresSecureReauthorization?: boolean;
  hasTrustedCertificate?: boolean;
  /** 不携带凭据的来源配置版本印记，仅用于浏览/收藏隔离。 */
  browseScope?: string;
}
export type FileManagerRemoteInput =
  | { id?: string; kind: 'webdav'; name: string; endpoint: string; username: string; password?: string; certificatePem?: string; confirmSecureCredentialMigration?: true }
  | ({
      id?: string;
      kind: 'oss';
      /** 未命名的新连接由宿主生成显示名，编辑时省略则沿用原名。 */
      name?: string;
      /** 公网列举 Bucket 时可省略，预设 Bucket 时由用户指定，授权码自带地域。 */
      region?: string;
      endpoint?: string;
      bucket?: string;
      accessKeyId?: string;
      accessKeySecret?: string;
      stsToken?: string;
      authorizationCode?: string;
      acceptRequesterPays?: true;
      confirmEndpoint?: true;
      confirmSecureCredentialMigration?: true;
    } & OssConnectionFields);

export interface FileManagerEntry {
  name: string;
  kind: FileManagerEntryKind;
  location: FileManagerLocation;
  size: number | null;
  modifiedAt: string | null;
  /** Bucket 列表返回的展示信息。实际访问地域由宿主根据服务端回执确定。 */
  region?: string;
  createdAt?: string | null;
  /** 适配器提供的稳定版本/ETag，用于确认后避免覆写已变化资源。 */
  identity: string | null;
  /** 不提供某种操作的资源（如越界链接、OSS Bucket、WebDAV 非空目录）明确展示。 */
  canRead: boolean;
  canRename: boolean;
  canDelete: boolean;
  canCopy?: boolean;
  storageClass?: string;
  versionId?: string;
}
export interface FileManagerListing {
  region?: string;
  entries: FileManagerEntry[];
  nextCursor: string | null;
  /** 当前目录可操作的能力，不虚构不支持的分页/上传。 */
  canCreateDirectory: boolean;
  canUpload: boolean;
  notice?: string;
  browseScope?: string;
}
export interface FileManagerFavorite {
  sourceId: string;
  location: FileManagerLocation;
  browseScope: string;
}
export interface FileManagerFavorites {
  kind: 'browse-favorites';
  items: FileManagerFavorite[];
  /** 每个配置和授权范围的默认打开位置，和收藏独立。 */
  homes: FileManagerFavorite[];
}
export type FileManagerPreview = { kind: 'text'; text: string; truncated: boolean } | { kind: 'image'; mime: string; base64: string } | { kind: 'binary'; mime: string; bytes: Uint8Array } | { kind: 'unavailable'; reason: string };
export type FileManagerTransferStatus = 'queued' | 'running' | 'pausing' | 'paused' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
export interface FileManagerTransferItem {
  id: string;
  name: string;
  location: FileManagerLocation;
  status: FileManagerTransferStatus;
  transferred: number;
  total: number;
  error?: string;
  skipped?: boolean;
  sourceDeletion?: 'pending' | 'deleting' | 'deleted' | 'unknown';
}
export interface FileManagerTransfer {
  id: string;
  title: string;
  sourceId: string;
  direction: 'upload' | 'download' | 'copy';
  status: FileManagerTransferStatus;
  transferred: number;
  total: number | null;
  createdAt: string;
  updatedAt: string;
  error?: string;
  resumable?: boolean;
  destinationSourceId?: string;
  moveReview?: boolean;
  /** 新建分批任务的首次回执，后续各断点单独管理。 */
  queuedIds?: string[];
  items?: FileManagerTransferItem[];
}
export interface OssTransferSettings {
  uploadConcurrency: number;
  downloadConcurrency: number;
  downloadPartConcurrency: number;
  partSizeMiB: number;
  /** 后续适配器每个新请求消费，不影响已经发行的游标。 */
  objectsPerPage: number;
  requestTimeoutSeconds: number;
}
export const defaultOssTransferSettings: Readonly<OssTransferSettings> = { uploadConcurrency: 3, downloadConcurrency: 1, downloadPartConcurrency: 2, partSizeMiB: 10, objectsPerPage: 100, requestTimeoutSeconds: 60 };
export const ossTransferLimits = { uploadConcurrency: [1, 10], downloadConcurrency: [1, 10], downloadPartConcurrency: [1, 100], partSizeMiB: [5, 100], objectsPerPage: [30, 1000], requestTimeoutSeconds: [15, 180] } as const;
export interface OssTransferSettingsView extends OssTransferSettings {
  kind: 'oss-transfer-settings';
  effective?: { maxActiveJobs: number; maxDownloadRangesPerJob: number };
}
export type OssConnectionCode =
  | 'ok'
  | 'configuration'
  | 'region'
  | 'endpoint'
  | 'bucket'
  | 'prefix'
  | 'credentials'
  | 'sts'
  | 'storage'
  | 'busy'
  | 'save_unknown'
  | 'dns'
  | 'tls'
  | 'network'
  | 'timeout'
  | 'redirect'
  | 'access_denied'
  | 'signature'
  | 'bucket_missing'
  | 'service'
  | 'unknown';
export interface OssConnectionDiagnostic {
  kind: 'oss-connection-diagnostic';
  stage: 'save' | 'test';
  code: OssConnectionCode;
  permission?: 'list-buckets' | 'list-objects';
}

export type FileManagerRequest =
  | { action: 'sources' }
  | { action: 'choose-local' }
  | { action: 'save-source'; input: FileManagerRemoteInput }
  | { action: 'test-oss-source'; input: Extract<FileManagerRemoteInput, { kind: 'oss' }>; confirmed: true }
  | { action: 'remove-source'; sourceId: string }
  | { action: 'browse-favorites' }
  | { action: 'set-oss-home'; sourceId: string; location: FileManagerLocation | null; browseScope: string }
  | { action: 'toggle-favorite'; sourceId: string; location: FileManagerLocation; browseScope: string; favorite: boolean }
  | { action: 'list'; sourceId: string; location: FileManagerLocation; cursor?: string | null; expectedBrowseScope?: string }
  | { action: 'preview'; sourceId: string; entry: FileManagerEntry; requestId?: string; mode?: 'thumbnail' | 'full'; expectedBrowseScope?: string }
  | { action: 'cancel-preview'; requestId: string }
  | { action: 'mkdir'; sourceId: string; location: FileManagerLocation; name: string }
  | { action: 'rename'; sourceId: string; entry: FileManagerEntry; name: string }
  | { action: 'delete'; sourceId: string; entry: FileManagerEntry; confirmed: true }
  | { action: 'upload'; sourceId: string; location: FileManagerLocation }
  | { action: 'download'; sourceId: string; entry: FileManagerEntry }
  | { action: 'copy'; sourceId: string; entry: FileManagerEntry; destinationSourceId: string; destination: FileManagerLocation; name: string }
  | { action: 'oss-batch'; sourceId: string; expectedBrowseScope?: string; operation: OssBatchRequest }
  | { action: 'oss-grant'; sourceId: string; roleArn: string; directory: FileManagerEntry; browseScope: string; ttlSeconds: number; permission: OssGrantPermission; confirmed: true }
  | { action: 'oss-manage'; sourceId: string; operation: OssManagementRequest; expectedBrowseScope?: string }
  | { action: 'oss-office-preview'; sourceId: string; entry: FileManagerEntry; confirmed: true; acceptCosts: true }
  | { action: 'oss-versions'; sourceId: string; operation: OssVersionRequest }
  | { action: 'oss-text-save-version'; sourceId: string; editId: string; text: string; confirmed: true; acceptNonAtomic: true }
  | { action: 'oss-text-open'; sourceId: string; entry: FileManagerEntry }
  | { action: 'oss-text-save-as'; sourceId: string; editId: string; destination: FileManagerLocation; name: string; text: string; confirmed: true }
  | { action: 'oss-restore-batch'; sourceId: string; entries: FileManagerEntry[]; days: number; priority?: OssRestorePriority; confirmed: true; acceptCosts: true }
  | {
      action: 'oss-transfer-copy';
      sourceId: string;
      browseScope: string;
      destinationBrowseScope: string;
      entries: FileManagerEntry[];
      destinationSourceId: string;
      destination: FileManagerLocation;
      name?: string;
      move: boolean;
      confirmed: true;
      acceptCosts: true;
    }
  | { action: 'oss-confirm-move-delete'; jobId: string; confirmed: true; acceptNonAtomic: true; acceptAttributeLoss: true }
  | { action: 'oss-upload'; sourceId: string; location: FileManagerLocation; selection: 'files' | 'directory' | 'drop'; browseScope: string }
  | { action: 'oss-download'; sourceId: string; entries: FileManagerEntry[]; selection: 'file' | 'directory' }
  | { action: 'pause'; jobId: string }
  | { action: 'resume'; jobId: string; confirmed: true }
  | { action: 'oss-transfer-settings' }
  | { action: 'save-oss-transfer-settings'; settings: OssTransferSettings }
  | { action: 'jobs'; summaryOnly?: true }
  | { action: 'clear-finished-jobs'; jobIds?: string[]; confirmed: true }
  | { action: 'keep-move-originals'; jobId: string; confirmed: true }
  | { action: 'reveal-oss-download'; jobId: string; itemId: string }
  | { action: 'acknowledge-interrupted-job'; jobId: string; confirmed: true }
  | { action: 'cancel'; jobId: string };

export type FileManagerResponse =
  | OssConnectionDiagnostic
  | { kind: 'browse-failure'; code: OssConnectionCode | 'location_changed' | 'page_changed' }
  | { kind: 'oss-plan-failure'; code: 'cancelled' | 'transfer_limit' | 'batch_limit' | 'queue_full' | 'name_conflict' | 'changed' | 'busy' | 'attributes' | 'storage' | 'unverified' }
  | FileManagerFavorites
  | OssTransferSettingsView
  | { kind: 'oss-office-preview'; status: 'opened' | 'cancelled' | 'failed' | 'unknown'; message: string }
  | { kind: 'oss-grant'; authorizationCode: string; expiresAt: string }
  | OssBatchView
  | OssManagementResponse
  | OssTextOpen
  | OssVersionResponse
  | OssTextSave
  | OssRestoreBatchResult
  | FileManagerSource[]
  | FileManagerSource
  | FileManagerListing
  | FileManagerPreview
  | FileManagerTransfer[]
  | FileManagerTransfer
  | { ok: true }
  | null;
