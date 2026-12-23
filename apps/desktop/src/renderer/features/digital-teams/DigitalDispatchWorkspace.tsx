import { useEffect, useRef, useState } from 'react';
import {
  compileDigitalDispatchPlan,
  digitalDispatchTemplateEligible,
  digitalDispatchMaximumWorkItems,
  parseDigitalDispatchDraft,
  type DigitalDispatchDraft,
  type DigitalDispatchTriageDecision,
  type DigitalTeamWorkflowRunRecord,
  type DigitalTeamWorkflowTemplateRecord,
} from '@astra/shared';
import { AstraSelect } from '../../AstraSelect.js';
import { Button } from '../../ui/Button.js';
import { SettingsModelSelect } from '../../settings/SettingsModelSelect.js';
import { useTextModelCatalog } from '../integrations/useTextModelCatalog.js';
import { ModalPortal } from '../../ui/ModalPortal.js';
import { XIcon as X } from '@phosphor-icons/react/dist/csr/X';
import type { DashboardClient } from '../../dashboardClient.js';
import type { ProjectRecord } from '../projects/projectContracts.js';
import type { DigitalDispatchItem, DigitalTeamRunProjection } from './digitalTeamApiClient.js';
import { digitalTeamRunStatusLabel, getDigitalTeamRunBlocker } from './digitalTeamRunPresentation.js';
import './digitalDispatch.css';

type Entry = { run: DigitalTeamWorkflowRunRecord; projection?: DigitalTeamRunProjection; detailFailed?: boolean };
type Work = DigitalDispatchDraft['work'][number];
// 按当前 API 客户端隔离的临时返回点，不写正式数据或永久保存草稿。
const returnPoints = new WeakMap<DashboardClient, { taskId: string; scrollTop: number }>();
const intakeCache = new WeakMap<DashboardClient, { intents: Record<string, string>; modelId: string }>();
const draftCache = new WeakMap<DashboardClient, { projectId: string; goal: string; acceptance: string; draft: DigitalDispatchDraft | null; operationSeed: string; analysisNote: string }>();

/** 目标入口不直接调用员工；批准后交给同一耐久流程内核。 */
export function DigitalDispatchWorkspace({
  client,
  projects,
  templates,
  entries,
  loading,
  onOpenRun,
  onCreated,
  onOpenRecords,
  zh,
}: {
  client: DashboardClient | null;
  projects: ProjectRecord[];
  templates: DigitalTeamWorkflowTemplateRecord[];
  entries: Entry[];
  loading: boolean;
  onOpenRun(run: DigitalTeamWorkflowRunRecord, nodeId?: string): void;
  onCreated(projection: DigitalTeamRunProjection): void;
  onOpenRecords(): void;
  zh: boolean;
}) {
  const cached = client ? draftCache.get(client) : undefined;
  const cachedIntake = client ? intakeCache.get(client) : undefined;
  const boardRef = useRef<HTMLElement>(null);
  const contextScrollRef = useRef<HTMLDivElement>(null);
  const newDraftOrigin = useRef('');
  const [composerOpen, setComposerOpen] = useState(false);
  const [taskListOpen, setTaskListOpen] = useState(true);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [intents, setIntents] = useState<Record<string, string>>(cachedIntake?.intents ?? {});
  const intentKey = expanded ?? 'global';
  const intentText = intents[intentKey] ?? '';
  const setIntentText = (value: string) => setIntents((previous) => ({ ...previous, [intentKey]: value }));
  const [triage, setTriage] = useState<DigitalDispatchTriageDecision | null>(null);
  const [appendTarget, setAppendTarget] = useState<{ taskId: string; expectedTaskUpdatedAt: string } | null>(null);
  const [manualRouting, setManualRouting] = useState(false);
  const [receipt, setReceipt] = useState('');
  useEffect(() => {
    if (triage || manualRouting || receipt || expanded) {
      const node = contextScrollRef.current;
      if (node) node.scrollTop = node.scrollHeight;
    }
  }, [triage, manualRouting, receipt, expanded]);
  const [projectId, setProjectId] = useState(cached?.projectId ?? '');
  const [goal, setGoal] = useState(cached?.goal ?? '');
  const [acceptance, setAcceptance] = useState(cached?.acceptance ?? '');
  const [draft, setDraft] = useState<DigitalDispatchDraft | null>(cached?.draft ?? null);
  const [busy, setBusy] = useState<'analyze' | 'create' | 'start' | 'accept' | 'control' | 'triage' | 'append' | null>(null);
  const { models, loading: modelLoading, failed: modelError, isAvailable: isAnalysisModelAvailable } = useTextModelCatalog(client?.knowledge?.listModels);
  const [modelSelection, setModelSelection] = useState({ client, id: cachedIntake?.modelId ?? '' });
  const modelId = modelSelection.client === client ? modelSelection.id : (cachedIntake?.modelId ?? '');
  const modelReady = isAnalysisModelAvailable(modelId);
  const setModelId = (id: string) => {
    if (!id || isAnalysisModelAvailable(id)) setModelSelection({ client, id });
  };
  const [items, setItems] = useState<DigitalDispatchItem[]>([]);
  const [listError, setListError] = useState(false);
  const [staleProjects, setStaleProjects] = useState<string[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [operationSeed, setOperationSeed] = useState(cached?.operationSeed ?? '');
  const projectKey = JSON.stringify(projects.map((p) => p.id).sort());
  useEffect(() => {
    if (client) intakeCache.set(client, { intents, modelId });
  }, [client, intents, modelId]);
  useEffect(() => {
    let active = true;
    let reading = false;
    const ids: string[] = JSON.parse(projectKey);
    setListLoading(true);
    setItems((previous) => previous.filter((i) => ids.includes(i.projectId)));
    setStaleProjects((previous) => previous.filter((id) => ids.includes(id)));
    setListError(false);
    const refresh = async () => {
      if (reading) return;
      reading = true;
      try {
        if (!client?.loadDigitalDispatch) {
          if (active) {
            setListError(true);
            setStaleProjects(ids);
          }
          return;
        }
        const res = await Promise.allSettled(ids.map((id) => client.loadDigitalDispatch(id)));
        if (active) {
          const failed = ids.filter((_, index) => res[index].status === 'rejected');
          setListError(failed.length > 0);
          setStaleProjects(failed);
          setItems((previous) => [...previous.filter((i) => failed.includes(i.projectId)), ...res.flatMap((r, index) => (r.status === 'fulfilled' ? r.value.filter((i) => i.projectId === ids[index]) : []))]);
        }
      } finally {
        reading = false;
        if (active) setListLoading(false);
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 15000);
    let eventTimer: number | undefined;
    const subscription = client?.subscribeEvents?.(
      (event) => {
        if (event.type.includes('digital_team')) {
          window.clearTimeout(eventTimer);
          eventTimer = window.setTimeout(() => void refresh(), 200);
        }
      },
      (state) => {
        if (state === 'connected') void refresh();
      },
    );
    return () => {
      active = false;
      subscription?.();
      window.clearTimeout(eventTimer);
      window.clearInterval(timer);
    };
  }, [client, projectKey, revision]);
  const [approved, setApproved] = useState(false);
  const [error, setError] = useState('');
  const [analysisNote, setAnalysisNote] = useState(cached?.analysisNote ?? '');
  const [accepting, setAccepting] = useState<string | null>(null);
  useEffect(() => {
    if (client) draftCache.set(client, { projectId, goal, acceptance, draft, operationSeed, analysisNote });
  }, [client, projectId, goal, acceptance, draft, operationSeed, analysisNote]);
  useEffect(() => {
    if (!client || listLoading) return;
    const point = returnPoints.get(client);
    if (!point) return;
    returnPoints.delete(client);
    if (!items.some((i) => i.taskId === point.taskId)) return;
    const scroll = boardRef.current?.closest('.collaboration-body');
    if (scroll) scroll.scrollTop = point.scrollTop;
    setExpanded(point.taskId);
    setTimelineOpen(true);
  }, [client, listLoading, items]);
  function openEvidence(taskId: string, run: DigitalTeamWorkflowRunRecord, nodeId?: string) {
    if (client) returnPoints.set(client, { taskId, scrollTop: boardRef.current?.closest('.collaboration-body')?.scrollTop ?? 0 });
    onOpenRun(run, nodeId);
  }

  const contextProject = items.find((i) => i.taskId === expanded)?.projectId;
  const effectiveProject = (!composerOpen && contextProject) || (projects.some((p) => p.id === projectId) ? projectId : projects.length === 1 ? projects[0].id : '');
  const available = templates.filter((item) => digitalDispatchTemplateEligible(effectiveProject, item, templates));
  const roots = items.map((item) => {
    const latest = item.projection?.runId ? item.runs.find((r) => r.id === item.projection!.runId) : [...item.runs].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    const entry = latest ? entries.find((e) => e.run.id === latest.id) : undefined;
    return { item, plan: item.draft, run: entry?.run ?? latest, projection: entry?.projection, detailFailed: entry?.detailFailed };
  });
  const inputReady = Boolean(effectiveProject && goal.trim() && acceptance.trim());
  function changeGoal(next: string, nextAcceptance = acceptance) {
    setGoal(next);
    setAcceptance(nextAcceptance);
    setDraft(null);
    setApproved(false);
    setError('');
    setAnalysisNote('');
  }
  function update(next: DigitalDispatchDraft) {
    setDraft(next);
    setOperationSeed(crypto.randomUUID());
    setApproved(false);
    setError('');
  }
  function updateWork(id: string, changes: Partial<Work>) {
    if (draft) update({ ...draft, work: draft.work.map((item) => (item.id === id ? { ...item, ...changes } : item)) });
  }
  function manual() {
    setAnalysisNote(zh ? '手工草案，尚未由模型分析。请填写各团队真正需要交付的成果。' : 'Manual draft, not analyzed by a model. Specify each team’s deliverable.');
    update({ projectId: effectiveProject, goal: goal.trim(), acceptance: acceptance.trim(), work: [] });
  }
  function append() {
    if (!draft || !available.length || draft.work.length >= digitalDispatchMaximumWorkItems) return;
    const template = available[0];
    update({ ...draft, work: [...draft.work, { id: `work-${crypto.randomUUID()}`, title: '', templateId: template.id, templateRevision: template.revision, dependsOn: [], deliverable: '' }] });
  }
  async function analyze() {
    if (!client?.analyzeDigitalDispatch || busy || !inputReady || !isAnalysisModelAvailable(modelId)) return;
    setBusy('analyze');
    setError('');
    setApproved(false);
    try {
      const result = await client.analyzeDigitalDispatch({ projectId: effectiveProject, goal: goal.trim(), acceptance: acceptance.trim(), modelId });
      update(parseDigitalDispatchDraft(result));
      setAnalysisNote(zh ? '模型建议，执行前请核对团队、交付物及前置依赖。' : 'Model recommendation. Review teams, outputs and dependencies before execution.');
    } catch (err) {
      setError(err instanceof Error ? err.message : zh ? '分析失败，可手工分工。' : 'Analysis failed; create a manual draft.');
    } finally {
      setBusy(null);
    }
  }
  let invalid = '';
  if (draft) {
    try {
      compileDigitalDispatchPlan(draft, templates);
    } catch (err) {
      invalid = err instanceof Error ? err.message : zh ? '分工无效' : 'Invalid plan';
    }
  }
  async function create() {
    if (!client?.confirmDigitalDispatch || !draft || invalid || busy || !approved) return;
    setBusy('create');
    setError('');
    try {
      const saved = await client.confirmDigitalDispatch(draft, operationSeed);
      setItems((previous) => [...previous.filter((i) => i.taskId !== saved.taskId), { ...saved, draft, runs: [] }]);
      setRevision((r) => r + 1);
      setComposerOpen(false);
      newDraftOrigin.current = '';
      setIntentText('');
      setTriage(null);
      setAppendTarget(null);
      setManualRouting(false);
      setReceipt(zh ? '总任务已保存，等待你明确启动。' : 'Objective saved. Awaiting your explicit start.');
      setExpanded(saved.taskId);
      setTimelineOpen(true);
      setTaskListOpen(true);
      setDraft(null);
      setGoal('');
      setAcceptance('');
      setApproved(false);
      setAnalysisNote('');
    } catch (err) {
      setError(err instanceof Error ? err.message : zh ? '确认失败，请先在目标看板核对；可重试同一次确认。' : 'Confirmation failed; check the board before retrying the same confirmation.');
    } finally {
      setBusy(null);
    }
  }
  async function start(item: DigitalDispatchItem) {
    if (!client || busy || item.runs.length) return;
    setBusy('start');
    setError('');
    try {
      const fresh = await client.loadDigitalDispatch(item.projectId);
      const current = fresh.find((i) => i.taskId === item.taskId);
      if (!current || current.runs.length || current.templateRevision !== item.templateRevision || current.taskUpdatedAt !== item.taskUpdatedAt)
        throw new Error(zh ? '任务或运行已变化，请刷新看板。' : 'Task or run changed. Refresh the board.');
      const projection = await client.createDigitalTeamRun(item.projectId, {
        taskId: item.taskId,
        expectedTaskUpdatedAt: item.taskUpdatedAt,
        templateId: item.templateId,
        templateRevision: item.templateRevision,
        title: item.title,
        description: item.description,
        taskFacts: {},
        permissionMode: 'read-only',
      });
      setItems((previous) => previous.map((i) => (i.taskId === item.taskId ? { ...i, projection: undefined, runs: [projection.run] } : i)));
      onCreated(projection);
      setRevision((r) => r + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : zh ? '启动失败，请核对实际状态。' : 'Start failed. Check actual state.');
      setRevision((r) => r + 1);
    } finally {
      setBusy(null);
    }
  }
  async function accept(projection: DigitalTeamRunProjection) {
    const run = projection.run;
    const attempt = projection.currentAttempts.find((a) => a.nodeId === 'dispatch_acceptance' && a.status === 'waiting');
    if (!client || busy || !attempt?.execution?.wait || accepting !== attempt.id || run.controlState !== 'running') return;
    setBusy('accept');
    setError('');
    try {
      const next = await client.decideDigitalTeamApproval(run.id, attempt.nodeId, attempt.attempt, {
        approved: true,
        reason: zh ? '总任务成果已核对' : 'Objective deliverables reviewed',
        expectedRevision: run.revision,
        waitId: attempt.execution.wait.id,
        inputSha256: attempt.inputSha256,
        eventKey: attempt.execution.wait.eventKey,
        response: { approved: true },
      });
      setItems((previous) => previous.map((item) => (item.runs.some((r) => r.id === next.run.id) ? { ...item, projection: undefined, runs: item.runs.map((r) => (r.id === next.run.id ? next.run : r)) } : item)));
      onCreated(next);
      setAccepting(null);
      setRevision((r) => r + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : zh ? '验收未提交，请核对状态。' : 'Acceptance not submitted. Check state.');
    } finally {
      setBusy(null);
    }
  }
  async function control(run: DigitalTeamWorkflowRunRecord) {
    if (!client || busy) return;
    setBusy('control');
    setError('');
    try {
      const next = await client.controlDigitalTeamRun(run.id, { state: run.controlState === 'paused' ? 'running' : 'paused', expectedRevision: run.revision });
      setItems((previous) => previous.map((item) => (item.runs.some((r) => r.id === next.run.id) ? { ...item, projection: undefined, runs: item.runs.map((r) => (r.id === next.run.id ? next.run : r)) } : item)));
      onCreated(next);
      setRevision((r) => r + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : zh ? '未能调整派发状态' : 'Could not update dispatch state');
    } finally {
      setBusy(null);
    }
  }
  function selectContext(taskId: string | null) {
    if (busy) return;
    setExpanded(taskId);
    setTimelineOpen(Boolean(taskId));
    if (taskId !== expanded) clearRoute();
  }
  function clearRoute() {
    setTriage(null);
    setAppendTarget(null);
    setManualRouting(false);
    setReceipt('');
    setError('');
  }
  async function analyzeIntent() {
    if (!client?.triageDigitalDispatch || busy || !intentText.trim() || !effectiveProject || !isAnalysisModelAvailable(modelId)) return;
    setBusy('triage');
    clearRoute();
    try {
      const result = await client.triageDigitalDispatch(effectiveProject, { text: intentText.trim(), modelId });
      setTriage(result);
      if (result.kind === 'existing' && result.taskId && result.expectedTaskUpdatedAt && items.some((i) => i.projectId === effectiveProject && i.taskId === result.taskId))
        setAppendTarget({ taskId: result.taskId, expectedTaskUpdatedAt: result.expectedTaskUpdatedAt });
      else if (result.kind !== 'new') setManualRouting(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : zh ? '分析失败，可手工选择去向。' : 'Analysis failed. Choose a destination manually.');
      setManualRouting(true);
    } finally {
      setBusy(null);
    }
  }
  async function appendIntent() {
    if (!client?.appendDigitalDispatch || busy || !appendTarget || !intentText.trim() || !items.some((i) => i.taskId === appendTarget.taskId && i.projectId === effectiveProject)) return;
    const input = { ...appendTarget, text: intentText.trim() };
    // 相同任务/时间戳/文本保持同一幂等命令，即使回执暂时丢失也不重复写入。
    const seed = JSON.stringify([effectiveProject, input.taskId, input.expectedTaskUpdatedAt, input.text]);
    setBusy('append');
    setError('');
    try {
      const saved = await client.appendDigitalDispatch(effectiveProject, input, seed);
      if (saved.taskId !== input.taskId || !saved.id) throw new Error(zh ? '补充回执无法核对，请保留原输入并重试。' : 'Supplement receipt could not be verified. Retry the original input.');
      setItems((previous) => previous.map((i) => (i.taskId === saved.taskId ? { ...i, taskUpdatedAt: saved.taskUpdatedAt, supplements: [...(i.supplements ?? []).filter((x) => x.id !== saved.id), saved] } : i)));
      setExpanded(saved.taskId);
      setTimelineOpen(true);
      setTaskListOpen(true);
      setIntentText('');
      setTriage(null);
      setAppendTarget(null);
      setManualRouting(false);
      setReceipt(zh ? '补充已保存到原任务。当前冻结的分工和执行保持不变。' : 'Supplement saved. The frozen workflow and current execution are unchanged.');
      setRevision((r) => r + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : zh ? '补充未确认，请保留输入并重试。' : 'Supplement not confirmed. Keep the input and retry.');
    } finally {
      setBusy(null);
    }
  }
  async function newIntent(useSuggestion: boolean) {
    if (!intentText.trim() || busy) return;
    const origin = JSON.stringify([intentKey, effectiveProject, intentText.trim(), useSuggestion]);
    if (newDraftOrigin.current === origin) {
      setComposerOpen(true);
      return;
    }
    newDraftOrigin.current = origin;
    const nextGoal = useSuggestion && triage?.kind === 'new' && triage.goal ? triage.goal : intentText.trim();
    const nextAcceptance = useSuggestion && triage?.kind === 'new' && triage.acceptance ? triage.acceptance : '';
    setProjectId(effectiveProject);
    setGoal(nextGoal);
    setAcceptance(nextAcceptance);
    setDraft(null);
    setApproved(false);
    setError('');
    setAnalysisNote('');
    setComposerOpen(true);
    if (useSuggestion && nextAcceptance && client?.analyzeDigitalDispatch && isAnalysisModelAvailable(modelId)) {
      setBusy('analyze');
      try {
        const result = await client.analyzeDigitalDispatch({ projectId: effectiveProject, goal: nextGoal, acceptance: nextAcceptance, modelId });
        update(parseDigitalDispatchDraft(result));
        setAnalysisNote(zh ? '模型建议，执行前请核对团队、交付物及前置依赖。' : 'Model recommendation. Review teams, outputs and dependencies before execution.');
      } catch (err) {
        setError(err instanceof Error ? err.message : zh ? '分工建议未获取，可手工填写。' : 'Could not get assignments. Create the plan manually.');
      } finally {
        setBusy(null);
      }
    }
  }
  const groups = [
    { key: 'decision', title: zh ? '待我决定' : 'Needs my decision' },
    { key: 'blocked', title: zh ? '受阻' : 'Blocked' },
    { key: 'running', title: zh ? '进行中' : 'In progress' },
    { key: 'ready', title: zh ? '待启动' : 'Not started' },
    { key: 'paused', title: zh ? '已暂停' : 'Paused' },
    { key: 'completed', title: zh ? '已完成' : 'Completed' },
    { key: 'cancelled', title: zh ? '已取消' : 'Cancelled' },
  ];
  const rows = roots
    .map(({ item, run, projection, plan, detailFailed }) => {
      const completed = item.projection?.counts.completed ?? plan.work.filter((w) => projection?.currentAttempts.some((a) => a.nodeId === w.id && a.status === 'succeeded')).length;
      const review = expanded === item.taskId;
      const acceptanceAttempt = projection?.currentAttempts.find((a) => a.nodeId === 'dispatch_acceptance' && a.status === 'waiting');
      const authoritativeStatus =
        item.projection &&
        (zh
          ? { ready: '已批准 · 待启动', running: '执行中', paused: '已暂停', blocked: '受阻 / 待核对', waiting_confirmation: '待确认', completed: '已完成', cancelled: '已取消' }
          : { ready: 'Approved · Not started', running: 'Running', paused: 'Paused', blocked: 'Blocked / Unknown', waiting_confirmation: 'Needs confirmation', completed: 'Completed', cancelled: 'Cancelled' })[item.projection.status];
      const lines = plan.work.map((work) => {
        const attempt = projection?.currentAttempts.find((a) => a.nodeId === work.id);
        const authoritative = item.projection?.work.find((w) => w.id === work.id);
        const childId = authoritative ? authoritative.runId : attempt?.execution?.childRunId;
        const child = childId ? entries.find((e) => e.run.id === childId && (!authoritative?.taskId || e.run.taskId === authoritative.taskId)) : undefined;
        const blocker = child?.projection && getDigitalTeamRunBlocker(child.projection, zh);
        return { work, attempt, child, blocker, authoritative };
      });
      const blocked =
        item.projection?.counts.blocked ??
        lines.filter(({ attempt, child, blocker }) => blocker || ['failed', 'outcome_unknown', 'changes_requested'].includes(attempt?.status ?? '') || ['failed', 'outcome_unknown'].includes(child?.run.status ?? '')).length;
      const waiting =
        item.projection?.counts.waitingConfirmation ??
        lines.filter(
          ({ attempt, child, blocker }) =>
            !blocker &&
            (attempt?.status === 'awaiting_approval' ||
              ['awaiting_final_approval', 'awaiting_plan_approval'].includes(child?.run.status ?? '') ||
              child?.projection?.currentAttempts.some(
                (a) =>
                  a.status === 'awaiting_approval' ||
                  (a.status === 'waiting' && (a.execution?.wait?.kind === 'tool_approval' || child.run.definitionSnapshot.nodes.some((n) => n.id === a.nodeId && n.type === 'await' && n.data.mode === 'human'))),
              )),
        ).length;

      const terminalStatus = item.projection?.status === 'completed' || item.projection?.status === 'cancelled' ? item.projection.status : !item.projection && ['completed', 'cancelled'].includes(run?.status ?? '') ? run?.status : null;
      const category =
        terminalStatus ??
        (acceptanceAttempt || waiting > 0 || item.projection?.status === 'waiting_confirmation'
          ? 'decision'
          : blocked > 0 || item.projection?.status === 'blocked' || ['failed', 'outcome_unknown'].includes(run?.status ?? '')
            ? 'blocked'
            : !run
              ? 'ready'
              : item.projection?.status === 'paused' || run.controlState === 'paused'
                ? 'paused'
                : 'running');
      const specific = lines.find((line) => line.blocker || line.authoritative?.status === 'blocked');
      const blockedReason = specific?.blocker
        ? `${specific.work.title}：${specific.blocker.reason}`
        : specific
          ? `${specific.work.title} · ${zh ? '需要核对结果' : 'Needs review'}`
          : zh
            ? '执行受阻，点击查看原因'
            : 'Blocked; review details';
      const activeLine = lines.find((l) => l.authoritative?.status === 'running' || l.attempt?.status === 'active');
      const status =
        category === 'decision'
          ? acceptanceAttempt
            ? zh
              ? '待总验收'
              : 'Needs acceptance'
            : zh
              ? '待确认'
              : 'Needs confirmation'
          : category === 'blocked'
            ? zh
              ? '受阻 / 待核对'
              : 'Blocked / Unknown'
            : (authoritativeStatus ?? (run ? digitalTeamRunStatusLabel(run, zh) : zh ? '待启动' : 'Not started'));
      const summary =
        category === 'blocked'
          ? blockedReason
          : category === 'decision'
            ? `${acceptanceAttempt ? (zh ? '团队交付已汇总，等待你的最终验收' : 'Deliverables ready for final acceptance') : zh ? '有团队等待你的确认' : 'A team needs your confirmation'}${blocked > 0 ? ` · ${zh ? '另有受阻：' : 'Also blocked: '}${blockedReason}` : ''}`
            : category === 'ready'
              ? zh
                ? '分工已批准，尚未启动'
                : 'Plan approved, not started'
              : category === 'completed'
                ? zh
                  ? '总任务已通过验收'
                  : 'Objective accepted'
                : category === 'paused'
                  ? zh
                    ? '后续派发已暂停'
                    : 'Further dispatch paused'
                  : category === 'cancelled'
                    ? zh
                      ? '运行已取消'
                      : 'Run cancelled'
                    : (!projection && !item.projection) || detailFailed
                      ? zh
                        ? '进展待核对'
                        : 'Progress needs review'
                      : activeLine
                        ? zh
                          ? `正在处理：${activeLine.work.title}`
                          : `In progress: ${activeLine.work.title}`
                        : zh
                          ? '已启动，等待后续分工'
                          : 'Started, awaiting next assignment';
      const progress = `${projection || item.projection ? completed : !run ? 0 : '—'}/${plan.work.length}`;
      return { item, run, projection, plan, detailFailed, completed, review, acceptanceAttempt, lines, blocked, waiting, status, summary, progress, category };
    })
    .sort((a, b) => (b.run?.updatedAt ?? b.item.taskUpdatedAt).localeCompare(a.run?.updatedAt ?? a.item.taskUpdatedAt));
  const selected = rows.find((row) => row.item.taskId === expanded);
  const selectedProjectItems = items.filter((item) => item.projectId === effectiveProject);
  const metrics = [
    { key: 'all', label: zh ? '任务总数' : 'Total', count: rows.length },
    { key: 'running', label: zh ? '进行中' : 'In progress', count: rows.filter((r) => r.category === 'running').length },
    { key: 'decision', label: zh ? '待我决定' : 'Needs decision', count: rows.filter((r) => r.category === 'decision').length },
    { key: 'blocked', label: zh ? '受阻' : 'Blocked', count: rows.filter((r) => r.category === 'blocked').length },
    { key: 'completed', label: zh ? '已完成' : 'Completed', count: rows.filter((r) => r.category === 'completed').length },
  ];
  const verifiedWork = rows.filter((r) => !staleProjects.includes(r.item.projectId) && (r.projection || r.item.projection || !r.run));
  const workDone = verifiedWork.reduce((sum, r) => sum + r.completed, 0),
    workTotal = verifiedWork.reduce((sum, r) => sum + r.plan.work.length, 0);
  return (
    <>
      <section ref={boardRef} className="dispatch-board dispatch-command-board" aria-label={zh ? '数字协作工作台' : 'Collaboration desk'}>
        <header className="dispatch-home-header">
          <div>
            <h1>{zh ? '数字协作' : 'Digital collaboration'}</h1>
            <p>{zh ? '说出目标，跟踪团队执行，并在需要时做决定。' : 'Describe objectives, follow team progress and decide when needed.'}</p>
          </div>
          <div className="dispatch-home-actions">
            <Button className="dispatch-secondary-link" onClick={onOpenRecords}>
              {zh ? '执行记录' : 'Execution records'}
            </Button>
            <Button aria-expanded={taskListOpen} onClick={() => setTaskListOpen((open) => !open)}>
              {taskListOpen ? (zh ? '收起任务列表' : 'Hide tasks') : zh ? '展开任务列表' : 'Show tasks'}
            </Button>
          </div>
        </header>
        <section className="dispatch-overview" aria-label={zh ? '任务数量与进度' : 'Task counts and progress'}>
          {metrics.map((metric) => (
            <div key={metric.key} data-kind={metric.key}>
              <span>{metric.label}</span>
              <strong>{listLoading && !rows.length ? '—' : metric.count}</strong>
            </div>
          ))}
          <div className="dispatch-overview-progress">
            <span>{zh ? '工作线完成' : 'Workstreams complete'}</span>
            <strong>
              {workTotal ? `${workDone}/${workTotal}` : '—'}
              {rows.length !== verifiedWork.length ? <small>{zh ? ' · 已核实' : ' · verified'}</small> : null}
            </strong>
            {workTotal ? <progress max={workTotal} value={workDone} aria-label={zh ? '已核实工作线完成数' : 'Verified workstream completion'} /> : null}
          </div>
        </section>
        {listError ? (
          <p role="alert" className="collaboration-warning">
            {zh ? '部分项目刷新失败，旧记录已标注。' : 'Some projects could not be refreshed; stale records are marked.'}
            <Button size="compact" onClick={() => setRevision((r) => r + 1)}>
              {zh ? '刷新' : 'Refresh'}
            </Button>
          </p>
        ) : null}
        <div className="dispatch-workspace-grid" data-sidebar={taskListOpen ? 'open' : 'closed'}>
          <section className="dispatch-center" aria-label={zh ? '任务沟通与输入' : 'Task communication and input'}>
            <div ref={contextScrollRef} className="dispatch-context-scroll" aria-label={zh ? '当前任务上下文' : 'Current task context'}>
              {selected ? (
                <div className="dispatch-message-thread">
                  <header>
                    <h2>{selected.item.title || selected.plan.goal}</h2>
                    <p>
                      {projects.find((p) => p.id === selected.item.projectId)?.name ?? selected.item.projectId} · {selected.status}
                    </p>
                  </header>
                  <article className="dispatch-message dispatch-message-user">
                    <small>{zh ? '你 · 初始指令' : 'You · Initial instruction'}</small>
                    <p>{selected.plan.goal}</p>
                    <p>
                      {zh ? '验收标准：' : 'Acceptance: '}
                      {selected.plan.acceptance}
                    </p>
                  </article>
                  <article className="dispatch-message dispatch-message-system">
                    <small>{zh ? '真实任务状态' : 'Verified task status'}</small>
                    <p>
                      {selected.summary} · {selected.progress}
                    </p>
                    <Button
                      size="compact"
                      onClick={() => {
                        setTaskListOpen(true);
                        setTimelineOpen(true);
                      }}
                    >
                      {zh ? '查看任务进度' : 'View task progress'}
                    </Button>
                  </article>
                  {(selected.item.supplements ?? []).map((note) => (
                    <article key={note.id} className="dispatch-message dispatch-message-user">
                      <small>
                        {zh ? '你 · 补充指令' : 'You · Supplement'} · {new Date(note.createdAt).toLocaleString(zh ? 'zh-CN' : 'en-US')}
                      </small>
                      <p>{note.text}</p>
                      <small>{zh ? '已保存到原任务，冻结分工不变。' : 'Saved to existing objective; frozen plan unchanged.'}</small>
                    </article>
                  ))}
                </div>
              ) : !triage && !manualRouting && !receipt ? (
                <div className="dispatch-context-empty">
                  <h2>{zh ? '今天想完成什么？' : 'What would you like to accomplish?'}</h2>
                  <p>{zh ? '在下方说出任务。系统会分析新建或关联到原任务，由你确认。' : 'Describe the work below. The system suggests a new or existing task, and you confirm.'}</p>
                </div>
              ) : null}
              {triage || manualRouting ? (
                <article className="dispatch-message dispatch-message-user">
                  <small>{zh ? '你 · 本次输入' : 'You · Current instruction'}</small>
                  <p>{intentText}</p>
                </article>
              ) : null}
              {triage || manualRouting ? (
                <div className="dispatch-route-review dispatch-message dispatch-message-system" aria-label={zh ? '去向确认' : 'Routing confirmation'}>
                  {triage ? (
                    <p>
                      <strong>
                        {triage.kind === 'new' ? (zh ? '建议新建任务' : 'New objective suggested') : triage.kind === 'existing' ? (zh ? '建议补充已有任务' : 'Existing objective suggested') : zh ? '暂不能确定去向' : 'Routing is ambiguous'}
                      </strong>{' '}
                      · {triage.reason}
                    </p>
                  ) : (
                    <p>{zh ? '选择新建任务或明确追加到哪个已有目标。' : 'Choose a new task or an existing objective.'}</p>
                  )}
                  <div className="dispatch-route-actions">
                    {triage?.kind === 'new' ? (
                      <Button disabled={Boolean(busy)} variant="primary" onClick={() => newIntent(true)}>
                        {zh ? '新建并生成分工' : 'Create and plan teams'}
                      </Button>
                    ) : null}
                    <Button disabled={Boolean(busy)} onClick={() => newIntent(false)}>
                      {zh ? '手工新建任务' : 'Create manually'}
                    </Button>
                    {selectedProjectItems.length ? (
                      <>
                        <AstraSelect
                          size="regular"
                          ariaLabel={zh ? '追加到已有任务' : 'Append to objective'}
                          value={appendTarget?.taskId ?? ''}
                          options={[{ value: '', label: zh ? '选择已有目标' : 'Choose existing objective' }, ...selectedProjectItems.map((i) => ({ value: i.taskId, label: i.title || i.draft.goal }))]}
                          onChange={(id) => {
                            const item = selectedProjectItems.find((i) => i.taskId === id);
                            setAppendTarget(item ? { taskId: item.taskId, expectedTaskUpdatedAt: item.taskUpdatedAt } : null);
                          }}
                          disabled={Boolean(busy)}
                          searchable
                        />
                        <Button variant="primary" busy={busy === 'append'} disabled={Boolean(busy) || !appendTarget || !client?.appendDigitalDispatch} onClick={appendIntent}>
                          {zh ? '确认保存补充' : 'Confirm supplement'}
                        </Button>
                      </>
                    ) : null}
                  </div>
                  {selectedProjectItems.length ? <p>{zh ? '补充只写入原任务记录，不改变当前冻结流程或自动派发员工。' : 'Supplement is saved to the existing record without changing frozen execution or dispatching employees.'}</p> : null}
                </div>
              ) : null}
              {receipt ? (
                <article className="dispatch-message dispatch-message-system" role="status">
                  <small>{zh ? '任务回执' : 'Task receipt'}</small>
                  <p>{receipt}</p>
                </article>
              ) : null}
            </div>
            <section className="dispatch-intake" aria-label={zh ? '自然语言任务输入' : 'Natural-language task input'}>
              <div className="dispatch-intake-heading">
                <strong>{selected ? (zh ? '当前任务输入' : 'Current objective input') : zh ? '全局任务输入' : 'Global task input'}</strong>
                <span>{selected ? (zh ? '当前上下文不会自动追加，仍需确认去向' : 'Current context does not auto-append; confirm routing') : zh ? '由你确认去向及授权' : 'You confirm routing and authority'}</span>
                {selected ? (
                  <Button size="compact" className="dispatch-secondary-link" disabled={Boolean(busy)} onClick={() => selectContext(null)}>
                    {zh ? '切换全局输入' : 'Switch to global input'}
                  </Button>
                ) : null}
              </div>
              <textarea
                aria-label={zh ? '输入任务' : 'Enter a task'}
                placeholder={zh ? '描述你想做什么，例如：把发布风险清单再补充接口兼容性检查。' : 'Describe the work, e.g. add API compatibility checks to the release risk list.'}
                rows={2}
                value={intentText}
                disabled={Boolean(busy)}
                onChange={(e) => {
                  setIntentText(e.target.value);
                  clearRoute();
                }}
              />
              <div className="dispatch-intake-tools">
                <AstraSelect
                  size="regular"
                  ariaLabel={zh ? '输入所属项目' : 'Input project'}
                  value={effectiveProject}
                  options={[{ value: '', label: zh ? '选择任务项目' : 'Choose a project' }, ...projects.map((p) => ({ value: p.id, label: p.name }))]}
                  onChange={(id) => {
                    setProjectId(id);
                    clearRoute();
                  }}
                  disabled={Boolean(busy) || Boolean(selected)}
                  searchable
                />
                <SettingsModelSelect
                  zh={zh}
                  ariaLabel={zh ? '输入分析模型' : 'Intake model'}
                  placeholder={zh ? '选择分析模型' : 'Choose analysis model'}
                  value={modelId}
                  models={models}
                  loading={modelLoading}
                  onChange={setModelId}
                  disabled={Boolean(busy) || modelLoading || modelError || !models.length}
                />
                <div className="dispatch-intake-spacer" />
                <Button
                  disabled={Boolean(busy) || !intentText.trim() || !effectiveProject}
                  onClick={() => {
                    setManualRouting(true);
                    if (selected) setAppendTarget({ taskId: selected.item.taskId, expectedTaskUpdatedAt: selected.item.taskUpdatedAt });
                  }}
                >
                  {zh ? '手工选择' : 'Choose manually'}
                </Button>
                <Button variant="primary" busy={busy === 'triage'} disabled={Boolean(busy) || !intentText.trim() || !effectiveProject || !modelReady || !client?.triageDigitalDispatch} onClick={analyzeIntent}>
                  {zh ? '分析并建议去向' : 'Analyze and suggest routing'}
                </Button>
              </div>
              {!effectiveProject ? <p role="status">{zh ? '先选择任务所属项目，输入仍会保留。' : 'Choose a project first. Your input is preserved.'}</p> : null}
              {modelLoading ? (
                <p role="status">{zh ? '正在读取可独立分析的模型…' : 'Loading models that support standalone analysis…'}</p>
              ) : modelError || !models.length || (modelId && !modelReady) ? (
                <p role="status">{zh ? '当前分析模型不可用。可另选模型或手工选择，不会发送输入。' : 'The analysis model is unavailable. Choose another model or route manually; nothing is sent.'}</p>
              ) : (
                <p>{zh ? '这里只列支持独立分析的模型。' : 'Only models supporting standalone analysis are listed.'}</p>
              )}
              {error ? (
                <p role="alert" className="collaboration-warning">
                  {error}
                </p>
              ) : null}
            </section>
          </section>
          {taskListOpen ? (
            <aside className="dispatch-activity" aria-label={zh ? '实时任务列表' : 'Live task list'}>
              {selected && timelineOpen ? (
                <>
                  <header className="dispatch-task-detail-header">
                    <Button size="compact" disabled={Boolean(busy)} onClick={() => setTimelineOpen(false)}>
                      {zh ? '‹ 返回任务' : '‹ Back to tasks'}
                    </Button>
                    <small>{zh ? '任务详情' : 'Task details'}</small>
                  </header>
                  {(({ item, run, projection, plan, detailFailed, acceptanceAttempt, lines, status, summary, progress, category }) => (
                    <div className="dispatch-panel dispatch-timeline">
                      <div className="dispatch-detail-heading">
                        <h2>{item.title || plan.goal}</h2>
                        <p>
                          {status} · {progress} · {projects.find((p) => p.id === item.projectId)?.name ?? item.projectId}
                        </p>
                        <p>{summary}</p>
                      </div>
                      {error ? (
                        <p role="alert" className="collaboration-warning">
                          {error}
                        </p>
                      ) : null}
                      {detailFailed ? <p className="collaboration-warning">{zh ? '分工详情未读取，请刷新后核对。' : 'Assignment details unavailable.'}</p> : null}
                      {acceptanceAttempt && category === 'decision' ? (
                        <Button size="compact" onClick={() => document.getElementById(`dispatch-final-${item.taskId}`)?.scrollIntoView({ block: 'nearest' })}>
                          {zh ? '前往验收' : 'Go to acceptance'}
                        </Button>
                      ) : null}
                      {run ? (
                        <div className="dispatch-actions">
                          <Button onClick={() => openEvidence(item.taskId, run)}>{zh ? '总任务详情' : 'Objective details'}</Button>
                          {!['completed', 'failed', 'cancelled', 'outcome_unknown'].includes(run.status) ? (
                            <Button disabled={Boolean(busy)} onClick={() => control(run)}>
                              {run.controlState === 'paused' ? (zh ? '继续后续派发' : 'Resume dispatch') : zh ? '暂停后续派发' : 'Pause dispatch'}
                            </Button>
                          ) : null}
                        </div>
                      ) : (
                        <div className="dispatch-actions">
                          <p>{zh ? '尚未派发员工，仅在明确启动后执行。' : 'Employees are not dispatched until you explicitly start.'}</p>
                          <Button variant="primary" busy={busy === 'start'} disabled={Boolean(busy)} onClick={() => start(item)}>
                            {zh ? '启动只读协作' : 'Start read-only work'}
                          </Button>
                        </div>
                      )}

                      <h3>{zh ? '执行里程碑' : 'Execution milestones'}</h3>
                      <div className="dispatch-timeline-step dispatch-initial-step" data-state="completed">
                        <strong>{zh ? '目标已批准' : 'Objective approved'}</strong>
                        <p>{zh ? '分工与只读权限范围已确认' : 'Assignments and read-only scope confirmed'}</p>
                      </div>
                      {run ? (
                        <div className="dispatch-timeline-step" data-state="completed">
                          <strong>{zh ? '运行已建立' : 'Run created'}</strong>
                          <p>{new Date(run.createdAt).toLocaleString(zh ? 'zh-CN' : 'en-US')}</p>
                        </div>
                      ) : null}
                      {lines.map(({ work, attempt, child, blocker, authoritative }) => {
                        const authoritativeLabels: Record<string, string> = zh
                          ? { not_started: '尚未派发', running: '执行中', paused: '已暂停', blocked: '团队受阻', waiting_confirmation: '待确认', completed: '已完成', cancelled: '已取消', skipped: '未选择' }
                          : { not_started: 'Not dispatched', running: 'Running', paused: 'Paused', blocked: 'Blocked', waiting_confirmation: 'Needs confirmation', completed: 'Completed', cancelled: 'Cancelled', skipped: 'Skipped' };
                        const statuses: Record<string, string> = zh
                          ? {
                              prepared: '待执行',
                              dispatching: '派发中',
                              active: '执行中',
                              awaiting_approval: '待批准',
                              waiting: '等待回应',
                              succeeded: '已完成',
                              failed: '失败',
                              outcome_unknown: '结果待核对',
                              changes_requested: '待修改',
                              cancelled: '已取消',
                              invalidated: '已失效',
                              skipped: '未选择',
                            }
                          : {
                              prepared: 'Prepared',
                              dispatching: 'Dispatching',
                              active: 'Running',
                              awaiting_approval: 'Approval required',
                              waiting: 'Waiting',
                              succeeded: 'Completed',
                              failed: 'Failed',
                              outcome_unknown: 'Unconfirmed',
                              changes_requested: 'Changes requested',
                              cancelled: 'Cancelled',
                              invalidated: 'Invalidated',
                              skipped: 'Skipped',
                            };
                        const childWait = child?.projection?.currentAttempts.find(
                          (a) =>
                            a.status === 'awaiting_approval' ||
                            (a.status === 'waiting' && (a.execution?.wait?.kind === 'tool_approval' || child.run.definitionSnapshot.nodes.some((n) => n.id === a.nodeId && n.type === 'await' && n.data.mode === 'human'))),
                        );
                        return (
                          <div key={work.id} className="dispatch-line dispatch-timeline-step" data-state={authoritative?.status ?? attempt?.status ?? 'not_started'}>
                            <div>
                              <strong>{work.title}</strong>
                              <p>
                                {templates.find((t) => t.id === work.templateId)?.name ?? (zh ? '团队模板' : 'Team template')} · {work.deliverable}
                              </p>
                              {work.dependsOn.length ? (
                                <p>
                                  {zh ? '依赖：' : 'Depends on: '}
                                  {work.dependsOn.map((id) => plan.work.find((w) => w.id === id)?.title ?? id).join(' · ')}
                                </p>
                              ) : null}
                              {blocker ? <p className="collaboration-warning">{blocker.reason}</p> : null}
                            </div>
                            <span>
                              {authoritative
                                ? authoritativeLabels[authoritative.status]
                                : child
                                  ? digitalTeamRunStatusLabel(child.run, zh)
                                  : attempt
                                    ? (statuses[attempt.status] ?? attempt.status)
                                    : projection || !run
                                      ? zh
                                        ? '尚未派发'
                                        : 'Not dispatched'
                                      : zh
                                        ? '状态未读取'
                                        : 'Unknown'}
                            </span>
                            {attempt?.startedAt || attempt?.completedAt ? <small className="dispatch-timeline-date">{new Date(attempt.completedAt ?? attempt.startedAt!).toLocaleString(zh ? 'zh-CN' : 'en-US')}</small> : null}
                            <Button disabled={!run} onClick={() => (child ? openEvidence(item.taskId, child.run, blocker?.nodeId ?? childWait?.nodeId) : run && openEvidence(item.taskId, run, work.id))}>
                              {blocker ? (zh ? '核对阻塞' : 'Review blocker') : childWait ? (zh ? '处理确认' : 'Review decision') : zh ? '执行与产物' : 'Execution & artifacts'}
                            </Button>
                          </div>
                        );
                      })}
                      {run && (acceptanceAttempt || run.status === 'completed') ? (
                        <div className="dispatch-timeline-step" data-state={run.status === 'completed' ? 'completed' : 'waiting_confirmation'}>
                          <strong>{run.status === 'completed' ? (zh ? '总任务已验收' : 'Final acceptance completed') : zh ? '等待总验收' : 'Final acceptance pending'}</strong>
                          {run.completedAt ? <p>{new Date(run.completedAt).toLocaleString(zh ? 'zh-CN' : 'en-US')}</p> : null}
                        </div>
                      ) : null}
                      <div className="dispatch-actions" id={`dispatch-final-${item.taskId}`}>
                        <Button disabled={!run} onClick={() => run && openEvidence(item.taskId, run, 'dispatch_acceptance')}>
                          {zh ? '查看总验收证据' : 'View final acceptance evidence'}
                        </Button>
                        {category === 'decision' && acceptanceAttempt && projection && run?.controlState === 'running' ? (
                          <>
                            <label>
                              <input type="checkbox" checked={accepting === acceptanceAttempt.id} disabled={Boolean(busy)} onChange={(event) => setAccepting(event.target.checked ? acceptanceAttempt.id : null)} />
                              {zh ? '已核验全部交付物，符合验收标准' : 'I have reviewed the deliverables and accept the objective'}
                            </label>
                            <Button variant="primary" busy={busy === 'accept'} disabled={Boolean(busy) || accepting !== acceptanceAttempt.id} onClick={() => accept(projection)}>
                              {zh ? '确认总验收' : 'Confirm final acceptance'}
                            </Button>
                          </>
                        ) : null}
                      </div>
                    </div>
                  ))(selected)}
                </>
              ) : (
                <>
                  {' '}
                  <header>
                    <strong>{zh ? '任务活动' : 'Task activity'}</strong>
                    <small>
                      {rows.length} {zh ? '项' : 'tasks'}
                    </small>
                  </header>
                  {loading || listLoading ? <p role="status">{zh ? '读取进展…' : 'Loading progress…'}</p> : null}
                  {!rows.length ? <p>{zh ? '还没有下达任务。' : 'No tasks yet.'}</p> : null}
                  {groups.map((group) => {
                    const records = rows.filter((r) => r.category === group.key);
                    return records.length ? (
                      <section className="dispatch-task-group" key={group.key} aria-label={group.title}>
                        <h2>
                          {group.title} <small>{records.length}</small>
                        </h2>
                        <div className="dispatch-task-list">
                          {records.map(({ item, plan, status, summary, progress, category }) => (
                            <article key={item.taskId} className="dispatch-objective">
                              {' '}
                              <button
                                type="button"
                                className="dispatch-task-row"
                                disabled={Boolean(busy)}
                                data-category={category}
                                aria-current={expanded === item.taskId ? 'true' : undefined}
                                aria-label={plan.goal}
                                aria-describedby={`dispatch-${item.taskId}-summary dispatch-${item.taskId}-status dispatch-${item.taskId}-progress`}
                                onClick={() => {
                                  selectContext(item.taskId);
                                }}
                              >
                                <span className="dispatch-status-dot" aria-hidden="true" />
                                <div className="dispatch-task-copy">
                                  <strong>{item.title || plan.goal}</strong>
                                  <small id={`dispatch-${item.taskId}-summary`}>
                                    {summary} · {projects.find((p) => p.id === item.projectId)?.name ?? item.projectId}
                                    {staleProjects.includes(item.projectId) ? (zh ? ' · 旧快照' : ' · Stale snapshot') : ''}
                                  </small>
                                </div>
                                <strong id={`dispatch-${item.taskId}-status`} className="dispatch-task-status" data-category={category}>
                                  {status}
                                </strong>
                                <span id={`dispatch-${item.taskId}-progress`} className="dispatch-task-progress">
                                  {progress}
                                </span>
                              </button>
                            </article>
                          ))}
                        </div>
                      </section>
                    ) : null;
                  })}
                </>
              )}
            </aside>
          ) : null}
        </div>
      </section>
      {composerOpen ? (
        <ModalPortal
          role="dialog"
          aria-label={zh ? '下达任务' : 'Assign task'}
          dismissDisabled={Boolean(busy)}
          onDismiss={() => {
            if (!busy) setComposerOpen(false);
          }}
        >
          <div className="astra-form-dialog astra-solid-form-surface dispatch-dialog" data-modal-surface="dialog">
            <header>
              <h2>{zh ? '下达任务' : 'Assign task'}</h2>
              <Button className="astra-form-dialog-close" aria-label={zh ? '关闭' : 'Close'} disabled={Boolean(busy)} onClick={() => setComposerOpen(false)}>
                <X aria-hidden="true" />
              </Button>
            </header>
            <section className="dispatch-panel dispatch-dialog-content">
              <header>
                <div>
                  <h3>{zh ? '描述目标及验收标准' : 'Describe the objective and acceptance criteria'}</h3>
                  <p>{zh ? '说清要达成什么，让系统建议团队分工；核对后再启动。' : 'Describe the outcome, review the suggested teams, then start.'}</p>
                </div>
                <span className="dispatch-boundary">{zh ? '一期 · 只读协作' : 'Phase 1 · Read-only'}</span>
              </header>
              <div className="dispatch-inputs">
                <label>
                  <span>{zh ? '目标' : 'Objective'}</span>
                  <textarea
                    aria-label={zh ? '目标' : 'Objective'}
                    placeholder={zh ? '例如：分析本项目下个版本的发布风险，并形成检查清单…' : 'Example: assess release risks and prepare a checklist…'}
                    rows={3}
                    value={goal}
                    disabled={Boolean(busy)}
                    onChange={(event) => changeGoal(event.target.value)}
                  />
                </label>
                <div className="dispatch-context">
                  <label>
                    <span>{zh ? '项目' : 'Project'}</span>
                    <AstraSelect
                      ariaLabel={zh ? '目标所属项目' : 'Objective project'}
                      size="regular"
                      value={effectiveProject}
                      disabled={Boolean(busy)}
                      options={[{ value: '', label: zh ? '选择任务项目' : 'Choose a project' }, ...projects.map((p) => ({ value: p.id, label: p.name }))]}
                      onChange={(value) => {
                        setProjectId(value);
                        setDraft(null);
                        setApproved(false);
                        setError('');
                        setAnalysisNote('');
                      }}
                      searchable
                    />
                  </label>
                  <label>
                    <span>{zh ? '验收标准' : 'Acceptance criteria'}</span>
                    <textarea
                      aria-label={zh ? '验收标准' : 'Acceptance criteria'}
                      rows={2}
                      value={acceptance}
                      disabled={Boolean(busy)}
                      onChange={(event) => changeGoal(goal, event.target.value)}
                      placeholder={zh ? '交付什么、如何算完成' : 'What must be delivered and how to verify it'}
                    />
                  </label>
                </div>
              </div>
              <div className="dispatch-actions">
                <SettingsModelSelect
                  zh={zh}
                  ariaLabel={zh ? '分析模型' : 'Analysis model'}
                  placeholder={zh ? '选择分析模型' : 'Choose analysis model'}
                  value={modelId}
                  models={models}
                  loading={modelLoading}
                  onChange={setModelId}
                  disabled={Boolean(busy) || modelLoading || modelError || !models.length}
                />
                <p>
                  {zh ? '这里只列支持独立分析的模型。分析不会启动团队，分工仍限于已配置的只读团队。' : 'Only standalone analysis models are listed. Analysis does not launch teams; assignments are limited to configured read-only teams.'}
                </p>
                <Button disabled={!inputReady || Boolean(busy)} onClick={manual}>
                  {zh ? '手工分工' : 'Manual plan'}
                </Button>
                <Button variant="primary" busy={busy === 'analyze'} disabled={!inputReady || Boolean(busy) || !client?.analyzeDigitalDispatch || !modelReady} onClick={analyze}>
                  {zh ? '分析所需团队' : 'Analyze teams'}
                </Button>
              </div>
              {modelLoading ? (
                <p role="status">{zh ? '正在读取可独立分析的模型…' : 'Loading models that support standalone analysis…'}</p>
              ) : !client?.analyzeDigitalDispatch || modelError || !models.length || (modelId && !modelReady) ? (
                <p role="status">{zh ? '当前分析模型不可用。可另选模型或手工填写草案。' : 'The analysis model is unavailable. Choose another model or plan manually.'}</p>
              ) : null}
              {error ? (
                <p className="collaboration-warning" role="alert">
                  {error}
                </p>
              ) : null}
              {draft ? (
                <div className="dispatch-review" aria-label={zh ? '审核团队分工' : 'Review assignments'}>
                  <header>
                    <div>
                      <h3>
                        {zh ? '待审核的团队分工' : 'Team plan awaiting review'} · {draft.work.length}
                      </h3>
                      <p>{analysisNote}</p>
                    </div>
                    <Button disabled={Boolean(busy) || !available.length || draft.work.length >= digitalDispatchMaximumWorkItems} onClick={append}>
                      {zh ? '添加团队' : 'Add team'}
                    </Button>
                  </header>
                  {!available.length ? <p>{zh ? '暂无可用团队模板，请先配置。' : 'No available team template. Configure one first.'}</p> : null}
                  {draft.work.map((item, index) => (
                    <div className="dispatch-work" key={item.id}>
                      <div className="dispatch-work-heading">
                        <strong>{zh ? `工作线 ${index + 1}` : `Workstream ${index + 1}`}</strong>
                        <Button size="compact" disabled={Boolean(busy)} onClick={() => update({ ...draft, work: draft.work.filter((w) => w.id !== item.id).map((w) => ({ ...w, dependsOn: w.dependsOn.filter((id) => id !== item.id) })) })}>
                          {zh ? '移除' : 'Remove'}
                        </Button>
                      </div>
                      <div className="dispatch-work-fields">
                        <label>
                          <span>{zh ? '分工名称' : 'Assignment'}</span>
                          <input aria-label={`${zh ? '分工名称' : 'Assignment'} ${index + 1}`} value={item.title} disabled={Boolean(busy)} onChange={(event) => updateWork(item.id, { title: event.target.value })} />
                        </label>
                        <label>
                          <span>{zh ? '团队模板' : 'Team template'}</span>
                          <AstraSelect
                            size="regular"
                            ariaLabel={`${zh ? '团队模板' : 'Team template'} ${index + 1}`}
                            value={`${item.templateId}:${item.templateRevision}`}
                            options={Array.from(
                              new Map(
                                [
                                  { value: `${item.templateId}:${item.templateRevision}`, label: `${templates.find((t) => t.id === item.templateId)?.name ?? item.templateId} · r${item.templateRevision}` },
                                  ...available.map((t) => ({ value: `${t.id}:${t.revision}`, label: `${t.name} · r${t.revision}` })),
                                ].map((o) => [o.value, o]),
                              ).values(),
                            )}
                            disabled={Boolean(busy)}
                            onChange={(value) => {
                              const template = available.find((t) => `${t.id}:${t.revision}` === value);
                              if (template) updateWork(item.id, { templateId: template.id, templateRevision: template.revision });
                            }}
                          />
                        </label>
                        <label className="dispatch-output">
                          <span>{zh ? '交付物' : 'Deliverable'}</span>
                          <textarea rows={2} aria-label={`${zh ? '交付物' : 'Deliverable'} ${index + 1}`} value={item.deliverable} disabled={Boolean(busy)} onChange={(event) => updateWork(item.id, { deliverable: event.target.value })} />
                        </label>
                      </div>
                      <fieldset className="dispatch-dependencies">
                        <legend>{zh ? '前置依赖（未选择则并行）' : 'Dependencies (none = parallel)'}</legend>
                        {draft.work
                          .filter((w) => w.id !== item.id)
                          .map((w) => (
                            <label key={w.id}>
                              <input
                                type="checkbox"
                                disabled={Boolean(busy)}
                                checked={item.dependsOn.includes(w.id)}
                                onChange={(event) => updateWork(item.id, { dependsOn: event.target.checked ? [...item.dependsOn, w.id] : item.dependsOn.filter((id) => id !== w.id) })}
                              />
                              {w.title || `${zh ? '工作线' : 'Workstream'} ${draft.work.indexOf(w) + 1}`}
                            </label>
                          ))}
                      </fieldset>
                    </div>
                  ))}
                  {invalid ? (
                    <p className="collaboration-warning" role="status">
                      {invalid}
                    </p>
                  ) : null}
                  <div className="dispatch-confirm">
                    <label>
                      <input type="checkbox" checked={approved} disabled={Boolean(busy) || Boolean(invalid)} onChange={(event) => setApproved(event.target.checked)} />
                      {zh
                        ? '确认上述目标、分工、交付物与依赖；只授权此项目的只读执行，不授予代码修改或外部写入权限。'
                        : 'Approve this objective, assignments, deliverables and dependencies for read-only execution in this project. No code or external writes are authorized.'}
                    </label>
                    <Button variant="primary" busy={busy === 'create'} disabled={Boolean(invalid) || !approved || Boolean(busy) || !client?.confirmDigitalDispatch} onClick={create}>
                      {zh ? '批准并保存总任务' : 'Approve and save objective'}
                    </Button>
                  </div>
                </div>
              ) : null}
            </section>
            <footer>
              <small className="astra-form-footer-hint">{zh ? '关闭后保留本次未提交草稿' : 'Closing keeps your unsubmitted draft'}</small>
              <Button disabled={Boolean(busy)} onClick={() => setComposerOpen(false)}>
                {zh ? '返回任务列表' : 'Back to tasks'}
              </Button>
            </footer>
          </div>
        </ModalPortal>
      ) : null}
    </>
  );
}
