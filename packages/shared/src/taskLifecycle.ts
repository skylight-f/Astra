/** 业务任务生命周期独立于会话运行状态、计划字段及历史手工标签。 */
export type TaskLifecycleState = 'open' | 'completed' | 'cancelled' | 'legacy_review';
export interface TaskLifecycleSnapshot {
  state: TaskLifecycleState;
  revision: number;
  changedAt: string | null;
  legacyStatus?: string;
  legacyReviewReason?: 'unverified_terminal' | 'unknown_legacy_status' | 'unmigrated';
}
export type TaskLifecycleAction = 'complete' | 'cancel' | 'reopen' | 'resolve_legacy';
export interface TaskLifecycleCommandInput {
  action: TaskLifecycleAction;
  expectedRevision: number;
  expectedUpdatedAt: string;
  confirmed: true;
  resolution?: 'open' | 'completed' | 'cancelled';
}
export function lifecycleAllowsDispatch(lifecycle: TaskLifecycleSnapshot | undefined): boolean {
  return lifecycle?.state === 'open';
}

/** 只读投影；不表示整个任务在业务上已经完成。 */
export interface TaskExecutionProgress {
  state: 'idle' | 'queued' | 'running' | 'waiting_input' | 'blocked' | 'awaiting_review' | 'can_continue' | 'work_reported' | 'legacy_review' | 'closed';
  queued: number;
  running: number;
  pendingInput: number;
  pendingReview: number;
  blocked: number;
  continuable: number;
  reported: number;
}
