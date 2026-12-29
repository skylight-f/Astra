type OutputRateLanguage = 'zh-CN' | 'en-US';

/** 缺少样本时保持未知，保留实测零值。 */
export function isMeasuredOutputRate(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function formatOutputRate(value: number | null, language: OutputRateLanguage): string {
  return isMeasuredOutputRate(value) ? `${new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(value)} tok/s` : '—';
}

/** 用量页与会话信息使用同一速率口径。 */
export function outputRateHint(language: OutputRateLanguage): string {
  return language === 'zh-CN'
    ? '全部输出 Token（含思考）÷ 模型请求总耗时。计入首字等待，不计入工具执行时间。'
    : 'Total output tokens (including reasoning) divided by total model request time. Includes time to first token and excludes tool execution time.';
}
