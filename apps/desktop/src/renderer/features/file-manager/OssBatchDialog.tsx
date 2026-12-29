import { OssDestinationPicker, type OssDestination } from './OssDestinationPicker.js';
import { ossAddress, ossFolderAt, confirmOssTransfer, planFailureText } from './fileBrowse.js';
import { useEffect, useRef, useState } from 'react';
import type { FileManagerTransfer, FileManagerFavorite, FileManagerEntry, FileManagerLocation, FileManagerRequest, FileManagerResponse, FileManagerSource, OssBatchAction, OssBatchRequest, OssBatchView } from '@astra/shared';
import { Button } from '../../ui/Button.js';
import { FormDialog } from '../../ui/FormDialog.js';
type Props = {
  zh: boolean;
  source: FileManagerSource;
  location: FileManagerLocation;
  region?: string;
  sources: FileManagerSource[];
  favorites: FileManagerFavorite[];
  onQueued: (target: OssDestination, job: FileManagerTransfer) => void;
  entries: FileManagerEntry[];
  action: OssBatchAction;
  intent?: 'rename' | 'paste';
  request: (input: FileManagerRequest) => Promise<FileManagerResponse>;
  onClose: () => void;
  onChanged: (result: OssBatchView) => void;
};

function copyName(name: string, folder: boolean) {
  const dot = folder ? -1 : name.lastIndexOf('.');
  const end = dot > 0 ? dot : name.length;
  return name.slice(0, end) + ' (1)' + name.slice(end);
}

export function OssBatchDialog({ zh, source, location, region, sources, favorites, entries, action, intent, request, onQueued, onClose, onChanged }: Props) {
  const t = (a: string, b: string) => (zh ? a : b);
  const item = entries.length === 1 ? entries[0] : undefined;
  const originalPath = item?.location.path.replace(/\/$/u, '') ?? '';
  const original = originalPath.split('/').at(-1) ?? '';
  const duplicate = action === 'copy' && item?.location.container === location.container && location.path + original === originalPath;
  const rename = intent === 'rename';
  const [target, setTarget] = useState<OssDestination>({ source, location, region });
  const [picking, setPicking] = useState(false);
  const destination = target.location;
  const remoteTransfer = target.source.id !== source.id || Boolean(target.region && region && target.region !== region);
  const canRenameTarget = item && (!remoteTransfer || item.kind === 'file');
  const [renameTo, setRenameTo] = useState(intent && item ? (duplicate ? copyName(original, item.kind === 'directory') : original) : '');
  const [view, setView] = useState<OssBatchView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const active = useRef(false);
  const epoch = useRef(0);
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const input = nameInput.current;
    if (input && intent) {
      input.focus();
      const dot = input.value.lastIndexOf('.');
      input.setSelectionRange(0, item?.kind === 'file' && dot > 0 ? dot : input.value.length);
    }
    return () => {
      epoch.current++;
    };
  }, [intent, item]);
  const title = rename ? t('重命名', 'Rename') : action === 'move' ? t('移动到', 'Move to') : action === 'delete' ? t('删除', 'Delete') : t('复制到', 'Copy to');
  const deleting = action === 'delete';
  const review = view?.state === 'review';
  const moveReview = view?.state === 'move-review' && view.moveReview;
  const terminal = Boolean(view && ['finished', 'cancelled', 'expired'].includes(view.state));
  const preservingName = intent === 'paste' && item && renameTo === original;
  const invalidName = !preservingName && (rename || (intent && item) || renameTo) && (!renameTo.trim() || renameTo === '.' || renameTo === '..' || /[\\/\p{Cc}]/u.test(renameTo) || renameTo.length > 255);
  const unchanged = item && destination.container === item.location.container && destination.path + (renameTo || original) === originalPath;
  const nested = entries.some((entry) => entry.kind === 'directory' && entry.location.container === destination.container && destination.path.startsWith(entry.location.path));
  const validDestination = Boolean(destination.container && ossFolderAt(ossAddress(destination), target.source)?.location.path === destination.path);
  const canStart = deleting || (!invalidName && validDestination && !nested && !(unchanged && (action === 'move' || renameTo)));
  const pending = view?.items.some((row) => (deleting ? row.deleteStatus === 'pending' : row.copyStatus === 'pending'));
  const canSubmit = !view ? canStart && !uncertain : terminal || (!uncertain && (review ? pending : Boolean(moveReview)));
  const copyLabel = rename ? t('复制为新名称', 'Copy under new name') : t('开始复制', 'Copy');
  const submitLabel = !view
    ? remoteTransfer
      ? t('加入传输队列', 'Queue transfer')
      : intent
        ? copyLabel
        : t('检查所选项目', 'Review items')
    : review
      ? deleting
        ? t('确认删除', 'Delete')
        : copyLabel
      : moveReview
        ? rename
          ? t('删除原件，完成重命名', 'Delete original and finish')
          : t('确认删除源文件', 'Delete originals')
        : t('完成', 'Done');
  const describe = {
    review: t('请核对以下项目', 'Review these items'),
    copying: t('正在复制', 'Copying'),
    'move-review': t('已核验副本，源文件仍保留', 'Copies verified. Originals retained.'),
    deleting: t('正在删除', 'Deleting'),
    finished: t('处理结果', 'Results'),
    cancelled: t('已取消', 'Cancelled'),
    expired: t('操作已过期', 'Expired'),
  };
  async function invoke(first: OssBatchRequest, closeAfter = false) {
    if (active.current) return;
    active.current = true;
    const step = ++epoch.current;
    setBusy(true);
    setError('');
    let operation = first;
    const ask = async (op: OssBatchRequest) => {
      const result = await request({ action: 'oss-batch', sourceId: source.id, expectedBrowseScope: source.browseScope, operation: op });
      if (result && !Array.isArray(result) && 'kind' in result && result.kind === 'oss-plan-failure' && op.kind === 'plan') {
        if (step === epoch.current) setError(planFailureText(result.code, zh));
        return null;
      }
      if (!result || typeof result !== 'object' || Array.isArray(result) || !('kind' in result) || result.kind !== 'oss-batch') throw Error('invalid batch');
      return result;
    };
    try {
      let result = await ask(operation);
      if (!result || step !== epoch.current) return;
      setView(result);
      // 粘贴和重命名已经明确选择了目标，只有完整预检通过时才接着复制。
      if (operation.kind === 'plan' && intent && !deleting && result.state === 'review' && result.items.length && result.items.every((row) => row.copyStatus === 'pending')) {
        operation = { kind: 'execute', planId: result.planId, confirmed: true };
        result = await ask(operation);
        if (!result || step !== epoch.current) return;
        setView(result);
      }
      if (operation.kind === 'status' && result.state === 'move-review' && result.moveReview) setUncertain(false);
      if (['move-review', 'finished', 'cancelled'].includes(result.state) && (result.summary.copied || result.summary.deleted || result.summary.unknown)) onChanged(result);
      if (closeAfter && result.state === 'cancelled') onClose();
    } catch {
      if (step !== epoch.current) return;
      if (operation.kind === 'plan') setError(t('未开始复制或删除。请检查目标地域、目录权限和选择范围。', 'No writes started. Check region, folder permissions and selection.'));
      else {
        setError(t('操作结果未确认，请刷新状态后核对。', 'The result is unconfirmed. Refresh the status to check.'));
        if (operation.kind !== 'status') setUncertain(true);
      }
    } finally {
      if (step === epoch.current) {
        active.current = false;
        setBusy(false);
      }
    }
  }
  const close = () => {
    if (busy) return;
    if (view && !terminal && !uncertain) {
      void invoke({ kind: 'cancel', planId: view.planId }, true);
      return;
    }
    onClose();
  };
  async function submit() {
    if (!canSubmit || busy) return;
    if (!view) {
      if (remoteTransfer && !deleting) {
        if (active.current) return;
        if (!source.browseScope || !target.source.browseScope) {
          setError(t('来源已变更，请重新选择。', 'The connection changed. Select again.'));
          return;
        }
        if (!confirmOssTransfer(destination, zh)) return;
        active.current = true;
        const seq = ++epoch.current;
        setBusy(true);
        setError('');
        try {
          const result = await request({
            action: 'oss-transfer-copy',
            sourceId: source.id,
            browseScope: source.browseScope,
            destinationSourceId: target.source.id,
            destinationBrowseScope: target.source.browseScope,
            destination,
            entries,
            move: action === 'move',
            ...(canRenameTarget && renameTo ? { name: renameTo } : {}),
            confirmed: true,
            acceptCosts: true,
          });
          if (seq !== epoch.current) return;
          if (result && !Array.isArray(result) && 'kind' in result && result.kind === 'oss-plan-failure') {
            setError(planFailureText(result.code, zh));
            return;
          }
          if (!result || Array.isArray(result) || !('direction' in result) || result.direction !== 'copy') throw Error('missing transfer');
          onQueued(target, result);
          onClose();
        } catch {
          if (seq === epoch.current) {
            setUncertain(true);
            setError(t('未确认是否加入队列。请关闭窗口并核对传输队列，避免重复发起。', 'Queueing was not confirmed. Close this dialog and check the queue before retrying.'));
          }
        } finally {
          active.current = false;
          setBusy(false);
        }
        return;
      }
      void invoke({ kind: 'plan', action, entries, ...(!deleting ? { destination, ...(renameTo && !preservingName ? { renameTo } : {}) } : {}) });
    } else if (terminal) close();
    else if (review) void invoke({ kind: 'execute', planId: view.planId, confirmed: true, ...(deleting ? { acceptNonAtomicRisk: true as const } : {}) });
    else if (moveReview) void invoke({ kind: 'confirm-move-delete', moveReviewId: moveReview.moveReviewId, confirmed: true, acceptNonAtomicRisk: true });
  }
  if (picking)
    return (
      <OssDestinationPicker
        zh={zh}
        sources={sources}
        favorites={favorites}
        request={request}
        initial={{ ...target, location: validDestination ? destination : { container: target.source.bucket ?? '', path: target.source.prefix ?? '' } }}
        onChoose={(choice) => {
          setTarget(choice);
          setPicking(false);
          setError('');
          if (item?.kind !== 'file') setRenameTo('');
        }}
        onCancel={() => setPicking(false)}
      />
    );
  return (
    <FormDialog
      zh={zh}
      title={title}
      busy={busy}
      submitDisabled={!canSubmit}
      submitLabel={submitLabel}
      submitVariant={moveReview || (review && deleting) ? 'danger' : 'primary'}
      footerHint={moveReview ? t('取消可保留两份文件。', 'Cancel to keep both copies.') : undefined}
      onSubmit={(e) => {
        e.preventDefault();
        return submit();
      }}
      onClose={close}
      className="oss-management-dialog"
    >
      <section className="oss-batch-dialog">
        {!view && (
          <>
            <div className="oss-batch-route">
              <strong>{item ? original : t(`已选 ${entries.length} 项`, `${entries.length} selected`)}</strong>
              <small>{item ? ossAddress(item.location) : source.name}</small>
              {intent === 'paste' && <span>→ {ossAddress(destination)}</span>}
            </div>
            {!deleting && (
              <>
                {!intent && (
                  <>
                    <div className="oss-picker-target">
                      <div>
                        <small>{t('目标连接和 Bucket', 'Destination connection and bucket')}</small>
                        <strong>
                          {target.source.name} / {destination.container}
                        </strong>
                      </div>
                      <Button size="compact" disabled={uncertain} onClick={() => setPicking(true)}>
                        {t('浏览目录', 'Browse folders')}
                      </Button>
                    </div>
                    <label>
                      {t('目标目录', 'Destination folder')}
                      <input
                        value={destination.path}
                        aria-invalid={!validDestination}
                        spellCheck={false}
                        placeholder={t('留空表示根目录，子目录以 / 结尾', 'Leave blank for root or end the folder path with /')}
                        onChange={(e) => setTarget({ ...target, location: { ...destination, path: e.target.value } })}
                      />
                    </label>
                  </>
                )}
                {canRenameTarget && (
                  <label>
                    {rename ? t('新名称', 'New name') : t('目标名称', 'Destination name')}
                    <input ref={nameInput} value={renameTo} maxLength={255} placeholder={original} spellCheck={false} onChange={(e) => setRenameTo(e.target.value)} />
                  </label>
                )}
                {invalidName || nested || !validDestination || (unchanged && renameTo) ? (
                  <p className="file-manager-error">{t('请使用有效的新名称或其他目录。目录路径以 / 结尾，且不能指向所选目录或它的子目录。', 'Choose a valid name or another folder outside the source tree.')}</p>
                ) : null}
              </>
            )}
            <p className="file-manager-muted">
              {deleting
                ? t('将先展开目录并核对对象，确认后才会删除。', 'Review all objects before confirming deletion.')
                : remoteTransfer
                  ? t('将通过本机中转，仅复制内容，会产生流量和请求费用。移动时会先保留原件供核对。', 'This transfer streams file contents only via this computer. Transfer and request costs apply. Originals are retained for review.')
                  : unchanged && action === 'move' && !intent
                    ? t('请选择其他目标目录或更改名称。', 'Choose a different destination or change the name.')
                    : action === 'move'
                      ? t('先复制并核对内容，再由你确认删除原件。', 'Copies are verified before you confirm deletion of the originals.')
                      : t('使用 OSS 服务端复制，同名文件会在写入前询问。', 'Server-side copy. You will be asked before replacing existing files.')}
            </p>
          </>
        )}
        {error && (
          <p role="alert" className="file-manager-error">
            {error}
          </p>
        )}
        {view && (
          <>
            <strong role="status">{describe[view.state]}</strong>
            <div className="oss-batch-summary">
              <span>
                {t('共', 'Total')} {view.summary.objects}
              </span>
              {view.summary.copied > 0 && (
                <span>
                  {t('已复制', 'Copied')} {view.summary.copied}
                </span>
              )}
              {view.summary.deleted > 0 && (
                <span>
                  {t('已删除', 'Deleted')} {view.summary.deleted}
                </span>
              )}
              {view.summary.skipped > 0 && (
                <span>
                  {t('跳过', 'Skipped')} {view.summary.skipped}
                </span>
              )}
              {view.summary.failed > 0 && (
                <span>
                  {t('失败', 'Failed')} {view.summary.failed}
                </span>
              )}
              {view.summary.unknown > 0 && (
                <span>
                  {t('待核对', 'Unconfirmed')} {view.summary.unknown}
                </span>
              )}
            </div>
            <div className="oss-batch-items">
              {view.items.map((row) => (
                <div key={row.id}>
                  <strong>{ossAddress(row.source)}</strong>
                  {row.destination && <small>→ {ossAddress(row.destination)}</small>}
                  {row.message && <small>{row.message}</small>}
                </div>
              ))}
            </div>
            {!terminal &&
              view.warnings.map((warning) => (
                <p key={warning} className="file-manager-muted">
                  {warning}
                </p>
              ))}
            {(moveReview || (review && deleting)) && (
              <p className="oss-write-warning">
                {t(
                  `将再次核对 ${moveReview ? moveReview.eligibleItemIds.length : view.items.filter((row) => row.deleteStatus === 'pending').length} 个源对象。核对与删除之间仍可能发生并发写入。`,
                  'Sources are checked again. Remote writes can occur between verification and deletion.',
                )}
              </p>
            )}
            {!terminal && (uncertain || error || view.state === 'copying' || view.state === 'deleting') && (
              <Button disabled={busy} onClick={() => invoke({ kind: 'status', planId: view.planId })}>
                {t('刷新状态', 'Refresh status')}
              </Button>
            )}
          </>
        )}
      </section>
    </FormDialog>
  );
}
