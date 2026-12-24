import { useCallback, useEffect, useRef, useState } from 'react';
import type { CodexUsageRange, UsageAnalyticsSnapshot, UsageProviderAnalytics } from '@astra/shared';
import { ChartBarIcon as ChartBar } from '@phosphor-icons/react/dist/csr/ChartBar';
import { ChartLineUpIcon as ChartLineUp } from '@phosphor-icons/react/dist/csr/ChartLineUp';
import { CompassIcon as Compass } from '@phosphor-icons/react/dist/csr/Compass';
import { FolderOpenIcon as FolderOpen } from '@phosphor-icons/react/dist/csr/FolderOpen';
import { GaugeIcon as Gauge } from '@phosphor-icons/react/dist/csr/Gauge';
import { ListChecksIcon as ListChecks } from '@phosphor-icons/react/dist/csr/ListChecks';
import { PuzzlePieceIcon as PuzzlePiece } from '@phosphor-icons/react/dist/csr/PuzzlePiece';
import { VisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import { Button } from '../ui/Button.js';
import { AllProvidersUsageView } from './usage/AllProvidersTrendPanel.js';
import { UsageDashboardTabs, type UsageDashboardTab } from './usage/UsageDashboardTabs.js';
import { buildInferenceData, UsageInferencePerformancePanel, UsageInferencePulse } from './usage/UsageInference.js';
import { UsageLeadershipCard, UsageLeadershipPanel } from './usage/UsageLeadership.js';
import { UsageModelUsagePanel } from './usage/UsageModelUsagePanel.js';
import { UsageOfficialOverview } from './usage/UsageOfficialOverview.js';
import { UsageOverviewCards } from './usage/UsageOverviewCards.js';
import { UsageProviderSwitcher } from './usage/UsageProviderSwitcher.js';
import { UsageQuotaResetSummary, UsageWoolProgressCard } from './usage/UsageProviderSupplement.js';
import { ProviderQuotaRingCard } from './usage/UsageQuotaRingCard.js';
import { UsageProjectBoard } from './usage/UsageRankingList.js';
import { UsageSkillToolPanel } from './usage/UsageSkillToolPanel.js';
import { UsageTodayTasksPanel, type UsageTaskClient } from './usage/UsageTodayTasks.js';
import { UsageTrendPanel } from './usage/UsageTrendPanel.js';
import { formatDateTime, localDateKey, type UsageLanguage } from './usage/usageFormat.js';
import './usage/usageStatistics.css';

/** 用量详情只依赖统一分析接口。 */
type UsageClient = {
  /** 读取当前供应商的本地明细与独立官方账户快照。 */
  loadUsageAnalytics: (input: { range: CodexUsageRange; projectId?: string; model?: string }) => Promise<UsageAnalyticsSnapshot>;
};

/** 用量页沿用应用语言。 */
type Language = UsageLanguage;

/** 页面只保留 AgentDesk 用量视图所需的标题与状态文案。 */
const text = {
  'zh-CN': {
    title: '用量详情',
    loading: '正在读取用量…',
    unavailable: '不可用',
    stale: '本次刷新未完成，当前显示上次成功读取的数据。',
    providerUnavailable: '该供应商的用量暂不可用，当前显示全部供应商。',
    refresh: '刷新',
  },
  'en-US': {
    title: 'Usage details',
    loading: 'Loading usage…',
    unavailable: 'Unavailable',
    stale: 'Refresh did not complete. Showing the last successful snapshot.',
    providerUnavailable: 'Usage for that provider is currently unavailable. Showing all providers.',
    refresh: 'Refresh',
  },
} as const;

/** 用量读取失败只影响本页；保留旧数据、刷新入口和可主动查看的错误详情。 */
export function CodexUsageSettingsPane(props: {
  client: UsageClient | null;
  language: Language;
  refreshRevision: number;
  providerId?: string;
  onProviderChange?: (providerId: string) => void;
  taskClient?: UsageTaskClient | null;
  projects?: Array<{ id: string; name: string }>;
}) {
  const copy = text[props.language];
  const [snapshot, setSnapshot] = useState<UsageAnalyticsSnapshot | null>(null);
  const [localProviderId, setLocalProviderId] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const loadRevision = useRef(0);
  const providers = snapshot?.providers ?? [];
  const selectedProviderId = props.providerId ?? localProviderId;
  const selectedProvider = providers.find((entry) => entry.provider.providerId === selectedProviderId);
  const selectedInference = selectedProvider ? buildInferenceData(selectedProvider) : null;

  const selectProvider = (providerId: string) => (props.onProviderChange ?? setLocalProviderId)(providerId);

  const load = useCallback(async () => {
    const revision = ++loadRevision.current;
    if (!props.client) {
      setLoading(false);
      setError(copy.unavailable);
      return;
    }
    setLoading(true);
    try {
      const next = await props.client.loadUsageAnalytics({ range: 'all' });
      if (revision !== loadRevision.current) return;
      setSnapshot(next);
      setError(null);
    } catch (cause) {
      if (revision === loadRevision.current) setError(cause);
    } finally {
      if (revision === loadRevision.current) setLoading(false);
    }
  }, [copy.unavailable, props.client]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), props.refreshRevision > 0 ? 180 : 0);
    return () => {
      window.clearTimeout(timer);
      loadRevision.current += 1;
    };
  }, [load, props.refreshRevision]);

  return (
    <section className="settings-product-pane codex-usage-settings astra-usage-pane" aria-label={copy.title}>
      <header className="codex-usage-page-header astra-usage-page-header">
        <span className="astra-usage-page-heading">
          <h2 className="settings-page-title">{copy.title}</h2>
          {snapshot ? <UsageSourceStatus snapshot={snapshot} selected={selectedProvider} language={props.language} /> : null}
        </span>
        <div className="astra-usage-header-actions">
          {snapshot ? <UsageProviderSwitcher providers={providers} selectedProviderId={selectedProvider ? selectedProviderId : 'all'} onSelect={selectProvider} language={props.language} /> : null}
          <Button size="compact" onClick={() => load()} busy={loading}>
            {loading ? copy.loading : copy.refresh}
          </Button>
        </div>
      </header>
      {loading && !snapshot ? (
        <p className="codex-usage-state" role="status">
          {copy.loading}
        </p>
      ) : null}
      {error ? (
        <p className="codex-usage-state" role="status">
          {snapshot ? <span>{copy.stale} </span> : null}
          <VisibleApplicationError error={error} language={props.language === 'zh-CN' ? 'zh-CN' : 'en'} />
        </p>
      ) : null}
      {snapshot && selectedProviderId !== 'all' && !selectedProvider ? (
        <p className="codex-usage-state" role="status">
          {copy.providerUnavailable}
        </p>
      ) : null}
      {snapshot ? (
        <div className="codex-usage-content astra-usage-content" aria-busy={loading}>
          {selectedProvider ? (
            <>
              <div className="astra-usage-single-overview" aria-label={props.language === 'zh-CN' ? '用量总览' : 'Usage overview'}>
                <UsageLeadershipCard history={selectedProvider.local.history} language={props.language} />
                <div className="astra-usage-single-side">
                  <ProviderQuotaRingCard provider={selectedProvider.provider} language={props.language} />
                  <UsageQuotaResetSummary provider={selectedProvider.provider} language={props.language} />
                </div>
                <div className="astra-usage-single-main">
                  <UsageOverviewCards analytics={selectedProvider} language={props.language} />
                  <UsageWoolProgressCard analytics={selectedProvider} language={props.language} referenceDate={snapshot.updatedAt} />
                </div>
              </div>
              {selectedInference ? (
                <>
                  <UsageInferencePulse key={selectedProviderId} data={selectedInference} history={selectedProvider.local.history} language={props.language} />
                  <LocalUsageTabs analytics={selectedProvider} inferenceData={selectedInference} observedAt={snapshot.updatedAt} language={props.language} taskClient={props.taskClient} projects={props.projects} />
                </>
              ) : null}
            </>
          ) : (
            <AllProvidersUsageView providers={providers} language={props.language} onSelectProvider={selectProvider} taskClient={props.taskClient} projects={props.projects} />
          )}
        </div>
      ) : null}
    </section>
  );
}

/** 本机页读取时间与官方额度快照时间是两个来源；旧额度不会随页面刷新变成新数据。 */
function UsageSourceStatus(props: { snapshot: UsageAnalyticsSnapshot; selected: UsageProviderAnalytics | undefined; language: Language }) {
  const { snapshot, selected, language } = props;
  const zh = language === 'zh-CN';
  const sources = selected ? [selected] : snapshot.providers;
  const officialSources = sources.flatMap(({ official, provider }) => {
    const observedAt = official?.fetchedAt ?? provider.kiloAccount?.checkedAt ?? provider.opencodeGoAccount?.checkedAt;
    return observedAt ? [{ observedAt, stale: official?.stale ?? provider.kiloAccount?.stale ?? provider.opencodeGoAccount?.stale ?? false }] : [];
  });
  const incompleteToday = sources.some(({ local, provider }) => {
    const today = localDateKey(new Date(snapshot.updatedAt));
    return local.incompleteDates?.includes(today) || !(local.periods?.find((period) => period.id === 'today')?.complete ?? provider.overviewRanges.today.complete);
  });
  const quotaText = selected
    ? officialSources[0]
      ? `${formatDateTime(officialSources[0].observedAt, language)}${officialSources[0].stale ? (zh ? '（上次结果）' : ' (cached)') : ''}`
      : zh
        ? '未取得快照'
        : 'No snapshot'
    : zh
      ? `${officialSources.filter((source) => !source.stale).length}/${sources.length} 来源有新鲜快照`
      : `${officialSources.filter((source) => !source.stale).length}/${sources.length} fresh sources`;
  return (
    <small className="astra-usage-source-status">
      <span title={zh ? '只统计 Astra 记录的用量，不包含服务商网页或其他客户端的账本。' : 'Astra-recorded usage only, not the provider’s web or other client usage.'}>
        {zh ? '本机统计' : 'Local usage'} <strong>{formatDateTime(snapshot.updatedAt, language)}</strong>
      </span>
      <span data-notice={officialSources.some((source) => source.stale) || undefined}>
        {zh ? '官方额度' : 'Official quota'} <strong>{quotaText}</strong>
      </span>
      {incompleteToday ? <span data-notice="true">{zh ? '今日统计不完整' : 'Today incomplete'}</span> : null}
    </small>
  );
}

/** 单供应商视图使用与 AgentDesk 相同的仪表盘页签。 */
function LocalUsageTabs(props: {
  analytics: UsageProviderAnalytics;
  inferenceData: ReturnType<typeof buildInferenceData>;
  observedAt: string;
  language: Language;
  taskClient?: UsageTaskClient | null;
  projects?: Array<{ id: string; name: string }>;
}) {
  const zh = props.language === 'zh-CN';
  const analytics = props.analytics;
  const history = analytics.local.history;
  const activeDays = history?.days.filter((day) => day.totalTokens > 0).length ?? 0;
  const projectCount = history?.byProject?.length ?? analytics.local.byProject.length;
  const today = localDateKey(new Date(props.observedAt));
  const todayModels = history?.byModel.filter((model) => model.days.some((day) => day.date === today && day.turnCount > 0)).length;
  const measuredCombos = props.inferenceData.periods['30d'].length || props.inferenceData.periods['7d'].length || props.inferenceData.periods.today.length;
  const tabs: UsageDashboardTab[] = [
    {
      id: 'tasks',
      label: zh ? '项目任务' : 'Project tasks',
      icon: ListChecks,
      summary: zh ? '项目任务' : 'Project tasks',
      content: <UsageTodayTasksPanel taskClient={props.taskClient} projects={props.projects} language={props.language} />,
    },
    {
      id: 'leadership',
      label: zh ? 'AI 领导力' : 'AI leadership',
      icon: Compass,
      summary: zh ? '近 28 天' : 'Last 28 days',
      content: <UsageLeadershipPanel history={history} language={props.language} />,
    },
    {
      id: 'trend',
      label: zh ? '用量趋势' : 'Usage trend',
      icon: ChartLineUp,
      summary: zh ? `${activeDays} 活跃日 · 本机统计` : `${activeDays} active days · local records`,
      content: (
        <>
          <UsageTrendPanel analytics={analytics} language={props.language} />
          {analytics.official?.dailyUsageBuckets?.length ? (
            <details className="astra-usage-card astra-usage-official-disclosure">
              <summary>{zh ? 'Codex 官方账户统计（单独显示）' : 'Codex official account usage (separate)'}</summary>
              <UsageOfficialOverview snapshot={analytics.official} language={props.language} />
            </details>
          ) : null}
        </>
      ),
    },
    {
      id: 'models',
      label: zh ? '模型用量' : 'Model usage',
      icon: ChartBar,
      summary: todayModels === undefined ? (zh ? '本机模型统计' : 'Local model usage') : zh ? `今日 ${todayModels} 个模型` : `${todayModels} models today`,
      content: <UsageModelUsagePanel history={history} lifetimeGroups={analytics.local.byModel} last24h={analytics.local.last24h} providerName={analytics.provider.name} language={props.language} />,
    },
    {
      id: 'inference',
      label: zh ? '推理性能' : 'Inference',
      icon: Gauge,
      summary: measuredCombos ? (zh ? `近 30 日 · ${measuredCombos} 个实测组合` : `Last 30 days · ${measuredCombos} measured combinations`) : zh ? '近 30 日暂无测速' : 'No recent timing samples',
      content: <UsageInferencePerformancePanel data={props.inferenceData} language={props.language} />,
    },
    {
      id: 'projects',
      label: zh ? '项目排行' : 'Projects',
      icon: FolderOpen,
      summary: zh ? `${projectCount} 个项目` : `${projectCount} projects`,
      content: <UsageProjectBoard rows={analytics.local.byProject} provider={analytics.provider} projectHistory={history?.byProject} language={props.language} />,
    },
    {
      id: 'skills',
      label: zh ? 'Skill' : 'Skills',
      icon: PuzzlePiece,
      summary: zh ? '暂未采集' : 'Not tracked',
      content: <UsageSkillToolPanel language={props.language} />,
    },
  ];
  return <UsageDashboardTabs tabs={tabs} language={props.language} defaultTab="tasks" />;
}
