import { useEffect, useRef, useState } from 'react';
import type {
  FileManagerEntry,
  FileManagerLocation,
  FileManagerRequest,
  FileManagerResponse,
  FileManagerSource,
  OssManagementRequest,
  OssManagementResponse,
  OssObjectAcl,
  OssStorageClass,
  OssGrantPermission,
  OssRestorePriority,
  OssVersionEntry,
  OssVersionAction,
  OssVersionResponse,
} from '@astra/shared';
import type { OssMenuAction } from './OssContextMenu.js';
import { Button } from '../../ui/Button.js';
import { FormDialog } from '../../ui/FormDialog.js';
import { browseFailureText, storageName } from './fileBrowse.js';

type Request = (input: FileManagerRequest) => Promise<FileManagerResponse>;
export type OssDialogTarget = { kind: 'bucket' | 'object' | 'create' | 'symlink' | 'multipart' | 'grant' | 'versions'; section?: 'acl'; entry?: FileManagerEntry };
type Props = { zh: boolean; source: FileManagerSource; location: FileManagerLocation; target: OssDialogTarget; request: Request; onClose: () => void; onChanged: () => void };
const storageClasses: OssStorageClass[] = ['Standard', 'IA', 'Archive', 'ColdArchive', 'DeepColdArchive'];
function management(response: FileManagerResponse): OssManagementResponse {
  if (response && typeof response === 'object' && !Array.isArray(response) && 'kind' in response && ['bucket-info', 'object-info', 'multipart-list', 'mutation', 'search'].includes(response.kind)) return response as OssManagementResponse;
  throw Error('invalid management response');
}
export function OssManagementDialog({ zh, source, location, target, request, onClose, onChanged, onObjectAction }: Props & { onObjectAction: (action: OssMenuAction, entries: FileManagerEntry[]) => void }) {
  const t = (a: string, b: string) => (zh ? a : b);
  const bucket = target.entry?.location.container ?? location.container;
  const entry = target.entry;
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [data, setData] = useState<OssManagementResponse | null>(null);
  const [panel, setPanel] = useState<'overview' | 'acl' | 'operations'>(target.section ?? 'overview');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [uncertain, setUncertain] = useState(false);
  const [name, setName] = useState(target.kind === 'symlink' ? location.path : ''),
    // 列举账号使用的入口不代表新 Bucket 的存储地域。
    [region, setRegion] = useState(''),
    [storage, setStorage] = useState<OssStorageClass | ' '>(' ');
  const [acl, setAcl] = useState<OssObjectAcl | ''>('');
  const [destination, setDestination] = useState({ container: bucket, path: '' });
  const [linkTarget, setLinkTarget] = useState(target.kind === 'symlink' ? (entry?.location.path ?? '') : '');
  const [seconds, setSeconds] = useState(3600),
    [roleArn, setRoleArn] = useState(''),
    [permission, setPermission] = useState<OssGrantPermission>('read');
  const [restoreDays, setRestoreDays] = useState(1),
    [restorePriority, setRestorePriority] = useState<OssRestorePriority>('Standard');
  const [secretResult, setSecretResult] = useState<{ value: string; expiresAt: string } | null>(null);
  const epoch = useRef(0),
    active = useRef(false);
  useEffect(
    () => () => {
      epoch.current++;
    },
    [],
  );
  async function run(input: FileManagerRequest, mode: 'read' | 'write' | 'secret', append = false) {
    if (active.current || (mode === 'write' && uncertain)) return;
    const step = ++epoch.current;
    active.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await request(input);
      if (step !== epoch.current) return;
      if (mode === 'read' && result && !Array.isArray(result) && 'kind' in result && result.kind === 'browse-failure') {
        setError(browseFailureText(result.code, zh));
        return;
      }
      if (input.action === 'oss-grant') {
        if (!result || typeof result !== 'object' || Array.isArray(result) || !('kind' in result) || result.kind !== 'oss-grant') throw Error('invalid grant');
        setSecretResult({ value: result.authorizationCode, expiresAt: result.expiresAt });
      } else {
        const reply = management(result);
        if (reply.kind === 'mutation') {
          setMessage(
            t(reply.status === 'completed' ? '服务端已确认：' : reply.status === 'failed' ? '操作失败：' : '结果未知：', reply.status === 'completed' ? 'Confirmed: ' : reply.status === 'failed' ? 'Failed: ' : 'Unknown result: ') +
              reply.message,
          );
          if (reply.status === 'unknown') setUncertain(true);
          if (reply.status === 'completed') {
            setNeedsRefresh(true);
            onChanged();
          }
        } else {
          setNeedsRefresh(false);
          setData((old) =>
            append && old?.kind === 'multipart-list' && reply.kind === 'multipart-list'
              ? { ...reply, uploads: [...new Map([...old.uploads, ...reply.uploads].map((item) => [JSON.stringify([item.key, item.uploadId]), item])).values()] }
              : reply,
          );
          if (reply.kind === 'bucket-info' || reply.kind === 'object-info') setAcl(reply.acl ?? '');
        }
      }
    } catch {
      if (step === epoch.current) {
        setError(mode === 'read' ? t('读取失败，检查连接和权限后重试。', 'Read failed; check connection and permissions.') : t('结果未确认，请只读核对；不会自动重试。', 'Result unconfirmed. Verify before retrying; no automatic replay.'));
        if (mode === 'write') setUncertain(true);
      }
    } finally {
      if (step === epoch.current) {
        active.current = false;
        setBusy(false);
      }
    }
  }
  const manage = (op: OssManagementRequest, mode: 'read' | 'write' | 'secret' = 'write', append = false) => run({ action: 'oss-manage', sourceId: source.id, operation: op, expectedBrowseScope: source.browseScope }, mode, append);
  const refresh = () =>
    target.kind === 'bucket'
      ? manage({ kind: 'bucket-info', bucket }, 'read')
      : target.kind === 'object' && entry
        ? manage({ kind: 'object-info', entry }, 'read')
        : target.kind === 'multipart'
          ? manage({ kind: 'multipart-list', bucket, prefix: location.path }, 'read')
          : undefined;
  useEffect(() => {
    let disposed = false;
    queueMicrotask(() => {
      if (!disposed) void refresh();
    });
    return () => {
      disposed = true;
    };
  }, []);
  const confirm = (question: string, op: OssManagementRequest) => {
    if (window.confirm(question)) void manage(op);
  };
  const writeBlocked = busy || uncertain || needsRefresh;
  const title = {
    bucket: t('Bucket 管理', 'Bucket management'),
    object: t('对象属性与管理', 'Object properties'),
    create: t('创建 Bucket', 'Create bucket'),
    symlink: t('创建软链接', 'Create symlink'),
    multipart: t('分片上传管理', 'Multipart uploads'),
    grant: t('签发临时授权码', 'Issue temporary grant'),
    versions: t('版本历史', 'Version history'),
  }[target.kind];
  const label = (label: string, value: string, onChange: (v: string) => void, type = 'text') => (
    <label>
      {label}
      <input type={type} value={value} onChange={(e) => onChange(e.target.value)} autoComplete="off" />
    </label>
  );
  const storageSelect = (
    <label>
      {t('存储类型', 'Storage class')}
      <select value={storage} onChange={(e) => setStorage(e.target.value as OssStorageClass | ' ')}>
        <option value=" ">{t('请选择 / 保持原类型', 'Choose / retain existing')}</option>
        {storageClasses.map((value) => (
          <option key={value}>{value}</option>
        ))}
      </select>
    </label>
  );
  const aclSelect = (object: boolean) => (
    <label>
      ACL
      <select value={acl} onChange={(e) => setAcl(e.target.value as OssObjectAcl | '')}>
        <option value="">{t('未知 / 请选择', 'Unknown / select')}</option>
        {(object ? ['private', 'default', 'public-read', 'public-read-write'] : ['private', 'public-read', 'public-read-write']).map((value) => (
          <option key={value}>{value}</option>
        ))}
      </select>
    </label>
  );
  const submitButton = (label: string, action: () => void, disabled = false, danger = false) => (
    <Button size="compact" variant={danger ? 'danger' : 'secondary'} disabled={writeBlocked || disabled} onClick={action}>
      {label}
    </Button>
  );
  const details = data?.kind === 'object-info' ? data : null;
  const info = data?.kind === 'bucket-info' ? data : null;
  return (
    <FormDialog
      title={title}
      zh={zh}
      busy={false}
      submitLabel={t('关闭', 'Close')}
      submitDisabled={busy}
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      onClose={() => {
        if (!busy) onClose();
      }}
      className="oss-management-dialog"
    >
      <div className="oss-action-form">
        <p className="file-manager-muted">
          {source.name} · {bucket}/{entry?.location.path ?? location.path}
        </p>
        {error ? (
          <p role="alert" className="file-manager-error">
            {error}
          </p>
        ) : null}
        {message ? (
          <p role="status" className="file-manager-muted">
            {message}
          </p>
        ) : null}
        {needsRefresh ? <p className="file-manager-muted">{t('已完成。继续修改前请刷新，或重新打开对象。', 'Completed. Refresh before another edit or reopen the object.')}</p> : null}
        {busy ? <p role="status">{t('正在处理…', 'Working…')}</p> : null}
        {uncertain ? (
          <p role="alert" className="file-manager-error">
            {t('结果未知，本窗口已锁定写操作。请核对实际状态后重新打开。', 'Unknown result; writes are locked in this window. Verify actual state before reopening.')}
          </p>
        ) : null}
        {['bucket', 'object', 'multipart'].includes(target.kind) ? (
          <div className="oss-controls">
            {target.kind === 'object' && (
              <div className="oss-controls oss-options" role="group" aria-label={t('对象管理', 'Object management')}>
                {(
                  [
                    ['overview', '属性', 'Properties'],
                    ['acl', 'ACL 权限', 'Permissions'],
                    ['operations', '更多操作', 'More actions'],
                  ] as const
                ).map(([id, cn, en]) => (
                  <Button size="compact" key={id} aria-pressed={panel === id} onClick={() => setPanel(id)}>
                    {t(cn, en)}
                  </Button>
                ))}
              </div>
            )}
            <Button size="compact" disabled={busy} onClick={() => void refresh()}>
              {t('刷新', 'Refresh')}
            </Button>
          </div>
        ) : null}
        {target.kind === 'create' ? (
          <>
            {label(t('Bucket 名称', 'Bucket name'), name, setName)}
            {label(t('地域', 'Region'), region, setRegion)}
            {storageSelect}
            <p>{t('新 Bucket 使用私有 ACL。', 'New buckets use private ACL.')}</p>
            {submitButton(
              t('创建私有 Bucket', 'Create private bucket'),
              () => {
                if (storage !== ' ') confirm(t('创建此私有 Bucket？', 'Create this private bucket?'), { kind: 'bucket-create', bucket: name, region, storageClass: storage, acl: 'private', confirmed: true });
              },
              !name || !region || storage === ' ',
            )}
          </>
        ) : null}
        {info ? (
          <>
            <dl className="oss-properties">
              <dt>{t('地域', 'Region')}</dt>
              <dd>{info.region}</dd>
              <dt>{t('存储类型', 'Storage class')}</dt>
              <dd>{storageName(info.storageClass, zh)}</dd>
              <dt>{t('创建时间', 'Created')}</dt>
              <dd>{info.createdAt ?? '—'}</dd>
              <dt>{t('版本控制', 'Versioning')}</dt>
              <dd>{info.versioning}</dd>
              <dt>{t('当前 ACL', 'Current ACL')}</dt>
              <dd>{info.acl ?? '—'}</dd>
            </dl>
            {aclSelect(false)}
            {submitButton(
              t('修改 Bucket ACL', 'Change bucket ACL'),
              () => {
                if (acl && acl !== 'default')
                  confirm(t('确认修改 Bucket ACL？公开 ACL 可能允许外部读取或写入。', 'Change bucket ACL? Public ACL may expose read or write access.'), {
                    kind: 'bucket-acl',
                    bucket,
                    acl,
                    confirmed: true,
                    ...(acl !== 'private' ? { acceptPublicExposure: true as const } : {}),
                  });
              },
              Boolean(source.prefix) || !acl || acl === info.acl,
            )}
            {submitButton(
              t('删除空 Bucket', 'Delete empty bucket'),
              () =>
                confirm(t('确认删除此 Bucket？仅请求删除空桶，不会自动清空对象。', 'Delete this bucket? Only empty bucket deletion is requested; files are not automatically removed.'), { kind: 'bucket-delete', bucket, confirmed: true }),
              Boolean(source.prefix),
              true,
            )}
          </>
        ) : null}
        {details && entry ? (
          <>
            {panel === 'overview' && (
              <>
                <div className="oss-controls">
                  <Button size="compact" disabled={writeBlocked || source.requesterPays} onClick={() => onObjectAction('share', [entry])}>
                    {t('获取地址', 'Get URL')}
                  </Button>
                  <Button size="compact" disabled={writeBlocked || !['Standard', 'IA'].includes(details.storageClass ?? '')} onClick={() => onObjectAction('headers', [entry])}>
                    {t('HTTP 头与存储类型', 'HTTP headers and storage')}
                  </Button>
                  <Button size="compact" disabled={busy} onClick={() => onObjectAction('versions', [entry])}>
                    {t('版本历史', 'Versions')}
                  </Button>
                </div>
                <dl className="oss-properties">
                  <dt>{t('当前 ACL', 'Current ACL')}</dt>
                  <dd>{details.acl ?? '—'}</dd>
                  <dt>{t('存储类型', 'Storage class')}</dt>
                  <dd>{storageName(details.storageClass, zh)}</dd>
                  <dt>{t('版本 ID', 'Version ID')}</dt>
                  <dd>{details.versionId ?? '—'}</dd>
                  <dt>{t('解冻状态', 'Restore status')}</dt>
                  <dd>{details.restoreStatus ?? '—'}</dd>
                  {(
                    [
                      ['ETag', details.entry.identity],
                      ['CRC64 (ECMA)', details.crc64],
                    ] as const
                  ).map(([key, value]) => (
                    <div className="oss-property-pair" key={key}>
                      <dt>{key}</dt>
                      <dd className="oss-controls">
                        <span>{value ?? '—'}</span>
                        {value && (
                          <Button
                            size="compact"
                            aria-label={t('复制 ', 'Copy ') + key}
                            onClick={async () => {
                              try {
                                await navigator.clipboard.writeText(value);
                                setMessage(t('已复制 ', 'Copied ') + key);
                                setError('');
                              } catch {
                                setError(t('请手动选择并复制。', 'Select and copy the value manually.'));
                              }
                            }}
                          >
                            {t('复制', 'Copy')}
                          </Button>
                        )}
                      </dd>
                    </div>
                  ))}
                  {Object.entries(details.headers).map(([k, v]) => (
                    <div className="oss-property-pair" key={k}>
                      <dt>{k}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
                </dl>
              </>
            )}
            {panel === 'acl' && (
              <>
                <p>
                  {t('当前 ACL', 'Current ACL')} · {details.acl ?? t('未能读取', 'Unavailable')}
                </p>
                {aclSelect(true)}
                {submitButton(
                  t('修改对象 ACL', 'Change object ACL'),
                  () => {
                    if (acl)
                      confirm(t('确认修改对象 ACL？继承或公开权限可能允许外部访问。', 'Change ACL? Inherited or public permissions may expose the object.'), {
                        kind: 'object-acl',
                        entry,
                        acl,
                        confirmed: true,
                        ...(acl !== 'private' ? { acceptPublicExposure: true as const } : {}),
                      });
                  },
                  !acl || acl === details.acl,
                )}
              </>
            )}
            {panel === 'operations' && (
              <>
                <div className="oss-controls">
                  <Button size="compact" onClick={() => onObjectAction('copy-to', [entry])} disabled={writeBlocked || !entry.canCopy}>
                    {t('复制到…', 'Copy to…')}
                  </Button>
                  <Button size="compact" onClick={() => onObjectAction('move-to', [entry])} disabled={writeBlocked || !entry.canCopy}>
                    {t('移动到…', 'Move to…')}
                  </Button>
                  <Button size="compact" onClick={() => onObjectAction('symlink', [entry])} disabled={writeBlocked}>
                    {t('设置软链接', 'Create symlink')}
                  </Button>
                </div>
                {['Archive', 'ColdArchive', 'DeepColdArchive'].includes(details.storageClass ?? '') ? (
                  <>
                    <h3>{t('归档解冻', 'Archive restore')}</h3>
                    <label>
                      {t('保留天数', 'Retention days')} (1–{details.storageClass === 'Archive' ? 7 : 365})
                      <input type="number" min={1} max={details.storageClass === 'Archive' ? 7 : 365} step={1} value={restoreDays} onChange={(e) => setRestoreDays(Number(e.target.value))} />
                    </label>
                    {details.storageClass !== 'Archive' ? (
                      <label>
                        {t('解冻优先级', 'Restore priority')}
                        <select value={restorePriority} onChange={(e) => setRestorePriority(e.target.value as OssRestorePriority)}>
                          <option>Standard</option>
                          <option>Expedited</option>
                          {details.storageClass === 'ColdArchive' ? <option>Bulk</option> : null}
                        </select>
                      </label>
                    ) : null}
                    <p className="file-manager-muted">
                      {t('解冻可能产生请求、取回及存储费用。提交仅代表受理，实际解冻需刷新核对。', 'Restore may incur request, retrieval and storage costs. Submission means acceptance only; refresh for actual restore status.')}
                    </p>
                    {submitButton(
                      t('提交解冻请求', 'Submit restore request'),
                      () =>
                        confirm(t('确认接受可能产生的 OSS 费用并提交解冻请求？', 'Accept potential OSS charges and submit a restore request?'), {
                          kind: 'restore',
                          entry,
                          days: restoreDays,
                          ...(details.storageClass === 'Archive' ? {} : { priority: restorePriority }),
                          confirmed: true,
                        }),
                      !Number.isInteger(restoreDays) || restoreDays < 1 || restoreDays > (details.storageClass === 'Archive' ? 7 : 365) || (details.storageClass === 'DeepColdArchive' && restorePriority === 'Bulk'),
                    )}
                  </>
                ) : null}
                <details className="oss-action-extra">
                  <summary>{t('按完整 Key 复制', 'Copy by exact key')}</summary>
                  <section className="oss-action-form">
                    {label(t('目标 Bucket', 'Destination bucket'), destination.container, (v) => setDestination((old) => ({ ...old, container: v })))}
                    {label(t('目标完整 Key', 'Destination exact key'), destination.path, (v) => setDestination((old) => ({ ...old, path: v })))}
                    {submitButton(
                      t('复制对象', 'Copy object'),
                      () => confirm(t('确认复制到此确切对象 key？', 'Copy to this exact object key?'), { kind: 'copy', entry, destination, confirmed: true }),
                      !destination.container || !destination.path,
                    )}
                  </section>
                </details>
                <h3>{t('删除与版本', 'Delete and versions')}</h3>
                <div className="oss-controls">
                  {submitButton(
                    t('删除当前对象', 'Delete current object'),
                    () => confirm(t('确认删除当前对象？与远端并发操作不是原子的。', 'Delete current object? This operation is not atomic with remote concurrent writes.'), { kind: 'delete', entry, confirmed: true, acceptNonAtomic: true }),
                    Boolean(details.versionId && details.versionId !== 'null'),
                    true,
                  )}
                  {submitButton(
                    t('创建删除标记', 'Hide versioned object'),
                    () =>
                      confirm(t('确认隐藏当前版本（创建删除标记）？不会删除历史版本，操作非原子。', 'Hide the current object with a delete marker? Historical versions remain; this is non-atomic.'), {
                        kind: 'hide-versioned',
                        entry,
                        confirmed: true,
                        acceptNonAtomic: true,
                      }),
                    !details.versionId || details.versionId === 'null',
                    true,
                  )}
                  <p className="file-manager-muted">{t('永久删除请在版本历史中核对并确认选定版本。', 'For permanent deletion, verify and confirm the selected version in Version history.')}</p>
                </div>
              </>
            )}
          </>
        ) : null}
        {target.kind === 'symlink' ? (
          <>
            {label(t('新软链接完整 Key', 'New link exact key'), name, setName)}
            {label(t('目标完整 Key', 'Target exact key'), linkTarget, setLinkTarget)}
            {submitButton(
              t('创建软链接', 'Create link'),
              () => confirm(t('确认创建此软链接，不覆盖已有对象？', 'Create this link without overwriting existing objects?'), { kind: 'symlink', location: { container: bucket, path: name }, target: linkTarget, confirmed: true }),
              !name || name.endsWith('/') || name === linkTarget || !linkTarget,
            )}
          </>
        ) : null}
        {data?.kind === 'multipart-list' ? (
          <>
            <p className="file-manager-muted">
              {data.uploads.length} {t('条已读取记录', 'loaded uploads')}
            </p>
            <div className="oss-batch-items">
              {data.uploads.map((item) => (
                <div key={JSON.stringify([item.key, item.uploadId])}>
                  <strong>{item.key}</strong>
                  <small>
                    {item.initiatedAt ?? '—'} · {item.storageClass ?? '—'}
                  </small>
                  {submitButton(
                    t('取消此分片上传', 'Abort multipart upload'),
                    () =>
                      confirm(t('确认取消此未完成分片上传？不会删除已存在对象，但未完成分片将被清理。', 'Abort this incomplete multipart upload? Existing objects are not deleted, but incomplete parts will be removed.'), {
                        kind: 'multipart-abort',
                        bucket,
                        key: item.key,
                        uploadId: item.uploadId,
                        confirmed: true,
                      }),
                    false,
                    true,
                  )}
                </div>
              ))}
            </div>
            {data.nextCursor ? (
              <Button disabled={busy} onClick={() => manage({ kind: 'multipart-list', bucket, prefix: location.path, cursor: data.nextCursor }, 'read', true)}>
                {t('加载更多', 'Load more')}
              </Button>
            ) : null}
          </>
        ) : null}
        {target.kind === 'grant' && entry?.kind === 'directory' && source.browseScope ? (
          <>
            {label('RAM Role ARN', roleArn, setRoleArn)}
            {label(t('授权有效期（900–3600 秒）', 'Grant lifetime (900–3600 seconds)'), String(seconds), (v) => setSeconds(Number(v)), 'number')}
            <label>
              {t('权限', 'Permission')}
              <select value={permission} onChange={(e) => setPermission(e.target.value as OssGrantPermission)}>
                <option value="read">{t('只读', 'Read')}</option>
                <option value="read-write">{t('读写', 'Read/write')}</option>
                <option value="read-write-delete">{t('读写删除', 'Read/write/delete')}</option>
              </select>
            </label>
            {submitButton(
              t('签发授权码', 'Issue code'),
              () => {
                if (
                  source.browseScope &&
                  window.confirm(
                    [
                      t('只为下列目录及其内容签发临时授权码？', 'Issue a temporary grant for this folder and its contents?'),
                      'oss://' + bucket + '/' + entry.location.path,
                      roleArn,
                      t('授权码包含敏感凭据，请妥善保管。', 'Keep this code private.'),
                    ].join('\n'),
                  )
                )
                  void run({ action: 'oss-grant', sourceId: source.id, roleArn, directory: entry, browseScope: source.browseScope, ttlSeconds: seconds, permission, confirmed: true }, 'secret');
              },
              !roleArn || !Number.isInteger(seconds) || seconds < 900 || seconds > 3600,
            )}
          </>
        ) : null}
        {secretResult ? (
          <div className="oss-secret">
            <p>
              {t('敏感临时凭据，仅在此窗口显示。过期时间：', 'Sensitive temporary credential, shown only here. Expires: ')}
              {secretResult.expiresAt}
            </p>
            <textarea readOnly aria-label={t('临时授权结果', 'Temporary authorization result')} value={secretResult.value} rows={4} />
            <div className="oss-controls">
              <Button
                onClick={async () => {
                  try {
                    if (!(await window.astra?.writeClipboardText(secretResult.value))?.written) throw Error('not copied');
                    setMessage(t('已复制敏感临时凭据。', 'Sensitive credential copied.'));
                  } catch {
                    setError(t('复制未确认，请手动复制。', 'Copy not confirmed; copy manually.'));
                  }
                }}
              >
                {t('复制结果', 'Copy result')}
              </Button>
              <Button onClick={() => setSecretResult(null)}>{t('隐藏结果', 'Hide result')}</Button>
            </div>
          </div>
        ) : null}
      </div>
    </FormDialog>
  );
}

/** 当前对象或被删除标记隐藏的确切 key 的历史版本。 */
export function OssVersionDialog({ zh, source, location, target, request, onClose, onChanged }: Props) {
  const t = (a: string, b: string) => (zh ? a : b);
  const bucket = target.entry?.location.container ?? location.container;
  const [key, setKey] = useState(target.entry?.location.path ?? '');
  const [loaded, setLoaded] = useState('');
  const [entries, setEntries] = useState<OssVersionEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [mode, setMode] = useState('unknown');
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
    [unknown, setUnknown] = useState(false);
  const [details, setDetails] = useState<Extract<OssVersionResponse, { kind: 'oss-version-info' }> | null>(null);
  const active = useRef(false),
    epoch = useRef(0);
  useEffect(
    () => () => {
      epoch.current++;
    },
    [],
  );
  const loc = (path: string) => ({ container: bucket, path });
  function response(value: FileManagerResponse): OssVersionResponse {
    if (value && typeof value === 'object' && !Array.isArray(value) && 'kind' in value && ['oss-version-page', 'oss-version-info', 'oss-version-prepare', 'oss-version-result'].includes(value.kind)) return value as OssVersionResponse;
    throw Error('invalid version receipt');
  }
  async function perform(work: (seq: number) => Promise<void>) {
    if (active.current) return;
    active.current = true;
    const seq = ++epoch.current;
    setBusy(true);
    setMessage('');
    try {
      await work(seq);
    } catch {
      if (seq === epoch.current) setMessage(t('版本请求未完成，请核对权限和对象身份。', 'Version request failed. Check permissions and object identity.'));
    } finally {
      if (seq === epoch.current) {
        active.current = false;
        setBusy(false);
      }
    }
  }
  async function load(append = false) {
    if (!key || key.endsWith('/') || !bucket || !key.startsWith(source.prefix ?? '')) return;
    await perform(async (seq) => {
      const result = response(await request({ action: 'oss-versions', sourceId: source.id, operation: { kind: 'list', location: loc(key), ...(append && cursor ? { cursor } : {}) } }));
      if (result.kind !== 'oss-version-page' || seq !== epoch.current) return;
      setEntries((old) => (append ? [...new Map([...old, ...result.entries].map((x) => [x.versionId, x])).values()] : result.entries));
      setCursor(result.nextCursor);
      setMode(result.versioning);
      setUnknown(Boolean(result.pending));
      if (result.pending)
        setMessage(
          t('此对象原操作结果未知，禁止重发。', 'A previous write remains unconfirmed; replay is disabled.') +
            (result.pending.observedVersionId ? ' · ' + t('已收到的新版本 ID：', 'Acknowledged new version ID: ') + result.pending.observedVersionId : ''),
        );
      setLoaded(key);
      setDetails(null);
    });
  }
  useEffect(() => {
    if (target.entry) void load();
  }, []);
  function inspect(row: OssVersionEntry) {
    void perform(async (seq) => {
      const result = response(await request({ action: 'oss-versions', sourceId: source.id, operation: { kind: 'info', location: loc(loaded), versionId: row.versionId } }));
      if (seq === epoch.current && result.kind === 'oss-version-info') setDetails(result);
    });
  }
  function download(row: OssVersionEntry) {
    void perform(async (seq) => {
      const result = await request({ action: 'oss-versions', sourceId: source.id, operation: { kind: 'download', location: loc(loaded), versionId: row.versionId } });
      if (seq === epoch.current && result) setMessage(t('历史版本下载任务已加入传输列表。', 'Historical version download queued.'));
    });
  }
  function mutate(row: OssVersionEntry, operation: OssVersionAction) {
    if (unknown || key !== loaded) return;
    void perform(async (seq) => {
      const picked = response(await request({ action: 'oss-versions', sourceId: source.id, operation: { kind: 'prepare', location: loc(loaded), versionId: row.versionId, operation } }));
      if (seq !== epoch.current || picked.kind !== 'oss-version-prepare') return;
      const prompt =
        operation === 'permanent-delete'
          ? t('永久删除指定版本，不可恢复。', 'Permanently delete this version. Irreversible.')
          : operation === 'restore-marker'
            ? t('删除当前删除标记。其他历史版本保留；远端并发可能影响当前版本。', 'Remove this current delete marker. Other versions remain; concurrent writes can affect what is current.')
            : t('把此旧版本复制为新当前版本。保留既往版本；远端并发可能改变当前版本。', 'Copy this historical version as a new version. Existing versions remain; concurrent writes can change which is current.');
      if (!window.confirm(prompt + '\n' + loaded + '\n' + picked.entry.versionId)) return;
      try {
        const result = response(await request({ action: 'oss-versions', sourceId: source.id, operation: { kind: 'execute', location: loc(loaded), token: picked.token, confirmed: true, acceptNonAtomic: true } }));
        if (seq !== epoch.current || result.kind !== 'oss-version-result') return;
        setMessage(result.message);
        if (result.status === 'unknown') setUnknown(true);
        if (result.status === 'completed') {
          setEntries([]);
          setCursor(null);
          setLoaded('');
          setDetails(null);
          onChanged();
        }
      } catch {
        if (seq === epoch.current) {
          setUnknown(true);
          setMessage(t('写入结果未确认，操作已锁定。请只读刷新核对。', 'Write unconfirmed; writes locked. Refresh read-only to reconcile.'));
        }
      }
    });
  }
  return (
    <FormDialog
      zh={zh}
      title={t('OSS 版本历史', 'OSS version history')}
      className="oss-management-dialog"
      busy={false}
      submitLabel={t('关闭', 'Close')}
      submitDisabled={busy}
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className="oss-action-form">
        <p className="file-manager-muted">
          {source.name} · {bucket}
        </p>
        <label>
          {t('对象 Key（含完整前缀）', 'Exact object key (including prefix)')}
          <input
            value={key}
            disabled={busy}
            onChange={(e) => {
              setKey(e.target.value);
              setEntries([]);
              setLoaded('');
              setCursor(null);
              setDetails(null);
            }}
          />
        </label>
        <div className="oss-controls">
          <Button disabled={busy || !key || key.endsWith('/') || !key.startsWith(source.prefix ?? '')} onClick={() => void load()}>
            {t('查询 / 刷新', 'List / refresh')}
          </Button>
        </div>
        <p className="file-manager-muted">
          {t('版本控制：', 'Versioning: ')}
          {mode === 'enabled' ? t('已启用', 'Enabled') : mode === 'suspended' ? t('已暂停', 'Suspended') : mode === 'disabled' ? t('未启用', 'Disabled') : t('未知', 'Unknown')}
        </p>
        {message ? <p role="status">{message}</p> : null}
        {unknown ? (
          <p role="alert" className="file-manager-error">
            {t('结果未知。仅允许查询、属性和下载；不会重新提交写入。', 'Outcome unknown. Only list, properties, and downloads are allowed. No replay.')}
          </p>
        ) : null}
        {loaded && entries.length === 0 ? <p>{t('没有可见历史版本。', 'No visible versions.')}</p> : null}
        {entries.map((row) => (
          <div className="oss-controls" key={row.versionId}>
            <div style={{ flex: '1 1 220px', minWidth: 0, overflowWrap: 'anywhere' }}>
              <strong>
                {row.kind === 'delete-marker' ? t('删除标记', 'Delete marker') : row.isLatest ? t('当前版本', 'Current version') : t('历史版本', 'Historical version')}
                {row.kind === 'delete-marker' && row.isLatest ? ' · ' + t('当前', 'Current') : ''}
              </strong>
              <div className="file-manager-muted">
                {row.modifiedAt} {row.size !== undefined ? ' · ' + row.size + ' B' : ''}
              </div>
              <small title={row.versionId}>{row.versionId}</small>
            </div>
            {row.kind === 'object' ? (
              <>
                <Button size="compact" disabled={busy} onClick={() => inspect(row)}>
                  {t('属性', 'Properties')}
                </Button>
                <Button size="compact" disabled={busy} onClick={() => download(row)}>
                  {t('下载', 'Download')}
                </Button>
                <Button size="compact" disabled={busy || unknown || row.isLatest || mode !== 'enabled'} onClick={() => mutate(row, 'restore-version')}>
                  {t('恢复为新版本', 'Restore as new')}
                </Button>
                <Button size="compact" disabled={busy || unknown || row.versionId === 'null'} onClick={() => mutate(row, 'permanent-delete')}>
                  {t('永久删除', 'Delete permanently')}
                </Button>
              </>
            ) : (
              <Button size="compact" disabled={busy || unknown || !row.isLatest || row.versionId === 'null'} onClick={() => mutate(row, 'restore-marker')}>
                {t('恢复删除标记', 'Remove marker')}
              </Button>
            )}
          </div>
        ))}
        {cursor ? (
          <Button disabled={busy} onClick={() => void load(true)}>
            {t('加载更多', 'Load more')}
          </Button>
        ) : null}
        {details ? (
          <section>
            <h4>{t('所选版本属性', 'Selected version properties')}</h4>
            <div>ACL: {details.acl ?? t('未知', 'Unknown')}</div>
            {Object.entries(details.headers).map(([k, v]) => (
              <div key={k} style={{ overflowWrap: 'anywhere' }}>
                {k}: {v}
              </div>
            ))}
          </section>
        ) : null}
      </div>
    </FormDialog>
  );
}
