import { asyncMessageQuestions, classifyAssistantMessage, validateCanonicalRequestUserInputAnswers, type AsyncQuestionAnswer, type AsyncQuestionResponse } from '@astra/shared';
import type { AnsweredRequestHistoryProps } from './AnsweredRequestHistory.js';
import { itemRole } from './sessionItemRole.js';
import type { NativeSessionItemBuffer, NativeSessionState } from './sessionTypes.js';

/** 按原问题身份查找答复；失败记录保留重试状态，不借用相同正文或别的轮次。 */
export function asyncQuestionReply(item: NativeSessionItemBuffer, state: NativeSessionState): NativeSessionItemBuffer | undefined {
  /** 优先采用有效答复，只有失败记录时仍交给状态读取方判断。 */
  const replies = Object.values(state.items).filter((candidate) => {
    /** 问答关系只依赖原始 Provider 身份。 */
    const answer = candidate.payload.questionAnswer as AsyncQuestionAnswer | undefined;
    return itemRole(candidate) === 'user' && answer?.providerItemId === (item.providerItemId ?? item.itemId) && answer.providerTurnId === item.turnId;
  });
  return replies.find((candidate) => !['failed', 'cancelled', 'deleted'].includes(candidate.status)) ?? replies.at(-1);
}

/** 优先使用服务端随答复提供的完整题目，未补齐时按身份查找已加载原题。 */
export function asyncQuestionAnswerHistory(item: NativeSessionItemBuffer, items: readonly NativeSessionItemBuffer[]): AnsweredRequestHistoryProps['request'] | undefined {
  /** 只读取用户消息携带的结构化回答，不从正文猜测问答关系。 */
  const answer = item.payload.questionAnswer as AsyncQuestionAnswer | undefined;
  if (itemRole(item) !== 'user' || !answer || typeof answer.providerItemId !== 'string' || typeof answer.providerTurnId !== 'string' || ['failed', 'cancelled', 'deleted'].includes(item.status)) return undefined;
  /** 同名问题或另一轮次不能借用当前答案。 */
  const question = answer.questions ? undefined : items.find((candidate) => candidate.turnId === answer.providerTurnId && (candidate.providerItemId ?? candidate.itemId) === answer.providerItemId && itemRole(candidate) === 'assistant');
  /** 沿用表单的题目与答案校验，无法可靠还原时继续展示原消息。 */
  const questions = answer.questions ?? (question ? asyncMessageQuestions(question.payload) : []);
  if (questions.length === 0 || validateCanonicalRequestUserInputAnswers({ questions }, answer.answers) || Object.keys(answer.answers).length === 0) return undefined;
  /** 附件正文与题目分组一起恢复，避免已回答卡片只剩“见附件”。 */
  const attachments = Array.isArray(item.payload.attachments) ? item.payload.attachments : [];
  const answerAttachments = Object.fromEntries(Object.entries(answer.answerAttachmentIndices ?? {}).map(([id, indices]) => [id, indices.map((index) => attachments[index]).filter(Boolean)]));
  return { payload: { questions }, response: { answers: answer.answers, answerAttachments }, containsSecret: false };
}

/** 答案草稿和底部选择共用原会话、轮次与问题身份，不依赖时间线行键。 */
export function asyncQuestionIdentity(item: NativeSessionItemBuffer): string {
  return `${item.conversationId}/${item.turnId}/${item.providerItemId ?? item.itemId}`;
}

/** 问题记录和底部表单使用相同的送达与轮次终态事实。 */
export function asyncQuestionStatus(item: NativeSessionItemBuffer, state: NativeSessionState) {
  /** 实时答复与分页恢复的答复账本共同提供送达证据。 */
  const reply = asyncQuestionReply(item, state);
  /** 权威队列接管临时消息后，答案仍属于原题，不能重新显示为待回答。 */
  const submissions = state.queue?.submissions.filter((candidate) => candidate.questionAnswer?.providerItemId === (item.providerItemId ?? item.itemId) && candidate.questionAnswer.providerTurnId === item.turnId) ?? [];
  /** 新尝试优先于队列保留的旧失败记录，防止重答后再次被误判为待回答。 */
  const submission = submissions.find((candidate) => !['failed', 'cancelled', 'deleted'].includes(candidate.status)) ?? submissions.at(-1);
  /** 历史分页不要求同时载入对应的用户答复消息。 */
  const response = item.payload.questionResponse as AsyncQuestionResponse | undefined;
  /** 明确送达后才清理问题草稿。 */
  const confirmed = Boolean((reply && !reply.optimistic && reply.providerItemId && reply.status === 'completed') || response?.status === 'resolved' || response?.status === 'completed');
  /** 已失败或取消的答复不能使原问题永久失去重试入口。 */
  const deliveryStatus = submission?.status ?? reply?.status ?? response?.status;
  /** 已接收但未确认的答案不能重复提交。 */
  const pending = Boolean((submission || reply || response) && !confirmed && !['failed', 'cancelled', 'deleted'].includes(deliveryStatus ?? ''));
  /** 正式终态与最终交付决定是否需要明确另发消息。 */
  const closed =
    Boolean(state.terminalTurnIds[item.turnId] || state.turnsByProviderId[item.turnId]?.completedAt) ||
    Object.values(state.items).some((candidate) => candidate.turnId === item.turnId && itemRole(candidate) === 'assistant' && candidate.status === 'completed' && classifyAssistantMessage(candidate.payload, candidate.phase) === 'final');
  return { confirmed, pending, deliveryStatus, closed, awaitingAnswer: !confirmed && !pending };
}

/** 侧栏只提醒仍在进行的轮次；旧问题保留历史回答入口，不继续占用待回复状态。 */
export function hasPendingAsyncQuestion(state: NativeSessionState): boolean {
  const items = Object.values(state.items);
  let candidateCount = 0;
  let itemsByTurn: Map<string, NativeSessionItemBuffer[]> | undefined;
  return items.some((item) => {
    /** 已有明确轮次终态时，原 status.closed 必为 true；不为历史问题逐条扫描整份回复账本。 */
    if (state.terminalTurnIds[item.turnId] || state.turnsByProviderId[item.turnId]?.completedAt) return false;
    if (item.status !== 'completed' || itemRole(item) !== 'assistant' || classifyAssistantMessage(item.payload, item.phase) !== 'question') return false;
    /** 单个开放问题仍走原判断；缺少终态的旧历史有多题时才按轮次索引，避免反复扫描无关条目。 */
    if (++candidateCount > 1) {
      if (!itemsByTurn) {
        itemsByTurn = new Map();
        for (const candidate of items) {
          if (state.terminalTurnIds[candidate.turnId] || state.turnsByProviderId[candidate.turnId]?.completedAt) continue;
          const turnItems = itemsByTurn.get(candidate.turnId);
          if (turnItems) turnItems.push(candidate);
          else itemsByTurn.set(candidate.turnId, [candidate]);
        }
      }
      if (itemsByTurn.get(item.turnId)?.some((candidate) => itemRole(candidate) === 'assistant' && candidate.status === 'completed' && classifyAssistantMessage(candidate.payload, candidate.phase) === 'final')) return false;
    }
    /** 轮次终态和最终交付沿用表单已有的结束事实，不把结束当作答案已送达。 */
    const status = asyncQuestionStatus(item, state);
    return status.awaitingAnswer && !status.closed;
  });
}
