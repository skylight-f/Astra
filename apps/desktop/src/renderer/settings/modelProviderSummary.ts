import { useEffect, useRef } from 'react';

/** 模型供应商页顶部概览只消费轻量摘要，不复制各供应商的账号查询。 */
export type ModelProviderSummaryId = 'codex' | 'copilot' | 'antigravity' | 'codebuddy' | 'doubao' | 'custom';

export type ModelProviderSummary = {
  connected: boolean;
  pending: boolean;
  models: number;
  /** 自定义供应商连接总数；订阅供应商忽略。 */
  connections?: number;
  /** 自定义供应商已保存密钥数；订阅供应商忽略。 */
  configured?: number;
  /** 需要用户处理的事项；为空表示无需操作。 */
  attention?: string | null;
};

export type ModelProviderSummaries = Partial<Record<ModelProviderSummaryId, ModelProviderSummary>>;

/** 子组件状态变化时同步概览；回调变化不触发重复上报。 */
export function useModelProviderSummary(onSummaryChange: ((summary: ModelProviderSummary) => void) | undefined, summary: ModelProviderSummary): void {
  const callbackRef = useRef(onSummaryChange);
  callbackRef.current = onSummaryChange;
  const attention = summary.attention ?? null;
  useEffect(() => {
    callbackRef.current?.({
      connected: summary.connected,
      pending: summary.pending,
      models: summary.models,
      connections: summary.connections,
      configured: summary.configured,
      attention,
    });
  }, [summary.connected, summary.pending, summary.models, summary.connections, summary.configured, attention]);
}
