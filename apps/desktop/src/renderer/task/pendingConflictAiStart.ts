import type { GitDeliveryInput } from '@astra/shared';
import type { TaskIntegrationConflictPermissionMode } from '../session/sessionTypes.js';

export interface PendingConflictAiStart {
  idempotencyKey: string;
  taskId: string;
  projectId: string;
  integrationId: string;
  path: string;
  content: string;
  fingerprint: string;
  permissionMode: TaskIntegrationConflictPermissionMode;
  skillId?: string;
  /** 本次冲突接管同时推进原工作目录的完整交付；旧待办不自动扩大已确认范围。 */
  deliveryInput?: GitDeliveryInput;
}

const pendingConflictAiStartPrefix = 'astra.conflict-ai-start:';

export function persistPendingConflictAiStart(input: PendingConflictAiStart): () => void {
  if (typeof window === 'undefined') throw new Error('冲突处理准备状态需要本机持久存储。');
  const key = `${pendingConflictAiStartPrefix}${encodeURIComponent(input.idempotencyKey)}`;
  window.localStorage.setItem(key, JSON.stringify(input));
  return () => window.localStorage.removeItem(key);
}

export function listPendingConflictAiStarts(): PendingConflictAiStart[] {
  if (typeof window === 'undefined') return [];
  const pending: PendingConflictAiStart[] = [];
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (!key?.startsWith(pendingConflictAiStartPrefix)) continue;
    try {
      const parsed = JSON.parse(window.localStorage.getItem(key) ?? '') as Partial<PendingConflictAiStart>;
      if (
        typeof parsed.idempotencyKey === 'string' &&
        typeof parsed.taskId === 'string' &&
        typeof parsed.projectId === 'string' &&
        typeof parsed.integrationId === 'string' &&
        typeof parsed.path === 'string' &&
        typeof parsed.content === 'string' &&
        typeof parsed.fingerprint === 'string' &&
        (parsed.skillId === undefined || (typeof parsed.skillId === 'string' && /^[a-f0-9]{32}$/u.test(parsed.skillId))) &&
        (parsed.permissionMode === 'auto' || parsed.permissionMode === 'full-access')
      ) {
        pending.push(parsed as PendingConflictAiStart);
      }
    } catch {
      // 无法读取的旧信封不参与自动派发，也不影响其他待启动操作。
    }
  }
  return pending;
}

export function clearPendingConflictAiStart(idempotencyKey: string): void {
  if (typeof window === 'undefined') return;
  window.localStorage.removeItem(`${pendingConflictAiStartPrefix}${encodeURIComponent(idempotencyKey)}`);
}
