import { useMemo } from 'react';
import type { CodexLocalUsageDay, CodexLocalUsageGroup, UsageProviderAnalytics, UsageProviderHistory, UsageProviderProjectHistory } from '@astra/shared';
import { ChartBarIcon as ChartBar } from '@phosphor-icons/react/dist/csr/ChartBar';
import { ChartLineUpIcon as ChartLineUp } from '@phosphor-icons/react/dist/csr/ChartLineUp';
import { CompassIcon as Compass } from '@phosphor-icons/react/dist/csr/Compass';
import { FolderOpenIcon as FolderOpen } from '@phosphor-icons/react/dist/csr/FolderOpen';
import { GaugeIcon as Gauge } from '@phosphor-icons/react/dist/csr/Gauge';
import { ListChecksIcon as ListChecks } from '@phosphor-icons/react/dist/csr/ListChecks';
import { PuzzlePieceIcon as PuzzlePiece } from '@phosphor-icons/react/dist/csr/PuzzlePiece';
import { formatTokens, indexUsageDays, localDateKey, sumUsageTotals, type UsageLanguage } from './usageFormat.js';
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
  const sourceLabel = zh ? '全部供应商合并' : 'All providers combined';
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
          heatmapSourceTitle={zh ? '跨供应商合并本机 Token；热力图按非零日用量分位分档，悬浮显示各供应商贡献。' : 'Combined local tokens across providers; levels use quantiles of non-zero days and hover shows provider contributions.'}
          chartSourceLabel={sourceLabel}
        />
      ),
    },
    {
      id: 'models',
      label: zh ? '模型用量' : 'Model usage',
      icon: ChartBar,
      summary: zh ? `${merged.modelCount} 个模型` : `${merged.modelCount} models`,
      content: <UsageModelUsagePanel history={merged.modelHistory} lifetimeGroups={merged.lifetimeModels} providerName={zh ? '全部供应商' : 'All providers'} language={language} />,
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
  const headerExtra =
    merged.monthTokens > 0 ? (
      <span className="astra-usage-mtd-chip" title={zh ? '按自然月合并本机 Token，仅统计当前可见供应商。' : 'Local tokens combined for the current calendar month across visible providers.'}>
        {zh ? '本月' : 'MTD'} {formatTokens(merged.monthTokens, language)} Token
      </span>
    ) : undefined;

  return (
    <div className="astra-usage-all-view">
      <section className="astra-usage-all-overview-band" aria-label={zh ? '全部供应商概览' : 'All providers overview'}>
        <UsageLeadershipCard history={merged.modelHistory} language={language} />
        <div className="astra-usage-all-overview-right">
          <AllProvidersQuotaRings providers={providers} language={language} onSelectProvider={props.onSelectProvider} />
          <UsageAllProvidersOverview providers={providers} language={language} compact />
        </div>
      </section>
      <UsageInferencePulse data={inferenceData} history={merged.modelHistory} language={language} />
      <UsageDashboardTabs tabs={tabs} language={language} defaultTab="trend" headerExtra={headerExtra} />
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
  const providerHistory: UsageProviderHistory = {
    days: allDays,
    byModel: providers.map((provider) => ({
      id: provider.provider.providerId,
      label: provider.provider.name,
      days: provider.local.history?.days ?? provider.local.daily,
    })),
  };
  const incompleteDates = [...new Set(providers.flatMap((provider) => provider.local.incompleteDates ?? []))];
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
  const today = new Date();
  const monthStart = localDateKey(new Date(today.getFullYear(), today.getMonth(), 1));
  const monthTokens = allDays.filter((day) => day.date >= monthStart).reduce((sum, day) => sum + day.totalTokens, 0);
  const activeDays = allDays.filter((day) => day.totalTokens > 0).length;
  return {
    modelHistory: { days: allDays, byModel: mergedModels } satisfies UsageProviderHistory,
    lifetimeModels,
    providerHistory,
    projectHistory,
    incompleteDates,
    breakdown: (dateKey: string) => [...(providerTokensByDay.get(dateKey) ?? [])].sort((left, right) => right.tokens - left.tokens),
    monthTokens,
    activeDays,
    modelCount: mergedModels.length,
  };
}

function AllProvidersQuotaRings(props: { providers: UsageProviderAnalytics[]; language: UsageLanguage; onSelectProvider: (providerId: string) => void }) {
  const cards = props.providers.slice(0, 3);
  if (cards.length === 0) return null;
  return (
    <div className="astra-usage-quota-ring-row" style={{ gridTemplateColumns: `repeat(${cards.length}, minmax(0, 1fr))` }}>
      {cards.map((entry) => (
        <ProviderQuotaRingCard key={entry.provider.providerId} provider={entry.provider} language={props.language} onSelect={() => props.onSelectProvider(entry.provider.providerId)} />
      ))}
    </div>
  );
}
