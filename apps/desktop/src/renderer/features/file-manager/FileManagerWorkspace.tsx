import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type DragEvent, type MouseEvent } from 'react';
import { OssContextMenu, type OssMenuAction, type OssMenuState } from './OssContextMenu.js';
import { ossBatchEntryLimit, ossTransferEntryLimit } from '@astra/shared';
import { DotsThreeIcon } from '@phosphor-icons/react/dist/csr/DotsThree';
import { ClipboardTextIcon } from '@phosphor-icons/react/dist/csr/ClipboardText';
import type {
  FileManagerEntry,
  FileManagerFavorite,
  FileManagerListing,
  FileManagerLocation,
  FileManagerPreview,
  FileManagerRemoteInput,
  FileManagerRequest,
  FileManagerResponse,
  FileManagerSource,
  FileManagerSourceKind,
  FileManagerTransfer,
  OssBatchAction,
} from '@astra/shared';
import { BrowseFailure, browseFailureText, canTransferOss, canDeleteOss, ossAddress, planFailureText, storageName } from './fileBrowse.js';
import { OssConnectionDialog } from './OssConnectionDialog.js';
import { FolderIcon } from '@phosphor-icons/react/dist/csr/Folder';
import { ListBulletsIcon } from '@phosphor-icons/react/dist/csr/ListBullets';
import { GridFourIcon } from '@phosphor-icons/react/dist/csr/GridFour';
import { FileIcon } from '@phosphor-icons/react/dist/csr/File';
import { HardDriveIcon } from '@phosphor-icons/react/dist/csr/HardDrive';
import { CloudIcon } from '@phosphor-icons/react/dist/csr/Cloud';
import { ArrowLeftIcon } from '@phosphor-icons/react/dist/csr/ArrowLeft';
import { ArrowClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
import { ArrowRightIcon } from '@phosphor-icons/react/dist/csr/ArrowRight';
import { DatabaseIcon } from '@phosphor-icons/react/dist/csr/Database';
import { GearSixIcon } from '@phosphor-icons/react/dist/csr/GearSix';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { StarIcon } from '@phosphor-icons/react/dist/csr/Star';
import { WarningCircleIcon } from '@phosphor-icons/react/dist/csr/WarningCircle';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';
import { UploadSimpleIcon } from '@phosphor-icons/react/dist/csr/UploadSimple';
import { ArrowsDownUpIcon } from '@phosphor-icons/react/dist/csr/ArrowsDownUp';
import { OssPathBar } from './OssPathBar.js';
import { Button } from '../../ui/Button.js';
import { FormDialog } from '../../ui/FormDialog.js';
import { SourceListRow } from '../../ui/SourceListRow.js';
import { PaneSeparator } from '../../ui/PaneSeparator.js';
import { OssManagementDialog, OssVersionDialog, type OssDialogTarget } from './OssManagementDialogs.js';
import { OssBatchDialog } from './OssBatchDialog.js';
import { OssTextEditorDialog, OssRestoreBatchDialog, archiveClass } from './OssTextRestoreDialogs.js';
import { FileManagerBinaryPreview, FileManagerThumbnail } from './FileManagerPreviewViews.js';
import './fileManager.css';
import './ossWorkspace.css';

type Language = 'zh-CN' | 'en-US';
type Request = (request: FileManagerRequest) => Promise<FileManagerResponse>;
type Visit = { sourceId: string; location: FileManagerLocation; label: string; browseScope?: string };
type SortKey = 'name' | 'size' | 'modifiedAt' | 'kind' | 'createdAt' | 'region' | 'storageClass';
type PrefixQuery = { prefix: string; recursive: boolean };
type PageOptions = { query?: PrefixQuery | null; cursor?: string };
type ListingIssue = {
  visit: Visit;
  code: BrowseFailure['code'];
  action: { kind: 'navigate'; index: number | null; reset: boolean } | { kind: 'load'; query: PrefixQuery | null; cursor?: string };
};
type Layout = 'list' | 'tiles';
type ProfileEditor = { kind: 'webdav' | 'oss'; source?: FileManagerSource };
type NamedAction = { kind: 'mkdir' | 'rename' | 'copy'; sourceId: string; location: FileManagerLocation; entry?: FileManagerEntry; copied?: { sourceId: string; entry: FileManagerEntry } };
const kinds: FileManagerSourceKind[] = ['local', 'webdav', 'oss'];
const names: Record<FileManagerSourceKind, [string, string]> = { local: ['本地文件', 'Local files'], webdav: ['WebDAV / NAS', 'WebDAV / NAS'], oss: ['阿里云 OSS', 'Alibaba Cloud OSS'] };
const entryNames: Record<FileManagerEntry['kind'], [string, string]> = { file: ['文件', 'File'], directory: ['目录', 'Folder'], bucket: ['Bucket', 'Bucket'], link: ['链接', 'Link'], other: ['其他', 'Other'] };
const statusNames: Record<FileManagerTransfer['status'], [string, string]> = {
  queued: ['排队中', 'Queued'],
  running: ['传输中', 'Running'],
  pausing: ['暂停中', 'Pausing'],
  paused: ['已暂停', 'Paused'],
  completed: ['已完成', 'Completed'],
  failed: ['失败', 'Failed'],
  cancelled: ['已取消', 'Cancelled'],
  interrupted: ['已中断', 'Interrupted'],
};
function TransferDetails({ items, zh }: { items: NonNullable<FileManagerTransfer['items']>; zh: boolean }) {
  const [open, setOpen] = useState(false);
  const skipped = items.filter((item) => item.skipped).length;
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        {items.length} {zh ? '项传输明细' : 'transfer items'}
        {skipped ? (zh ? ' · 已跳过 ' + skipped + ' 项' : ' · ' + skipped + ' skipped') : ''}
      </summary>
      {open &&
        items.map((item) => (
          <small key={item.id}>
            {item.name} · {item.skipped ? (zh ? '已跳过' : 'Skipped') : statusNames[item.status][zh ? 0 : 1]} · {bytes(item.transferred)} / {bytes(item.total)} {item.skipped ? '' : (item.error ?? '')}
            {item.sourceDeletion
              ? ' · ' +
                {
                  pending: zh ? '源待确认删除' : 'Source awaiting deletion',
                  deleting: zh ? '源删除待核对' : 'Source deletion pending',
                  deleted: zh ? '源删除已确认' : 'Source deletion confirmed',
                  unknown: zh ? '源删除结果未知' : 'Source deletion unknown',
                }[item.sourceDeletion]
              : ''}
          </small>
        ))}
    </details>
  );
}
function entryKey(item: FileManagerEntry) {
  return JSON.stringify([item.location.container, item.location.path, item.kind]);
}
function sameVisit(a: Visit | undefined, b: Visit | undefined) {
  return a?.sourceId === b?.sourceId && a?.location.container === b?.location.container && a?.location.path === b?.location.path && a?.browseScope === b?.browseScope;
}
function rootVisit(source: FileManagerSource): Visit {
  return { sourceId: source.id, location: { container: source.kind === 'oss' ? (source.bucket ?? '') : '', path: source.kind === 'oss' ? (source.prefix ?? '') : '' }, label: source.name, browseScope: source.browseScope };
}
function bytes(value: number | null) {
  if (value === null || !Number.isFinite(value) || value < 0) return '—';
  if (value < 1024) return value + ' B';
  const unit = Math.min(4, Math.floor(Math.log(value) / Math.log(1024)));
  return (value / 1024 ** unit).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][unit];
}
function dateText(value: string | null, language: Language) {
  if (!value || !Number.isFinite(Date.parse(value))) return '—';
  return new Intl.DateTimeFormat(language, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
}
async function readListing(request: Request, visit: Visit, { query = null, cursor }: PageOptions = {}): Promise<FileManagerListing> {
  const scope = { sourceId: visit.sourceId, expectedBrowseScope: visit.browseScope };
  const response = await request(
    query === null
      ? { ...scope, action: 'list', location: visit.location, cursor }
      : { ...scope, action: 'oss-manage', operation: { kind: 'search', location: { container: visit.location.container, path: query.prefix }, delimiter: query.recursive ? undefined : '/', cursor } },
  );
  if (response && !Array.isArray(response)) {
    if ('kind' in response && response.kind === 'browse-failure') throw new BrowseFailure(response.code);
    if (query !== null && 'kind' in response && response.kind === 'search') return { entries: response.entries, nextCursor: response.nextCursor, canCreateDirectory: false, canUpload: false, browseScope: visit.browseScope };
    if (query === null && 'canUpload' in response && Array.isArray(response.entries)) {
      if (visit.browseScope && response.browseScope !== visit.browseScope) throw new BrowseFailure('location_changed');
      return response;
    }
  }
  throw new BrowseFailure('unknown');
}
function sourceOf(response: FileManagerResponse): FileManagerSource | null {
  if (response === null) return null;
  if (response && typeof response === 'object' && !Array.isArray(response) && 'id' in response && 'hasCredential' in response) return response;
  throw new Error('invalid source');
}
function transferOf(response: FileManagerResponse): FileManagerTransfer | null {
  if (response === null) return null;
  if (response && typeof response === 'object' && !Array.isArray(response) && 'direction' in response) return response;
  throw new Error('invalid job');
}
function statusOk(response: FileManagerResponse) {
  if (response && typeof response === 'object' && !Array.isArray(response) && 'ok' in response && response.ok === true) return;
  throw new Error('mutation not acknowledged');
}
function safeImage(preview: FileManagerPreview): string | null {
  if (preview.kind !== 'image' || !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(preview.mime) || preview.base64.length > 20 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(preview.base64)) return null;
  return 'data:' + preview.mime + ';base64,' + preview.base64;
}
function sourceIcon(kind: FileManagerSourceKind) {
  return kind === 'local' ? <HardDriveIcon size={16} aria-hidden="true" /> : <CloudIcon size={16} aria-hidden="true" />;
}
function sourceDetail(item: FileManagerSource, zh: boolean) {
  if (item.kind === 'oss' && !item.bucket) return zh ? '按 Bucket 自动选择地域' : 'Automatic region per bucket';
  return item.detail;
}

function WebDavProfileDialog({ source: old, zh, request, onClose, onSaved }: { source?: FileManagerSource; zh: boolean; request: Request; onClose(): void; onSaved(source: FileManagerSource): void }) {
  const [form, setForm] = useState({
    name: old?.name ?? '',
    endpoint: old?.endpoint ?? '',
    username: old?.username ?? '',
    password: '',
    certificatePem: '',
  });
  const [removeCertificate, setRemoveCertificate] = useState(false);
  const initial = useRef(JSON.stringify(form));
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const submitting = useRef(false);
  function set(key: keyof typeof form, value: string) {
    setForm((current) => ({ ...current, [key]: value }));
    setError('');
  }
  function close() {
    if (!busy && ((JSON.stringify(form) === initial.current && !removeCertificate) || window.confirm(zh ? '连接配置尚未保存，确认放弃？' : 'Discard unsaved connection configuration?'))) onClose();
  }
  function validHttps(input: string) {
    try {
      const url = new URL(input);
      return url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.search;
    } catch {
      return false;
    }
  }
  let webHostChanged = false;
  try {
    webHostChanged = Boolean(old?.endpoint && validHttps(form.endpoint) && new URL(old.endpoint).origin !== new URL(form.endpoint).origin);
  } catch {
    /* 无效地址不能提交。 */
  }
  const reauthorize = old?.requiresSecureReauthorization === true;
  const needWebPassword = webHostChanged || reauthorize;
  const valid = Boolean(form.name.trim() && validHttps(form.endpoint) && (!needWebPassword || form.password || (reauthorize && !form.username.trim())));
  async function connect() {
    if (!valid || submitting.current) return;
    if (
      reauthorize &&
      !window.confirm(
        zh
          ? '旧凭据不再可信。确认使用重新填写的凭据？旧记录将保留在受保护的备份中；旧断点必须人工核对，不会自动恢复。'
          : 'Old credentials are no longer trusted. Confirm re-entry? The old record is retained in a protected backup; legacy transfers require manual review.',
      )
    )
      return;
    submitting.current = true;
    setBusy(true);
    setError('');
    const input: FileManagerRemoteInput = {
      id: old?.id,
      ...(reauthorize ? { confirmSecureCredentialMigration: true as const } : {}),
      kind: 'webdav',
      name: form.name.trim(),
      endpoint: form.endpoint.trim(),
      username: form.username.trim(),
      ...(form.password || reauthorize ? { password: form.password } : {}),
      ...(removeCertificate ? { certificatePem: '' } : form.certificatePem.trim() ? { certificatePem: form.certificatePem.trim() } : {}),
    };
    try {
      const response = await request({ action: 'save-source', input });
      const source = sourceOf(response);
      if (!source) throw new Error('not saved');
      onSaved(source);
    } catch {
      setError(zh ? '保存结果未确认。请刷新来源核对，不要直接重复保存。' : 'Save result unconfirmed. Refresh sources before retrying.');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  const label = (title: string, key: keyof typeof form, type = 'text', placeholder = '', required = false) => (
    <label>
      <span>{title}</span>
      <input type={type} autoComplete={type === 'password' ? 'new-password' : 'off'} spellCheck={false} value={form[key]} placeholder={placeholder} required={required} onChange={(event) => set(key, event.target.value)} />
    </label>
  );
  return (
    <FormDialog
      zh={zh}
      className="file-manager-profile-dialog"
      title={(old ? (zh ? '编辑' : 'Edit ') : zh ? '添加' : 'Add ') + names.webdav[zh ? 0 : 1]}
      description={
        reauthorize
          ? zh
            ? '旧凭据需重新授权。填写全部凭据和原受信证书；旧记录将保留在受保护的备份中。未核对的旧传输可能阻止配置变更。'
            : 'Re-enter all credentials and the prior trusted certificate. The old record is retained in a protected backup; unresolved transfers may block changes.'
          : zh
            ? '连接凭据由本机宿主管理；编辑时留空密码或密钥表示保留原凭据。仅打开连接配置，不自动传输文件。'
            : 'Credentials are managed by the local host. Leave password or keys blank to retain existing credentials. No file transfer occurs automatically.'
      }
      busy={busy}
      submitBusyLabel={zh ? '正在保存…' : 'Saving…'}
      submitLabel={zh ? '保存连接' : 'Save connection'}
      submitDisabled={!valid}
      footerStatus={
        error ? (
          <div className="file-manager-connection-feedback">
            <p role="alert" className="file-manager-error">
              {error}
            </p>
          </div>
        ) : undefined
      }
      onClose={close}
      onSubmit={connect}
    >
      <div className="file-manager-form">
        {label(zh ? '名称' : 'Name', 'name', 'text', '', true)}
        {label(zh ? 'HTTPS 地址' : 'HTTPS endpoint', 'endpoint', 'url', 'https://nas.example.invalid/dav', true)}
        {label(zh ? '用户名（可选）' : 'Username (optional)', 'username')}
        {label(zh ? '密码' : 'Password', 'password', 'password', old?.hasCredential ? (zh ? '已保存，留空保留' : 'Saved; leave blank to retain') : '', needWebPassword)}
        <label>
          <span>{zh ? '信任的 PEM CA 证书（可选）' : 'Trusted PEM CA certificate (optional)'}</span>
          <textarea
            value={form.certificatePem}
            placeholder={old?.hasTrustedCertificate ? (zh ? '已有证书，留空保留' : 'Certificate saved; leave blank to retain') : '-----BEGIN CERTIFICATE-----'}
            onChange={(event) => set('certificatePem', event.target.value)}
            rows={4}
          />
        </label>
        {old?.hasTrustedCertificate ? (
          <label className="file-manager-checkbox">
            <input type="checkbox" checked={removeCertificate} onChange={(event) => setRemoveCertificate(event.target.checked)} />
            {zh ? '移除已保存的 CA 证书' : 'Remove saved CA certificate'}
          </label>
        ) : null}
        {needWebPassword ? <p className="file-manager-muted">{zh ? '变更 WebDAV 主机时必须重新填写密码。' : 'Enter the password again when changing the WebDAV host.'}</p> : null}
      </div>
    </FormDialog>
  );
}
function NameDialog({ action, zh, busy, onClose, onSubmit, error, sources }: { action: NamedAction; zh: boolean; busy: boolean; onClose(): void; onSubmit(name: string): void; error: string; sources: FileManagerSource[] }) {
  const [name, setName] = useState(action.entry?.name ?? action.copied?.entry.name ?? '');
  const title = action.kind === 'rename' ? (zh ? '重命名' : 'Rename') : action.kind === 'mkdir' ? (zh ? '新建目录' : 'New folder') : zh ? '复制到当前目录' : 'Copy to this folder';
  return (
    <FormDialog
      zh={zh}
      title={title}
      busy={busy}
      submitLabel={title}
      submitDisabled={!name.trim() || name.includes('\0') || name.includes('/') || name.includes('\\') || name === '.' || name === '..'}
      onClose={() => {
        if (!busy && (name === (action.entry?.name ?? action.copied?.entry.name ?? '') || window.confirm(zh ? '放弃尚未提交的名称？' : 'Discard the unsaved name?'))) onClose();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(name);
      }}
    >
      <label className="file-manager-name-input">
        <span>{zh ? '名称' : 'Name'}</span>
        <input value={name} autoFocus maxLength={255} onChange={(event) => setName(event.target.value)} />
      </label>
      {action.kind === 'copy' ? (
        <p className="file-manager-muted">
          {sources.find((item) => item.id === action.copied?.sourceId)?.name ?? action.copied?.sourceId} · {action.copied?.entry.name} → {sources.find((item) => item.id === action.sourceId)?.name ?? action.sourceId} ·{' '}
          {action.location.container}/{action.location.path}
          <br />
          {zh ? '不会覆盖同名目标。' : 'Existing files are not overwritten.'}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="file-manager-error">
          {error}
        </p>
      ) : null}
    </FormDialog>
  );
}
export function FileManagerWorkspace({ language, request: providedRequest }: { language: Language; request?: Request }) {
  const zh = language === 'zh-CN';
  // 注入端口只用于隔离组件验收；生产走唯一受信 native IPC。
  const request = providedRequest ?? window.astra?.fileManager;
  const [sources, setSources] = useState<FileManagerSource[]>([]);
  const [sourceLoading, setSourceLoading] = useState(true),
    [sourceError, setSourceError] = useState('');
  const [favorites, setFavorites] = useState<FileManagerFavorite[]>([]),
    [favoritesError, setFavoritesError] = useState(false),
    [favoriteBusy, setFavoriteBusy] = useState(false),
    [thumbnails, setThumbnails] = useState(false),
    [browseHistoryOpen, setBrowseHistoryOpen] = useState(false);
  const activePreviewId = useRef<string | null>(null);
  const thumbnailCache = useRef(new Map<string, { value: FileManagerPreview; weight: number; expiresAt: number }>());
  const thumbnailCacheEpoch = useRef(0);
  const thumbnailRequest = useCallback<Request>(
    async (input) => {
      if (!request) throw Error('File manager unavailable');
      if (input.action !== 'preview' || input.mode !== 'thumbnail' || !input.expectedBrowseScope || !input.entry.identity) return request(input);
      // 平铺/列表复用已读取的小图片，不保存签名URL、跨账号数据或全尺寸预览。
      const key = JSON.stringify([input.sourceId, input.expectedBrowseScope, input.entry.location, input.entry.identity, input.entry.size]);
      const cache = thumbnailCache.current,
        cached = cache.get(key);
      if (cached) {
        cache.delete(key);
        if (cached.expiresAt > Date.now()) {
          cache.set(key, cached);
          return cached.value;
        }
      }
      const epoch = thumbnailCacheEpoch.current;
      const result = await request(input);
      if (epoch === thumbnailCacheEpoch.current && result && typeof result === 'object' && !Array.isArray(result) && 'kind' in result && result.kind === 'image' && result.base64.length <= 1_400_000) {
        cache.set(key, { value: result, weight: result.base64.length, expiresAt: Date.now() + 120_000 });
        let total = [...cache.values()].reduce((sum, item) => sum + item.weight, 0);
        while (cache.size > 64 || total > 16 * 1024 * 1024) {
          const first = cache.keys().next().value;
          if (first === undefined) break;
          total -= cache.get(first)!.weight;
          cache.delete(first);
        }
      }
      return result;
    },
    [request],
  );
  const favoriteEpoch = useRef(0);
  const [history, setHistory] = useState<Visit[]>([]),
    [position, setPosition] = useState(-1);
  const current = history[position];
  const source = sources.find((item) => item.id === current?.sourceId);
  const currentRef = useRef<Visit | undefined>(current);
  currentRef.current = current;
  const [listing, setListing] = useState<FileManagerListing | null>(null),
    [loading, setLoading] = useState(false),
    [listError, setListError] = useState<ListingIssue | null>(null);
  useEffect(() => {
    thumbnailCacheEpoch.current++;
    thumbnailCache.current.clear();
    return () => {
      thumbnailCacheEpoch.current++;
      thumbnailCache.current.clear();
    };
  }, [listing, current?.sourceId, current?.browseScope, thumbnails, request]);
  const [layout, setLayout] = useState<Layout>('list');
  const [search, setSearch] = useState('');
  const [objectSort, setObjectSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'name', desc: false });
  const [bucketSort, setBucketSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'name', desc: false });
  const oss = source?.kind === 'oss';
  const bucketList = oss && !current?.location.container;
  const inBucket = oss && !bucketList;
  const sort = bucketList ? bucketSort : objectSort;
  const setSort = bucketList ? setBucketSort : setObjectSort;
  const [selected, setSelected] = useState<FileManagerEntry | null>(null),
    [preview, setPreview] = useState<FileManagerPreview | null>(null),
    [previewLoading, setPreviewLoading] = useState(false);
  const [jobs, setJobs] = useState<FileManagerTransfer[]>([]),
    [jobsError, setJobsError] = useState(''),
    [jobsOpen, setJobsOpen] = useState(false);
  const [profile, setProfile] = useState<ProfileEditor | null>(null),
    [named, setNamed] = useState<NamedAction | null>(null);
  const [textEdit, setTextEdit] = useState<FileManagerEntry | null>(null);
  const [restoreBatch, setRestoreBatch] = useState<FileManagerEntry[] | null>(null);
  const [ossDialog, setOssDialog] = useState<OssDialogTarget | null>(null);
  const [batch, setBatch] = useState<{ action: OssBatchAction; entries: FileManagerEntry[]; intent?: 'paste' | 'rename'; destination?: FileManagerLocation } | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const ProfileDialog = profile?.kind === 'oss' ? OssConnectionDialog : WebDavProfileDialog;
  const [prefixDraft, setPrefixDraft] = useState(''),
    [recursive, setRecursive] = useState(false),
    [prefixSearch, setPrefixSearch] = useState<PrefixQuery | null>(null);
  const prefixRef = useRef<PrefixQuery | null>(null);
  const [copied, setCopied] = useState<{ sourceId: string; entry: FileManagerEntry } | null>(null);
  const [ossClipboard, setOssClipboard] = useState<{ sourceId: string; browseScope: string; region?: string; entries: FileManagerEntry[]; move: boolean } | null>(null);
  const [menu, setMenu] = useState<OssMenuState | null>(null);
  const [dragging, setDragging] = useState(false);
  const selectionAnchor = useRef<string | null>(null);
  const listingRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (inBucket && document.activeElement === document.body) listingRef.current?.focus({ preventScroll: true });
  }, [current, inBucket]);
  const cutKeys = useMemo(() => new Set(ossClipboard?.move ? ossClipboard.entries.map(entryKey) : []), [ossClipboard]);
  const [busy, setBusy] = useState(false),
    [actionError, setActionError] = useState(''),
    [notice, setNotice] = useState('');
  const sourceEpoch = useRef(0),
    listEpoch = useRef(0),
    previewEpoch = useRef(0),
    jobEpoch = useRef(0),
    actionActive = useRef(false);
  const historyActive = useRef(false);
  const disposed = useRef(false);
  const cancelPreview = useCallback(() => {
    const id = activePreviewId.current;
    activePreviewId.current = null;
    if (id && request) void request({ action: 'cancel-preview', requestId: id }).catch(() => {});
  }, [request]);
  useEffect(() => {
    disposed.current = false;
    return () => {
      disposed.current = true;
      sourceEpoch.current++;
      favoriteEpoch.current++;
      listEpoch.current++;
      previewEpoch.current++;
      cancelPreview();
      jobEpoch.current++;
    };
  }, [request, cancelPreview]);
  const fail = (zhText: string, en: string) => (zh ? zhText : en);
  const clearPreview = () => {
    cancelPreview();
    previewEpoch.current++;
    setSelected(null);
    setPreview(null);
    setPreviewLoading(false);
  };
  async function navigate(visit: Visit, index: number | null = null, reset = false) {
    if (!request) return;
    const seq = ++listEpoch.current;
    setLoading(true);
    setListError(null);
    setActionError('');
    setNotice('');
    try {
      const next = await readListing(request, visit);
      if (seq !== listEpoch.current || disposed.current) return;
      const actual = { ...visit, browseScope: next.browseScope };
      selectionAnchor.current = null;
      setMenu(null);
      setDragging(false);
      if (currentRef.current?.sourceId !== actual.sourceId || currentRef.current?.browseScope !== actual.browseScope) setThumbnails(false);
      setChecked(new Set());
      prefixRef.current = null;
      setPrefixSearch(null);
      setPrefixDraft(actual.location.path);
      setRecursive(false);
      clearPreview();
      setSearch('');
      setListing(next);
      currentRef.current = actual;
      if (index !== null) {
        setHistory((old) => old.map((item, idx) => (idx === index ? actual : item)));
        setPosition(index);
      } else if (!reset && sameVisit(history[position], actual)) {
        setHistory((old) => old.map((item, idx) => (idx === position ? actual : item)));
      } else {
        const retained = reset ? [] : history.slice(0, position + 1).filter((item) => item.sourceId !== actual.sourceId || item.browseScope === actual.browseScope);
        const nextHistory = [...retained, actual].slice(-100);
        setHistory(nextHistory);
        setPosition(nextHistory.length - 1);
      }
    } catch (error) {
      if (seq !== listEpoch.current || disposed.current) return;
      const code = error instanceof BrowseFailure ? error.code : 'unknown';
      setListError({ visit, code, action: { kind: 'navigate', index, reset } });
      if (code === 'location_changed' || code === 'unknown') void reloadSources();
    } finally {
      if (seq === listEpoch.current) setLoading(false);
    }
  }
  function go(visit: Visit, reset = false) {
    void navigate(visit, null, reset);
  }
  function move(index: number) {
    if (index < 0 || index >= history.length || index === position || loading) return;
    const visit = history[index],
      currentSource = sources.find((s) => s.id === visit.sourceId);
    if (!currentSource || (visit.browseScope && currentSource.browseScope !== visit.browseScope)) {
      setListError({ visit, code: 'location_changed', action: { kind: 'navigate', index, reset: false } });
      return;
    }
    void navigate(visit, index);
  }
  const refreshFavorites = useCallback(async () => {
    if (!request) return;
    const seq = ++favoriteEpoch.current;
    try {
      const result = await request({ action: 'browse-favorites' });
      if (disposed.current || seq !== favoriteEpoch.current) return;
      if (!result || Array.isArray(result) || !('kind' in result) || result.kind !== 'browse-favorites') throw Error('favorites unavailable');
      setFavorites(result.items);
      setFavoritesError(false);
    } catch {
      if (!disposed.current && seq === favoriteEpoch.current) setFavoritesError(true);
    }
  }, [request]);
  async function toggleFavorite(ref: FileManagerFavorite, favorite: boolean) {
    if (!request || favoriteBusy) return;
    setFavoriteBusy(true);
    favoriteEpoch.current++;
    try {
      const result = await request({ action: 'toggle-favorite', sourceId: ref.sourceId, location: ref.location, browseScope: ref.browseScope, favorite });
      if (!result || Array.isArray(result) || !('kind' in result) || result.kind !== 'browse-favorites') throw Error('favorite failed');
      if (!disposed.current) {
        setFavorites(result.items);
        setFavoritesError(false);
      }
    } catch {
      if (!disposed.current) setFavoritesError(true);
    } finally {
      if (!disposed.current) setFavoriteBusy(false);
    }
  }
  const sameFavorite = (ref: FileManagerFavorite, visit: Visit | undefined) =>
    Boolean(visit && ref.sourceId === visit.sourceId && ref.browseScope === visit.browseScope && ref.location.container === visit.location.container && ref.location.path === visit.location.path);
  const visibleFavorites = favorites.filter((ref) => sources.some((item) => item.id === ref.sourceId && item.browseScope === ref.browseScope));
  const currentFavorite = visibleFavorites.some((ref) => sameFavorite(ref, current));
  const accessibleHistory = history.map((visit, index) => ({ visit, index })).filter(({ visit }) => sources.some((item) => item.id === visit.sourceId && (!visit.browseScope || item.browseScope === visit.browseScope)));
  const backIndex = accessibleHistory.filter(({ index }) => index < position).at(-1)?.index;
  const forwardIndex = accessibleHistory.find(({ index }) => index > position)?.index;

  const reloadSources = useCallback(async () => {
    if (!request) {
      setSourceLoading(false);
      setSourceError(zh ? '文件管理宿主未连接。' : 'File manager host is unavailable.');
      return;
    }
    const seq = ++sourceEpoch.current;
    setSourceLoading(true);
    setSourceError('');
    try {
      const result = await request({ action: 'sources' });
      if (seq !== sourceEpoch.current) return;
      if (!Array.isArray(result) || result.some((item) => !('hasCredential' in item))) throw new Error('invalid sources');
      const next = result as FileManagerSource[];
      const active = currentRef.current;
      if (active?.browseScope && !next.some((item) => item.id === active.sourceId && item.browseScope === active.browseScope)) {
        listEpoch.current++;
        previewEpoch.current++;
        cancelPreview();
        currentRef.current = undefined;
        setHistory([]);
        setPosition(-1);
        setListing(null);
        prefixRef.current = null;
        setPrefixSearch(null);
        setPrefixDraft('');
        setLoading(false);
        setSelected(null);
        setPreview(null);
        setPreviewLoading(false);
        setCopied(null);
        setChecked(new Set());
      }
      setOssClipboard((stored) => (stored && next.some((source) => source.id === stored.sourceId && source.browseScope === stored.browseScope) ? stored : null));
      setSources(next);
      void refreshFavorites();
    } catch {
      if (seq === sourceEpoch.current) setSourceError(zh ? '无法读取已授权来源，请刷新重试。' : 'Could not read authorized sources. Refresh and try again.');
    } finally {
      if (seq === sourceEpoch.current) setSourceLoading(false);
    }
  }, [request, zh, cancelPreview, refreshFavorites]);
  useEffect(() => {
    void reloadSources();
    const refresh = () => {
      void reloadSources();
    };
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [reloadSources]);
  const load = useCallback(
    async (visit: Visit, { query = prefixRef.current, cursor }: PageOptions = {}) => {
      if (!request || !sameVisit(currentRef.current, visit)) return;
      const seq = ++listEpoch.current;
      setLoading(true);
      setListError(null);
      try {
        const next = await readListing(request, visit, { query, cursor });
        if (seq !== listEpoch.current || disposed.current || !sameVisit(currentRef.current, visit)) return;
        // 查询和列表同时切换，失败时保留原结果及其翻页范围。
        if (!cursor) {
          setChecked(new Set());
          selectionAnchor.current = null;
          setMenu(null);
          setDragging(false);
          cancelPreview();
          previewEpoch.current++;
          setSelected(null);
          setPreview(null);
          setPreviewLoading(false);
          if (query !== prefixRef.current) {
            prefixRef.current = query;
            setPrefixSearch(query);
            setPrefixDraft(query?.prefix ?? visit.location.path);
            if (query) setRecursive(query.recursive);
            setSearch('');
          }
        }
        setListing((previous) => {
          if (!cursor || !previous) return query ? { ...next, region: previous?.region } : next;
          const merged = new Map(previous.entries.map((item) => [entryKey(item), item]));
          for (const item of next.entries) merged.set(entryKey(item), item);
          return { ...next, entries: [...merged.values()], nextCursor: next.nextCursor === cursor ? null : next.nextCursor };
        });
      } catch (error) {
        if (seq !== listEpoch.current || disposed.current || !sameVisit(currentRef.current, visit)) return;
        const code = error instanceof BrowseFailure ? error.code : 'unknown';
        setListError({ visit, code, action: { kind: 'load', query, cursor } });
        if (code === 'location_changed' || code === 'unknown') void reloadSources();
      } finally {
        if (seq === listEpoch.current) setLoading(false);
      }
    },
    [request, cancelPreview, reloadSources],
  );
  function retryListing({ visit, code, action }: ListingIssue) {
    if (action.kind === 'navigate') void navigate(visit, action.index, action.reset);
    else void load(visit, { query: action.query, cursor: code === 'page_changed' ? undefined : action.cursor });
  }
  const reloadJobs = useCallback(async () => {
    if (!request || historyActive.current) return;
    const epoch = ++jobEpoch.current;
    try {
      const value = await request({ action: 'jobs' });
      if (epoch !== jobEpoch.current) return;
      if (!Array.isArray(value) || value.some((item) => !('direction' in item))) throw new Error('invalid jobs');
      setJobs(value as FileManagerTransfer[]);
      setJobsError('');
    } catch {
      if (epoch === jobEpoch.current) setJobsError(zh ? '暂无法读取传输状态，请刷新。' : 'Could not read transfers. Refresh to retry.');
    }
  }, [request, zh]);
  useEffect(() => {
    if (!request) return;
    let active = true;
    let timer: number;
    const poll = async () => {
      await reloadJobs();
      if (active) timer = window.setTimeout(() => void poll(), 2000);
    };
    void poll();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [request, reloadJobs]);
  const completed = useRef(new Set<string>());
  const transferTargets = useRef(new Map<string, Visit>());
  useEffect(() => {
    let refresh = false;
    for (const job of jobs) {
      if (job.status === 'completed' && !completed.current.has(job.id)) {
        completed.current.add(job.id);
        if (job.sourceId === current?.sourceId || sameVisit(transferTargets.current.get(job.id), current)) refresh = true;
        transferTargets.current.delete(job.id);
      }
    }
    if (refresh && current) void load(current);
  }, [jobs, current, load]);
  const entries = useMemo(() => {
    const term = search.trim().toLocaleLowerCase();
    const compare = new Intl.Collator(language, { numeric: true });
    return (listing?.entries ?? [])
      .filter((item) => !term || item.name.toLocaleLowerCase().includes(term) || item.region?.includes(term))
      .sort((a, b) => {
        if (inBucket && a.kind !== b.kind) {
          if (a.kind === 'directory') return -1;
          if (b.kind === 'directory') return 1;
        }
        const left = a[sort.key],
          right = b[sort.key];
        if (left == null) return right == null ? compare.compare(a.name, b.name) : 1;
        if (right == null) return -1;
        const result = typeof left === 'number' && typeof right === 'number' ? left - right : compare.compare(String(left), String(right));
        return (sort.desc ? -result : result) || compare.compare(a.name, b.name);
      });
  }, [listing, search, sort, language, inBucket]);
  function toggleSort(key: SortKey) {
    setSort((previous) => ({ key, desc: previous.key === key ? !previous.desc : false }));
  }
  function select(item: FileManagerEntry) {
    cancelPreview();
    previewEpoch.current++;
    setSelected(item);
    setPreview(null);
    setPreviewLoading(false);
  }
  async function view(item: FileManagerEntry) {
    if (!request || !current || !item.canRead) return;
    select(item);
    const seq = ++previewEpoch.current,
      visit = current;
    const requestId = crypto.randomUUID();
    activePreviewId.current = requestId;
    setPreviewLoading(true);
    try {
      const result = await request({ action: 'preview', sourceId: visit.sourceId, entry: item, requestId, mode: 'full', ...(visit.browseScope ? { expectedBrowseScope: visit.browseScope } : {}) });
      if (seq !== previewEpoch.current || !sameVisit(visit, currentRef.current)) return;
      if (!result || Array.isArray(result) || !('kind' in result) || !['text', 'image', 'binary', 'unavailable'].includes(result.kind)) throw new Error('invalid preview');
      setPreview(result as FileManagerPreview);
    } catch {
      if (seq === previewEpoch.current) setPreview({ kind: 'unavailable', reason: fail('预览读取失败。', 'Preview could not be loaded.') });
    } finally {
      if (activePreviewId.current === requestId) activePreviewId.current = null;
      if (seq === previewEpoch.current) setPreviewLoading(false);
    }
  }
  async function operation(action: FileManagerRequest, visit?: Visit, kind: 'mutation' | 'transfer' | 'other' = 'other', dropped?: File[]) {
    if (!request || actionActive.current) return false;
    actionActive.current = true;
    setBusy(true);
    setActionError('');
    setNotice('');
    try {
      const result = dropped && action.action === 'oss-upload' && window.astra?.fileManagerOssDrop ? await window.astra.fileManagerOssDrop(action, dropped) : await request(action);
      if (disposed.current) return false;
      if (result && !Array.isArray(result) && 'kind' in result && result.kind === 'oss-plan-failure') {
        setActionError(planFailureText(result.code, zh));
        return false;
      }
      if (kind === 'mutation') {
        statusOk(result);
        if (visit && sameVisit(visit, currentRef.current)) {
          clearPreview();
          void load(visit);
        }
        setNotice(fail('操作已完成。', 'Operation completed.'));
      } else if (kind === 'transfer') {
        const job = transferOf(result);
        if (job) {
          if (visit) for (const id of job.queuedIds ?? [job.id]) transferTargets.current.set(id, visit);
          setJobsOpen(true);
          void reloadJobs();
          setNotice(
            job.queuedIds
              ? fail(`已分成 ${job.queuedIds.length} 批加入传输队列，可分别暂停或继续。`, `Queued ${job.queuedIds.length} transfers. Each can be paused or resumed separately.`)
              : fail('已加入传输队列。', 'Added to transfer queue.'),
          );
        } else setNotice(fail('已取消选择，未创建传输任务。', 'Selection cancelled; no transfer created.'));
      } else if (action.action === 'oss-office-preview') {
        if (!result || typeof result !== 'object' || Array.isArray(result) || !('kind' in result) || result.kind !== 'oss-office-preview') throw Error('invalid Office preview receipt');
        if (result.status === 'opened') setNotice(fail('已打开隔离预览窗口，IMM 仍需完成加载。', 'Isolated viewer opened; IMM still needs to render the document.'));
        else if (result.status === 'cancelled') setNotice(fail('未发起新的 Office 预览。', 'No new Office preview requested.'));
        else
          setActionError(
            result.status === 'unknown'
              ? fail('请求可能已到达 IMM，加载未确认，不会自动重试。', 'Request may have reached IMM; loading unconfirmed. No automatic retry.')
              : fail('无法安全打开 Office 预览。请检查同地域 IMM、HTTPS 自定义域名和权限。', 'Could not open Office preview safely. Check same-region IMM, custom HTTPS domain and permissions.'),
          );
      } else if (action.action === 'remove-source') statusOk(result);
      else if (action.action === 'cancel' || action.action === 'pause' || action.action === 'resume' || action.action === 'oss-confirm-move-delete') {
        const job = transferOf(result);
        if (!job || job.id !== action.jobId) throw new Error('cancel not acknowledged');
        setJobs((previous) => previous.map((item) => (item.id === job.id ? job : item)));
      }
      return true;
    } catch {
      if (!disposed.current) setActionError(fail('操作未确认，请核对来源、权限及当前内容后刷新重试；不会自动重发。', 'Operation unconfirmed. Check source, permissions and current content before retrying; no automatic replay.'));
      return false;
    } finally {
      actionActive.current = false;
      if (!disposed.current) setBusy(false);
    }
  }
  async function clearJobHistory(jobId?: string) {
    if (!request || actionActive.current || jobsError || jobs.some((item) => ['queued', 'running', 'pausing'].includes(item.status))) return;
    if (jobId ? !jobs.some((item) => item.id === jobId && item.status === 'interrupted') : !jobs.some((item) => ['completed', 'failed', 'cancelled'].includes(item.status))) return;
    const confirmation = jobId
      ? fail(
          '确认已核对来源和目标中的文件？中断的传输可能已经产生外部结果。清理仅移除这条记录，不删除任何文件。',
          'Have you checked the source and destination? An interrupted transfer may have produced an external result. This only removes its record; no files will be deleted.',
        )
      : fail('清理已完成、失败和取消的传输记录？不会删除文件，未核对的中断记录仍会保留。', 'Clear completed, failed and cancelled transfer records? No files will be deleted; unacknowledged interrupted records will remain.');
    if (!window.confirm(confirmation)) return;
    actionActive.current = true;
    historyActive.current = true;
    const epoch = ++jobEpoch.current;
    setBusy(true);
    setActionError('');
    setNotice('');
    let refreshAfterFailure = false;
    try {
      const result = await request(jobId ? { action: 'acknowledge-interrupted-job', jobId, confirmed: true } : { action: 'clear-finished-jobs', confirmed: true });
      if (disposed.current || epoch !== jobEpoch.current) return;
      if (!Array.isArray(result) || result.some((item) => !('direction' in item))) throw new Error('invalid jobs');
      setJobs(result as FileManagerTransfer[]);
      setJobsError('');
      setNotice(fail('传输记录已清理，未删除文件。', 'Transfer records cleared. No files were deleted.'));
    } catch {
      if (!disposed.current && epoch === jobEpoch.current) {
        refreshAfterFailure = true;
        setActionError(fail('未确认传输记录已清理。请等待刷新并核对记录；不会自动重试或删除文件。', 'History cleanup was not confirmed. Check the refreshed records; no automatic retry or file deletion.'));
      }
    } finally {
      historyActive.current = false;
      actionActive.current = false;
      if (!disposed.current) {
        setBusy(false);
        if (refreshAfterFailure) void reloadJobs();
      }
    }
  }
  async function chooseLocal() {
    if (!request || actionActive.current) return;
    actionActive.current = true;
    setBusy(true);
    setActionError('');
    try {
      const next = sourceOf(await request({ action: 'choose-local' }));
      if (next && !disposed.current) {
        await reloadSources();
        go(rootVisit(next));
      }
    } catch {
      if (!disposed.current) setActionError(fail('无法添加授权本地目录。', 'Could not add the authorized folder.'));
    } finally {
      actionActive.current = false;
      if (!disposed.current) setBusy(false);
    }
  }
  async function removeSource(item: FileManagerSource) {
    if (!window.confirm(fail('移除连接配置“' + item.name + '”？不会删除来源中的任何文件。', 'Remove connection configuration “' + item.name + '”? No source files will be deleted.'))) return;
    if (await operation({ action: 'remove-source', sourceId: item.id })) {
      if (copied?.sourceId === item.id) setCopied(null);
      if (ossClipboard?.sourceId === item.id) setOssClipboard(null);
      if (currentRef.current?.sourceId === item.id) {
        setHistory([]);
        setPosition(-1);
        clearPreview();
      }
      await reloadSources();
    }
  }
  async function namedSubmit(name: string) {
    if (!named) return;
    const visit: Visit = { sourceId: named.sourceId, location: named.location, label: '', browseScope: current?.sourceId === named.sourceId ? current.browseScope : undefined };
    const action: FileManagerRequest =
      named.kind === 'mkdir'
        ? { action: 'mkdir', sourceId: named.sourceId, location: named.location, name }
        : named.kind === 'rename'
          ? { action: 'rename', sourceId: named.sourceId, entry: named.entry!, name }
          : { action: 'copy', sourceId: named.copied!.sourceId, entry: named.copied!.entry, destinationSourceId: named.sourceId, destination: named.location, name };
    if (await operation(action, visit, named.kind === 'copy' ? 'transfer' : 'mutation')) {
      if (named.kind === 'copy') {
        setCopied(null);
        setOssClipboard(null);
      }
      setNamed(null);
    }
  }
  function openEntry(item: FileManagerEntry) {
    if (current && (item.kind === 'directory' || item.kind === 'bucket')) go({ sourceId: current.sourceId, location: item.location, label: item.name, browseScope: current.browseScope });
    else void view(item);
  }
  const running = jobs.filter((job) => ['queued', 'running', 'pausing', 'paused'].includes(job.status)).length;
  const hasFinished = jobs.some((job) => ['completed', 'failed', 'cancelled'].includes(job.status));
  const activeJobs = jobs.some((job) => ['queued', 'running', 'pausing'].includes(job.status));
  const historyDisabledReason = jobsError
    ? fail('请先刷新传输状态。', 'Refresh transfer status first.')
    : activeJobs
      ? fail('请等待当前传输结束。', 'Wait for active transfers to finish.')
      : busy
        ? fail('正在处理另一项操作。', 'Another operation is in progress.')
        : '';
  const clearHistoryDisabledReason = historyDisabledReason || (!hasFinished ? fail('没有可清理的已结束记录。', 'No eligible finished records to clear.') : '');
  const checkedEntries = entries.filter((item) => checked.has(entryKey(item)));
  const canUploadHere = Boolean(inBucket && listing?.canUpload && current?.browseScope && prefixSearch === null);
  const canPasteOss = Boolean(ossClipboard && (canUploadHere || (!oss && !ossClipboard.move && ossClipboard.entries.length === 1 && ossClipboard.entries[0]?.kind === 'file' && listing?.canUpload)));
  function parentOf(entry: FileManagerEntry) {
    const key = entry.location.path.replace(/\/$/u, '');
    return { container: entry.location.container, path: key.slice(0, key.lastIndexOf('/') + 1) };
  }
  function copyOss(items: FileManagerEntry[], move: boolean) {
    if (!current?.browseScope || !inBucket || !canTransferOss(items)) return;
    setCopied(null);
    setNotice('');
    setActionError('');
    setOssClipboard({ sourceId: current.sourceId, browseScope: current.browseScope, region: listing?.region, entries: items, move });
  }
  async function pasteHere() {
    if (!current || busy || loading || !listing?.canUpload || prefixSearch !== null) return;
    if (copied) {
      setNamed({ kind: 'copy', sourceId: current.sourceId, location: current.location, copied });
      return;
    }
    if (!canPasteOss || !ossClipboard) return;
    const { sourceId, entries: items, move, browseScope, region } = ossClipboard;
    if (!sources.some((entry) => entry.id === sourceId && entry.browseScope === browseScope)) {
      setOssClipboard(null);
      setActionError(fail('来源已更改，请重新选择文件。', 'The source changed. Select the files again.'));
      return;
    }
    if (!oss) {
      setNamed({ kind: 'copy', sourceId: current.sourceId, location: current.location, copied: { sourceId, entry: items[0]! } });
      return;
    }
    if (items.some((item) => item.location.container === current.location.container && item.kind === 'directory' && current.location.path.startsWith(item.location.path))) {
      setActionError(fail('目标不能是所选目录本身或其子目录。', 'The destination cannot be inside a selected folder.'));
      return;
    }
    const sameFolder = items.every((item) => ossAddress(parentOf(item)) === ossAddress(current.location));
    if (sameFolder && move) {
      setActionError(fail('已在此目录中，请选择其他目录或直接重命名。', 'Already in this folder. Choose another folder or rename the item.'));
      return;
    }
    if (sourceId === current.sourceId && (!listing.region || !region || region === listing.region)) {
      if (items.length > ossBatchEntryLimit) {
        setActionError(fail('同地域服务端复制每批最多 1,000 项，请减少选择。', 'Select up to 1,000 entries per server-side copy.'));
        return;
      }
      setBatch({ action: move ? 'move' : 'copy', entries: items, intent: 'paste', destination: current.location });
      return;
    }
    if (
      !window.confirm(
        fail(
          '确认传输到 ' + ossAddress(current.location) + '？跨连接或跨地域复制会经由本机，可能产生出网流量、请求和存储费用。只复制文件内容，不保留 ACL、标签和元数据。移动后需另行确认删除源文件。',
          'Transfer to ' +
            ossAddress(current.location) +
            '? Cross-connection or cross-region copies stream via this computer and may incur egress, request and storage costs. Only file contents are copied. Deleting the originals requires separate confirmation.',
        ),
      )
    )
      return;
    if (await operation({ action: 'oss-transfer-copy', sourceId, entries: items, destinationSourceId: current.sourceId, destination: current.location, move, confirmed: true, acceptCosts: true }, current, 'transfer')) setOssClipboard(null);
  }
  function uploadOss(selection: 'files' | 'directory' | 'drop', files?: File[]) {
    if (!current?.browseScope || !canUploadHere || loading || busy) return;
    void operation({ action: 'oss-upload', sourceId: current.sourceId, browseScope: current.browseScope, location: current.location, selection }, current, 'transfer', files);
  }
  function ossAction(action: OssMenuAction, items: FileManagerEntry[]) {
    if (busy || loading || !current || !source || !oss) return;
    const item = items[0];
    switch (action) {
      case 'new-bucket':
        return setOssDialog({ kind: 'create' });
      case 'new-folder':
        return setNamed({ kind: 'mkdir', sourceId: current.sourceId, location: current.location });
      case 'upload':
        return uploadOss('files');
      case 'upload-folder':
        return uploadOss('directory');
      case 'refresh':
        return void load(current);
      case 'paste':
        return void pasteHere();
    }
    if (!item) return;
    switch (action) {
      case 'open':
        return openEntry(item);
      case 'manage':
        return setOssDialog({ kind: item.kind === 'bucket' ? 'bucket' : 'object', entry: item });
      case 'download':
        return void operation({ action: 'oss-download', sourceId: current.sourceId, entries: items, selection: items.length === 1 && item.kind === 'file' ? 'file' : 'directory' }, current, 'transfer');
      case 'rename':
        return setBatch({ action: 'move', entries: [item], intent: 'rename', destination: parentOf(item) });
      case 'copy':
      case 'cut':
        return copyOss(items, action === 'cut');
      case 'move-to':
      case 'copy-to':
      case 'delete':
        return setBatch({ action: action === 'delete' ? 'delete' : action === 'move-to' ? 'move' : 'copy', entries: items });
      case 'grant':
        return setOssDialog({ kind: 'grant', entry: item });
      case 'versions':
        return setOssDialog({ kind: 'versions', entry: item });
      case 'office':
        return void operation({ action: 'oss-office-preview', sourceId: current.sourceId, entry: item, confirmed: true, acceptCosts: true });
      case 'edit':
        return setTextEdit(item);
      case 'restore':
        return setRestoreBatch(items);
      case 'copy-path':
        return void navigator.clipboard.writeText(ossAddress(item.location)).then(
          () => setNotice(fail('已复制 OSS 路径。', 'OSS path copied.')),
          () => setActionError(fail('无法复制路径。', 'Could not copy path.')),
        );
    }
  }
  function shortcuts(event: KeyboardEvent<HTMLElement>) {
    const target = event.target as HTMLElement;
    if (
      !inBucket ||
      busy ||
      loading ||
      event.defaultPrevented ||
      !event.currentTarget.contains(target) ||
      target.closest('input:not([type="checkbox"]),textarea,select,[contenteditable="true"],[role="dialog"],[role="menu"]') ||
      event.altKey ||
      event.shiftKey ||
      menu ||
      window.getSelection()?.toString()
    )
      return;
    const items = checkedEntries.length ? checkedEntries : selected && entries.includes(selected) ? [selected] : [];
    const key = event.key.toLowerCase();
    const mod = event.metaKey || event.ctrlKey;
    if (mod && key === 'a') {
      if (selected) clearPreview();
      setChecked(new Set(entries.map(entryKey)));
    } else if (mod && (key === 'c' || key === 'x') && canTransferOss(items)) copyOss(items, key === 'x');
    else if (mod && key === 'v' && (copied || canPasteOss)) void pasteHere();
    else if (!mod && key === 'f2' && items.length === 1 && canTransferOss(items)) ossAction('rename', items);
    else if (!mod && key === 'delete' && canDeleteOss(items)) ossAction('delete', items);
    else if (key === 'escape' && (checked.size || ossClipboard || copied)) {
      if (checked.size) setChecked(new Set());
      else {
        setOssClipboard(null);
        setCopied(null);
      }
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }
  function changeSelection(item: FileManagerEntry, add: boolean, range: boolean, exclusive = false) {
    const key = entryKey(item);
    const start = range ? entries.findIndex((candidate) => entryKey(candidate) === selectionAnchor.current) : -1;
    const end = entries.indexOf(item);
    const affected = start >= 0 && end >= 0 ? entries.slice(Math.min(start, end), Math.max(start, end) + 1) : [item];
    if (start < 0) selectionAnchor.current = key;
    if (selected) clearPreview();
    setChecked((old) => {
      const next = new Set(exclusive ? [] : old);
      for (const entry of affected) {
        if (add) next.add(entryKey(entry));
        else next.delete(entryKey(entry));
      }
      return next;
    });
  }
  function showMenu(event: MouseEvent<HTMLElement>, item?: FileManagerEntry, anchor?: HTMLElement) {
    if (!oss || loading || busy || !current) return;
    event.preventDefault();
    event.stopPropagation();
    const multi = item && checked.has(entryKey(item)) && checkedEntries.length > 1;
    const items = multi ? checkedEntries : item ? [item] : [];
    if (inBucket && item && !multi) changeSelection(item, true, false, true);
    if (!anchor) event.currentTarget.focus({ preventScroll: true });
    const rect = anchor?.getBoundingClientRect();
    setMenu({ x: rect ? rect.right - 200 : event.clientX, y: rect ? rect.bottom + 4 : event.clientY, entries: items, anchor });
  }
  function entryEvents(item: FileManagerEntry) {
    if (!oss) return {};
    return {
      tabIndex: -1,
      'data-cut': (ossClipboard?.move && ossClipboard.sourceId === current?.sourceId && cutKeys.has(entryKey(item))) || undefined,
      onContextMenu: (event: MouseEvent<HTMLElement>) => showMenu(event, item),
      onClick: (event: MouseEvent<HTMLElement>) => {
        if (!inBucket || busy || loading || (event.target as HTMLElement).closest('button,input,a,select,summary')) return;
        event.currentTarget.focus({ preventScroll: true });
        const toggle = event.metaKey || event.ctrlKey;
        changeSelection(item, event.shiftKey || !toggle || !checked.has(entryKey(item)), event.shiftKey, !toggle && !event.shiftKey);
      },
      onDoubleClick: (event: MouseEvent<HTMLElement>) => {
        if (!(event.target as HTMLElement).closest('button,input,a,select,summary') && !loading && !busy) openEntry(item);
      },
    };
  }
  function dragOss(event: DragEvent<HTMLElement>) {
    if (!oss || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    const enabled = canUploadHere && !busy && !loading && Boolean(window.astra?.fileManagerOssDrop);
    event.dataTransfer.dropEffect = enabled ? 'copy' : 'none';
    if (event.type === 'drop') {
      setDragging(false);
      if (!enabled) return;
      const files = Array.from(event.dataTransfer.files);
      if (!files.length || files.length > ossTransferEntryLimit) setActionError(fail('请选择 1 到 10,000 个本机文件或目录。', 'Choose between 1 and 10,000 local files or folders.'));
      else uploadOss('drop', files);
    } else setDragging(enabled);
  }

  const sortColumns: [SortKey, string][] = bucketList
    ? [
        ['name', zh ? 'Bucket 名称' : 'Bucket name'],
        ['region', zh ? '地域' : 'Region'],
        ['storageClass', zh ? '存储类型' : 'Storage class'],
        ['createdAt', zh ? '创建时间' : 'Created'],
      ]
    : [
        ['name', zh ? '名称' : 'Name'],
        ['size', zh ? '大小' : 'Size'],
        ['modifiedAt', zh ? '修改时间' : 'Modified'],
        ['kind', zh ? '类型' : 'Type'],
      ];
  const filterLabel = bucketList ? fail('筛选 Bucket 名称或地域', 'Filter buckets by name or region') : fail('筛选已加载文件', 'Filter loaded files');
  const failedSource = listError && sources.find((item) => item.id === listError.visit.sourceId && (!listError.visit.browseScope || item.browseScope === listError.visit.browseScope));
  const failedQuery = listError?.action.kind === 'load' ? listError.action.query : null;
  const failedPath = listError && (failedSource?.kind === 'oss' && listError.visit.location.container ? ossAddress({ ...listError.visit.location, path: failedQuery?.prefix ?? listError.visit.location.path }) : listError.visit.label);
  const errorPermission = failedSource?.kind === 'oss' ? (listError?.visit.location.container ? 'ListObjects' : 'ListBuckets') : undefined;
  function selectVisibleCheckbox() {
    return (
      <input
        type="checkbox"
        aria-label={zh ? '全选已显示对象' : 'Select visible objects'}
        checked={entries.length > 0 && entries.every((item) => checked.has(entryKey(item)))}
        onChange={(event) => {
          const added = event.currentTarget.checked;
          if (selected) clearPreview();
          selectionAnchor.current = null;
          setChecked((old) => {
            const next = new Set(old);
            for (const item of entries) {
              if (added) next.add(entryKey(item));
              else next.delete(entryKey(item));
            }
            return next;
          });
        }}
      />
    );
  }
  function entryCheckbox(item: FileManagerEntry) {
    return <input type="checkbox" aria-label={(zh ? '选择 ' : 'Select ') + item.name} checked={checked.has(entryKey(item))} onChange={(e) => changeSelection(item, e.target.checked, (e.nativeEvent as globalThis.MouseEvent).shiftKey)} />;
  }
  function entryName(item: FileManagerEntry, current: Visit) {
    return (
      <button
        className="file-manager-file-name"
        data-kind={item.kind}
        type="button"
        title={item.name}
        disabled={loading || busy}
        onClick={(event) => {
          if (inBucket && (event.shiftKey || event.ctrlKey || event.metaKey)) {
            changeSelection(item, event.shiftKey || !checked.has(entryKey(item)), event.shiftKey);
            return;
          }
          if (inBucket) {
            setChecked(new Set());
            selectionAnchor.current = entryKey(item);
          }
          if (item.kind === 'directory' || item.kind === 'bucket' || (oss && item.canRead)) openEntry(item);
          else select(item);
        }}
      >
        {item.kind === 'bucket' ? (
          <DatabaseIcon size={18} weight="duotone" aria-hidden="true" />
        ) : item.kind === 'directory' ? (
          <FolderIcon size={17} aria-hidden="true" />
        ) : thumbnails && current ? (
          <FileManagerThumbnail request={request ? thumbnailRequest : undefined} entry={item} sourceId={current.sourceId} browseScope={current.browseScope} enabled={!loading && !profile} />
        ) : (
          <FileIcon size={17} aria-hidden="true" />
        )}
        <span>{item.name}</span>
      </button>
    );
  }
  function entryActions(item: FileManagerEntry, current: Visit) {
    const copy = () => {
      setOssClipboard(null);
      setCopied({ sourceId: current.sourceId, entry: item });
      setNotice(fail('已选择待复制文件。', 'File selected for copying.'));
    };
    if (item.kind === 'bucket')
      return (
        <div className="file-manager-row-actions">
          <Button unstyled className="oss-bucket-manage" disabled={busy || loading} aria-label={(zh ? '管理 ' : 'Manage ') + item.name} onClick={() => setOssDialog({ kind: 'bucket', entry: item })}>
            <GearSixIcon size={14} aria-hidden="true" />
            {zh ? '管理' : 'Manage'}
          </Button>
        </div>
      );
    const folder = item.kind === 'directory';
    const readable = item.kind === 'file' && item.canRead;
    return (
      <div className="file-manager-row-actions">
        {readable ? (
          <Button size="compact" disabled={busy || loading} onClick={() => void view(item)}>
            {zh ? '预览' : 'Preview'}
          </Button>
        ) : null}
        {readable || (oss && folder && item.canRead) ? (
          <Button
            size="compact"
            disabled={busy || loading}
            onClick={() =>
              void operation(oss ? { action: 'oss-download', sourceId: current.sourceId, entries: [item], selection: folder ? 'directory' : 'file' } : { action: 'download', sourceId: current.sourceId, entry: item }, current, 'transfer')
            }
          >
            {zh ? '下载' : 'Download'}
          </Button>
        ) : null}
        {oss && item.kind === 'file' && item.identity ? (
          <Button size="compact" disabled={busy || loading} onClick={() => setOssDialog({ kind: 'object', entry: item })}>
            {zh ? '属性' : 'Properties'}
          </Button>
        ) : null}
        {oss && (folder || readable || item.kind === 'link') ? (
          <Button
            unstyled
            className="file-manager-icon"
            aria-label={fail('更多操作', 'More actions') + ' · ' + item.name}
            title={fail('更多操作', 'More actions')}
            aria-haspopup="menu"
            disabled={busy || loading}
            onClick={(event) => showMenu(event, item, event.currentTarget)}
          >
            <DotsThreeIcon size={18} weight="bold" />
          </Button>
        ) : null}
        {!oss && item.canCopy === true ? (
          <Button size="compact" disabled={busy} onClick={copy}>
            {zh ? '复制' : 'Copy'}
          </Button>
        ) : null}
        {item.canRename ? (
          <Button size="compact" disabled={busy} onClick={() => setNamed({ kind: 'rename', sourceId: current.sourceId, location: current.location, entry: item })}>
            {zh ? '重命名' : 'Rename'}
          </Button>
        ) : null}
        {item.canDelete ? (
          <Button
            size="compact"
            disabled={busy}
            onClick={() => {
              if (window.confirm(fail('确认删除“' + item.name + '”？此操作会删除真实来源中的该项。', 'Delete “' + item.name + '” from the actual source?')))
                void operation({ action: 'delete', sourceId: current.sourceId, entry: item, confirmed: true }, current, 'mutation');
            }}
          >
            {zh ? '删除' : 'Delete'}
          </Button>
        ) : null}
        {!item.canRead && !item.canRename && !item.canDelete && !item.canCopy ? <small>{zh ? '受限' : 'Restricted'}</small> : null}
      </div>
    );
  }
  return (
    <section className="file-manager-workspace" onKeyDown={shortcuts} aria-label={zh ? '文件管理' : 'File manager'}>
      <aside className="file-manager-sidebar" aria-label={zh ? '文件来源' : 'File sources'}>
        <div className="file-manager-sidebar-head">
          <h2>{zh ? '资源来源' : 'Sources'}</h2>
          <Button unstyled className="file-manager-icon" title={zh ? '刷新来源' : 'Refresh sources'} aria-label={zh ? '刷新来源' : 'Refresh sources'} busy={sourceLoading} onClick={() => void reloadSources()}>
            <ArrowClockwiseIcon size={15} />
          </Button>
        </div>
        {sourceError ? (
          <p className="file-manager-error" role="alert">
            {sourceError}
          </p>
        ) : null}
        <div className="file-manager-sources">
          <section className="file-manager-source-group file-manager-favorites">
            <header>
              <strong>{zh ? '收藏夹' : 'Favorites'}</strong>
              <Button unstyled className="file-manager-icon" title={zh ? '刷新收藏' : 'Refresh favorites'} disabled={favoriteBusy} onClick={() => void refreshFavorites()} aria-label={zh ? '刷新收藏' : 'Refresh favorites'}>
                <ArrowClockwiseIcon size={14} />
              </Button>
            </header>
            {favoritesError ? <small role="alert">{zh ? '收藏未能读取或保存，请刷新重试。' : 'Favorites could not be read or saved. Refresh to retry.'}</small> : null}
            {visibleFavorites.length === 0 ? <small className="file-manager-muted">{zh ? '浏览目录后可加入收藏。' : 'Bookmark a folder after browsing it.'}</small> : null}
            {visibleFavorites.map((ref) => {
              const src = sources.find((item) => item.id === ref.sourceId)!;
              const label = [src.name, ref.location.container, ref.location.path].filter(Boolean).join(' / ');
              return (
                <div className="file-manager-favorite-row" key={JSON.stringify([ref.sourceId, ref.location])}>
                  <button type="button" disabled={busy || loading} title={label} onClick={() => go({ ...ref, label })}>
                    {label}
                  </button>
                  <Button size="compact" disabled={favoriteBusy} aria-label={zh ? '移除收藏' : 'Remove favorite'} onClick={() => void toggleFavorite(ref, false)}>
                    ×
                  </Button>
                </div>
              );
            })}
          </section>
          <section className="file-manager-source-group file-manager-favorites">
            <header>
              <Button size="compact" aria-expanded={browseHistoryOpen} onClick={() => setBrowseHistoryOpen((value) => !value)}>
                {zh ? '浏览历史' : 'Browse history'} ({accessibleHistory.length})
              </Button>
            </header>
            {browseHistoryOpen ? (
              <div className="file-manager-browse-history">
                <small className="file-manager-muted">{zh ? '本次打开文件管理后的成功浏览位置。' : 'Folders successfully opened during this file-manager session.'}</small>
                {accessibleHistory
                  .slice()
                  .reverse()
                  .map(({ visit, index }) => {
                    const sourceName = sources.find((item) => item.id === visit.sourceId)?.name ?? '';
                    const label = [sourceName, visit.location.container, visit.location.path].filter(Boolean).join(' / ');
                    return (
                      <div className="file-manager-favorite-row" key={index}>
                        <button type="button" title={label} aria-current={index === position ? 'location' : undefined} disabled={index === position || loading || busy} onClick={() => move(index)}>
                          {label}
                        </button>
                      </div>
                    );
                  })}
              </div>
            ) : null}
          </section>
          {kinds.map((kind) => (
            <section key={kind} className="file-manager-source-group">
              <header>
                <strong>{names[kind][zh ? 0 : 1]}</strong>
                <Button size="compact" disabled={!request || busy} onClick={() => (kind === 'local' ? void chooseLocal() : setProfile({ kind }))}>
                  <PlusIcon size={13} aria-hidden="true" />
                  {zh ? '添加' : 'Add'}
                </Button>
              </header>
              {sources
                .filter((item) => item.kind === kind)
                .map((item) => (
                  <div className="file-manager-source-row" key={item.id}>
                    <SourceListRow
                      level="nested"
                      surface="fill"
                      selected={source?.id === item.id}
                      icon={sourceIcon(kind)}
                      label={
                        <span className="file-manager-source-copy">
                          <strong>{item.name}</strong>
                          <small title={sourceDetail(item, zh)}>
                            {sourceDetail(item, zh)}
                            {item.requiresSecureReauthorization ? (zh ? ' · 需重新授权' : ' · Reauthorize') : ''}
                          </small>
                        </span>
                      }
                      buttonProps={{
                        type: 'button',
                        disabled: busy,
                        onClick: () => (item.requiresSecureReauthorization && kind !== 'local' ? setProfile({ kind, source: item }) : go(rootVisit(item))),
                        'aria-current': source?.id === item.id ? 'true' : undefined,
                      }}
                    />
                    <div className="file-manager-source-actions">
                      {kind !== 'local' ? (
                        <Button size="compact" disabled={busy} onClick={() => setProfile({ kind, source: item })}>
                          {item.requiresSecureReauthorization ? (zh ? '重新授权' : 'Reauthorize') : zh ? '编辑' : 'Edit'}
                        </Button>
                      ) : null}
                      <Button size="compact" disabled={busy || item.requiresSecureReauthorization} onClick={() => void removeSource(item)}>
                        {zh ? '移除' : 'Remove'}
                      </Button>
                    </div>
                  </div>
                ))}
              {!sources.some((item) => item.kind === kind) ? <p className="file-manager-muted">{sourceLoading ? (zh ? '读取中…' : 'Loading…') : zh ? '尚未添加来源' : 'No sources added'}</p> : null}
            </section>
          ))}
        </div>
      </aside>
      <PaneSeparator name="file-manager-sidebar" label={zh ? '调整资源栏宽度' : 'Resize sources'} zh={zh} unit="px" initial={248} min={180} max={360} keyboardBounds />
      <section className="file-manager-main" data-storage={bucketList ? 'buckets' : inBucket ? 'objects' : undefined}>
        <header className="file-manager-toolbar">
          <div className="file-manager-navigation">
            <Button
              unstyled
              className="file-manager-icon"
              title={zh ? '返回上个位置' : 'Back'}
              disabled={loading || backIndex === undefined}
              aria-label={zh ? '返回上个位置' : 'Back'}
              onClick={() => backIndex !== undefined && move(backIndex)}
            >
              <ArrowLeftIcon size={15} />
            </Button>
            <Button
              unstyled
              className="file-manager-icon"
              title={zh ? '前进' : 'Forward'}
              disabled={loading || forwardIndex === undefined}
              aria-label={zh ? '前进' : 'Forward'}
              onClick={() => forwardIndex !== undefined && move(forwardIndex)}
            >
              <ArrowRightIcon size={15} />
            </Button>
            <Button
              unstyled
              className="file-manager-icon"
              title={zh ? '刷新目录' : 'Refresh folder'}
              disabled={!current || !source}
              busy={loading}
              aria-label={zh ? '刷新目录' : 'Refresh folder'}
              onClick={() => current && void load(current)}
            >
              <ArrowClockwiseIcon size={15} />
            </Button>
            {oss && source && current ? (
              <OssPathBar
                key={JSON.stringify([source.id, current.location])}
                zh={zh}
                source={source}
                location={current.location}
                disabled={busy || loading}
                onOpen={(visit) => go({ ...visit, sourceId: current.sourceId, browseScope: current.browseScope })}
              />
            ) : null}
            {inBucket && listing?.region && (
              <span className="oss-current-region" title={listing.region}>
                {listing.region}
              </span>
            )}
            {current?.browseScope && listing ? (
              <Button
                size="compact"
                unstyled={oss}
                className={oss ? 'file-manager-icon oss-bookmark' : undefined}
                title={currentFavorite ? fail('取消收藏', 'Remove favorite') : fail('收藏目录', 'Bookmark folder')}
                aria-label={currentFavorite ? fail('取消收藏', 'Remove favorite') : fail('收藏目录', 'Bookmark folder')}
                disabled={favoriteBusy || loading}
                aria-pressed={currentFavorite}
                onClick={() => void toggleFavorite({ sourceId: current.sourceId, location: current.location, browseScope: current.browseScope! }, !currentFavorite)}
              >
                {oss ? <StarIcon size={17} weight={currentFavorite ? 'fill' : 'regular'} /> : currentFavorite ? zh ? '取消收藏' : 'Remove favorite' : zh ? '收藏目录' : 'Bookmark'}
              </Button>
            ) : null}
            {current && !bucketList ? (
              <Button
                size="compact"
                disabled={loading}
                aria-pressed={thumbnails}
                title={zh ? '仅按需读取可见小图片，可能产生流量费用' : 'Load visible small images on demand; transfer charges may apply'}
                onClick={() => {
                  if (
                    !thumbnails &&
                    source?.requesterPays &&
                    !window.confirm(zh ? '启用缩略图将按需读取可见图片，并可能由请求者承担流量和请求费用。继续吗？' : 'Visible image thumbnails may incur requester-paid traffic and request fees. Enable them?')
                  )
                    return;
                  setThumbnails((value) => !value);
                }}
              >
                {zh ? '缩略图' : 'Thumbnails'}
              </Button>
            ) : null}
            {!oss && (
              <span className="file-manager-location" title={current ? current.location.container + '/' + current.location.path : ''}>
                {source ? source.name : '—'}
                {current?.location.container ? ' / ' + current.location.container : ''}
                {current?.location.path ? ' / ' + current.location.path : ''}
              </span>
            )}
          </div>
          <div className="file-manager-actions">
            {bucketList && !source?.bucket && !source?.prefix ? (
              <Button size="compact" variant="primary" disabled={busy || loading} onClick={() => setOssDialog({ kind: 'create' })}>
                <PlusIcon size={15} aria-hidden="true" />
                {zh ? '创建 Bucket' : 'Create bucket'}
              </Button>
            ) : null}
            {current && !bucketList && prefixSearch === null ? (
              <>
                <Button
                  variant="primary"
                  size="compact"
                  disabled={!current || !listing?.canUpload || loading || busy}
                  onClick={() => (oss ? uploadOss('files') : void operation({ action: 'upload', sourceId: current.sourceId, location: current.location }, current, 'transfer'))}
                >
                  <UploadSimpleIcon size={15} aria-hidden="true" />
                  {zh ? '上传文件' : 'Upload files'}
                </Button>
                {source?.kind === 'oss' && current?.location.container ? (
                  <Button size="compact" disabled={!listing?.canUpload || loading || busy} onClick={() => uploadOss('directory')}>
                    {zh ? '上传目录' : 'Upload folder'}
                  </Button>
                ) : null}
                <Button size="compact" disabled={!current || !listing?.canCreateDirectory || loading || busy} onClick={() => current && setNamed({ kind: 'mkdir', sourceId: current.sourceId, location: current.location })}>
                  {zh ? '新建目录' : 'New folder'}
                </Button>
                {copied || canPasteOss ? (
                  <Button size="compact" disabled={!listing?.canUpload || busy || loading} onClick={() => void pasteHere()}>
                    <ClipboardTextIcon size={15} aria-hidden="true" />
                    {fail('粘贴', 'Paste')}
                  </Button>
                ) : null}
              </>
            ) : null}
            {oss ? (
              <Button unstyled className="file-manager-icon" aria-label={zh ? '传输设置' : 'Transfer settings'} title={zh ? '传输设置' : 'Transfer settings'} disabled={busy} onClick={() => setOssDialog({ kind: 'settings' })}>
                <GearSixIcon size={17} />
              </Button>
            ) : null}
            <Button size="compact" aria-pressed={jobsOpen} onClick={() => setJobsOpen((value) => !value)}>
              <ArrowsDownUpIcon size={15} aria-hidden="true" />
              {zh ? '传输队列' : 'Transfers'}
              {running ? ' (' + running + ')' : ''}
            </Button>
          </div>
        </header>
        {current && !oss ? (
          <nav className="file-manager-breadcrumbs" aria-label={zh ? '目录访问路径' : 'Visited folder path'}>
            {history.slice(0, position + 1).map((item, index) =>
              item.sourceId === current.sourceId && history.slice(index, position + 1).every((entry) => entry.sourceId === current.sourceId) ? (
                <button type="button" key={index} disabled={index === position || busy} aria-current={index === position ? 'location' : undefined} onClick={() => move(index)}>
                  {item.label}
                </button>
              ) : null,
            )}
          </nav>
        ) : null}
        {listError ? (
          <div className="file-manager-read-error" role="alert">
            <WarningCircleIcon aria-hidden="true" size={17} />
            <div>
              <strong title={failedPath ?? undefined}>
                {listError.action.kind === 'load' && listError.action.cursor
                  ? fail('加载下一页失败', 'Cannot load the next page')
                  : listError.action.kind === 'load' && listError.action.query !== null
                    ? fail('前缀搜索失败', 'Prefix search failed')
                    : fail('无法打开', 'Cannot open')}{' '}
                {failedPath}
              </strong>
              <span>{browseFailureText(listError.code, zh, errorPermission)}</span>
            </div>
            {failedSource && listError.code !== 'location_changed' && (
              <Button size="compact" disabled={busy || loading} onClick={() => retryListing(listError)}>
                {listError.code === 'page_changed' ? fail('重新加载', 'Reload') : fail('重试', 'Retry')}
              </Button>
            )}
            {failedSource?.kind === 'oss' && (
              <Button size="compact" disabled={busy || loading} onClick={() => setProfile({ kind: 'oss', source: failedSource })}>
                {fail('编辑连接', 'Edit connection')}
              </Button>
            )}
            <Button unstyled className="file-manager-icon" aria-label={fail('关闭提示', 'Dismiss error')} onClick={() => setListError(null)}>
              <XIcon size={15} />
            </Button>
          </div>
        ) : null}
        {actionError ? (
          <p role="alert" className="file-manager-error file-manager-banner">
            {actionError}
          </p>
        ) : null}
        {notice ? (
          <p role="status" className="file-manager-muted file-manager-banner">
            {notice}
          </p>
        ) : null}
        {ossClipboard ? (
          <div className="file-manager-copy-notice oss-clipboard">
            <ClipboardTextIcon size={15} aria-hidden="true" />
            <span>
              {ossClipboard.move ? fail('已剪切', 'Cut') : fail('已复制', 'Copied')} · {ossClipboard.entries.length === 1 ? ossClipboard.entries[0]!.name : fail(`${ossClipboard.entries.length} 项`, `${ossClipboard.entries.length} items`)} ·{' '}
              {fail('前往目标目录粘贴', 'Paste in a destination folder')}
            </span>
            <Button unstyled className="file-manager-icon" aria-label={fail('清空剪贴板', 'Clear file selection')} onClick={() => setOssClipboard(null)}>
              <XIcon size={14} />
            </Button>
          </div>
        ) : null}
        {copied ? (
          <div className="file-manager-copy-notice">
            <span>
              {zh ? '待复制：' : 'Copy pending: '}
              {copied.entry.name} · {zh ? '请选择目标目录并粘贴。' : 'Choose a destination folder and paste.'}
            </span>
            <Button size="compact" onClick={() => setCopied(null)}>
              {zh ? '取消复制' : 'Cancel copy'}
            </Button>
          </div>
        ) : null}
        {current && source ? (
          <>
            {inBucket ? (
              <div className="oss-controls oss-selection-toolbar oss-bucket-tools">
                <form
                  className="oss-prefix-search"
                  role="search"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!busy && !loading && prefixDraft.startsWith(source.prefix ?? '')) void load(current, { query: { prefix: prefixDraft, recursive } });
                  }}
                >
                  <input
                    type="search"
                    value={prefixDraft}
                    spellCheck={false}
                    placeholder={zh ? '输入对象前缀' : 'Object key prefix'}
                    aria-label={zh ? '对象前缀（完整 Key）' : 'Object prefix (full key)'}
                    onChange={(e) => setPrefixDraft(e.target.value)}
                  />
                  <label className="oss-recursive">
                    <input type="checkbox" checked={recursive} onChange={(event) => setRecursive(event.target.checked)} />
                    {fail('包含子目录', 'Include subfolders')}
                  </label>
                  <Button type="submit" size="compact" disabled={busy || loading || !prefixDraft.startsWith(source.prefix ?? '')}>
                    <MagnifyingGlassIcon size={14} aria-hidden="true" />
                    {zh ? '前缀搜索' : 'Search prefix'}
                  </Button>
                  {prefixSearch !== null && (
                    <Button size="compact" disabled={loading} onClick={() => void load(current, { query: null })}>
                      {zh ? '退出搜索' : 'Clear search'}
                    </Button>
                  )}
                </form>
                <div className="oss-controls">
                  <Button size="compact" disabled={busy || loading} onClick={() => setOssDialog({ kind: 'bucket' })}>
                    {zh ? 'Bucket 管理' : 'Manage bucket'}
                  </Button>
                  <Button size="compact" disabled={busy || loading} onClick={() => setOssDialog({ kind: 'versions' })}>
                    {zh ? '版本历史' : 'Version history'}
                  </Button>
                  <Button size="compact" disabled={busy || loading} onClick={() => setOssDialog({ kind: 'multipart' })}>
                    {zh ? '分片管理' : 'Multipart uploads'}
                  </Button>
                  <Button size="compact" disabled={busy || loading || !listing?.canUpload} onClick={() => setOssDialog({ kind: 'symlink' })}>
                    {zh ? '创建软链接' : 'Create symlink'}
                  </Button>
                </div>
              </div>
            ) : null}
            {inBucket && checkedEntries.length ? (
              <div className="oss-controls oss-selection-toolbar" role="group" aria-label={zh ? '已选对象操作' : 'Selected objects'}>
                <strong>
                  {checkedEntries.length} {zh ? '项已选' : 'selected'} {checkedEntries.length > ossBatchEntryLimit ? (zh ? '（同源批量操作上限 1,000 项）' : '(1,000 per same-source batch)') : ''}
                </strong>
                {checkedEntries.length === 1 && checkedEntries[0]?.kind === 'directory' && source.credentialKind !== 'sts' && (
                  <Button size="compact" disabled={busy || loading} onClick={() => setOssDialog({ kind: 'grant', entry: checkedEntries[0] })}>
                    {zh ? '签发授权码' : 'Issue code'}
                  </Button>
                )}
                <Button size="compact" disabled={busy || loading || !canTransferOss(checkedEntries)} onClick={() => copyOss(checkedEntries, false)}>
                  {fail('复制', 'Copy')}
                </Button>
                <Button size="compact" disabled={busy || loading || !canTransferOss(checkedEntries)} onClick={() => copyOss(checkedEntries, true)}>
                  {fail('剪切', 'Cut')}
                </Button>
                {checkedEntries.length === 1 && canTransferOss(checkedEntries) && (
                  <Button size="compact" disabled={busy || loading} onClick={() => ossAction('rename', checkedEntries)}>
                    {fail('重命名', 'Rename')}
                  </Button>
                )}
                <Button size="compact" disabled={busy || loading || !canDeleteOss(checkedEntries)} onClick={() => ossAction('delete', checkedEntries)}>
                  {fail('删除', 'Delete')}
                </Button>
                <Button
                  size="compact"
                  disabled={busy || loading || checkedEntries.length > ossTransferEntryLimit || checkedEntries.some((item) => item.kind !== 'file' && item.kind !== 'directory')}
                  onClick={() => void operation({ action: 'oss-download', sourceId: current.sourceId, entries: checkedEntries, selection: 'directory' }, current, 'transfer')}
                >
                  {zh ? '下载到目录' : 'Download to folder'}
                </Button>
                <Button size="compact" disabled={busy || loading || checkedEntries.length > 100 || checkedEntries.some((item) => item.kind !== 'file' || !archiveClass(item.storageClass))} onClick={() => setRestoreBatch(checkedEntries)}>
                  {zh ? '批量解冻' : 'Batch restore'}
                </Button>
                <Button size="compact" onClick={() => setChecked(new Set())}>
                  {zh ? '清除选择' : 'Clear selection'}
                </Button>
              </div>
            ) : null}
            <div className="file-manager-list-meta">
              <label className="file-manager-filter">
                <MagnifyingGlassIcon size={15} aria-hidden="true" />
                <input
                  type="search"
                  aria-label={filterLabel}
                  placeholder={filterLabel}
                  value={search}
                  onChange={(event) => {
                    setSearch(event.target.value);
                    setChecked(new Set());
                    selectionAnchor.current = null;
                    clearPreview();
                  }}
                />
              </label>
              <span className="file-manager-count" role="status">
                {loading ? (
                  fail('正在读取…', 'Loading…')
                ) : (
                  <>
                    {search.trim() ? entries.length + ' / ' : ''}
                    {listing?.entries.length ?? 0}
                    {bucketList ? fail(' 个 Bucket', ' buckets') : fail(' 项', ' items')}
                    {listing?.nextCursor && fail(' · 还有更多', ' · More available')}
                  </>
                )}
              </span>
              {prefixSearch !== null && (
                <span className="oss-current-query" title={prefixSearch.prefix}>
                  {prefixSearch.recursive ? fail('递归搜索', 'Recursive search') : fail('前缀搜索', 'Prefix search')} · {prefixSearch.prefix || fail('Bucket 根目录', 'Bucket root')}
                </span>
              )}
              <div className="file-manager-display-controls">
                {layout === 'tiles' && (
                  <div className="file-manager-tiles-toolbar">
                    {inBucket ? (
                      <label className="file-manager-tiles-select-all">
                        {selectVisibleCheckbox()}
                        <span>{zh ? '全选当前项' : 'Select visible objects'}</span>
                      </label>
                    ) : null}
                    <label className="file-manager-tiles-sort">
                      <span>{zh ? '排序' : 'Sort by'}</span>
                      <select
                        aria-label={zh ? '排序字段' : 'Sort field'}
                        value={sort.key}
                        onChange={(event) => {
                          const key = sortColumns.find(([key]) => key === event.target.value)?.[0];
                          if (key) setSort({ key, desc: false });
                        }}
                      >
                        {sortColumns.map(([key, label]) => (
                          <option key={key} value={key}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <Button size="compact" aria-label={zh ? '切换排序方向' : 'Reverse sort order'} onClick={() => toggleSort(sort.key)}>
                      {sort.desc ? (zh ? '降序 ↓' : 'Descending ↓') : zh ? '升序 ↑' : 'Ascending ↑'}
                    </Button>
                  </div>
                )}
                <div className="file-manager-view-controls" role="group" aria-label={zh ? '文件视图布局' : 'File view layout'}>
                  <Button unstyled aria-pressed={layout === 'list'} onClick={() => setLayout('list')}>
                    <ListBulletsIcon size={15} aria-hidden="true" />
                    {zh ? '列表' : 'List'}
                  </Button>
                  <Button unstyled aria-pressed={layout === 'tiles'} onClick={() => setLayout('tiles')}>
                    <GridFourIcon size={15} aria-hidden="true" />
                    {zh ? '平铺' : 'Tiles'}
                  </Button>
                </div>
              </div>
            </div>
            {listing?.notice ? <p className="file-manager-muted file-manager-banner">{oss && !zh ? 'Bucket versioning could not be confirmed as disabled. Uploads and new folders are unavailable.' : listing.notice}</p> : null}
            {!oss && (
              <p className="file-manager-muted file-manager-banner">
                {source.kind === 'webdav'
                  ? zh
                    ? 'WebDAV 无可靠 ETag 的文件只读，不能安全修改或复制。目录操作取决于服务器。'
                    : 'WebDAV files without reliable ETags are read-only. Folder operations depend on server capabilities.'
                  : zh
                    ? '本地授权目录仅允许此来源内操作，不能安全校验的链接及目录重命名不可用。'
                    : 'Local operations are limited to the authorized source. Unsafe links and directory renames are restricted.'}
              </p>
            )}
            <div
              className="file-manager-content"
              aria-busy={loading}
              onDragEnter={dragOss}
              onDragOver={dragOss}
              onDrop={dragOss}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
              }}
            >
              {dragging && canUploadHere && (
                <div className="oss-drop-zone" role="status">
                  <UploadSimpleIcon size={32} />
                  <strong>{fail('松开以上传文件或目录', 'Drop files or folders to upload')}</strong>
                  <span>{ossAddress(current.location)}</span>
                </div>
              )}
              <div
                className="file-manager-table-scroll"
                ref={listingRef}
                tabIndex={oss ? -1 : undefined}
                onContextMenu={oss ? (event) => showMenu(event) : undefined}
                onClick={(event) => {
                  if (inBucket && !(event.target as Element).closest('tr,li,button,input')) {
                    setChecked(new Set());
                    selectionAnchor.current = null;
                    clearPreview();
                    event.currentTarget.focus({ preventScroll: true });
                  }
                }}
              >
                {layout === 'list' ? (
                  <table className="file-manager-table">
                    <thead>
                      <tr>
                        {inBucket ? <th className="oss-check-cell">{selectVisibleCheckbox()}</th> : null}
                        {sortColumns.map(([key, label]) => (
                          <th key={key} aria-sort={sort.key === key ? (sort.desc ? 'descending' : 'ascending') : 'none'}>
                            <button type="button" onClick={() => toggleSort(key)}>
                              {label}
                              {sort.key === key ? (sort.desc ? ' ↓' : ' ↑') : ''}
                            </button>
                          </th>
                        ))}
                        {inBucket ? <th>{zh ? '存储类型' : 'Storage class'}</th> : null}
                        <th>{oss ? fail('操作', 'Actions') : fail('状态 / 操作', 'Status / actions')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {entries.map((item) => (
                        <tr key={entryKey(item)} {...entryEvents(item)} data-selected={(!checked.size && selected && entryKey(selected) === entryKey(item)) || checked.has(entryKey(item)) || undefined}>
                          {inBucket ? <td className="oss-check-cell">{entryCheckbox(item)}</td> : null}
                          <td>{entryName(item, current)}</td>
                          {bucketList ? (
                            <>
                              <td>{item.region}</td>
                              <td>{storageName(item.storageClass, zh)}</td>
                              <td>{dateText(item.createdAt ?? null, language)}</td>
                            </>
                          ) : (
                            <>
                              <td>{bytes(item.size)}</td>
                              <td>{dateText(item.modifiedAt, language)}</td>
                              <td>{entryNames[item.kind][zh ? 0 : 1]}</td>
                              {inBucket ? <td>{storageName(item.storageClass, zh)}</td> : null}
                            </>
                          )}
                          <td>{entryActions(item, current)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <>
                    <ul className="file-manager-tiles" aria-label={bucketList ? fail('Bucket 平铺视图', 'Bucket tiles') : fail('文件平铺视图', 'File tiles')}>
                      {entries.map((item) => (
                        <li className="file-manager-tile" key={entryKey(item)} {...entryEvents(item)} data-selected={(!checked.size && selected && entryKey(selected) === entryKey(item)) || checked.has(entryKey(item)) || undefined}>
                          <header className="file-manager-tile-header">
                            {inBucket ? entryCheckbox(item) : null}
                            {entryName(item, current)}
                          </header>
                          {bucketList ? (
                            <div className="oss-bucket-details">
                              <span>{item.region}</span>
                              {item.storageClass && <span>{storageName(item.storageClass, zh)}</span>}
                            </div>
                          ) : (
                            <dl className="file-manager-tile-metadata">
                              {item.size !== null && (
                                <>
                                  <dt>{zh ? '大小' : 'Size'}</dt>
                                  <dd>{bytes(item.size)}</dd>
                                </>
                              )}
                              {item.modifiedAt && (
                                <>
                                  <dt>{zh ? '修改时间' : 'Modified'}</dt>
                                  <dd>{dateText(item.modifiedAt, language)}</dd>
                                </>
                              )}
                              <dt>{zh ? '类型' : 'Type'}</dt>
                              <dd>{entryNames[item.kind][zh ? 0 : 1]}</dd>
                              {inBucket && item.storageClass && (
                                <>
                                  <dt>{zh ? '存储类型' : 'Storage class'}</dt>
                                  <dd>{storageName(item.storageClass, zh)}</dd>
                                </>
                              )}
                            </dl>
                          )}
                          {bucketList ? (
                            <footer className="oss-bucket-footer">
                              <span>{item.createdAt ? fail('创建于 ', 'Created ') + dateText(item.createdAt, language) : ''}</span>
                              {entryActions(item, current)}
                            </footer>
                          ) : (
                            entryActions(item, current)
                          )}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                {!entries.length ? (
                  <p className="file-manager-empty">
                    {loading
                      ? fail('读取中…', 'Loading…')
                      : search
                        ? bucketList
                          ? fail('没有匹配的 Bucket', 'No matching buckets')
                          : fail('没有匹配的已加载文件', 'No matching loaded files')
                        : bucketList
                          ? fail('此连接下没有可见的 Bucket', 'No buckets visible on this connection')
                          : prefixSearch !== null
                            ? fail('没有匹配前缀的对象', 'No objects match this prefix')
                            : canUploadHere
                              ? fail('目录为空，可将文件或目录拖到这里上传。', 'Empty folder. Drop files or folders here to upload.')
                              : fail('目录为空', 'Folder is empty')}
                  </p>
                ) : null}
                {listing?.nextCursor ? (
                  <div className="file-manager-more">
                    <Button size="compact" busy={loading} onClick={() => void load(current, { cursor: listing.nextCursor! })}>
                      {zh ? '加载更多' : 'Load more'}
                    </Button>
                  </div>
                ) : null}
              </div>
              {selected ? (
                <aside className="file-manager-preview" aria-label={zh ? '文件属性和预览' : 'Properties and preview'}>
                  <header>
                    <strong title={selected.name}>{selected.name}</strong>
                    <Button size="compact" onClick={clearPreview}>
                      {zh ? '关闭' : 'Close'}
                    </Button>
                  </header>
                  <dl>
                    <dt>{zh ? '类型' : 'Type'}</dt>
                    <dd>{entryNames[selected.kind][zh ? 0 : 1]}</dd>
                    <dt>{zh ? '大小' : 'Size'}</dt>
                    <dd>{bytes(selected.size)}</dd>
                    <dt>{zh ? '修改时间' : 'Modified'}</dt>
                    <dd>{dateText(selected.modifiedAt, language)}</dd>
                    <dt>{zh ? '来源内路径' : 'Source path'}</dt>
                    <dd>
                      {selected.location.container}/{selected.location.path}
                    </dd>
                  </dl>
                  {previewLoading ? (
                    <p role="status">{zh ? '正在读取预览…' : 'Loading preview…'}</p>
                  ) : preview?.kind === 'text' ? (
                    <>
                      <pre>{preview.text}</pre>
                      {preview.truncated ? <small>{zh ? '仅显示部分文本。' : 'Preview truncated.'}</small> : null}
                    </>
                  ) : preview?.kind === 'image' && safeImage(preview) ? (
                    <img src={safeImage(preview)!} alt={selected.name} referrerPolicy="no-referrer" onError={() => setPreview({ kind: 'unavailable', reason: fail('该图像无法安全显示。', 'The image could not be displayed safely.') })} />
                  ) : preview?.kind === 'binary' ? (
                    <FileManagerBinaryPreview preview={preview} zh={zh} />
                  ) : preview ? (
                    <p className="file-manager-muted">{preview.kind === 'unavailable' ? preview.reason : fail('该格式无法安全预览。', 'This format cannot be previewed safely.')}</p>
                  ) : selected.kind === 'file' && selected.canRead ? (
                    <Button size="compact" onClick={() => void view(selected)}>
                      {zh ? '读取预览' : 'Load preview'}
                    </Button>
                  ) : (
                    <p className="file-manager-muted">{zh ? '此项不能预览。' : 'This item cannot be previewed.'}</p>
                  )}
                </aside>
              ) : null}
            </div>
          </>
        ) : (
          <div className="file-manager-empty file-manager-welcome">
            <FolderIcon size={32} aria-hidden="true" />
            <strong>{loading ? fail('正在打开…', 'Opening…') : fail('选择文件来源', 'Select a file source')}</strong>
            <p>
              {request
                ? zh
                  ? '在左侧添加授权本地目录或云端连接，然后浏览内容。'
                  : 'Add an authorized local folder or remote connection on the left.'
                : zh
                  ? '当前窗口文件管理宿主不可用。'
                  : 'File manager host is unavailable in this window.'}
            </p>
          </div>
        )}
        {jobsOpen ? (
          <section className="file-manager-transfers" aria-label={zh ? '传输队列' : 'Transfer queue'}>
            <header>
              <strong>{zh ? '传输队列' : 'Transfers'}</strong>
              <div className="file-manager-transfer-actions">
                <span title={clearHistoryDisabledReason || undefined}>
                  <Button size="compact" disabled={Boolean(clearHistoryDisabledReason)} title={clearHistoryDisabledReason || undefined} onClick={() => clearJobHistory()}>
                    {zh ? '清理已结束记录' : 'Clear finished records'}
                  </Button>
                </span>
                <Button size="compact" disabled={busy} onClick={() => void reloadJobs()}>
                  {zh ? '刷新' : 'Refresh'}
                </Button>
              </div>
            </header>
            {jobsError ? (
              <p role="alert" className="file-manager-error">
                {jobsError}
              </p>
            ) : null}
            {jobs.length ? (
              jobs.map((job) => (
                <div className="file-manager-job" key={job.id}>
                  <span>
                    <strong>{job.title}</strong>
                    <small>
                      {statusNames[job.status][zh ? 0 : 1]} · {bytes(job.transferred)}
                      {job.total !== null ? ' / ' + bytes(job.total) : ''}
                    </small>
                    {job.destinationSourceId ? (
                      <small>
                        {sources.find((s) => s.id === job.sourceId)?.name ?? job.sourceId} → {sources.find((s) => s.id === job.destinationSourceId)?.name ?? job.destinationSourceId}
                      </small>
                    ) : null}
                    {job.moveReview ? <small>{zh ? '已验证目标内容；源尚未删除。' : 'Destination verified; source NOT deleted.'}</small> : null}
                    {job.items?.length ? <TransferDetails items={job.items} zh={zh} /> : null}
                    {job.error ? <small className="file-manager-error">{job.error}</small> : null}
                    {job.status === 'interrupted' ? (
                      <small>{zh ? '外部结果可能未知，请先检查来源和目标中的文件。清理记录不会删除文件。' : 'The external result may be unknown. Check the source and destination first. Clearing the record does not delete files.'}</small>
                    ) : null}
                  </span>
                  {job.total !== null && job.total > 0 ? <progress max={job.total} value={Math.min(job.transferred, job.total)} /> : job.status === 'running' ? <progress /> : null}
                  {job.moveReview && job.status === 'completed' ? (
                    <Button
                      size="compact"
                      disabled={busy || activeJobs}
                      onClick={async () => {
                        if (
                          window.confirm(
                            fail(
                              '确认删除原对象？系统再次验证目标与原身份。已开启版本控制时添加删除标记。暂停时会覆盖 null 版本，未开启或状态未知时可能永久删除。核验与删除之间仍可能发生并发写入。',
                              'Delete the original objects? The destination and source identity are rechecked. Enabled versioning adds a delete marker. Suspended versioning can overwrite the null version. Otherwise deletion may be permanent. Concurrent writes are possible.',
                            ),
                          ) &&
                          window.confirm(
                            fail(
                              '目标仅核验了内容字节。确认接受原 ACL、标签、元数据、存储类型不会复制的独立风险？不同意将保留来源。',
                              'Only content bytes were verified. Independently accept that original ACLs, tags, metadata and storage class were not copied? Decline to retain source objects.',
                            ),
                          ) &&
                          (await operation({ action: 'oss-confirm-move-delete', jobId: job.id, confirmed: true, acceptNonAtomic: true, acceptAttributeLoss: true }))
                        )
                          void reloadJobs();
                      }}
                    >
                      {zh ? '确认删除源对象' : 'Confirm source deletion'}
                    </Button>
                  ) : null}
                  {job.resumable && ['queued', 'running'].includes(job.status) ? (
                    <Button
                      size="compact"
                      disabled={busy}
                      onClick={async () => {
                        if (await operation({ action: 'pause', jobId: job.id })) void reloadJobs();
                      }}
                    >
                      {zh ? '暂停' : 'Pause'}
                    </Button>
                  ) : null}
                  {job.resumable && job.status === 'paused' ? (
                    <Button
                      size="compact"
                      disabled={busy}
                      onClick={async () => {
                        if (window.confirm(zh ? '确认继续此断点传输？' : 'Resume this checkpointed transfer?') && (await operation({ action: 'resume', jobId: job.id, confirmed: true }))) void reloadJobs();
                      }}
                    >
                      {zh ? '继续传输' : 'Resume'}
                    </Button>
                  ) : null}
                  {['queued', 'running', 'pausing', 'paused'].includes(job.status) ? (
                    <Button
                      size="compact"
                      disabled={busy}
                      onClick={async () => {
                        if (await operation({ action: 'cancel', jobId: job.id })) void reloadJobs();
                      }}
                    >
                      {zh ? '取消传输' : 'Cancel'}
                    </Button>
                  ) : job.status === 'interrupted' ? (
                    <span className="file-manager-job-ack" title={historyDisabledReason || undefined}>
                      <Button size="compact" disabled={Boolean(historyDisabledReason)} title={historyDisabledReason || undefined} onClick={() => clearJobHistory(job.id)}>
                        {zh ? '已核对，清理记录' : 'Checked, clear record'}
                      </Button>
                    </span>
                  ) : null}
                </div>
              ))
            ) : (
              <p className="file-manager-muted">{zh ? '暂无传输任务' : 'No transfers'}</p>
            )}
          </section>
        ) : null}
      </section>
      {profile && request ? (
        <ProfileDialog
          key={profile.source?.id ?? profile.kind}
          source={profile.source}
          zh={zh}
          request={request}
          onClose={() => setProfile(null)}
          onSaved={(item) => {
            setProfile(null);
            setCopied((previous) => (previous?.sourceId === item.id ? null : previous));
            void reloadSources().then(() => go(rootVisit(item), true));
          }}
        />
      ) : null}
      {menu && source && oss && !busy && !loading && (
        <OssContextMenu menu={menu} zh={zh} source={source} bucketList={bucketList} writable={canUploadHere} canPaste={Boolean(copied || canPasteOss)} onClose={() => setMenu(null)} onAction={ossAction} />
      )}
      {request && source && current && textEdit ? <OssTextEditorDialog zh={zh} source={source} location={current.location} entry={textEdit} request={request} onClose={() => setTextEdit(null)} onChanged={() => void load(current)} /> : null}
      {request && source && current && restoreBatch ? <OssRestoreBatchDialog zh={zh} source={source} entries={restoreBatch} request={request} onClose={() => setRestoreBatch(null)} onChanged={() => void load(current)} /> : null}
      {request && source && current && ossDialog ? (
        ossDialog.kind === 'versions' ? (
          <OssVersionDialog zh={zh} source={source} location={current.location} target={ossDialog} request={request} onClose={() => setOssDialog(null)} onChanged={() => void load(current)} />
        ) : (
          <OssManagementDialog zh={zh} source={source} location={current.location} target={ossDialog} request={request} onClose={() => setOssDialog(null)} onChanged={() => void load(current)} />
        )
      ) : null}
      {request && source && current && batch ? (
        <OssBatchDialog
          zh={zh}
          source={source}
          location={batch.destination ?? current.location}
          entries={batch.entries}
          action={batch.action}
          intent={batch.intent}
          request={request}
          onClose={() => setBatch(null)}
          onChanged={(result) => {
            if (batch.intent === 'paste' && result.summary.copied > 0) setOssClipboard(null);
            void load(current);
          }}
        />
      ) : null}
      {named ? (
        <NameDialog
          action={named}
          sources={sources}
          zh={zh}
          busy={busy}
          error={actionError}
          onClose={() => {
            if (!busy) {
              setNamed(null);
              setActionError('');
            }
          }}
          onSubmit={(name) => void namedSubmit(name)}
        />
      ) : null}
    </section>
  );
}
