import { createHash } from 'node:crypto';
import { canonicalCommandInputJson } from '@astra/shared';
import type { CommandDeliverySnapshot, GitDeliveryStepRecord } from '@astra/storage';

const commandType = 'work_management.task.management_status.update';
const destinations = new Set(['work-management-task-management-status-application', 'work-management-task-management-status-external']);
function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** 仅凭原命令、精确归属及已接纳结果确认旧状态步骤，绝不依据当前任务标签或重新调用旧接口。 */
export function legacyGitTaskStatusReceiptAccepted(step: GitDeliveryStepRecord, snapshot: CommandDeliverySnapshot | null | undefined, taskId: string, projectId: string, expectedStatus: string): boolean {
  if (!step.commandId || !snapshot || snapshot.inbox.commandId !== step.commandId || snapshot.inbox.commandType !== commandType || snapshot.inbox.scopeKind !== 'task' || snapshot.inbox.scopeId !== taskId) return false;
  const attempt = snapshot.attempts.at(-1);
  if (!attempt?.receipt || attempt.receipt.outcome !== 'accepted' || attempt.outcome !== 'accepted' || attempt.resourceId !== taskId || !destinations.has(attempt.destinationId)) return false;
  const pending = object(step.result?.pendingCommand);
  const body = object(pending?.body);
  const envelope = object(body?.command);
  const payload = object(envelope?.payload);
  const scope = object(envelope?.scope);
  const input = object(body?.input);
  if (
    !input ||
    input.status !== expectedStatus ||
    pending?.kind !== 'http' ||
    pending.phase !== 'status' ||
    pending.method !== 'PATCH' ||
    pending.url !== `/api/tasks/${taskId}/management-status` ||
    envelope?.commandId !== step.commandId ||
    envelope.commandType !== commandType ||
    scope?.kind !== 'task' ||
    scope.id !== taskId ||
    typeof payload?.operationIdentity !== 'string'
  )
    return false;
  try {
    const digest = createHash('sha256').update(canonicalCommandInputJson(input)).digest('hex');
    if (digest !== payload.inputSha256 || digest !== snapshot.inbox.requestSha256) return false;
    const evidence = object(JSON.parse(attempt.receipt.evidenceJson));
    const result = object(evidence?.result);
    return (
      (evidence?.source === 'work_management_application' || evidence?.source === 'work_management_external_operation') &&
      evidence.commandType === commandType &&
      evidence.operationIdentity === payload.operationIdentity &&
      result?.id === taskId &&
      result.projectId === projectId &&
      result.managementStatus === expectedStatus
    );
  } catch {
    return false;
  }
}
