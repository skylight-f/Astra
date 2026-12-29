import { useEffect, useId, useRef, useState } from 'react';
import {
  isOssHeaderName,
  isOssHeaderValue,
  ossEditableHeaders,
  validOssHeaderPatch,
  type FileManagerEntry,
  type FileManagerRequest,
  type FileManagerResponse,
  type FileManagerSource,
  type OssManagementResponse,
  type OssStorageClass,
} from '@astra/shared';
import { Button } from '../../ui/Button.js';
import { FormDialog } from '../../ui/FormDialog.js';
import { browseFailureText, canEditOssHeaders, ossAddress, storageName } from './fileBrowse.js';
type Props = { zh: boolean; source: FileManagerSource; entries: FileManagerEntry[]; request: (input: FileManagerRequest) => Promise<FileManagerResponse>; onClose: () => void; onChanged: () => void };
type Row = { id: number; name: string; value: string; remove: boolean };
type Receipt = Pick<Extract<OssManagementResponse, { kind: 'mutation' }>, 'status' | 'message'>;
type Info = Extract<OssManagementResponse, { kind: 'object-info' }>;
const classes: OssStorageClass[] = ['Standard', 'IA', 'Archive', 'ColdArchive', 'DeepColdArchive'];
const display = (key: string) =>
  key.startsWith('x-oss-meta-')
    ? key
    : key
        .split('-')
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join('-');
const keyOf = (row: Row) => row.name.trim().toLowerCase();

export function OssHeadersDialog({ zh, source, entries, request, onClose, onChanged }: Props) {
  const t = (a: string, b: string) => (zh ? a : b);
  const entry = entries.length === 1 ? entries[0] : undefined;
  const [info, setInfo] = useState<Info | null>(null);
  const [readError, setReadError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [storage, setStorage] = useState<OssStorageClass | ''>('');
  const [rows, setRows] = useState<Row[]>([]);
  const [receipts, setReceipts] = useState<Receipt[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const stopped = useRef(false);
  const active = useRef(false);
  const next = useRef(0);
  const suggestions = useId();
  useEffect(() => {
    stopped.current = false;
    return () => {
      stopped.current = true;
    };
  }, []);
  useEffect(() => {
    if (!entry) return;
    let disposed = false;
    async function read(target: FileManagerEntry) {
      if (disposed) return;
      try {
        const result = await request({ action: 'oss-manage', sourceId: source.id, expectedBrowseScope: source.browseScope, operation: { kind: 'object-info', entry: target } });
        if (disposed) return;
        if (result && !Array.isArray(result) && 'kind' in result) {
          if (result.kind === 'browse-failure') {
            setReadError(browseFailureText(result.code, zh));
            return;
          }
          if (result.kind === 'object-info') {
            setInfo(result);
            return;
          }
        }
        throw Error('missing attributes');
      } catch {
        if (!disposed) setReadError(zh ? '无法读取对象属性，请刷新后重试。' : 'Could not read object properties. Refresh to try again.');
      }
    }
    queueMicrotask(() => void read(entry));
    return () => {
      disposed = true;
    };
  }, [entry, request, source.id, source.browseScope, refresh, zh]);
  function add(name: string, value = '') {
    setRows([...rows, { id: ++next.current, name: display(name), value, remove: false }]);
  }
  const keys = rows.map(keyOf);
  const duplicate = new Set(keys).size !== rows.length;
  const headers = Object.fromEntries(rows.filter((row) => !row.remove).map((row) => [keyOf(row), row.value]));
  const remove = rows.filter((row) => row.remove).map(keyOf);
  const valid = validOssHeaderPatch(headers, remove) && !duplicate;
  const changed = !!(storage && storage !== info?.storageClass) || rows.some((row) => !info || (row.remove ? Object.hasOwn(info.headers, keyOf(row)) : info.headers[keyOf(row)] !== row.value));
  const eligible = canEditOssHeaders(entries) && (!entry || (!!info && ['Standard', 'IA'].includes(info.storageClass ?? '')));
  const canSubmit = eligible && changed && valid && !busy;
  const count = entries.length;
  const completed = receipts?.filter((item) => item.status === 'completed').length ?? 0;
  const failed = receipts?.filter((item) => item.status === 'failed').length ?? 0;
  const uncertain = receipts?.some((item) => item.status === 'unknown');
  const close = () => {
    if (active.current) return;
    if (receipts && (completed || uncertain)) onChanged();
    onClose();
  };
  async function submit() {
    if (receipts) {
      close();
      return;
    }
    if (!canSubmit || active.current) return;
    const summary = [...Object.keys(headers).map(display), ...remove.map((key) => t('删除 ', 'Remove ') + display(key)), ...(storage ? [storageName(storage, zh)] : [])].join(' · ');
    if (
      !window.confirm(
        t('确认修改 ' + count + ' 个文件？', 'Update ' + count + ' files?') +
          '\n' +
          summary +
          '\n' +
          t('逐项写入，不能整体撤销。并发写入可能冲突，暂停版本控制时可能覆盖 null 版本。', 'Changes apply individually. Concurrent writes may conflict and suspended versioning can overwrite the null version.'),
      )
    )
      return;
    active.current = true;
    setBusy(true);
    setReceipts([]);
    const results: Receipt[] = [];
    try {
      for (const target of entries) {
        if (stopped.current) break;
        let receipt: Receipt = { status: 'unknown', message: t('未确认结果，请刷新并核对对象。', 'Unconfirmed. Refresh and check the object.') };
        try {
          const answer = await request({
            action: 'oss-manage',
            sourceId: source.id,
            expectedBrowseScope: source.browseScope,
            operation: { kind: 'metadata', entry: target, headers, ...(remove.length ? { removeHeaders: remove } : {}), ...(storage ? { storageClass: storage } : {}), confirmed: true, acceptNonAtomic: true },
          });
          if (answer && !Array.isArray(answer) && 'kind' in answer && answer.kind === 'mutation' && answer.operation === 'metadata') receipt = { status: answer.status, message: answer.message };
        } catch {
          /* 未收到确认时保留当前结果并停止，不重发写请求。 */
        }
        results.push(receipt);
        setReceipts([...results]);
        if (receipt.status === 'unknown') break;
      }
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  return (
    <FormDialog
      zh={zh}
      title={entry ? t('HTTP 头与存储类型', 'HTTP headers and storage') : t('批量设置 HTTP 头', 'Edit HTTP headers')}
      className="oss-management-dialog"
      busy={false}
      submitBusy={busy}
      submitBusyLabel={t('正在保存…', 'Saving…')}
      onClose={close}
      submitLabel={receipts ? t('完成', 'Done') : t('保存修改', 'Save changes')}
      submitDisabled={busy || (!receipts && !canSubmit)}
      submitVariant={!receipts && remove.length ? 'danger' : 'primary'}
      footerLeading={
        busy && count > 1 ? (
          <Button
            disabled={stopping}
            onClick={() => {
              stopped.current = true;
              setStopping(true);
            }}
          >
            {stopping ? t('正在停止…', 'Stopping…') : t('当前项后停止', 'Stop after current')}
          </Button>
        ) : undefined
      }
      onSubmit={(event) => {
        event.preventDefault();
        return submit();
      }}
    >
      <section className="oss-action-form">
        {receipts ? (
          <>
            <strong role="status">
              {t('已处理', 'Processed')} {receipts.length}/{count} · {t('已核验', 'Verified')} {completed} · {t('失败', 'Failed')} {failed}
              {!busy && count > receipts.length ? ' · ' + t('未执行 ', 'Not started ') + (count - receipts.length) : ''}
            </strong>
            {uncertain && (
              <p role="alert" className="file-manager-error">
                {t('有一项结果未确认，已停止后续写入。请核对后再操作。', 'One result is unconfirmed. Further writes stopped. Verify the object before continuing.')}
              </p>
            )}
            <div className="oss-batch-items">
              {entries.map((item, i) => {
                const result = receipts[i];
                const state = !result
                  ? busy
                    ? i === receipts.length
                      ? t('处理中', 'Working')
                      : t('等待中', 'Waiting')
                    : t('未执行', 'Not started')
                  : result.status === 'completed'
                    ? t('已核验', 'Verified')
                    : result.status === 'unknown'
                      ? t('待核对', 'Unconfirmed')
                      : t('失败', 'Failed');
                return (
                  <div key={ossAddress(item.location)}>
                    <strong>{ossAddress(item.location)}</strong>
                    <small className={result && result.status !== 'completed' ? 'file-manager-error' : undefined}>
                      {state}
                      {result ? ' · ' + result.message : ''}
                    </small>
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <>
            {entry ? (
              <div className="oss-batch-route">
                <strong>{entry.name}</strong>
                <small>{ossAddress(entry.location)}</small>
              </div>
            ) : (
              <details>
                <summary>
                  {t('已选文件', 'Selected files')} · {count}
                </summary>
                <div className="oss-batch-items">
                  {entries.map((item) => (
                    <div key={ossAddress(item.location)}>{ossAddress(item.location)}</div>
                  ))}
                </div>
              </details>
            )}
            {entry && !info ? (
              readError ? (
                <div role="alert" className="file-manager-error">
                  {readError}
                  <Button
                    onClick={() => {
                      setReadError('');
                      setRefresh((v) => v + 1);
                    }}
                  >
                    {t('重试', 'Retry')}
                  </Button>
                </div>
              ) : (
                <small role="status">{t('正在读取当前 HTTP 头…', 'Reading current headers…')}</small>
              )
            ) : !eligible ? (
              <p role="alert" className="file-manager-error">
                {t('请选择最多 100 个标准或低频访问的普通文件。', 'Select up to 100 Standard or IA files.')}
              </p>
            ) : (
              <>
                {info && Object.keys(info.headers).length > 0 && (
                  <div className="oss-existing-headers">
                    <small>{t('当前 HTTP 头 · 选择字段进行编辑', 'Current HTTP headers · select one to edit')}</small>
                    {Object.entries(info.headers).map(([key, value]) => (
                      <button type="button" key={key} disabled={keys.includes(key) || rows.length >= 100} onClick={() => add(key, value)}>
                        <span>{display(key)}</span>
                        <span>{value}</span>
                      </button>
                    ))}
                  </div>
                )}
                <div className="oss-controls">
                  <Button size="compact" disabled={rows.length >= 100} onClick={() => add('')}>
                    {t('添加 HTTP 头', 'Add header')}
                  </Button>
                  <Button size="compact" disabled={rows.length >= 100} onClick={() => add('x-oss-meta-')}>
                    {t('添加自定义元数据', 'Add custom metadata')}
                  </Button>
                </div>
                <datalist id={suggestions}>
                  {ossEditableHeaders.map((key) => (
                    <option key={key} value={display(key)} />
                  ))}
                </datalist>
                {rows.map((row, i) => {
                  const patch = (value: Partial<Row>) => setRows(rows.map((old) => (old === row ? { ...old, ...value } : old)));
                  const name = keyOf(row);
                  const custom = name.startsWith('x-oss-meta-');
                  return (
                    <div key={row.id} className="oss-header-row">
                      <input
                        list={suggestions}
                        autoComplete="off"
                        spellCheck={false}
                        aria-label={t('字段名 ', 'Header ') + (i + 1)}
                        placeholder={custom ? 'x-oss-meta-key' : 'Cache-Control'}
                        value={row.name}
                        maxLength={139}
                        aria-invalid={!!name && (!isOssHeaderName(name) || keys.indexOf(name) !== i)}
                        onChange={(e) => patch({ name: e.target.value, remove: false })}
                      />
                      {row.remove ? (
                        <strong>{t('将从文件删除', 'Will be deleted')}</strong>
                      ) : (
                        <input
                          autoComplete="off"
                          spellCheck={false}
                          aria-label={t('字段值 ', 'Value ') + (i + 1)}
                          placeholder={name === 'content-type' ? 'image/png' : name === 'cache-control' ? 'max-age=3600' : t('字段值', 'Value')}
                          value={row.value}
                          maxLength={2048}
                          aria-invalid={!isOssHeaderValue(row.value)}
                          onChange={(e) => patch({ value: e.target.value })}
                        />
                      )}
                      <Button size="compact" disabled={!isOssHeaderName(name) || name === 'content-type' || (!!info && !Object.hasOwn(info.headers, name))} aria-pressed={row.remove} onClick={() => patch({ remove: !row.remove })}>
                        {row.remove ? t('取消删除', 'Undo') : t('删除字段', 'Delete header')}
                      </Button>
                      <Button size="compact" title={t('取消此项修改', 'Discard this change')} aria-label={t('取消此项修改 ', 'Discard change ') + (i + 1)} onClick={() => setRows(rows.filter((old) => old !== row))}>
                        ×
                      </Button>
                    </div>
                  );
                })}
                {duplicate ? (
                  <p className="file-manager-error" role="alert">
                    {t('字段名重复，大小写不区分。', 'Header names must be unique, ignoring case.')}
                  </p>
                ) : rows.length > 0 && !valid ? (
                  <p className="file-manager-muted">{t('选择标准字段或填写 x-oss-meta- 开头的名称，值为 1–2048 个可打印 ASCII 字符。', 'Choose a standard header or an x-oss-meta- name. Enter 1–2048 printable ASCII characters.')}</p>
                ) : null}
                <label>
                  {t('存储类型', 'Storage class')}
                  <select value={storage} onChange={(e) => setStorage(e.target.value as OssStorageClass | '')}>
                    <option value="">
                      {t('保持不变', 'Keep current')}
                      {info ? ' · ' + storageName(info.storageClass, zh) : ''}
                    </option>
                    {classes.map((value) => (
                      <option key={value} value={value}>
                        {storageName(value, zh)}
                      </option>
                    ))}
                  </select>
                </label>
                {storage && <small className="oss-write-warning">{t('更改存储类型可能产生费用。大于 1 GiB 的对象不支持在这里转换。', 'Storage changes may incur charges. Conversion here is limited to 1 GiB per object.')}</small>}
                <p className="file-manager-muted">{t('只修改列出的字段。每个文件独立核验，遇到未确认的结果会停止。', 'Only listed fields change. Each file is verified separately. Processing stops on an unconfirmed result.')}</p>
              </>
            )}
          </>
        )}
      </section>
    </FormDialog>
  );
}
