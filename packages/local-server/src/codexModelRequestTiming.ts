export interface CodexModelRequestTimingSnapshot {
  /** 响应开始边界：轮次开始、上一批工具结束或上一响应完成后的下一次请求起点。 */
  startedAt: string | null;
  firstVisibleOutputAt: string | null;
  firstTextOutputAt: string | null;
  lastTextOutputAt: string | null;
  hasNonTextOutput: boolean;
}

export interface CodexModelRequestTimingTracker {
  /** 更新下一次模型请求的起始边界，只向前推进，不覆盖已有边界。 */
  boundary(conversationId: string, turnId: string, timestamp: string): void;
  observe(conversationId: string, turnId: string, timestamp: string, kind: 'visible_text' | 'visible_non_text' | 'non_text'): void;
  complete(conversationId: string, turnId: string, completedAt?: string): CodexModelRequestTimingSnapshot;
  clear(conversationId: string, turnId: string): void;
}

/** 记录模型响应窗口与首段输出时间，完成时把下一次请求起点推进到本次完成时间。 */
export function createCodexModelRequestTimingTracker(onFirstText?: (conversationId: string, turnId: string, timestamp: string) => void): CodexModelRequestTimingTracker {
  const timings = new Map<string, CodexModelRequestTimingSnapshot>();
  const keyOf = (conversationId: string, turnId: string) => `${conversationId}\0${turnId}`;
  const empty = (): CodexModelRequestTimingSnapshot => ({ startedAt: null, firstVisibleOutputAt: null, firstTextOutputAt: null, lastTextOutputAt: null, hasNonTextOutput: false });
  const latest = (current: string | null, candidate: string): string => (current === null || Date.parse(candidate) > Date.parse(current) ? candidate : current);
  return {
    boundary(conversationId, turnId, timestamp) {
      const key = keyOf(conversationId, turnId);
      const current = timings.get(key) ?? empty();
      // 工具完成后的请求不能沿用上一次输出的时间或工具标记。
      if (current.startedAt === null || Date.parse(timestamp) > Date.parse(current.startedAt)) {
        timings.set(key, { ...empty(), startedAt: timestamp });
      }
    },
    observe(conversationId, turnId, timestamp, kind) {
      const key = keyOf(conversationId, turnId);
      const current = timings.get(key) ?? empty();
      if (kind !== 'non_text' && current.firstVisibleOutputAt === null) current.firstVisibleOutputAt = timestamp;
      if (kind === 'visible_text') current.lastTextOutputAt = latest(current.lastTextOutputAt, timestamp);
      if (kind === 'visible_text' && current.firstTextOutputAt === null) {
        current.firstTextOutputAt = timestamp;
        onFirstText?.(conversationId, turnId, timestamp);
      }
      if (kind === 'non_text' || (kind === 'visible_non_text' && current.firstTextOutputAt !== null)) current.hasNonTextOutput = true;
      timings.set(key, current);
    },
    complete(conversationId, turnId, completedAt) {
      const key = keyOf(conversationId, turnId);
      const current = timings.get(key) ?? empty();
      timings.delete(key);
      /** 下一次请求默认从本次响应完成边界开始，后续工具结束事件只会继续向后推进。 */
      if (completedAt) timings.set(key, { ...empty(), startedAt: completedAt });
      return current;
    },
    clear(conversationId, turnId) {
      timings.delete(keyOf(conversationId, turnId));
    },
  };
}
