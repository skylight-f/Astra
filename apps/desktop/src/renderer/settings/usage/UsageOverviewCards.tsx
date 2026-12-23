import { calculateCacheHitRate, type CodexLocalUsageTotals, type UsageProviderAnalytics } from '@astra/shared';
import { CalendarIcon as Calendar } from '@phosphor-icons/react/dist/csr/Calendar';
import { StackIcon as Stack } from '@phosphor-icons/react/dist/csr/Stack';
import { SunIcon as Sun } from '@phosphor-icons/react/dist/csr/Sun';
import { formatPercent, formatTokens, formatUsageCost, sumUsageTotals, usageCostLabel, usageTokenSplit, type UsageLanguage } from './usageFormat.js';

const periodOrder = ['today', '7d', 'all'] as const;
type PeriodId = (typeof periodOrder)[number];

const periodCopy: Record<PeriodId, { zh: string; en: string; icon: typeof Sun }> = {
  today: { zh: '今日', en: 'Today', icon: Sun },
  '7d': { zh: '近 7 日', en: 'Last 7 days', icon: Calendar },
  all: { zh: '累计', en: 'Lifetime', icon: Stack },
};

/** 周期概览卡只应用项目与模型筛选，不随详情时间范围变化。 */
export function UsageOverviewCards(props: { analytics: UsageProviderAnalytics; language: UsageLanguage }) {
  const { analytics, language } = props;
  const zh = language === 'zh-CN';
  const local = analytics.local;
  /** 旧后台没有 periods 时退回供应商快捷范围，保持页面仍可展示。 */
  const periods =
    local.periods ??
    periodOrder.map((id) => ({
      id,
      local: analytics.provider.overviewRanges[id].local,
      complete: analytics.provider.overviewRanges[id].complete,
    }));
  const currentTotals = local.totals;
  return (
    <section className="astra-usage-overview" aria-label={zh ? '周期用量概览' : 'Period usage overview'}>
      <div className="astra-usage-overview-grid">
        {periodOrder.map((id) => {
          const period = periods.find((entry) => entry.id === id);
          if (!period) return null;
          return (
            <OverviewPeriodCard
              key={id}
              id={id}
              totals={period.local}
              complete={period.complete}
              cacheUsageAvailable={analytics.provider.cacheUsageAvailable}
              costText={knownEstimate(period.local, period.complete, language)}
              costLabel={usageCostLabel(analytics.provider, language)}
              language={language}
            />
          );
        })}
      </div>
      <p className="astra-usage-overview-meta">
        {zh
          ? `${currentTotals.turnCount} 轮 · ${currentTotals.conversationCount} 个会话${currentTotals.priceCoverage !== null ? ` · 计价覆盖率 ${formatPercent(currentTotals.priceCoverage, language)}` : ''}`
          : `${currentTotals.turnCount} turns · ${currentTotals.conversationCount} conversations${currentTotals.priceCoverage !== null ? ` · Price coverage ${formatPercent(currentTotals.priceCoverage, language)}` : ''}`}
        {local.complete === false ? (zh ? ' · 当前范围统计不完整' : ' · Current range incomplete') : ''}
      </p>
    </section>
  );
}

function knownEstimate(totals: CodexLocalUsageTotals, complete: boolean, language: UsageLanguage): string {
  const amount = formatUsageCost(totals, language);
  const hasAmount = Boolean(totals.costs?.length || (totals.costs === undefined && totals.apiEquivalentUsd !== null));
  return hasAmount && (!complete || (totals.priceCoverage !== null && totals.priceCoverage < 1)) ? `≥ ${amount}` : amount;
}

/** 「全部供应商」保守合并可比的 Token 与缓存率，不合并不同币种费用。 */
export function UsageAllProvidersOverview(props: { providers: UsageProviderAnalytics[]; language: UsageLanguage; compact?: boolean }) {
  const zh = props.language === 'zh-CN';
  const periods = periodOrder.map((id) => {
    const summaries = props.providers.map((entry) => {
      const fromPeriod = entry.local.periods?.find((period) => period.id === id);
      const period = fromPeriod ?? { id, local: entry.provider.overviewRanges[id].local, complete: entry.provider.overviewRanges[id].complete };
      const costs = period.local.costs ?? (period.local.apiEquivalentUsd === null ? [] : [{ currency: 'USD', amount: period.local.apiEquivalentUsd }]);
      return { ...period, local: { ...period.local, costs }, cacheKnown: entry.provider.cacheUsageAvailable };
    });
    const usage = sumUsageTotals(summaries.map((entry) => entry.local));
    usage.cacheHitRate = calculateCacheHitRate(sumUsageTotals(summaries.filter((entry) => entry.cacheKnown).map((entry) => entry.local)));
    const complete = summaries.every((entry) => entry.complete);
    const costComparable = complete && usage.costs?.length === 1 && summaries.every(({ local }) => !local.turnCount || (local.costs.length > 0 && (local.priceCoverage === null || local.priceCoverage >= 1)));
    return { id, local: usage, complete, costComparable };
  });
  const cacheUsageAvailable = props.providers.some((entry) => entry.provider.cacheUsageAvailable);
  return (
    <section className="astra-usage-overview astra-usage-all-overview" aria-label={zh ? '全部供应商周期概览' : 'All providers period overview'}>
      <div className="astra-usage-overview-grid">
        {periodOrder.map((id) => {
          const period = periods.find((entry) => entry.id === id);
          if (!period) return null;
          return (
            <OverviewPeriodCard
              key={id}
              id={id}
              totals={period.local}
              complete={period.complete}
              cacheUsageAvailable={cacheUsageAvailable}
              costText={period.costComparable ? formatUsageCost(period.local, props.language) : zh ? '费用不合计' : 'Costs separate'}
              costLabel={period.costComparable ? (zh ? '合计估算费用' : 'Combined estimated cost') : zh ? '异币或计价缺失时不合计费用' : 'Costs are not summed across currencies or with missing pricing'}
              compact={props.compact}
              language={props.language}
            />
          );
        })}
      </div>
      <p className="astra-usage-overview-meta">
        {zh
          ? `${props.providers.length} 个供应商 · Token 来自 Astra 本机账本 · 缓存率仅计有缓存统计的供应商 · 官方额度独立`
          : `${props.providers.length} providers · Astra-local tokens · Cache rate covers reporting providers only · Official quotas are separate`}
      </p>
    </section>
  );
}

function OverviewPeriodCard(props: { id: PeriodId; totals: CodexLocalUsageTotals; complete: boolean; cacheUsageAvailable: boolean; costText: string; costLabel: string; language: UsageLanguage; compact?: boolean }) {
  const zh = props.language === 'zh-CN';
  const copy = periodCopy[props.id];
  const Icon = copy.icon;
  const cachedRate = props.cacheUsageAvailable ? props.totals.cacheHitRate : null;
  const costTitle = `${props.costLabel} · ${props.costText}`;
  if (props.compact) {
    return (
      <article className="astra-usage-overview-card is-compact" aria-label={zh ? copy.zh : copy.en}>
        <header>
          <span className="astra-usage-compact-heading">
            <span className="astra-usage-overview-title">
              <span className="astra-usage-icon-box" aria-hidden="true">
                <Icon size={12} weight="bold" />
              </span>
              <strong>{zh ? copy.zh : copy.en}</strong>
            </span>
            <small className="astra-usage-overview-cost" title={costTitle}>
              {props.costText}
            </small>
          </span>
          <span className="astra-usage-token-value">{formatTokens(props.totals.totalTokens, props.language, props.complete)}</span>
        </header>
        <div className="astra-usage-inline-split">
          <TokenSplitBar totals={props.totals} />
          <TokenSplitLegend compact totals={props.totals} language={props.language} complete={props.complete} cachedRate={cachedRate} />
        </div>
        {!props.complete ? <small className="astra-usage-incomplete-note">{zh ? '本周期统计不完整' : 'Incomplete usage in this period'}</small> : null}
      </article>
    );
  }
  return (
    <article className="astra-usage-overview-card" aria-label={zh ? copy.zh : copy.en}>
      <header>
        <span className="astra-usage-overview-title">
          <span className="astra-usage-icon-box" aria-hidden="true">
            <Icon size={12} weight="bold" />
          </span>
          <strong>{zh ? copy.zh : copy.en}</strong>
        </span>
        <span className="astra-usage-overview-cost" title={costTitle}>
          {props.costText}
        </span>
      </header>
      <div className="astra-usage-overview-primary">
        <span className="astra-usage-token-value">{formatTokens(props.totals.totalTokens, props.language, props.complete)}</span>
        {cachedRate !== null ? <CacheHitBadge rate={cachedRate} language={props.language} /> : null}
      </div>
      <TokenSplitBar totals={props.totals} />
      <TokenSplitLegend totals={props.totals} language={props.language} complete={props.complete} cachedRate={cachedRate} />
      {!props.complete ? <small className="astra-usage-incomplete-note">{zh ? '本周期统计不完整' : 'Incomplete usage in this period'}</small> : null}
    </article>
  );
}

function CacheHitBadge(props: { rate: number; language: UsageLanguage }) {
  const zh = props.language === 'zh-CN';
  const tone = props.rate >= 0.85 ? 'good' : props.rate >= 0.6 ? 'warn' : 'low';
  const label = `${zh ? '缓存命中率' : 'Cache hit rate'} ${formatPercent(props.rate, props.language)}`;
  return (
    <span className="astra-usage-cache-badge" data-tone={tone} title={zh ? '缓存命中率 = 缓存输入 / 输入总量' : 'Cache hit rate = cached input / total input'} aria-label={label}>
      {formatPercent(props.rate, props.language)}
    </span>
  );
}

/** 卡片内的缓存命中胶囊沿用最新 AgentDesk 的 75% / 55% 分档。 */
function TokenCacheHitPill(props: { rate: number; language: UsageLanguage }) {
  const zh = props.language === 'zh-CN';
  const clamped = Math.min(1, Math.max(0, props.rate));
  const tone = clamped < 0.55 ? 'low' : clamped < 0.75 ? 'warn' : 'good';
  const text = clamped > 0 && clamped < 0.005 ? '<1%' : `${Math.round(clamped * 100)}%`;
  return (
    <span className="astra-usage-cache-pill" data-tone={tone} title={zh ? '缓存命中率 = 缓存输入 / 输入总量' : 'Cache hit rate = cached input / total input'}>
      {text}
    </span>
  );
}

function TokenSplitBar(props: { totals: CodexLocalUsageTotals }) {
  const split = usageTokenSplit(props.totals);
  return (
    <div className="astra-usage-split-bar" aria-hidden="true" role="presentation">
      {split.splitTotal > 0 ? (
        <>
          <i data-segment="input" style={{ inlineSize: `${(split.uncached / split.splitTotal) * 100}%` }} />
          <i data-segment="cached" style={{ inlineSize: `${(split.cached / split.splitTotal) * 100}%` }} />
          {split.write > 0 ? <i data-segment="write" style={{ inlineSize: `${(split.write / split.splitTotal) * 100}%` }} /> : null}
          <i data-segment="output" style={{ inlineSize: `${(split.output / split.splitTotal) * 100}%` }} />
        </>
      ) : null}
    </div>
  );
}

function TokenSplitLegend(props: { totals: CodexLocalUsageTotals; language: UsageLanguage; complete: boolean; cachedRate: number | null; compact?: boolean }) {
  const split = usageTokenSplit(props.totals);
  const zh = props.language === 'zh-CN';
  const rows: Array<{ segment: string; label: string; value: number; cacheRate?: number }> = [
    { segment: 'input', label: zh ? '未缓存' : 'Input', value: split.uncached },
    { segment: 'cached', label: zh ? '缓存读' : 'Cache read', value: split.cached, cacheRate: props.cachedRate ?? undefined },
    ...(split.write > 0 ? [{ segment: 'write', label: zh ? '缓存写' : 'Cache write', value: split.write }] : []),
    { segment: 'output', label: zh ? '输出' : 'Output', value: split.output },
  ];
  return (
    <dl className={props.compact ? 'astra-usage-inline-legend' : 'astra-usage-split-legend'}>
      {rows.map((row) => (
        <div key={row.segment}>
          <dt>
            <i data-segment={row.segment} aria-hidden="true" />
            {row.label}
            {row.cacheRate !== undefined ? <TokenCacheHitPill rate={row.cacheRate} language={props.language} /> : null}
          </dt>
          <dd>{formatTokens(row.value, props.language, props.complete)}</dd>
        </div>
      ))}
    </dl>
  );
}
