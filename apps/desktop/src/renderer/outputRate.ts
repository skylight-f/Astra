import { calculateOutputTokensPerSecond, type UsageGenerationBasis } from '@astra/shared';

type OutputRateLanguage = 'zh-CN' | 'en-US';

/** 缺少样本时保持未知，保留实测零值。 */
export function isMeasuredOutputRate(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function formatOutputRate(value: number | null, language: OutputRateLanguage): string {
  return isMeasuredOutputRate(value) ? `${new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(value)} tok/s` : '—';
}

export function generationRate(basis?: UsageGenerationBasis) {
  return basis ? calculateOutputTokensPerSecond(basis.outputTokens, basis.durationMs) : null;
}

export function generationRateHint(language: OutputRateLanguage, row?: { outputTokensPerSecond: number | null; generation?: UsageGenerationBasis }): string {
  const zh = language === 'zh-CN';
  const explanation = zh
    ? '正文 Token 扣除首个 Token 后，除以首段到末段正文的总时长。排除首字等待、推理和工具调用。首包按 1 个 Token 估算。'
    : 'Text tokens after the first token divided by time from first to last text. Excludes initial wait, reasoning and tool calls. The first chunk counts as one token.';
  if (!row) return explanation;
  const samples = row.generation?.sampleCount ?? 0;
  const count = zh ? `有效样本 ${samples} 次` : `${samples} samples`;
  return [count, explanation, `${zh ? '端到端速率' : 'End-to-end rate'} ${formatOutputRate(row.outputTokensPerSecond, language)}`].join('\n');
}

export function endToEndRateHint(language: OutputRateLanguage): string {
  return language === 'zh-CN'
    ? '全部输出 Token（含思考）÷ 模型请求总耗时。计入首字等待，不计入工具执行时间。'
    : 'Total output tokens (including reasoning) divided by total model request time. Includes time to first token and excludes tool execution time.';
}
