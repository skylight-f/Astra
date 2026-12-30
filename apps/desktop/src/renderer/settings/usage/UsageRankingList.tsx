import { useMemo, useState } from 'react';
import { formatEstimatedCosts, type CodexLocalUsageGroup, type UsageProviderAnalytics, type UsageProviderProjectHistory } from '@astra/shared';
import { FolderOpenIcon as FolderOpenIcon } from '@phosphor-icons/react/dist/csr/FolderOpen';
import { ModelProviderBadge } from '../../modelProviderAppearance.js';
import { formatOutputRate, generationRate, generationRateHint } from '../../outputRate.js';
import { SettingsPagination, settingsPage, settingsPageSize } from '../SettingsPagination.js';
import { addLocalDays, formatPercent, formatShortDate, formatTokens, formatUsageCost, localDateKey, sumUsageDays, usageCostLabel, usageTokenSplit, type UsageLanguage } from './usageFormat.js';

/** 模型与项目排行共用 AgentDesk 列表结构：名称、相对条、主数值、次数值。 */
export function UsageRankingList(props: { kind: 'model' | 'project'; rows: CodexLocalUsageGroup[]; provider: UsageProviderAnalytics['provider']; language: UsageLanguage; projectHistory?: UsageProviderProjectHistory[] }) {
  const { rows: sourceRows, language, kind } = props;
  const zh = language === 'zh-CN';
  const [requestedPage, setRequestedPage] = useState(1);
  const [timeframe, setTimeframe] = useState<'recent' | 'all'>('recent');
  const hasProjectHistory = kind === 'project' && Boolean(props.projectHistory?.length);
  const projectRows = useMemo(() => {
    if (!hasProjectHistory || !props.projectHistory) return sourceRows;
    const recentStart = localDateKey(addLocalDays(new Date(), -6));
    return props.projectHistory.flatMap<CodexLocalUsageGroup>((entry) => {
      const days = timeframe === 'recent' ? entry.days.filter((day) => day.date >= recentStart) : entry.days;
      if (days.length === 0) return [];
      const totals = sumUsageDays(days);
      if (totals.totalTokens <= 0 && totals.turnCount <= 0) return [];
      return [{ id: entry.id, label: entry.label, deleted: entry.deleted, ...totals }];
    });
  }, [hasProjectHistory, props.projectHistory, sourceRows, timeframe]);
  const rows = hasProjectHistory ? projectRows : sourceRows;
  const sorted = useMemo(() => [...rows].sort((left, right) => right.totalTokens - left.totalTokens || left.label.localeCompare(right.label)), [rows]);
  const page = settingsPage(sorted.length, requestedPage);
  const maximum = sorted[0]?.totalTokens || 1;
  const totalTokens = sorted.reduce((sum, row) => sum + row.totalTokens, 0);
  const visible = sorted.slice((page - 1) * settingsPageSize, page * settingsPageSize);
  const title = kind === 'model' ? (zh ? '模型排行' : 'Model ranking') : zh ? '项目排行' : 'Project ranking';
  if (sorted.length === 0)
    return (
      <section className="astra-usage-ranking" aria-label={title}>
        {hasProjectHistory ? (
          <header className="astra-usage-ranking-header">
            <strong>{title}</strong>
            <span className="astra-usage-metric-control" role="group" aria-label={zh ? '项目排行时间范围' : 'Project ranking range'}>
              {(['recent', 'all'] as const).map((option) => (
                <button className="astra-usage-segmented-button" key={option} type="button" aria-pressed={timeframe === option} onClick={() => setTimeframe(option)}>
                  {option === 'recent' ? (zh ? '近 7 天' : '7 days') : zh ? '全部' : 'All'}
                </button>
              ))}
            </span>
          </header>
        ) : null}
        <p className="astra-usage-state">
          {zh ? (hasProjectHistory && timeframe === 'recent' ? '近 7 天暂无项目记录。' : '当前范围内暂无记录。') : hasProjectHistory && timeframe === 'recent' ? 'No project records in the last 7 days.' : 'No records in this range.'}
        </p>
      </section>
    );
  return (
    <section className="astra-usage-ranking" aria-label={title}>
      {hasProjectHistory ? (
        <header className="astra-usage-ranking-header">
          <strong>{title}</strong>
          <span className="astra-usage-metric-control" role="group" aria-label={zh ? '项目排行时间范围' : 'Project ranking range'}>
            {(['recent', 'all'] as const).map((option) => (
              <button className="astra-usage-segmented-button" key={option} type="button" aria-pressed={timeframe === option} onClick={() => setTimeframe(option)}>
                {option === 'recent' ? (zh ? '近 7 天' : '7 days') : zh ? '全部' : 'All'}
              </button>
            ))}
          </span>
        </header>
      ) : null}
      <ol className="astra-usage-ranking-list">
        {visible.map((row, index) => {
          const split = usageTokenSplit(row);
          const share = totalTokens > 0 ? row.totalTokens / totalTokens : 0;
          const rank = (page - 1) * settingsPageSize + index + 1;
          return (
            <li key={row.id} className="astra-usage-ranking-row">
              <span className="astra-usage-rank-index" aria-hidden="true">
                {rank}
              </span>
              <div className="astra-usage-rank-main">
                <div className="astra-usage-rank-title">
                  <strong title={row.label}>{row.label}</strong>
                  {kind === 'model' ? (
                    <span className="astra-usage-rank-provider">
                      <ModelProviderBadge sourceId={props.provider.sourceId} sourceName={props.provider.name} />
                      <small>{props.provider.name}</small>
                    </span>
                  ) : row.deleted ? (
                    <small>{zh ? '已删除项目' : 'Deleted project'}</small>
                  ) : null}
                </div>
                <div className="astra-usage-rank-bar" aria-hidden="true">
                  <i style={{ inlineSize: `${Math.max(2, (row.totalTokens / maximum) * 100)}%` }} />
                </div>
                <div className="astra-usage-rank-meta">
                  <span>
                    {zh ? '占比' : 'Share'} {formatPercent(share, language)}
                  </span>
                  <span>
                    {zh ? '缓存' : 'Cache'} {row.cacheHitRate === null ? '—' : formatPercent(row.cacheHitRate, language)}
                  </span>
                  <span>
                    {zh ? '输出' : 'Output'} {formatTokens(split.output, language)}
                  </span>
                  {row.priceCoverage !== null && row.priceCoverage < 1 ? (
                    <span>
                      {zh ? '计价覆盖率' : 'Price coverage'} {formatPercent(row.priceCoverage, language)}
                    </span>
                  ) : null}
                </div>
              </div>
              <div className="astra-usage-rank-value">
                <strong title={`${formatTokens(row.totalTokens, language)} Token`}>{formatTokens(row.totalTokens, language)}</strong>
                <small>{zh ? 'Token' : 'tokens'}</small>
                <span title={formatEstimatedCosts(row.costs, row.apiEquivalentUsd)}>{formatUsageCost(row, language)}</span>
                <small title={generationRateHint(language, row)}>
                  {zh ? '生成速率' : 'Generation'} {formatOutputRate(generationRate(row.generation), language)}
                </small>
              </div>
            </li>
          );
        })}
      </ol>
      <SettingsPagination label={title} total={sorted.length} page={page} onChange={setRequestedPage} language={language} />
    </section>
  );
}

/** 项目排行与项目活动概览并列，复用最新 AgentDesk 的项目看板布局。 */
export function UsageProjectBoard(props: { rows: CodexLocalUsageGroup[]; provider: UsageProviderAnalytics['provider']; language: UsageLanguage; projectHistory?: UsageProviderProjectHistory[] }) {
  return (
    <div className="astra-usage-project-board">
      <UsageRankingList kind="project" rows={props.rows} provider={props.provider} language={props.language} projectHistory={props.projectHistory} />
      {props.projectHistory?.length ? <ProjectActivityOverview projectHistory={props.projectHistory} language={props.language} /> : null}
    </div>
  );
}

function ProjectActivityOverview(props: { projectHistory: UsageProviderProjectHistory[]; language: UsageLanguage }) {
  const { language } = props;
  const zh = language === 'zh-CN';
  const recentStart = localDateKey(addLocalDays(new Date(), -6));
  const entries = useMemo(
    () =>
      props.projectHistory.flatMap((entry) => {
        const recentDays = entry.days.filter((day) => day.date >= recentStart);
        if (recentDays.length === 0) return [];
        return [
          {
            ...entry,
            totals: sumUsageDays(recentDays),
            isNew: entry.days.every((day) => day.date >= recentStart),
          },
        ];
      }),
    [props.projectHistory, recentStart],
  );
  const totalTokens = entries.reduce((sum, entry) => sum + entry.totals.totalTokens, 0);
  const share = (value: number) => (totalTokens > 0 ? value / totalTokens : 0);
  const topOneShare = share(Math.max(0, ...entries.map((entry) => entry.totals.totalTokens)));
  const topThreeShare = share(
    [...entries]
      .sort((left, right) => right.totals.totalTokens - left.totals.totalTokens)
      .slice(0, 3)
      .reduce((sum, entry) => sum + entry.totals.totalTokens, 0),
  );
  const recentActivity = [...entries].sort((left, right) => (right.lastActiveAt ?? '').localeCompare(left.lastActiveAt ?? '') || right.totals.totalTokens - left.totals.totalTokens).slice(0, 5);

  return (
    <section className="astra-usage-card astra-usage-project-activity" aria-label={zh ? '项目活动概览' : 'Project activity'}>
      <header className="astra-usage-card-header">
        <span className="astra-usage-card-title">
          <FolderOpenIcon aria-hidden="true" />
          <strong>{zh ? '项目活动概览' : 'Project activity'}</strong>
        </span>
        <span className="astra-usage-info-chip" title={zh ? '基于近 7 天本机项目活动统计。' : 'Based on local project activity in the last 7 days.'}>
          <small>{zh ? '近 7 天' : '7 days'}</small>
          <span>{entries.length}</span>
        </span>
      </header>
      {entries.length === 0 ? (
        <div className="astra-usage-chart-empty" role="status">
          <strong>{zh ? '暂无项目活动' : 'No project activity'}</strong>
          <small>{zh ? '近 7 天没有可归类的项目活动。' : 'No local project activity can be grouped in the last 7 days.'}</small>
        </div>
      ) : (
        <>
          <div className="astra-usage-project-metrics">
            <div>
              <small>{zh ? '活跃项目' : 'Active'}</small>
              <strong>{entries.length}</strong>
            </div>
            <div>
              <small>{zh ? '新增估算' : 'New est.'}</small>
              <strong>{entries.filter((entry) => entry.isNew).length}</strong>
            </div>
            <div>
              <small>{zh ? 'Top 1 占比' : 'Top 1 share'}</small>
              <strong>{formatPercent(topOneShare, language)}</strong>
            </div>
            <div>
              <small>{zh ? 'Top 3 占比' : 'Top 3 share'}</small>
              <strong>{formatPercent(topThreeShare, language)}</strong>
            </div>
          </div>
          <div className="astra-usage-project-recent">
            <small>{zh ? '最近活跃' : 'Recent activity'}</small>
            <ol>
              {recentActivity.map((entry) => (
                <li key={entry.id}>
                  <span>
                    <strong title={entry.label}>{entry.label}</strong>
                    <small>{entry.lastActiveAt ? formatShortDate(new Date(entry.lastActiveAt), language) : '—'}</small>
                  </span>
                  <b>{formatTokens(entry.totals.totalTokens, language)} Token</b>
                </li>
              ))}
            </ol>
          </div>
        </>
      )}
    </section>
  );
}

/** 全部供应商保留独立币种与口径，不把不同供应商或币种相加。 */
export function ProviderComparisonList(props: { providers: UsageProviderAnalytics[]; language: UsageLanguage; onSelect: (providerId: string) => void; filtered: boolean }) {
  const { providers, language } = props;
  const zh = language === 'zh-CN';
  const maximum = providers[0]?.local.totals.totalTokens || 1;
  if (providers.length === 0) return <p className="astra-usage-state">{zh ? '尚无可展示的用量数据。' : 'No usage data is available yet.'}</p>;
  return (
    <section className="astra-usage-provider-list" aria-label={zh ? '全部供应商' : 'All providers'}>
      <header className="astra-usage-provider-list-header">
        <strong>{zh ? '供应商用量' : 'Provider usage'}</strong>
        <small>{zh ? 'Astra 本地统计 · 按当前范围 Token 排序' : 'Astra local usage · ordered by tokens in range'}</small>
      </header>
      <ol className="astra-usage-ranking-list astra-usage-provider-rows">
        {providers.map((analytics, index) => {
          const { provider, local } = analytics;
          const totals = local.totals;
          const complete = local.complete !== false;
          return (
            <li key={provider.providerId} className="astra-usage-ranking-row astra-usage-provider-row">
              <span className="astra-usage-rank-index" aria-hidden="true">
                {index + 1}
              </span>
              <button type="button" className="astra-usage-provider-open" onClick={() => props.onSelect(provider.providerId)}>
                <span className="astra-usage-provider-main">
                  <span className="astra-usage-provider-title">
                    <ModelProviderBadge sourceId={provider.sourceId} sourceName={provider.name} />
                    <strong>{provider.name}</strong>
                  </span>
                  <small>
                    {provider.kind === 'subscription' ? (provider.planType ?? (zh ? '订阅供应商' : 'Subscription')) : 'API'}
                    {!props.filtered || !complete ? ` · ${zh ? '今日' : 'Today'} ${formatTokens(provider.overviewRanges.today.local.totalTokens, language, provider.overviewRanges.today.complete)}` : ''}
                  </small>
                  <span className="astra-usage-rank-bar" aria-hidden="true">
                    <i style={{ inlineSize: `${Math.max(2, (totals.totalTokens / maximum) * 100)}%` }} />
                  </span>
                  <span className="astra-usage-provider-meta">
                    <span>
                      {zh ? '缓存' : 'Cache'} {provider.cacheUsageAvailable && totals.cacheHitRate !== null ? formatPercent(totals.cacheHitRate, language) : '—'}
                    </span>
                    <span title={generationRateHint(language, totals)}>
                      {zh ? '生成速率' : 'Generation'} {formatOutputRate(generationRate(totals.generation), language)}
                    </span>
                    {!complete ? <span className="astra-usage-incomplete-note">{zh ? '统计不完整' : 'Incomplete usage'}</span> : null}
                  </span>
                </span>
                <span className="astra-usage-rank-value">
                  <strong>{formatTokens(totals.totalTokens, language, complete)}</strong>
                  <small>Token</small>
                  <span title={formatEstimatedCosts(totals.costs, totals.apiEquivalentUsd)}>{formatUsageCost(totals, language)}</span>
                  <small>{usageCostLabel(provider, language)}</small>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      <p className="astra-usage-note">{zh ? '费用按公开单价估算，非实际账单。不同供应商与币种不合计。' : 'Costs are estimated from public rates, not actual bills. Providers and currencies are never added together.'}</p>
    </section>
  );
}

/** 会话明细保留精确拆分，避免把会话级信息压成只看排行。 */
export function UsageConversationTable(props: { rows: CodexLocalUsageGroup[]; language: UsageLanguage }) {
  const { rows: sourceRows, language } = props;
  const zh = language === 'zh-CN';
  const [requestedPage, setRequestedPage] = useState(1);
  const sorted = useMemo(() => [...sourceRows].sort((left, right) => right.totalTokens - left.totalTokens || left.label.localeCompare(right.label)), [sourceRows]);
  const page = settingsPage(sorted.length, requestedPage);
  if (sorted.length === 0) return <p className="astra-usage-state">{zh ? '当前范围内暂无会话记录。' : 'No conversations in this range.'}</p>;
  const visible = sorted.slice((page - 1) * settingsPageSize, page * settingsPageSize);
  return (
    <section className="astra-usage-conversation-table" aria-label={zh ? '会话明细' : 'Conversations'}>
      <div className="astra-usage-table-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">{zh ? '会话' : 'Conversation'}</th>
              <th scope="col">{zh ? '未缓存' : 'Uncached'}</th>
              <th scope="col">{zh ? '缓存' : 'Cached'}</th>
              <th scope="col">{zh ? '输出' : 'Output'}</th>
              <th scope="col">{zh ? '总消耗' : 'Total'}</th>
              <th scope="col">{zh ? '费用' : 'Cost'}</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => {
              const split = usageTokenSplit(row);
              return (
                <tr key={row.id}>
                  <th scope="row">
                    <span title={row.label}>{row.label}</span>
                    {row.deleted ? <small>{zh ? '已删除会话' : 'Deleted conversation'}</small> : null}
                  </th>
                  <td>{formatTokens(split.uncached, 'en-US')}</td>
                  <td>{formatTokens(split.cached, 'en-US')}</td>
                  <td>{formatTokens(split.output, 'en-US')}</td>
                  <td>
                    <strong>{formatTokens(row.totalTokens, 'en-US')}</strong>
                  </td>
                  <td title={formatEstimatedCosts(row.costs, row.apiEquivalentUsd)}>
                    <strong>{formatUsageCost(row, language)}</strong>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <SettingsPagination label={zh ? '会话明细' : 'Conversations'} total={sorted.length} page={page} onChange={setRequestedPage} language={language} />
    </section>
  );
}
