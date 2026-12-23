import { useMemo, useState } from 'react';
import type { CodexLocalUsageDay, CodexLocalUsageGroup, CodexOfficialRateWindow, UsageProviderAnalytics, UsageProviderHistory, UsageProviderProjectHistory, UsageProviderSummary } from '@astra/shared';
import { ChartBarIcon as ChartBar } from '@phosphor-icons/react/dist/csr/ChartBar';
import { ChartLineUpIcon as ChartLineUp } from '@phosphor-icons/react/dist/csr/ChartLineUp';
import { CompassIcon as Compass } from '@phosphor-icons/react/dist/csr/Compass';
import { FolderOpenIcon as FolderOpen } from '@phosphor-icons/react/dist/csr/FolderOpen';
import { GaugeIcon as Gauge } from '@phosphor-icons/react/dist/csr/Gauge';
import { ListChecksIcon as ListChecks } from '@phosphor-icons/react/dist/csr/ListChecks';
import { PuzzlePieceIcon as PuzzlePiece } from '@phosphor-icons/react/dist/csr/PuzzlePiece';
import { addLocalDays, formatPercent, formatReset, formatTokens, formatUsageCost, formatWindow, indexUsageDays, localDateKey, sumUsageTotals, type UsageLanguage } from './usageFormat.js';
import { UsageAllProvidersOverview } from './UsageOverviewCards.js';
import { UsageDashboardTabs, type UsageDashboardTab } from './UsageDashboardTabs.js';
import { mergeInferenceData, UsageInferencePerformancePanel, UsageInferencePulse } from './UsageInference.js';
import { UsageLeadershipCard, UsageLeadershipPanel } from './UsageLeadership.js';
import { UsageModelUsagePanel } from './UsageModelUsagePanel.js';
import { ProviderQuotaRingCard } from './UsageQuotaRingCard.js';
import { UsageProjectBoard } from './UsageRankingList.js';
import { UsageSkillToolPanel } from './UsageSkillToolPanel.js';
import { UsageTodayTasksPanel, type UsageTaskClient } from './UsageTodayTasks.js';
import { UsageTrendPanel } from './UsageTrendPanel.js';
import { formatCostProfile, resolveCostProfile } from './usageChartModel.js';
import './allProvidersTrendPanel.css';

/** AgentDesk 的「全部」视图：顶部指挥半径 + 配额环 + 合并 Token 卡，下方完整仪表盘页签。 */
export function AllProvidersUsageView(props: {
  providers: UsageProviderAnalytics[];
  language: UsageLanguage;
  onSelectProvider: (providerId: string) => void;
  taskClient?: UsageTaskClient | null;
  projects?: Array<{ id: string; name: string }>;
}) {
  const { providers, language } = props;
  const zh = language === 'zh-CN';
  const merged = useMemo(() => buildAllProvidersHistory(providers, zh), [providers, zh]);
  const inferenceData = useMemo(() => mergeInferenceData(providers, merged.lifetimeModels), [providers, merged.lifetimeModels]);
  const first = providers[0];
  if (!first) return null;
  const sourceLabel = zh ? 'Astra 本机账本' : 'Astra local ledger';
  const tabs: UsageDashboardTab[] = [
    {
      id: 'tasks',
      label: zh ? '项目任务' : 'Project tasks',
      icon: ListChecks,
      summary: zh ? '项目任务' : 'Project tasks',
      content: <UsageTodayTasksPanel taskClient={props.taskClient} projects={props.projects} language={language} />,
    },
    {
      id: 'leadership',
      label: zh ? 'AI 领导力' : 'AI leadership',
      icon: Compass,
      summary: zh ? '近 28 天' : 'Last 28 days',
      content: <UsageLeadershipPanel history={merged.modelHistory} language={language} />,
    },
    {
      id: 'trend',
      label: zh ? '用量趋势' : 'Usage trend',
      icon: ChartLineUp,
      summary: zh ? `${merged.activeDays} 活跃日 · ${merged.modelCount} 个模型` : `${merged.activeDays} active days · ${merged.modelCount} models`,
      content: (
        <UsageTrendPanel
          analytics={first}
          language={language}
          historyOverride={merged.modelHistory}
          alternateHistory={merged.providerHistory}
          incompleteDates={merged.incompleteDates}
          heatmapBreakdown={merged.breakdown}
          heatmapTitle={zh ? '最近半年用量' : 'Last 6 months'}
          heatmapSourceLabel={sourceLabel}
          heatmapSourceTitle={
            zh
              ? '仅汇总当前可见供应商在 Astra 本机账本中的 Token，不包含供应商账户或其他应用用量。热力图悬浮显示各供应商贡献。'
              : 'Tokens recorded in the Astra local ledger for visible providers only, excluding account usage or other apps. Hover for provider contributions.'
          }
          chartSourceLabel={sourceLabel}
        />
      ),
    },
    {
      id: 'models',
      label: zh ? '模型用量' : 'Model usage',
      icon: ChartBar,
      summary: zh ? `${merged.modelCount} 个模型` : `${merged.modelCount} models`,
      content: <UsageModelUsagePanel history={merged.modelHistory} lifetimeGroups={merged.lifetimeModels} last24h={merged.last24h} providerName={zh ? '全部供应商' : 'All providers'} language={language} />,
    },
    {
      id: 'inference',
      label: zh ? '推理性能' : 'Inference',
      icon: Gauge,
      summary: zh ? `${inferenceData.periods.today.length} 个组合` : `${inferenceData.periods.today.length} combinations`,
      content: <UsageInferencePerformancePanel data={inferenceData} language={language} />,
    },
    {
      id: 'projects',
      label: zh ? '项目排行' : 'Projects',
      icon: FolderOpen,
      summary: zh ? `${merged.projectHistory.length} 个项目` : `${merged.projectHistory.length} projects`,
      content: <UsageProjectBoard rows={[]} provider={first.provider} projectHistory={merged.projectHistory} language={language} />,
    },
    {
      id: 'skills',
      label: zh ? 'Skill' : 'Skills',
      icon: PuzzlePiece,
      summary: zh ? '暂未采集' : 'Not tracked',
      content: <UsageSkillToolPanel language={language} />,
    },
  ];
  const headerExtra = (
    <span className="astra-usage-mtd-chip astra-all-mtd" title={merged.month.detail(language)}>
      {zh ? '本月' : 'MTD'} {formatTokens(merged.month.tokens, language, merged.month.complete)} Token
      {merged.month.costText(language) ? (
        <small>
          {' '}
          · {zh ? '估算' : 'Est.'} {merged.month.costText(language)}
        </small>
      ) : null}
    </span>
  );

  return (
    <div className="astra-usage-all-view">
      <section className="astra-usage-all-overview-band" aria-label={zh ? '全部供应商概览' : 'All providers overview'}>
        <UsageLeadershipCard history={merged.modelHistory} language={language} />
        <div className="astra-usage-all-overview-right">
          <AllProvidersQuotaRings providers={providers} language={language} onSelectProvider={props.onSelectProvider} />
          <UsageAllProvidersOverview providers={providers} language={language} compact />
          <ProviderContributionBreakdown providers={providers} language={language} onSelectProvider={props.onSelectProvider} />
        </div>
      </section>
      <UsageInferencePulse data={inferenceData} history={merged.modelHistory} language={language} />
      <UsageDashboardTabs tabs={tabs} language={language} defaultTab="tasks" headerExtra={headerExtra} />
    </div>
  );
}

function buildAllProvidersHistory(providers: UsageProviderAnalytics[], zh: boolean) {
  const allDaysIndex = indexUsageDays(providers.flatMap((provider) => provider.local.history?.days ?? provider.local.daily));
  const allDays = [...allDaysIndex.values()].sort((left, right) => left.date.localeCompare(right.date));
  const modelGroups = new Map<string, CodexLocalUsageDay[]>();
  const lifetimeModelGroups = new Map<string, CodexLocalUsageGroup[]>();
  for (const provider of providers) {
    for (const model of provider.local.history?.byModel ?? []) {
      const label = model.label || model.id || (zh ? '未记录模型' : 'Unrecorded model');
      const bucket = modelGroups.get(label) ?? [];
      bucket.push(...model.days);
      modelGroups.set(label, bucket);
    }
    for (const model of provider.local.byModel) {
      const label = model.label || model.id || (zh ? '未记录模型' : 'Unrecorded model');
      const bucket = lifetimeModelGroups.get(label) ?? [];
      bucket.push(model);
      lifetimeModelGroups.set(label, bucket);
    }
  }
  const mergedModels = [...modelGroups].map(([label, days]) => ({
    id: label,
    label,
    days: [...indexUsageDays(days).values()].sort((left, right) => left.date.localeCompare(right.date)),
  }));
  const lifetimeModels = [...lifetimeModelGroups].map(([label, groups]) => ({
    id: label,
    label,
    deleted: false,
    ...sumUsageTotals(groups),
  }));
  const rollingByModel = new Map<string, CodexLocalUsageGroup[]>();
  const rollingSources = providers.flatMap((provider) => (provider.local.last24h ? [provider.local.last24h] : []));
  for (const source of rollingSources) {
    for (const model of source.byModel) {
      const label = model.label || model.id || (zh ? '未记录模型' : 'Unrecorded model');
      const rows = rollingByModel.get(label) ?? [];
      rows.push(model);
      rollingByModel.set(label, rows);
    }
  }
  const last24h =
    rollingSources.length > 0 && rollingSources.length === providers.length
      ? {
          complete: rollingSources.every((source) => source.complete),
          byModel: [...rollingByModel].map(([label, rows]) => ({ ...(rows.length === 1 ? rows[0] : sumUsageTotals(rows)), id: label, label, deleted: false })),
        }
      : undefined;
  const providerHistory: UsageProviderHistory = {
    days: allDays,
    byModel: providers.map((provider) => ({
      id: provider.provider.providerId,
      label: provider.provider.name,
      days: provider.local.history?.days ?? provider.local.daily,
    })),
  };
  const today = new Date();
  const oldestDate = localDateKey(addLocalDays(today, -179));
  const todayKey = localDateKey(today);
  const incomplete = new Set(providers.flatMap((provider) => [...(provider.local.incompleteDates ?? []), ...(provider.provider.incompleteLocalDates ?? [])]));
  for (const provider of providers) {
    // 旧后端的日汇总可能只覆盖选中范围；覆盖不到的日期不能画成已知零值。
    if (!provider.local.history && provider.range !== 'all') {
      const boundary = localDateKey(addLocalDays(today, -Number.parseInt(provider.range, 10) + 1));
      for (let day = oldestDate; day < boundary; day = localDateKey(addLocalDays(new Date(`${day}T00:00:00`), 1))) incomplete.add(day);
    }
  }
  const incompleteDates = [...incomplete];
  const providerTokensByDay = new Map<string, Array<{ label: string; tokens: number }>>();
  for (const provider of providers) {
    for (const day of provider.local.history?.days ?? provider.local.daily) {
      if (day.totalTokens <= 0) continue;
      const rows = providerTokensByDay.get(day.date) ?? [];
      rows.push({ label: provider.provider.name, tokens: day.totalTokens });
      providerTokensByDay.set(day.date, rows);
    }
  }
  const projects = new Map<string, UsageProviderProjectHistory>();
  for (const provider of providers) {
    for (const project of provider.local.history?.byProject ?? []) {
      const existing = projects.get(project.id);
      if (!existing) {
        projects.set(project.id, { ...project, days: [...project.days] });
        continue;
      }
      existing.days.push(...project.days);
      existing.deleted = existing.deleted && project.deleted;
      if (project.lastActiveAt && (!existing.lastActiveAt || project.lastActiveAt > existing.lastActiveAt)) {
        existing.lastActiveAt = project.lastActiveAt;
      }
    }
  }
  const projectHistory = [...projects.values()].map((project) => ({
    ...project,
    days: [...indexUsageDays(project.days).values()].sort((left, right) => left.date.localeCompare(right.date)),
  }));
  const monthStart = localDateKey(new Date(today.getFullYear(), today.getMonth(), 1));
  const month = buildMonthSummary(providers, monthStart, todayKey);
  const activeDays = allDays.filter((day) => day.totalTokens > 0).length;
  return {
    modelHistory: { days: allDays, byModel: mergedModels } satisfies UsageProviderHistory,
    lifetimeModels,
    last24h,
    providerHistory,
    projectHistory,
    incompleteDates,
    breakdown: (dateKey: string) => [...(providerTokensByDay.get(dateKey) ?? [])].sort((left, right) => right.tokens - left.tokens),
    month,
    activeDays,
    modelCount: mergedModels.length,
  };
}

/** 同币种、各供应商的计价记录均有依据时才合计自然月估算。 */
function buildMonthSummary(providers: UsageProviderAnalytics[], start: string, end: string) {
  const rows = providers.map((entry) => {
    const days = (entry.local.history?.days ?? entry.local.daily).filter((day) => day.date >= start && day.date <= end);
    const profile = resolveCostProfile(days);
    const tokens = days.reduce((sum, day) => sum + day.totalTokens, 0);
    const missingDates = [...(entry.local.incompleteDates ?? []), ...(entry.provider.incompleteLocalDates ?? [])];
    const coversMonth = Boolean(entry.local.history) || entry.range === 'all' || localDateKey(addLocalDays(new Date(`${end}T00:00:00`), -Number.parseInt(entry.range, 10) + 1)) <= start;
    const complete = coversMonth && !missingDates.some((day) => day >= start && day <= end) && (entry.local.complete !== false || missingDates.length > 0);
    const cost = profile.available
      ? {
          profile,
          amount: days.reduce((sum, day) => sum + profile.value(day), 0),
          complete: days.every((day) => day.totalTokens <= 0 || day.priceCoverage === 1),
        }
      : null;
    return { name: entry.provider.name, tokens, complete, cost };
  });
  const complete = rows.every((row) => row.complete);
  const activeRows = rows.filter((row) => row.tokens > 0);
  const firstCost = activeRows[0]?.cost;
  const aggregateCost =
    complete && firstCost && activeRows.every((row) => row.cost?.complete && row.cost.profile.currency === firstCost.profile.currency)
      ? { profile: firstCost.profile, amount: activeRows.reduce((sum, row) => sum + (row.cost?.amount ?? 0), 0) }
      : null;
  return {
    complete,
    tokens: rows.reduce((sum, row) => sum + row.tokens, 0),
    costText: (language: UsageLanguage) => (aggregateCost ? formatCostProfile(aggregateCost.profile, aggregateCost.amount, language) : null),
    detail: (language: UsageLanguage) => {
      const zh = language === 'zh-CN';
      return [
        zh ? '自然月 · Astra 本机账本，Token 与已计价估算，不代表实际账单。' : 'Calendar month · Astra local ledger, tokens and priced estimates; not an actual bill.',
        ...(aggregateCost ? [] : [zh ? '缺价、不同币种或采集未完成时不合计费用。' : 'Costs are not combined when pricing, currencies or coverage differ.']),
        ...rows.map(
          (row) =>
            `${row.name}: ${formatTokens(row.tokens, language, row.complete)} Token${row.cost ? ` · ${formatCostProfile(row.cost.profile, row.cost.amount, language)}${row.cost.complete && row.complete ? '' : zh ? '（已计价部分）' : ' (priced portion)'}` : ''}`,
        ),
      ].join('\n');
    },
  };
}

const contributionPeriods = ['today', '7d', 'all'] as const;
type ContributionPeriod = (typeof contributionPeriods)[number];

function ProviderContributionBreakdown(props: { providers: UsageProviderAnalytics[]; language: UsageLanguage; onSelectProvider: (providerId: string) => void }) {
  const zh = props.language === 'zh-CN';
  const [period, setPeriod] = useState<ContributionPeriod>('today');
  const labels = { today: zh ? '今日' : 'Today', '7d': zh ? '近 7 日' : 'Last 7 days', all: zh ? '累计' : 'Lifetime' };
  const rows = props.providers
    .map((entry) => {
      const summary = entry.local.periods?.find((item) => item.id === period) ?? entry.provider.overviewRanges[period];
      return { provider: entry.provider, totals: summary.local, complete: summary.complete };
    })
    .sort((left, right) => right.totals.totalTokens - left.totals.totalTokens);
  const total = rows.reduce((sum, row) => sum + row.totals.totalTokens, 0);
  const complete = rows.every((row) => row.complete);
  return (
    <details className="astra-all-contributions">
      <summary>
        <strong>{zh ? '供应商贡献' : 'Provider breakdown'}</strong>
        <small>{zh ? '按周期查看本机 Token、占比与原币估算' : 'Local tokens, shares and original-currency estimates by period'}</small>
      </summary>
      <div className="astra-all-contribution-content">
        <div className="astra-usage-metric-control" role="group" aria-label={zh ? '贡献周期' : 'Contribution period'}>
          {contributionPeriods.map((id) => (
            <button key={id} type="button" className="astra-usage-segmented-button" aria-pressed={period === id} onClick={() => setPeriod(id)}>
              {labels[id]}
            </button>
          ))}
        </div>
        <div className="astra-all-contribution-list">
          {rows.map(({ provider, totals, complete: rowComplete }) => {
            const share = total > 0 && rowComplete && complete ? totals.totalTokens / total : null;
            const cost = formatUsageCost(totals, props.language);
            const pricedPortion = totals.priceCoverage !== null && totals.priceCoverage < 1;
            return (
              <button
                key={provider.providerId}
                type="button"
                className="astra-all-contribution-row"
                onClick={() => props.onSelectProvider(provider.providerId)}
                aria-label={`${provider.name} · ${formatTokens(totals.totalTokens, props.language, rowComplete)} Token · ${cost}`}
              >
                <strong title={provider.name}>{provider.name}</strong>
                <span className="astra-all-contribution-meter" aria-hidden="true">
                  {share !== null ? <i style={{ inlineSize: `${Math.max(0, Math.min(100, share * 100))}%` }} /> : null}
                </span>
                <span>
                  {formatTokens(totals.totalTokens, props.language, rowComplete)} <small>{share === null ? '—' : formatPercent(share, props.language)}</small>
                </span>
                <span className="astra-all-contribution-cost" title={zh ? '本机估算，非实际账单' : 'Local estimate, not an actual bill'}>
                  {cost}
                  {pricedPortion ? (
                    <small>
                      {' '}
                      · {zh ? '计价' : 'Priced'} {formatPercent(totals.priceCoverage, props.language)}
                    </small>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
        {!complete ? <small className="astra-all-contribution-note">{zh ? '部分用量尚不完整，占比暂不可用。' : 'Some usage is incomplete; shares are unavailable.'}</small> : null}
      </div>
    </details>
  );
}

/** 独立额度快照只比较真实、仍有效的时间窗，不推断缺失或无限额度。 */
function liveRateWindows(provider: UsageProviderSummary, epochSeconds: number): CodexOfficialRateWindow[] {
  if (provider.stale || provider.officialState !== 'available') return [];
  return (provider.rateLimitWindows ?? []).filter((window) => Number.isFinite(window.remainingPercent) && window.remainingPercent >= 0 && window.remainingPercent <= 100 && (window.resetsAt === null || window.resetsAt > epochSeconds));
}

function quotaStatus(provider: UsageProviderSummary, windows: CodexOfficialRateWindow[], language: UsageLanguage): string {
  const zh = language === 'zh-CN';
  if (windows.length) return `${zh ? '最低' : 'Lowest'} ${formatPercent(Math.min(...windows.map((window) => window.remainingPercent)) / 100, language)}`;
  if (provider.stale || (provider.rateLimitWindows?.length ?? 0) > 0) return zh ? '额度快照旧' : 'Old quota snapshot';
  if (provider.officialState === 'signed_out') return zh ? '未登录' : 'Signed out';
  if (provider.kiloAccount?.pass) return zh ? 'Pass 独立额度' : 'Separate Pass quota';
  return zh ? '无时间窗数据' : 'No window data';
}

function AllProvidersQuotaRings(props: { providers: UsageProviderAnalytics[]; language: UsageLanguage; onSelectProvider: (providerId: string) => void }) {
  const zh = props.language === 'zh-CN';
  const now = Date.now() / 1000;
  const rows = props.providers.map(({ provider }) => ({ provider, windows: liveRateWindows(provider, now) }));
  const liveCount = rows.filter((row) => row.windows.length > 0).length;
  const bottleneck = rows.flatMap(({ provider, windows }) => windows.map((window) => ({ provider, window }))).sort((left, right) => left.window.remainingPercent - right.window.remainingPercent)[0];
  // AgentDesk 固定三个 Runtime 卡；Astra 允许更多供应商，保留 3 张详细卡并提供其余独立入口。
  const ordered = [...rows].sort((left, right) => Number(right.windows.length > 0) - Number(left.windows.length > 0) || Number(right.provider.kind === 'subscription') - Number(left.provider.kind === 'subscription'));
  const cards = ordered.slice(0, 3);
  const extra = ordered.slice(3);
  if (cards.length === 0) return null;
  return (
    <div className="astra-all-quota">
      <div className="astra-all-quota-heading" aria-label={zh ? '官方额度时间窗' : 'Official quota windows'}>
        <strong>{zh ? '独立官方额度' : 'Independent official quotas'}</strong>
        <small title={zh ? '仅统计有有效时间窗的独立供应商，不合并官方额度或推断无限额度。' : 'Only providers with valid quota windows count; quotas are not summed or inferred.'}>
          {liveCount}/{rows.length} {zh ? '有效时间窗' : 'with live windows'}
        </small>
        {bottleneck ? (
          <button
            type="button"
            className="astra-all-bottleneck"
            onClick={() => props.onSelectProvider(bottleneck.provider.providerId)}
            title={`${bottleneck.provider.name} · ${formatWindow(bottleneck.window.windowDurationMins, props.language)}${bottleneck.window.resetsAt ? ` · ${formatReset(bottleneck.window.resetsAt, props.language)}` : ''}`}
          >
            {zh ? '最低剩余' : 'Lowest remaining'} <strong>{formatPercent(bottleneck.window.remainingPercent / 100, props.language)}</strong> · {bottleneck.provider.name}
          </button>
        ) : (
          <small>{zh ? '暂无可比较时间窗' : 'No comparable windows'}</small>
        )}
      </div>
      <div className="astra-usage-quota-ring-row" style={{ gridTemplateColumns: `repeat(${cards.length}, minmax(0, 1fr))` }}>
        {cards.map(({ provider, windows }) => (
          <div className="astra-all-quota-slot" key={provider.providerId}>
            <ProviderQuotaRingCard provider={provider} language={props.language} onSelect={() => props.onSelectProvider(provider.providerId)} />
            {(provider.rateLimitWindows?.length ?? 0) > 0 && windows.length === 0 ? <span className="astra-all-quota-stale">{zh ? '旧快照' : 'Old snapshot'}</span> : null}
          </div>
        ))}
      </div>
      {extra.length > 0 ? (
        <div className="astra-all-quota-extra" aria-label={zh ? '其他供应商额度' : 'Additional provider quotas'}>
          {extra.map(({ provider, windows }) => (
            <button key={provider.providerId} type="button" onClick={() => props.onSelectProvider(provider.providerId)} title={`${provider.name} · ${quotaStatus(provider, windows, props.language)}`}>
              <strong>{provider.name}</strong>
              <small>{quotaStatus(provider, windows, props.language)}</small>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
