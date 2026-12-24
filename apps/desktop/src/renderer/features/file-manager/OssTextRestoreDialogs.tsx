import { useEffect, useRef, useState } from 'react';
import type { FileManagerEntry, FileManagerLocation, FileManagerRequest, FileManagerResponse, FileManagerSource, OssRestoreBatchResult, OssRestorePriority, OssTextOpen } from '@astra/shared';
import { Button } from '../../ui/Button.js';
import { FormDialog } from '../../ui/FormDialog.js';

type Request = (input: FileManagerRequest) => Promise<FileManagerResponse>;
type Common = { zh: boolean; source: FileManagerSource; request: Request; onClose: () => void; onChanged: () => void };
const maxTextBytes = 5 * 1024 * 1024;
export function OssTextEditorDialog({ zh, source, entry, location, request, onClose, onChanged }: Common & { entry: FileManagerEntry; location: FileManagerLocation }) {
  const t = (a: string, b: string) => (zh ? a : b);
  const [original, setOriginal] = useState<OssTextOpen | null>(null),
    [draft, setDraft] = useState('');
  const [saveMode, setSaveMode] = useState<'as' | 'version'>('as');
  const [destination, setDestination] = useState(location),
    [name, setName] = useState('');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [receipt, setReceipt] = useState(''),
    [locked, setLocked] = useState(false);
  const active = useRef(false),
    epoch = useRef(0);
  useEffect(
    () => () => {
      epoch.current++;
    },
    [],
  );
  const dirty = Boolean(original && draft !== original.text);
  async function open() {
    if (active.current || original) return;
    active.current = true;
    const seq = ++epoch.current;
    setBusy(true);
    setError('');
    try {
      const result = await request({ action: 'oss-text-open', sourceId: source.id, entry });
      if (seq !== epoch.current) return;
      if (
        !result ||
        typeof result !== 'object' ||
        Array.isArray(result) ||
        !('kind' in result) ||
        result.kind !== 'oss-text-open' ||
        typeof result.canOverwrite !== 'boolean' ||
        result.encoding !== 'utf-8' ||
        result.identity !== entry.identity
      )
        throw Error('invalid edit receipt');
      setOriginal(result);
      setDraft(result.text);
    } catch {
      if (seq === epoch.current) setError(t('无法打开可完整核验的 UTF-8 文本（上限 5 MiB）。原对象未修改。', 'Could not open verifiable UTF-8 text (maximum 5 MiB). Original object unchanged.'));
    } finally {
      if (seq === epoch.current) {
        active.current = false;
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    void open();
  }, []);
  const byteLength = new TextEncoder().encode(draft).byteLength;
  async function save() {
    if (
      active.current ||
      locked ||
      !original ||
      (saveMode === 'as' && (!name || !destination.container || !destination.path.startsWith(source.prefix ?? ''))) ||
      (saveMode === 'version' && !original.canOverwrite) ||
      byteLength > maxTextBytes ||
      !window.confirm(
        saveMode === 'version'
          ? t('保存为同一对象的新版本？现有版本保留，远端并发写入可能改变当前版本。', 'Save as a new version of this object? Existing versions are retained; concurrent writes can change the current version.')
          : t('确认将当前修改另存为新对象？不会覆盖原对象或已有目标。', 'Save these edits as a new object? Neither the original nor an existing destination will be overwritten.'),
      )
    )
      return;
    active.current = true;
    const seq = ++epoch.current;
    setBusy(true);
    setError('');
    try {
      const result = await request(
        saveMode === 'version'
          ? { action: 'oss-text-save-version', sourceId: source.id, editId: original.editId, text: draft, confirmed: true, acceptNonAtomic: true }
          : { action: 'oss-text-save-as', sourceId: source.id, editId: original.editId, destination, name, text: draft, confirmed: true },
      );
      if (seq !== epoch.current) return;
      if (!result || typeof result !== 'object' || Array.isArray(result) || !('kind' in result) || result.kind !== 'oss-text-save') throw Error('invalid save receipt');
      setLocked(true);
      if (result.status === 'completed' && result.entry) {
        setReceipt(result.message + ' · ' + result.entry.location.container + '/' + result.entry.location.path);
        onChanged();
      } else
        setError(
          t(
            result.status === 'failed' ? '另存失败。保留当前草稿，请核对后重新打开原对象。' : '另存结果未知。保留当前草稿，请只读核对目标，不会重试。',
            result.status === 'failed' ? 'Save failed. Draft retained; check and reopen the original.' : 'Save result unknown. Draft retained; verify the destination. No retry.',
          ) +
            ' ' +
            result.message,
        );
    } catch {
      if (seq === epoch.current) {
        setLocked(true);
        setError(t('另存结果未确认，当前草稿已保留且禁止重发。请核对真实目标。', 'Save result unconfirmed. Draft retained and replay disabled. Verify the actual destination.'));
      }
    } finally {
      if (seq === epoch.current) {
        active.current = false;
        setBusy(false);
      }
    }
  }
  function close() {
    if (!busy && (!dirty || Boolean(receipt) || window.confirm(t('关闭将放弃当前未保存草稿，确认？', 'Closing discards this unsaved draft. Continue?')))) onClose();
  }
  return (
    <FormDialog
      zh={zh}
      title={t('OSS 文本编辑 / 另存', 'OSS text edit / save as')}
      busy={busy}
      className="oss-text-dialog"
      submitLabel={saveMode === 'version' ? t('保存新版本', 'Save new version') : t('另存新对象', 'Save as new object')}
      submitDisabled={!original || locked || byteLength > maxTextBytes || (saveMode === 'version' ? !original.canOverwrite : !name || !destination.container || !destination.path.startsWith(source.prefix ?? ''))}
      onSubmit={(e) => {
        e.preventDefault();
        return save();
      }}
      onClose={close}
    >
      <div className="oss-action-form">
        <p className="file-manager-muted">
          {source.name} · {entry.location.container}/{entry.location.path}
        </p>
        <p>
          {t(
            '仅在已启用版本控制、精确核验当前版本和完整属性时支持原位保存新版本。否则可安全另存到未启用版本控制的新对象。',
            'Save in place as a new version only when versioning is enabled and the current version and metadata are verified. Otherwise save as a new object in a non-versioned bucket.',
          )}
        </p>
        {error ? (
          <p role="alert" className="file-manager-error">
            {error}
          </p>
        ) : null}
        {receipt ? <p role="status">{receipt}</p> : null}
        {!original && !busy ? <Button onClick={open}>{t('重试读取', 'Retry reading')}</Button> : null}
        {original ? (
          <>
            <div className="oss-text-columns">
              <label>
                {t('原始 UTF-8 内容（只读）', 'Original UTF-8 (read-only)')}
                <textarea readOnly rows={12} value={original.text} spellCheck={false} />
              </label>
              <label>
                {t('修改后的内容', 'Edited content')}
                <textarea rows={12} value={draft} readOnly={locked} onChange={(e) => setDraft(e.target.value)} spellCheck={false} />
              </label>
            </div>
            <p role="status" className="file-manager-muted">
              {dirty ? t('草稿已修改', 'Draft changed') : t('没有修改', 'Unchanged')} · {byteLength} / {maxTextBytes} B
            </p>
            <label>
              {t('保存方式', 'Save mode')}
              <select value={saveMode} disabled={locked || busy} onChange={(e) => setSaveMode(e.target.value === 'version' ? 'version' : 'as')}>
                <option value="as">{t('另存新对象', 'Save as new object')}</option>
                <option value="version" disabled={!original.canOverwrite}>
                  {t('原位保存新版本', 'Save in place as a new version')}
                </option>
              </select>
            </label>
            {saveMode === 'version' ? (
              <p>{t('会保留原版本；远端并发写入无法原子禁止，请核对当前版本。', 'Original version retained. Concurrent remote writes cannot be atomically prevented; verify current version.')}</p>
            ) : (
              <>
                <label>
                  {t('目标 Bucket', 'Destination bucket')}
                  <input readOnly={locked || Boolean(source.bucket)} value={destination.container} onChange={(e) => setDestination((old) => ({ ...old, container: e.target.value }))} />
                </label>
                <label>
                  {t('目标目录前缀（原始 Key）', 'Destination folder prefix (exact key)')}
                  <input readOnly={locked} value={destination.path} onChange={(e) => setDestination((old) => ({ ...old, path: e.target.value }))} />
                </label>
                <label>
                  {t('新对象名称', 'New object name')}
                  <input readOnly={locked} required value={name} onChange={(e) => setName(e.target.value)} />
                </label>
              </>
            )}
            {locked ? <p className="file-manager-muted">{t('本次另存已结束或结果未知，草稿仍可选取复制，不允许重发。', 'This save attempt has ended or is uncertain. Draft remains selectable; replay is disabled.')}</p> : null}
          </>
        ) : null}
      </div>
    </FormDialog>
  );
}
export const archiveClass = (value: string | undefined | null) => value === 'Archive' || value === 'ColdArchive' || value === 'DeepColdArchive';
export function OssRestoreBatchDialog({ zh, source, entries, request, onClose, onChanged }: Common & { entries: FileManagerEntry[] }) {
  const t = (a: string, b: string) => (zh ? a : b);
  const [days, setDays] = useState(1),
    [priority, setPriority] = useState<OssRestorePriority>('Standard');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [locked, setLocked] = useState(false),
    [result, setResult] = useState<OssRestoreBatchResult | null>(null);
  const active = useRef(false),
    epoch = useRef(0);
  useEffect(
    () => () => {
      epoch.current++;
    },
    [],
  );
  const archived = entries.some((e) => e.storageClass === 'Archive'),
    deep = entries.some((e) => e.storageClass === 'DeepColdArchive'),
    cold = entries.some((e) => e.storageClass === 'ColdArchive' || e.storageClass === 'DeepColdArchive');
  const mixed = archived && cold;
  const valid =
    entries.length > 0 && entries.length <= 100 && !mixed && entries.every((e) => e.kind === 'file' && archiveClass(e.storageClass)) && Number.isInteger(days) && days >= 1 && days <= (archived ? 7 : 365) && (!deep || priority !== 'Bulk');
  async function submit() {
    if (
      !valid ||
      locked ||
      active.current ||
      !window.confirm(
        t('确认对这些归档对象提交解冻请求？可能产生 OSS 请求、取回及存储费用，实际解冻需等待。', 'Submit restore requests for these archived objects? OSS request, retrieval and storage costs may apply. Actual restoration takes time.'),
      )
    )
      return;
    active.current = true;
    const seq = ++epoch.current;
    setBusy(true);
    setError('');
    try {
      const reply = await request({ action: 'oss-restore-batch', sourceId: source.id, entries, days, ...(archived ? {} : { priority }), confirmed: true, acceptCosts: true });
      if (seq !== epoch.current) return;
      if (!reply || typeof reply !== 'object' || Array.isArray(reply) || !('kind' in reply) || reply.kind !== 'oss-restore-batch') throw Error('invalid restore receipt');
      setResult(reply);
      setLocked(true);
      onChanged();
    } catch {
      if (seq === epoch.current) {
        setLocked(true);
        setError(t('未确认批量解冻结果。请核对对象真实状态；不会自动重试。', 'Batch restore result unconfirmed. Verify actual object states; no automatic retry.'));
      }
    } finally {
      if (seq === epoch.current) {
        active.current = false;
        setBusy(false);
      }
    }
  }
  return (
    <FormDialog
      zh={zh}
      title={t('批量解冻归档对象', 'Batch restore archived objects')}
      busy={busy}
      className="oss-management-dialog"
      submitLabel={t('确认提交解冻', 'Submit restore requests')}
      submitDisabled={!valid || locked}
      onSubmit={(e) => {
        e.preventDefault();
        return submit();
      }}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className="oss-action-form">
        <p>
          {source.name} · {entries.length} {t('个对象', 'objects')}
        </p>
        {mixed ? (
          <p role="alert" className="file-manager-error">
            {t('Archive 与 ColdArchive / DeepColdArchive 请分开提交：保留期和优先级规则不同。', 'Submit Archive separately from ColdArchive / DeepColdArchive; duration and priority rules differ.')}
          </p>
        ) : null}
        <label>
          {t('解冻保留天数', 'Restore retention days')} (1–{archived ? 7 : 365})<input type="number" min={1} max={archived ? 7 : 365} value={days} onChange={(e) => setDays(Number(e.target.value))} readOnly={locked} />
        </label>
        {!archived ? (
          <label>
            {t('解冻优先级', 'Restore priority')}
            <select value={priority} disabled={locked} onChange={(e) => setPriority(e.target.value as OssRestorePriority)}>
              <option>Standard</option>
              <option>Expedited</option>
              {!deep ? <option>Bulk</option> : null}
            </select>
          </label>
        ) : null}
        <p>{t('提交不代表已解冻完成。请刷新每个对象的解冻状态。费用由 OSS 实际计费。', 'Submission does not mean restoration is complete. Refresh each object’s restore status. OSS determines actual charges.')}</p>
        {error ? (
          <p className="file-manager-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="oss-batch-items">
          {result
            ? result.items.map((item) => (
                <div key={JSON.stringify(item.entry.location)}>
                  <strong>{item.entry.location.path}</strong>
                  <small>
                    {item.status === 'completed' ? t('已受理 / 已在处理', 'Accepted / already processing') : item.status === 'failed' ? t('失败', 'Failed') : item.status === 'unknown' ? t('未知', 'Unknown') : t('未提交', 'Skipped')} ·{' '}
                    {item.message}
                  </small>
                </div>
              ))
            : entries.map((item) => (
                <div key={JSON.stringify(item.location)}>
                  <strong>{item.location.path}</strong>
                  <small>{item.storageClass ?? '—'}</small>
                </div>
              ))}
        </div>
      </div>
    </FormDialog>
  );
}
