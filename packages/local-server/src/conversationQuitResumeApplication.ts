import type { AstraConversationSubmissionRecord, AstraConversationTurnRecord, SettingRepository } from '@astra/storage';
import { parseJsonObject } from './localServerPlatformSupport.js';

/** 关闭 Astra 时被中断或暂停、等待重启后自动恢复的会话条目。 */
export interface ConversationQuitResumeEntry {
  conversationId: string;
  /** 退出时被中断的末轮 Provider turn；没有活动轮次时为空。 */
  interruptedTurnProviderTurnId: string | null;
  /** 退出时从 queued 转为 paused 的提交，重启后只恢复这些消息。 */
  pausedSubmissionIds: string[];
}

interface ConversationQuitResumeIntent {
  version: 1;
  recordedAt: string;
  entries: ConversationQuitResumeEntry[];
}

type ConversationQuitResumeSettings = Pick<SettingRepository, 'getJson' | 'setJson'>;

const conversationQuitResumeSettingKey = 'conversation.quit_resume_pending';

/** 仅对退出意图指定的末轮判断。明确的失败、已完成或停止未确认均不能自动续接。 */
export function isConfirmedQuitInterruption(turn: AstraConversationTurnRecord, submission: AstraConversationSubmissionRecord | undefined): boolean {
  if (turn.status !== 'interrupted' || !turn.providerTurnId) return false;
  // 旧版同步历史可能已清空轮次原因。只接受同一轮次原始提交的退出记录，不能借用其他消息的取消原因。
  if (
    !turn.errorJson &&
    (!submission || submission.id !== turn.clientSubmissionId || submission.conversationId !== turn.conversationId || submission.providerTurnId !== turn.providerTurnId || submission.status !== 'cancelled' || !submission.acceptedAt)
  )
    return false;
  const error = parseJsonObject(turn.errorJson ?? submission?.errorJson ?? '{}');
  if (!turn.errorJson && (error.providerOutcomeUnconfirmed !== false || !error.stopCommandId)) return false;
  const code = typeof error.code === 'string' ? error.code : error.error;
  if (code !== 'ASTRA_FORCED_QUIT_INTERRUPTED' || error.providerOutcomeUnconfirmed === true || error.providerStopPending === true || error.recoveryRequired === true) return false;
  return error.providerTerminalStatus === undefined || error.providerTerminalStatus === 'interrupted';
}

/** 退出写下的恢复意图在重启恢复完成前持久保留，避免进程被强制结束丢失。 */
export function readConversationQuitResumeIntent(settings: ConversationQuitResumeSettings): ConversationQuitResumeEntry[] {
  const raw = settings.getJson<unknown>(conversationQuitResumeSettingKey);
  if (!isRecord(raw) || !Array.isArray(raw.entries)) return [];
  const entries: ConversationQuitResumeEntry[] = [];
  const seen = new Set<string>();
  for (const value of raw.entries) {
    if (!isRecord(value) || typeof value.conversationId !== 'string' || !value.conversationId || seen.has(value.conversationId)) continue;
    const pausedSubmissionIds = Array.isArray(value.pausedSubmissionIds) ? [...new Set(value.pausedSubmissionIds.filter((id): id is string => typeof id === 'string' && id.length > 0))] : [];
    const interruptedTurnProviderTurnId = typeof value.interruptedTurnProviderTurnId === 'string' && value.interruptedTurnProviderTurnId ? value.interruptedTurnProviderTurnId : null;
    if (!interruptedTurnProviderTurnId && pausedSubmissionIds.length === 0) continue;
    seen.add(value.conversationId);
    entries.push({ conversationId: value.conversationId, interruptedTurnProviderTurnId, pausedSubmissionIds });
  }
  return entries;
}

/** 同一轮退出可能分阶段执行两次停止命令，按会话合并而不是覆盖前一次记录。 */
export function recordConversationQuitResumeIntent(settings: ConversationQuitResumeSettings, entries: readonly ConversationQuitResumeEntry[], recordedAt: string): void {
  if (entries.length === 0) return;
  const merged = new Map(readConversationQuitResumeIntent(settings).map((entry) => [entry.conversationId, entry]));
  for (const entry of entries) {
    if (!entry.conversationId) continue;
    const existing = merged.get(entry.conversationId);
    const pausedSubmissionIds = [...new Set([...(existing?.pausedSubmissionIds ?? []), ...entry.pausedSubmissionIds])];
    const interruptedTurnProviderTurnId = entry.interruptedTurnProviderTurnId ?? existing?.interruptedTurnProviderTurnId ?? null;
    if (!interruptedTurnProviderTurnId && pausedSubmissionIds.length === 0) continue;
    merged.set(entry.conversationId, { conversationId: entry.conversationId, interruptedTurnProviderTurnId, pausedSubmissionIds });
  }
  if (merged.size === 0) return;
  const intent: ConversationQuitResumeIntent = { version: 1, recordedAt, entries: [...merged.values()] };
  settings.setJson(conversationQuitResumeSettingKey, intent);
}

/** 只移除已经处理或确认跳过的记录，保留仍在等待停止确认以及此间新写入的退出意图。 */
export function consumeConversationQuitResumeEntries(settings: ConversationQuitResumeSettings, processed: readonly ConversationQuitResumeEntry[], recordedAt: string): void {
  const handled = new Map(processed.map((entry) => [entry.conversationId, entry]));
  const entries = readConversationQuitResumeIntent(settings).filter((entry) => {
    const previous = handled.get(entry.conversationId);
    return !previous || previous.interruptedTurnProviderTurnId !== entry.interruptedTurnProviderTurnId || entry.pausedSubmissionIds.some((id) => !previous.pausedSubmissionIds.includes(id));
  });
  const intent: ConversationQuitResumeIntent = { version: 1, recordedAt, entries };
  settings.setJson(conversationQuitResumeSettingKey, intent);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
