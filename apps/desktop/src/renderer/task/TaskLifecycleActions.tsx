import './taskLifecycle.css';
import { useState, useRef, type CSSProperties } from 'react';
import type { TaskExecutionProgress, TaskLifecycleCommandInput, TaskLifecycleSnapshot } from '@astra/shared';
import { Button } from '../ui/Button.js';
import { FormDialog } from '../ui/FormDialog.js';
import { taskLifecycleColor, taskLifecycleLabel, taskLifecycleState } from './taskLifecycleUi.js';
type Subject = { id: string; title: string; updatedAt?: string; lifecycle?: TaskLifecycleSnapshot; progress?: TaskExecutionProgress; managementStatus?: string | { label: string } };
type Language = 'zh-CN' | 'en-US';
type Intent = Pick<TaskLifecycleCommandInput, 'action' | 'resolution'>;
const progressLabels = {
  idle: ['空闲', 'Idle'],
  queued: ['排队中', 'Queued'],
  running: ['执行中', 'Running'],
  waiting_input: ['等待输入 / 确认', 'Waiting for input / confirmation'],
  can_continue: ['可继续', 'Can continue'],
  work_reported: ['有执行结果', 'Work reported'],
  blocked: ['受阻', 'Blocked'],
  awaiting_review: ['待验收', 'Awaiting review'],
  legacy_review: ['待核对', 'Review required'],
  closed: ['已关闭', 'Closed'],
};
export function TaskLifecycleBadge({ task, language }: { task: Subject; language: Language }) {
  const state = taskLifecycleState(task);
  const label = taskLifecycleLabel(state, language);
  const previous = task.lifecycle?.legacyStatus ?? (typeof task.managementStatus === 'string' ? task.managementStatus : task.managementStatus?.label);
  return (
    <span
      className="task-status-chip task-status-custom"
      style={{ '--task-status-tone': taskLifecycleColor(state) } as CSSProperties}
      aria-label={label}
      title={previous && state === 'legacy_review' ? (language === 'zh-CN' ? `历史状态：${previous}` : `Historical status: ${previous}`) : undefined}
    >
      <strong>{label}</strong>
      {task.progress && !['idle', 'closed', 'legacy_review'].includes(task.progress.state) ? <small className="task-lifecycle-progress"> · {progressLabels[task.progress.state][language === 'zh-CN' ? 0 : 1]}</small> : null}
    </span>
  );
}
export function TaskLifecycleActions({ task, language, onAction, disabled }: { task: Subject; language: Language; onAction?: (taskId: string, input: TaskLifecycleCommandInput) => Promise<boolean>; disabled?: boolean }) {
  const zh = language === 'zh-CN',
    state = taskLifecycleState(task);
  const [request, setRequest] = useState<{ taskId: string; title: string; input: TaskLifecycleCommandInput; label: string } | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const busyRef = useRef(false);
  const stale = Boolean(request && (request.taskId !== task.id || request.input.expectedRevision !== task.lifecycle?.revision || request.input.expectedUpdatedAt !== task.updatedAt));
  function ask(intent: Intent, label: string) {
    if (!task.lifecycle || task.lifecycle.revision < 1 || !task.updatedAt || !onAction || disabled || busy) return;
    setError('');
    setRequest({ taskId: task.id, title: task.title, input: { ...intent, confirmed: true, expectedRevision: task.lifecycle.revision, expectedUpdatedAt: task.updatedAt }, label });
  }
  const choices: { intent: Intent; label: string }[] =
    state === 'open'
      ? [
          { intent: { action: 'complete' }, label: zh ? '确认完成' : 'Mark complete' },
          { intent: { action: 'cancel' }, label: zh ? '取消事项' : 'Cancel item' },
        ]
      : state === 'legacy_review'
        ? [
            { intent: { action: 'resolve_legacy', resolution: 'open' }, label: zh ? '核对为未完成' : 'Review as open' },
            { intent: { action: 'resolve_legacy', resolution: 'completed' }, label: zh ? '核对为已完成' : 'Review as completed' },
            { intent: { action: 'resolve_legacy', resolution: 'cancelled' }, label: zh ? '核对为已取消' : 'Review as cancelled' },
          ]
        : [{ intent: { action: 'reopen' }, label: zh ? '重新打开' : 'Reopen' }];
  return (
    <>
      <span className="task-lifecycle-actions">
        {choices.map(({ intent, label }) => (
          <Button key={label} size="compact" disabled={disabled || busy || !onAction || !task.lifecycle || task.lifecycle.revision < 1 || !task.updatedAt} onClick={() => ask(intent, label)}>
            {label}
          </Button>
        ))}
      </span>
      {request ? (
        <FormDialog
          zh={zh}
          title={request.label}
          description={
            zh
              ? '此操作仅更改事项生命周期，不会停止模型、删除工作树、归档或恢复会话。若仍有未结束的执行，请先处理真实运行。'
              : 'This changes only the item lifecycle. It does not stop models, delete worktrees, archive or restore conversations. Resolve unfinished execution first.'
          }
          busy={busy}
          submitDisabled={stale}
          submitLabel={zh ? '确认' : 'Confirm'}
          onClose={() => {
            if (!busy) setRequest(null);
          }}
          onSubmit={async (event) => {
            event.preventDefault();
            if (!onAction || busyRef.current || stale) return;
            busyRef.current = true;
            setBusy(true);
            setError('');
            try {
              if (await onAction(request.taskId, request.input)) setRequest(null);
              else setError(zh ? '事项已变化或操作被拒绝，请刷新后重新确认。' : 'The item changed or the action was rejected. Refresh and confirm again.');
            } catch {
              setError(zh ? '操作未确认，请刷新事项核对后再操作。' : 'The action is not confirmed. Refresh the item before trying again.');
            } finally {
              busyRef.current = false;
              setBusy(false);
            }
          }}
        >
          <p>{request.title}</p>
          {task.lifecycle?.legacyStatus && state === 'legacy_review' ? (
            <p>
              {zh ? '原历史状态：' : 'Historical status: '}
              {task.lifecycle.legacyStatus}
            </p>
          ) : null}
          {stale ? <p role="alert">{zh ? '事项已更新，请关闭此窗后重新确认。' : 'The item changed. Close and confirm again.'}</p> : error ? <p role="alert">{error}</p> : null}
        </FormDialog>
      ) : null}
    </>
  );
}
