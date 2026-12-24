import { MotionPresence } from '../toolPageHost.js';
import { formatVisibleApplicationError } from '../toolPageHost.js';
import { temporaryWorkspaceId } from '../toolPageHost.js';
import { Suspense, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { PaneSeparator, SourceListRow, WorkspaceHeaderActions, WorkspaceHeaderTabs, useWorkspaceTab, CommandCenterPanel, allowAutomationWorkspaceLeave, registerAutomationDraftGuard } from '../toolPageHost.js';
import './automationWorkspace.css';
import {
  ClockTimeInput,
  automationHasExplicitEvents,
  automationNeedsLifecycleReview,
  automationEventTaskMissing,
  formatAutomationOnceInput,
  formatAstraDateTime,
  hasValidAutomationWeekdays,
  parseAutomationOnceInput,
} from '../toolPageHost.js';
import { ArrowClockwiseIcon as Refresh } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
import { ClockCountdownIcon as Clock } from '@phosphor-icons/react/dist/csr/ClockCountdown';
import { PauseIcon as Pause } from '@phosphor-icons/react/dist/csr/Pause';
import { PlayIcon as Play } from '@phosphor-icons/react/dist/csr/Play';
import { PlusIcon as Plus } from '@phosphor-icons/react/dist/csr/Plus';
import { PencilSimpleIcon as Pencil } from '@phosphor-icons/react/dist/csr/PencilSimple';
import { SparkleIcon as Sparkle } from '@phosphor-icons/react/dist/csr/Sparkle';
import { ChatCircleTextIcon as Chat } from '@phosphor-icons/react/dist/csr/ChatCircleText';
import { TrashIcon as Trash } from '@phosphor-icons/react/dist/csr/Trash';
import type { DashboardClient, ProjectRecord } from '../toolPageHost.js';
import { Button } from '../toolPageHost.js';
import { FormDialog } from '../toolPageHost.js';
import { AstraSelect } from '../toolPageHost.js';
import type { AutomationBlockStrategy, AutomationTaskInput, AutomationTaskRecord, AutomationTriggerKind } from '../toolPageHost.js';
import type { DigitalEmployeeTemplateRecord, AutomationActionKind } from '../toolPageHost.js';

/** 表单保留当地时间文本，避免输入过程中反复转换 UTC 并改变回显。 */
type Draft = Omit<AutomationTaskInput, 'pluginIds'> & { onceAtText: string; pluginIds: string[]; maxRunsPerDayText: string; maxTokensPerDayText: string; taskStatusesText: string; taskTypesText: string; requiredTagsText: string };
type DraftBaseline = { id: string; revision: number | null; draft: Draft; confirmed: boolean };
type RetainedDraft = { id: string; baseline: DraftBaseline; draft: Draft; confirmed: boolean; description: string };
/** 深链接可能跳过常规导航；只在渲染内存中暂存当前客户端草稿，不写入磁盘。 */
const retainedDrafts = new WeakMap<DashboardClient, RetainedDraft>();
/** 会话快捷入口离开页面时保留原先的列表选择，而不是把目标快捷项当作选择。 */
const retainedSelection = new WeakMap<DashboardClient, string>();
/** 自动化使用自己的面板尺寸键，不读取/写入聊天列表的宽度偏好。 */
const automationSidebarDefault = 340;
const automationSidebarMin = 280;
const automationSidebarMax = 520;
const automationDetailMin = 420;
const automationSeparatorWidth = 6;
const automationStackedViewport = 860;

const allProjectsValue = '__all_projects__';
/** 无项目选项只改变用户目标范围，运行时目录由服务端托管。 */
const noProjectValue = '__no_project__';
/** 选项按周一至周日显示，值沿用排程的星期编号。 */
const weekdayOptions = [
  { value: '1', zh: '周一', en: 'Mon' },
  { value: '2', zh: '周二', en: 'Tue' },
  { value: '3', zh: '周三', en: 'Wed' },
  { value: '4', zh: '周四', en: 'Thu' },
  { value: '5', zh: '周五', en: 'Fri' },
  { value: '6', zh: '周六', en: 'Sat' },
  { value: '0', zh: '周日', en: 'Sun' },
];

/** 每周排程需要有效执行日，表单提交与旧规则恢复使用同一口径。 */
function weeklyScheduleNeedsDays(rule: Pick<Draft, 'triggerKind' | 'triggerConfig'>): boolean {
  return rule.triggerKind === 'weekly' && !hasValidAutomationWeekdays(rule.triggerConfig?.weekdays);
}

type AutomationWorkspaceProps = { onOpenConversation(session: { conversationId: string; projectId: string }): Promise<boolean>; client: DashboardClient | null; projects: ProjectRecord[]; language: 'zh-CN' | 'en-US' };

/** 自动化和命令共用工作区标签；命令沿用开发设置的目录及保存协议。 */
export function AutomationsWorkspace(props: AutomationWorkspaceProps) {
  const zh = props.language === 'zh-CN';
  const [tab, setTab] = useWorkspaceTab<'automations' | 'commands'>('automations', 'automations');
  return (
    <div className="automation-management-workspace">
      <WorkspaceHeaderTabs
        menu="automations"
        label={zh ? '自动化管理类型' : 'Automation management'}
        value={tab}
        options={[
          { value: 'automations', label: zh ? '自动化' : 'Automations' },
          { value: 'commands', label: zh ? '命令' : 'Commands' },
        ]}
        onChange={(next) => {
          if (next !== tab && allowAutomationWorkspaceLeave()) setTab(next);
        }}
      />
      {tab === 'commands' ? (
        props.client ? (
          <section className="automation-command-pane" aria-label={zh ? '命令管理' : 'Command management'}>
            <Suspense fallback={<p role="status">{zh ? '正在读取命令…' : 'Loading commands…'}</p>}>
              <CommandCenterPanel mode="settings" projects={props.projects} client={props.client} language={props.language} />
            </Suspense>
          </section>
        ) : (
          <p role="alert">{zh ? '命令服务尚未连接。' : 'Command service is not connected.'}</p>
        )
      ) : (
        <AutomationRulesPane {...props} />
      )}
    </div>
  );
}

/** 每条规则都可进入专属会话，规则编辑不触发执行。 */
function AutomationRulesPane(props: AutomationWorkspaceProps) {
  const zh = props.language === 'zh-CN';
  const workspaceRef = useRef<HTMLElement>(null);
  const [paneBounds, setPaneBounds] = useState({ maximum: automationSidebarMax, stacked: false });
  /** 按实际工作区宽而非显示器估算上限；展开其他导航或缩窗不会把右侧详情挤到不可读。 */
  useLayoutEffect(() => {
    const element = workspaceRef.current;
    if (!element) return;
    const update = () => {
      const width = element.clientWidth;
      const maximum = Math.max(automationSidebarMin, Math.min(automationSidebarMax, Math.floor(width - automationDetailMin - automationSeparatorWidth)));
      const stacked = window.innerWidth <= automationStackedViewport || width < automationSidebarMin + automationDetailMin + automationSeparatorWidth;
      setPaneBounds((current) => (current.maximum === maximum && current.stacked === stacked ? current : { maximum, stacked }));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [props.client]);

  /** 临时会话是技术工作区，不得作为用户项目出现在目标列表。 */
  const userProjects = props.projects.filter((project) => project.id !== temporaryWorkspaceId);
  const [tasks, setTasks] = useState<AutomationTaskRecord[]>([]);
  /** 员工选择只展示已创建的全局身份，内置模板不会成为执行成员。 */
  const [employees, setEmployees] = useState<DigitalEmployeeTemplateRecord[]>([]);
  /** 指定已有任务只读取用户明确选择的一个项目。 */
  const [projectTasks, setProjectTasks] = useState<Array<{ id: string; taskCode?: string; title: string }>>([]);
  /** 任务目录加载期间不能保存旧项目任务引用。 */
  const [projectTasksLoading, setProjectTasksLoading] = useState(false);
  /** 指定任务读取失败时在表单说明原因。 */
  const [projectTasksError, setProjectTasksError] = useState<string | null>(null);
  /** 待核对的迁移规则必须实际重选策略，普通名称编辑不能代替确认。 */
  const [taskSelectionConfirmed, setTaskSelectionConfirmed] = useState(true);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 读取失败只影响列表新鲜度，不能覆盖已确认的写入结果。 */
  const [refreshError, setRefreshError] = useState<string | null>(null);
  /** 较早的刷新或已卸载页面不能覆盖当前目录。 */
  const refreshRevision = useRef(0);
  /** 旧客户端的迟到回执只确认原操作，不能改写当前页面。 */
  const viewOwner = useRef(props.client);
  viewOwner.current = props.client;
  const [editingId, setEditingId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** 选中和编辑是不同状态，普通列表选择只展示已保存配置。 */
  const [editMode, setEditMode] = useState(false);
  const [operationError, setOperationError] = useState<string | null>(null);
  const [operationNotice, setOperationNotice] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(() => emptyDraft());
  const [baseline, setBaseline] = useState<DraftBaseline | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const busyRef = useRef(false);
  const allowedNavigationRef = useRef(false);
  const discardOnLeaveRef = useRef(false);
  const previousInputRef = useRef<Draft>(draft);
  if (previousInputRef.current !== draft) {
    previousInputRef.current = draft;
    discardOnLeaveRef.current = false;
  }
  const selectedTask = tasks.find((task) => task.id === selectedId);
  const editingTask = tasks.find((task) => task.id === editingId);
  const draftChanged = Boolean(baseline && (JSON.stringify(draft) !== JSON.stringify(baseline.draft) || taskSelectionConfirmed !== baseline.confirmed));

  /** 一次性输入按规则时区解析，未改动的已保存时间保留原精度。 */
  const onceAt = draft.triggerKind === 'once' ? resolveDraftOnceAt(draft) : null;
  /** 表单和提交入口共用校验，单次需要执行时间，每周需要执行日。 */
  const triggerValid = (draft.triggerKind !== 'once' || onceAt !== null) && !weeklyScheduleNeedsDays(draft) && (draft.triggerKind !== 'event' || automationHasExplicitEvents(draft.triggerConfig ?? {}));
  /** 删除前保留任务，只有确认成功才关闭弹窗。 */
  const [pendingDelete, setPendingDelete] = useState<AutomationTaskRecord | null>(null);
  /** 新建时可通过一句自然语言让默认对话模型直接生成表单字段。 */
  const [generateDescription, setGenerateDescription] = useState('');
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [generatedBy, setGeneratedBy] = useState<string | null>(null);
  const dirty = Boolean(editMode && editingId && (draftChanged || generateDescription.trim()));
  const stale = Boolean(editMode && editingId && editingId !== 'new' && baseline && (!editingTask || editingTask.revision !== baseline.revision));
  const draftGuard = useRef<{ dirty: boolean; generating: boolean; retained: RetainedDraft | null }>({ dirty, generating, retained: null });
  draftGuard.current = {
    dirty,
    generating,
    retained: editingId && baseline ? { id: editingId, baseline, draft, confirmed: taskSelectionConfirmed, description: generateDescription } : null,
  };
  function confirmDiscard(): boolean {
    if (busyRef.current) return false;
    return !(draftGuard.current.dirty || draftGuard.current.generating) || window.confirm(zh ? '自动化有未保存的修改。放弃这些修改并继续？' : 'This automation has unsaved changes. Discard them and continue?');
  }
  useEffect(() => {
    const unregister = registerAutomationDraftGuard(() => {
      if (allowedNavigationRef.current) return true;
      if (!confirmDiscard()) return false;
      discardOnLeaveRef.current = true;
      if (viewOwner.current) retainedDrafts.delete(viewOwner.current);
      return true;
    });
    return unregister;
  }, [zh]);
  useEffect(() => {
    window.astra?.setUnsavedChangeState?.('automation-editor', dirty || generating || Boolean(busyId));
    return () => window.astra?.setUnsavedChangeState?.('automation-editor', false);
  }, [dirty, generating, busyId]);
  useEffect(() => {
    const unload = (event: BeforeUnloadEvent): void => {
      if (!discardOnLeaveRef.current && (draftGuard.current.dirty || draftGuard.current.generating || busyRef.current)) event.preventDefault();
    };
    window.addEventListener('beforeunload', unload);
    return () => window.removeEventListener('beforeunload', unload);
  }, []);

  const generateAbort = useRef<AbortController | null>(null);
  async function refresh(): Promise<void> {
    if (!props.client) return;
    const revision = ++refreshRevision.current;
    setLoading(true);
    setRefreshError(null);
    try {
      const [nextTasks, nextEmployees] = await Promise.allSettled([props.client.loadAutomations(), props.client.loadGlobalDigitalEmployees()]);
      if (revision !== refreshRevision.current) return;
      if (nextTasks.status === 'fulfilled')
        setTasks((current) =>
          nextTasks.value.map((incoming) => {
            const previous = current.find((task) => task.id === incoming.id);
            return previous && previous.revision > incoming.revision ? previous : incoming;
          }),
        );
      if (nextEmployees.status === 'fulfilled') setEmployees(nextEmployees.value);
      const failure = nextTasks.status === 'rejected' ? nextTasks : nextEmployees.status === 'rejected' ? nextEmployees : null;
      if (failure) setRefreshError(`${zh ? '目录暂未更新：' : 'Directory could not be refreshed: '}${formatVisibleApplicationError(failure.reason, zh ? 'zh-CN' : 'en')}`);
    } finally {
      if (revision === refreshRevision.current) setLoading(false);
    }
  }

  useEffect(() => {
    viewOwner.current = props.client;
    busyRef.current = false;
    setBusyId(null);
    setGenerating(false);
    const client = props.client;
    const restored = client ? retainedDrafts.get(client) : undefined;
    discardOnLeaveRef.current = false;
    setSelectedId(client ? (retainedSelection.get(client) ?? (restored?.id !== 'new' ? (restored?.id ?? null) : null)) : null);
    setEditingId(restored?.id ?? null);
    setEditMode(Boolean(restored));
    setOperationError(null);
    setOperationNotice(null);
    setBaseline(restored?.baseline ?? null);
    setDraft(restored?.draft ?? emptyDraft());
    setTaskSelectionConfirmed(restored?.confirmed ?? true);
    setGenerateDescription(restored?.description ?? '');
    setTasks([]);
    void refresh();
    return () => {
      const snapshot = draftGuard.current;
      if (client && !discardOnLeaveRef.current && snapshot.dirty && snapshot.retained) retainedDrafts.set(client, structuredClone(snapshot.retained));
      refreshRevision.current += 1;
      generateAbort.current?.abort();
      generateAbort.current = null;
      if (viewOwner.current === props.client) viewOwner.current = null;
    };
    // 首次进入并行读取规则和员工；后续由用户显式刷新，避免打断编辑。
  }, [props.client]);

  /** 只读详情与草稿读取不同的项目任务目录。编辑另一项目或新建时不能改变底下原单。 */
  const [savedProjectTasks, setSavedProjectTasks] = useState<{ owner: DashboardClient | null; projectId: string | null; items: Array<{ id: string; taskCode?: string; title: string }>; pending: boolean }>({
    owner: null,
    projectId: null,
    items: [],
    pending: false,
  });
  const savedAction = selectedTask?.action;
  const savedTaskSelection = savedAction?.taskSelection ?? (savedAction?.taskId ? 'specified' : savedAction?.useEventTask ? 'event' : 'create');
  const savedProjectId = selectedTask?.projectIds.length === 1 ? selectedTask.projectIds[0] : null;
  const savedDirectoryMatches = savedProjectTasks.owner === props.client && savedProjectTasks.projectId === savedProjectId;
  useEffect(() => {
    const client = props.client;
    if (!client || !savedProjectId || savedAction?.kind !== 'project_task' || savedTaskSelection !== 'specified') return;
    let active = true;
    setSavedProjectTasks((current) => ({ owner: client, projectId: savedProjectId, items: current.owner === client && current.projectId === savedProjectId ? current.items : [], pending: true }));
    void client
      .loadTasks({ projectId: savedProjectId })
      .then((items) => {
        if (active) setSavedProjectTasks({ owner: client, projectId: savedProjectId, items, pending: false });
      })
      .catch(() => {
        if (active) setSavedProjectTasks((current) => ({ owner: client, projectId: savedProjectId, items: current.owner === client && current.projectId === savedProjectId ? current.items : [], pending: false }));
      });
    return () => {
      active = false;
    };
  }, [props.client, savedProjectId, savedAction?.kind, savedTaskSelection, selectedId]);

  /** 编辑旧规则时沿用保存的领取方式，未选择策略的新规则才使用原有默认。 */
  const taskSelection = draft.action?.taskSelection ?? (draft.action?.taskId ? 'specified' : draft.action?.useEventTask ? 'event' : 'create');
  /** 指定同一任务不能跨项目复用其身份。 */
  const taskProjectId = draft.projectIds.length === 1 ? draft.projectIds[0] : null;
  useEffect(() => {
    setProjectTasks([]);
    setProjectTasksError(null);
    if (!props.client || !editMode || !editingId || draft.action?.kind !== 'project_task' || taskSelection !== 'specified' || !taskProjectId) {
      setProjectTasksLoading(false);
      return;
    }
    /** 切换目标后丢弃旧请求，防止任务目录交叉回写。 */
    let active = true;
    setProjectTasksLoading(true);
    void props.client
      .loadTasks({ projectId: taskProjectId })
      .then((items) => {
        if (active) setProjectTasks(items.filter((item) => item.lifecycle?.state === 'open'));
      })
      .catch((cause: unknown) => {
        if (active) setProjectTasksError(formatVisibleApplicationError(cause, zh ? 'zh-CN' : 'en'));
      })
      .finally(() => {
        if (active) setProjectTasksLoading(false);
      });
    return () => {
      active = false;
    };
  }, [draft.action?.kind, editMode, editingId, props.client, taskProjectId, taskSelection, zh]);
  const allProjectsSelected = userProjects.length > 0 && userProjects.every((project) => draft.projectIds.includes(project.id));
  const projectOptions = [
    { value: noProjectValue, label: zh ? '不使用任何项目' : 'Work without a project', group: zh ? '工作范围' : 'Work scope' },
    ...(userProjects.length > 0 ? [{ value: allProjectsValue, label: zh ? `全选项目（${userProjects.length}）` : `Select all projects (${userProjects.length})`, group: zh ? '批量选择' : 'Bulk selection' }] : []),
    ...userProjects.map((project) => ({ value: project.id, label: project.name, group: zh ? '项目' : 'Projects', searchText: project.localPath })),
  ];
  const projectSelectionValues = draft.projectIds.length === 0 ? [noProjectValue] : allProjectsSelected ? [allProjectsValue, ...draft.projectIds] : draft.projectIds;
  const selectedProjectNames = draft.projectIds.map((id) => userProjects.find((project) => project.id === id)?.name ?? id);
  const projectTriggerLabel = allProjectsSelected
    ? zh
      ? `全部 ${userProjects.length} 个项目`
      : `All ${userProjects.length} projects`
    : selectedProjectNames.length === 0
      ? zh
        ? '不使用任何项目'
        : 'Work without a project'
      : selectedProjectNames.length === 1
        ? selectedProjectNames[0]
        : zh
          ? `已选择 ${selectedProjectNames.length} 个项目`
          : `${selectedProjectNames.length} projects selected`;
  /** 员工动作必须有员工，项目任务必须有业务项目。 */
  const lifecycleMigrationPending = !draft.confirmLifecycleMigration && Boolean(editingTask && (editingTask.migrationIssue || automationNeedsLifecycleReview(editingTask)));
  const actionValid =
    !lifecycleMigrationPending &&
    (draft.action?.kind === 'conversation' ||
      (Boolean(draft.action?.employeeId) &&
        (draft.action?.kind !== 'project_task' ||
          (draft.projectIds.length > 0 &&
            taskSelectionConfirmed &&
            (taskSelection !== 'specified' || (Boolean(taskProjectId) && !projectTasksLoading && projectTasks.some((task) => task.id === draft.action?.taskId))) &&
            (taskSelection !== 'event' || draft.triggerKind === 'event')))));

  function resetTransient(): void {
    discardOnLeaveRef.current = false;
    if (props.client) retainedDrafts.delete(props.client);
    generateAbort.current?.abort();
    generateAbort.current = null;
    setError(null);
    setSaveNotice(null);
    setGenerateDescription('');
    setGenerateError(null);
    setGeneratedBy(null);
    setGenerating(false);
  }

  /** 每次选中保存原始定义与 revision。后台目录更新绝不能替换已有草稿的比较基线。 */
  function selectRecord(task: AutomationTaskRecord, editable = false): void {
    resetTransient();
    setSelectedId(task.id);
    if (props.client) retainedSelection.set(props.client, task.id);
    if (!editable) {
      setEditingId(null);
      setEditMode(false);
      setBaseline(null);
      setDraft(emptyDraft());
      setTaskSelectionConfirmed(true);
      return;
    }
    const confirmed = !task.migrationIssue;
    const next: Draft = {
      taskStatusesText: (task.action.taskFilter?.managementStatuses ?? []).join(', '),
      taskTypesText: (task.action.taskFilter?.taskTypes ?? []).join(', '),
      requiredTagsText: (task.action.taskFilter?.requiredTags ?? []).join(', '),
      name: task.name,
      description: task.description,
      prompt: task.prompt,
      projectIds: task.action.kind === 'conversation' ? [] : task.projectIds.filter((id) => userProjects.some((project) => project.id === id)),
      action: task.action,
      triggerKind: task.triggerKind,
      triggerConfig: task.triggerConfig,
      onceAtText: formatAutomationOnceInput(task.triggerConfig.at, task.timezone),
      timezone: task.timezone,
      conversationMode: task.conversationMode,
      originalConversationId: task.originalConversationId,
      permissionMode: 'full-access',
      modelSourceId: task.modelSourceId,
      modelId: task.modelId,
      reasoningEffort: task.reasoningEffort,
      serviceTier: task.serviceTier,
      fastMode: task.fastMode,
      skillId: task.skillId,
      pluginIds: task.pluginIds,
      blockStrategy: task.blockStrategy,
      queueCapacity: task.queueCapacity,
      maxRunsPerDay: task.maxRunsPerDay,
      maxRunsPerDayText: task.maxRunsPerDay?.toString() ?? '',
      maxTokensPerDay: task.maxTokensPerDay,
      maxTokensPerDayText: task.maxTokensPerDay?.toString() ?? '',
      retentionDays: task.retentionDays,
      notifications: task.notifications,
    };
    setTaskSelectionConfirmed(confirmed);
    setEditingId(task.id);
    setEditMode(true);
    setDraft(next);
    setBaseline({ id: task.id, revision: task.revision, draft: structuredClone(next), confirmed });
  }

  function startCreate(): void {
    if (editMode || pendingDelete || loading || !confirmDiscard()) return;
    resetTransient();
    const next = emptyDraft();
    setEditingId('new');
    setEditMode(true);
    setDraft(next);
    setBaseline({ id: 'new', revision: null, draft: structuredClone(next), confirmed: true });
    setTaskSelectionConfirmed(true);
  }

  function selectTask(task: AutomationTaskRecord): void {
    if (editMode || pendingDelete || selectedId === task.id || !confirmDiscard()) return;
    selectRecord(task);
  }

  /** 用户明确点击编辑时才冻结已选规则的条件版本。 */
  function startEdit(): void {
    if (!selectedTask || busyRef.current || editMode || pendingDelete || loading) return;
    selectRecord(selectedTask, true);
  }

  // 首次/删除后选择真实目录记录；当前只读详情直接采用目录新值，而非旧草稿。
  useEffect(() => {
    if (loading || busyId || editMode || pendingDelete) return;
    const current = tasks.find((task) => task.id === selectedId);
    if (current) return;
    const next = tasks[0];
    if (next) selectRecord(next);
    else if (selectedId) {
      setSelectedId(null);
      if (props.client) retainedSelection.delete(props.client);
    }
  }, [tasks, loading, selectedId, busyId, editMode, pendingDelete]);

  /** 关闭草稿并保留底下的选中规则，焦点恢复交给共用 ModalPortal。 */
  function closeEditor(): void {
    if (!confirmDiscard()) return;
    resetTransient();
    setEditingId(null);
    setEditMode(false);
    setBaseline(null);
    setDraft(emptyDraft());
    setTaskSelectionConfirmed(true);
  }

  /** 用默认对话模型生成名称、指令和运行安排，结果只回填表单不直接保存。 */
  async function generateDraft(): Promise<void> {
    if (!props.client || !editMode || editingId !== 'new' || generating || busyRef.current) return;
    const description = generateDescription.trim();
    if (!description) return;
    const owner = props.client;
    const controller = new AbortController();
    generateAbort.current?.abort();
    generateAbort.current = controller;
    setGenerating(true);
    setGenerateError(null);
    setGeneratedBy(null);
    try {
      const result = await props.client.generateAutomationDraft({ description, language: zh ? 'zh-CN' : 'en', timezone: draft.timezone?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' }, controller.signal);
      if (viewOwner.current !== owner || generateAbort.current !== controller) return;
      const generated = result.draft;
      setDraft((current) => ({
        ...current,
        name: generated.name,
        description: generated.description,
        prompt: generated.prompt,
        triggerKind: generated.triggerKind,
        triggerConfig: generated.triggerConfig,
        onceAtText: generated.triggerKind === 'once' ? formatAutomationOnceInput(generated.triggerConfig.at, generated.timezone) : '',
        timezone: generated.timezone,
      }));
      setGeneratedBy(result.model);
    } catch (cause) {
      if (viewOwner.current === owner && generateAbort.current === controller && !controller.signal.aborted) {
        setGenerateError(formatVisibleApplicationError(cause, zh ? 'zh-CN' : 'en'));
      }
    } finally {
      if (generateAbort.current === controller) {
        generateAbort.current = null;
        setGenerating(false);
      }
    }
  }

  /** 已读取的基线才可提交；服务端仍做原有 revision CAS 和权限校验。 */
  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!props.client || !editMode || !editingId || busyRef.current || generating || !actionValid || !triggerValid || stale || baseline?.id !== editingId || !draft.name.trim() || !draft.prompt.trim()) return;
    const target = editingId;
    const base = baseline.revision;
    if (target !== 'new' && base === null) return;
    busyRef.current = true;
    setBusyId(target);
    setError(null);
    setSaveNotice(null);
    const owner = props.client;
    try {
      const input = normalizeDraft(draft, onceAt);
      const saved = target === 'new' ? await owner.createAutomation(input) : await owner.updateAutomation(target, base!, input);
      if (viewOwner.current !== owner) return;
      setTasks((current) => (current.some((task) => task.id === saved.id) ? current.map((task) => (task.id === saved.id ? saved : task)) : [saved, ...current]));
      refreshRevision.current += 1;
      await refresh();
      if (viewOwner.current !== owner) return;
      // 确认保存已成功、目录刷新已结束后再退出弹窗，触发按钮同步恢复可聚焦。
      busyRef.current = false;
      setBusyId(null);
      selectRecord(saved);
      setSaveNotice(zh ? '配置已保存。' : 'Configuration saved.');
    } catch (cause) {
      if (viewOwner.current === owner) {
        setError(formatVisibleApplicationError(cause, zh ? 'zh-CN' : 'en'));
        await refresh();
      }
    } finally {
      if (viewOwner.current === owner) {
        busyRef.current = false;
        setBusyId(null);
      }
    }
  }

  /** 操作及写入只作用于点击的准确任务；忙期间同步锁住所有切换入口。 */
  async function mutate(id: string, taskName: string, operation: () => Promise<unknown>): Promise<boolean> {
    if (busyRef.current || editMode) return false;
    busyRef.current = true;
    setBusyId(id);
    setOperationError(null);
    setOperationNotice(null);
    const owner = props.client;
    try {
      await operation();
      if (viewOwner.current !== owner) return false;
      await refresh();
      return viewOwner.current === owner;
    } catch (cause) {
      if (viewOwner.current === owner) setOperationError(`${taskName} · ${formatVisibleApplicationError(cause, zh ? 'zh-CN' : 'en')}`);
      return false;
    } finally {
      if (viewOwner.current === owner) {
        busyRef.current = false;
        setBusyId(null);
      }
    }
  }

  /** 专属会话需要离开当前页，只有实际导航成功才认定用户已放弃原草稿。 */
  function openConversation(task: AutomationTaskRecord): void {
    if (editMode || pendingDelete || !confirmDiscard()) return;
    const client = props.client;
    if (!client) return;
    void mutate('chat:' + task.id, task.name, async () => {
      const session = await client.openAutomationConversation(task.id);
      if (viewOwner.current !== client) return;
      allowedNavigationRef.current = true;
      discardOnLeaveRef.current = true;
      try {
        const opened = await props.onOpenConversation(session);
        if (opened) retainedDrafts.delete(client);
        else {
          discardOnLeaveRef.current = false;
          if (viewOwner.current === client) setOperationNotice(zh ? `${task.name} · 未切换会话，当前配置已保留。` : `${task.name} · Conversation was not opened; current configuration retained.`);
        }
      } catch (cause) {
        discardOnLeaveRef.current = false;
        throw cause;
      } finally {
        allowedNavigationRef.current = false;
      }
    });
  }

  /** 手动执行始终调用已保存的规则 ID，不隐式保存草稿，也不因会话跳转失败误报运行失败。 */
  function runRule(task: AutomationTaskRecord): void {
    if (!props.client || busyRef.current || editMode || pendingDelete || task.status !== 'active' || Boolean(task.migrationIssue) || automationEventTaskMissing(task.action)) return;
    const client = props.client;
    void mutate('run:' + task.id, task.name, async () => {
      await client.runAutomation(task.id);
      if (viewOwner.current === client) setOperationNotice(zh ? `${task.name} · 已提交运行，可打开专属会话查看记录。` : `${task.name} · Run requested. Open its conversation to review the run.`);
    });
  }

  if (!props.client) {
    return (
      <section className="automations-workspace">
        <p role="alert">{zh ? '自动化服务尚未连接。' : 'Automation service is not connected.'}</p>
      </section>
    );
  }

  return (
    <section ref={workspaceRef} className="automations-workspace" aria-labelledby="automations-title" data-automation-stacked={paneBounds.stacked ? 'true' : undefined}>
      <WorkspaceHeaderActions menu="automations">
        <div className="automations-header-actions automation-global-actions" role="group" aria-label={zh ? '自动化操作' : 'Automation actions'}>
          <Button
            aria-label={zh ? '刷新自动化' : 'Refresh automations'}
            data-icon-tooltip={zh ? '刷新自动化' : 'Refresh automations'}
            size="compact"
            onClick={() => void refresh()}
            busy={loading}
            disabled={loading || Boolean(busyId) || editMode || Boolean(pendingDelete)}
          >
            <Refresh aria-hidden="true" />
          </Button>
          <Button variant="primary" size="compact" onClick={startCreate} disabled={loading || Boolean(busyId)}>
            <Plus aria-hidden="true" />
            {zh ? '新建自动化' : 'New automation'}
          </Button>
        </div>
      </WorkspaceHeaderActions>
      <aside className="automation-list-pane" aria-labelledby="automations-title">
        <header className="automations-header automation-list-heading">
          <h2 id="automations-title">
            {zh ? '自动化列表' : 'Automation list'} <small>{tasks.length}</small>
          </h2>
        </header>
        {refreshError ? (
          <p className="automations-error" role="alert">
            {refreshError}
          </p>
        ) : null}
        {operationError && !pendingDelete ? (
          <p className="automations-error" role="alert">
            {operationError}
          </p>
        ) : null}
        {operationNotice ? (
          <p className="automation-operation-notice" role="status">
            {operationNotice}
          </p>
        ) : null}
        <div className="automations-list" aria-busy={loading}>
          {loading && !tasks.length ? (
            <div className="automations-empty" role="status">
              {zh ? '正在读取自动化…' : 'Loading automations…'}
            </div>
          ) : tasks.length ? (
            tasks.map((task) => (
              <SourceListRow
                key={task.id}
                level="nested"
                surface="fill"
                selected={selectedId === task.id}
                className={`automation-row automation-row-${task.status}`}
                icon={<span className="automation-status-dot" aria-hidden="true" />}
                label={
                  <span className="automation-list-copy">
                    <strong>{task.name}</strong>
                    <small>
                      {task.status === 'paused' ? (zh ? '已暂停' : 'Paused') : zh ? '已启用' : 'Enabled'} · {scheduleLabel(task, zh)}
                    </small>
                    <small>
                      {projectNames(task.projectIds, props.projects, zh)} ·{' '}
                      {task.action.kind === 'conversation' ? (zh ? '自动化会话' : 'Conversation') : task.action.kind === 'employee_work' ? (zh ? '员工工作' : 'Employee work') : zh ? '处理项目任务' : 'Project tasks'}
                    </small>
                    {task.migrationIssue ? <small className="automation-warning">{task.migrationIssue}</small> : null}
                    {weeklyScheduleNeedsDays(task) ? <small className="automation-warning">{zh ? '请补选执行日后继续。' : 'Select run days before resuming.'}</small> : null}
                  </span>
                }
                buttonProps={{
                  type: 'button',
                  className: 'automation-row-main',
                  title: task.name,
                  disabled: Boolean(busyId) || editMode || Boolean(pendingDelete),
                  'aria-current': selectedId === task.id ? 'true' : undefined,
                  onClick: () => selectTask(task),
                }}
                actions={
                  <div className="automation-row-actions" role="group" aria-label={(zh ? '操作 ' : 'Actions for ') + task.name}>
                    <Button
                      type="button"
                      size="compact"
                      className="automation-icon-action"
                      data-icon-tooltip={zh ? '打开自动化会话' : 'Open automation conversation'}
                      aria-label={(zh ? '打开自动化会话 ' : 'Open conversation ') + task.name}
                      busy={busyId === 'chat:' + task.id}
                      disabled={Boolean(busyId) || editMode || Boolean(pendingDelete)}
                      onClick={() => openConversation(task)}
                    >
                      <Chat aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      size="compact"
                      className="automation-icon-action"
                      data-icon-tooltip={zh ? '立即运行已保存配置' : 'Run saved configuration now'}
                      aria-label={(zh ? '立即运行 ' : 'Run ') + task.name}
                      busy={busyId === 'run:' + task.id}
                      disabled={Boolean(busyId) || editMode || Boolean(pendingDelete) || task.status !== 'active' || Boolean(task.migrationIssue) || automationEventTaskMissing(task.action)}
                      onClick={() => runRule(task)}
                    >
                      <Play aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      size="compact"
                      className="automation-icon-action"
                      data-icon-tooltip={task.status === 'active' ? (zh ? '暂停' : 'Pause') : zh ? '启用' : 'Enable'}
                      aria-label={(task.status === 'active' ? (zh ? '暂停 ' : 'Pause ') : zh ? '启用 ' : 'Enable ') + task.name}
                      busy={busyId === 'status:' + task.id}
                      disabled={Boolean(busyId) || editMode || Boolean(pendingDelete) || generating || (task.status === 'paused' && weeklyScheduleNeedsDays(task))}
                      onClick={() => void mutate('status:' + task.id, task.name, () => props.client!.setAutomationStatus(task.id, task.status === 'active' ? 'paused' : 'active'))}
                    >
                      {task.status === 'active' ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
                    </Button>
                    <Button
                      type="button"
                      size="compact"
                      className="automation-icon-action"
                      variant="danger"
                      data-icon-tooltip={zh ? '删除自动化' : 'Delete automation'}
                      aria-label={(zh ? '删除 ' : 'Delete ') + task.name}
                      disabled={Boolean(busyId) || editMode || Boolean(pendingDelete) || generating}
                      onClick={() => {
                        setOperationError(null);
                        setOperationNotice(null);
                        setPendingDelete(task);
                      }}
                    >
                      <Trash aria-hidden="true" />
                    </Button>
                  </div>
                }
              />
            ))
          ) : (
            <EmptyState title={zh ? '还没有自动化' : 'No automations yet'} body={zh ? '创建自动化，让重复工作按时执行。' : 'Create an automation to run recurring work on a schedule.'} />
          )}
        </div>
      </aside>
      <PaneSeparator name="automation-list" label={zh ? '调整自动化列表宽度' : 'Resize automation list'} zh={zh} unit="px" initial={automationSidebarDefault} min={automationSidebarMin} max={paneBounds.maximum} keyboardBounds />
      <section className="automation-config-pane" aria-label={zh ? '自动化配置' : 'Automation configuration'}>
        {selectedTask ? (
          <section className="automation-config-readonly" aria-label={zh ? '已保存配置' : 'Saved configuration'}>
            <header className="automation-config-header">
              <div className="automation-config-summary">
                <h2>{selectedTask.name}</h2>
                <span>
                  {selectedTask.status === 'paused' ? (zh ? '已暂停' : 'Paused') : zh ? '已启用' : 'Enabled'} · {scheduleLabel(selectedTask, zh)}
                </span>
              </div>
              <Button type="button" size="compact" variant="primary" className="automation-edit-action" onClick={startEdit} disabled={loading || Boolean(busyId)}>
                <Pencil aria-hidden="true" />
                {zh ? '编辑' : 'Edit'}
              </Button>
            </header>
            <div className="automation-readonly-scroll">
              {saveNotice ? (
                <p className="automation-save-notice" role="status">
                  {saveNotice}
                </p>
              ) : null}
              <AutomationReadOnly
                task={selectedTask}
                projects={props.projects}
                employees={employees}
                projectTasks={savedDirectoryMatches ? savedProjectTasks.items : []}
                projectTasksPending={!savedDirectoryMatches || savedProjectTasks.pending}
                zh={zh}
              />
            </div>
          </section>
        ) : (
          <div className="automation-config-empty">
            <EmptyState title={zh ? '选择自动化' : 'Select an automation'} body={zh ? '从左侧选择一条自动化查看或调整配置，或新建自动化。' : 'Choose an automation on the left to edit its configuration, or create one.'} />
          </div>
        )}
      </section>
      <MotionPresence>
        {editingId && editMode ? (
          <FormDialog
            className="automation-editor automation-editor-dialog"
            footerHint={zh ? '完全访问权限 · 执行时无需逐次批准' : 'Full access without per-action approval'}
            title={editingId === 'new' ? (zh ? '新建自动化' : 'New automation') : zh ? '编辑自动化' : 'Edit automation'}
            description={editingId === 'new' ? undefined : (baseline?.draft.name ?? undefined)}
            zh={zh}
            busy={Boolean(busyId)}
            submitLabel={editingId === 'new' ? (zh ? '创建并启用' : 'Create and enable') : zh ? '保存更改' : 'Save changes'}
            submitBusyLabel={zh ? '保存中…' : 'Saving…'}
            submitDisabled={!dirty || stale || !draft.name.trim() || !draft.prompt.trim() || !actionValid || !triggerValid || generating || loading}
            onClose={closeEditor}
            onSubmit={submit}
          >
            {dirty ? (
              <p className="automation-dirty" role="status">
                {zh ? '未保存修改' : 'Unsaved changes'}
              </p>
            ) : null}
            <fieldset className="automation-dialog-fields" disabled={generating}>
              {stale ? (
                <p className="automations-error" role="alert">
                  {zh ? '保存的配置已在其他位置发生变化。你的草稿已保留；取消修改后可载入最新配置。' : 'The saved configuration changed elsewhere. Your draft is retained. Cancel changes to load the latest version.'}
                </p>
              ) : null}
              {saveNotice ? (
                <p className="automation-save-notice" role="status">
                  {saveNotice}
                </p>
              ) : null}
              {error ? (
                <p className="automations-error" role="alert">
                  {error}
                </p>
              ) : null}
              {/* 内容与设置共用滚动区域，窄窗口按原顺序排列。 */}
              <div className="automation-editor-layout">
                <fieldset className="automation-form-section automation-editor-content">
                  <legend>{zh ? '执行内容' : 'Instructions and projects'}</legend>
                  {editingId === 'new' ? (
                    <div className="automation-ai-draft">
                      <label>
                        <span>{zh ? '用一句话描述自动化' : 'Describe the automation'}</span>
                        <textarea
                          className="automation-ai-draft-input"
                          rows={2}
                          maxLength={2000}
                          value={generateDescription}
                          placeholder={zh ? '例如：每天早上 9 点总结昨天完成的 Git 提交，并在会话里汇报' : 'For example: summarize yesterday’s completed Git commits every day at 9 and report in the conversation'}
                          onChange={(event) => setGenerateDescription(event.currentTarget.value)}
                          disabled={generating}
                        />
                      </label>
                      <div className="automation-ai-draft-actions">
                        <small>
                          {zh
                            ? '使用默认对话模型生成名称、指令和运行安排，生成后可继续手动修改；动作和项目仍保持当前选择。'
                            : 'Uses the default conversation model to draft the name, instruction and schedule. Edit anything afterwards; the action and projects keep their current selection.'}
                        </small>
                        <Button
                          type="button"
                          size="compact"
                          className="automation-ai-draft-submit"
                          onClick={() => void generateDraft()}
                          busy={generating}
                          busyLabel={zh ? '生成中…' : 'Generating…'}
                          disabled={!generateDescription.trim() || Boolean(busyId)}
                        >
                          <Sparkle aria-hidden="true" />
                          {zh ? 'AI 生成配置' : 'Generate with AI'}
                        </Button>
                      </div>
                      {generatedBy ? (
                        <small className="automation-ai-draft-status" role="status">
                          {zh ? `已由 ${generatedBy} 生成，请核对后创建。` : `Drafted by ${generatedBy}. Review before creating.`}
                        </small>
                      ) : null}
                      {generateError ? (
                        <p className="automations-error" role="alert">
                          {generateError}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  <label>
                    <span>{zh ? '名称' : 'Name'}</span>
                    <input required maxLength={120} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.currentTarget.value })} />
                  </label>
                  <label>
                    <span>{zh ? '说明（可选）' : 'Description (optional)'}</span>
                    <textarea
                      className="automation-description-input"
                      rows={2}
                      maxLength={500}
                      value={draft.description ?? ''}
                      placeholder={zh ? '补充用途或备注，留空可清除说明' : 'Add context or notes. Leave blank to clear the description.'}
                      onChange={(event) => {
                        const description = event.currentTarget.value;
                        setDraft((current) => ({ ...current, description }));
                      }}
                    />
                  </label>
                  <label>
                    <span>{zh ? '指令' : 'Instruction'}</span>
                    <textarea className="automation-prompt-input" required rows={7} value={draft.prompt} onChange={(event) => setDraft({ ...draft, prompt: event.currentTarget.value })} />
                  </label>
                  {draft.action?.kind !== 'conversation' ? (
                    <div className="automation-form-field">
                      <span>{zh ? '目标项目' : 'Target projects'}</span>
                      <AstraSelect
                        size="regular"
                        ariaLabel={zh ? '选择目标项目' : 'Choose target projects'}
                        value=""
                        selectedValues={projectSelectionValues}
                        options={projectOptions}
                        onChange={(value) => {
                          if (value === noProjectValue) {
                            setDraft({ ...draft, projectIds: [] });
                            return;
                          }
                          if (value === allProjectsValue) {
                            setDraft({ ...draft, projectIds: allProjectsSelected ? [] : userProjects.map((project) => project.id) });
                            return;
                          }
                          setDraft({ ...draft, projectIds: draft.projectIds.includes(value) ? draft.projectIds.filter((id) => id !== value) : [...draft.projectIds, value] });
                        }}
                        triggerLabel={projectTriggerLabel}
                        searchable={userProjects.length > 8}
                        searchPlaceholder={zh ? '搜索项目' : 'Search projects'}
                        emptyLabel={zh ? '没有匹配的项目' : 'No matching projects'}
                      />
                      {draft.projectIds.length === 0 ? <small>{zh ? '本次运行不会读取或修改任何用户项目，仅使用 Astra 内部工作区。' : 'This run cannot read or modify user projects and only uses an internal Astra workspace.'}</small> : null}
                    </div>
                  ) : (
                    <small>{zh ? '每条规则使用独立的自动化会话，仅使用内部工作区，不绑定项目。' : 'Each rule uses a separate conversation in the internal workspace without a project.'}</small>
                  )}
                </fieldset>
                <div className="automation-editor-settings">
                  <fieldset className="automation-form-section">
                    <legend>{zh ? '执行动作' : 'Action'}</legend>
                    {lifecycleMigrationPending ? (
                      <section className="automation-warning" role="status">
                        <p>{zh ? '此规则使用旧手工状态条件，必须核对后才可保存。现有执行记录不会改变。' : 'Review the old manual-status conditions before saving. Existing runs are unchanged.'}</p>
                        <p>{[draft.taskStatusesText, draft.triggerConfig?.beforeStatusId, draft.triggerConfig?.afterStatusId].filter(Boolean).join(' · ')}</p>
                        <Button
                          type="button"
                          onClick={() => {
                            if (
                              !window.confirm(
                                zh ? '将旧状态条件移除；任务只允许未完成，状态变化事件改为生命周期变化并需重新选择条件。确认？' : 'Remove the legacy conditions, allow open items only, and review any lifecycle event conditions. Continue?',
                              )
                            )
                              return;
                            const triggerConfig = { ...draft.triggerConfig };
                            delete triggerConfig.beforeStatusId;
                            delete triggerConfig.afterStatusId;
                            // Never auto-convert an old event or wildcard to a new rule; require explicit choice.
                            const eventKinds = triggerConfig.eventKinds?.filter((event) => automationHasExplicitEvents({ eventKinds: [event] })) ?? [];
                            setDraft({ ...draft, confirmLifecycleMigration: true, taskStatusesText: '', triggerConfig: { ...triggerConfig, eventKinds } });
                          }}
                        >
                          {zh ? '核对并替换旧状态条件' : 'Review and replace old conditions'}
                        </Button>
                      </section>
                    ) : null}
                    {tasks.find((task) => task.id === editingId)?.migrationIssue ? <p role="status">{tasks.find((task) => task.id === editingId)!.migrationIssue}</p> : null}
                    <SelectField
                      label={zh ? '动作' : 'Action'}
                      value={draft.action?.kind ?? 'conversation'}
                      options={[
                        ['conversation', zh ? '自动化会话' : 'Automation conversation'],
                        ['employee_work', zh ? '员工工作' : 'Employee work'],
                        ['project_task', zh ? '处理项目任务' : 'Process project tasks'],
                      ]}
                      onChange={(value) => {
                        setDraft({
                          ...draft,
                          action: value === 'conversation' ? { kind: 'conversation', employeeId: null } : { ...draft.action, kind: value as AutomationActionKind, employeeId: draft.action?.employeeId ?? null },
                          projectIds: value === 'conversation' ? [] : draft.projectIds,
                          triggerKind: value === 'conversation' && draft.triggerKind === 'event' ? 'manual' : draft.triggerKind,
                          conversationMode: 'independent',
                          originalConversationId: null,
                        });
                      }}
                    />
                    {draft.action?.kind !== 'conversation' && draft.action?.kind ? (
                      <SelectField
                        label={zh ? '员工' : 'Employee'}
                        value={draft.action.employeeId ?? ''}
                        options={[['', zh ? '选择员工' : 'Select employee'], ...employees.map((employee): [string, string] => [employee.id, employee.name])]}
                        onChange={(value) => setDraft({ ...draft, action: { ...draft.action!, employeeId: value || null } })}
                      />
                    ) : null}
                    {draft.action?.kind === 'project_task' ? (
                      <>
                        <SelectField
                          label={zh ? '任务选择' : 'Task selection'}
                          value={taskSelectionConfirmed ? taskSelection : ''}
                          options={[
                            ...(!taskSelectionConfirmed ? [['', zh ? '请核对并重选任务方式' : 'Confirm the task selection'] as [string, string]] : []),
                            ['specified', zh ? '指定已有任务' : 'Specified existing task'],
                            ['event', zh ? '使用事件任务' : 'Event task'],
                            ['pool', zh ? '领取任务池任务' : 'Claim from task pool'],
                            ['create', zh ? '创建新任务' : 'Create new task'],
                          ]}
                          onChange={(value) => {
                            if (!value) return;
                            setTaskSelectionConfirmed(true);
                            setDraft({
                              ...draft,
                              ...(value === 'event' ? { triggerKind: 'event' } : {}),
                              action: {
                                ...draft.action!,
                                taskSelection: value as NonNullable<AutomationTaskInput['action']>['taskSelection'],
                                taskId: value === 'specified' ? (draft.action?.taskId ?? null) : null,
                                useEventTask: value === 'event',
                              },
                            });
                          }}
                        />
                        {taskSelection === 'specified' ? (
                          <label>
                            <span>{zh ? '已有任务' : 'Existing task'}</span>
                            <AstraSelect
                              size="regular"
                              ariaLabel={zh ? '指定已有任务' : 'Select an existing task'}
                              value={draft.action.taskId ?? ''}
                              disabled={!taskProjectId || projectTasksLoading}
                              options={[
                                { value: '', label: zh ? '选择任务' : 'Select task' },
                                ...projectTasks.map((task) => ({ value: task.id, label: `${task.taskCode ?? task.id} · ${task.title}` })),
                                ...(draft.action.taskId && !projectTasks.some((task) => task.id === draft.action?.taskId)
                                  ? [{ value: draft.action.taskId, label: zh ? '原任务当前不可用，请重新选择' : 'The saved task is unavailable; select again', disabled: true }]
                                  : []),
                              ]}
                              onChange={(taskId) => setDraft({ ...draft, action: { ...draft.action!, taskId: taskId || null } })}
                              searchable
                            />
                            {!taskProjectId ? <small>{zh ? '指定已有任务需要只选择一个目标项目。' : 'Choose one target project for a specified task.'}</small> : null}
                            {projectTasksLoading ? <small role="status">{zh ? '正在读取任务…' : 'Loading tasks…'}</small> : null}
                            {projectTasksError ? <small role="alert">{projectTasksError}</small> : null}
                          </label>
                        ) : null}
                        {taskSelection !== 'create' ? (
                          <div className="automation-form-grid">
                            {(
                              [
                                ['taskTypesText', zh ? '任务类型（逗号分隔，空为不限）' : 'Task types (comma separated)'],
                                ['requiredTagsText', zh ? '必须包含的标签（逗号分隔）' : 'Required tags (comma separated)'],
                              ] as const
                            ).map(([key, label]) => (
                              <label key={key}>
                                <span>{label}</span>
                                <input value={draft[key]} onChange={(event) => setDraft({ ...draft, [key]: event.currentTarget.value })} />
                              </label>
                            ))}
                          </div>
                        ) : null}
                        <small>{zh ? '仅处理未完成的事项。运行状态不作为事项完成依据。' : 'Only open items are eligible. Execution state is not item completion.'}</small>
                        {taskSelection === 'pool' ? <small>{zh ? '没有符合规则筛选的任务时跳过该项目，不创建替代任务。' : 'Skip a project with no eligible tasks; no substitute task is created.'}</small> : null}
                        {taskSelection === 'event' ? <small>{zh ? '只处理本次事件所属的任务，需要使用事件触发。' : 'Process the task belonging to the source event; requires an event trigger.'}</small> : null}
                      </>
                    ) : null}
                    {!actionValid ? (
                      <small role="status">
                        {zh
                          ? !draft.action?.employeeId
                            ? '请选择员工。'
                            : !draft.projectIds.length && draft.action?.kind === 'project_task'
                              ? '请选择目标项目。'
                              : !taskSelectionConfirmed
                                ? '请核对并重选任务方式。'
                                : taskSelection === 'specified'
                                  ? '请选择当前项目的已有任务。'
                                  : '事件任务需要使用事件触发。'
                          : 'Complete the employee, target project, or task selection above.'}
                      </small>
                    ) : null}
                  </fieldset>
                  <fieldset className="automation-form-section">
                    <legend>{zh ? '运行安排' : 'Schedule'}</legend>
                    <div className="automation-form-grid">
                      <SelectField
                        label={zh ? '触发方式' : 'Trigger'}
                        value={draft.triggerKind ?? 'manual'}
                        options={triggerOptions(zh).filter(([value]) => draft.action?.kind !== 'conversation' || value !== 'event')}
                        onChange={(value) => setDraft({ ...draft, triggerKind: value as AutomationTriggerKind })}
                      />
                      <SelectField
                        label={zh ? '重复触发时' : 'Overlapping triggers'}
                        value={draft.blockStrategy ?? 'serial'}
                        options={[
                          ['serial', zh ? '依次执行' : 'Queue'],
                          ['discard', zh ? '跳过新触发' : 'Discard new'],
                          ['cover', zh ? '替换待执行项' : 'Replace queued'],
                        ]}
                        onChange={(value) => setDraft({ ...draft, blockStrategy: value as AutomationBlockStrategy })}
                      />
                    </div>
                    <TriggerFields draft={draft} setDraft={setDraft} triggerValid={triggerValid} zh={zh} />
                    {(draft.triggerKind ?? 'manual') !== 'manual' ? <small>{zh ? `按 ${draft.timezone || 'UTC'} 时间运行` : `Runs in ${draft.timezone || 'UTC'}`}</small> : null}
                  </fieldset>
                  {/* 时区与执行上限直接展示，避免隐藏影响定时执行的设置。 */}
                  <fieldset className="automation-form-section">
                    <legend>{zh ? '限额与时区' : 'Limits and time zone'}</legend>
                    <label>
                      <span>{(draft.triggerKind ?? 'manual') === 'manual' ? (zh ? '每日限额统计时区' : 'Time zone for daily limits') : zh ? '时区（如 Asia/Shanghai）' : 'Time zone (for example, Asia/Shanghai)'}</span>
                      <input value={draft.timezone ?? ''} onChange={(event) => setDraft({ ...draft, timezone: event.currentTarget.value })} />
                    </label>
                    <div className="automation-form-grid">
                      <label>
                        <span>{zh ? '每日运行上限' : 'Runs per day'}</span>
                        <input type="number" min="1" value={draft.maxRunsPerDayText} placeholder={zh ? '不限' : 'Unlimited'} onChange={(event) => setDraft({ ...draft, maxRunsPerDayText: event.currentTarget.value })} />
                      </label>
                      <label>
                        <span>{zh ? '每日用量上限（Token）' : 'Daily usage limit (tokens)'}</span>
                        <input type="number" min="1" value={draft.maxTokensPerDayText} placeholder={zh ? '不限' : 'Unlimited'} onChange={(event) => setDraft({ ...draft, maxTokensPerDayText: event.currentTarget.value })} />
                      </label>
                    </div>
                  </fieldset>
                </div>
              </div>
            </fieldset>
          </FormDialog>
        ) : null}
      </MotionPresence>
      <MotionPresence>
        {pendingDelete ? (
          <FormDialog
            title={zh ? `删除“${pendingDelete.name}”？` : `Delete “${pendingDelete.name}”?`}
            description={
              zh
                ? '此自动化将不再接受新的运行，历史运行记录会保留。' + (dirty && editingId === pendingDelete.id ? ' 当前未保存的修改也将丢弃。' : '')
                : 'This automation will no longer accept new runs. Run history is kept.' + (dirty && editingId === pendingDelete.id ? ' Unsaved changes will be discarded.' : '')
            }
            zh={zh}
            busy={Boolean(busyId)}
            danger
            submitLabel={zh ? '删除自动化' : 'Delete automation'}
            onClose={() => setPendingDelete(null)}
            onSubmit={(event) => {
              event.preventDefault();
              return mutate(`delete:${pendingDelete.id}`, pendingDelete.name, () => props.client!.deleteAutomation(pendingDelete.id)).then((deleted) => {
                if (deleted) {
                  setTasks((current) => current.filter((task) => task.id !== pendingDelete.id));
                  setPendingDelete(null);
                  if (selectedId === pendingDelete.id) {
                    if (props.client) retainedSelection.delete(props.client);
                    resetTransient();
                    setSelectedId(null);
                    setEditingId(null);
                    setEditMode(false);
                    setBaseline(null);
                  }
                }
              });
            }}
          >
            {operationError ? (
              <p className="automations-error" role="alert">
                {operationError}
              </p>
            ) : null}
          </FormDialog>
        ) : null}
      </MotionPresence>
    </section>
  );
}

/** 阅读态直接展示已保存定义，保留编辑态全部配置及明确的运行状态，不把禁用输入框伪装成详情。 */
function AutomationReadOnly({
  task,
  projects,
  employees,
  projectTasks,
  projectTasksPending,
  zh,
}: {
  task: AutomationTaskRecord;
  projects: ProjectRecord[];
  employees: DigitalEmployeeTemplateRecord[];
  projectTasks: Array<{ id: string; taskCode?: string; title: string }>;
  projectTasksPending: boolean;
  zh: boolean;
}) {
  const action = task.action;
  const none = zh ? '无' : 'None';
  const unknown = zh ? '当前不可用' : 'Currently unavailable';
  const unlimited = zh ? '不限' : 'Unlimited';
  const config = task.triggerConfig;
  const taskSelection = action.taskSelection ?? (action.taskId ? 'specified' : action.useEventTask ? 'event' : 'create');
  const selectedExistingTask = projectTasks.find((item) => item.id === action.taskId);
  const selectedEmployee = employees.find((item) => item.id === action.employeeId);
  const kinds: Record<string, string> = {
    task_created: zh ? '任务创建' : 'Task created',
    task_updated: zh ? '任务更新' : 'Task updated',
    task_status_changed: zh ? '旧手工状态变化（待核对）' : 'Legacy status change (review required)',
    task_lifecycle_changed: zh ? '事项生命周期变化' : 'Item lifecycle changed',
    code_changed: zh ? '代码变化' : 'Code changed',
  };
  const trigger = triggerOptions(zh).find(([value]) => value === task.triggerKind)?.[1] ?? task.triggerKind;
  const selectionLabels: Record<string, string> = {
    specified: zh ? '指定已有任务' : 'Specified existing task',
    event: zh ? '使用事件任务' : 'Event task',
    pool: zh ? '领取任务池任务' : 'Task pool',
    create: zh ? '创建新任务' : 'Create task',
  };
  const overlap = { serial: zh ? '依次执行' : 'Queue', discard: zh ? '跳过新触发' : 'Discard new', cover: zh ? '替换待执行项' : 'Replace queued' }[task.blockStrategy];
  const projectList = task.projectIds
    .filter((id) => id !== temporaryWorkspaceId)
    .map((id) => projects.find((p) => p.id === id)?.name ?? unknown)
    .join(zh ? '、' : ', ');
  const rows = (entries: Array<[string, string | number]>) => (
    <dl className="automation-readonly-grid">
      {entries.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
  return (
    <div className="automation-editor-layout automation-readonly-layout">
      <div className="automation-readonly-primary">
        <section className="automation-readonly-section">
          <h3>{zh ? '执行内容' : 'Instructions and projects'}</h3>
          {rows([[zh ? '名称' : 'Name', task.name], ...(task.description ? [[zh ? '说明' : 'Description', task.description] as [string, string]] : [])])}
          <div className="automation-readonly-instruction">
            <h4>{zh ? '指令' : 'Instruction'}</h4>
            <p>{task.prompt || none}</p>
          </div>
          {rows([[zh ? '目标项目' : 'Target projects', action.kind === 'conversation' ? (zh ? '不绑定项目 · Astra 内部工作区' : 'Internal workspace without a project') : projectList || none]])}
        </section>
        <section className="automation-readonly-section">
          <h3>{zh ? '运行状态' : 'Run status'}</h3>
          {rows([
            [zh ? '状态' : 'Status', task.status === 'paused' ? (zh ? '已暂停' : 'Paused') : zh ? '已启用' : 'Enabled'],
            [zh ? '下次执行' : 'Next run', scheduleLabel(task, zh)],
            [zh ? '上次触发' : 'Last triggered', task.lastTriggeredAt ? formatDate(task.lastTriggeredAt) : none],
          ])}
          <p className="automation-readonly-note">{zh ? '执行历史可通过左侧此条自动化的会话按钮查看。' : 'Use this automation’s conversation button on the left to review run history.'}</p>
        </section>
      </div>
      <div className="automation-editor-settings">
        <section className="automation-readonly-section">
          <h3>{zh ? '执行动作' : 'Action'}</h3>
          {rows([
            [zh ? '动作' : 'Action', action.kind === 'conversation' ? (zh ? '自动化会话' : 'Automation conversation') : action.kind === 'employee_work' ? (zh ? '员工工作' : 'Employee work') : zh ? '处理项目任务' : 'Process project tasks'],
            ...(action.kind !== 'conversation' ? [[zh ? '员工' : 'Employee', selectedEmployee?.name ?? (action.employeeId ? unknown : none)] as [string, string]] : []),
            ...(action.kind === 'project_task' ? [[zh ? '任务选择' : 'Task selection', selectionLabels[taskSelection] ?? taskSelection] as [string, string]] : []),
            ...(action.kind === 'project_task' && taskSelection === 'specified'
              ? [
                  [
                    zh ? '已有任务' : 'Existing task',
                    selectedExistingTask ? [selectedExistingTask.taskCode, selectedExistingTask.title].filter(Boolean).join(' · ') : action.taskId ? (projectTasksPending ? (zh ? '正在读取任务…' : 'Loading tasks…') : unknown) : none,
                  ] as [string, string],
                ]
              : []),
            ...(action.kind === 'project_task' && taskSelection !== 'create'
              ? ([
                  [
                    zh ? '事项生命周期' : 'Item lifecycle',
                    action.taskFilter?.managementStatuses?.length ? (zh ? '旧条件待核对 · ' : 'Legacy conditions · ') + action.taskFilter.managementStatuses.join(', ') : zh ? '仅未完成' : 'Open items only',
                  ],
                  [zh ? '任务类型' : 'Task types', action.taskFilter?.taskTypes?.join(', ') || unlimited],
                  [zh ? '必须包含的标签' : 'Required tags', action.taskFilter?.requiredTags?.join(', ') || unlimited],
                ] as Array<[string, string]>)
              : []),
          ])}
          {task.migrationIssue ? <p className="automation-warning">{task.migrationIssue}</p> : null}
        </section>
        <section className="automation-readonly-section">
          <h3>{zh ? '运行安排' : 'Schedule'}</h3>
          {rows([
            [zh ? '触发方式' : 'Trigger', trigger],
            [zh ? '重复触发时' : 'Overlapping triggers', overlap ?? none],
            ...(task.triggerKind === 'once' ? [[zh ? '执行时间' : 'Run time', config.at ? formatAutomationOnceInput(config.at, task.timezone).replace('T', ' ') : none] as [string, string]] : []),
            ...(task.triggerKind === 'interval' ? [[zh ? '间隔分钟' : 'Interval minutes', config.everyMinutes ?? none] as [string, string | number]] : []),
            ...(['daily', 'weekly'].includes(task.triggerKind) ? [[zh ? '当地时间' : 'Local time', config.localTime ?? '09:00'] as [string, string]] : []),
            ...(task.triggerKind === 'weekly'
              ? [
                  [
                    zh ? '执行日' : 'Run days',
                    weekdayOptions
                      .filter((option) => config.weekdays?.includes(Number(option.value)))
                      .map((option) => (zh ? option.zh : option.en))
                      .join(zh ? '、' : ', ') || none,
                  ] as [string, string],
                ]
              : []),
            ...(task.triggerKind === 'rrule' ? [['RFC 5545 RRULE', config.rrule || none] as [string, string]] : []),
            ...(task.triggerKind === 'event' ? [[zh ? '触发事件' : 'Trigger events', config.eventKinds?.map((k) => kinds[k] ?? k).join(zh ? '、' : ', ') || (zh ? '待核对事件' : 'Event review required')] as [string, string]] : []),
          ])}
          {weeklyScheduleNeedsDays(task) ? <p className="automation-warning">{zh ? '请补选执行日后继续。' : 'Select run days before resuming.'}</p> : null}
        </section>
        <section className="automation-readonly-section">
          <h3>{zh ? '限额与时区' : 'Limits and time zone'}</h3>
          {rows([
            [zh ? '时区' : 'Time zone', task.timezone || 'UTC'],
            [zh ? '每日运行上限' : 'Runs per day', task.maxRunsPerDay ?? unlimited],
            [zh ? '每日用量上限（Token）' : 'Daily usage limit (tokens)', task.maxTokensPerDay ?? unlimited],
          ])}
          <p className="automation-readonly-note">{zh ? '完全访问权限 · 执行时无需逐次批准' : 'Full access without per-action approval'}</p>
        </section>
      </div>
    </div>
  );
}

function EmptyState(props: { title: string; body: string }) {
  return (
    <section className="automations-empty">
      <Clock aria-hidden="true" />
      <strong>{props.title}</strong>
      <p>{props.body}</p>
    </section>
  );
}

function SelectField(props: { label: string; value: string; options: Array<[string, string]>; onChange(value: string): void }) {
  return (
    <label>
      <span>{props.label}</span>
      <AstraSelect size="regular" ariaLabel={props.label} value={props.value} options={props.options.map(([value, label]) => ({ value, label }))} onChange={props.onChange} searchable={false} />
    </label>
  );
}

/** 根据触发方式展示输入，一次性时间使用规则时区的原始表单文本。 */
function TriggerFields(props: { draft: Draft; setDraft(value: Draft): void; triggerValid: boolean; zh: boolean }) {
  const { draft } = props;
  if (draft.triggerKind === 'interval')
    return (
      <label>
        <span>{props.zh ? '间隔分钟' : 'Interval minutes'}</span>
        <input type="number" min="1" value={draft.triggerConfig?.everyMinutes ?? 60} onChange={(event) => props.setDraft({ ...draft, triggerConfig: { ...draft.triggerConfig, everyMinutes: event.currentTarget.valueAsNumber } })} />
      </label>
    );
  if (draft.triggerKind === 'once') {
    /** 日期独立使用原生选择器，合并后继续沿用现有的时区解析。 */
    const [date = '', time = ''] = draft.onceAtText.split('T');
    const updateOnce = (nextDate: string, nextTime: string) => props.setDraft({ ...draft, onceAtText: nextDate || nextTime ? `${nextDate}T${nextTime}` : '' });
    return (
      <div className="automation-form-field">
        <div className="automation-form-grid">
          <label>
            <span>{props.zh ? '执行日期' : 'Run date'}</span>
            <input type="date" required value={date} onChange={(event) => updateOnce(event.currentTarget.value, time)} />
          </label>
          <label>
            <span>{props.zh ? '执行时间' : 'Run time'}</span>
            <ClockTimeInput required aria-invalid={Boolean(date && time) && !props.triggerValid} value={time} onChange={(event) => updateOnce(date, event.currentTarget.value)} />
          </label>
        </div>
        {date && time && !props.triggerValid ? <small role="alert">{props.zh ? '执行时间或时区无效。' : 'The run time or time zone is invalid.'}</small> : null}
      </div>
    );
  }
  if (draft.triggerKind === 'daily' || draft.triggerKind === 'weekly') {
    /** 每日和每周沿用同一当地时间输入。 */
    const localTime = (
      <label>
        <span>{props.zh ? '当地时间' : 'Local time'}</span>
        <ClockTimeInput value={draft.triggerConfig?.localTime ?? '09:00'} onChange={(event) => props.setDraft({ ...draft, triggerConfig: { ...draft.triggerConfig, localTime: event.currentTarget.value } })} />
      </label>
    );
    if (draft.triggerKind === 'daily') return localTime;
    /** 仅回显有效的已保存执行日，缺失或无效的旧配置留空供用户补选。 */
    const weekdays = draft.triggerConfig?.weekdays;
    const selected = hasValidAutomationWeekdays(weekdays) ? weekdays.map(String) : [];
    const options = weekdayOptions.map(({ value, zh, en }) => ({ value, label: props.zh ? zh : en }));
    const label = props.zh ? '执行日' : 'Run days';
    return (
      <div className="automation-form-grid">
        <label>
          <span>{label}</span>
          <AstraSelect
            size="regular"
            ariaLabel={label}
            value=""
            selectedValues={selected}
            options={options}
            searchable={false}
            triggerLabel={
              selected.length
                ? options
                    .filter((option) => selected.includes(option.value))
                    .map((option) => option.label)
                    .join(props.zh ? '、' : ', ')
                : props.zh
                  ? '选择星期'
                  : 'Select days'
            }
            onChange={(value) => {
              /** 重新点击已选日期会移除该日，最后一项取消后必须重新选择才能保存。 */
              const next = selected.includes(value) ? selected.filter((day) => day !== value) : [...selected, value];
              props.setDraft({ ...draft, triggerConfig: { ...draft.triggerConfig, weekdays: next.map(Number) } });
            }}
          />
        </label>
        {localTime}
      </div>
    );
  }
  if (draft.triggerKind === 'rrule')
    return (
      <label>
        <span>RFC 5545 RRULE</span>
        <input placeholder="FREQ=WEEKLY;BYDAY=MO,WE;BYHOUR=9" value={draft.triggerConfig?.rrule ?? ''} onChange={(event) => props.setDraft({ ...draft, triggerConfig: { ...draft.triggerConfig, rrule: event.currentTarget.value } })} />
      </label>
    );
  if (draft.triggerKind === 'event') {
    /** 任务事件和代码事件使用独立流，选择代码时明确替换原流。 */
    const eventOptions = [
      { value: 'task_created', label: props.zh ? '任务创建' : 'Task created' },
      { value: 'task_updated', label: props.zh ? '任务更新' : 'Task updated' },
      { value: 'task_lifecycle_changed', label: props.zh ? '事项生命周期变化' : 'Item lifecycle changed' },
      { value: 'code_changed', label: props.zh ? '代码变化' : 'Code changed' },
    ];
    /** 保存过的精确筛选不能在简化界面时被丢弃。 */
    const selected = draft.triggerConfig?.eventKinds ?? [];
    return (
      <label>
        <span>{props.zh ? '触发事件' : 'Trigger events'}</span>
        <AstraSelect
          size="regular"
          ariaLabel={props.zh ? '选择触发事件' : 'Choose trigger events'}
          value=""
          selectedValues={selected}
          options={[...eventOptions, ...selected.filter((value) => !eventOptions.some((option) => option.value === value)).map((value) => ({ value, label: value }))]}
          triggerLabel={selected.length ? selected.map((value) => eventOptions.find((option) => option.value === value)?.label ?? value).join('、') : props.zh ? '请选择事件' : 'Select an event'}
          onChange={(value) => {
            /** 只改用户明确选择的筛选，不改变任务选择策略。 */
            const taskEvents = selected.filter((kind) => kind !== 'code_changed');
            const eventKinds = !value ? [] : value === 'code_changed' ? ['code_changed'] : taskEvents.includes(value) ? taskEvents.filter((kind) => kind !== value) : [...taskEvents, value];
            props.setDraft({ ...draft, triggerConfig: { ...draft.triggerConfig, eventKinds, ...(!eventKinds.includes('task_lifecycle_changed') ? { beforeLifecycleState: undefined, afterLifecycleState: undefined } : {}) } });
          }}
        />
        {selected.includes('task_lifecycle_changed')
          ? (['beforeLifecycleState', 'afterLifecycleState'] as const).map((key) => (
              <SelectField
                key={key}
                label={key === 'beforeLifecycleState' ? (props.zh ? '变化前生命周期' : 'Previous lifecycle') : props.zh ? '变化后生命周期' : 'Next lifecycle'}
                value={draft.triggerConfig?.[key] ?? ''}
                options={[
                  ['', props.zh ? '不限' : 'Any'],
                  ['open', props.zh ? '未完成' : 'Open'],
                  ['completed', props.zh ? '已完成' : 'Completed'],
                  ['cancelled', props.zh ? '已取消' : 'Cancelled'],
                  ['legacy_review', props.zh ? '历史状态待核对' : 'Review required'],
                ]}
                onChange={(value) => props.setDraft({ ...draft, triggerConfig: { ...draft.triggerConfig, [key]: value || undefined } })}
              />
            ))
          : null}
      </label>
    );
  }
  return null;
}

/** 新建规则默认不绑定项目，执行不依赖任何项目。 */
function emptyDraft(): Draft {
  return {
    action: { kind: 'conversation', employeeId: null },
    taskStatusesText: '',
    taskTypesText: '',
    requiredTagsText: '',
    name: '',
    description: '',
    prompt: '',
    projectIds: [],
    triggerKind: 'manual',
    triggerConfig: {},
    onceAtText: '',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    conversationMode: 'independent',
    originalConversationId: null,
    permissionMode: 'full-access',
    modelSourceId: 'inherit',
    modelId: 'inherit',
    reasoningEffort: null,
    serviceTier: null,
    fastMode: false,
    skillId: null,
    pluginIds: [],
    blockStrategy: 'serial',
    queueCapacity: 10,
    maxRunsPerDay: null,
    maxRunsPerDayText: '',
    maxTokensPerDay: null,
    maxTokensPerDayText: '',
    retentionDays: 30,
    notifications: { success: true, failure: true, blocked: true },
  };
}

/** 只提交业务触发配置，执行参数由统一默认决定。 */
function normalizeDraft(draft: Draft, onceAt: string | null): AutomationTaskInput {
  return {
    ...(draft.confirmLifecycleMigration ? { confirmLifecycleMigration: true as const } : {}),
    name: draft.name,
    description: draft.description,
    prompt: draft.prompt,
    projectIds: draft.action?.kind === 'conversation' ? [] : draft.projectIds,
    action:
      draft.action?.kind === 'project_task'
        ? {
            ...draft.action,
            taskSelection: draft.action.taskSelection ?? (draft.action.taskId ? 'specified' : draft.action.useEventTask ? 'event' : 'create'),
            taskFilter: { managementStatuses: [], lifecycleStates: ['open'], taskTypes: splitFilterValues(draft.taskTypesText), requiredTags: splitFilterValues(draft.requiredTagsText) },
          }
        : draft.action,
    triggerKind: draft.triggerKind,
    triggerConfig: draft.triggerKind === 'once' ? { ...draft.triggerConfig, at: onceAt ?? undefined } : draft.triggerConfig,
    timezone: draft.timezone,
    permissionMode: 'full-access',
    blockStrategy: draft.blockStrategy,
    notifications: draft.notifications,
    maxRunsPerDay: draft.maxRunsPerDayText ? Number(draft.maxRunsPerDayText) : null,
    maxTokensPerDay: draft.maxTokensPerDayText ? Number(draft.maxTokensPerDayText) : null,
  };
}

/** 未改动当地时间时保留已保存的秒和毫秒，否则按当前规则时区转换。 */
function resolveDraftOnceAt(draft: Draft): string | null {
  if (!draft.onceAtText) return null;
  if (draft.triggerConfig?.at && formatAutomationOnceInput(draft.triggerConfig.at, draft.timezone || 'UTC') === draft.onceAtText) return draft.triggerConfig.at;
  return parseAutomationOnceInput(draft.onceAtText, draft.timezone || 'UTC');
}

/** 保存时解析筛选，输入过程中保留分隔符。 */
function splitFilterValues(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[\n,，]/u)
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  ];
}

function triggerOptions(zh: boolean): Array<[string, string]> {
  return [
    ['manual', zh ? '仅手动' : 'Manual only'],
    ['once', zh ? '单次' : 'Once'],
    ['interval', zh ? '固定间隔' : 'Interval'],
    ['daily', zh ? '每日' : 'Daily'],
    ['weekly', zh ? '每周' : 'Weekly'],
    ['rrule', zh ? '自定义重复规则（RRULE）' : 'Custom recurrence rule (RRULE)'],
    ['event', zh ? '事件触发' : 'Event'],
  ];
}

/** 把空目标或已删除项目呈现为无项目，避免展示内部项目标识。 */
function projectNames(ids: string[], projects: ProjectRecord[], zh: boolean): string {
  const names = ids.map((id) => projects.find((project) => project.id === id)?.name).filter((name): name is string => Boolean(name));
  return names.length === 0 ? (zh ? '无项目' : 'No project') : names.join(', ');
}

function formatDate(value: string): string {
  return formatAstraDateTime(value, undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
/** 复用列表排程文案，区分已暂停与自定义规则已无后继时间。 */
function scheduleLabel(task: AutomationTaskRecord, zh: boolean): string {
  if (task.status === 'paused') return zh ? '已暂停' : 'Paused';
  if (automationEventTaskMissing(task.action)) return zh ? '仅事件触发' : 'Event only';
  if (task.triggerKind === 'manual') return zh ? '手动触发' : 'Manual';
  if (task.triggerKind === 'rrule' && !task.nextRunAt) return zh ? '无后续计划' : 'No upcoming schedule';
  return task.nextRunAt ? formatDate(task.nextRunAt) : zh ? '等待计算' : 'Awaiting schedule';
}
/** 运行状态区分执行与成果验收，不能把待验收显示为运行中。 */
