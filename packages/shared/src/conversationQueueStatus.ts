interface QueueSubmission {
  status: string;
  pausedReason: string | null;
  providerTurnId?: string | null;
}

/** 已交给供应商的失败轮次只保留审计记录，不占用未发送消息的恢复位置。真实暂停仍阻塞后续消息。 */
export function recoveryQueueHead<T extends QueueSubmission>(queue: readonly T[]): T | undefined {
  return queue.find((entry) => entry.pausedReason !== 'route_switch_failed' && !(entry.status === 'failed' && entry.providerTurnId));
}

/** 调用方传入同一会话按队列位置排列的记录。写入前还须核验投递回执。 */
export function canRecoverQueueSubmission(submission: QueueSubmission & { id: string }, queue: readonly (QueueSubmission & { id: string })[]): boolean {
  if (submission.providerTurnId || (submission.status !== 'paused' && submission.status !== 'failed')) return false;
  const head = recoveryQueueHead(queue);
  return head?.id === submission.id || (submission.pausedReason === 'route_switch_failed' && (!head || head.status === 'queued'));
}

/** 只用实际待恢复的工作决定暂停标识。连接状态、历史中断和送达待核对都不能单独证明任务暂停。 */
export function conversationQueueIssue(submissions: readonly QueueSubmission[], latestTurn?: { status: string; completedAt: string | null; providerTurnId: string | null }): 'paused' | 'error' | undefined {
  let awaitingResume = false;
  for (const submission of submissions) {
    if (submission.status !== 'paused') continue;
    if (submission.pausedReason === 'runtime_rejected' || submission.pausedReason === 'preflight_failed') return 'error';
    // 已绑定轮次的消息只能依据轮次本身，不能因为送达未确认就提示继续执行。
    if (submission.providerTurnId) continue;
    switch (submission.pausedReason) {
      case 'interrupted':
      case 'recovered_unsent':
      case 'recovery_required':
      case 'transport_unavailable':
      case 'upgrade_interrupted':
        awaitingResume = true;
    }
  }
  // 末轮停留在暂停或已中断且无新的排队、活动执行时，会话仍可继续；这与输入框的续跑入口一致。
  if (awaitingResume) return 'paused';
  if (latestTurn?.providerTurnId && ((latestTurn.status === 'paused' && !latestTurn.completedAt) || latestTurn.status === 'interrupted')) return 'paused';
}
