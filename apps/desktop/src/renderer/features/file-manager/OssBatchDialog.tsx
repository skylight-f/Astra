import { useEffect, useRef, useState } from 'react';
import type { FileManagerEntry, FileManagerLocation, FileManagerRequest, FileManagerResponse, FileManagerSource, OssBatchAction, OssBatchRequest, OssBatchView } from '@astra/shared';
import { Button } from '../../ui/Button.js';
import { FormDialog } from '../../ui/FormDialog.js';
type Props = {
  zh: boolean;
  source: FileManagerSource;
  location: FileManagerLocation;
  entries: FileManagerEntry[];
  action: OssBatchAction;
  request: (input: FileManagerRequest) => Promise<FileManagerResponse>;
  onClose: () => void;
  onChanged: () => void;
};
export function OssBatchDialog({ zh, source, location, entries, action, request, onClose, onChanged }: Props) {
  const t = (a: string, b: string) => (zh ? a : b);
  const [destination, setDestination] = useState(location),
    [renameTo, setRenameTo] = useState('');
  const [view, setView] = useState<OssBatchView | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [uncertainWrite, setUncertainWrite] = useState<'execute' | 'confirm-move-delete' | 'cancel' | null>(null);
  const active = useRef(false),
    epoch = useRef(0);
  useEffect(
    () => () => {
      epoch.current++;
    },
    [],
  );
  async function invoke(operation: OssBatchRequest) {
    if (active.current) return;
    active.current = true;
    const step = ++epoch.current;
    setBusy(true);
    setError('');
    try {
      const result = await request({ action: 'oss-batch', sourceId: source.id, operation });
      if (step !== epoch.current) return;
      if (!result || typeof result !== 'object' || Array.isArray(result) || !('kind' in result) || result.kind !== 'oss-batch') throw Error('invalid batch');
      setView(result);
      // 只有服务端确认前一复制阶段已结束并签发新复核身份，才开放独立的删除确认；绝不重放未知写入。
      if (operation.kind === 'status' && result.state === 'move-review' && result.moveReview) setUncertainWrite((prior) => (prior === 'execute' ? null : prior));
      if (result.state === 'finished' || result.state === 'move-review' || result.state === 'cancelled') onChanged();
    } catch {
      if (step === epoch.current) {
        setError(t('操作结果未确认，请刷新已知计划；不会自动重试写操作。', 'Operation unconfirmed. Refresh the known plan; no automatic write replay.'));
        if (operation.kind !== 'status' && operation.kind !== 'plan') setUncertainWrite(operation.kind);
      }
    } finally {
      if (step === epoch.current) {
        active.current = false;
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    if (!view || busy || error || !['copying', 'deleting'].includes(view.state)) return;
    const timer = window.setTimeout(() => void invoke({ kind: 'status', planId: view.planId }), 1500);
    return () => window.clearTimeout(timer);
  }, [view, busy, error]);
  const title = action === 'copy' ? t('批量复制', 'Batch copy') : action === 'move' ? t('批量移动 / 重命名', 'Batch move / rename') : t('批量删除', 'Batch delete');
  const labels = {
    selected: t('已选', 'Selected'),
    objects: t('对象', 'Objects'),
    markers: t('标记', 'Markers'),
    bytes: t('字节', 'Bytes'),
    copied: t('已复制', 'Copied'),
    deleted: t('已删除', 'Deleted'),
    skipped: t('已跳过', 'Skipped'),
    failed: t('失败', 'Failed'),
    unknown: t('结果未知', 'Unknown'),
  };
  const close = () => {
    if (busy) return;
    if (view && !['finished', 'cancelled', 'expired'].includes(view.state)) {
      setError(t('请先完成或取消当前计划，以保留可核对的结果。', 'Complete or cancel this plan first to retain its reviewable results.'));
      return;
    }
    onClose();
  };
  const isReview = view?.state === 'review';
  const isMoveReview = view?.state === 'move-review' && Boolean(view.moveReview);
  const isTerminal = Boolean(view && ['finished', 'cancelled', 'expired'].includes(view.state));
  const submitLabel = !view ? t('预检并生成计划', 'Review operation') : isReview ? t('确认执行', 'Confirm execution') : isMoveReview ? t('已核对，确认删除源', 'Checked, delete sources') : t('关闭', 'Close');
  const canSubmit = !view ? action === 'delete' || Boolean(destination.container) : isReview || isMoveReview ? !uncertainWrite : isTerminal;
  function submit() {
    if (busy || !canSubmit) return;
    if (!view) {
      void invoke({ kind: 'plan', action, entries, ...(action !== 'delete' ? { destination, ...(renameTo ? { renameTo } : {}) } : {}) });
      return;
    }
    if (isReview) {
      if (
        window.confirm(
          action === 'delete'
            ? t('确认执行该删除计划？删除与远端并发写入不是原子的。', 'Execute this deletion plan? Deletion is not atomic with concurrent remote writes.')
            : t('确认执行计划？移动会先复制并等待第二次确认，不会提前删除源。', 'Execute plan? A move copies first and awaits a second confirmation; source is not deleted early.'),
        )
      ) {
        void invoke({ kind: 'execute', planId: view.planId, confirmed: true, ...(action === 'delete' ? { acceptNonAtomicRisk: true as const } : {}) });
      }
      return;
    }
    if (isMoveReview && view.moveReview) {
      if (window.confirm(t('确认已核对目标中的复制结果？仅删除服务端已核验的源对象，操作非原子。', 'Have you checked copied destinations? Delete only verified eligible sources; operations are not atomic.'))) {
        void invoke({ kind: 'confirm-move-delete', moveReviewId: view.moveReview.moveReviewId, confirmed: true, acceptNonAtomicRisk: true });
      }
      return;
    }
    if (isTerminal) close();
  }
  return (
    <FormDialog
      zh={zh}
      title={title}
      busy={busy}
      submitDisabled={!canSubmit}
      submitLabel={submitLabel}
      submitVariant={isMoveReview || (isReview && action === 'delete') ? 'danger' : 'primary'}
      footerHint={
        isMoveReview && view?.moveReview
          ? t(`已核验 ${view.moveReview.eligibleItemIds.length} 项复制结果，删除仍需独立确认。`, `${view.moveReview.eligibleItemIds.length} copied items verified. Deletion requires separate confirmation.`)
          : undefined
      }
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onClose={close}
      className="oss-management-dialog"
    >
      <section className="oss-batch-dialog">
        <p>
          {source.name} · {entries.length} {t('个所选条目', 'selected entries')}
        </p>
        {!view && action !== 'delete' ? (
          <>
            <label>
              {t('目标 Bucket', 'Destination bucket')}
              <input value={destination.container} onChange={(e) => setDestination((old) => ({ ...old, container: e.target.value }))} />
            </label>
            <label>
              {t('目标前缀（原始 Key）', 'Destination prefix (exact key)')}
              <input value={destination.path} onChange={(e) => setDestination((old) => ({ ...old, path: e.target.value }))} />
            </label>
            {entries.length === 1 ? (
              <label>
                {t('目标名称（可选）', 'Destination name (optional)')}
                <input value={renameTo} onChange={(e) => setRenameTo(e.target.value)} />
              </label>
            ) : null}
          </>
        ) : null}
        {error ? (
          <p role="alert" className="file-manager-error">
            {error}
          </p>
        ) : null}
        {busy ? <p role="status">{t('正在读取或提交…', 'Reading or submitting…')}</p> : null}
        {view ? (
          <>
            <p role="status">
              {t('计划状态', 'Plan state')} · {view.state} · {t('有效期', 'Expires')} {view.expiresAt}
            </p>
            <div className="oss-batch-summary">
              {Object.entries(view.summary).map(([key, value]) => (
                <span key={key}>
                  {labels[key as keyof typeof labels]}: {value ?? '—'}
                </span>
              ))}
            </div>
            {view.warnings.map((warning, i) => (
              <p key={i} className="file-manager-muted">
                {warning}
              </p>
            ))}
            <div className="oss-batch-items">
              {view.items.map((item) => (
                <div key={item.id}>
                  <strong>
                    {item.source.container}/{item.source.path}
                  </strong>
                  {item.destination ? (
                    <small>
                      {item.destination.container}/{item.destination.path}
                    </small>
                  ) : null}
                  <small>
                    {item.marker ? t('目录标记', 'Directory marker') : t('对象', 'Object')} · {item.size ?? '—'} B · {t('复制', 'Copy')}: {item.copyStatus ?? '—'} · {t('删除', 'Delete')}: {item.deleteStatus ?? '—'}
                  </small>
                  {item.message ? <small>{item.message}</small> : null}
                </div>
              ))}
            </div>
            {isMoveReview && view.moveReview ? (
              <p role="status">
                {view.moveReview.message} · {view.moveReview.eligibleItemIds.length} {t('个可核对条目', 'eligible items')}
              </p>
            ) : null}
            <div className="oss-controls">
              <Button disabled={busy} onClick={() => invoke({ kind: 'status', planId: view.planId })}>
                {t('刷新计划', 'Refresh plan')}
              </Button>
              {!['finished', 'cancelled', 'expired'].includes(view.state) ? (
                <Button
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm(t('取消可能保留已完成的部分，继续？', 'Cancellation may leave completed items. Continue?'))) void invoke({ kind: 'cancel', planId: view.planId });
                  }}
                >
                  {t('取消计划', 'Cancel plan')}
                </Button>
              ) : null}
            </div>
          </>
        ) : null}
      </section>
    </FormDialog>
  );
}
