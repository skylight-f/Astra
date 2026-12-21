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
              costText={formatUsageCost(period.local, language)}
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

/** 「全部供应商」保守合并可比的 Token 与缓存率，不合并不同币种费用。 */
export function UsageAllProvidersOverview(props: { providers: UsageProviderAnalytics[]; language: UsageLanguage; compact?: boolean }) {
  const zh = props.language === 'zh-CN';
  const periods = periodOrder.map((id) => {
    const summaries = props.providers.map((entry) => {
      const fromPeriod = entry.local.periods?.find((period) => period.id === id);
      return fromPeriod ?? { id, local: entry.provider.overviewRanges[id].local, complete: entry.provider.overviewRanges[id].complete };
    });
    const usage = sumUsageTotals(summaries.map((entry) => entry.local));
    usage.cacheHitRate = calculateCacheHitRate(usage);
    return { id, local: usage, complete: summaries.every((entry) => entry.complete) };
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
              costText={period.local.costs?.length === 1 ? formatUsageCost(period.local, props.language) : zh ? '费用不合计' : 'Costs separate'}
              costLabel={period.local.costs?.length === 1 ? (zh ? '合计估算费用' : 'Combined estimated cost') : zh ? '不同供应商与币种费用不合计' : 'Costs are not summed across providers or currencies'}
              compact={props.compact}
              language={props.language}
            />
          );
        })}
      </div>
      <p className="astra-usage-overview-meta">
        {zh
          ? `${props.providers.length} 个供应商 · Token 与缓存率跨供应商合并，费用、币种和官方额度保持各自口径`
          : `${props.providers.length} providers · Tokens and cache rate are combined; costs, currencies and official quotas stay separate`}
      </p>
    </section>
  );
}

function OverviewPeriodCard(props: { id: PeriodId; totals: CodexLocalUsageTotals; complete: boolean; cacheUsageAvailable: boolean; costText: string; costLabel: string; language: UsageLanguage; compact?: boolean }) {
  const zh = props.language === 'zh-CN';
  const copy = periodCopy[props.id];
  const Icon = copy.icon;
  const cachedRate = props.cacheUsageAvailable ? props.totals.cacheHitRate : null;
  if (props.compact) {
    const split = usageTokenSplit(props.totals);
    const rows = [
      { segment: 'input', label: zh ? '未缓存' : 'Input', value: split.uncached },
      { segment: 'cached', label: zh ? '缓存' : 'Cached', value: split.cached, cacheRate: cachedRate ?? undefined },
      { segment: 'output', label: zh ? '输出' : 'Output', value: split.output },
    ] as Array<{ segment: string; label: string; value: number; cacheRate?: number }>;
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
            <small className="astra-usage-overview-cost" title={props.costLabel}>
              {props.costText}
            </small>
          </span>
          <span className="astra-usage-token-value">{formatTokens(props.totals.totalTokens, props.language, props.complete)}</span>
        </header>
        <div className="astra-usage-inline-split">
          <TokenSplitBar totals={props.totals} />
          <dl className="astra-usage-inline-legend">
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
        <span className="astra-usage-overview-cost" title={props.costLabel}>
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
          <i data-segment="output" style={{ inlineSize: `${(split.output / split.splitTotal) * 100}%` }} />
        </>
      ) : null}
    </div>
  );
}

function TokenSplitLegend(props: { totals: CodexLocalUsageTotals; language: UsageLanguage; complete: boolean; cachedRate: number | null }) {
  const split = usageTokenSplit(props.totals);
  const zh = props.language === 'zh-CN';
  const rows: Array<{ segment: string; label: string; value: number; cacheRate?: number }> = [
    { segment: 'input', label: zh ? '未缓存' : 'Input', value: split.uncached },
    { segment: 'cached', label: zh ? '缓存' : 'Cached', value: split.cached, cacheRate: props.cachedRate ?? undefined },
    { segment: 'output', label: zh ? '输出' : 'Output', value: split.output },
  ];
  return (
    <dl className="astra-usage-split-legend">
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
