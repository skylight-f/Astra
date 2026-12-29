import { useCallback, useEffect, useRef, useState } from 'react';
import type { InputSuggestionModelOption } from '@astra/shared';
import { Button } from '../ui/Button.js';
import { formatVisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import { AstraApiError } from '../transport/localApiTransport.js';
import { AstraSelect } from '../AstraSelect.js';
import { SettingsModelSelect } from './SettingsModelSelect.js';
import { EvolutionEventExplorer, type EvolutionEventExplorerSeed } from './EvolutionEventExplorer.js';
import type { EvolutionApiClient } from '../features/evolution/evolutionApiClient.js';
import type { WorkspacePageProps } from '../features/workspace/workspaceContracts.js';
import type { EvolutionCluster, EvolutionClusterStatus, EvolutionOverview, EvolutionProposal, EvolutionProposalStatus, EvolutionSettings } from '../features/evolution/evolutionContracts.js';
import './evolutionInsightsPane.css';

interface EvolutionInsightsPaneProps {
  language: 'zh-CN' | 'en-US';
  client: EvolutionApiClient | null;
  projects: Array<{ id: string; name: string }>;
  activeProjectId?: string;
  subscribe?: WorkspacePageProps['onSubscribeRealtimeEvents'];
  onOpenTask: (target: { id: string; projectId: string }, destination: 'details' | 'development', signal: AbortSignal) => Promise<boolean>;
}

const copyByLanguage = {
  'zh-CN': {
    title: '自进化洞察',
    description: '本机记录错误与操作行为，定时聚合为可审核的优化提案。原始事件只保存在本机，提案不会自动修改代码或配置。',
    refresh: '刷新',
    analyzing: '正在分析…',
    analyze: '立即分析',
    enriching: '模型正在补充分析…',
    enrichmentPending: '模型正在补充分析，可先依据本地结果生成任务。',
    enrichmentFailed: '模型未能完成补充分析，可继续使用本地结果。',
    analysisUnavailable: '当前环境无法运行分析，可查看已有提案。',
    saveAndAnalyze: '保存并分析',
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
    analyzeDone: (events: number, clusters: number, created: number, updated: number) => `已分析 ${events} 条事件，识别 ${clusters} 个错误聚类，新增 ${created} 条提案，更新 ${updated} 条。`,
    analyzeFailed: '分析失败，请稍后重试。',
    proposalsTitle: '优化提案',
    previousPage: '上一页',
    nextPage: '下一页',
    proposalPageStatus: (from: number, to: number, total: number) => `${from}–${to} / ${total} · 活动提案优先`,
    emptyProposals: '暂无优化提案。积累更多事件后点击“立即分析”，或降低最小错误次数门槛。',
    targetProject: '任务所属项目',
    chooseProject: '选择目标项目',
    noProjects: '暂无可用项目，请先创建项目后再生成任务。',
    createTask: '生成任务',
    creatingTask: '正在创建…',
    taskCreated: (name: string) => `已生成任务 · ${name}`,
    taskFailed: '生成任务失败。',
    viewTask: '查看任务',
    develop: '进入开发',
    opening: '正在打开…',
    taskUnavailable: '关联任务或项目已不可用，请刷新后检查任务状态。',
    taskChanged: '提案已更新，请核对最新内容后重试。',
    acceptOnly: '仅采纳',
    evidenceData: '查看技术数据',
    writeMemory: '写入长期记忆',
    writingMemory: '正在写入…',
    memoryCreated: (key: string) => `已写入长期记忆：${key}`,
    memoryFailed: '写入长期记忆失败。',
    memoryScope: '记忆适用范围',
    chooseMemoryScope: '请选择适用范围',
    memoryGlobal: '全局',
    memoryProject: (name: string) => `项目：${name}`,
    memoryConfirm: (scope: string) => `确认将此提案写入长期记忆？适用范围：${scope}。`,
    clearEvents: '清除原始事件',
    clearingEvents: '正在清除…',
    clearEventsConfirm: '确定清除本机全部原始事件？此操作不可撤销，不会删除已生成的提案及其中已有的证据。正在观察的提案可能需要重新积累样本。',
    eventsCleared: (removed: number) => `已清除 ${removed} 条原始事件，保留已有提案及证据。`,
    clearEventsFailed: '清除原始事件失败。',
    verificationTitle: '验证结果',
    verificationOutcome: { verified: '验证有效', ineffective: '验证无效', observing: '继续观察' },
    verificationMetric: (metric: string, baseline: unknown, current: unknown) => `${metric}：实施前 ${String(baseline)} → 实施后 ${String(current)}`,
    details: '查看依据与建议',
    rationale: '判断依据',
    recommendation: '建议方案',
    impact: (value: number) => `影响 ${value}`,
    confidence: (value: number) => (value > 0 ? `置信度 ${Math.round(value * 100)}%` : '证据不足'),
    accept: '采纳',
    reject: '拒绝',
    dismiss: '忽略',
    waitingImplementation: '已采纳 · 待实施',
    taskWaitingImplementation: '已生成跟进任务 · 待实际实施',
    manualFollowup: '此类提案暂无自动验证指标，请自行跟进实际效果。',
    markImplemented: '标记已实施',
    markingImplemented: '正在记录…',
    implementationConfirm: '确认优化已实际实施？记录后才开始为期至少 7 天的指标观察，生成任务不代表已实施。',
    implementationRecorded: '已记录实际实施时间，开始观察效果。',
    implementationFailed: '记录实施时间失败，请刷新后重试。',
    implementationAt: (value: string) => `实施时间：${value}`,
    observationWindow: (value: string) => `持续收集可比较指标；下次验证时间：${value}`,
    observing: '观察中',
    observingDue: '等待下次分析或更多样本',
    insufficientSamples: '暂无足够的可比较样本，继续观察，不提前判定有效或无效。',
    sampleCounts: (baseline: number, current: number) => `样本数：实施前 ${baseline} / 实施后 ${current}`,
    unavailableMetric: '暂无数据',
    reviewBusy: '处理中…',
    reviewFailed: '更新提案失败。',
    clustersTitle: '错误聚类',
    emptyClusters: '暂无错误聚类。',
    clusterSummary: (count: number, sessions: number) => `${count} 次 · ${sessions ? `涉及 ${sessions} 个已记录会话` : '未记录关联会话'}`,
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
    enriching: 'Model analysis in progress…',
    enrichmentPending: 'Model analysis is in progress. You can create a task from the local findings now.',
    enrichmentFailed: 'Model analysis failed. The local findings are still available.',
    analysisUnavailable: 'Analysis is unavailable here. Existing proposals can still be viewed.',
    saveAndAnalyze: 'Save and analyze',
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
    analyzeDone: (events: number, clusters: number, created: number, updated: number) => `Examined ${events} events and identified ${clusters} error clusters. Created ${created} proposals and updated ${updated}.`,
    analyzeFailed: 'Analysis failed. Please try again.',
    proposalsTitle: 'Optimization proposals',
    previousPage: 'Previous',
    nextPage: 'Next',
    proposalPageStatus: (from: number, to: number, total: number) => `${from}–${to} / ${total} · Active first`,
    emptyProposals: 'No proposals yet. Accumulate more events and click “Analyze now”, or lower the minimum error count.',
    targetProject: 'Target project for follow-up tasks',
    chooseProject: 'Select a project',
    noProjects: 'No project is available. Create a project before generating a task.',
    createTask: 'Create task',
    creatingTask: 'Creating…',
    taskCreated: (name: string) => `Task created · ${name}`,
    taskFailed: 'Failed to create task.',
    viewTask: 'View task',
    develop: 'Start development',
    opening: 'Opening…',
    taskUnavailable: 'The task or project is unavailable. Refresh and check its status.',
    taskChanged: 'The proposal has changed. Review it before trying again.',
    acceptOnly: 'Accept only',
    evidenceData: 'View technical data',
    writeMemory: 'Write to long-term memory',
    writingMemory: 'Writing…',
    memoryCreated: (key: string) => `Written to long-term memory: ${key}`,
    memoryFailed: 'Failed to write long-term memory.',
    memoryScope: 'Memory scope',
    chooseMemoryScope: 'Choose a memory scope',
    memoryGlobal: 'Global',
    memoryProject: (name: string) => `Project: ${name}`,
    memoryConfirm: (scope: string) => `Write this proposal to long-term memory? Scope: ${scope}.`,
    clearEvents: 'Clear raw events',
    clearingEvents: 'Clearing…',
    clearEventsConfirm: 'Permanently clear all raw events on this device? Existing proposals and their evidence will remain. Proposals under observation may need to collect more samples.',
    eventsCleared: (removed: number) => `Cleared ${removed} raw events. Existing proposals and evidence are retained.`,
    clearEventsFailed: 'Failed to clear raw events.',
    verificationTitle: 'Verification',
    verificationOutcome: { verified: 'Verified effective', ineffective: 'No effect', observing: 'Still observing' },
    verificationMetric: (metric: string, baseline: unknown, current: unknown) => `${metric}: before ${String(baseline)} → after ${String(current)}`,
    details: 'View evidence & recommendation',
    rationale: 'Rationale',
    recommendation: 'Recommendation',
    impact: (value: number) => `Impact ${value}`,
    confidence: (value: number) => (value > 0 ? `Confidence ${Math.round(value * 100)}%` : 'Insufficient evidence'),
    accept: 'Accept',
    reject: 'Reject',
    dismiss: 'Dismiss',
    waitingImplementation: 'Accepted · awaiting implementation',
    taskWaitingImplementation: 'Follow-up task created · awaiting implementation',
    manualFollowup: 'No automated verification metric for this proposal. Follow up on the actual results manually.',
    markImplemented: 'Mark implemented',
    markingImplemented: 'Recording…',
    implementationConfirm: 'Has the improvement actually been implemented? Recording this starts at least 7 days of metric observation. Creating a task does not mean implementation is complete.',
    implementationRecorded: 'Implementation recorded. Observation has begun.',
    implementationFailed: 'Could not record implementation. Refresh and retry.',
    implementationAt: (value: string) => `Implemented: ${value}`,
    observationWindow: (value: string) => `Collecting comparable metrics; next verification: ${value}`,
    observing: 'Observing',
    observingDue: 'Awaiting analysis or more samples',
    insufficientSamples: 'Not enough comparable samples yet; continue observing without declaring success or failure.',
    sampleCounts: (baseline: number, current: number) => `Samples: before ${baseline} / after ${current}`,
    unavailableMetric: 'No data',
    reviewBusy: 'Working…',
    reviewFailed: 'Failed to update proposal.',
    clustersTitle: 'Error clusters',
    emptyClusters: 'No error clusters yet.',
    clusterSummary: (count: number, sessions: number) => `${count} occurrences · ${sessions ? `${sessions} recorded sessions` : 'No session attribution'}`,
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

function canCreateTask(proposal: EvolutionProposal): boolean {
  return (proposal.status === 'pending' || proposal.status === 'accepted') && !proposal.appliedAction && !proposal.implementedAt && !['memory', 'skill'].includes(proposal.category);
}

function formatTime(value: string | null, language: 'zh-CN' | 'en-US'): string {
  if (!value) return '—';
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return value;
  return parsed.toLocaleString(language);
}

export function EvolutionInsightsPane({ language, client, projects, activeProjectId, onOpenTask, subscribe }: EvolutionInsightsPaneProps) {
  const text = copyByLanguage[language];
  const errorLanguage = language === 'zh-CN' ? 'zh-CN' : 'en';
  const [eventExplorer, setEventExplorer] = useState<EvolutionEventExplorerSeed | null>(null);
  const [overview, setOverview] = useState<EvolutionOverview | null>(null);
  const enriching = Boolean(overview?.enrichment?.pending.length);
  const [draft, setDraft] = useState<EvolutionSettings | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [projectSelection, setSelectedProjectId] = useState<string>();
  // 独立设置窗口会自行恢复一个项目，不能据此推断主窗口的目标。多项目时由用户选择。
  const selectedProject = projects.find((item) => item.id === (projectSelection ?? activeProjectId)) ?? (projectSelection === undefined && projects.length === 1 ? projects[0] : undefined);
  const selectedProjectId = selectedProject?.id ?? '';
  const taskLabel = (task: Extract<EvolutionProposal['appliedAction'], { kind: 'task' }>) => [projects.find((project) => project.id === task.projectId)?.name, task.taskCode || task.title].filter(Boolean).join(' · ');
  const [taskError, setTaskError] = useState<{ proposalId: string; message: string } | null>(null);
  const taskNavigation = useRef<AbortController | null>(null);
  const settingsChanged = Boolean(draft && overview && JSON.stringify(draft) !== JSON.stringify(overview.settings));
  const [memoryScope, setMemoryScope] = useState('');
  const memoryProject = projects.find((project) => memoryScope === `project:${project.id}`);
  const validMemoryScope = memoryScope === 'global' || !!memoryProject;
  const [models, setModels] = useState<InputSuggestionModelOption[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsWarning, setModelsWarning] = useState('');

  useEffect(() => () => taskNavigation.current?.abort(), []);

  const applyOverview = useCallback((next: EvolutionOverview) => {
    setOverview(next);
    setDraft(next.settings);
    setError(null);
  }, []);

  const applyProposalUpdate = async (updated: EvolutionProposal, keepPosition = false) => {
    setOverview((previous) => {
      if (!previous) return previous;
      const old = previous.proposals.find((item) => item.id === updated.id);
      const delta = Number(updated.status === 'pending') - Number(old?.status === 'pending');
      return { ...previous, stats: { ...previous.stats, pendingProposals: Math.max(0, previous.stats.pendingProposals + delta) }, proposals: previous.proposals.map((item) => (item.id === updated.id ? updated : item)) };
    });
    // 审核改变排序；重新读取当前页，避免跨页时跳过刚被移入本页的活跃提案。
    if (!keepPosition && client && overview?.proposalPage) {
      try {
        setOverview(await client.loadOverview(overview.proposalPage.offset));
      } catch {
        setError(text.loadFailed);
      }
    }
  };

  const refresh = useCallback(
    async (proposalOffset = 0) => {
      if (!client) return;
      setLoading(true);
      setError(null);
      setTaskError(null);
      try {
        applyOverview(await client.loadOverview(proposalOffset));
      } catch {
        setError(text.loadFailed);
      } finally {
        setLoading(false);
      }
    },
    [applyOverview, client, text.loadFailed],
  );

  useEffect(() => {
    if (!client) return;
    void refresh();
  }, [client, refresh]);

  // 仅在确有模型分析时跟踪完成通知。断线或订阅建立前已结束时，补读当前页，不覆盖编辑中的设置。
  useEffect(() => {
    if (!client || !overview || !enriching || loading || busyAction) return;
    let active = true;
    let reading = false;
    const sync = async () => {
      if (!active || reading) return;
      reading = true;
      try {
        const next = await client.loadOverview(overview.proposalPage?.offset ?? 0);
        if (active) setOverview(next);
      } catch {
        if (active) setError(text.loadFailed);
      } finally {
        reading = false;
      }
    };
    const unsubscribe = subscribe?.(
      (event) => {
        if (event.type === 'evolution.updated') void sync();
      },
      () => {},
    );
    const timer = window.setTimeout(() => void sync(), subscribe ? 15_000 : 4_000);
    return () => {
      active = false;
      unsubscribe?.();
      window.clearTimeout(timer);
    };
  }, [client, overview, enriching, loading, busyAction, subscribe, text.loadFailed]);

  const loadProposalPage = async (offset: number) => {
    if (!client) return;
    setLoading(true);
    setError(null);
    try {
      // 翻页只替换已读快照，不重置尚未保存的设置草稿。
      setOverview(await client.loadOverview(offset));
    } catch {
      setError(text.loadFailed);
    } finally {
      setLoading(false);
    }
  };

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
    setTaskError(null);
    try {
      if (settingsChanged && draft && overview) {
        const saved = await client.updateSettings(draft);
        applyOverview({ ...overview, settings: saved });
      }
      const result = await client.analyze();
      applyOverview(result.overview);
      setStatus(text.analyzeDone(result.outcome.eventsExamined, result.outcome.clustersUpdated, result.outcome.proposalsCreated, result.outcome.proposalsUpdated));
    } catch (reason) {
      setError(`${text.analyzeFailed} ${formatVisibleApplicationError(reason, errorLanguage)}`);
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
      await applyProposalUpdate(updated);
    } catch {
      setError(text.reviewFailed);
    } finally {
      setBusyAction(null);
    }
  };

  const markImplemented = async (proposal: EvolutionProposal) => {
    if (!client || !overview || !proposal.canMarkImplemented || !window.confirm(text.implementationConfirm)) return;
    setBusyAction(`implement:${proposal.id}`);
    setError(null);
    setStatus('');
    try {
      const updated = await client.markProposalImplemented(proposal.id, proposal.revision);
      await applyProposalUpdate(updated);
      setStatus(text.implementationRecorded);
    } catch {
      setError(text.implementationFailed);
    } finally {
      setBusyAction(null);
    }
  };

  const openProposalTask = async (proposal: EvolutionProposal, action: 'create' | 'details' | 'development') => {
    if (!client || !overview || taskNavigation.current || busyAction) return;
    const linked = proposal.appliedAction?.kind === 'task' ? proposal.appliedAction : null;
    if (action === 'create' ? !selectedProject || !canCreateTask(proposal) : !linked || linked.unavailable) return;
    const controller = new AbortController();
    taskNavigation.current = controller;
    setBusyAction(`${action}:${proposal.id}`);
    setError(null);
    setTaskError(null);
    setStatus('');
    let task = linked && { id: linked.taskId, projectId: linked.projectId };
    try {
      if (!task) {
        const result = await client.applyProposalTask(proposal.id, proposal.revision, selectedProjectId);
        if (controller.signal.aborted) return;
        task = result.task;
        // 保留当前卡片，详情加载失败时仍能直接打开已创建的任务。
        await applyProposalUpdate(result.proposal, true);
        setStatus(text.taskCreated([selectedProject?.name, result.task.taskCode || result.task.title].filter(Boolean).join(' · ')));
      }
      if (!controller.signal.aborted) await onOpenTask(task, action === 'development' ? 'development' : 'details', controller.signal);
    } catch (reason) {
      if (controller.signal.aborted) return;
      const status = reason instanceof AstraApiError ? reason.status : null;
      if (!task && status === 409) {
        await loadProposalPage(overview.proposalPage?.offset ?? 0);
        setError(text.taskChanged);
      }
      const message = status === 404 ? text.taskUnavailable : !task && status === 409 ? text.taskChanged : formatVisibleApplicationError(reason, errorLanguage);
      setTaskError({ proposalId: proposal.id, message: task ? message : `${text.taskFailed} ${message}` });
    } finally {
      taskNavigation.current = null;
      setBusyAction(null);
    }
  };

  const writeProposalMemory = async (proposal: EvolutionProposal) => {
    if (!client || !overview || !validMemoryScope) return;
    const scopeName = memoryProject ? text.memoryProject(memoryProject.name) : text.memoryGlobal;
    if (!window.confirm(text.memoryConfirm(scopeName))) return;
    setBusyAction(`memory:${proposal.id}`);
    setError(null);
    try {
      const result = await client.applyProposalMemory(proposal.id, proposal.revision, memoryProject ? 'project' : 'global', memoryProject?.id);
      await applyProposalUpdate(result.proposal);
      setStatus(text.memoryCreated(result.memory.memoryKey));
    } catch {
      setError(text.memoryFailed);
    } finally {
      setBusyAction(null);
    }
  };

  const clearRawEvents = async () => {
    if (!client || !overview || !window.confirm(text.clearEventsConfirm)) return;
    setBusyAction('clear-events');
    setError(null);
    setStatus('');
    try {
      const result = await client.clearEvents();
      setStatus(text.eventsCleared(result.removed));
      // 清除操作已成功，即使后续读取失败也不能误报删除失败；刷新不丢未保存的设置。
      try {
        setOverview(await client.loadOverview(overview.proposalPage?.offset ?? 0));
      } catch {
        setError(text.loadFailed);
      }
    } catch {
      setError(text.clearEventsFailed);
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

  if (eventExplorer) return <EvolutionEventExplorer language={language} client={client} projects={projects} seed={eventExplorer} onBack={() => setEventExplorer(null)} />;

  return (
    <section className="settings-product-pane evolution-pane" aria-label={text.title}>
      <div className="evolution-pane-header">
        <div>
          <h2 className="settings-page-title">{text.title}</h2>
          <p className="evolution-pane-description">{text.description}</p>
        </div>
        <div className="evolution-pane-actions">
          <Button size="compact" onClick={() => void refresh(overview?.proposalPage?.offset ?? 0)} disabled={loading || busyAction !== null}>
            {text.refresh}
          </Button>
          <Button
            variant="primary"
            size="compact"
            onClick={() => void analyze()}
            disabled={loading || busyAction !== null || !overview?.captureEnabled || enriching}
            busy={busyAction === 'analyze' || enriching}
            busyLabel={enriching ? text.enriching : text.analyzing}
          >
            {settingsChanged ? text.saveAndAnalyze : text.analyze}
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
      {overview?.captureEnabled === false ? <p role="status">{text.analysisUnavailable}</p> : null}

      {overview && draft ? (
        <>
          <div className="evolution-stat-grid">
            <div className="evolution-stat-card evolution-event-stat">
              <button className="evolution-event-stat-link" type="button" onClick={() => setEventExplorer({ kind: '', range: '24h' })}>
                <span>{text.events24h}</span>
                <strong>{overview.stats.eventsLast24Hours.toLocaleString(language)}</strong>
                <small>{language === 'zh-CN' ? '查看事件明细 ›' : 'View event details ›'}</small>
              </button>
              <small>{language === 'zh-CN' ? '全部保留事件（按类型）' : 'All retained events by type'}</small>
              <div className="evolution-event-stat-breakdown">
                {(['error', 'behavior', 'performance'] as const).map((kind) => (
                  <button key={kind} type="button" onClick={() => setEventExplorer({ kind, range: 'all' })}>
                    {language === 'zh-CN' ? ({ error: '错误', behavior: '操作', performance: '性能' } as const)[kind] : ({ error: 'Errors', behavior: 'Behavior', performance: 'Performance' } as const)[kind]}{' '}
                    {overview.stats.eventCounts[kind].toLocaleString(language)}
                  </button>
                ))}
              </div>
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

          <details className="settings-product-section evolution-settings" aria-label={text.settingsTitle}>
            <summary className="evolution-section-heading">
              <strong>{text.settingsTitle}</strong>
              <small>{overview.settings.lastAnalysisAt ? text.lastAnalysis(formatTime(overview.settings.lastAnalysisAt, language)) : text.neverAnalyzed}</small>
            </summary>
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
              <Button variant="primary" size="compact" onClick={() => void saveSettings()} disabled={loading || busyAction !== null} busy={busyAction === 'save'} busyLabel={text.saving}>
                {text.saveSettings}
              </Button>
              <Button size="compact" onClick={() => void clearRawEvents()} disabled={loading || busyAction !== null}>
                {busyAction === 'clear-events' ? text.clearingEvents : text.clearEvents}
              </Button>
            </div>
          </details>

          <section className="settings-product-section evolution-section" aria-label={text.proposalsTitle}>
            <div className="evolution-section-heading">
              <strong>{text.proposalsTitle}</strong>
              <small>
                {overview.proposalPage
                  ? text.proposalPageStatus(overview.proposalPage.total ? overview.proposalPage.offset + 1 : 0, Math.min(overview.proposalPage.offset + overview.proposals.length, overview.proposalPage.total), overview.proposalPage.total)
                  : overview.proposals.length}
              </small>
            </div>
            {overview.proposalPage && overview.proposalPage.total > overview.proposalPage.limit ? (
              <div className="evolution-proposal-toolbar">
                <Button size="compact" disabled={loading || busyAction !== null || overview.proposalPage.offset === 0} onClick={() => void loadProposalPage(Math.max(0, overview.proposalPage!.offset - overview.proposalPage!.limit))}>
                  {text.previousPage}
                </Button>
                <Button
                  size="compact"
                  disabled={loading || busyAction !== null || overview.proposalPage.offset + overview.proposalPage.limit >= overview.proposalPage.total}
                  onClick={() => void loadProposalPage(overview.proposalPage!.offset + overview.proposalPage!.limit)}
                >
                  {text.nextPage}
                </Button>
              </div>
            ) : null}
            {overview.proposals.some(canCreateTask) ? (
              <div className="evolution-proposal-toolbar">
                <span>{text.targetProject}</span>
                {projects.length > 0 ? (
                  <AstraSelect
                    size="regular"
                    ariaLabel={text.targetProject}
                    value={selectedProjectId}
                    onChange={setSelectedProjectId}
                    options={[{ value: '', label: text.chooseProject }, ...projects.map((project) => ({ value: project.id, label: project.name }))]}
                  />
                ) : (
                  <small>{text.noProjects}</small>
                )}
              </div>
            ) : null}
            {overview.proposals.some((proposal) => proposal.category === 'memory' && !proposal.appliedAction && (proposal.status === 'pending' || proposal.status === 'accepted')) ? (
              <div className="evolution-proposal-toolbar">
                <span>{text.memoryScope}</span>
                <AstraSelect
                  size="regular"
                  ariaLabel={text.memoryScope}
                  value={validMemoryScope ? memoryScope : ''}
                  onChange={setMemoryScope}
                  options={[{ value: '', label: text.chooseMemoryScope }, { value: 'global', label: text.memoryGlobal }, ...projects.map((project) => ({ value: `project:${project.id}`, label: text.memoryProject(project.name) }))]}
                />
              </div>
            ) : null}
            {overview.proposals.length === 0 ? (
              <p className="evolution-empty">{text.emptyProposals}</p>
            ) : (
              <ul className="evolution-proposal-list">
                {overview.proposals.map((proposal) => (
                  <li key={proposal.id} className="evolution-proposal-card" data-status={proposal.status}>
                    <div className="evolution-proposal-meta">
                      <span className={`evolution-status-pill is-${proposal.status}`}>{proposal.status === 'accepted' && proposal.implementedAt ? text.observing : text.proposalStatus[proposal.status]}</span>
                      <span className="evolution-category-pill">{text.categories[proposal.category]}</span>
                      <span>{text.impact(Math.round(proposal.impactScore))}</span>
                      <span>{text.confidence(proposal.confidence)}</span>
                    </div>
                    <strong className="evolution-proposal-title">{proposal.title}</strong>
                    <p className="evolution-proposal-summary">{proposal.summary}</p>
                    {proposal.status === 'pending' && overview.enrichment?.pending.includes(proposal.id) ? (
                      <p className="evolution-ai-hint" role="status">
                        {text.enrichmentPending}
                      </p>
                    ) : null}
                    {proposal.status === 'pending' && overview.enrichment?.failed.includes(proposal.id) ? (
                      <p className="evolution-ai-hint" role="status">
                        {text.enrichmentFailed}
                      </p>
                    ) : null}
                    {proposal.status === 'accepted' && !proposal.implementedAt && proposal.appliedAction?.kind !== 'memory' ? (
                      <p className="evolution-verification" data-state="waiting">
                        {proposal.canMarkImplemented ? (proposal.appliedAction?.kind === 'task' ? text.taskWaitingImplementation : text.waitingImplementation) : text.manualFollowup}
                      </p>
                    ) : null}
                    {proposal.implementedAt && proposal.status === 'accepted' ? (
                      <p className="evolution-verification" data-state="waiting">
                        {text.implementationAt(formatTime(proposal.implementedAt, language))}
                        {proposal.verificationDueAt ? ` · ${text.observationWindow(formatTime(proposal.verificationDueAt, language))}` : ` · ${text.observingDue}`}
                      </p>
                    ) : null}
                    {proposal.verificationResult && typeof proposal.verificationResult.outcome === 'string' ? (
                      <p className="evolution-verification" data-state={proposal.verificationResult.outcome}>
                        <strong>{text.verificationTitle}：</strong>
                        {text.verificationOutcome[proposal.verificationResult.outcome as 'verified' | 'ineffective' | 'observing'] ?? proposal.verificationResult.outcome}
                        {typeof proposal.verificationResult.metric === 'string'
                          ? ` · ${text.verificationMetric(proposal.verificationResult.metric, proposal.verificationResult.baseline ?? text.unavailableMetric, proposal.verificationResult.current ?? text.unavailableMetric)}`
                          : ''}
                        {typeof proposal.verificationResult.baselineSampleCount === 'number' && typeof proposal.verificationResult.currentSampleCount === 'number'
                          ? ` · ${text.sampleCounts(proposal.verificationResult.baselineSampleCount, proposal.verificationResult.currentSampleCount)}`
                          : ''}
                        {proposal.verificationResult.outcome === 'observing' &&
                        (proposal.verificationResult.baselineSampleCount === 0 || proposal.verificationResult.currentSampleCount === 0 || typeof proposal.verificationResult.note === 'string')
                          ? ` · ${text.insufficientSamples}`
                          : ''}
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
                      <details>
                        <summary>{text.evidenceData}</summary>
                        <pre>{JSON.stringify(proposal.evidence, null, 2)}</pre>
                      </details>
                    </details>
                    {taskError?.proposalId === proposal.id ? (
                      <p className="evolution-error" role="alert">
                        {taskError.message}
                      </p>
                    ) : null}
                    <div className="evolution-proposal-actions">
                      {proposal.appliedAction?.kind === 'task' ? (
                        <>
                          <Button
                            variant="primary"
                            size="compact"
                            aria-label={`${text.develop} · ${taskLabel(proposal.appliedAction)}`}
                            disabled={loading || busyAction !== null || proposal.appliedAction.unavailable}
                            onClick={() => void openProposalTask(proposal, 'development')}
                          >
                            {busyAction === `development:${proposal.id}` ? text.opening : text.develop}
                          </Button>
                          <Button
                            size="compact"
                            aria-label={`${text.viewTask} · ${taskLabel(proposal.appliedAction)}`}
                            disabled={loading || busyAction !== null || proposal.appliedAction.unavailable}
                            onClick={() => void openProposalTask(proposal, 'details')}
                          >
                            {busyAction === `details:${proposal.id}` ? text.opening : text.viewTask}
                          </Button>
                          <span className="evolution-applied-task">{proposal.appliedAction.unavailable ? `${taskLabel(proposal.appliedAction)} · ${text.taskUnavailable}` : text.taskCreated(taskLabel(proposal.appliedAction))}</span>
                        </>
                      ) : proposal.appliedAction?.kind === 'memory' ? (
                        <span className="evolution-applied-task">{text.memoryCreated(proposal.appliedAction.memoryKey)}</span>
                      ) : null}
                      {proposal.category === 'memory' && (proposal.status === 'pending' || proposal.status === 'accepted') && !proposal.appliedAction ? (
                        <Button variant="primary" size="compact" disabled={loading || busyAction !== null || !validMemoryScope} onClick={() => void writeProposalMemory(proposal)}>
                          {busyAction === `memory:${proposal.id}` ? text.writingMemory : text.writeMemory}
                        </Button>
                      ) : null}
                      {canCreateTask(proposal) ? (
                        <Button variant="primary" size="compact" disabled={loading || busyAction !== null || !selectedProjectId} onClick={() => void openProposalTask(proposal, 'create')}>
                          {busyAction === `create:${proposal.id}` ? text.creatingTask : selectedProject ? `${text.createTask} · ${selectedProject.name}` : text.createTask}
                        </Button>
                      ) : null}
                      {proposal.status === 'pending' ? (
                        <>
                          <Button size="compact" disabled={loading || busyAction !== null} onClick={() => void reviewProposal(proposal, 'accepted')}>
                            {busyAction === `proposal:${proposal.id}` ? text.reviewBusy : proposal.category === 'skill' ? text.accept : text.acceptOnly}
                          </Button>
                          <Button size="compact" disabled={loading || busyAction !== null} onClick={() => void reviewProposal(proposal, 'dismissed')}>
                            {text.dismiss}
                          </Button>
                          <Button size="compact" disabled={loading || busyAction !== null} onClick={() => void reviewProposal(proposal, 'rejected')}>
                            {text.reject}
                          </Button>
                        </>
                      ) : null}
                      {proposal.canMarkImplemented && proposal.status === 'accepted' && !proposal.implementedAt ? (
                        <Button size="compact" disabled={loading || busyAction !== null} onClick={() => void markImplemented(proposal)}>
                          {busyAction === `implement:${proposal.id}` ? text.markingImplemented : text.markImplemented}
                        </Button>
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
                        <Button size="compact" disabled={loading || busyAction !== null} onClick={() => void updateCluster(cluster, 'ignored')}>
                          {text.ignore}
                        </Button>
                      ) : (
                        <Button size="compact" disabled={loading || busyAction !== null} onClick={() => void updateCluster(cluster, 'active')}>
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
