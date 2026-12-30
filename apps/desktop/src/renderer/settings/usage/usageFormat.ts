import {
  addGenerationBasis,
  calculateCacheHitRate,
  calculateOutputTokensPerSecond,
  calculateUncachedInputTokens,
  emptyGenerationBasis,
  formatAstraDateTime,
  isCodexSubscriptionUsage,
  type CodexLocalUsageDay,
  type CodexLocalUsageGroup,
  type CodexLocalUsageTotals,
  type UsageProviderAnalytics,
} from '@astra/shared';

export type UsageLanguage = 'zh-CN' | 'en-US';

/** 只合并同一批请求的输出与耗时。旧快照没有权重时只能展示单条原值。 */
function mergeOutputRate(items: readonly CodexLocalUsageTotals[]) {
  const generation = emptyGenerationBasis();
  for (const item of items) addGenerationBasis(generation, item.generation);
  const outputRateBasis = { outputTokens: 0, durationMs: 0 };
  for (const item of items) {
    if (!item.outputRateBasis) return { generation, outputRateBasis: undefined, outputTokensPerSecond: items.length === 1 ? item.outputTokensPerSecond : null };
    outputRateBasis.outputTokens += item.outputRateBasis.outputTokens;
    outputRateBasis.durationMs += item.outputRateBasis.durationMs;
  }
  return { generation, outputRateBasis, outputTokensPerSecond: calculateOutputTokensPerSecond(outputRateBasis.outputTokens, outputRateBasis.durationMs) };
}

/** 费用标签沿用订阅与 API 两种口径。 */
export function usageCostLabel(provider: UsageProviderAnalytics['provider'], language: UsageLanguage): string {
  return isCodexSubscriptionUsage(provider) ? (language === 'zh-CN' ? '等价费用' : 'Equivalent cost') : language === 'zh-CN' ? '费用估算' : 'Estimated cost';
}

/** 费用保留原币，常规数值两位小数，小额保留四位且不舍入成零。 */
export function formatUsageCost(totals: CodexLocalUsageTotals, language: UsageLanguage): string {
  if (totals.turnCount === 0) return '—';
  const amounts = totals.costs ?? (totals.apiEquivalentUsd === null ? [] : [{ currency: 'USD', amount: totals.apiEquivalentUsd }]);
  if (amounts.length === 0) return language === 'zh-CN' ? '暂无价格' : 'No price';
  return amounts.map(({ currency, amount }) => `${currency} ${amount > 0 && amount < 0.0001 ? '<0.0001' : new Intl.NumberFormat(language, { maximumFractionDigits: amount > 0 && amount < 0.01 ? 4 : 2 }).format(amount)}`).join(' + ');
}

/** 用量不完整时正数表示已知下限，缺少已知值时保持未知。 */
export function formatTokens(value: number | null, language: UsageLanguage, complete = true): string {
  if (value === null || (!complete && value === 0)) return language === 'zh-CN' ? '不可用' : 'Unavailable';
  return `${complete ? '' : '≥'}${new Intl.NumberFormat(language, { notation: 'compact', maximumFractionDigits: 1 }).format(value)}`;
}

/** 百分比只展示非负值，缺失值保持未知。 */
export function formatPercent(value: number | null, language: UsageLanguage): string {
  return value === null ? (language === 'zh-CN' ? '不可用' : 'Unavailable') : new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 1 }).format(Math.max(0, value));
}

/** 统一额度窗口的天数单位。 */
export function formatDays(days: number | null, language: UsageLanguage): string {
  return days === null ? (language === 'zh-CN' ? '不可用' : 'Unavailable') : `${days} ${language === 'zh-CN' ? '天' : days === 1 ? 'day' : 'days'}`;
}

/** 官方额度时间优先使用整天或整小时。 */
export function formatWindow(minutes: number | null, language: UsageLanguage): string {
  if (minutes === null) return language === 'zh-CN' ? '不可用' : 'Unavailable';
  if (minutes % (24 * 60) === 0) return formatDays(minutes / (24 * 60), language);
  if (minutes % 60 === 0) return `${minutes / 60} ${language === 'zh-CN' ? '小时' : 'hours'}`;
  return `${minutes} ${language === 'zh-CN' ? '分钟' : 'minutes'}`;
}

/** 官方时间戳转换为账户额度重置时间。 */
export function formatReset(timestamp: number, language: UsageLanguage): string {
  return `${language === 'zh-CN' ? '重置于' : 'Resets'} ${formatAstraDateTime(timestamp * 1000, language, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
}

/** 更新时间采用界面语言的日期格式。 */
export function formatDateTime(value: string, language: UsageLanguage): string {
  return formatAstraDateTime(value, language, { dateStyle: 'medium', timeStyle: 'short' });
}

/** 刷新时间保持次级说明，不当作告警。 */
export function formatUpdatedAt(value: string, language: UsageLanguage): string {
  return `${language === 'zh-CN' ? '更新于' : 'Updated'} ${formatDateTime(value, language)}`;
}

/** 按界面语言显示简短月份。 */
export function formatCalendarMonth(value: Date, language: UsageLanguage): string {
  if (language === 'zh-CN') return ['一月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'][value.getMonth()] ?? '';
  return new Intl.DateTimeFormat(language, { month: 'short' }).format(value);
}

/** 为日期悬浮详情提供完整日期。 */
export function formatCalendarDate(value: Date, language: UsageLanguage): string {
  return new Intl.DateTimeFormat(language, { year: 'numeric', month: 'short', day: 'numeric', weekday: 'short' }).format(value);
}

/** 图例和摘要使用紧凑日期。 */
export function formatShortDate(value: Date, language: UsageLanguage): string {
  return new Intl.DateTimeFormat(language, { month: 'numeric', day: 'numeric' }).format(value);
}

/** 7 日环比变化显示符号和一位小数。 */
export function formatSignedPercent(value: number): string {
  const percent = Math.round(value * 1000) / 10;
  return `${percent > 0 ? '+' : ''}${new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(percent)}%`;
}

/** Token 构成拆分普通输入、缓存读、缓存写和输出；缓存写不重复计入普通输入。 */
export function usageTokenSplit(totals: Pick<CodexLocalUsageTotals, 'inputTokens' | 'cachedInputTokens' | 'cacheWriteInputTokens' | 'outputTokens'>) {
  const uncached = calculateUncachedInputTokens(totals);
  const cached = Math.max(0, totals.cachedInputTokens);
  const write = Math.max(0, totals.cacheWriteInputTokens);
  const output = Math.max(0, totals.outputTokens);
  return { uncached, cached, write, output, splitTotal: uncached + cached + write + output };
}

/** 将本地日期格式化为键，避免跨时区日期偏移。 */
export function localDateKey(value: Date): string {
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
}

/** 取本地日历零点。 */
export function startOfLocalDate(value: Date): Date {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate());
}

/** 按本地日历加减天数，保留夏令时边界。 */
export function addLocalDays(value: Date, days: number): Date {
  const result = new Date(value);
  result.setDate(result.getDate() + days);
  return result;
}

/** 只接受规范日期键，防止异常日期进入坐标轴。 */
export function isDateKey(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/u.test(value);
}

/** 按日期键建立日汇总索引；同一天多条记录先求和。 */
export function indexUsageDays(days: readonly CodexLocalUsageDay[]): Map<string, CodexLocalUsageDay> {
  const index = new Map<string, CodexLocalUsageDay>();
  for (const day of days) {
    if (!isDateKey(day.date) || !Number.isFinite(day.totalTokens)) continue;
    const existing = index.get(day.date);
    if (!existing) {
      index.set(day.date, { ...day });
      continue;
    }
    const costsByCurrency = new Map<string, number>();
    for (const entry of [...(existing.costs ?? []), ...(day.costs ?? [])]) {
      costsByCurrency.set(entry.currency, (costsByCurrency.get(entry.currency) ?? 0) + entry.amount);
    }
    index.set(day.date, {
      ...existing,
      ...mergeOutputRate([existing, day]),
      totalTokens: existing.totalTokens + day.totalTokens,
      inputTokens: existing.inputTokens + day.inputTokens,
      cachedInputTokens: existing.cachedInputTokens + day.cachedInputTokens,
      cacheWriteInputTokens: existing.cacheWriteInputTokens + day.cacheWriteInputTokens,
      outputTokens: existing.outputTokens + day.outputTokens,
      reasoningOutputTokens: existing.reasoningOutputTokens + day.reasoningOutputTokens,
      conversationCount: existing.conversationCount + day.conversationCount,
      turnCount: existing.turnCount + day.turnCount,
      costs: [...costsByCurrency].map(([currency, amount]) => ({ currency, amount })),
      apiEquivalentUsd: existing.apiEquivalentUsd === null && day.apiEquivalentUsd === null ? null : (existing.apiEquivalentUsd ?? 0) + (day.apiEquivalentUsd ?? 0),
    });
  }
  return index;
}

/** 把按日记录汇总为项目/模式共用的统计汇总，币种费用按币种分别累加。 */
export function sumUsageDays(days: readonly CodexLocalUsageDay[]): CodexLocalUsageTotals {
  const totals = {
    totalTokens: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    conversationCount: 0,
    turnCount: 0,
  };
  const costs = new Map<string, number>();
  let apiEquivalentUsd: number | null = null;
  let cacheSavingsUsd: number | null = null;
  for (const day of days) {
    totals.totalTokens += day.totalTokens;
    totals.inputTokens += day.inputTokens;
    totals.cachedInputTokens += day.cachedInputTokens;
    totals.cacheWriteInputTokens += day.cacheWriteInputTokens;
    totals.outputTokens += day.outputTokens;
    totals.reasoningOutputTokens += day.reasoningOutputTokens;
    totals.conversationCount += day.conversationCount;
    totals.turnCount += day.turnCount;
    for (const entry of day.costs ?? []) costs.set(entry.currency, (costs.get(entry.currency) ?? 0) + entry.amount);
    if (day.apiEquivalentUsd !== null && day.apiEquivalentUsd !== undefined) apiEquivalentUsd = (apiEquivalentUsd ?? 0) + day.apiEquivalentUsd;
    if (day.cacheSavingsUsd !== null && day.cacheSavingsUsd !== undefined) cacheSavingsUsd = (cacheSavingsUsd ?? 0) + day.cacheSavingsUsd;
  }
  return {
    ...totals,
    costs: [...costs].map(([currency, amount]) => ({ currency, amount })),
    hasBackfilledPricing: false,
    cacheHitRate: calculateCacheHitRate(totals),
    ...mergeOutputRate(days),
    estimatedCredits: null,
    apiEquivalentUsd,
    cacheSavingsUsd,
    priceCoverage: null,
  };
}

/** 把多个已汇总记录合并为同一模型/供应商口径的总计。 */
export function sumUsageTotals(items: readonly (CodexLocalUsageTotals | CodexLocalUsageGroup)[]): CodexLocalUsageTotals {
  const totals = {
    totalTokens: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    conversationCount: 0,
    turnCount: 0,
  };
  const costs = new Map<string, number>();
  let apiEquivalentUsd: number | null = null;
  let cacheSavingsUsd: number | null = null;
  for (const item of items) {
    totals.totalTokens += item.totalTokens;
    totals.inputTokens += item.inputTokens;
    totals.cachedInputTokens += item.cachedInputTokens;
    totals.cacheWriteInputTokens += item.cacheWriteInputTokens;
    totals.outputTokens += item.outputTokens;
    totals.reasoningOutputTokens += item.reasoningOutputTokens;
    totals.conversationCount += item.conversationCount;
    totals.turnCount += item.turnCount;
    for (const entry of item.costs ?? []) costs.set(entry.currency, (costs.get(entry.currency) ?? 0) + entry.amount);
    if (item.apiEquivalentUsd !== null && item.apiEquivalentUsd !== undefined) apiEquivalentUsd = (apiEquivalentUsd ?? 0) + item.apiEquivalentUsd;
    if (item.cacheSavingsUsd !== null && item.cacheSavingsUsd !== undefined) cacheSavingsUsd = (cacheSavingsUsd ?? 0) + item.cacheSavingsUsd;
  }
  return {
    ...totals,
    costs: [...costs].map(([currency, amount]) => ({ currency, amount })),
    hasBackfilledPricing: items.some((item) => item.hasBackfilledPricing === true),
    cacheHitRate: calculateCacheHitRate(totals),
    ...mergeOutputRate(items),
    estimatedCredits: null,
    apiEquivalentUsd,
    cacheSavingsUsd,
    priceCoverage: null,
  };
}
