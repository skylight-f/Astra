import type { SettingRepository } from '@astra/storage';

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

/** 本次重启已完成处理（或确认跳过）后清空，后续启动不重复恢复。 */
export function clearConversationQuitResumeIntent(settings: ConversationQuitResumeSettings, recordedAt: string): void {
  const intent: ConversationQuitResumeIntent = { version: 1, recordedAt, entries: [] };
  settings.setJson(conversationQuitResumeSettingKey, intent);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
