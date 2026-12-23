import type { CodexLocalUsageDay, UsageProviderHistory, UsageProviderModelHistory } from '@astra/shared';
import { addLocalDays, indexUsageDays, isDateKey, localDateKey, startOfLocalDate, type UsageLanguage } from './usageFormat.js';

export type UsageTrendWindow = 30 | 60 | 90 | 180;
export const usageTrendWindows: UsageTrendWindow[] = [30, 60, 90, 180];

export type UsageMetric = 'tokens' | 'estimatedCost';

export type UsageCostProfile = { available: true; currency: string; value: (day: CodexLocalUsageDay | undefined) => number } | { available: false };

export type UsageModelSeries = {
  id: string;
  label: string;
  isOther: boolean;
  tokens: number[];
  costs: number[];
  totalTokens: number;
};

export type UsageModelTrend = {
  dates: string[];
  displayDates: Date[];
  series: UsageModelSeries[];
  totalTokens: number[];
  totalCosts: number[];
  totalDayTotals: CodexLocalUsageDay[];
  costProfile: UsageCostProfile;
  windowDays: number;
};

export type UsageHeatmapCell = {
  date: Date;
  dateKey: string;
  tokens: number;
  level: number;
  future: boolean;
  complete: boolean;
  title: string;
};

export type UsageHeatmapModel = {
  cells: UsageHeatmapCell[];
  months: Array<string | null>;
  weekdays: string[];
  weekCount: number;
  thresholds: number[];
};

export type UsageSevenDayTrend = {
  points: Array<{ dateKey: string; date: Date; tokens: number }>;
  total: number;
  average: number;
  changePercent: number | null;
  isNewActivity: boolean;
};

export type UsageModelActivity = {
  topModelLabel: string | null;
  topModelTokens: number;
  activeDays: number;
  activeModels: number;
  dailyAverage: number;
};

/** 最近窗口的自然日日期键，从最早一天到 today。 */
export function recentDateKeys(today: Date, days: number): string[] {
  const end = startOfLocalDate(today);
  return Array.from({ length: days }, (_, index) => localDateKey(addLocalDays(end, -(days - 1 - index))));
}

/** 单日费用必须只有一种币种才进入费用趋势，交叉币种不合并。 */
function daySingleCost(day: CodexLocalUsageDay | undefined): { currency: string; amount: number } | null {
  if (!day) return null;
  if (day.costs && day.costs.length > 0) {
    if (day.costs.length !== 1) return null;
    return { currency: day.costs[0].currency, amount: day.costs[0].amount };
  }
  if (day.apiEquivalentUsd !== null && day.apiEquivalentUsd !== undefined) return { currency: 'USD', amount: day.apiEquivalentUsd };
  return null;
}

/** 历史窗口内每个有 token 的日期都必须有同币种费用，否则费用口径不可用。 */
export function resolveCostProfile(days: readonly CodexLocalUsageDay[]): UsageCostProfile {
  const activeDays = days.filter((day) => day.totalTokens > 0);
  if (activeDays.length === 0) return { available: false };
  let currency: string | null = null;
  for (const day of activeDays) {
    const cost = daySingleCost(day);
    if (!cost) return { available: false };
    if (currency === null) currency = cost.currency;
    else if (currency !== cost.currency) return { available: false };
  }
  if (!currency) return { available: false };
  return {
    available: true,
    currency,
    value: (day) => {
      const cost = daySingleCost(day);
      return cost && cost.currency === currency ? cost.amount : 0;
    },
  };
}

/** 顶层模型按窗口内 Token 总量排序，Top 8 之外合并为其他模型。 */
export function buildModelTrend(history: UsageProviderHistory | undefined, windowDays: number, today: Date): UsageModelTrend {
  const dates = recentDateKeys(today, windowDays);
  const dayIndex = indexUsageDays(history?.days ?? []);
  const totalDayTotals = dates.map((date) => dayIndex.get(date) ?? emptyDay(date));
  const costProfile = resolveCostProfile(totalDayTotals);
  const totalTokens = totalDayTotals.map((day) => day.totalTokens);
  const totalCosts = totalDayTotals.map((day) => (costProfile.available ? costProfile.value(day) : 0));
  if (!history || history.byModel.length === 0) {
    return {
      dates,
      displayDates: dates.map((date) => new Date(`${date}T00:00:00`)),
      series: [],
      totalTokens,
      totalCosts,
      totalDayTotals,
      costProfile,
      windowDays,
    };
  }
  const ranked = history.byModel
    .map((model) => {
      const modelDays = indexUsageDays(model.days);
      const values = dates.map((date) => modelDays.get(date)?.totalTokens ?? 0);
      const total = values.reduce((sum, value) => sum + value, 0);
      const costs = dates.map((date) => {
        const day = modelDays.get(date);
        return costProfile.available ? costProfile.value(day) : 0;
      });
      return { model, values, costs, total };
    })
    .filter((entry) => entry.total > 0)
    .sort((left, right) => right.total - left.total || left.model.label.localeCompare(right.model.label));
  const top = ranked.slice(0, 8);
  const rest = ranked.slice(8);
  const series: UsageModelSeries[] = top.map((entry) => ({
    id: entry.model.id || '__unrecorded__',
    label: entry.model.label || '未记录模型',
    isOther: false,
    tokens: entry.values,
    costs: entry.costs,
    totalTokens: entry.total,
  }));
  if (rest.length > 0) {
    series.push({
      id: '__other_models__',
      label: '其他模型',
      isOther: true,
      tokens: dates.map((_, index) => rest.reduce((sum, entry) => sum + entry.values[index], 0)),
      costs: dates.map((_, index) => rest.reduce((sum, entry) => sum + entry.costs[index], 0)),
      totalTokens: rest.reduce((sum, entry) => sum + entry.total, 0),
    });
  }
  return {
    dates,
    displayDates: dates.map((date) => new Date(`${date}T00:00:00`)),
    series,
    totalTokens,
    totalCosts,
    totalDayTotals,
    costProfile,
    windowDays,
  };
}

function emptyDay(date: string): CodexLocalUsageDay {
  return {
    date,
    totalTokens: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    conversationCount: 0,
    turnCount: 0,
    cacheHitRate: null,
    outputTokensPerSecond: null,
    estimatedCredits: null,
    apiEquivalentUsd: null,
    cacheSavingsUsd: null,
    priceCoverage: null,
    costs: [],
  };
}

/** 非零日用量分位数阈值，对应 P25/P50/P75/P90。 */
export function computeQuantileThresholds(values: readonly number[]): number[] {
  const sorted = values.filter((value) => value > 0).sort((left, right) => left - right);
  if (sorted.length === 0) return [0, 0, 0, 0];
  return [0.25, 0.5, 0.75, 0.9].map((quantile) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(quantile * sorted.length - 1)))]);
}

/** 热力图使用固定 26 周矩阵，周一为第一行，未来日期只占位不绘制。 */
export function buildUsageHeatmap(days: readonly Pick<CodexLocalUsageDay, 'date' | 'totalTokens'>[], incompleteDates: readonly string[], today: Date, language: UsageLanguage): UsageHeatmapModel {
  const todayStart = startOfLocalDate(today);
  const currentWeekStart = addLocalDays(todayStart, -((todayStart.getDay() + 6) % 7));
  const weekCount = 26;
  const firstDate = addLocalDays(currentWeekStart, -(weekCount - 1) * 7);
  const totalsByDate = new Map<string, number>();
  for (const day of days) {
    if (!isDateKey(day.date) || !Number.isFinite(day.totalTokens)) continue;
    totalsByDate.set(day.date, (totalsByDate.get(day.date) ?? 0) + Math.max(0, day.totalTokens));
  }
  const incomplete = new Set(incompleteDates);
  const rawCells = Array.from({ length: weekCount * 7 }, (_, index) => {
    const date = addLocalDays(firstDate, index);
    const dateKey = localDateKey(date);
    const future = date > todayStart;
    const tokens = future ? 0 : (totalsByDate.get(dateKey) ?? 0);
    return { date, dateKey, tokens, future, complete: !incomplete.has(dateKey) };
  });
  const thresholds = computeQuantileThresholds(rawCells.filter((cell) => !cell.future).map((cell) => cell.tokens));
  const cells = rawCells.map<UsageHeatmapCell>((cell) => ({
    date: cell.date,
    dateKey: cell.dateKey,
    tokens: cell.tokens,
    future: cell.future,
    complete: cell.complete,
    level: heatLevel(cell.tokens, thresholds),
    title: `${language === 'zh-CN' ? `${cell.date.getFullYear()}年${cell.date.getMonth() + 1}月${cell.date.getDate()}日` : cell.date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })} · ${
      cell.future ? (language === 'zh-CN' ? '未来日期' : 'Future date') : `${new Intl.NumberFormat(language, { notation: 'compact', maximumFractionDigits: 1 }).format(cell.tokens)} Token`
    }`,
  }));
  const months = Array.from<string | null>({ length: weekCount }).fill(null);
  for (let weekIndex = 0; weekIndex < weekCount; weekIndex += 1) {
    for (let weekdayIndex = 0; weekdayIndex < 7; weekdayIndex += 1) {
      const cell = rawCells[weekIndex * 7 + weekdayIndex];
      if (cell?.date.getDate() === 1) {
        months[weekIndex] = language === 'zh-CN' ? `${cell.date.getMonth() + 1}月` : new Intl.DateTimeFormat(language, { month: 'short' }).format(cell.date);
      }
    }
  }
  return {
    cells,
    months,
    weekdays: language === 'zh-CN' ? ['一', '二', '三', '四', '五', '六', '日'] : ['M', 'T', 'W', 'T', 'F', 'S', 'S'],
    weekCount,
    thresholds,
  };
}

/** 与 AgentDesk 相同的五档分位着色：大于 P90 才进入最深档。 */
export function heatLevel(tokens: number, thresholds: readonly number[]): number {
  if (tokens <= 0) return 0;
  if (tokens <= thresholds[0]) return 1;
  if (tokens <= thresholds[1]) return 2;
  if (tokens <= thresholds[2]) return 3;
  return 4;
}

/** 最近 7 个自然日与前一 7 日的 Token 对比，缺失历史日期时不伪造环比。 */
export function buildSevenDayTrend(history: UsageProviderHistory | undefined, today: Date): UsageSevenDayTrend {
  const currentKeys = recentDateKeys(today, 7);
  const previousKeys = recentDateKeys(addLocalDays(today, -7), 7);
  const index = indexUsageDays(history?.days ?? []);
  const points = currentKeys.map((dateKey) => ({
    dateKey,
    date: new Date(`${dateKey}T00:00:00`),
    tokens: index.get(dateKey)?.totalTokens ?? 0,
  }));
  const total = points.reduce((sum, point) => sum + point.tokens, 0);
  const previousTotal = previousKeys.reduce((sum, key) => sum + (index.get(key)?.totalTokens ?? 0), 0);
  const changePercent = previousTotal > 0 ? (total - previousTotal) / previousTotal : null;
  return {
    points,
    total,
    average: total / 7,
    changePercent,
    isNewActivity: previousTotal === 0 && total > 0,
  };
}

/** 模型活动概览跟随面积图窗口，统计范围与图表保持一致。 */
export function buildModelActivity(trend: UsageModelTrend): UsageModelActivity {
  const top = trend.series.find((entry) => !entry.isOther) ?? null;
  const activeDays = trend.totalTokens.filter((value) => value > 0).length;
  const activeModels = trend.series.filter((entry) => !entry.isOther && entry.totalTokens > 0).length;
  const total = trend.totalTokens.reduce((sum, value) => sum + value, 0);
  return {
    topModelLabel: top?.label ?? null,
    topModelTokens: top?.totalTokens ?? 0,
    activeDays,
    activeModels,
    dailyAverage: total / Math.max(trend.windowDays, 1),
  };
}

/** 前八个模型避开已占用色位；超出调色板后按稳定散列复用，避免循环找不到空位。 */
export function assignModelColorSlots(ids: readonly string[]): Map<string, number> {
  const used = new Set<number>();
  const slots = new Map<string, number>();
  for (const id of ids) {
    if (id === '__other_models__' || slots.has(id)) continue;
    let slot = stableHash(id) % 8;
    while (used.size < 8 && used.has(slot)) slot = (slot + 1) % 8;
    used.add(slot);
    slots.set(id, slot + 1);
  }
  return slots;
}

function stableHash(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** 费用提示只展示统一币种与口径。 */
export function formatCostProfile(profile: UsageCostProfile, amount: number, language: UsageLanguage = 'en-US'): string {
  if (!profile.available) return '—';
  return `${profile.currency} ${new Intl.NumberFormat(language, { maximumFractionDigits: amount > 0 && amount < 0.01 ? 4 : 2 }).format(amount)}`;
}

/** 图例/提示里使用的模型名称兜底。 */
export function modelHistoryLabel(entry: UsageProviderModelHistory): string {
  return entry.label || entry.id || '未记录模型';
}
