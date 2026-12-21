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
import { UsageOverviewCards } from './usage/UsageOverviewCards.js';
import { UsageProviderSwitcher } from './usage/UsageProviderSwitcher.js';
import { UsageQuotaResetSummary, UsageWoolProgressCard } from './usage/UsageProviderSupplement.js';
import { ProviderQuotaRingCard } from './usage/UsageQuotaRingCard.js';
import { UsageProjectBoard } from './usage/UsageRankingList.js';
import { UsageSkillToolPanel } from './usage/UsageSkillToolPanel.js';
import { UsageTodayTasksPanel, type UsageTaskClient } from './usage/UsageTodayTasks.js';
import { UsageTrendPanel } from './usage/UsageTrendPanel.js';
import { formatUpdatedAt, type UsageLanguage } from './usage/usageFormat.js';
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
    refresh: '刷新',
  },
  'en-US': {
    title: 'Usage details',
    loading: 'Loading usage…',
    unavailable: 'Unavailable',
    stale: 'Refresh did not complete. Showing the last successful snapshot.',
    refresh: 'Refresh',
  },
} as const;

/** 用量读取失败只影响本页；保留旧数据、刷新入口和可主动查看的错误详情。 */
export function CodexUsageSettingsPane(props: { client: UsageClient | null; language: Language; refreshRevision: number; taskClient?: UsageTaskClient | null; projects?: Array<{ id: string; name: string }> }) {
  const copy = text[props.language];
  const [snapshot, setSnapshot] = useState<UsageAnalyticsSnapshot | null>(null);
  const [selectedProviderId, setSelectedProviderId] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const loadRevision = useRef(0);
  const providers = snapshot?.providers ?? [];
  const selectedProvider = providers.find((entry) => entry.provider.providerId === selectedProviderId);

  const selectProvider = (providerId: string) => setSelectedProviderId(providerId);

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
      setSelectedProviderId((current) => (next.providers.some((entry) => entry.provider.providerId === current) ? current : 'all'));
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
        <span>
          <h2 className="settings-page-title">{copy.title}</h2>
          <small>{snapshot ? formatUpdatedAt(snapshot.updatedAt, props.language) : null}</small>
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
      {snapshot ? (
        <div className="codex-usage-content astra-usage-content" aria-busy={loading}>
          {selectedProvider ? (
            <>
              <div className="astra-usage-single-overview">
                <UsageLeadershipCard history={selectedProvider.local.history} language={props.language} />
                <div className="astra-usage-single-side">
                  <ProviderQuotaRingCard provider={selectedProvider.provider} language={props.language} />
                  <UsageQuotaResetSummary provider={selectedProvider.provider} language={props.language} />
                </div>
                <div className="astra-usage-single-main">
                  <UsageOverviewCards analytics={selectedProvider} language={props.language} />
                  <UsageWoolProgressCard analytics={selectedProvider} language={props.language} />
                </div>
              </div>
              <UsageInferencePulse data={buildInferenceData(selectedProvider)} history={selectedProvider.local.history} language={props.language} />
              <LocalUsageTabs analytics={selectedProvider} language={props.language} taskClient={props.taskClient} projects={props.projects} />
            </>
          ) : (
            <AllProvidersUsageView providers={providers} language={props.language} onSelectProvider={selectProvider} taskClient={props.taskClient} projects={props.projects} />
          )}
        </div>
      ) : null}
    </section>
  );
}

/** 单供应商视图使用与 AgentDesk 相同的仪表盘页签。 */
function LocalUsageTabs(props: { analytics: UsageProviderAnalytics; language: Language; taskClient?: UsageTaskClient | null; projects?: Array<{ id: string; name: string }> }) {
  const zh = props.language === 'zh-CN';
  const analytics = props.analytics;
  const history = analytics.local.history;
  const modelCount = history?.byModel.length ?? analytics.local.byModel.length;
  const activeDays = history?.days.filter((day) => day.totalTokens > 0).length ?? 0;
  const projectCount = history?.byProject?.length ?? analytics.local.byProject.length;
  const inferenceData = buildInferenceData(analytics);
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
      summary: zh ? `${activeDays} 活跃日 · ${modelCount} 个模型` : `${activeDays} active days · ${modelCount} models`,
      content: <UsageTrendPanel analytics={analytics} language={props.language} />,
    },
    {
      id: 'models',
      label: zh ? '模型用量' : 'Model usage',
      icon: ChartBar,
      summary: zh ? `${modelCount} 个模型` : `${modelCount} models`,
      content: <UsageModelUsagePanel history={history} lifetimeGroups={analytics.local.byModel} providerName={analytics.provider.name} language={props.language} />,
    },
    {
      id: 'inference',
      label: zh ? '推理性能' : 'Inference',
      icon: Gauge,
      summary: zh ? `${inferenceData.periods.today.length} 个组合` : `${inferenceData.periods.today.length} combinations`,
      content: <UsageInferencePerformancePanel data={inferenceData} language={props.language} />,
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
  return <UsageDashboardTabs tabs={tabs} language={props.language} defaultTab="trend" />;
}
