import { useEffect, useRef, useState } from 'react';
import { taskScheduleDay, type ZentaoLinkKind, type ZentaoSourceEditField, type ZentaoSourceEditSnapshot, type ZentaoSourceEditRequest, type ZentaoSourceEditResult } from '@astra/shared';
import { AstraSelect } from '../AstraSelect.js';
import { Button } from '../ui/Button.js';
import { FormDialog } from '../ui/FormDialog.js';
import { AstraApiError } from '../transport/localApiTransport.js';
import { isZentaoWriteUnknown } from './useZentaoInstances.js';
import './zentaoSourceEditDialog.css';

export interface ZentaoSourceEditTarget {
  instanceId: string;
  kind: ZentaoLinkKind;
  objectId: string;
  accountLabel: string;
  projectLabel?: string;
  /** 来源由已核验的实际原单 URL 确定，禁止将本机项目信息混入远端。 */
  sourceUrl: string;
}
export interface ZentaoSourceEditClient {
  loadZentaoSourceEdit(instanceId: string, kind: ZentaoLinkKind, objectId: string, signal?: AbortSignal): Promise<ZentaoSourceEditSnapshot>;
  editZentaoSource?: (instanceId: string, kind: ZentaoLinkKind, objectId: string, input: ZentaoSourceEditRequest) => Promise<ZentaoSourceEditResult>;
}
type Lang = 'zh-CN' | 'en-US';
type Changes = ZentaoSourceEditRequest['changes'];
type Draft = Partial<Record<ZentaoSourceEditField, string>>;
const fields = ['title', 'priority', 'estimate', 'startDate', 'deadline', 'severity'] as const satisfies readonly ZentaoSourceEditField[];
const fieldLabels: Record<ZentaoSourceEditField, [string, string]> = {
  title: ['标题', 'Title'],
  priority: ['禅道优先级', 'ZenTao priority'],
  estimate: ['总预计工时（小时）', 'Total estimated hours'],
  startDate: ['预计开始日期', 'Estimated start date'],
  deadline: ['截止日期', 'Deadline'],
  severity: ['严重程度', 'Severity'],
};
const kindLabels = { story: ['需求', 'Requirement'], task: ['任务', 'Task'], bug: ['Bug', 'Bug'] } as const;
function namedField(field: ZentaoSourceEditField, zh: boolean) {
  return fieldLabels[field][zh ? 0 : 1];
}
function safeUrl(raw: string, kind: ZentaoLinkKind, objectId: string): string | null {
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !url.pathname.endsWith('/' + kind + '-view-' + encodeURIComponent(objectId) + '.html')) return null;
    return url.href;
  } catch {
    return null;
  }
}
function matchesTarget(snapshot: ZentaoSourceEditSnapshot, target: ZentaoSourceEditTarget): boolean {
  const expected = safeUrl(target.sourceUrl, target.kind, target.objectId);
  return Boolean(
    expected &&
    snapshot &&
    snapshot.kind === target.kind &&
    snapshot.objectId === target.objectId &&
    typeof snapshot.revision === 'string' &&
    /^[a-f0-9]{64}$/u.test(snapshot.revision) &&
    safeUrl(snapshot.sourceUrl, snapshot.kind, snapshot.objectId) === expected &&
    snapshot.fields &&
    typeof snapshot.fields.title === 'string' &&
    Array.isArray(snapshot.allowedFields),
  );
}
function provided(snapshot: ZentaoSourceEditSnapshot, field: ZentaoSourceEditField): boolean {
  const value = snapshot.fields[field];
  if (field === 'startDate' || field === 'deadline') return taskScheduleDay(value) !== null;
  if (field === 'title') return typeof value === 'string' && Boolean(value.trim());
  return typeof value === 'number' && Number.isFinite(value) && (field === 'estimate' ? value >= 0 && value <= 100000 : Number.isInteger(value) && value >= 1 && value <= (field === 'severity' ? 4 : 5));
}
function mayEdit(snapshot: ZentaoSourceEditSnapshot, field: ZentaoSourceEditField) {
  // 禅道允许设置原本为空的日期字段，但没有定义将已有日期置空的语义。
  return snapshot.allowedFields.includes(field) && (provided(snapshot, field) || ((field === 'startDate' || field === 'deadline') && snapshot.fields[field] === undefined));
}
function toDraft(snapshot: ZentaoSourceEditSnapshot): Draft {
  return Object.fromEntries(fields.filter((field) => provided(snapshot, field) || mayEdit(snapshot, field)).map((field) => [field, snapshot.fields[field] === undefined ? '' : String(snapshot.fields[field])]));
}
function diff(snapshot: ZentaoSourceEditSnapshot, draft: Draft): { changes: Changes; invalid: boolean } {
  const changes: Changes = {};
  let invalid = false;
  for (const field of fields) {
    if (!mayEdit(snapshot, field)) continue;
    const original = snapshot.fields[field];
    const value = draft[field];
    if (value === undefined || value === String(original)) continue;
    if (field === 'title') {
      const text = value.trim();
      if (!text || text.length > 255 || Array.from(text).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) invalid = true;
      else if (text !== original) changes.title = text;
    } else if (field === 'startDate' || field === 'deadline') {
      if (original === undefined && value === '') continue;
      if (taskScheduleDay(value) === null) invalid = true;
      else if (value !== original) changes[field] = value;
    } else {
      const numeric = Number(value);
      if (!value.trim() || !Number.isFinite(numeric) || (field === 'estimate' ? numeric < 0 || numeric > 100000 : !Number.isInteger(numeric) || numeric < 1 || numeric > (field === 'severity' ? 4 : 5))) invalid = true;
      else if (numeric !== original) changes[field] = numeric;
    }
  }
  const from = changes.startDate ?? snapshot.fields.startDate;
  const to = changes.deadline ?? snapshot.fields.deadline;
  if (snapshot.kind === 'task' && (changes.startDate !== undefined || changes.deadline !== undefined) && from && to && from > to) invalid = true;
  return { changes, invalid };
}
function displayValue(value: string | number | undefined): string {
  return value === undefined || value === '' ? '—' : String(value);
}
type Review = { revision: string; changes: Changes; before: ZentaoSourceEditSnapshot['fields'] };
type ReadIntent = 'initial' | 'review' | 'confirmed' | 'unknown';
type PermissionFailure = 'write-auth' | 'write-forbidden' | 'read-auth' | 'read-forbidden';
const permissionCodes = new Map<string, PermissionFailure>([
  ['ASTRA_ZENTAO_SOURCE_EDIT_WRITE_AUTH_REQUIRED', 'write-auth'],
  ['ASTRA_ZENTAO_SOURCE_EDIT_WRITE_FORBIDDEN', 'write-forbidden'],
  ['ASTRA_ZENTAO_SOURCE_EDIT_READ_AUTH_REQUIRED', 'read-auth'],
  ['ASTRA_ZENTAO_SOURCE_EDIT_READ_FORBIDDEN', 'read-forbidden'],
]);
function permissionFailure(error: unknown): PermissionFailure | undefined {
  if (!(error instanceof AstraApiError)) return undefined;
  const direct = permissionCodes.get(error.error ?? '');
  if (direct) return direct;
  let cause = error.cause;
  for (let depth = 0; cause && depth < 6; depth++, cause = cause.cause) {
    const matched = permissionCodes.get(cause.code ?? '');
    if (matched) return matched;
  }
  return undefined;
}
function permissionReason(failure: PermissionFailure, zh: boolean): string {
  if (failure === 'write-auth') return zh ? '禅道拒绝修改请求：账号需要重新登录。' : 'ZenTao refused the update: sign in again.';
  if (failure === 'write-forbidden') return zh ? '禅道拒绝修改请求：当前账号没有修改权限。' : 'ZenTao refused the update: the account lacks write permission.';
  if (failure === 'read-auth') return zh ? '读取禅道原单需要重新登录。' : 'Reading the ZenTao original requires signing in again.';
  return zh ? '当前账号没有读取禅道原单的权限。' : 'The account lacks permission to read the ZenTao original.';
}

/** 正本与本机计划为两个独立表单。唯一的写入口必须由已核准的集成客户端提供。 */
export function ZentaoSourceEditDialog({
  target,
  language,
  client,
  sourceChanged = false,
  onOpenSource,
  onClose,
  onUpdated,
}: {
  target: ZentaoSourceEditTarget;
  language: Lang;
  client: ZentaoSourceEditClient;
  sourceChanged?: boolean;
  onOpenSource?: () => void | boolean | Promise<void | boolean>;
  onClose(): void;
  onUpdated?: () => void | Promise<void>;
}) {
  const zh = language === 'zh-CN';
  const initialTarget = useRef(target).current;
  const initialClient = useRef(client).current;
  const [snapshot, setSnapshot] = useState<ZentaoSourceEditSnapshot>();
  const [draft, setDraft] = useState<Draft>({});
  const [pendingSnapshot, setPendingSnapshot] = useState<ZentaoSourceEditSnapshot>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<Review>();
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState('');
  const [mustReload, setMustReload] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [unknown, setUnknown] = useState<Review>();
  const [opening, setOpening] = useState(false);
  const request = useRef(0);
  const abort = useRef<AbortController | null>(null);
  const submitting = useRef(false);
  const currentTarget = useRef({ target, sourceChanged, client });
  currentTarget.current = { target, sourceChanged, client };
  const targetInvalid =
    sourceChanged ||
    client !== initialClient ||
    !target.accountLabel.trim() ||
    target.instanceId !== initialTarget.instanceId ||
    target.kind !== initialTarget.kind ||
    target.objectId !== initialTarget.objectId ||
    target.sourceUrl !== initialTarget.sourceUrl ||
    target.accountLabel !== initialTarget.accountLabel;
  const difference = snapshot ? diff(snapshot, draft) : { changes: {}, invalid: false };
  const dirty = Object.keys(difference.changes).length > 0 || difference.invalid;
  const writable = Boolean(client.editZentaoSource && snapshot?.allowedFields.some((field) => fields.includes(field) && mayEdit(snapshot, field)));
  function activeTarget() {
    const live = currentTarget.current;
    return (
      !live.sourceChanged &&
      live.client === initialClient &&
      Boolean(live.target.accountLabel.trim()) &&
      live.target.instanceId === initialTarget.instanceId &&
      live.target.kind === initialTarget.kind &&
      live.target.objectId === initialTarget.objectId &&
      live.target.sourceUrl === initialTarget.sourceUrl &&
      live.target.accountLabel === initialTarget.accountLabel
    );
  }
  async function read(intent: ReadIntent, attempt?: Review) {
    if (!activeTarget() || !safeUrl(initialTarget.sourceUrl, initialTarget.kind, initialTarget.objectId)) {
      setLoading(false);
      setError(zh ? '来源账号或正本地址无法核验。请关闭并重新选择。' : 'The source account or original URL could not be verified. Close and select the item again.');
      return;
    }
    const sequence = ++request.current;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    const valid = () => sequence === request.current && !controller.signal.aborted && activeTarget();
    setLoading(true);
    setPendingSnapshot(undefined);
    setError('');
    try {
      const next = await client.loadZentaoSourceEdit(initialTarget.instanceId, initialTarget.kind, initialTarget.objectId, controller.signal);
      if (!valid()) return;
      if (!matchesTarget(next, initialTarget)) throw new Error('Unverified source');
      if (intent === 'unknown') {
        setSnapshot(next);
        const valuesMatch = attempt && Object.entries(attempt.changes).every(([field, value]) => next.fields[field as ZentaoSourceEditField] === value);
        setReceipt(
          valuesMatch
            ? zh
              ? '已重新读取：正本当前值与本次请求一致，但无法确认命令回执。不会自动或重复提交。'
              : 'Reread: current source values match the attempted changes, but the command receipt is unconfirmed. No automatic or duplicate submission will occur.'
            : zh
              ? '已重新读取正本，仍无法确认本次修改结果。请在原单核对，不要重复提交。'
              : 'The source was reread, but the write outcome is still unknown. Check the original; do not submit again.',
        );
        // 结果未知的写入不能通过本弹窗重试，即使读到与请求相同的值。
        // 保留原请求及草稿；未知结果界面使用重新读取的只读正本值供比较。
      } else if (intent === 'review' && snapshot && dirty) {
        setPendingSnapshot(next);
        setMustReload(true);
      } else {
        setSnapshot(next);
        setDraft(toDraft(next));
        setPendingSnapshot(undefined);
        setMustReload(false);
        if (intent === 'confirmed') setReceipt(zh ? '禅道修改已核验，已重新读取正本。' : 'ZenTao update verified. The original has been reread.');
      }
    } catch (cause) {
      if (valid()) {
        const permission = permissionFailure(cause);
        const detail = permission ? permissionReason(permission, zh) + ' ' : '';
        setError(
          detail +
            (intent === 'unknown'
              ? zh
                ? '本次修改结果仍未确认，已保留草稿。请核对禅道原单，不要再次提交。'
                : 'The write outcome remains unconfirmed. The draft is preserved. Check the original and do not resubmit.'
              : intent === 'confirmed'
                ? zh
                  ? '修改已核验，但未能重新读取正本。请点击重新读取，不要再次提交已有修改。'
                  : 'The update was verified, but the source could not be reread. Reload; do not resubmit the same changes.'
                : zh
                  ? '无法读取并核验禅道原单。请检查账号连接或稍后重试；未进行任何新写入。'
                  : 'Could not read and verify the ZenTao item. Check account connectivity or retry later; no new write was issued.'),
        );
        if (intent !== 'initial') setMustReload(true);
      }
    } finally {
      if (sequence === request.current && !controller.signal.aborted) setLoading(false);
    }
  }
  useEffect(() => {
    void read('initial');
    return () => {
      request.current++;
      abort.current?.abort();
    };
    // 初次读取绑定打开时的来源；新账号必须重新打开弹窗。
  }, [client]);
  function change(field: ZentaoSourceEditField, value: string) {
    if (!snapshot || !mayEdit(snapshot, field) || targetInvalid || busy || unknown) return;
    setDraft((current) => ({ ...current, [field]: value }));
    setError('');
    setReceipt('');
    setConfirmed(false);
  }
  function rebase() {
    if (!snapshot || !pendingSnapshot || targetInvalid || loading || busy || unknown) return;
    const latest = toDraft(pendingSnapshot);
    const previous = toDraft(snapshot);
    // 用户未编辑的字段继承新快照；失去权限的草稿字段不能写入。
    const next = { ...latest };
    for (const field of fields) if (draft[field] !== previous[field] && mayEdit(pendingSnapshot, field)) next[field] = draft[field];
    const lost = fields.filter((field) => draft[field] !== previous[field] && !mayEdit(pendingSnapshot, field));
    if (lost.length && !window.confirm((zh ? '以下草稿字段已不再可编辑，无法保留到新正本：' : 'These draft fields are no longer editable and cannot be applied to the new source: ') + lost.map((field) => namedField(field, zh)).join('、')))
      return;
    setSnapshot(pendingSnapshot);
    setDraft(next);
    setPendingSnapshot(undefined);
    setMustReload(false);
    setReceipt(zh ? '已采用最新正本，仅保留仍可编辑的已修改字段。请重新核对后提交。' : 'Latest source adopted; edited fields that are still allowed are retained. Review again before submitting.');
  }
  function askClose() {
    if (busy) return;
    if (
      ((dirty && !confirmed) || unknown) &&
      !window.confirm(
        zh
          ? unknown
            ? '修改结果尚未确认。关闭仅离开界面，不会再次提交。确认关闭？'
            : '禅道原单草稿尚未提交，确认放弃并关闭？'
          : unknown
            ? 'The write is unconfirmed. Closing only leaves the dialog; it will not be retried. Close?'
            : 'The ZenTao draft has not been submitted. Discard and close?',
      )
    )
      return;
    onClose();
  }
  async function openOriginal() {
    if (!onOpenSource || targetInvalid || opening || busy || !safeUrl(initialTarget.sourceUrl, initialTarget.kind, initialTarget.objectId)) return;
    setOpening(true);
    try {
      if ((await onOpenSource()) === false) setError(zh ? '未能打开禅道原单，请重试。' : 'Could not open the original in ZenTao. Try again.');
    } catch {
      setError(zh ? '未能打开禅道原单，请重试。' : 'Could not open the original in ZenTao. Try again.');
    } finally {
      setOpening(false);
    }
  }
  async function submit() {
    if (!snapshot || !writable || targetInvalid || loading || busy || mustReload || unknown || difference.invalid || !dirty) return;
    if (!review) {
      setReview({ revision: snapshot.revision, changes: { ...difference.changes }, before: { ...snapshot.fields } });
      return;
    }
    if (!activeTarget() || review.revision !== snapshot.revision || submitting.current || !client.editZentaoSource) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    setReceipt('');
    const attempt = review;
    try {
      const result = await client.editZentaoSource(initialTarget.instanceId, initialTarget.kind, initialTarget.objectId, {
        kind: initialTarget.kind,
        objectId: initialTarget.objectId,
        expectedRevision: attempt.revision,
        changes: attempt.changes,
      });
      if (!result || result.verified !== true || result.kind !== initialTarget.kind || result.objectId !== initialTarget.objectId || typeof result.revision !== 'string' || !/^[a-f0-9]{64}$/u.test(result.revision))
        throw new Error('Unverified write receipt');
      setConfirmed(true);
      setReview(undefined);
      setMustReload(true);
      setReceipt(zh ? '已收到修改并核验的回执，正在重新读取正本…' : 'Verified write receipt received; rereading the original…');
      let feedRefreshFailed = false;
      try {
        await onUpdated?.();
      } catch {
        feedRefreshFailed = true;
      }
      if (activeTarget()) await read('confirmed');
      if (feedRefreshFailed) setReceipt(zh ? '禅道修改已核验，但计划列表刷新失败，请回到计划页手动刷新。' : 'ZenTao update verified, but refreshing the planning list failed. Refresh the Plan view manually.');
    } catch (cause) {
      setReview(undefined);
      const permission = permissionFailure(cause);
      if (isZentaoWriteUnknown(cause) || permission === 'write-auth' || permission === 'write-forbidden') {
        setUnknown(attempt);
        setMustReload(true);
        const detail =
          permission === 'read-auth' || permission === 'read-forbidden'
            ? (zh ? '修改请求送出后的回读受限。' : 'Reading back after the update request was restricted. ') + permissionReason(permission, zh) + ' '
            : permission
              ? permissionReason(permission, zh) + ' '
              : '';
        setError(
          detail +
            (zh
              ? '本次修改结果未确认，已保留草稿并锁定再次提交。请重新读取正本或打开禅道核对，避免重复操作。'
              : 'The write outcome is unconfirmed. The draft is preserved and resubmission is locked. Reread or open the original to avoid duplicate updates.'),
        );
      } else {
        setMustReload(true);
        setError(
          permission
            ? permissionReason(permission, zh) + ' ' + (zh ? '请重新读取并核对；已保留草稿。' : 'Reload and review; the draft is preserved.')
            : cause instanceof AstraApiError && cause.status === 409
              ? zh
                ? '禅道原单或账号状态已变化。请重新读取并核对；已保留草稿。'
                : 'The source item or account changed. Reload and review; the draft is preserved.'
              : zh
                ? '禅道未接受此次修改。请重新读取，核对权限、字段与原单状态；已保留草稿。'
                : 'ZenTao did not accept the update. Reload and check permissions, fields and source status; the draft is preserved.',
        );
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  const buttonsDisabled = busy || loading || targetInvalid || Boolean(unknown) || Boolean(pendingSnapshot) || mustReload;
  const readButton = () => {
    setReview(undefined);
    void read(unknown ? 'unknown' : confirmed ? 'confirmed' : 'review', unknown);
  };
  return (
    <FormDialog
      zh={zh}
      className="zentao-source-edit-dialog"
      title={zh ? '修改禅道原单（远端）' : 'Edit original in ZenTao (remote)'}
      description={
        zh
          ? '这里修改的是禅道正本，不是本机计划。仅提交明确编辑过的受支持字段；其他字段、本机计划和工时保持独立。修改前会再次核对正本，但禅道不保证跨客户端原子防冲突。'
          : 'This changes the original ZenTao item, not the local plan. Only explicitly edited supported fields are submitted; other fields, local plans and hours remain separate. The original is checked again before writing, but ZenTao does not guarantee atomic cross-client concurrency protection.'
      }
      busy={busy}
      submitLabel={review ? (zh ? '确认修改禅道原单' : 'Confirm remote update') : zh ? '核对本次修改' : 'Review changes'}
      submitDisabled={buttonsDisabled || !writable || !dirty || difference.invalid}
      onClose={askClose}
      onSubmit={() => submit()}
    >
      <section className="zentao-source-edit-identity" aria-label={zh ? '已选择的禅道正本' : 'Selected ZenTao original'}>
        <strong>
          {kindLabels[target.kind][zh ? 0 : 1]} #{target.objectId}
        </strong>
        <small>
          {zh ? '已连接账号' : 'Connected account'}：{initialTarget.accountLabel || (zh ? '未确认' : 'Unconfirmed')}
        </small>
        <small>
          {zh ? '正本地址' : 'Original URL'}：{safeUrl(initialTarget.sourceUrl, initialTarget.kind, initialTarget.objectId) || (zh ? '无法核验' : 'Unverified')}
        </small>
        {initialTarget.projectLabel ? (
          <small>
            {zh ? '所属禅道项目' : 'ZenTao project'}：{initialTarget.projectLabel}
          </small>
        ) : null}
        <div className="zentao-source-edit-actions">
          <Button size="compact" disabled={loading || busy || targetInvalid} onClick={readButton}>
            {zh ? '重新读取正本' : 'Reload original'}
          </Button>
          {onOpenSource ? (
            <Button size="compact" disabled={targetInvalid || busy || !safeUrl(initialTarget.sourceUrl, initialTarget.kind, initialTarget.objectId)} busy={opening} onClick={() => void openOriginal()}>
              {zh ? '打开禅道原单' : 'Open original in ZenTao'}
            </Button>
          ) : null}
        </div>
      </section>
      {targetInvalid ? (
        <p role="alert" className="zentao-source-edit-warning">
          {zh ? '来源账号或事项已变化。当前草稿仍保留，禁止保存及打开来源；请关闭后重新选择。' : 'The source account or item changed. The draft is preserved; writing and opening the source are blocked. Close and select again.'}
        </p>
      ) : null}
      {loading ? <p role="status">{zh ? '正在读取禅道正本与可编辑字段…' : 'Reading the original and editable fields…'}</p> : null}
      {error ? (
        <p role="alert" className="zentao-source-edit-warning">
          {error}
        </p>
      ) : null}
      {receipt ? (
        <p role="status" className="zentao-source-edit-notice">
          {receipt}
        </p>
      ) : null}
      {unknown && snapshot ? (
        <section className="zentao-source-edit-review" aria-label={zh ? '未确认修改的核对' : 'Unconfirmed update comparison'}>
          <strong>{zh ? '本次提交请求（未确认）' : 'Attempted changes (unconfirmed)'}</strong>
          <dl>
            {fields
              .filter((field) => Object.hasOwn(unknown.changes, field))
              .map((field) => (
                <div key={field}>
                  <dt>{namedField(field, zh)}</dt>
                  <dd>
                    {zh ? '请求值' : 'Requested'}：{displayValue(unknown.changes[field])} · {zh ? '最近读取' : 'Last read'}：{displayValue(snapshot.fields[field])}
                  </dd>
                </div>
              ))}
          </dl>
          <small>{zh ? '值一致不证明命令一定成功。此弹窗不会再次发送该请求。' : 'Matching values do not prove the command succeeded. This dialog will not resubmit the request.'}</small>
        </section>
      ) : null}
      {pendingSnapshot ? (
        <section className="zentao-source-edit-review" aria-label={zh ? '最新正本与保留草稿' : 'Latest original and retained draft'}>
          <strong>{zh ? '正本已重读，请核对草稿' : 'Original reread. Review your draft.'}</strong>
          <div className="zentao-source-edit-grid">
            {fields
              .filter((field) => draft[field] !== toDraft(snapshot!)[field])
              .map((field) => (
                <div key={field}>
                  <small>
                    {namedField(field, zh)}
                    {mayEdit(pendingSnapshot, field) ? '' : zh ? ' · 已不可编辑' : ' · No longer editable'}
                  </small>
                  <span>
                    {zh ? '最新正本' : 'Latest source'}：{displayValue(pendingSnapshot.fields[field])}
                  </span>
                  <span>
                    {zh ? '你的草稿' : 'Your draft'}：{displayValue(draft[field])}
                  </span>
                </div>
              ))}
          </div>
          <Button size="compact" onClick={rebase} disabled={targetInvalid || busy}>
            {zh ? '采用最新正本并保留可编辑草稿' : 'Adopt latest source and keep editable draft'}
          </Button>
        </section>
      ) : null}
      {snapshot ? (
        <>
          <div className="zentao-source-edit-status">
            <strong>{zh ? '原单状态（只读）' : 'Original status (read-only)'}</strong>
            <span>{snapshot.status || (zh ? '未知' : 'Unknown')}</span>
          </div>
          {!writable ? (
            <p className="zentao-source-edit-notice">{zh ? '此正本或当前宿主未提供可安全修改的字段。请在禅道原单使用对应工作流。' : 'This original or host exposes no safely editable fields. Use the relevant workflow in ZenTao.'}</p>
          ) : null}
          {snapshot.kind === 'story' ? (
            <small>
              {zh
                ? '需求标题、正文、变更/评审流程暂不在这里修改。仅可调整正本支持的优先级与预计工时。'
                : 'Requirement title, content and change/review workflows are not edited here. Only supported priority and estimated hours may be changed.'}
            </small>
          ) : (
            <small>
              {zh ? '状态、实际负责人、正文及审批流程仍需在禅道原单处理，不会从本机计划同步。' : 'Status, actual assignee, content and approval workflows remain in the original ZenTao item; they are not synced from local plans.'}
            </small>
          )}
          {review ? (
            <section className="zentao-source-edit-review" aria-label={zh ? '确认将修改的远端字段' : 'Confirm remote field changes'}>
              <strong>{zh ? '请确认以下修改将写入禅道正本' : 'Confirm these changes to the ZenTao original'}</strong>
              <dl>
                {fields
                  .filter((field) => Object.hasOwn(review.changes, field))
                  .map((field) => (
                    <div key={field}>
                      <dt>{namedField(field, zh)}</dt>
                      <dd>
                        {displayValue(review.before[field])} → <strong>{displayValue(review.changes[field])}</strong>
                      </dd>
                    </div>
                  ))}
              </dl>
              <small>{zh ? '仅上方字段会进入本次修改请求。确定后，禅道中的实际记录将改变。' : 'Only the listed fields are included in this request. Confirming changes the real ZenTao record.'}</small>
              <Button size="compact" onClick={() => setReview(undefined)} disabled={busy}>
                {zh ? '返回编辑' : 'Return to editing'}
              </Button>
            </section>
          ) : (
            <div className="zentao-source-edit-grid">
              {fields
                .filter((field) => provided(snapshot, field) || mayEdit(snapshot, field))
                .map((field) => {
                  const editable = mayEdit(snapshot, field) && writable && !unknown;
                  const disabled = buttonsDisabled || !editable;
                  return (
                    <label key={field} className={field === 'title' ? 'zentao-source-edit-full' : undefined}>
                      <span>
                        {namedField(field, zh)}
                        {editable ? '' : zh ? ' · 只读' : ' · Read-only'}
                      </span>
                      {!editable ? (
                        <strong className="zentao-source-edit-readonly">{displayValue(snapshot.fields[field])}</strong>
                      ) : field === 'priority' || field === 'severity' ? (
                        <AstraSelect
                          size="regular"
                          ariaLabel={namedField(field, zh)}
                          value={draft[field] ?? ''}
                          options={(field === 'severity' ? [1, 2, 3, 4] : [1, 2, 3, 4, 5]).map((value) => ({ value: String(value), label: String(value) }))}
                          onChange={(value) => change(field, value)}
                          disabled={disabled}
                        />
                      ) : (
                        <input
                          type={field === 'estimate' ? 'number' : field === 'startDate' || field === 'deadline' ? 'date' : 'text'}
                          min={field === 'estimate' ? 0 : field === 'startDate' || field === 'deadline' ? '0001-01-01' : undefined}
                          max={field === 'estimate' ? 100000 : field === 'startDate' || field === 'deadline' ? '9999-12-31' : undefined}
                          step={field === 'estimate' ? 'any' : undefined}
                          maxLength={field === 'title' ? 255 : undefined}
                          value={draft[field] ?? ''}
                          disabled={disabled}
                          onChange={(event) => change(field, event.target.value)}
                        />
                      )}
                    </label>
                  );
                })}
            </div>
          )}
          {difference.invalid ? (
            <p role="alert" className="zentao-source-edit-warning">
              {zh ? '请填写有效非空字段、预计工时及日期顺序；本次不支持清空源字段。' : 'Enter valid nonempty fields, estimated hours and date ordering. Clearing source fields is not supported.'}
            </p>
          ) : null}
        </>
      ) : null}
    </FormDialog>
  );
}
