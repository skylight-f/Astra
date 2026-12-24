import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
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
  OssEndpointMode,
  OssConnectionCode,
} from '@astra/shared';
import { FolderIcon } from '@phosphor-icons/react/dist/csr/Folder';
import { ListBulletsIcon } from '@phosphor-icons/react/dist/csr/ListBullets';
import { GridFourIcon } from '@phosphor-icons/react/dist/csr/GridFour';
import { FileIcon } from '@phosphor-icons/react/dist/csr/File';
import { HardDriveIcon } from '@phosphor-icons/react/dist/csr/HardDrive';
import { CloudIcon } from '@phosphor-icons/react/dist/csr/Cloud';
import { ArrowLeftIcon } from '@phosphor-icons/react/dist/csr/ArrowLeft';
import { ArrowClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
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
type SortKey = 'name' | 'size' | 'modifiedAt' | 'kind';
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
const officePreviewExtension = /\.(?:doc|dot|wps|wpt|docx|dotx|docm|dotm|rtf|ppt|pptx|pptm|ppsx|ppsm|pps|potx|potm|dpt|dps|xls|xlt|et|xlsx|xltx|csv|xlsm|xltm|pdf)$/iu;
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
function listingOf(response: FileManagerResponse): FileManagerListing {
  if (response && typeof response === 'object' && !Array.isArray(response) && 'entries' in response && 'canUpload' in response && Array.isArray(response.entries)) return response;
  throw new Error('invalid listing');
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

const ossConnectionMessages: Record<OssConnectionCode, [string, string]> = {
  ok: ['只读列表请求成功。连接与对应读取权限已验证；未保存配置，未验证写权限。', 'Read-only list request succeeded. Configuration was not saved; write permission was not tested.'],
  configuration: ['连接配置无法核验，请检查授权码、连接方式及确认项。', 'Check the grant code, connection mode and confirmations.'],
  region: ['地域格式不正确，请填写 OSS 地域，如 oss-cn-hangzhou；内网由连接方式选择。', 'Use an OSS region such as oss-cn-hangzhou; select Internal separately.'],
  endpoint: ['Endpoint 与地域或连接方式不匹配。公网可留空（自动选择地域地址）；内网或 CNAME 需指定 Bucket。', 'Endpoint must match region and mode. Leave public endpoint blank for the region default; Internal/CNAME require a bucket.'],
  bucket: ['Bucket 名称格式不正确，请检查小写字母、数字与连字符。', 'Check the bucket name (lowercase letters, digits and hyphens).'],
  prefix: ['授权前缀必须指定 Bucket，以 / 结尾且不以前导 / 开头。', 'A prefix needs a bucket, a trailing slash and no leading slash.'],
  credentials: ['访问密钥无效、含首尾空格或需要重新填写。', 'Access keys are invalid, have surrounding spaces, or must be re-entered.'],
  sts: ['未提供有效的 STS Token 或过期时间，或与永久密钥混用。', 'STS token or expiry is missing/invalid, or mixed with permanent keys.'],
  storage: ['本机安全存储不可用，请检查系统钥匙串和 Astra 数据目录权限。', 'Secure local storage unavailable. Check system keychain and Astra data-directory permissions.'],
  busy: ['该来源正在使用，或存在尚未核对的旧传输；请先处理传输记录，系统不会自动重发。', 'The source is busy or has unresolved transfers. Review the transfer history first; operations are not replayed automatically.'],
  save_unknown: ['本机配置写入结果未确认。请关闭弹窗后刷新来源核对，不要直接重复保存。', 'Local save result is unconfirmed. Close and refresh sources before trying again.'],
  dns: ['DNS 无法解析端点，请检查网络和连接方式。', 'DNS lookup failed. Check networking and connection mode.'],
  tls: ['HTTPS 证书未通过校验；检查端点和系统信任，不要关闭证书校验。', 'HTTPS certificate verification failed. Check endpoint and system trust; do not disable verification.'],
  network: ['无法建立或维持网络连接；内网端点需要可达的授权网络。', 'Network connection failed. Internal endpoints require an authorized reachable network.'],
  timeout: ['连接测试超时，未确认连接成功。', 'Connection test timed out; success is unconfirmed.'],
  redirect: ['端点返回重定向，已停止请求。请检查地域与连接方式。', 'Endpoint redirected. Request stopped; check region and mode.'],
  access_denied: ['OSS 拒绝当前读取操作。', 'OSS denied the requested read operation.'],
  signature: ['OSS 签名不匹配或系统时间异常，请核对密钥、地域和系统时间。', 'OSS signature mismatch or clock skew. Check keys, region and system time.'],
  bucket_missing: ['指定 Bucket 不存在或未能访问，请核对名称与地域。', 'Bucket missing or inaccessible. Check bucket and region.'],
  service: ['OSS 服务暂未完成请求，请稍后手动测试。', 'OSS service could not finish the request. Test again later.'],
  unknown: ['结果未确认，请核对配置或本机权限。未自动重复请求。', 'Result unconfirmed. Check configuration or local permissions. No automatic retry.'],
};

function RemoteProfileDialog({ editor, zh, request, onClose, onSaved }: { editor: ProfileEditor; zh: boolean; request: Request; onClose(): void; onSaved(source: FileManagerSource): void }) {
  const old = editor.source;
  const [form, setForm] = useState({
    name: old?.name ?? '',
    endpoint: old?.endpoint ?? '',
    username: old?.username ?? '',
    region: old?.region ?? '',
    bucket: old?.bucket ?? '',
    password: '',
    certificatePem: '',
    accessKeyId: '',
    accessKeySecret: '',
    stsToken: '',
    prefix: old?.prefix ?? '',
    endpointMode: old?.endpointMode ?? 'public',
    expiresAt: old?.requiresSecureReauthorization ? '' : (old?.expiresAt ?? ''),
    authorizationCode: '',
  });
  const [removeCertificate, setRemoveCertificate] = useState(false);
  const [requesterPays, setRequesterPays] = useState(old?.requesterPays ?? false);
  const [importCode, setImportCode] = useState(false);
  const initial = useRef(JSON.stringify(form));
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [testSuccess, setTestSuccess] = useState('');
  const [saveUnknown, setSaveUnknown] = useState(false);
  const [testing, setTesting] = useState(false);
  const submitting = useRef(false);
  function set(key: keyof typeof form, value: string) {
    setForm((current) => ({ ...current, [key]: value }));
    setError('');
    setTestSuccess('');
  }
  function close() {
    if (!busy && ((JSON.stringify(form) === initial.current && !removeCertificate && requesterPays === (old?.requesterPays ?? false)) || window.confirm(zh ? '连接配置尚未保存，确认放弃？' : 'Discard unsaved connection configuration?')))
      onClose();
  }
  function validHttps(input: string, optional = false) {
    if (!input.trim()) return optional;
    try {
      const url = new URL(input);
      return url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.search;
    } catch {
      return false;
    }
  }
  const web = editor.kind === 'webdav';
  let webHostChanged = false;
  try {
    webHostChanged = Boolean(web && old?.endpoint && validHttps(form.endpoint) && new URL(old.endpoint).origin !== new URL(form.endpoint).origin);
  } catch {
    /* invalid input is blocked */
  }
  const ossHostChanged = Boolean(
    !web &&
    old &&
    (form.region.trim() !== old.region ||
      form.endpoint.trim() !== (old.endpoint ?? '') ||
      form.bucket.trim() !== (old.bucket ?? '') ||
      form.prefix !== (old.prefix ?? '') ||
      form.endpointMode !== (old.endpointMode ?? 'public') ||
      requesterPays !== (old.requesterPays ?? false)),
  );
  const reauthorize = old?.requiresSecureReauthorization === true;
  const needWebPassword = webHostChanged || reauthorize;
  const needOssKeys = reauthorize || !old?.hasCredential || ossHostChanged;
  const needSts = Boolean(reauthorize && old?.credentialKind === 'sts');
  const freshOssKeys = Boolean(form.accessKeyId.trim() && form.accessKeySecret.trim() && (!needSts || (form.stsToken.trim() && form.expiresAt.trim())) && (!form.stsToken || form.expiresAt.trim()));

  const valid = Boolean(
    form.name.trim() &&
    (web
      ? validHttps(form.endpoint) && (!needWebPassword || form.password || (reauthorize && !form.username.trim()))
      : validHttps(form.endpoint, true) &&
        (importCode ? Boolean(form.authorizationCode) : form.region.trim() && ((!needOssKeys && !form.accessKeyId && !form.accessKeySecret && !form.stsToken && form.expiresAt === (old?.expiresAt ?? '')) || freshOssKeys))),
  );
  async function connect(test = false) {
    if (!valid || submitting.current || (!test && saveUnknown)) return;
    if (
      reauthorize &&
      !test &&
      !window.confirm(
        zh
          ? '旧凭据不再可信。确认使用重新填写的凭据？旧记录将保留在受保护的备份中；旧断点必须人工核对，不会自动恢复。'
          : 'Old credentials are no longer trusted. Confirm re-entry? The old record is retained in a protected backup; legacy transfers require manual review.',
      )
    )
      return;
    if (
      !web &&
      (importCode || form.endpointMode === 'cname') &&
      !window.confirm(zh ? '确认该 HTTPS OSS 连接方式和地址由你授权；不会自动信任授权码内地址。' : 'Confirm that this HTTPS OSS connection method and address are authorized. Addresses in a grant code are not automatically trusted.')
    )
      return;
    if (!web && requesterPays && !old?.requesterPays && !window.confirm(zh ? '启用请求者付费可能产生 OSS 请求与流量费用，确认？' : 'Requester Pays may incur OSS request and traffic charges. Enable?')) return;
    if (
      test &&
      !window.confirm(
        zh ? '向当前配置的 OSS HTTPS 端点发起一次只读列表请求（可能产生请求费），不保存凭据，确认？' : 'Send a read-only list request to the configured OSS HTTPS endpoint (request charges may apply), without saving credentials?',
      )
    )
      return;
    submitting.current = true;
    setTesting(test);
    setBusy(true);
    setError('');
    setTestSuccess('');
    const input: FileManagerRemoteInput = web
      ? {
          id: old?.id,
          ...(reauthorize && !test ? { confirmSecureCredentialMigration: true as const } : {}),
          kind: 'webdav',
          name: form.name.trim(),
          endpoint: form.endpoint.trim(),
          username: form.username.trim(),
          ...(form.password || reauthorize ? { password: form.password } : {}),
          ...(removeCertificate ? { certificatePem: '' } : form.certificatePem.trim() ? { certificatePem: form.certificatePem.trim() } : {}),
        }
      : {
          id: old?.id,
          ...(reauthorize && !test ? { confirmSecureCredentialMigration: true as const } : {}),
          kind: 'oss',
          name: form.name.trim(),
          region: importCode ? '' : form.region.trim(),
          endpoint: form.endpoint.trim() || undefined,
          endpointMode: form.endpointMode as OssEndpointMode,
          requesterPays,
          ...(requesterPays ? { acceptRequesterPays: true as const } : {}),
          ...(importCode || form.endpointMode === 'cname' ? { confirmEndpoint: true as const } : {}),
          ...(importCode
            ? { authorizationCode: form.authorizationCode }
            : {
                bucket: form.bucket.trim() || '',
                prefix: form.prefix,
                ...(form.accessKeyId ? { accessKeyId: form.accessKeyId, accessKeySecret: form.accessKeySecret, stsToken: form.stsToken, expiresAt: form.stsToken ? form.expiresAt : undefined } : {}),
              }),
        };
    try {
      const response = await request(test && input.kind === 'oss' ? { action: 'test-oss-source', input, confirmed: true } : { action: 'save-source', input });
      if (response && typeof response === 'object' && !Array.isArray(response) && 'kind' in response && response.kind === 'oss-connection-diagnostic') {
        let message = ossConnectionMessages[response.code]?.[zh ? 0 : 1] ?? ossConnectionMessages.unknown[zh ? 0 : 1];
        if (response.permission === 'list-buckets') message += zh ? ' 检查权限：ListBuckets；若仅授权某个 Bucket，请指定该 Bucket。' : ' Permission tested: ListBuckets. For bucket-only RAM grants, specify the bucket.';
        if (response.permission === 'list-objects') message += zh ? ' 检查权限：指定范围的 ListObjects。' : ' Permission tested: ListObjects within the configured scope.';
        if (test && response.code === 'ok') setTestSuccess(message);
        else {
          if (!test && (response.code === 'save_unknown' || response.code === 'unknown')) setSaveUnknown(true);
          setError(message);
        }
        return;
      }
      if (test) throw new Error('test result not confirmed');
      const source = sourceOf(response);
      if (!source) throw new Error('not saved');
      onSaved(source);
    } catch {
      if (!test && !web) setSaveUnknown(true);
      setError(test ? (zh ? '测试结果未确认，没有自动重复测试。' : 'Test result unconfirmed. No automatic retry.') : zh ? '保存结果未确认。请刷新来源核对，不要直接重复保存。' : 'Save result unconfirmed. Refresh sources before retrying.');
    } finally {
      submitting.current = false;
      setTesting(false);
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
      title={(old ? (zh ? '编辑' : 'Edit ') : zh ? '添加' : 'Add ') + names[editor.kind][zh ? 0 : 1]}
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
      submitBusy={busy && !testing}
      submitBusyLabel={zh ? '正在保存…' : 'Saving…'}
      submitLabel={zh ? '保存连接' : 'Save connection'}
      submitDisabled={!valid || saveUnknown || testing}
      footerLeading={
        !web ? (
          <Button type="button" disabled={!valid || busy} busy={testing} busyLabel={zh ? '正在测试…' : 'Testing…'} onClick={() => void connect(true)}>
            {zh ? '测试连接（只读）' : 'Test connection (read-only)'}
          </Button>
        ) : undefined
      }
      footerStatus={
        error || saveUnknown || testSuccess ? (
          <div className="file-manager-connection-feedback">
            {saveUnknown ? (
              <p role="alert" className="file-manager-error">
                {zh ? '无法确认上次保存；请关闭弹窗并刷新来源后再编辑，避免重复创建。' : 'Previous save unconfirmed. Close and refresh sources before editing to avoid duplicates.'}
              </p>
            ) : null}
            {testSuccess ? (
              <p role="status" className="file-manager-connection-success">
                {testSuccess}
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="file-manager-error">
                {error}
              </p>
            ) : null}
          </div>
        ) : undefined
      }
      onClose={close}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void connect();
      }}
    >
      <div className="file-manager-form">
        {label(zh ? '名称' : 'Name', 'name', 'text', '', true)}
        {web ? (
          <>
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
          </>
        ) : (
          <>
            <label className="file-manager-checkbox">
              <input
                type="checkbox"
                checked={importCode}
                onChange={(e) => {
                  setImportCode(e.target.checked);
                  setTestSuccess('');
                  setError('');
                }}
              />
              {zh ? '通过临时授权码连接' : 'Connect with temporary grant code'}
            </label>
            <label>
              {zh ? '连接方式' : 'Endpoint mode'}
              <select value={form.endpointMode} onChange={(e) => set('endpointMode', e.target.value)}>
                <option value="public">{zh ? '公网' : 'Public'}</option>
                <option value="internal">{zh ? '内网' : 'Internal'}</option>
                <option value="cname">{zh ? '自定义域名（CNAME）' : 'Custom domain (CNAME)'}</option>
              </select>
            </label>
            {label(zh ? 'HTTPS Endpoint（可选）' : 'HTTPS endpoint (optional)', 'endpoint', 'url')}
            <small>
              {zh ? '公网建议留空，根据 Region 自动选择；不要填写 Bucket 子域名。内网或自定义域需指定 Bucket。' : 'For public access leave blank to use Region. Do not enter a bucket subdomain. Internal/custom domains require a bucket.'}
            </small>
            {importCode ? (
              label(zh ? '临时授权码' : 'Temporary grant code', 'authorizationCode', 'password')
            ) : (
              <>
                {label(zh ? '地域 Region' : 'Region', 'region', 'text', 'oss-cn-hangzhou', true)}
                {label(zh ? '指定 Bucket（可选）' : 'Bucket (optional)', 'bucket')}
                {label(zh ? '授权前缀（可选，原始 Key）' : 'Authorized prefix (optional, exact key)', 'prefix')}
                {label('AccessKey ID', 'accessKeyId', 'password', old?.hasCredential && !reauthorize ? (zh ? '已保存，留空保留' : 'Saved; leave blank to retain') : '', needOssKeys)}
                {label('AccessKey Secret', 'accessKeySecret', 'password', '', needOssKeys)}
                {label(needSts ? (zh ? 'STS Token（必填）' : 'STS token (required)') : zh ? 'STS Token（可选，更换密钥时填写）' : 'STS token (optional, with new keys)', 'stsToken', 'password', '', needSts)}
                {label(zh ? 'STS 过期时间（ISO 8601）' : 'STS expiry (ISO 8601)', 'expiresAt', 'text', '2026-12-31T12:00:00Z', needSts || Boolean(form.stsToken))}
              </>
            )}
            <label className="file-manager-checkbox">
              <input
                type="checkbox"
                checked={requesterPays}
                onChange={(e) => {
                  setRequesterPays(e.target.checked);
                  setTestSuccess('');
                  setError('');
                }}
              />
              {zh ? '请求者付费（可能产生费用）' : 'Requester Pays (may incur charges)'}
            </label>
            {old?.credentialKind ? (
              <small>
                {old.credentialKind.toUpperCase()}
                {old.expiresAt ? ' · ' + old.expiresAt : ''}
              </small>
            ) : null}
          </>
        )}
        {web && old?.hasTrustedCertificate ? (
          <label className="file-manager-checkbox">
            <input type="checkbox" checked={removeCertificate} onChange={(event) => setRemoveCertificate(event.target.checked)} />
            {zh ? '移除已保存的 CA 证书' : 'Remove saved CA certificate'}
          </label>
        ) : null}
        {needWebPassword ? <p className="file-manager-muted">{zh ? '变更 WebDAV 主机时必须重新填写密码。' : 'Enter the password again when changing the WebDAV host.'}</p> : null}
        {ossHostChanged ? <p className="file-manager-muted">{zh ? '更改 OSS 区域或端点时必须重新填写访问凭据。' : 'Enter access keys again when changing the OSS region or endpoint.'}</p> : null}
        {!web && form.accessKeyId ? <p className="file-manager-muted">{zh ? '更换访问密钥时留空 STS Token 将清除旧临时令牌。' : 'Leaving STS token empty when replacing keys clears the old temporary token.'}</p> : null}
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
    [listError, setListError] = useState('');
  useEffect(() => {
    thumbnailCacheEpoch.current++;
    thumbnailCache.current.clear();
    return () => {
      thumbnailCacheEpoch.current++;
      thumbnailCache.current.clear();
    };
  }, [listing, current?.sourceId, current?.browseScope, thumbnails, request]);
  const [layout, setLayout] = useState<Layout>('list');
  const [search, setSearch] = useState(''),
    [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'name', desc: false });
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
  const [batch, setBatch] = useState<{ action: OssBatchAction; entries: FileManagerEntry[] } | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [prefixDraft, setPrefixDraft] = useState(''),
    [prefixSearch, setPrefixSearch] = useState<string | null>(null);
  const prefixRef = useRef<string | null>(null);
  const [copied, setCopied] = useState<{ sourceId: string; entry: FileManagerEntry } | null>(null);
  const [crossSelection, setCrossSelection] = useState<{ sourceId: string; entries: FileManagerEntry[]; move: boolean } | null>(null);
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
    setListError('');
    setActionError('');
    setNotice('');
    try {
      const next = listingOf(await request({ action: 'list', sourceId: visit.sourceId, location: visit.location, ...(visit.browseScope ? { expectedBrowseScope: visit.browseScope } : {}) }));
      if (seq !== listEpoch.current || disposed.current) return;
      if (visit.browseScope && next.browseScope !== visit.browseScope) throw Error('source changed');
      const actual = { ...visit, browseScope: next.browseScope };
      if (currentRef.current?.sourceId !== actual.sourceId || currentRef.current?.browseScope !== actual.browseScope) setThumbnails(false);
      setChecked(new Set());
      prefixRef.current = null;
      setPrefixSearch(null);
      setPrefixDraft(actual.location.path);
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
    } catch {
      if (seq === listEpoch.current) void reloadSources();
      if (seq === listEpoch.current) setListError(zh ? '目标位置无法读取，仍保留上次成功浏览的位置。' : 'Could not open the target. The last successfully browsed folder is retained.');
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
      setListError(zh ? '来源配置已变化，请从资源来源重新打开。' : 'Source settings changed. Open it from Sources again.');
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
        setLoading(false);
        setSelected(null);
        setPreview(null);
        setPreviewLoading(false);
        setCopied(null);
        setChecked(new Set());
      }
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
    async (visit: Visit, append = false, cursor?: string) => {
      if (!request) return;
      const seq = ++listEpoch.current;
      if (!append) {
        setChecked(new Set());
        previewEpoch.current++;
        cancelPreview();
        setSelected(null);
        setPreview(null);
        setPreviewLoading(false);
      }
      setLoading(true);
      setListError('');
      try {
        const query = prefixRef.current;
        const raw = await request(
          query !== null
            ? { action: 'oss-manage', sourceId: visit.sourceId, operation: { kind: 'search', location: { container: visit.location.container, path: query }, cursor: append ? cursor : undefined } }
            : { action: 'list', sourceId: visit.sourceId, location: visit.location, cursor: append ? cursor : undefined, ...(visit.browseScope ? { expectedBrowseScope: visit.browseScope } : {}) },
        );
        const next =
          query !== null && raw && typeof raw === 'object' && !Array.isArray(raw) && 'kind' in raw && raw.kind === 'search'
            ? { entries: raw.entries, nextCursor: raw.nextCursor, canCreateDirectory: false, canUpload: false }
            : listingOf(raw);
        if (seq !== listEpoch.current || !sameVisit(currentRef.current, visit)) return;
        if (query === null && visit.browseScope && next.browseScope !== visit.browseScope) throw Error('source changed');
        setListing((previous) => {
          if (!append || !previous) return next;
          const merged = new Map(previous.entries.map((item) => [entryKey(item), item]));
          for (const item of next.entries) merged.set(entryKey(item), item);
          return { ...next, entries: [...merged.values()], nextCursor: next.nextCursor === cursor ? null : next.nextCursor };
        });
      } catch {
        if (seq === listEpoch.current) void reloadSources();
        if (seq === listEpoch.current && sameVisit(currentRef.current, visit))
          setListError(zh ? '读取目录失败，请检查连接或权限后重试。已读取结果不会被其他来源覆盖。' : 'Could not read folder. Check connection and access; existing results are preserved.');
      } finally {
        if (seq === listEpoch.current) setLoading(false);
      }
    },
    [request, zh, cancelPreview, reloadSources],
  );
  useEffect(() => {
    if (current && !source && !sourceLoading && !sourceError) {
      setHistory([]);
      setPosition(-1);
      clearPreview();
    }
  }, [current, source, sourceLoading, sourceError]);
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
    return (listing?.entries ?? [])
      .filter((item) => !term || item.name.toLocaleLowerCase().includes(term))
      .sort((a, b) => {
        const left = a[sort.key],
          right = b[sort.key];
        if (left === null) return right === null ? 0 : 1;
        if (right === null) return -1;
        const result = typeof left === 'number' && typeof right === 'number' ? left - right : String(left).localeCompare(String(right), language, { numeric: true });
        return sort.desc ? -result : result;
      });
  }, [listing, search, sort, language]);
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
  async function operation(action: FileManagerRequest, visit?: Visit, kind: 'mutation' | 'transfer' | 'other' = 'other') {
    if (!request || actionActive.current) return false;
    actionActive.current = true;
    setBusy(true);
    setActionError('');
    setNotice('');
    try {
      const result = await request(action);
      if (disposed.current) return false;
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
          if (visit) transferTargets.current.set(job.id, visit);
          setJobsOpen(true);
          void reloadJobs();
          setNotice(fail('已加入传输队列，可查看真实进度。', 'Added to transfer queue. Check actual progress.'));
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
      if (crossSelection?.sourceId === item.id) setCrossSelection(null);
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
    const cross =
      named.kind === 'copy' && named.copied && named.copied.sourceId !== named.sourceId && sources.find((item) => item.id === named.copied!.sourceId)?.kind === 'oss' && sources.find((item) => item.id === named.sourceId)?.kind === 'oss';
    if (
      cross &&
      !window.confirm(
        fail(
          '确认跨 OSS 来源复制？将由本机读取源数据并写入目标，额外产生网络流量、请求与存储费用；目标不会覆盖。仅复制对象字节，不保留原 ACL、标签、元数据、存储类型。',
          'Copy between OSS sources? Data streams through this computer, incurring request, transfer and storage charges; existing objects will not be overwritten. Only object bytes are copied, not original attributes.',
        ),
      )
    )
      return;
    const effective: FileManagerRequest = cross
      ? { action: 'oss-transfer-copy', sourceId: named.copied!.sourceId, entries: [named.copied!.entry], destinationSourceId: named.sourceId, destination: named.location, name, move: false, confirmed: true, acceptCosts: true }
      : action;
    if (await operation(effective, visit, named.kind === 'copy' ? 'transfer' : 'mutation')) {
      if (named.kind === 'copy') setCopied(null);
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
  const checkedEntries = (listing?.entries ?? []).filter((item) => checked.has(entryKey(item)));
  const oss = source?.kind === 'oss';
  const nameColumn = zh ? '名称' : 'Name';
  const sortColumns: [SortKey, string][] = [
    ['name', nameColumn],
    ['size', zh ? '大小' : 'Size'],
    ['modifiedAt', zh ? '修改时间' : 'Modified'],
    ['kind', zh ? '类型' : 'Type'],
  ];
  function selectVisibleCheckbox() {
    return (
      <input
        type="checkbox"
        aria-label={zh ? '全选已显示对象' : 'Select visible objects'}
        checked={entries.length > 0 && entries.every((item) => checked.has(entryKey(item)))}
        onChange={(e) =>
          setChecked((old) => {
            const next = new Set(old);
            for (const item of entries) {
              if (e.target.checked) next.add(entryKey(item));
              else next.delete(entryKey(item));
            }
            return next;
          })
        }
      />
    );
  }
  function entryCheckbox(item: FileManagerEntry) {
    return (
      <input
        type="checkbox"
        aria-label={(zh ? '选择 ' : 'Select ') + item.name}
        checked={checked.has(entryKey(item))}
        onChange={(e) =>
          setChecked((old) => {
            const next = new Set(old);
            if (e.target.checked) next.add(entryKey(item));
            else next.delete(entryKey(item));
            return next;
          })
        }
      />
    );
  }
  function entryName(item: FileManagerEntry, current: Visit) {
    return (
      <button className="file-manager-file-name" type="button" title={item.name} onClick={() => (item.kind === 'directory' || item.kind === 'bucket' ? openEntry(item) : select(item))}>
        {item.kind === 'directory' || item.kind === 'bucket' ? (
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
  function entryActions(item: FileManagerEntry, current: Visit, source: FileManagerSource) {
    return (
      <div className="file-manager-row-actions">
        {oss && (item.kind === 'bucket' || (item.kind === 'file' && item.identity)) ? (
          <>
            {item.kind === 'file' ? (
              <Button size="compact" disabled={busy} onClick={() => setOssDialog({ kind: 'versions', entry: item })}>
                {zh ? '版本' : 'Versions'}
              </Button>
            ) : null}
            <Button size="compact" disabled={busy} onClick={() => setOssDialog({ kind: item.kind === 'bucket' ? 'bucket' : 'object', entry: item })}>
              {zh ? '管理 / 属性' : 'Manage / properties'}
            </Button>
          </>
        ) : null}
        {oss && item.kind === 'file' && item.canRead && item.identity && officePreviewExtension.test(item.location.path) ? (
          <Button
            size="compact"
            disabled={busy || loading || source.endpointMode !== 'cname' || Boolean(source.requesterPays) || item.size === null || item.size > 200_000_000}
            title={
              source.endpointMode !== 'cname'
                ? zh
                  ? '需配置同地域 IMM 及 OSS HTTPS 自定义域名'
                  : 'Requires same-region IMM and custom HTTPS OSS domain'
                : source.requesterPays
                  ? zh
                    ? '请求者付费来源暂不支持在线预览'
                    : 'Requester Pays sources do not support online preview'
                  : item.size === null || item.size > 200_000_000
                    ? zh
                      ? '仅支持已核验且不超过 200 MB 的对象'
                      : 'Requires a verified object of at most 200 MB'
                    : zh
                      ? '通过 IMM 只读在线预览；可能产生费用，需明确确认'
                      : 'Read-only IMM online preview; may incur charges, confirmation required'
            }
            onClick={() => operation({ action: 'oss-office-preview', sourceId: current.sourceId, entry: item, confirmed: true, acceptCosts: true })}
          >
            {zh ? 'Office / PDF 在线预览' : 'Office / PDF online preview'}
          </Button>
        ) : null}
        {oss && item.kind === 'file' && item.canRead && item.identity && item.size !== null && item.size <= 5 * 1024 * 1024 ? (
          <Button size="compact" disabled={busy || loading} onClick={() => setTextEdit(item)}>
            {zh ? '文本编辑 / 另存' : 'Text edit / save as'}
          </Button>
        ) : null}
        {item.kind === 'file' && item.canRead ? (
          <Button size="compact" disabled={busy} onClick={() => void view(item)}>
            {zh ? '预览' : 'Preview'}
          </Button>
        ) : null}
        {item.kind === 'file' && item.canRead ? (
          <Button
            size="compact"
            disabled={busy}
            onClick={() => void operation(oss ? { action: 'oss-download', sourceId: current.sourceId, entries: [item], selection: 'file' } : { action: 'download', sourceId: current.sourceId, entry: item }, current, 'transfer')}
          >
            {zh ? '下载' : 'Download'}
          </Button>
        ) : null}
        {item.canCopy === true ? (
          <Button
            size="compact"
            disabled={busy}
            onClick={() => {
              setCopied({ sourceId: current.sourceId, entry: item });
              setNotice(fail('已选择待复制文件。', 'File selected for copying.'));
            }}
          >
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
    <section className="file-manager-workspace" aria-label={zh ? '文件管理' : 'File manager'}>
      <aside className="file-manager-sidebar" aria-label={zh ? '文件来源' : 'File sources'}>
        <div className="file-manager-sidebar-head">
          <h2>{zh ? '资源来源' : 'Sources'}</h2>
          <Button size="compact" aria-label={zh ? '刷新来源' : 'Refresh sources'} busy={sourceLoading} onClick={() => void reloadSources()}>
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
              <Button size="compact" disabled={favoriteBusy} onClick={() => void refreshFavorites()} aria-label={zh ? '刷新收藏' : 'Refresh favorites'}>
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
                          <small title={item.detail}>
                            {item.detail}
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
      <section className="file-manager-main">
        <header className="file-manager-toolbar">
          <div className="file-manager-navigation">
            <Button size="compact" disabled={loading || backIndex === undefined} aria-label={zh ? '返回上个位置' : 'Back'} onClick={() => backIndex !== undefined && move(backIndex)}>
              <ArrowLeftIcon size={15} />
            </Button>
            <Button size="compact" disabled={loading || forwardIndex === undefined} aria-label={zh ? '前进' : 'Forward'} onClick={() => forwardIndex !== undefined && move(forwardIndex)}>
              →
            </Button>
            <Button size="compact" disabled={!current || !source} busy={loading} aria-label={zh ? '刷新目录' : 'Refresh folder'} onClick={() => current && void load(current)}>
              <ArrowClockwiseIcon size={15} />
            </Button>
            {current?.browseScope && listing ? (
              <Button
                size="compact"
                disabled={favoriteBusy || loading}
                aria-pressed={currentFavorite}
                onClick={() => void toggleFavorite({ sourceId: current.sourceId, location: current.location, browseScope: current.browseScope! }, !currentFavorite)}
              >
                {currentFavorite ? (zh ? '取消收藏' : 'Remove favorite') : zh ? '收藏目录' : 'Bookmark'}
              </Button>
            ) : null}
            <Button
              size="compact"
              disabled={!current || loading}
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
            <span className="file-manager-location" title={current ? current.location.container + '/' + current.location.path : ''}>
              {source ? source.name : '—'}
              {current?.location.container ? ' / ' + current.location.container : ''}
              {current?.location.path ? ' / ' + current.location.path : ''}
            </span>
          </div>
          <div className="file-manager-actions">
            <Button
              variant="primary"
              size="compact"
              disabled={!current || !listing?.canUpload || loading || busy}
              onClick={() =>
                current &&
                void operation(
                  source?.kind === 'oss' ? { action: 'oss-upload', sourceId: current.sourceId, location: current.location, selection: 'files' } : { action: 'upload', sourceId: current.sourceId, location: current.location },
                  current,
                  'transfer',
                )
              }
            >
              {zh ? '上传' : 'Upload'}
            </Button>
            {source?.kind === 'oss' && current?.location.container ? (
              <Button
                size="compact"
                disabled={!listing?.canUpload || loading || busy}
                onClick={() => void operation({ action: 'oss-upload', sourceId: current.sourceId, location: current.location, selection: 'directory' }, current, 'transfer')}
              >
                {zh ? '上传目录' : 'Upload folder'}
              </Button>
            ) : null}
            <Button size="compact" disabled={!current || !listing?.canCreateDirectory || loading || busy} onClick={() => current && setNamed({ kind: 'mkdir', sourceId: current.sourceId, location: current.location })}>
              {zh ? '新建目录' : 'New folder'}
            </Button>
            <Button size="compact" disabled={!current || !listing?.canUpload || !copied || busy || loading} onClick={() => current && copied && setNamed({ kind: 'copy', sourceId: current.sourceId, location: current.location, copied })}>
              {zh ? '粘贴副本' : 'Paste copy'}
            </Button>
            <Button size="compact" aria-pressed={jobsOpen} onClick={() => setJobsOpen((value) => !value)}>
              {zh ? '传输队列' : 'Transfers'}
              {running ? ' (' + running + ')' : ''}
            </Button>
          </div>
        </header>
        {current ? (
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
        {crossSelection ? (
          <div className="file-manager-copy-notice">
            <span>
              {crossSelection.move ? (zh ? '跨来源移动' : 'Cross-source move') : zh ? '跨来源复制' : 'Cross-source copy'} · {sources.find((item) => item.id === crossSelection.sourceId)?.name} · {crossSelection.entries.length}{' '}
              {zh ? '项' : 'items'} → {source?.name ?? '—'} · {current?.location.container}/{current?.location.path}
            </span>
            <Button
              size="compact"
              disabled={busy || loading || !current || source?.kind !== 'oss' || current.sourceId === crossSelection.sourceId || !listing?.canUpload}
              onClick={async () => {
                if (
                  !current ||
                  !window.confirm(
                    fail(
                      '确认复制到当前目标？通过本机传输，可能产生源出网、请求、目标存储与回读费用；不会覆盖。仅复制对象字节，不保留原 ACL、标签、元数据或存储类型。移动只复制，后续需单独确认删除源。',
                      'Copy to this target? Data passes through this computer; egress, requests, storage and integrity readback may cost extra. No overwrite. Only bytes are copied, not original ACLs, tags, metadata or storage class. A move copies first and requires separate source deletion confirmation.',
                    ),
                  )
                )
                  return;
                if (
                  await operation(
                    {
                      action: 'oss-transfer-copy',
                      sourceId: crossSelection.sourceId,
                      entries: crossSelection.entries,
                      destinationSourceId: current.sourceId,
                      destination: current.location,
                      move: crossSelection.move,
                      confirmed: true,
                      acceptCosts: true,
                    },
                    current,
                    'transfer',
                  )
                )
                  setCrossSelection(null);
              }}
            >
              {zh ? '复制到此目录' : 'Copy into this folder'}
            </Button>
            <Button size="compact" onClick={() => setCrossSelection(null)}>
              {zh ? '取消选择' : 'Cancel selection'}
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
            {oss ? (
              <div className="oss-controls oss-selection-toolbar">
                {!current.location.container && !source.bucket && !source.prefix ? (
                  <Button size="compact" disabled={busy} onClick={() => setOssDialog({ kind: 'create' })}>
                    {zh ? '创建 Bucket' : 'Create bucket'}
                  </Button>
                ) : null}
                {current.location.container ? (
                  <>
                    <Button size="compact" disabled={busy} onClick={() => setOssDialog({ kind: 'bucket' })}>
                      Bucket {zh ? '管理' : 'management'}
                    </Button>
                    <Button size="compact" disabled={busy} onClick={() => setOssDialog({ kind: 'versions' })}>
                      {zh ? '版本历史' : 'Version history'}
                    </Button>
                    <Button size="compact" disabled={busy} onClick={() => setOssDialog({ kind: 'multipart' })}>
                      {zh ? '分片上传管理' : 'Multipart uploads'}
                    </Button>
                    <Button size="compact" disabled={busy || !listing?.canUpload} onClick={() => setOssDialog({ kind: 'symlink' })}>
                      {zh ? '创建软链接' : 'Create symlink'}
                    </Button>
                    <Button size="compact" disabled={busy} onClick={() => setOssDialog({ kind: 'grant' })}>
                      {zh ? '签发授权码' : 'Issue code'}
                    </Button>
                  </>
                ) : null}
                <Button size="compact" disabled={busy} onClick={() => setOssDialog({ kind: 'settings' })}>
                  {zh ? '传输设置' : 'Transfer settings'}
                </Button>
                {current.location.container ? (
                  <>
                    <input value={prefixDraft} placeholder={zh ? '对象前缀（全 Key）' : 'Object prefix (exact key)'} aria-label={zh ? '对象前缀' : 'Object prefix'} onChange={(e) => setPrefixDraft(e.target.value)} />
                    <Button
                      size="compact"
                      disabled={busy || loading || !prefixDraft.startsWith(source.prefix ?? '')}
                      onClick={() => {
                        prefixRef.current = prefixDraft;
                        setPrefixSearch(prefixDraft);
                        void load(current);
                      }}
                    >
                      {zh ? '搜索前缀' : 'Search prefix'}
                    </Button>
                    {prefixSearch !== null ? (
                      <Button
                        size="compact"
                        disabled={loading}
                        onClick={() => {
                          prefixRef.current = null;
                          setPrefixSearch(null);
                          void load(current);
                        }}
                      >
                        {zh ? '退出搜索' : 'Clear search'}
                      </Button>
                    ) : null}
                  </>
                ) : null}
              </div>
            ) : null}
            {oss && checkedEntries.length ? (
              <div className="oss-controls oss-selection-toolbar" role="group" aria-label={zh ? '已选对象操作' : 'Selected objects'}>
                <strong>
                  {checkedEntries.length} {zh ? '项已选' : 'selected'} {checkedEntries.length > 100 ? (zh ? '（每次最多100项）' : '(max 100 per operation)') : ''}
                </strong>
                {([false, true] as const).map((move) => (
                  <Button
                    key={String(move)}
                    size="compact"
                    disabled={busy || loading || checkedEntries.length > 100 || checkedEntries.some((item) => !['file', 'directory'].includes(item.kind))}
                    onClick={() => {
                      setCopied(null);
                      setCrossSelection({ sourceId: current.sourceId, entries: checkedEntries, move });
                    }}
                  >
                    {move ? (zh ? '跨来源移动' : 'Cross-source move') : zh ? '跨来源复制' : 'Cross-source copy'}
                  </Button>
                ))}
                {(['copy', 'move', 'delete'] as const).map((action) => (
                  <Button
                    key={action}
                    size="compact"
                    disabled={busy || loading || checkedEntries.length > 100 || checkedEntries.some((item) => !['file', 'directory', 'link'].includes(item.kind))}
                    onClick={() => setBatch({ action, entries: checkedEntries })}
                  >
                    {action === 'copy' ? (zh ? '批量复制' : 'Batch copy') : action === 'move' ? (zh ? '移动 / 重命名' : 'Move / rename') : zh ? '批量删除' : 'Batch delete'}
                  </Button>
                ))}
                <Button
                  size="compact"
                  disabled={busy || loading || checkedEntries.length > 100 || checkedEntries.some((item) => item.kind !== 'file' && item.kind !== 'directory')}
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
              <input type="search" aria-label={zh ? '筛选已加载文件' : 'Filter loaded files'} placeholder={zh ? '筛选已加载文件' : 'Filter loaded files'} value={search} onChange={(event) => setSearch(event.target.value)} />
              <div className="file-manager-view-controls" role="group" aria-label={zh ? '文件视图布局' : 'File view layout'}>
                <Button size="compact" aria-pressed={layout === 'list'} onClick={() => setLayout('list')}>
                  <ListBulletsIcon size={15} aria-hidden="true" />
                  {zh ? '列表' : 'List'}
                </Button>
                <Button size="compact" aria-pressed={layout === 'tiles'} onClick={() => setLayout('tiles')}>
                  <GridFourIcon size={15} aria-hidden="true" />
                  {zh ? '平铺' : 'Tiles'}
                </Button>
              </div>
              <small role="status">
                {entries.length}/{listing?.entries.length ?? 0} {zh ? '项' : 'items'}
                {listing?.nextCursor ? (zh ? ' · 还有未加载记录' : ' · More available') : ''}
                {prefixSearch !== null ? (zh ? ' · OSS 前缀搜索' : ' · OSS prefix search') : ''}
              </small>
            </div>
            {listError ? (
              <p className="file-manager-error file-manager-banner" role="alert">
                {listError}
              </p>
            ) : null}
            {listing?.notice ? <p className="file-manager-muted file-manager-banner">{listing.notice}</p> : null}
            <p className="file-manager-muted file-manager-banner">
              {source.kind === 'oss'
                ? zh
                  ? 'OSS 操作以真实权限和服务端预检为准；批量移动先复制并核对，再明确删除源。'
                  : 'OSS actions require actual permissions and server review. Batch move copies first, then requires confirmation to delete sources.'
                : source.kind === 'webdav'
                  ? zh
                    ? 'WebDAV 无可靠 ETag 的文件只读，不能安全修改或复制；目录操作取决于服务器。'
                    : 'WebDAV files without reliable ETags are read-only; directory operations depend on server capabilities.'
                  : zh
                    ? '本地授权目录仅允许此来源内操作；不能安全校验的链接及目录重命名不可用。'
                    : 'Local operations are limited to the authorized source. Unsafe links and directory renames are restricted.'}
            </p>
            <div className="file-manager-content">
              <div className="file-manager-table-scroll">
                {layout === 'list' ? (
                  <table className="file-manager-table">
                    <thead>
                      <tr>
                        {oss ? <th>{selectVisibleCheckbox()}</th> : null}
                        {sortColumns.map(([key, label]) => (
                          <th key={key} aria-sort={sort.key === key ? (sort.desc ? 'descending' : 'ascending') : 'none'}>
                            <button type="button" onClick={() => toggleSort(key)}>
                              {label}
                              {sort.key === key ? (sort.desc ? ' ↓' : ' ↑') : ''}
                            </button>
                          </th>
                        ))}
                        {oss ? <th>{zh ? '存储类型' : 'Storage class'}</th> : null}
                        <th>{zh ? '状态 / 操作' : 'Status / actions'}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {entries.map((item) => (
                        <tr key={entryKey(item)} data-selected={(selected && entryKey(selected) === entryKey(item)) || checked.has(entryKey(item)) || undefined}>
                          {oss ? <td>{entryCheckbox(item)}</td> : null}
                          <td>{entryName(item, current)}</td>
                          <td>{bytes(item.size)}</td>
                          <td>{dateText(item.modifiedAt, language)}</td>
                          <td>{entryNames[item.kind][zh ? 0 : 1]}</td>
                          {oss ? <td>{item.storageClass ?? '—'}</td> : null}
                          <td>{entryActions(item, current, source)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <>
                    <div className="file-manager-tiles-toolbar">
                      {oss ? (
                        <label className="file-manager-tiles-select-all">
                          {selectVisibleCheckbox()}
                          <span>{zh ? '全选已显示对象' : 'Select visible objects'}</span>
                        </label>
                      ) : null}
                      <label className="file-manager-tiles-sort">
                        {zh ? '排序' : 'Sort by'}{' '}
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
                    <ul className="file-manager-tiles" aria-label={zh ? '文件平铺视图' : 'File tiles'}>
                      {entries.map((item) => (
                        <li className="file-manager-tile" key={entryKey(item)} data-selected={(selected && entryKey(selected) === entryKey(item)) || checked.has(entryKey(item)) || undefined}>
                          <header className="file-manager-tile-header">
                            {oss ? entryCheckbox(item) : null}
                            {entryName(item, current)}
                          </header>
                          <dl className="file-manager-tile-metadata">
                            <dt>{zh ? '大小' : 'Size'}</dt>
                            <dd>{bytes(item.size)}</dd>
                            <dt>{zh ? '修改时间' : 'Modified'}</dt>
                            <dd>{dateText(item.modifiedAt, language)}</dd>
                            <dt>{zh ? '类型' : 'Type'}</dt>
                            <dd>{entryNames[item.kind][zh ? 0 : 1]}</dd>
                            {oss ? (
                              <>
                                <dt>{zh ? '存储类型' : 'Storage class'}</dt>
                                <dd>{item.storageClass ?? '—'}</dd>
                              </>
                            ) : null}
                          </dl>
                          {entryActions(item, current, source)}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                {!entries.length ? (
                  <p className="file-manager-empty">
                    {loading ? (zh ? '读取目录中…' : 'Loading folder…') : listError ? (zh ? '目录读取失败' : 'Folder unavailable') : search ? (zh ? '没有匹配已加载文件' : 'No matching loaded files') : zh ? '目录为空' : 'Folder is empty'}
                  </p>
                ) : null}
                {listing?.nextCursor ? (
                  <div className="file-manager-more">
                    <Button size="compact" busy={loading} onClick={() => void load(current, true, listing.nextCursor!)}>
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
            <strong>{zh ? '选择文件来源' : 'Select a file source'}</strong>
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
                    {job.items?.length ? (
                      <details>
                        <summary>
                          {job.items.length} {zh ? '项传输明细' : 'transfer items'}
                        </summary>
                        {job.items.map((item) => (
                          <small key={item.id}>
                            {item.name} · {statusNames[item.status][zh ? 0 : 1]} · {bytes(item.transferred)} / {bytes(item.total)} {item.error ?? ''}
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
                    ) : null}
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
                              '确认删除原对象？系统再次验证目标与原身份。版本化来源仅创建删除标记并保留历史；非版本化 OSS 删除不能原子核对版本，禁止自动重试。本次仅复制对象字节，不保留原 ACL、标签、元数据或存储类型。',
                              'Delete the original objects? The destination and source identity are rechecked. A versioned source only receives a delete marker; older versions remain. Non-versioned deletion is non-atomic and never replayed. Only object bytes are copied, not ACLs, tags, metadata or storage class.',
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
        <RemoteProfileDialog
          key={profile.source?.id ?? profile.kind}
          editor={profile}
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
        <OssBatchDialog zh={zh} source={source} location={current.location} entries={batch.entries} action={batch.action} request={request} onClose={() => setBatch(null)} onChanged={() => void load(current)} />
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
