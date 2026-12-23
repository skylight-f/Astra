import { useCallback, useEffect, useState } from 'react';
import type { InputSuggestionModelOption } from '@astra/shared';
import { Button } from '../ui/Button.js';
import { AstraSelect } from '../AstraSelect.js';
import { SettingsModelSelect } from './SettingsModelSelect.js';
import type { EvolutionApiClient } from '../features/evolution/evolutionApiClient.js';
import type { EvolutionCluster, EvolutionClusterStatus, EvolutionOverview, EvolutionProposal, EvolutionProposalStatus, EvolutionSettings } from '../features/evolution/evolutionContracts.js';
import './evolutionInsightsPane.css';

interface EvolutionInsightsPaneProps {
  language: 'zh-CN' | 'en-US';
  client: EvolutionApiClient | null;
  projects: Array<{ id: string; name: string }>;
}

const copyByLanguage = {
  'zh-CN': {
    title: '自进化洞察',
    description: '本机记录错误与操作行为，定时聚合为可审核的优化提案。原始事件只保存在本机，提案不会自动修改代码或配置。',
    refresh: '刷新',
    analyzing: '正在分析…',
    analyze: '立即分析',
    loading: '正在读取进化数据…',
    loadFailed: '读取进化数据失败。',
    retry: '重试',
    unavailable: '命令服务尚未连接，暂时无法读取进化数据。',
    events24h: '24 小时事件',
    activeClusters: '活跃错误聚类',
    pendingProposals: '待审核提案',
    totalProposals: '历史提案',
    settingsTitle: '采集与调度',
    enabled: '启用自进化分析',
    errorCapture: '记录错误日志',
    behaviorCapture: '记录操作行为埋点',
    retentionDays: '事件保留天数',
    analysisIntervalHours: '分析间隔（小时）',
    minErrorCount: '生成修复建议的最小错误次数',
    maxProposalsPerRun: '单轮最多建议条数',
    lastAnalysis: (value: string) => `上次分析：${value}`,
    neverAnalyzed: '尚未执行过分析',
    aiEnrichment: '启用模型根因分析',
    aiModel: '分析模型',
    aiPlaceholder: '选择模型',
    aiHint: '开启后仅将新建提案的聚合证据发送给所选模型，不发送原始日志正文；规则分析始终先执行。',
    modelLoadFailed: '读取模型目录失败，可稍后在模型供应商中检查配置。',
    saveSettings: '保存设置',
    saving: '正在保存…',
    settingsSaved: '设置已保存。',
    settingsFailed: '保存设置失败。',
    analyzeDone: (events: number, clusters: number, created: number) => `分析完成：检查 ${events} 条事件，更新 ${clusters} 个错误聚类，新增 ${created} 条提案。`,
    analyzeFailed: '分析失败，请稍后重试。',
    proposalsTitle: '优化提案',
    emptyProposals: '暂无优化提案。积累更多事件后点击“立即分析”，或降低最小错误次数门槛。',
    targetProject: '修复任务目标项目',
    noProjects: '暂无可用项目，请先创建项目后再生成任务。',
    createTask: '生成任务',
    creatingTask: '正在创建…',
    taskCreated: (id: string) => `已生成任务：${id}`,
    taskFailed: '生成任务失败。',
    writeMemory: '写入长期记忆',
    writingMemory: '正在写入…',
    memoryCreated: (key: string) => `已写入长期记忆：${key}`,
    memoryFailed: '写入长期记忆失败。',
    verificationTitle: '验证结果',
    verificationOutcome: { verified: '验证有效', ineffective: '验证无效', observing: '继续观察' },
    verificationMetric: (metric: string, baseline: unknown, current: unknown) => `${metric}：采纳前 ${String(baseline)} → 采纳后 ${String(current)}`,
    details: '查看依据与建议',
    rationale: '判断依据',
    recommendation: '建议方案',
    impact: (value: number) => `影响 ${value}`,
    confidence: (value: number) => `置信度 ${Math.round(value * 100)}%`,
    accept: '采纳',
    reject: '拒绝',
    dismiss: '忽略',
    verified: '验证有效',
    ineffective: '标记无效',
    reviewBusy: '处理中…',
    reviewFailed: '更新提案失败。',
    clustersTitle: '错误聚类',
    emptyClusters: '暂无错误聚类。',
    clusterSummary: (count: number, sessions: number) => `${count} 次 · 影响 ${sessions} 个会话`,
    clusterActive: '活跃',
    clusterIgnored: '已忽略',
    clusterResolved: '已解决',
    ignore: '忽略',
    restore: '恢复',
    runsTitle: '分析记录',
    emptyRuns: '暂无分析记录。',
    manual: '手动',
    scheduled: '定时',
    runStatus: { running: '进行中', completed: '已完成', failed: '失败' },
    proposalStatus: {
      pending: '待审核',
      accepted: '已采纳',
      rejected: '已拒绝',
      dismissed: '已忽略',
      verified: '已验证有效',
      ineffective: '验证无效',
    },
    categories: {
      error_fix: '错误修复',
      interaction: '交互优化',
      performance: '性能优化',
      memory: '记忆更新',
      skill: 'Skill 改进',
      workflow: '工作流优化',
      config: '配置建议',
    },
  },
  'en-US': {
    title: 'Self-evolution insights',
    description: 'Captures errors and behavioral events locally, then periodically aggregates them into reviewable optimization proposals. Raw events stay on this device; proposals never change code or settings automatically.',
    refresh: 'Refresh',
    analyzing: 'Analyzing…',
    analyze: 'Analyze now',
    loading: 'Loading evolution data…',
    loadFailed: 'Failed to load evolution data.',
    retry: 'Retry',
    unavailable: 'Command service is not connected yet.',
    events24h: 'Events (24h)',
    activeClusters: 'Active error clusters',
    pendingProposals: 'Pending proposals',
    totalProposals: 'All proposals',
    settingsTitle: 'Capture & schedule',
    enabled: 'Enable self-evolution analysis',
    errorCapture: 'Record error logs',
    behaviorCapture: 'Record behavior events',
    retentionDays: 'Event retention (days)',
    analysisIntervalHours: 'Analysis interval (hours)',
    minErrorCount: 'Minimum error count for a fix proposal',
    maxProposalsPerRun: 'Maximum proposals per run',
    lastAnalysis: (value: string) => `Last analysis: ${value}`,
    neverAnalyzed: 'No analysis has run yet',
    aiEnrichment: 'Enable model root-cause analysis',
    aiModel: 'Analysis model',
    aiPlaceholder: 'Choose a model',
    aiHint: 'When enabled, only aggregated evidence of new proposals is sent to the selected model; raw log text is never sent. Rule-based analysis always runs first.',
    modelLoadFailed: 'Failed to load the model catalog. Check model provider settings later.',
    saveSettings: 'Save settings',
    saving: 'Saving…',
    settingsSaved: 'Settings saved.',
    settingsFailed: 'Failed to save settings.',
    analyzeDone: (events: number, clusters: number, created: number) => `Analysis complete: ${events} events examined, ${clusters} error clusters updated, ${created} new proposals.`,
    analyzeFailed: 'Analysis failed. Please try again.',
    proposalsTitle: 'Optimization proposals',
    emptyProposals: 'No proposals yet. Accumulate more events and click “Analyze now”, or lower the minimum error count.',
    targetProject: 'Target project for follow-up tasks',
    noProjects: 'No project is available. Create a project before generating a task.',
    createTask: 'Create task',
    creatingTask: 'Creating…',
    taskCreated: (id: string) => `Task created: ${id}`,
    taskFailed: 'Failed to create task.',
    writeMemory: 'Write to long-term memory',
    writingMemory: 'Writing…',
    memoryCreated: (key: string) => `Written to long-term memory: ${key}`,
    memoryFailed: 'Failed to write long-term memory.',
    verificationTitle: 'Verification',
    verificationOutcome: { verified: 'Verified effective', ineffective: 'No effect', observing: 'Still observing' },
    verificationMetric: (metric: string, baseline: unknown, current: unknown) => `${metric}: before ${String(baseline)} → after ${String(current)}`,
    details: 'View evidence & recommendation',
    rationale: 'Rationale',
    recommendation: 'Recommendation',
    impact: (value: number) => `Impact ${value}`,
    confidence: (value: number) => `Confidence ${Math.round(value * 100)}%`,
    accept: 'Accept',
    reject: 'Reject',
    dismiss: 'Dismiss',
    verified: 'Verified effective',
    ineffective: 'Mark ineffective',
    reviewBusy: 'Working…',
    reviewFailed: 'Failed to update proposal.',
    clustersTitle: 'Error clusters',
    emptyClusters: 'No error clusters yet.',
    clusterSummary: (count: number, sessions: number) => `${count} occurrences · ${sessions} sessions`,
    clusterActive: 'Active',
    clusterIgnored: 'Ignored',
    clusterResolved: 'Resolved',
    ignore: 'Ignore',
    restore: 'Restore',
    runsTitle: 'Analysis history',
    emptyRuns: 'No analysis runs yet.',
    manual: 'Manual',
    scheduled: 'Scheduled',
    runStatus: { running: 'Running', completed: 'Completed', failed: 'Failed' },
    proposalStatus: {
      pending: 'Pending',
      accepted: 'Accepted',
      rejected: 'Rejected',
      dismissed: 'Dismissed',
      verified: 'Verified',
      ineffective: 'Ineffective',
    },
    categories: {
      error_fix: 'Error fix',
      interaction: 'Interaction',
      performance: 'Performance',
      memory: 'Memory',
      skill: 'Skill',
      workflow: 'Workflow',
      config: 'Config',
    },
  },
} as const;

function formatTime(value: string | null, language: 'zh-CN' | 'en-US'): string {
  if (!value) return '—';
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return value;
  return parsed.toLocaleString(language);
}

export function EvolutionInsightsPane({ language, client, projects }: EvolutionInsightsPaneProps) {
  const text = copyByLanguage[language];
  const [overview, setOverview] = useState<EvolutionOverview | null>(null);
  const [draft, setDraft] = useState<EvolutionSettings | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState(projects[0]?.id ?? '');
  const [models, setModels] = useState<InputSuggestionModelOption[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsWarning, setModelsWarning] = useState('');

  useEffect(() => {
    if (projects.length > 0 && !projects.some((project) => project.id === selectedProjectId)) setSelectedProjectId(projects[0]!.id);
    if (projects.length === 0 && selectedProjectId) setSelectedProjectId('');
  }, [projects, selectedProjectId]);

  const applyOverview = useCallback((next: EvolutionOverview) => {
    setOverview(next);
    setDraft(next.settings);
    setError(null);
  }, []);

  const refresh = useCallback(async () => {
    if (!client) return;
    setLoading(true);
    setError(null);
    try {
      applyOverview(await client.loadOverview());
    } catch {
      setError(text.loadFailed);
    } finally {
      setLoading(false);
    }
  }, [applyOverview, client, text.loadFailed]);

  useEffect(() => {
    if (!client) return;
    void refresh();
  }, [client, refresh]);

  useEffect(() => {
    if (!client) return;
    const controller = new AbortController();
    setModelsLoading(true);
    client
      .loadModels(controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setModels(result.items);
        setModelsWarning(result.warning ?? '');
      })
      .catch(() => {
        if (!controller.signal.aborted) setModelsWarning(text.modelLoadFailed);
      })
      .finally(() => {
        if (!controller.signal.aborted) setModelsLoading(false);
      });
    return () => controller.abort();
  }, [client, text.modelLoadFailed]);

  const saveSettings = async () => {
    if (!client || !draft || !overview) return;
    setBusyAction('save');
    setStatus('');
    try {
      const saved = await client.updateSettings(draft);
      applyOverview({ ...overview, settings: saved });
      setStatus(text.settingsSaved);
    } catch {
      setError(text.settingsFailed);
    } finally {
      setBusyAction(null);
    }
  };

  const analyze = async () => {
    if (!client) return;
    setBusyAction('analyze');
    setStatus('');
    setError(null);
    try {
      const result = await client.analyze();
      applyOverview(result.overview);
      setStatus(text.analyzeDone(result.outcome.eventsExamined, result.outcome.clustersUpdated, result.outcome.proposalsCreated));
    } catch {
      setError(text.analyzeFailed);
    } finally {
      setBusyAction(null);
    }
  };

  const reviewProposal = async (proposal: EvolutionProposal, statusValue: EvolutionProposalStatus) => {
    if (!client || !overview) return;
    setBusyAction(`proposal:${proposal.id}`);
    setError(null);
    try {
      const updated = await client.updateProposal(proposal.id, proposal.revision, statusValue);
      applyOverview({ ...overview, proposals: overview.proposals.map((item) => (item.id === updated.id ? updated : item)) });
    } catch {
      setError(text.reviewFailed);
    } finally {
      setBusyAction(null);
    }
  };

  const createProposalTask = async (proposal: EvolutionProposal) => {
    if (!client || !overview || !selectedProjectId) return;
    setBusyAction(`task:${proposal.id}`);
    setError(null);
    try {
      const result = await client.applyProposalTask(proposal.id, proposal.revision, selectedProjectId);
      applyOverview({ ...overview, proposals: overview.proposals.map((item) => (item.id === result.proposal.id ? result.proposal : item)) });
      setStatus(text.taskCreated(result.task.id));
    } catch {
      setError(text.taskFailed);
    } finally {
      setBusyAction(null);
    }
  };

  const writeProposalMemory = async (proposal: EvolutionProposal) => {
    if (!client || !overview) return;
    setBusyAction(`memory:${proposal.id}`);
    setError(null);
    try {
      const result = await client.applyProposalMemory(proposal.id, proposal.revision, 'global');
      applyOverview({ ...overview, proposals: overview.proposals.map((item) => (item.id === result.proposal.id ? result.proposal : item)) });
      setStatus(text.memoryCreated(result.memory.memoryKey));
    } catch {
      setError(text.memoryFailed);
    } finally {
      setBusyAction(null);
    }
  };

  const updateCluster = async (cluster: EvolutionCluster, statusValue: EvolutionClusterStatus) => {
    if (!client || !overview) return;
    setBusyAction(`cluster:${cluster.id}`);
    setError(null);
    try {
      const updated = await client.updateCluster(cluster.id, statusValue);
      applyOverview({ ...overview, clusters: overview.clusters.map((item) => (item.id === updated.id ? updated : item)) });
    } catch {
      setError(text.reviewFailed);
    } finally {
      setBusyAction(null);
    }
  };

  if (!client) {
    return (
      <section className="settings-product-pane evolution-pane" aria-label={text.title}>
        <h2 className="settings-page-title">{text.title}</h2>
        <p role="status">{text.unavailable}</p>
      </section>
    );
  }

  return (
    <section className="settings-product-pane evolution-pane" aria-label={text.title}>
      <div className="evolution-pane-header">
        <div>
          <h2 className="settings-page-title">{text.title}</h2>
          <p className="evolution-pane-description">{text.description}</p>
        </div>
        <div className="evolution-pane-actions">
          <Button unstyled type="button" className="evolution-secondary-button" onClick={() => void refresh()} disabled={loading || busyAction !== null}>
            {text.refresh}
          </Button>
          <Button
            unstyled
            type="button"
            className="evolution-primary-button"
            onClick={() => void analyze()}
            disabled={loading || busyAction !== null || overview?.captureEnabled === false}
            busy={busyAction === 'analyze'}
            busyLabel={text.analyzing}
          >
            {text.analyze}
          </Button>
        </div>
      </div>

      {error ? (
        <p className="evolution-error" role="alert">
          {error}
        </p>
      ) : null}
      {status ? (
        <p className="evolution-status" role="status">
          {status}
        </p>
      ) : null}
      {loading && !overview ? <p role="status">{text.loading}</p> : null}

      {overview && draft ? (
        <>
          <div className="evolution-stat-grid">
            <div className="evolution-stat-card">
              <span>{text.events24h}</span>
              <strong>{overview.stats.eventsLast24Hours.toLocaleString(language)}</strong>
              <small>
                {overview.stats.eventCounts.error} / {overview.stats.eventCounts.behavior} / {overview.stats.eventCounts.performance}
              </small>
            </div>
            <div className="evolution-stat-card">
              <span>{text.activeClusters}</span>
              <strong>{overview.stats.activeClusters.toLocaleString(language)}</strong>
            </div>
            <div className="evolution-stat-card">
              <span>{text.pendingProposals}</span>
              <strong>{overview.stats.pendingProposals.toLocaleString(language)}</strong>
            </div>
            <div className="evolution-stat-card">
              <span>{text.totalProposals}</span>
              <strong>{overview.stats.totalProposals.toLocaleString(language)}</strong>
            </div>
          </div>

          <section className="settings-product-section evolution-section" aria-label={text.settingsTitle}>
            <div className="evolution-section-heading">
              <strong>{text.settingsTitle}</strong>
              <small>{overview.settings.lastAnalysisAt ? text.lastAnalysis(formatTime(overview.settings.lastAnalysisAt, language)) : text.neverAnalyzed}</small>
            </div>
            <div className="evolution-settings-grid">
              <label className="evolution-toggle">
                <input type="checkbox" checked={draft.enabled} onChange={(event) => setDraft({ ...draft, enabled: event.currentTarget.checked })} />
                <span>{text.enabled}</span>
              </label>
              <label className="evolution-toggle">
                <input type="checkbox" checked={draft.errorCaptureEnabled} onChange={(event) => setDraft({ ...draft, errorCaptureEnabled: event.currentTarget.checked })} />
                <span>{text.errorCapture}</span>
              </label>
              <label className="evolution-toggle">
                <input type="checkbox" checked={draft.behaviorCaptureEnabled} onChange={(event) => setDraft({ ...draft, behaviorCaptureEnabled: event.currentTarget.checked })} />
                <span>{text.behaviorCapture}</span>
              </label>
              <label className="evolution-toggle">
                <input type="checkbox" checked={draft.aiEnrichmentEnabled} onChange={(event) => setDraft({ ...draft, aiEnrichmentEnabled: event.currentTarget.checked })} />
                <span>{text.aiEnrichment}</span>
              </label>
              <div className="evolution-model-field">
                <span>{text.aiModel}</span>
                <SettingsModelSelect
                  zh={language === 'zh-CN'}
                  ariaLabel={text.aiModel}
                  placeholder={text.aiPlaceholder}
                  models={models}
                  value={draft.aiModelRef}
                  loading={modelsLoading}
                  disabled={modelsLoading || models.length === 0}
                  onChange={(modelRef) => setDraft({ ...draft, aiModelRef: modelRef })}
                />
              </div>
              <label className="evolution-number-field">
                <span>{text.retentionDays}</span>
                <input type="number" min={1} max={365} value={draft.retentionDays} onChange={(event) => setDraft({ ...draft, retentionDays: Number(event.currentTarget.value) || 30 })} />
              </label>
              <label className="evolution-number-field">
                <span>{text.analysisIntervalHours}</span>
                <input type="number" min={1} max={720} value={draft.analysisIntervalHours} onChange={(event) => setDraft({ ...draft, analysisIntervalHours: Number(event.currentTarget.value) || 24 })} />
              </label>
              <label className="evolution-number-field">
                <span>{text.minErrorCount}</span>
                <input type="number" min={1} max={1000} value={draft.minErrorCount} onChange={(event) => setDraft({ ...draft, minErrorCount: Number(event.currentTarget.value) || 3 })} />
              </label>
              <label className="evolution-number-field">
                <span>{text.maxProposalsPerRun}</span>
                <input type="number" min={1} max={50} value={draft.maxProposalsPerRun} onChange={(event) => setDraft({ ...draft, maxProposalsPerRun: Number(event.currentTarget.value) || 8 })} />
              </label>
            </div>
            <p className="evolution-ai-hint">{modelsWarning || text.aiHint}</p>
            <div className="evolution-section-actions">
              <Button unstyled type="button" className="evolution-primary-button" onClick={() => void saveSettings()} disabled={busyAction !== null} busy={busyAction === 'save'} busyLabel={text.saving}>
                {text.saveSettings}
              </Button>
            </div>
          </section>

          <section className="settings-product-section evolution-section" aria-label={text.proposalsTitle}>
            <div className="evolution-section-heading">
              <strong>{text.proposalsTitle}</strong>
              <small>{overview.proposals.length}</small>
            </div>
            <div className="evolution-proposal-toolbar">
              <span>{text.targetProject}</span>
              {projects.length > 0 ? (
                <AstraSelect size="regular" ariaLabel={text.targetProject} value={selectedProjectId} onChange={setSelectedProjectId} options={projects.map((project) => ({ value: project.id, label: project.name }))} />
              ) : (
                <small>{text.noProjects}</small>
              )}
            </div>
            {overview.proposals.length === 0 ? (
              <p className="evolution-empty">{text.emptyProposals}</p>
            ) : (
              <ul className="evolution-proposal-list">
                {overview.proposals.map((proposal) => (
                  <li key={proposal.id} className="evolution-proposal-card" data-status={proposal.status}>
                    <div className="evolution-proposal-meta">
                      <span className={`evolution-status-pill is-${proposal.status}`}>{text.proposalStatus[proposal.status]}</span>
                      <span className="evolution-category-pill">{text.categories[proposal.category]}</span>
                      <span>{text.impact(Math.round(proposal.impactScore))}</span>
                      <span>{text.confidence(proposal.confidence)}</span>
                    </div>
                    <strong className="evolution-proposal-title">{proposal.title}</strong>
                    <p className="evolution-proposal-summary">{proposal.summary}</p>
                    {proposal.verificationResult && typeof proposal.verificationResult.outcome === 'string' ? (
                      <p className="evolution-verification">
                        <strong>{text.verificationTitle}：</strong>
                        {text.verificationOutcome[proposal.verificationResult.outcome as 'verified' | 'ineffective' | 'observing'] ?? proposal.verificationResult.outcome}
                        {typeof proposal.verificationResult.metric === 'string' ? ` · ${text.verificationMetric(proposal.verificationResult.metric, proposal.verificationResult.baseline, proposal.verificationResult.current)}` : ''}
                      </p>
                    ) : null}
                    <details className="evolution-proposal-details">
                      <summary>{text.details}</summary>
                      <p>
                        <strong>{text.rationale}：</strong>
                        {proposal.rationale}
                      </p>
                      <p>
                        <strong>{text.recommendation}：</strong>
                        {proposal.recommendation}
                      </p>
                      <pre>{JSON.stringify(proposal.evidence, null, 2)}</pre>
                    </details>
                    <div className="evolution-proposal-actions">
                      {proposal.appliedAction ? (
                        <span className="evolution-applied-task">{proposal.appliedAction.kind === 'task' ? text.taskCreated(proposal.appliedAction.taskId) : text.memoryCreated(proposal.appliedAction.memoryKey)}</span>
                      ) : null}
                      {proposal.category === 'memory' && (proposal.status === 'pending' || proposal.status === 'accepted') && !proposal.appliedAction ? (
                        <Button unstyled type="button" className="evolution-primary-button" disabled={busyAction !== null} onClick={() => void writeProposalMemory(proposal)}>
                          {busyAction === `memory:${proposal.id}` ? text.writingMemory : text.writeMemory}
                        </Button>
                      ) : null}
                      {(proposal.status === 'pending' || proposal.status === 'accepted') && !proposal.appliedAction && !['memory', 'skill'].includes(proposal.category) ? (
                        <Button unstyled type="button" className="evolution-primary-button" disabled={busyAction !== null || !selectedProjectId} onClick={() => void createProposalTask(proposal)}>
                          {busyAction === `task:${proposal.id}` ? text.creatingTask : text.createTask}
                        </Button>
                      ) : null}
                      {proposal.status === 'pending' ? (
                        <>
                          <Button unstyled type="button" className="evolution-primary-button" disabled={busyAction !== null} onClick={() => void reviewProposal(proposal, 'accepted')}>
                            {busyAction === `proposal:${proposal.id}` ? text.reviewBusy : text.accept}
                          </Button>
                          <Button unstyled type="button" className="evolution-secondary-button" disabled={busyAction !== null} onClick={() => void reviewProposal(proposal, 'dismissed')}>
                            {text.dismiss}
                          </Button>
                          <Button unstyled type="button" className="evolution-secondary-button" disabled={busyAction !== null} onClick={() => void reviewProposal(proposal, 'rejected')}>
                            {text.reject}
                          </Button>
                        </>
                      ) : null}
                      {proposal.status === 'accepted' ? (
                        <>
                          <Button unstyled type="button" className="evolution-primary-button" disabled={busyAction !== null} onClick={() => void reviewProposal(proposal, 'verified')}>
                            {text.verified}
                          </Button>
                          <Button unstyled type="button" className="evolution-secondary-button" disabled={busyAction !== null} onClick={() => void reviewProposal(proposal, 'ineffective')}>
                            {text.ineffective}
                          </Button>
                        </>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="settings-product-section evolution-section" aria-label={text.clustersTitle}>
            <div className="evolution-section-heading">
              <strong>{text.clustersTitle}</strong>
              <small>{overview.clusters.length}</small>
            </div>
            {overview.clusters.length === 0 ? (
              <p className="evolution-empty">{text.emptyClusters}</p>
            ) : (
              <ul className="evolution-cluster-list">
                {overview.clusters.map((cluster) => (
                  <li key={cluster.id} className="evolution-cluster-row">
                    <div className="evolution-cluster-copy">
                      <strong>{cluster.name}</strong>
                      <small>
                        {cluster.category} · {text.clusterSummary(cluster.count, cluster.affectedSessions)} · {formatTime(cluster.lastSeenAt, language)}
                      </small>
                      {cluster.summary ? <p>{cluster.summary}</p> : null}
                    </div>
                    <div className="evolution-cluster-actions">
                      <span className={`evolution-status-pill is-${cluster.status}`}>{cluster.status === 'active' ? text.clusterActive : cluster.status === 'ignored' ? text.clusterIgnored : text.clusterResolved}</span>
                      {cluster.status === 'active' ? (
                        <Button unstyled type="button" className="evolution-secondary-button" disabled={busyAction !== null} onClick={() => void updateCluster(cluster, 'ignored')}>
                          {text.ignore}
                        </Button>
                      ) : (
                        <Button unstyled type="button" className="evolution-secondary-button" disabled={busyAction !== null} onClick={() => void updateCluster(cluster, 'active')}>
                          {text.restore}
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="settings-product-section evolution-section" aria-label={text.runsTitle}>
            <div className="evolution-section-heading">
              <strong>{text.runsTitle}</strong>
            </div>
            {overview.analysisRuns.length === 0 ? (
              <p className="evolution-empty">{text.emptyRuns}</p>
            ) : (
              <ul className="evolution-run-list">
                {overview.analysisRuns.map((run) => (
                  <li key={run.id}>
                    <span>
                      {run.trigger === 'manual' ? text.manual : text.scheduled} · {text.runStatus[run.status]} · {formatTime(run.completedAt ?? run.startedAt, language)}
                    </span>
                    <p>{run.errorMessage ?? (run.summary || '—')}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      ) : null}
    </section>
  );
}
