import { WorkspaceHeaderTabs, useWorkspaceTab } from '../features/workspace/WorkspaceHeaderTabs.js';
import {
  formatTaskManagementStatusLabel,
  isTaskPriority,
  normalizeTaskSchedule,
  taskScheduleDate,
  taskScheduleDay,
  temporaryWorkspaceId,
  type TaskManagementStatusDefinition,
  type TaskSchedule,
  type TaskType,
  type ZentaoInstanceRecord,
  type ZentaoLinkKind,
  type ZentaoPlanItem,
} from '@astra/shared';
import { Alert, Button, DatePicker, Dropdown, Form, Popconfirm, Segmented, Select, Tag, theme, type SelectProps } from '@skylight-f/tl-design';
import planDatePickerChineseModule from '@skylight-f/tl-design/es/date-picker/locale/zh_CN.js';
import { CaretLeftIcon } from '@phosphor-icons/react/dist/csr/CaretLeft';
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { CaretDownIcon } from '@phosphor-icons/react/dist/csr/CaretDown';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';
import dayjs from 'dayjs';
import 'dayjs/locale/zh-cn.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AppShellSettings } from '../features/settings/settingsContracts.js';
import { TLDesignScope } from '../ui/TLDesignScope.js';
import { ModalPortal } from '../ui/ModalPortal.js';
import { useOpenWorkspaceWebLink } from '../features/workspace/WorkspaceBrowser.js';
import { FormDialog } from '../ui/FormDialog.js';
import { usePlanConfirm } from './PlanOperationControls.js';
import { useTaskDevelopment } from './useTaskDevelopment.js';
import type { TaskRecord, UpdateTaskRelationshipsRequest, UpdateTaskRequest } from '../features/tasks/taskContracts.js';
import type { NativeConversationChoice } from '../session/sessionTypes.js';
import type { TaskEditResult } from './TaskDetailPaneContent.js';
import { TaskPlanTypeTag, planStatusTagColor } from './TaskPlanTimeline.js';
import { UnifiedPlanBoard, type UnifiedPlanItem, type UnifiedPlanRow, type UnifiedPlanCellDescription, type UnifiedPlanCellEdit, type UnifiedPlanCellCommitResult, type UnifiedPlanCellDraft } from './UnifiedPlanBoard.js';
import { sameGanttRange, sameGanttSnapshot, type PlanGanttSnapshot, type PlanGanttMutation, type PlanGanttResult } from './planGanttRange.js';
import { planMetadataFields, samePlanFieldValue, updateInlinePlanDate, updateInlinePlanMetadata, updateInlineProjectAllocation, type PlanFieldPatch, type PlanMetadataField } from './planInlineEditing.js';
import { UnifiedPlanItemFields } from './UnifiedPlanItemFields.js';
import { PlanStaffingAssignmentDialog, PlanStaffingDayCells, PlanStaffingSettingsDialog, type PlanStaffingQuickCommit } from './PlanStaffingPanels.js';
import { PlanWorkbookImportDialog, type WorkbookStaffingImport } from './PlanWorkbookImportDialog.js';
import { preparePlanWorkbookImport } from './planWorkbookCommit.js';
import { ensurePlanStaffingPerson, planStaffingReferencesRow, readPlanStaffing, setPlanStaffing, setPlanStaffingAssignments, setPlanStaffingMergeFields, updatePlanStaffingGroup, type PlanStaffingState } from './planStaffingModel.js';
import {
  createPlanItem,
  getPlanCellValue,
  isUnifiedPlanRowKey,
  getPlanRowMetadata,
  readUnifiedPlan,
  setPlanCellValue,
  setPlanRowMetadata,
  setUnifiedPlan,
  setPlanLayout,
  updatePlanItem,
  removePlanItem,
  verifyPlanSourceRef,
  type UnifiedPlanState,
  type UnifiedPlanStandalone,
  type UnifiedPlanColumn,
} from './unifiedPlanModel.js';
import { buildPlanItems, formatPlanRange, planPeriod, todayForPlan, type PlanItem, type PlanKind, type PlanScale } from './taskPlanModel.js';
import { isEvolutionTask, resolveTaskManagementStatus, taskDevelopmentConversation } from './taskWorkspaceModel.js';
import { taskLifecycleLabel, taskLifecycleIsClosed, taskLifecycleUiConfig } from './taskLifecycleUi.js';
import { useZentaoPlanFeed, type ZentaoPlanClient } from './useZentaoPlanFeed.js';
import { usePlanTasks } from './usePlanTasks.js';
import {
  buildScheduleItems,
  effectivePlanSchedule,
  isScheduleItemIgnored,
  localPlanFor,
  localScheduleItemId,
  restoreScheduleItem,
  scheduleIdentity,
  setScheduleItemIgnored,
  setLocalPlanning,
  sharedWork,
  splitProjectsFor,
  usePersonalSchedule,
  type ScheduleItem,
} from './personalScheduleModel.js';
import { PersonalSchedule } from './PersonalSchedule.js';
import { LocalPlanningDialog } from './LocalPlanningDialog.js';
import { ZentaoSourceEditDialog, type ZentaoSourceEditClient, type ZentaoSourceEditTarget } from './ZentaoSourceEditDialog.js';
import { TaskProjectSplitSelect } from './TaskProjectSplitSelect.js';
import './task-plan.css';
import { TeamPlan, TeamPlanModes, TeamFields, teamPlanningMetadata, type TeamRow } from './TeamPlan.js';

type Language = 'zh-CN' | 'en-US';
type PlanView = 'team' | 'personal' | 'all' | 'gantt' | PlanKind;
type ActivePlanView = 'team' | 'personal' | 'gantt';
type PlanProject = { id: string; name: string };
type PlanSource = 'all' | 'zentao' | 'imported' | 'local';
type PlanFilterSurface = 'team' | 'gantt';
type PlanFilters = { project: string; source: PlanSource; status: string; priority: string };
type PlanDateDraft = { dates: TaskSchedule; original: TaskSchedule | null };
type PlanFilterOption<Value extends string> = { value: Value; label: string };
type EditablePlanSource = { kind: 'local'; item: PlanItem } | { kind: 'remote'; item: ZentaoPlanItem } | { kind: 'standalone'; item: UnifiedPlanStandalone };

function PlanFilterSelect<Value extends string>({ options, ...props }: SelectProps<Value, PlanFilterOption<Value>> & { options: PlanFilterOption<Value>[] }) {
  const { token } = theme.useToken();
  return (
    <div className="task-plan-filter-select">
      <div className="task-plan-filter-labels" style={{ fontSize: token.fontSize, fontWeight: token.fontWeightStrong }} aria-hidden="true">
        {options.map(({ value, label }) => (
          <span key={value}>{label}</span>
        ))}
      </div>
      <Select<Value, PlanFilterOption<Value>> {...props} options={options} popupMatchSelectWidth />
    </div>
  );
}

const planKinds: readonly PlanKind[] = ['requirement', 'task', 'defect'];
const views: readonly ActivePlanView[] = ['gantt', 'team', 'personal'];
const noPlanFilters: PlanFilters = { project: '', source: 'all', status: '', priority: '' };
const planCellDraftKey = 'astra.plan.cell-draft.v1';
const planDateDraftsKey = 'astra.plan.date-drafts';
const planKindsByZentao: Record<ZentaoLinkKind, PlanKind> = { story: 'requirement', task: 'task', bug: 'defect' };
const viewLabels = {
  'zh-CN': { team: '团队负荷', personal: '个人工时', all: '全部事项', requirement: '需求', task: '任务', defect: 'Bug', gantt: '计划工作台' },
  'en-US': { team: 'Team workload', personal: 'My schedule', all: 'All items', requirement: 'Requirements', task: 'Tasks', defect: 'Bugs', gantt: 'Plan board' },
};

interface TaskPlanWorkspaceProps {
  projects: readonly PlanProject[];
  activeProjectId?: string;
  taskDetailOpen: boolean;
  knownTasks: readonly TaskRecord[];
  loadProjectTasks?: (projectId: string) => Promise<TaskRecord[]>;
  statusDefinitions: readonly TaskManagementStatusDefinition[];
  completedStatusId: string;
  language: Language;
  appearance: AppShellSettings['appearance'];
  zentaoInstances: readonly ZentaoInstanceRecord[];
  zentaoClient?: ZentaoPlanClient;
  /** 无已认证禅道实例时，三个禅道操作按钮统一跳转此回调进入设置页。 */
  onOpenZentaoSettings(intent?: { kind: 'story' | 'items'; projectId: string; tasks: TaskRecord[] }): void;
  onCreate(type: TaskType, projectId: string, parent?: TaskRecord): void;
  onImport?(projectId: string, tasks: TaskRecord[]): void;
  onImportStory?(projectId: string, tasks: TaskRecord[]): void;
  onOpenSource(url: string): Promise<boolean>;
  onOpen(task: TaskRecord): void;
  onContinue(task: TaskRecord, signal: AbortSignal): Promise<boolean>;
  /** 操作列的快捷删除；由工作台决定子任务处理策略并弹出确认。 */
  onDeleteTask?(taskId: string): Promise<boolean>;
  onUpdateContent(id: string, input: UpdateTaskRequest): Promise<TaskEditResult>;
  /** 单元格核对原版本，不将后台刷新后的版本自动用于旧草稿。 */
  onUpdateCellContent?(id: string, input: UpdateTaskRequest): Promise<TaskEditResult>;
  onUpdateCellStatus?(id: string, status: string, expectedUpdatedAt: string, original: TaskRecord): Promise<TaskEditResult | undefined>;
  onUpdateRelationship(id: string, input: UpdateTaskRelationshipsRequest): Promise<TaskEditResult>;
  /** 每个需求/事项关联的会话，用于需求详情与作为执行片段继续。 */
  conversationsByTask?: ReadonlyMap<string, readonly NativeConversationChoice[]>;
  onOpenConversation?: (conversation: NativeConversationChoice) => void;
}

function usesLocalRequirementTitle(item: PlanItem): boolean {
  return item.kind === 'requirement' && (!item.fromZentao || item.source?.kind === 'story');
}

function readPlanDateDrafts(): Record<string, PlanDateDraft> {
  try {
    const entries = Object.entries((JSON.parse(window.sessionStorage.getItem(planDateDraftsKey) ?? '{}') ?? {}) as Record<string, PlanDateDraft>);
    const date = (value: unknown) => typeof value === 'string' && (!value || taskScheduleDay(value) !== null);
    return Object.fromEntries(entries.filter(([, entry]) => date(entry?.dates?.startDate) && date(entry?.dates?.endDate) && (entry.original === null || Boolean(normalizeTaskSchedule(entry.original)))));
  } catch {
    return {};
  }
}

/** 单窗恢复用户输入与原比较基线；目录、错误、请求进行中状态不落盘。 */
function readPlanCellDraft(): UnifiedPlanCellDraft | null {
  try {
    const draft = JSON.parse(window.sessionStorage.getItem(planCellDraftKey) ?? 'null') as UnifiedPlanCellDraft | null;
    const validText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max;
    const validValue = (value: unknown) =>
      value === null || typeof value === 'boolean' || validText(value, 2000) || (typeof value === 'number' && Number.isFinite(value)) || (Array.isArray(value) && value.length <= 64 && value.every((part) => validText(part, 256)));
    if (
      !draft ||
      !isUnifiedPlanRowKey(draft.rowId) ||
      !validText(draft.columnId, 160) ||
      !validText(draft.rowLabel, 500) ||
      !validText(draft.columnLabel, 200) ||
      !draft.description ||
      !['text', 'number', 'date', 'select', 'checkbox', 'multiselect', 'person', 'project'].includes(draft.description.type) ||
      !validValue(draft.description.value) ||
      !validValue(draft.value) ||
      (draft.description.revision !== undefined && !validText(draft.description.revision, 16384)) ||
      (draft.rawNumber !== undefined && !validText(draft.rawNumber, 150))
    )
      return null;
    return {
      rowId: draft.rowId,
      columnId: draft.columnId,
      rowLabel: draft.rowLabel,
      columnLabel: draft.columnLabel,
      description: { type: draft.description.type, value: draft.description.value, revision: draft.description.revision, multiple: draft.description.multiple === true, editable: true },
      value: draft.value,
      rawNumber: draft.rawNumber,
    };
  } catch {
    return null;
  }
}
function stashPlanCellDraft(draft: UnifiedPlanCellDraft | null): void {
  try {
    if (!draft) window.sessionStorage.removeItem(planCellDraftKey);
    else {
      const { type, value, revision, multiple } = draft.description;
      // 即使刷新时未收到回执，也不自动重放这次编辑。
      window.sessionStorage.setItem(
        planCellDraftKey,
        JSON.stringify({ rowId: draft.rowId, columnId: draft.columnId, rowLabel: draft.rowLabel, columnLabel: draft.columnLabel, description: { type, value, revision, multiple }, value: draft.value, rawNumber: draft.rawNumber }),
      );
    }
  } catch {
    // 当前窗口仍保留草稿，不因恢复缓存写入失败而提交或清空。
  }
}

function samePlanDates(left: TaskSchedule | null | undefined, right: TaskSchedule | null | undefined) {
  return left?.startDate === right?.startDate && left?.endDate === right?.endDate;
}

export function TaskPlanWorkspace(props: TaskPlanWorkspaceProps) {
  const openWebLink = useOpenWorkspaceWebLink();
  const lang = props.language;
  const zh = lang === 'zh-CN';
  const { confirm: confirmPlan, confirmation: planConfirmation } = usePlanConfirm(zh);
  const [storedView, setView] = useWorkspaceTab<PlanView>('plan', 'gantt');
  const view: ActivePlanView = storedView === 'team' || storedView === 'personal' ? storedView : 'gantt';
  useLayoutEffect(() => {
    if (storedView !== view) setView(view);
  }, [storedView, view, setView]);
  const [kindFilter, setKindFilter] = useState<'all' | PlanKind>('all');
  const team = view === 'team';
  const timeline = team || view === 'gantt';
  const [teamQuery, setTeamQuery] = useState('');
  const [teamMode, setTeamMode] = useState(0);
  const [teamFilters, setTeamFilters] = useState(false);
  const [teamAnchor, setTeamAnchor] = useState(todayForPlan);
  const [teamRiskOnly, setTeamRiskOnly] = useState(false);
  const personal = view === 'personal';
  const schedule = usePersonalSchedule();
  const unified = useMemo(() => readUnifiedPlan(schedule.data), [schedule.data]);
  const staffing = useMemo(() => readPlanStaffing(schedule.data), [schedule.data]);
  const staffingPeopleById = useMemo(() => new Map((staffing?.people ?? []).map((person) => [person.id, person])), [staffing]);
  const [staffingMode, setStaffingMode] = useState(false);
  const [staffingClipboard, setStaffingClipboard] = useState<{ rowId: string; scope: string; ids: readonly string[] } | null>(null);
  const [showStaffingImport, setShowStaffingImport] = useState(false);
  const [staffingImportUndo, setStaffingImportUndo] = useState<typeof schedule.data | null>(null);
  const [staffingNotice, setStaffingNotice] = useState('');
  const [staffingSettings, setStaffingSettings] = useState<{ base: typeof schedule.data; parentId?: string } | null>(null);
  const [staffingTarget, setStaffingTarget] = useState<{ rowId: string; date: string; original: Readonly<Record<string, readonly string[]>> } | null>(null);
  const [cellDraft, setCellDraft] = useState(readPlanCellDraft);
  const latestPlanAction = useRef({ data: schedule.data, cellDraft });
  latestPlanAction.current = { data: schedule.data, cellDraft };

  useLayoutEffect(() => stashPlanCellDraft(cellDraft), [cellDraft]);
  const [fieldsTarget, setFieldsTarget] = useState<{ rowId?: string; title?: string; sourcePrefix?: string } | null>(null);
  function saveUnified(next: UnifiedPlanState) {
    const data = setUnifiedPlan(schedule.data, next);
    return Boolean(data && schedule.save(data, schedule.data));
  }
  const [filters, setFilters] = useState<Partial<Record<PlanFilterSurface, PlanFilters>>>({});
  const filterSurface: PlanFilterSurface = team ? 'team' : 'gantt';
  const { project: projectFilter, source: sourceFilter, status: statusFilter, priority: priorityFilter } = filters[filterSurface] ?? noPlanFilters;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showIgnoredItems, setShowIgnoredItems] = useState(false);
  const [sourceEdit, setSourceEdit] = useState<{ target: ZentaoSourceEditTarget; identityKey: string; instanceVersion: string; client: ZentaoSourceEditClient } | null>(null);
  const [ignoreFeedback, setIgnoreFeedback] = useState<string | null>(null);
  const [planningTarget, setPlanningTarget] = useState<{ id: string; fallback: ScheduleItem; localTaskId?: string; remoteKey?: string } | null>(null);
  const [detailOpener, setDetailOpener] = useState<HTMLElement | null>(null);
  // 设置窗口或通知也可以直接打开任务，避免计划弹窗继续遮挡右侧详情。
  useEffect(() => {
    if (!props.taskDetailOpen) return;
    setSelectedId(null);
    setDetailOpener(null);
  }, [props.taskDetailOpen]);
  const [dateDrafts, setDateDrafts] = useState(readPlanDateDrafts);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [period, setPeriod] = useState(() => planPeriod(todayForPlan(), unified.layout.scale));
  const [visibleRange, setVisibleRange] = useState({ first: period.first, last: period.first + period.length - 1 });
  const { scale } = period;
  const visibleRangeRef = useRef(visibleRange);
  visibleRangeRef.current = visibleRange;
  useEffect(() => {
    if (scale === unified.layout.scale) return;
    const range = visibleRangeRef.current;
    const next = planPeriod(taskScheduleDate(Math.floor((range.first + range.last) / 2)), unified.layout.scale);
    setPeriod(next);
    setVisibleRange({ first: next.first, last: next.first + next.length - 1 });
  }, [scale, unified.layout.scale]);
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const requests = useRef(new Set<string>());
  const [feedback, setFeedback] = useState<string | null>(null);

  const projects = useMemo(() => props.projects.filter((project) => project.id !== temporaryWorkspaceId), [props.projects]);
  const projectNames = useMemo(() => new Map(projects.map((project) => [project.id, project.name])), [projects]);
  const scope = !personal && projectNames.has(projectFilter) ? projectFilter : '';
  const createProject = scope || (projects.length === 1 ? projects[0].id : '');
  const importProject = scope || (props.activeProjectId && projectNames.has(props.activeProjectId) ? props.activeProjectId : projects[0]?.id);
  const projectIds = projects
    .map((project) => project.id)
    .sort()
    .join('\n');
  const { tasks, loading, failed, reload, removeConfirmedTask } = usePlanTasks(projectIds, props.loadProjectTasks, props.knownTasks);
  async function deletePlanTask(task: TaskRecord): Promise<boolean> {
    const related = [
      task.id,
      ...buildPlanItems(tasks)
        .filter((item) => item.requirementId === task.id)
        .map((item) => item.task.id),
    ];
    if (related.some((id) => planStaffingReferencesRow(staffing, `local:${id}`))) {
      setFeedback(zh ? '此事项或子事项仍有岗位关联或人员排期。请先在计划工作台解除关联并清空相关排期。' : 'This item or its children still have role links or staffing. Unlink and clear staffing before deletion.');
      return false;
    }
    if (!(await props.onDeleteTask?.(task.id))) return false;
    removeConfirmedTask(task);
    return true;
  }
  const items = useMemo(() => buildPlanItems(tasks), [tasks]);
  const byId = useMemo(() => new Map(items.map((item) => [item.task.id, item])), [items]);
  const showZentao = (personal || (sourceFilter !== 'local' && sourceFilter !== 'imported')) && Boolean(props.zentaoClient);
  /** 三按钮常驻渲染，仅用已认证实例数决定点击走原流程还是进入设置。 */
  const hasZentaoInstances = props.zentaoInstances.length > 0;
  const remoteKind = showZentao && !personal ? 'all' : undefined;
  const workspaceFeed = useZentaoPlanFeed(props.zentaoClient, props.zentaoInstances, remoteKind);
  const personalFeed = useZentaoPlanFeed(props.zentaoClient, props.zentaoInstances, personal && showZentao ? 'all' : undefined);
  const feed = personal ? personalFeed : workspaceFeed;
  const remoteItems = useMemo(() => new Map(feed.items.map((item) => [zentaoPlanKey(item), item])), [feed.items]);
  const identity = useMemo(() => scheduleIdentity(props.zentaoInstances), [props.zentaoInstances]);
  const draftForAnotherSource = Boolean(cellDraft?.rowId.startsWith('zt:') && (!feed.instanceId || !cellDraft.rowId.startsWith(identity.prefix(feed.instanceId))));
  // 旧导入关系只包含实例与网址，不能证明原导入账号。原单修改必须以当前已认证、成功读取的来源行为入口。
  const verifiedCurrentSource = (item: ZentaoPlanItem | undefined): item is ZentaoPlanItem =>
    Boolean(
      item &&
      feed.confirmedKinds[item.kind] &&
      props.zentaoInstances.some((instance) => instance.id === feed.instanceId && instance.authenticationStatus === 'authenticated') &&
      identity.sourceMatches({ instanceId: feed.instanceId, kind: item.kind, objectId: item.objectId, sourceUrl: item.sourceUrl }),
    );
  const sourceOptions = (!feed.failed && props.zentaoInstances.some((instance) => instance.id === feed.instanceId && instance.authenticationStatus === 'authenticated') ? feed.items : []).flatMap((item) => {
    const ref = verifyPlanSourceRef({ scopedKey: identity.issue(feed.instanceId, item.kind, item.objectId), kind: item.kind, objectId: item.objectId, sourceUrl: item.sourceUrl });
    const kind = item.kind === 'story' ? (zh ? '需求' : 'Requirement') : item.kind === 'task' ? (zh ? '任务' : 'Task') : 'Bug';
    return ref ? [{ source: ref, label: `${kind} #${item.objectId} · ${item.title}` }] : [];
  });
  const directory = useMemo(() => new Map(feed.directory?.map((p) => [identity.project(feed.instanceId, p.id), p.name])), [feed.directory, feed.instanceId, identity]);
  const scheduleItems = useMemo(
    () => buildScheduleItems(items, feed.items, identity, feed.instanceId, projectNames, directory, props.completedStatusId, schedule.data, zh, feed.confirmedKinds),
    [items, feed.items, identity, feed.instanceId, projectNames, directory, props.completedStatusId, schedule.data, zh, feed.confirmedKinds],
  );
  const projectedItems = useMemo(() => {
    const related = new Map<string, Set<string>>();
    for (const item of items) {
      const id = localScheduleItemId(item, identity);
      for (const conversation of props.conversationsByTask?.get(item.task.id) ?? []) {
        if (!projectNames.has(conversation.projectId)) continue;
        const ids = related.get(id) ?? new Set<string>();
        ids.add(conversation.projectId);
        related.set(id, ids);
      }
    }
    return scheduleItems.map((item) => ({ ...item, complete: item.status ? item.status === props.completedStatusId : item.complete, relatedProjects: [...new Set([...(item.relatedProjects ?? []), ...(related.get(item.id) ?? [])])] }));
  }, [identity, items, projectNames, props.completedStatusId, props.conversationsByTask, scheduleItems]);
  const scheduleItemsById = useMemo(() => new Map(projectedItems.map((item) => [item.id, item])), [projectedItems]);
  const itemIgnored = (id: string) => isScheduleItemIgnored(schedule.data, id);
  const ignoredInstance = props.zentaoInstances.find((entry) => entry.id === feed.instanceId);
  const ignoredRows = Object.entries(schedule.data.ignoredItems ?? {}).flatMap(([id, record]) => (ignoredInstance && id.startsWith(identity.prefix(ignoredInstance.id)) && itemIgnored(id) ? [{ id, record, instance: ignoredInstance }] : []));
  const saveIgnore = (item: ScheduleItem) => {
    if (!props.zentaoInstances.some((instance) => item.id.startsWith(identity.prefix(instance.id)))) return false;
    const next = setScheduleItemIgnored(schedule.data, item);
    return Boolean(next && schedule.save(next, schedule.data));
  };
  const restoreIgnored = (id: string) => {
    setIgnoreFeedback(null);
    if (!ignoredRows.some((entry) => entry.id === id)) return;
    const next = restoreScheduleItem(schedule.data, id);
    if (!next || !schedule.save(next, schedule.data)) setIgnoreFeedback(zh ? '恢复未保存，请重新读取后重试。' : 'Restore not saved. Read again and retry.');
  };

  const matchesProject = (id: string, project: string) => {
    const item = scheduleItemsById.get(id);
    return !project || (!!item && splitProjectsFor(item, schedule.data).includes(project));
  };
  const scopedItems = items.filter((item) => matchesProject(localScheduleItemId(item, identity), scope));
  const isSourceBound = (item: PlanItem) => Boolean(item.source && identity.sourceMatches(item.source));
  const remoteKeyOf = (item: PlanItem) => (item.source?.instanceId === feed.instanceId && identity.sourceMatches(item.source) ? zentaoPlanKey(item.source) : '');
  const linkedKeys = new Set(items.map(remoteKeyOf));
  const snapshotOf = (item: PlanItem) => (item.kind === 'requirement' && !item.fromZentao ? undefined : remoteItems.get(remoteKeyOf(item)));
  // 只有显式切到禅道来源才依照远端范围筛选；全来源与已导入视图始终保留本机事项。
  const isInZentaoScope = (item: PlanItem) =>
    sourceFilter !== 'zentao' || timeline || feed.scope === 'project' || !item.fromZentao || !item.source || item.source.kind === 'story' || !feed.confirmedKinds[item.source.kind] || Boolean(snapshotOf(item));
  const statuses = useMemo(() => new Map(props.statusDefinitions.map((status) => [status.id, formatTaskManagementStatusLabel(status, lang)])), [lang, props.statusDefinitions]);
  const remoteStatuses = new Map(feed.items.map((item) => [item.status, zentaoStatusLabel(item, lang)]));
  const statusOptions = [
    ...taskLifecycleUiConfig.statuses.map(({ id }) => ({ value: 'lifecycle:' + id, label: (zh ? '事项 · ' : 'Item · ') + taskLifecycleLabel(id, lang) })),
    ...[...statuses].map(([value, label]) => ({ value: 'local:' + value, label })),
    ...[...remoteStatuses].map(([value, label]) => ({ value: `zentao:${value}`, label: `${zh ? '禅道' : 'ZenTao'} · ${label}` })),
  ];
  const status = statusOptions.some((option) => option.value === statusFilter) ? statusFilter : '';
  const priorityOptions = ['p0', 'p1', 'p2', 'p3', 'p4'].map((value) => ({ value, label: value.toUpperCase() }));
  const statusLabel = (item: PlanItem) => {
    const status = resolveTaskManagementStatus(item.task);
    return taskLifecycleLabel(status, lang);
  };
  const localAllocation = (item: PlanItem) => scheduleItemsById.get(localScheduleItemId(item, identity));
  const remoteAllocation = (item: ZentaoPlanItem) => scheduleItemsById.get(identity.issue(feed.instanceId, item.kind, item.objectId));
  const assignedProject = (allocation: ScheduleItem | undefined, fallback: { id: string; name: string }) => {
    const ids = allocation ? splitProjectsFor(allocation, schedule.data).filter((id) => projectNames.has(id)) : [];
    if (ids.length) return { id: JSON.stringify(ids), name: ids.map((id) => projectNames.get(id)).join(' / ') };
    if (allocation && schedule.data.entries[allocation.id]?.manual) {
      const source = allocation.group.startsWith('zt:') ? (zh ? '来源项目 · ' : 'Source project · ') + allocation.groupName : undefined;
      return { id: 'unassigned:' + allocation.id, name: [zh ? '未分配代码项目' : 'No code project assigned', source].filter(Boolean).join(' · ') };
    }
    return fallback;
  };
  const sourceSchedule = (item: ZentaoPlanItem | undefined) => item?.schedule ?? (item ? normalizeTaskSchedule({ startDate: item.startDate ?? item.deadline, endDate: item.deadline ?? item.startDate }) : null);
  const effectiveLocal = (item: PlanItem) => {
    const allocation = localAllocation(item);
    const plan = isSourceBound(item) && allocation ? localPlanFor(allocation, schedule.data) : undefined;
    const statusId = plan?.status ?? resolveTaskManagementStatus(item.task);
    return {
      plan,
      statusId,
      status: plan?.status ? (statuses.get(statusId) ?? statusId) : taskLifecycleLabel(statusId, lang),
      filterStatus: (plan?.status ? 'local:' : 'lifecycle:') + statusId,
      priority: plan?.priority ?? item.task.priority,
      schedule: isSourceBound(item) && allocation ? effectivePlanSchedule(allocation, schedule.data) : item.schedule,
      complete: plan?.status ? statusId === props.completedStatusId : taskLifecycleIsClosed(item.task),
    };
  };
  const effectiveRemote = (item: ZentaoPlanItem) => {
    const allocation = remoteAllocation(item);
    const plan = allocation ? localPlanFor(allocation, schedule.data) : undefined;
    const statusId = plan?.status;
    return {
      plan,
      statusId,
      status: statusId ? (statuses.get(statusId) ?? statusId) : zentaoStatusLabel(item, lang),
      filterStatus: statusId ? 'local:' + statusId : 'zentao:' + item.status,
      priority: plan?.priority ?? zentaoPlanPriority(item.priority),
      schedule: allocation ? effectivePlanSchedule(allocation, schedule.data) : sourceSchedule(item),
      complete: statusId ? statusId === props.completedStatusId : ['done', 'closed', 'cancel', 'resolved'].includes(item.status),
    };
  };
  function editLocalPlan(item: PlanItem) {
    const allocation = localAllocation(item);
    if (!isSourceBound(item) || !allocation) return;
    setSelectedId(null);
    setDetailOpener(null);
    setFeedback(null);
    setPlanningTarget({ id: allocation.id, fallback: allocation, localTaskId: item.task.id });
  }
  function editRemotePlan(item: ZentaoPlanItem) {
    const allocation = remoteAllocation(item);
    if (!allocation) return;
    setSelectedId(null);
    setDetailOpener(null);
    setFeedback(null);
    setPlanningTarget({ id: allocation.id, fallback: allocation, remoteKey: zentaoPlanKey(item) });
  }
  const filtered = scopedItems.filter((item) => {
    const effective = effectiveLocal(item);
    return (
      (sourceFilter === 'all' || item.fromZentao === (sourceFilter !== 'local')) &&
      // 显式选择禅道来源时，已核验的当前原单独立显示；全来源继续去重，旧本机导入记录仍可从已导入查看。
      !(sourceFilter === 'zentao' && verifiedCurrentSource(remoteItems.get(remoteKeyOf(item)))) &&
      (team || kindFilter === 'all' || item.kind === kindFilter) &&
      isInZentaoScope(item) &&
      (!status || effective.filterStatus === status) &&
      (!priorityFilter || effective.priority === priorityFilter)
    );
  });
  const remoteList = [...remoteItems.values()].filter(
    (item) =>
      matchesProject(identity.issue(feed.instanceId, item.kind, item.objectId), scope) &&
      (!linkedKeys.has(zentaoPlanKey(item)) || (sourceFilter === 'zentao' && verifiedCurrentSource(item))) &&
      (team || kindFilter === 'all' || planKindsByZentao[item.kind] === kindFilter) &&
      (!status || effectiveRemote(item).filterStatus === status) &&
      (!priorityFilter || effectiveRemote(item).priority === priorityFilter),
  );
  const firstDate = taskScheduleDate(visibleRange.first);
  const lastDate = taskScheduleDate(visibleRange.last);
  const middleDate = taskScheduleDate(Math.floor((visibleRange.first + visibleRange.last) / 2));
  const today = todayForPlan();
  const year = today.slice(0, 4);
  const timelineById = new Map<string, UnifiedPlanItem>();
  const planCellSources = new Map<string, EditablePlanSource>();
  const timelineItems: UnifiedPlanItem[] = [];
  const teamRows: TeamRow[] = [];
  const hiddenTimelineIds = new Set<string>();
  if (timeline) {
    const linkedStories = new Map<string, string>();
    for (const item of scopedItems) {
      const { task, source } = item;
      const rowId = team ? task.id : `local:${task.id}`;
      if (!team) planCellSources.set(rowId, { kind: 'local', item });
      if (itemIgnored(localScheduleItemId(item, identity))) hiddenTimelineIds.add(rowId);
      const metadata = getPlanRowMetadata(unified, `local:${task.id}`);
      const effective = effectiveLocal(item);
      if (item.kind === 'requirement' && source?.kind === 'story' && source.instanceId === feed.instanceId && identity.sourceMatches(source)) {
        linkedStories.set(source.objectId, rowId);
      }
      timelineById.set(task.id, {
        id: rowId,
        title: usesLocalRequirementTitle(item) ? task.title : (snapshotOf(item)?.title ?? task.title),
        code: task.taskCode,
        searchTerms: [task.title, snapshotOf(item)?.title, source?.objectId ? `#${source.objectId}` : undefined, projectNames.get(task.projectId)].filter((value): value is string => Boolean(value)),
        project: assignedProject(localAllocation(item), { id: task.projectId, name: projectNames.get(task.projectId) || task.projectId }),
        projectLabel: assignedProject(localAllocation(item), { id: task.projectId, name: projectNames.get(task.projectId) || task.projectId }).name,
        kind: item.kind,
        parentId: item.requirementId ? (team ? item.requirementId : `local:${item.requirementId}`) : undefined,
        schedule: effective.schedule,
        status: effective.status,
        statusId: effective.statusId,
        complete: effective.complete,
        sourceUrl: isSourceBound(item) ? item.source?.sourceUrl : undefined,
        planning: isSourceBound(item),
        priority: effective.priority,
        sourceLabel: item.fromZentao ? (isSourceBound(item) ? (zh ? '禅道 · 已导入' : 'ZenTao · Imported') : zh ? '已导入 · 来源未核验' : 'Imported · Unverified source') : isEvolutionTask(task) ? (zh ? '自进化' : 'Evolution') : 'Astra',
        requirementLabel: (item.requirementId && byId.get(item.requirementId)?.task.title) || (snapshotOf(item) && zentaoStoryLabel(snapshotOf(item)!)) || undefined,
        severity: snapshotOf(item)?.bugSeverity ?? item.source?.bugSeverity,
        owner: effective.plan?.owner ?? metadata?.owner ?? teamPlanningMetadata(task.tags).owner,
        role: effective.plan?.role ?? metadata?.role ?? teamPlanningMetadata(task.tags).role,
        hours: effective.plan?.hours ?? metadata?.hours ?? teamPlanningMetadata(task.tags).hours,
        release: effective.plan?.release ?? metadata?.release ?? teamPlanningMetadata(task.tags).release,
        risk: effective.plan?.risk ?? metadata?.risk ?? teamPlanningMetadata(task.tags).risk,
        externalLinks: metadata?.links,
        busy: busyIds.has(task.id),
        onOpen: (trigger) => selectItem(item, trigger),
        onEdit: () => (isSourceBound(item) ? editLocalPlan(item) : props.onOpen(task)),
        onDelete: props.onDeleteTask ? () => void deletePlanTask(task) : undefined,
        onSave: !isSourceBound(item) && task.schedule ? (dates) => saveSchedule(item, dates) : undefined,
      });
    }
    for (const item of filtered) {
      const row = timelineById.get(item.task.id)!;
      if (!hiddenTimelineIds.has(row.id)) timelineItems.push(row);
      if (team) {
        const effective = effectiveLocal(item);
        teamRows.push({ ...row, tags: item.task.tags, localPlanning: effective.plan, priority: effective.priority, conversations: props.conversationsByTask?.get(row.id)?.length });
      }
    }
    for (const item of remoteList) {
      if (item.kind === 'story') linkedStories.set(item.objectId, identity.issue(feed.instanceId, item.kind, item.objectId));
    }
    for (const item of remoteList) {
      // 禅道只给出一端日期时，在该日显示事项。
      const effective = effectiveRemote(item);
      const rowId = identity.issue(feed.instanceId, item.kind, item.objectId);
      if (!team) planCellSources.set(rowId, { kind: 'remote', item });
      const metadata = getPlanRowMetadata(unified, rowId);
      const row: UnifiedPlanItem = {
        id: rowId,
        title: item.title,
        code: `#${item.objectId}`,
        searchTerms: [item.projectName ?? feed.project?.name].filter((value): value is string => Boolean(value)),
        project: assignedProject(remoteAllocation(item), {
          id: identity.project(feed.instanceId, item.projectId || feed.project?.id),
          name: (zh ? '来源项目 · ' : 'Source project · ') + (item.projectName || feed.project?.name || item.projectId || (zh ? '禅道' : 'ZenTao')),
        }),
        projectLabel: assignedProject(remoteAllocation(item), {
          id: identity.project(feed.instanceId, item.projectId || feed.project?.id),
          name: (zh ? '来源项目 · ' : 'Source project · ') + (item.projectName || feed.project?.name || item.projectId || (zh ? '禅道' : 'ZenTao')),
        }).name,
        kind: planKindsByZentao[item.kind],
        parentId: item.kind !== 'story' && item.storyId ? linkedStories.get(item.storyId) : undefined,
        schedule: effective.schedule,
        complete: effective.complete,
        status: effective.status,
        statusId: effective.statusId,
        sourceUrl: item.sourceUrl,
        planning: true,
        priority: effective.priority,
        sourceLabel: zh ? '禅道' : 'ZenTao',
        requirementLabel: zentaoStoryLabel(item),
        severity: item.bugSeverity,
        owner: effective.plan?.owner,
        role: effective.plan?.role,
        hours: effective.plan?.hours,
        release: effective.plan?.release,
        risk: effective.plan?.risk,
        externalLinks: metadata?.links,
        onOpen: () => editRemotePlan(item),
        onEdit: () => editRemotePlan(item),
      };
      timelineById.set(row.id, row);
      if (itemIgnored(identity.issue(feed.instanceId, item.kind, item.objectId))) hiddenTimelineIds.add(row.id);
      else timelineItems.push(row);
      if (team) teamRows.push({ ...row, priority: effective.priority, localPlanning: effective.plan });
    }
  }
  if (timeline && sourceFilter !== 'zentao' && sourceFilter !== 'imported') {
    for (const item of unified.items) {
      if (scope && item.projectId !== scope) continue;
      if (!team && kindFilter !== 'all' && item.kind !== kindFilter) continue;
      if (status && status !== 'local:' + item.status) continue;
      if (priorityFilter && item.priority !== priorityFilter) continue;
      if (!team) planCellSources.set(item.id, { kind: 'standalone', item });
      const metadata = getPlanRowMetadata(unified, item.id);
      const linkedSource = metadata?.source && sourceOptions.find(({ source }) => source.scopedKey === metadata.source?.scopedKey && source.sourceUrl === metadata.source.sourceUrl);
      const row: UnifiedPlanItem = {
        id: item.id,
        title: item.title,
        searchTerms: [item.description, linkedSource?.label].filter((value): value is string => Boolean(value)),
        kind: item.kind,
        schedule: item.schedule,
        status: statuses.get(item.status) ?? (zh ? '未识别状态' : 'Unknown status'),
        statusId: item.status,
        complete: item.status === props.completedStatusId,
        priority: item.priority,
        sourceLabel: metadata?.source ? (linkedSource ? (zh ? '本机计划 · 已关联禅道' : 'Local plan · Linked ZenTao') : zh ? '本机计划 · 来源未核验' : 'Local plan · Unverified source') : zh ? '本机计划' : 'Local plan',
        sourceUrl: linkedSource?.source.sourceUrl,
        project: item.projectId ? { id: item.projectId, name: projectNames.get(item.projectId) ?? (zh ? '项目已移除' : 'Removed project') } : undefined,
        owner: metadata?.owner,
        role: metadata?.role,
        hours: metadata?.hours,
        release: metadata?.release,
        risk: metadata?.risk,
        externalLinks: metadata?.links,
        onOpen: () => setFieldsTarget({ rowId: item.id, title: item.title }),
        onEdit: () => setFieldsTarget({ rowId: item.id, title: item.title }),
        onDelete: async () => {
          if (planStaffingReferencesRow(staffing, item.id)) {
            setFeedback(zh ? '这条事项仍有岗位关联或人员排期。请先在排期设置解除关联并清空相关排期。' : 'This item still has role links or staffing. Unlink and clear staffing before deletion.');
            return;
          }
          const expected = schedule.data;
          if (
            !(await confirmPlan({
              title: zh ? '删除本机计划事项？' : 'Delete local plan item?',
              description: zh ? `删除“${item.title}”及其本机字段？此操作不会写入任何第三方原单。` : `Delete “${item.title}” and its local fields? No third-party records are changed.`,
              acceptLabel: zh ? '删除事项' : 'Delete item',
              danger: true,
            }))
          )
            return;
          if (latestPlanAction.current.data !== expected || latestPlanAction.current.cellDraft) {
            setFeedback(zh ? '计划已有变化，未删除任何事项。请重新核对。' : 'The plan changed. No item was deleted. Review the latest data.');
            return;
          }
          const next = removePlanItem(unified, item.id);
          if (!next || !saveUnified(next)) setFeedback(zh ? '删除未保存，请刷新后重试。' : 'Deletion not saved. Refresh and retry.');
        },
        onSave: async (dates) => {
          const next = updatePlanItem(unified, item.id, { schedule: dates });
          return Boolean(next && saveUnified(next));
        },
      };
      timelineItems.push(row);
      if (team) teamRows.push({ ...row, localPlanning: metadata });
    }
  }
  const timelineRows = groupTimelineRows(timelineItems, collapsed);
  // 只比较筛选后实际展示的同一组行，含未排期事项。
  if (view === 'gantt' && !scope) {
    const displayed = timelineRows.map((row) => row.item);
    const firstProject = new Map<string, string>();
    const ambiguous = new Set<string>();
    for (const { code, project } of displayed) {
      if (!code || !project) continue;
      if (!firstProject.has(code)) firstProject.set(code, project.id);
      else if (firstProject.get(code) !== project.id) ambiguous.add(code);
    }
    for (const item of displayed) {
      if (item.code && ambiguous.has(item.code)) item.projectLabel = item.project?.name;
    }
  }
  const staffingRows = staffingMode ? timelineItems.filter((item) => !hiddenTimelineIds.has(item.id)) : [];
  const staffingRowsById = new Map(staffingRows.map((item) => [item.id, item]));
  const staffingChoices = staffingRows.map((item) => ({ id: item.id, title: item.title, role: item.role, project: item.projectLabel ?? item.project?.name }));
  const staffingFailure = zh ? '排期未保存，原有安排未变更。请核对输入后重试。' : 'Staffing was not saved. Existing assignments are unchanged. Check your input and retry.';
  const staffingStale = zh ? '排期数据已在别处改变。请关闭重开，核对最新安排后再保存。' : 'Staffing changed elsewhere. Reopen this dialog and review the latest data before saving.';
  const staffingStatus = props.statusDefinitions.find((entry) => entry.id === 'draft')?.id ?? props.statusDefinitions.find((entry) => entry.id !== props.completedStatusId)?.id ?? 'draft';
  function saveStaffing(next: PlanStaffingState | null, updatedPlan?: UnifiedPlanState): string | null {
    const base = updatedPlan ? setUnifiedPlan(schedule.data, updatedPlan) : schedule.data;
    const data = base && next ? setPlanStaffing(base, next) : null;
    return data && schedule.save(data, schedule.data) ? null : staffingFailure;
  }
  function updateStaffingGroup(parentId: string, children: readonly string[], roles: readonly string[]) {
    if (!staffing || staffingSettings?.base !== schedule.data) return staffingStale;
    const parent = staffingRowsById.get(parentId);
    if (!parent || !isUnifiedPlanRowKey(parentId) || roles.length > 30 || roles.some((role) => !role || role.length > 120)) return staffingFailure;
    // 不在当前来源/筛选里的既有子行保持原状；只能新关联实际展示的行。
    const original = staffing.groups[parentId] ?? [];
    if (children.some((id) => !staffingRowsById.has(id) && !original.includes(id)) || original.some((id) => !staffingRowsById.has(id) && !children.includes(id))) return staffingFailure;
    let nextPlan = unified;
    const nextChildren = [...children];
    const projectId = parent.project?.id && projectNames.has(parent.project.id) ? parent.project.id : scope || undefined;
    for (const role of roles) {
      const added = createPlanItem(nextPlan, { title: role, kind: 'task', status: staffingStatus, priority: isTaskPriority(parent.priority) ? parent.priority : 'p2', projectId });
      if (!added) return staffingFailure;
      const next = setPlanRowMetadata(added.state, added.item.id, { role });
      if (!next) return staffingFailure;
      nextPlan = next;
      nextChildren.push(added.item.id);
    }
    const nextStaffing = updatePlanStaffingGroup(staffing, parentId, nextChildren);
    if (!nextStaffing) return zh ? '不能把同一岗位重复放入多个组，也不能将组嵌入另一个组。原有数据未变更。' : 'Role rows cannot belong to multiple groups and groups cannot be nested. Data is unchanged.';
    return saveStaffing(nextStaffing, roles.length ? nextPlan : undefined);
  }
  function updateStaffingPeople(names: readonly string[]) {
    if (!staffing || staffingSettings?.base !== schedule.data) return staffingStale;
    let next = staffing;
    for (const name of names) {
      const added = ensurePlanStaffingPerson(next, name);
      if (!added) return staffingFailure;
      next = added.state;
    }
    return saveStaffing(next);
  }
  function planClipboardScope(rowId: string): string | null {
    // 本机名单可以由用户显式复制，但不能隐式跨当前已核验的禅道账号或离开当前来源。
    if (!timelineItems.some((item) => item.id === rowId) || hiddenTimelineIds.has(rowId)) return null;
    const source = planCellSources.get(rowId);
    if (!source) return null;
    if (source.kind === 'remote') return verifiedCurrentSource(source.item) ? identity.prefix(feed.instanceId) : null;
    if (source.kind === 'local' && (source.item.fromZentao || source.item.source)) {
      if (isSourceBound(source.item) && source.item.source) return identity.prefix(source.item.source.instanceId);
      // 仍可在这条本机计划上管理人员，但不把未核验的来源当成另一个已登录账号。
      return rowId;
    }
    if (source.kind === 'standalone') {
      const linked = getPlanRowMetadata(unified, rowId)?.source;
      if (linked) return sourceOptions.some(({ source: candidate }) => candidate.scopedKey === linked.scopedKey && candidate.sourceUrl === linked.sourceUrl) ? identity.prefix(feed.instanceId) : rowId;
    }
    return 'local';
  }
  function sameStaffingIds(left: readonly string[], right: readonly string[]) {
    return left.length === right.length && left.every((id) => right.includes(id));
  }
  function clipboardForStaffingRow(rowId: string): readonly string[] | null {
    if (!staffingClipboard || !staffingRowsById.has(staffingClipboard.rowId)) return null;
    const scope = planClipboardScope(rowId);
    return scope && scope === staffingClipboard.scope && scope === planClipboardScope(staffingClipboard.rowId) && staffingClipboard.ids.every((id) => staffingPeopleById.has(id)) ? staffingClipboard.ids : null;
  }
  function copyStaffingDay(rowId: string, ids: readonly string[]) {
    const scope = planClipboardScope(rowId);
    if (!scope || !ids.length || ids.some((id) => !staffingPeopleById.has(id))) return;
    setStaffingClipboard({ rowId, scope, ids: [...ids] });
  }
  function commitStaffingQuickDay(rowId: string, input: PlanStaffingQuickCommit) {
    if (cellDraft) return zh ? '请先保存或取消正在编辑的单元格。' : 'Save or cancel the current cell first.';
    const row = staffingRowsById.get(rowId);
    if (!staffing || !row || row.busy || !planClipboardScope(rowId)) return staffingStale;
    const day = taskScheduleDay(input.date);
    if (day === null || input.personIds.some((id) => !staffingPeopleById.has(id))) return staffingFailure;
    const assigned = staffing.assignments[rowId] ?? {};
    if (!sameStaffingIds(assigned[input.date] ?? [], input.expected)) return staffingStale;
    if (input.source) {
      const priorDay = taskScheduleDay(input.source.date);
      if (priorDay === null || priorDay !== day - 1 || !input.source.expected.length || !sameStaffingIds(assigned[input.source.date] ?? [], input.source.expected) || !sameStaffingIds(input.personIds, input.source.expected))
        return staffingStale;
    } else if (input.personIds.length) {
      const copied = clipboardForStaffingRow(rowId);
      if (!copied || !sameStaffingIds(copied, input.personIds)) return staffingStale;
    }
    // 快捷操作只替换所选本机日格，和普通排程共用同一持久化及并发保护。
    return saveStaffing(setPlanStaffingAssignments(staffing, rowId, input.date, input.date, input.personIds));
  }
  function staffingGroupParent(rowId: string): string | undefined {
    if (!staffing || !staffingRowsById.has(rowId)) return undefined;
    const parentId = Object.entries(staffing.groups).find(([, children]) => children.includes(rowId))?.[0] ?? rowId;
    return staffingRowsById.has(parentId) ? parentId : undefined;
  }
  function toggleStaffingMergeField(columnId: string, merge: boolean) {
    if (!staffing || cellDraft) return staffingStale;
    if (columnId === 'role' || !unified.columns.some((column) => column.id === columnId)) return staffingFailure;
    const fields = staffing.mergedColumns;
    if (fields.includes(columnId) === merge) return null;
    return saveStaffing(setPlanStaffingMergeFields(staffing, merge ? [...fields, columnId] : fields.filter((id) => id !== columnId)));
  }
  function openStaffingGroup(rowId: string) {
    const parentId = staffingGroupParent(rowId);
    if (!parentId || cellDraft) return;
    setStaffingSettings({ base: schedule.data, parentId });
  }
  function commitStaffingDates(from: string, to: string, ids: readonly string[]) {
    if (!staffing || !staffingTarget || !staffingRowsById.has(staffingTarget.rowId)) return staffingStale;
    const start = taskScheduleDay(from);
    const end = taskScheduleDay(to);
    if (start === null || end === null || end < start || end - start >= 366) return staffingFailure;
    for (let index = start; index <= end; index++) {
      const date = taskScheduleDate(index);
      const original = staffingTarget.original[date] ?? [];
      const current = staffing.assignments[staffingTarget.rowId]?.[date] ?? [];
      if (original.length !== current.length || original.some((id) => !current.includes(id))) return staffingStale;
    }
    return saveStaffing(setPlanStaffingAssignments(staffing, staffingTarget.rowId, from, to, ids));
  }
  async function importWorkbook(input: WorkbookStaffingImport) {
    if (!staffing) return zh ? '当前人员排期配置无法读取，请备份现有数据后核对版本。未改动原计划。' : 'Existing staffing data cannot be read. Review its version before continuing; nothing changed.';
    if (input.projectId && !projectNames.has(input.projectId)) return zh ? '所选代码项目已变化，请重新选择后导入。' : 'The selected project changed. Choose it again.';
    const base = schedule.data;
    const result = await preparePlanWorkbookImport(base, input, staffingStatus);
    if (!result.ok) {
      const position =
        result.groupIndex === undefined
          ? ''
          : zh
            ? `第 ${result.groupIndex} 项需求${result.roleIndex === undefined ? '' : `，第 ${result.roleIndex} 个岗位`}：`
            : `Item ${result.groupIndex}${result.roleIndex === undefined ? '' : `, role ${result.roleIndex}`}: `;
      const field = result.field
        ? {
            title: zh ? '需求标题' : 'Requirement title',
            role: zh ? '岗位' : 'Role',
            owner: zh ? '产品负责人' : 'Owner',
            risk: zh ? '风险说明' : 'Risk',
            release: zh ? '上线日期' : 'Release date',
            priority: zh ? '优先级' : 'Priority',
            group: zh ? '组别' : 'Group',
            project: zh ? '表格项目' : 'Workbook project',
            date: zh ? '日期' : 'Date',
            person: zh ? '人员姓名' : 'Person name',
          }[result.field]
        : '';
      if (result.reason === 'duplicate') return zh ? '这批内容已导入过，未重复创建事项。' : 'This batch was already imported. No duplicate items were created.';
      if (result.reason === 'field-conflict')
        return zh ? 'Excel 组别或项目字段名称已被不兼容类型占用，或已达到字段上限。请核对字段设置。原计划未变更。' : 'Workbook fields conflict with existing types or column limit. Review field settings; nothing changed.';
      if (result.reason === 'people')
        return position + (zh ? '人员姓名未通过名单校验。请修正原表或手工排除非人员文字，并重新确认新增人员。' : 'The person name could not be validated. Correct the workbook or exclude non-person text and confirm names again.');
      if (result.reason === 'capacity') {
        const limit =
          {
            items: zh ? '事项' : 'items',
            groups: zh ? '需求/岗位分组' : 'groups',
            receipts: zh ? '导入历史' : 'import history',
            people: zh ? '本机人员名单' : 'roster',
            'day-people': zh ? '单日人员' : 'daily staffing',
            assignments: zh ? '日格或人员安排' : 'assignments',
          }[result.limit as 'items' | 'groups' | 'receipts' | 'people' | 'day-people' | 'assignments'] ?? (zh ? '计划' : 'plan');
        return position + (zh ? `${limit}已达到本机容量上限，请拆分工作簿或减少本批内容。原计划未变更。` : `The ${limit} limit was reached. Split or reduce this batch; nothing changed.`);
      }
      if (result.reason === 'ledger-conflict')
        return (
          position +
          (zh
            ? '现有计划与本次导入无法通过无损合并校验。原计划未变更，请先备份并核对已有计划字段与版本。'
            : 'The current plan and this batch could not be merged without data loss. Back up and review existing plan fields and versions; nothing changed.')
        );
      return (
        position +
        (zh ? `${field || '映射内容'}不符合保存规则，请核对预览、原表字符和日期。原计划未变更。` : `${field || 'Mapped content'} does not meet saving requirements. Review the preview, workbook characters and dates; nothing changed.`)
      );
    }
    const saved = schedule.saveResult(result.data, base);
    if (!saved.ok) {
      if (saved.issue === 'conflict') return staffingStale;
      return zh
        ? '本机计划存储写入失败（可能是容量或权限限制）。本批未提交，预览仍保留，请检查本机存储后手动重试。'
        : 'Local plan storage could not be written (capacity or permission may be limited). Your preview remains; check local storage and retry manually.';
    }
    setStaffingImportUndo(result.data);
    setStaffingNotice(zh ? `已导入 ${input.groups.length} 项需求和对应岗位。` : `Imported ${input.groups.length} items and their role rows.`);
    const first = input.groups.flatMap((group) => group.children.flatMap((child) => child.assignments.map((entry) => entry.date))).sort()[0];
    if (first) movePeriod(planPeriod(first, scale));
    return null;
  }
  const staffingToolbar = (
    <>
      <Button size="small" onClick={() => setStaffingSettings({ base: schedule.data, parentId: fieldsTarget?.rowId ?? (selectedId ? `local:${selectedId}` : undefined) })} disabled={!staffing}>
        {zh ? '排期设置' : 'Staffing settings'}
      </Button>
      <Button size="small" onClick={() => setShowStaffingImport(true)} disabled={!staffing}>
        {zh ? '导入 Excel' : 'Import Excel'}
      </Button>
      {staffingImportUndo === schedule.data ? (
        <Button
          size="small"
          onClick={async () => {
            if (
              !(await confirmPlan({
                title: zh ? '撤销这批导入？' : 'Undo this import?',
                description: zh ? '撤销刚才导入的整批本地计划、分组及人员安排。此前已有的计划不受影响。' : 'Undo the just-imported batch of local items, groups, and staffing. Previous plans stay unchanged.',
                acceptLabel: zh ? '撤销导入' : 'Undo import',
              }))
            )
              return;
            if (latestPlanAction.current.data !== staffingImportUndo || latestPlanAction.current.cellDraft) {
              setFeedback(staffingStale);
              return;
            }
            if (schedule.undo(staffingImportUndo)) {
              setStaffingNotice(zh ? '已撤销本次导入。' : 'Import undone.');
              setStaffingImportUndo(null);
            } else setFeedback(staffingStale);
          }}
        >
          {zh ? '撤销本次导入' : 'Undo this import'}
        </Button>
      ) : null}
    </>
  );
  function allocationForCell(source: EditablePlanSource) {
    return source.kind === 'local' ? localAllocation(source.item) : source.kind === 'remote' ? remoteAllocation(source.item) : undefined;
  }

  function editablePlanDates(source: EditablePlanSource, allocation: ScheduleItem | undefined, linkedPlan: boolean): TaskSchedule | null {
    if (source.kind === 'standalone') return source.item.schedule;
    if (linkedPlan && allocation) {
      const saved = localPlanFor(allocation, schedule.data)?.schedule;
      // 甘特投影会保留真实工时范围。不能反过来把真实投入当作另一端的规划日期。
      return saved === undefined ? (allocation.sourceSchedule ?? null) : saved;
    }
    return source.kind === 'local' ? (source.item.task.schedule ?? null) : null;
  }

  /** 不把混合后的实际个人工时投影当成可写排期，始终只写原有计划字段/本机 overlay。 */
  function ganttLocalItemSnapshot(identityKey: string, item: { schedule: TaskSchedule | null; updatedAt: string }, storage: 'standalone' | 'task'): PlanGanttSnapshot {
    return { identity: identityKey, revision: JSON.stringify([item.updatedAt, item.schedule]), range: item.schedule, storage };
  }

  function ganttOverlaySnapshot(identityKey: string, allocation: ScheduleItem, data: typeof schedule.data): PlanGanttSnapshot | null {
    const entry = data.entries[allocation.id];
    const local = localPlanFor(allocation, data);
    // 损坏或未知的历史 planning 留给显式修复，不由日期格悄悄改写。
    if (entry?.planning !== undefined && !local && (entry.planning === null || typeof entry.planning !== 'object' || Object.keys(entry.planning).length > 0)) return null;
    const inherited = local?.schedule === undefined;
    return {
      identity: identityKey,
      revision: JSON.stringify([allocation.id, allocation.sourceSchedule ?? null, entry?.planning ?? null, entry?.work ?? null, entry?.manual ?? null, entry?.cleared ?? null]),
      range: inherited ? (entry?.cleared ? null : (allocation.sourceSchedule ?? null)) : local!.schedule!,
      storage: inherited ? 'inherited' : 'override',
    };
  }

  function describeGanttSchedule(row: UnifiedPlanItem): PlanGanttSnapshot | null {
    const source = planCellSources.get(row.id);
    const scopeKey = planClipboardScope(row.id);
    if (!source || !scopeKey || (source.kind === 'remote' && !verifiedCurrentSource(source.item))) return null;
    const allocation = allocationForCell(source);
    if (source.kind === 'standalone') return ganttLocalItemSnapshot(JSON.stringify([row.id, scopeKey, 'standalone']), source.item, 'standalone');
    const local = source.kind === 'local' ? source.item : undefined;
    const linkedPlan = Boolean(allocation && (source.kind === 'remote' || (local && isSourceBound(local))));
    if (linkedPlan && allocation) return ganttOverlaySnapshot(JSON.stringify([row.id, scopeKey, 'overlay', allocation.id]), allocation, schedule.data);
    if (local && !local.fromZentao && !isSourceBound(local) && local.task.updatedAt && props.onUpdateCellContent) {
      return ganttLocalItemSnapshot(JSON.stringify([row.id, scopeKey, 'task', local.task.id]), { schedule: local.task.schedule ?? null, updatedAt: local.task.updatedAt }, 'task');
    }
    return null;
  }

  /** 整段起止日通过一次已有 CAS 写入；取消或保存失败绝不半写一端。 */
  async function commitGanttSchedule(edit: PlanGanttMutation): Promise<PlanGanttResult> {
    const stale = () => ({ ok: false as const, message: zh ? '排期或来源已变化，请核对后重试。' : 'Dates or source changed. Review before retrying.' });
    const failed = () => ({ ok: false as const, message: zh ? '日期未保存，请核对最新计划后重试。' : 'Dates were not saved. Review the latest plan and retry.' });
    if (view !== 'gantt' || staffingMode || cellDraft || draftForAnotherSource || latestPlanAction.current.cellDraft) return stale();
    const row = timelineItems.find((candidate) => candidate.id === edit.rowId);
    const source = planCellSources.get(edit.rowId);
    const before = row && describeGanttSchedule(row);
    if (!row || row.busy || !source || !before || !sameGanttSnapshot(before, edit.expected)) return stale();
    const range = edit.range === null ? null : normalizeTaskSchedule(edit.range);
    if (edit.range !== null && (!range || !sameGanttRange(range, edit.range))) return failed();
    if (edit.inherit && before.storage !== 'override' && before.storage !== 'inherited') return stale();
    if (!edit.inherit && sameGanttRange(before.range, range)) return { ok: true, after: before };
    const allocation = allocationForCell(source);
    if (source.kind === 'standalone') {
      const next = updatePlanItem(unified, source.item.id, { schedule: range });
      const updated = next?.items.find((item) => item.id === source.item.id);
      if (!next || !updated || !saveUnified(next)) return failed();
      return { ok: true, after: ganttLocalItemSnapshot(before.identity, updated, 'standalone') };
    }
    if ((before.storage === 'inherited' || before.storage === 'override') && allocation) {
      // 清空是明确的本机 null；撤销到继承状态才删除 overlay，保留源日期及独立工时。
      const inheritedRange = schedule.data.entries[allocation.id]?.cleared ? null : (allocation.sourceSchedule ?? null);
      if (edit.inherit && !sameGanttRange(range, inheritedRange)) return stale();
      const planning = { ...localPlanFor(allocation, schedule.data) };
      if (edit.inherit) delete planning.schedule;
      else planning.schedule = range;
      const next = setLocalPlanning(schedule.data, allocation, planning);
      const after = next && ganttOverlaySnapshot(before.identity, allocation, next);
      if (!next || !after || (next !== schedule.data && !schedule.save(next, schedule.data))) return failed();
      return { ok: true, after };
    }
    const local = source.kind === 'local' ? source.item : undefined;
    if (!local || local.fromZentao || isSourceBound(local) || !props.onUpdateCellContent || before.storage !== 'task') return stale();
    let updated: TaskRecord | undefined;
    const ok = await save(local, async (expectedUpdatedAt) => {
      const result = await props.onUpdateCellContent!(local.task.id, { expectedUpdatedAt, schedule: range });
      if (result?.kind === 'updated') updated = result.task;
      return result;
    });
    if (!ok || !updated) return failed();
    return { ok: true, after: ganttLocalItemSnapshot(before.identity, { updatedAt: updated.updatedAt ?? '', schedule: updated.schedule ?? null }, 'task') };
  }

  function describeInlinePlanCell(row: UnifiedPlanItem, column: UnifiedPlanColumn): UnifiedPlanCellDescription | undefined {
    const source = planCellSources.get(row.id);
    if (!source) return undefined;
    const standalone = source.kind === 'standalone' ? source.item : undefined;
    const local = source.kind === 'local' ? source.item : undefined;
    const allocation = allocationForCell(source);
    const linkedPlan = Boolean(allocation && (source.kind === 'remote' || (local && isSourceBound(local))));
    const confirmed = source.kind !== 'remote' || verifiedCurrentSource(source.item);
    const schema = JSON.stringify([column.id, column.type, column.options ?? null]);
    const readonlyReason = zh ? '此字段来自事项原始记录，不能在计划表中直接改写。' : 'This field belongs to the original record and cannot be changed in the plan grid.';
    const unavailableReason = zh ? '当前来源尚未核验，刷新后可编辑本机字段。' : 'Refresh and verify the source before editing local fields.';
    if (!column.builtin) {
      const value = getPlanCellValue(unified, row.id, column.id);
      const choices = column.type === 'project' ? projects.map((project) => ({ id: project.id, label: project.name })) : column.options?.map((option) => ({ id: option, label: option }));
      const label = typeof value === 'string' && column.type === 'project' ? (projectNames.get(value) ?? (zh ? '已移除项目' : 'Removed project')) : undefined;
      return { value, type: column.type, editable: confirmed, clearable: confirmed, options: choices, display: label, revision: schema, reason: confirmed ? undefined : unavailableReason };
    }
    const revision = standalone?.updatedAt ?? local?.task.updatedAt;
    const writableTask = Boolean(local && !local.fromZentao && !linkedPlan && local.task.updatedAt);
    if (!confirmed) return undefined;
    if (column.id === 'title' && (standalone || (writableTask && props.onUpdateCellContent))) {
      return { type: 'text', value: standalone?.title ?? local!.task.title, editable: true, revision };
    }
    if (column.id === 'kind' && standalone) {
      return { type: 'select', value: standalone.kind, options: planKinds.map((kind) => ({ id: kind, label: viewLabels[lang][kind] })), editable: true, revision };
    }
    if (column.id === 'status' && (standalone || linkedPlan)) {
      const value = standalone?.status ?? (linkedPlan && allocation ? localPlanFor(allocation, schedule.data)?.status : local ? resolveTaskManagementStatus(local.task) : undefined) ?? null;
      return {
        type: 'select',
        value,
        display: row.status,
        options: [...statuses].map(([id, label]) => ({ id, label })),
        editable: true,
        revision: linkedPlan ? undefined : revision,
        reason: linkedPlan ? (zh ? '只修改本机计划状态。清空后继承来源。' : 'Changes only the local planning status. Clear to inherit.') : undefined,
      };
    }
    if (column.id === 'priority' && (standalone || linkedPlan || (writableTask && props.onUpdateCellContent))) {
      const value = standalone?.priority ?? (linkedPlan && allocation ? localPlanFor(allocation, schedule.data)?.priority : local?.task.priority) ?? null;
      return {
        type: 'select',
        value,
        display: row.priority?.toUpperCase(),
        options: priorityOptions.map(({ value: id, label }) => ({ id, label })),
        editable: true,
        revision: linkedPlan ? undefined : revision,
        reason: linkedPlan ? (zh ? '清空后继承来源优先级。' : 'Clear to inherit the source priority.') : undefined,
      };
    }
    if (column.id === 'project' && (standalone || allocation)) {
      const options = projects.map((project) => ({ id: project.id, label: project.name }));
      if (standalone) {
        return { type: 'project', value: standalone.projectId ?? null, editable: true, options, display: row.project?.name, revision };
      }
      if (!allocation) return undefined;
      const ids = splitProjectsFor(allocation, schedule.data);
      if (ids.includes(sharedWork)) options.push({ id: sharedWork, label: zh ? '跨端联调（共享工时）' : 'Integration (shared hours)' });
      const selected = schedule.data.entries[allocation.id];
      return {
        type: 'project',
        multiple: true,
        value: ids.length ? ids : null,
        editable: true,
        options,
        display: row.projectLabel ?? row.project?.name,
        revision: JSON.stringify([allocation.id, selected?.manual ?? null, selected?.work ?? null]),
        reason: zh ? '修改本机计划的项目分配，不移动原任务或已有工时。' : 'Change local project allocations without moving the task or existing hours.',
      };
    }
    if ((column.id === 'startDate' || column.id === 'endDate') && (standalone || linkedPlan || (writableTask && props.onUpdateCellContent))) {
      const dates = editablePlanDates(source, allocation, linkedPlan);
      return {
        type: 'date',
        value: dates?.[column.id] ?? null,
        display: row.schedule?.[column.id],
        editable: true,
        revision: JSON.stringify([linkedPlan ? allocation?.id : revision, dates ?? null]),
        reason: zh ? '开始和结束日期需成对。也可在甘特图直接拖动或右键清空整段。' : 'Dates form a range. Drag or right-click the Gantt bar to clear the range.',
      };
    }
    if (planMetadataFields.has(column.id)) {
      const id = column.id as PlanMetadataField;
      const effective = row[id] ?? null;
      return { type: column.type, value: effective, editable: true, clearable: true, revision: linkedPlan ? allocation?.id : undefined };
    }
    if (column.id === 'title' && source.kind !== 'standalone') {
      return { type: 'text', value: row.title, editable: false, reason: readonlyReason };
    }
    return undefined;
  }

  /** 编辑只提交用户选择的一格，按当前真实事项身份再次核对所见值与版本。 */
  async function commitInlinePlanCell(edit: UnifiedPlanCellEdit): Promise<UnifiedPlanCellCommitResult> {
    const failure = (message: string): UnifiedPlanCellCommitResult => ({ ok: false, message });
    const stale = () => failure(zh ? '这个字段或事项已变化。草稿仍在，请核对最新值后再试。' : 'This field or item changed. Review the latest value before retrying. Your draft is retained.');
    const saveFailure = () => failure(zh ? '字段未保存，旧值没有被覆盖。核对后重试。' : 'Field not saved. Its original value was not overwritten.');
    const invalid = () => failure(zh ? '输入不符合这个字段的类型、长度或允许值。' : 'The value does not match this field’s type, length or options.');
    const patchFailure = (result: Extract<PlanFieldPatch<unknown>, { ok: false }>) => {
      if (result.reason === 'paired') return failure(zh ? '开始日期不能晚于结束日期。可在甘特图右键清空整段。' : 'Start cannot follow end. Right-click the Gantt bar to clear the range.');
      if (result.reason === 'planned-work')
        return failure(zh ? '涉及已有个人排期或工时。请在本机计划设置或个人工时中确认项目调整。' : 'This affects recorded scheduling or hours. Confirm allocation changes in Local planning or My schedule.');
      return invalid();
    };
    const row = timelineItems.find((candidate) => candidate.id === edit.rowId);
    // 人员排程在当前视图中强制投影标题和岗位；该可见岗位格沿用同一编辑权限和 CAS。
    const column = unified.columns.find((candidate) => candidate.id === edit.columnId && (candidate.visible || (staffingMode && view === 'gantt' && (candidate.id === 'role' || candidate.id === 'title'))));
    const source = planCellSources.get(edit.rowId);
    if (!row || !column || !source || row.busy) return stale();
    const current = describeInlinePlanCell(row, column);
    if (!current?.editable || current.revision !== edit.revision || !samePlanFieldValue(current.value, edit.previous)) return stale();
    if (samePlanFieldValue(current.value, edit.value)) return { ok: true };
    const id = column.id;
    const value = edit.value;
    const standalone = source.kind === 'standalone' ? source.item : undefined;
    const local = source.kind === 'local' ? source.item : undefined;
    const allocation = allocationForCell(source);
    const linkedPlan = Boolean(allocation && (source.kind === 'remote' || (local && isSourceBound(local))));
    const saveState = (next: UnifiedPlanState | null) => (next && saveUnified(next) ? { ok: true as const } : saveFailure());
    const saveData = (next: typeof schedule.data | null) => (next && (next === schedule.data || schedule.save(next, schedule.data)) ? { ok: true as const } : saveFailure());
    if (!column.builtin) {
      if (column.type === 'project' && value !== null && (typeof value !== 'string' || !projectNames.has(value))) return invalid();
      if (column.type === 'person' && value !== null && (typeof value !== 'string' || !column.options?.includes(value))) return invalid();
      const next = setPlanCellValue(unified, edit.rowId, id, value);
      return next ? saveState(next) : invalid();
    }
    if (id === 'project') {
      if (standalone) {
        if (value !== null && (typeof value !== 'string' || !projectNames.has(value))) return invalid();
        return saveState(updatePlanItem(unified, standalone.id, { projectId: value }));
      }
      if (!allocation) return stale();
      const result = updateInlineProjectAllocation(schedule.data, allocation, value, new Set(projectNames.keys()));
      return result.ok ? saveData(result.next) : patchFailure(result);
    }
    if (planMetadataFields.has(id)) {
      const field = id as PlanMetadataField;
      if (linkedPlan && allocation) {
        const result = updateInlinePlanMetadata(localPlanFor(allocation, schedule.data) ?? {}, field, value);
        return result.ok ? saveData(setLocalPlanning(schedule.data, allocation, result.next)) : patchFailure(result);
      }
      const result = updateInlinePlanMetadata(getPlanRowMetadata(unified, edit.rowId) ?? {}, field, value);
      return result.ok ? saveState(setPlanRowMetadata(unified, edit.rowId, result.next)) : patchFailure(result);
    }
    if (id === 'startDate' || id === 'endDate') {
      const dates = editablePlanDates(source, allocation, linkedPlan);
      const result = updateInlinePlanDate(dates, id, value);
      if (!result.ok) return patchFailure(result);
      if (standalone) return saveState(updatePlanItem(unified, standalone.id, { schedule: result.next }));
      if (linkedPlan && allocation) return saveData(setLocalPlanning(schedule.data, allocation, { ...localPlanFor(allocation, schedule.data), schedule: result.next }));
      if (local && props.onUpdateCellContent) return (await save(local, (expectedUpdatedAt) => props.onUpdateCellContent!(local.task.id, { expectedUpdatedAt, schedule: result.next }))) ? { ok: true } : saveFailure();
      return stale();
    }
    if (id === 'status') {
      if (value !== null && (typeof value !== 'string' || !statuses.has(value))) return invalid();
      if (linkedPlan && allocation) {
        const plan = { ...localPlanFor(allocation, schedule.data) };
        if (value === null) delete plan.status;
        else plan.status = value;
        return saveData(setLocalPlanning(schedule.data, allocation, plan));
      }
      if (value === null) return invalid();
      if (standalone) return saveState(updatePlanItem(unified, standalone.id, { status: value }));
      return stale();
    }
    if (id === 'priority') {
      if (value !== null && !isTaskPriority(value)) return invalid();
      if (linkedPlan && allocation) {
        const plan = { ...localPlanFor(allocation, schedule.data) };
        if (value === null) delete plan.priority;
        else plan.priority = value;
        return saveData(setLocalPlanning(schedule.data, allocation, plan));
      }
      if (value === null) return invalid();
      if (standalone) return saveState(updatePlanItem(unified, standalone.id, { priority: value }));
      if (!local || !props.onUpdateCellContent) return stale();
      return (await save(local, (expectedUpdatedAt) => props.onUpdateCellContent!(local.task.id, { expectedUpdatedAt, priority: value }))) ? { ok: true } : saveFailure();
    }
    if (id === 'title') {
      const title = typeof value === 'string' ? value.trim() : '';
      if (!title || title.length > 400 || /[\r\n]/u.test(title)) return invalid();
      if (standalone) return saveState(updatePlanItem(unified, standalone.id, { title }));
      if (!local || !props.onUpdateCellContent) return stale();
      return (await save(local, (expectedUpdatedAt) => props.onUpdateCellContent!(local.task.id, { expectedUpdatedAt, title }))) ? { ok: true } : saveFailure();
    }
    if (id === 'kind' && standalone && (value === 'requirement' || value === 'task' || value === 'defect')) {
      return saveState(updatePlanItem(unified, standalone.id, { kind: value }));
    }
    return stale();
  }

  const selectedItem = selectedId ? byId.get(selectedId) : undefined;
  const selected = selectedItem && isInZentaoScope(selectedItem) ? selectedItem : undefined;
  const selectedChildren = selected?.kind === 'requirement' ? items.filter((item) => item.requirementId === selected.task.id) : [];
  const sameProjectRequirements = selected && selected.kind !== 'requirement' ? items.filter((item) => item.kind === 'requirement' && item.task.projectId === selected.task.projectId) : [];
  const hasFilters = Boolean(projectFilter || sourceFilter !== 'all' || statusFilter || priorityFilter || (!team && kindFilter !== 'all'));

  /** 未提交的日期留在本窗口，关闭详情、换视图或刷新都不自动写入任务。 */
  useEffect(() => {
    try {
      window.sessionStorage.setItem(planDateDraftsKey, JSON.stringify(dateDrafts));
    } catch {
      // 会话存储不可用时仍保留内存中的草稿。
    }
  }, [dateDrafts]);

  function selectItem(item: PlanItem, trigger?: HTMLElement) {
    if (isSourceBound(item) && localAllocation(item)) {
      editLocalPlan(item);
      return;
    }
    if (trigger) setDetailOpener(trigger);
    setSelectedId(item.task.id);
    setFeedback(null);
  }

  function closeDetails() {
    setSelectedId(null);
    setDetailOpener(null);
  }

  function setPlanFilters(change: Partial<PlanFilters>) {
    closeDetails();
    setFilters((previous) => ({ ...previous, [filterSurface]: { ...(previous[filterSurface] ?? noPlanFilters), ...change } }));
  }

  function clearFilters() {
    setPlanFilters(noPlanFilters);
    if (!team) setKindFilter('all');
    if (team) {
      setTeamQuery('');
      setTeamRiskOnly(false);
    }
  }

  function setDateDraft(item: PlanItem, dates: TaskSchedule | null) {
    setDateDrafts((current) => {
      const next = { ...current };
      const id = item.task.id;
      if (!dates || samePlanDates(dates, item.schedule)) delete next[id];
      else next[id] = { dates, original: current[id] ? current[id].original : (item.task.schedule ?? null) };
      return next;
    });
  }

  function movePeriod(next: ReturnType<typeof planPeriod>) {
    setPeriod(next);
    setVisibleRange({ first: next.first, last: next.first + next.length - 1 });
  }

  async function save(item: PlanItem, mutation: (updatedAt: string) => Promise<TaskEditResult | undefined>, allowCancel = false) {
    const { task } = item;
    if (requests.current.has(task.id) || !task.updatedAt) return false;
    requests.current.add(task.id);
    setBusyIds(new Set(requests.current));
    setFeedback(null);
    try {
      const result = await mutation(task.updatedAt);
      if (!result && allowCancel) return false;
      if (result?.kind === 'updated') return true;
      setFeedback(zh ? '事项已更新，请核对最新内容后重试。' : 'This item changed. Review the latest version and retry.');
      reload();
    } catch {
      setFeedback(zh ? '保存失败，请重试。' : 'Could not save. Try again.');
    } finally {
      requests.current.delete(task.id);
      setBusyIds(new Set(requests.current));
    }
    return false;
  }

  function saveSchedule(item: PlanItem, schedule: TaskSchedule | null) {
    return save(item, (expectedUpdatedAt) => props.onUpdateContent(item.task.id, { expectedUpdatedAt, schedule }));
  }

  async function openSource(url: string) {
    setFeedback(null);
    try {
      if (await props.onOpenSource(url)) return;
    } catch {
      // 由计划页显示打开失败反馈。
    }
    setFeedback(zh ? '无法打开关联链接，请重试。' : 'Could not open the linked item. Try again.');
  }

  async function openUnifiedLink(url: string): Promise<boolean> {
    const source = timelineItems.some((item) => item.sourceUrl === url) || sourceOptions.some(({ source }) => source.sourceUrl === url);
    try {
      const opened = source ? await props.onOpenSource(url) : await openWebLink(url);
      if (opened) {
        setFeedback(null);
        return true;
      }
    } catch {
      // 不回显无效或敏感地址。
    }
    setFeedback(zh ? '无法打开关联链接，请核对地址。' : 'Could not open the linked item. Check the address.');
    return false;
  }

  async function openScheduleItem(entry: ScheduleItem, projectId?: string) {
    const matching = items.filter((item) => localScheduleItemId(item, identity) === entry.id);
    const local = matching.find((item) => item.task.projectId === projectId) ?? matching.find((item) => item.task.projectId === entry.codeProject) ?? matching[0];
    if (local) {
      props.onOpen(local.task);
      return;
    }
    const remote = feed.items.find((item) => identity.issue(feed.instanceId, item.kind, item.objectId) === entry.id);
    if (remote?.sourceUrl && (await props.onOpenSource(remote.sourceUrl))) return;
    throw new Error(zh ? '此排期未找到可打开的本机事项或禅道原单。' : 'No local item or ZenTao source is available for this schedule.');
  }

  function editScheduleItem(entry: ScheduleItem, projectId?: string, trigger?: HTMLElement) {
    const matching = items.filter((item) => localScheduleItemId(item, identity) === entry.id);
    const local = matching.find((item) => item.task.projectId === projectId) ?? matching.find((item) => item.task.projectId === entry.codeProject) ?? matching[0];
    if (local) {
      selectItem(local, trigger);
      return;
    }
    const remote = feed.items.find((item) => identity.issue(feed.instanceId, item.kind, item.objectId) === entry.id);
    if (remote) editRemotePlan(remote);
    else if (entry.id.startsWith(identity.prefix(feed.instanceId))) setPlanningTarget({ id: entry.id, fallback: entry });
  }

  const details =
    selected && !props.taskDetailOpen ? (
      <PlanDetails
        key={selected.task.id}
        teamFields={
          !isSourceBound(selected) ? (
            <TeamFields
              key={JSON.stringify(selected.task.tags)}
              zh={zh}
              item={selected}
              busy={busyIds.has(selected.task.id)}
              onSave={(tags) => save(selected, (expectedUpdatedAt) => props.onUpdateContent(selected.task.id, { expectedUpdatedAt, tags }))}
            />
          ) : null
        }
        onOpenFields={() => setFieldsTarget({ rowId: `local:${selected.task.id}`, title: selected.task.title })}
        projectFields={
          <TaskProjectSplitSelect task={selected.task} item={scheduleItemsById.get(localScheduleItemId(selected, identity))} projects={projects} zentaoInstances={props.zentaoInstances} language={lang} className="task-plan-project-select" />
        }
        item={selected}
        draft={dateDrafts[selected.task.id]}
        onDraftChange={(dates) => setDateDraft(selected, dates)}
        language={lang}
        project={projectNames.get(selected.task.projectId)}
        status={statusLabel(selected)}
        children={selectedChildren}
        requirements={sameProjectRequirements}
        busy={busyIds.has(selected.task.id)}
        onClose={() => {
          closeDetails();
          detailOpener?.focus();
        }}
        onSelect={selectItem}
        onCreate={(kind) => {
          closeDetails();
          props.onCreate(kind, selected.task.projectId, selected.task);
        }}
        onOpen={() => {
          closeDetails();
          props.onOpen(selected.task);
        }}
        onDelete={
          props.onDeleteTask
            ? async () => {
                if (await deletePlanTask(selected.task)) closeDetails();
              }
            : undefined
        }
        onOpenSource={openSource}
        onContinue={async (signal) => {
          const opened = await props.onContinue(selected.task, signal);
          if (opened && !signal.aborted) closeDetails();
          return opened;
        }}
        onSave={(dates) => saveSchedule(selected, dates)}
        onLink={(parentTaskId) => save(selected, (expectedUpdatedAt) => props.onUpdateRelationship(selected.task.id, { expectedUpdatedAt, parentTaskId }))}
        conversations={props.conversationsByTask?.get(selected.task.id) ?? []}
        onOpenConversation={(conversation) => {
          closeDetails();
          props.onOpenConversation?.(conversation);
        }}
      />
    ) : null;
  const toolbar = !personal && (!team || teamFilters) && (
    <div className="task-plan-toolbar">
      {!team && (
        <Segmented<'all' | PlanKind>
          aria-label={zh ? '事项类型' : 'Item type'}
          value={kindFilter}
          options={(['all', ...planKinds] as ('all' | PlanKind)[]).map((value) => ({ value, label: value === 'all' ? (zh ? '全部' : 'All') : viewLabels[lang][value] }))}
          onChange={(value) => {
            closeDetails();
            setKindFilter(value);
          }}
        />
      )}
      <PlanFilterSelect
        aria-label={zh ? '代码项目' : 'Code project'}
        value={scope}
        options={[{ value: '', label: zh ? '全部代码项目' : 'All code projects' }, ...projects.map((project) => ({ value: project.id, label: project.name }))]}
        onChange={(project) => setPlanFilters({ project })}
      />
      <PlanFilterSelect<PlanSource>
        aria-label={zh ? '来源' : 'Source'}
        value={sourceFilter}
        options={[
          { value: 'all', label: zh ? '全部来源' : 'All sources' },
          { value: 'zentao', label: zh ? '禅道' : 'ZenTao' },
          { value: 'imported', label: zh ? '已导入的禅道事项' : 'Imported ZenTao items' },
          { value: 'local', label: 'Astra' },
        ]}
        onChange={(source) => setPlanFilters({ source, status: '' })}
      />
      {!team && (
        <>
          {view === 'gantt' ? (
            <>
              <div className="task-plan-period">
                <Button onClick={() => movePeriod(planPeriod(todayForPlan(), scale))}>{zh ? '今天' : 'Today'}</Button>
                <div className="task-plan-period-step">
                  <Button type="text" aria-label={zh ? '上一时段' : 'Previous period'} onClick={() => movePeriod(planPeriod(middleDate, scale, -1))}>
                    <CaretLeftIcon size={14} />
                  </Button>
                  <span>{formatPlanRange({ startDate: firstDate, endDate: lastDate }, lang, !firstDate.startsWith(year) || !lastDate.startsWith(year))}</span>
                  <Button type="text" aria-label={zh ? '下一时段' : 'Next period'} onClick={() => movePeriod(planPeriod(middleDate, scale, 1))}>
                    <CaretRightIcon size={14} />
                  </Button>
                </div>
                <div className="task-view-tabs">
                  <Segmented<PlanScale>
                    aria-label={zh ? '日期范围' : 'Date scale'}
                    value={scale}
                    options={[
                      { value: 'week', label: zh ? '周' : 'Week' },
                      { value: 'month', label: zh ? '月' : 'Month' },
                    ]}
                    onChange={(next) => {
                      const change = setPlanLayout(unified, { scale: next });
                      if (change && saveUnified(change)) movePeriod(planPeriod(today >= firstDate && today <= lastDate ? today : middleDate, next));
                      else setFeedback(zh ? '日期范围设置未保存。' : 'Date scale not saved.');
                    }}
                  />
                </div>
              </div>
            </>
          ) : null}
        </>
      )}
      <PlanFilterSelect aria-label={zh ? '状态' : 'Status'} value={status} options={[{ value: '', label: zh ? '全部状态' : 'All statuses' }, ...statusOptions]} onChange={(status) => setPlanFilters({ status })} />
      <PlanFilterSelect aria-label={zh ? '优先级' : 'Priority'} value={priorityFilter} options={[{ value: '', label: zh ? '全部优先级' : 'All priorities' }, ...priorityOptions]} onChange={(priority) => setPlanFilters({ priority })} />
      {showZentao ? <ZentaoPlanScopeFields instances={props.zentaoInstances} feed={feed} language={lang} showSetupHint={sourceFilter === 'zentao'} onScopeChange={closeDetails} /> : null}
      {hasFilters ? (
        <Button type="text" onClick={clearFilters}>
          {zh ? '清除筛选' : 'Clear filters'}
        </Button>
      ) : null}
    </div>
  );
  const planningItem = planningTarget ? (scheduleItemsById.get(planningTarget.id) ?? planningTarget.fallback) : undefined;
  const candidateLocal = planningTarget?.localTaskId ? byId.get(planningTarget.localTaskId) : undefined;
  const planningLocal = candidateLocal && localScheduleItemId(candidateLocal, identity) === planningTarget?.id ? candidateLocal : undefined;
  const sourceChanged = Boolean(
    planningTarget &&
    (![...identity.accounts.keys()].some((instanceId) => planningTarget.id.startsWith(identity.prefix(instanceId))) ||
      (candidateLocal && !planningLocal) ||
      (planningTarget.remoteKey && !planningTarget.id.startsWith(identity.prefix(feed.instanceId)))),
  );
  const planningRemote = sourceChanged ? undefined : planningTarget?.remoteKey ? remoteItems.get(planningTarget.remoteKey) : planningLocal ? snapshotOf(planningLocal) : undefined;
  const planningSource = planningLocal?.source;
  const planningSourceUrl = planningRemote?.sourceUrl ?? planningSource?.sourceUrl;
  const sourceIdentity = planningRemote ? { instanceId: feed.instanceId, kind: planningRemote.kind, objectId: planningRemote.objectId, sourceUrl: planningRemote.sourceUrl } : planningSource;
  const editableInstance = sourceIdentity && sourceIdentity.instanceId === feed.instanceId ? props.zentaoInstances.find((entry) => entry.id === sourceIdentity.instanceId) : undefined;
  const canOpenSourceEditor = Boolean(
    !sourceChanged &&
    planningTarget?.remoteKey &&
    !planningTarget.localTaskId &&
    verifiedCurrentSource(planningRemote) &&
    sourceIdentity &&
    editableInstance?.authenticationStatus === 'authenticated' &&
    identity.sourceMatches(sourceIdentity) &&
    props.zentaoClient?.loadZentaoSourceEdit &&
    props.zentaoClient?.editZentaoSource,
  );
  const editingInstance = sourceEdit && props.zentaoInstances.find((entry) => entry.id === sourceEdit.target.instanceId);
  const sourceEditorChanged = Boolean(
    sourceEdit &&
    (sourceChanged ||
      !editingInstance ||
      editingInstance.id !== feed.instanceId ||
      editingInstance.authenticationStatus !== 'authenticated' ||
      identity.prefix(editingInstance.id) !== sourceEdit.identityKey ||
      editingInstance.updatedAt !== sourceEdit.instanceVersion ||
      !identity.sourceMatches(sourceEdit.target) ||
      props.zentaoClient?.loadZentaoSourceEdit !== sourceEdit.client.loadZentaoSourceEdit ||
      props.zentaoClient?.editZentaoSource !== sourceEdit.client.editZentaoSource),
  );
  // 异步回执只能刷新仍然匹配原件的活动账号，防止旧回调读取新账号同号事项。
  const latestSourceEdit = useRef({ changed: sourceEditorChanged, refresh: feed.refresh, instanceId: feed.instanceId });
  latestSourceEdit.current = { changed: sourceEditorChanged, refresh: feed.refresh, instanceId: feed.instanceId };
  function openSourceEditor() {
    const load = props.zentaoClient?.loadZentaoSourceEdit;
    const edit = props.zentaoClient?.editZentaoSource;
    if (!canOpenSourceEditor || !sourceIdentity || !editableInstance || !load || !edit) return;
    setSourceEdit({
      target: {
        ...sourceIdentity,
        accountLabel: editableInstance.host + editableInstance.basePath + ' · ' + editableInstance.account,
        projectLabel: planningRemote?.projectName || (planningRemote?.projectId ? '#' + planningRemote.projectId : planningSource?.projectId ? '#' + planningSource.projectId : undefined),
      },
      identityKey: identity.prefix(editableInstance.id),
      instanceVersion: editableInstance.updatedAt,
      client: { loadZentaoSourceEdit: load, editZentaoSource: edit },
    });
  }
  const sourceEditDialog = sourceEdit ? (
    <ZentaoSourceEditDialog
      key={'source-edit:' + sourceEdit.identityKey + sourceEdit.target.kind + ':' + sourceEdit.target.objectId}
      target={sourceEdit.target}
      language={lang}
      client={sourceEdit.client}
      sourceChanged={sourceEditorChanged}
      onOpenSource={sourceEditorChanged ? undefined : () => props.onOpenSource(sourceEdit.target.sourceUrl)}
      onClose={() => setSourceEdit(null)}
      onUpdated={() => {
        const current = latestSourceEdit.current;
        if (!current.changed && current.instanceId === sourceEdit.target.instanceId) current.refresh();
      }}
    />
  ) : null;
  const planningDialog = planningItem ? (
    <LocalPlanningDialog
      key={'local-plan:' + planningTarget?.id}
      item={planningItem}
      projects={projects}
      schedule={schedule}
      statusDefinitions={props.statusDefinitions}
      language={lang}
      inheritedSchedule={planningItem.sourceSchedule ?? null}
      inheritedStatusLabel={planningLocal ? statusLabel(planningLocal) : planningRemote ? zentaoStatusLabel(planningRemote, lang) : undefined}
      inheritedTeam={planningLocal ? teamPlanningMetadata(planningLocal.task.tags) : undefined}
      sourceChanged={sourceChanged}
      inheritedPriorityLabel={(planningLocal?.task.priority ?? (planningRemote ? zentaoPlanPriority(planningRemote.priority) : undefined))?.toUpperCase()}
      source={
        planningRemote || planningSource
          ? {
              title: planningRemote?.title,
              code: planningRemote ? '#' + planningRemote.objectId : planningSource ? '#' + planningSource.objectId : planningItem.code,
              status: planningRemote ? zentaoStatusLabel(planningRemote, lang) : undefined,
              priority: planningRemote ? zentaoPlanPriority(planningRemote.priority)?.toUpperCase() : undefined,
              startDate: planningRemote?.schedule?.startDate ?? planningRemote?.startDate,
              endDate: planningRemote?.schedule?.endDate ?? planningRemote?.deadline,
              estimate: planningItem.estimate,
            }
          : undefined
      }
      onOpenSource={planningSourceUrl && /^https?:\/\//iu.test(planningSourceUrl) ? () => props.onOpenSource(planningSourceUrl) : undefined}
      onOpenLocal={
        planningLocal
          ? () => {
              setPlanningTarget(null);
              props.onOpen(planningLocal.task);
            }
          : undefined
      }
      onEditSource={canOpenSourceEditor ? openSourceEditor : undefined}
      importedSourceUnverified={Boolean(planningTarget?.localTaskId && planningSource)}
      onOpenFields={sourceChanged ? undefined : () => setFieldsTarget({ rowId: planningLocal ? `local:${planningLocal.task.id}` : planningItem.id, title: planningItem.title, sourcePrefix: planningTarget?.id })}
      onIgnore={sourceChanged ? undefined : () => saveIgnore(planningItem)}
      onClose={() => setPlanningTarget(null)}
    />
  ) : null;
  const ignoredDialog = showIgnoredItems ? (
    <FormDialog
      title={zh ? '已忽略事项' : 'Ignored items'}
      description={
        zh
          ? '这里仅隐藏本机计划工作台和排期中的单个禅道事项，不会删除原单、计划、项目分配或已有工时。团队负荷与个人工时仍按实际记录累计。与个人排期的来源项目范围忽略不同。'
          : 'Individual ZenTao items are hidden from the local plan board and schedules only. Source items, plans, code project allocations and logged hours are retained; workload and personal hours remain counted. This is separate from ignoring a source project.'
      }
      zh={zh}
      busy={false}
      submitLabel={zh ? '完成' : 'Done'}
      onClose={() => setShowIgnoredItems(false)}
      onSubmit={() => setShowIgnoredItems(false)}
    >
      {ignoredInstance ? (
        <small>
          {zh ? '当前来源账号：' : 'Current source account: '}
          {ignoredInstance.host}
          {ignoredInstance.basePath} · {ignoredInstance.account}
        </small>
      ) : (
        <small>{zh ? '尚未选择来源账号。' : 'No source account selected.'}</small>
      )}
      {ignoreFeedback ? <p role="alert">{ignoreFeedback}</p> : null}
      {ignoredRows.length ? (
        <div className="task-plan-ignored-items">
          {ignoredRows.map(({ id, record, instance }) => (
            <div className="task-plan-ignored-row" key={id}>
              <div>
                <strong>
                  <TaskPlanTypeTag kind={record.kind} language={lang} /> {record.code} {record.title}
                </strong>
                <small>
                  {instance.host}
                  {instance.basePath} · {instance.account}
                </small>
              </div>
              <Button size="small" htmlType="button" disabled={schedule.failed} onClick={() => restoreIgnored(id)}>
                {zh ? '恢复显示' : 'Restore visibility'}
              </Button>
            </div>
          ))}
        </div>
      ) : (
        <p>{zh ? '当前账号范围没有已忽略事项。可切换禅道来源账号查看其他范围。' : 'No ignored items for this account. Switch the source account to view another scope.'}</p>
      )}
      {schedule.failed ? (
        <Button htmlType="button" onClick={() => schedule.retry()}>
          {zh ? '重新读取本机计划' : 'Reload local plans'}
        </Button>
      ) : null}
    </FormDialog>
  ) : null;
  const workspace = (
    <section className="task-plan" aria-label={zh ? '计划工作区' : 'Planning workspace'}>
      <header className="task-plan-heading">
        <div className="task-plan-heading-main">
          <h1>{zh ? '计划' : 'Plan'}</h1>
          {team && <TeamPlanModes zh={zh} mode={teamMode} setMode={setTeamMode} />}
          {view === 'gantt' ? (
            <div className="plan-staffing-view-switch">
              <Segmented
                size="small"
                value={staffingMode ? 'staffing' : 'gantt'}
                options={[
                  { value: 'gantt', label: zh ? '甘特图' : 'Gantt' },
                  { value: 'staffing', label: zh ? '人员排程' : 'Staffing' },
                ]}
                onChange={(value) => setStaffingMode(value === 'staffing')}
              />
              {staffingMode && !staffing ? <small role="alert">{zh ? '排期配置无法读取，已保留原数据。' : 'Staffing is unavailable; existing data is preserved.'}</small> : null}
              {staffingMode && staffingNotice ? <small role="status">{staffingNotice}</small> : null}
            </div>
          ) : null}
          <WorkspaceHeaderTabs<ActivePlanView>
            menu="plan"
            label={zh ? '计划视图' : 'Planning views'}
            value={view}
            options={views.map((value) => ({ value, label: viewLabels[lang][value] }))}
            onChange={(value) => {
              closeDetails();
              setView(value);
            }}
          />
        </div>
        <div className="task-plan-heading-actions">
          {props.zentaoInstances.length ? (
            <Button
              title={zh ? '只隐藏事项，不删除计划或工时' : 'Hide items without deleting plans or hours'}
              onClick={() => {
                setIgnoreFeedback(null);
                setShowIgnoredItems(true);
              }}
            >
              {zh ? '已忽略事项' : 'Ignored items'} {ignoredRows.length}
            </Button>
          ) : null}
          <ZentaoPlanRefreshAction enabled={showZentao} instances={props.zentaoInstances} feed={feed} language={lang} onOpenSettings={props.onOpenZentaoSettings} />
          {importProject ? (
            <Button onClick={() => (hasZentaoInstances ? props.onImportStory?.(importProject, tasks) : props.onOpenZentaoSettings({ kind: 'story', projectId: importProject, tasks }))}>
              {zh ? '按编号导入需求' : 'Import requirement by ID'}
            </Button>
          ) : null}
          {importProject ? (
            <Button onClick={() => (hasZentaoInstances ? props.onImport?.(importProject, tasks) : props.onOpenZentaoSettings({ kind: 'items', projectId: importProject, tasks }))}>
              {zh ? '导入禅道任务 / Bug' : 'Import ZenTao tasks / bugs'}
            </Button>
          ) : null}
          <Button
            type="primary"
            onClick={() => {
              closeDetails();
              setView('gantt');
              setFieldsTarget({});
            }}
          >
            {zh ? '新建事项' : 'New item'}
          </Button>
          {
            <Dropdown
              autoFocus
              disabled={!projects.length}
              trigger={['click']}
              placement="bottomRight"
              menu={{
                items: [
                  { key: 'requirement', label: zh ? '新建需求' : 'New requirement' },
                  { key: 'task', label: zh ? '新建任务' : 'New task' },
                  { key: 'defect', label: zh ? '登记 Bug' : 'New bug' },
                ],
                onClick: ({ key }) => {
                  if (key === 'requirement' || key === 'task' || key === 'defect') props.onCreate(key, createProject);
                },
              }}
            >
              <Button disabled={!projects.length} aria-haspopup="menu">
                {zh ? '新建项目任务' : 'New project task'} <CaretDownIcon size={13} aria-hidden="true" />
              </Button>
            </Dropdown>
          }
        </div>
      </header>
      {!team && toolbar}
      {loading || failed || feedback ? (
        <Alert
          className="task-plan-feedback"
          type={feedback || failed ? 'warning' : 'info'}
          role={feedback || failed ? 'alert' : 'status'}
          title={feedback ?? (failed ? (zh ? '部分项目读取失败，已取得的事项仍可查看。' : 'Some projects could not be loaded. Previously loaded items are still available.') : zh ? '正在读取项目事项…' : 'Loading project items…')}
          action={failed ? <Button onClick={reload}>{zh ? '重试' : 'Retry'}</Button> : undefined}
        />
      ) : null}
      {view === 'gantt' && draftForAnotherSource ? (
        <Alert className="task-plan-feedback" type="info" title={zh ? '此窗口保留了另一个来源的单元格草稿，切回原来源可继续编辑。' : 'A cell draft from another source is kept in this window. Return to its source to continue.'} />
      ) : null}
      <div className="task-plan-content" data-view={view}>
        {team ? (
          <TeamPlan
            mode={teamMode}
            hasProjects={!!projects.length}
            toolbar={toolbar}
            rows={teamRows.filter((row) => !hiddenTimelineIds.has(row.id))}
            capacityRows={teamRows}
            today={today}
            zh={zh}
            selectedId={selectedId}
            query={teamQuery}
            onQuery={setTeamQuery}
            filters={teamFilters}
            onFilters={() => setTeamFilters(!teamFilters)}
            anchor={teamAnchor}
            onAnchorChange={setTeamAnchor}
            riskOnly={teamRiskOnly}
            onRiskOnlyChange={setTeamRiskOnly}
            loading={loading || feed.loading}
            failed={Boolean(failed) || feed.failed}
          />
        ) : personal ? (
          <PersonalSchedule
            zh={zh}
            items={projectedItems}
            projects={projects}
            schedule={schedule}
            directory={directory}
            identity={identity}
            loading={loading || feed.loading}
            sourceFailed={Boolean(failed) || feed.failed}
            onRetrySources={() => {
              if (failed) reload();
              if (feed.failed) feed.refresh();
            }}
            onOpenItem={openScheduleItem}
            onEditPlan={editScheduleItem}
            planStatusLabel={(item) => (item.status ? (statuses.get(item.status) ?? (zh ? '未识别计划状态' : 'Unknown plan status')) : undefined)}
            scopeFields={showZentao ? <ZentaoPlanScopeFields instances={props.zentaoInstances} feed={feed} language={lang} showSetupHint={false} onScopeChange={closeDetails} /> : null}
          />
        ) : (
          <UnifiedPlanBoard
            language={lang}
            today={today}
            period={period}
            onRangeChange={setVisibleRange}
            onNavigateDate={(date) => movePeriod(planPeriod(date, scale))}
            loading={loading || feed.loading}
            failed={Boolean(failed) || feed.failed}
            rows={timelineRows}
            state={unified}
            onStateChange={saveUnified}
            staffing={
              staffingMode && staffing
                ? {
                    groups: staffing.groups,
                    mergedColumns: staffing.mergedColumns,
                    labels: new Map(staffingChoices.map((row) => [row.id, row.title])),
                    toolbar: staffingToolbar,
                    canConfigureGroup: (rowId) => Boolean(staffingGroupParent(rowId)),
                    onConfigureGroup: openStaffingGroup,
                    onToggleMergeField: toggleStaffingMergeField,
                    renderTimelineRow: ({ item, days, dayWidth, offset, viewportWidth }) => (
                      <PlanStaffingDayCells
                        rowTitle={item.role && item.role !== item.title ? `${item.title} · ${item.role}` : item.title}
                        zh={zh}
                        days={days}
                        dayWidth={dayWidth}
                        offset={offset}
                        viewportWidth={viewportWidth}
                        assignments={staffing.assignments[item.id]}
                        people={staffingPeopleById}
                        disabled={item.busy}
                        quickDisabled={Boolean(cellDraft) || !planClipboardScope(item.id)}
                        clipboard={clipboardForStaffingRow(item.id)}
                        onCopyDay={planClipboardScope(item.id) ? (ids) => copyStaffingDay(item.id, ids) : undefined}
                        onCommitDay={(input) => commitStaffingQuickDay(item.id, input)}
                        onDay={(date) => setStaffingTarget({ rowId: item.id, date, original: staffing.assignments[item.id] ?? {} })}
                      />
                    ),
                  }
                : undefined
            }
            onNewItem={() => {
              if (!cellDraft) setFieldsTarget({});
            }}
            workbenchDraftBlocked={draftForAnotherSource}
            clipboardScope={planClipboardScope}
            describeCell={describeInlinePlanCell}
            commitCell={draftForAnotherSource ? undefined : commitInlinePlanCell}
            describeGantt={staffingMode ? undefined : describeGanttSchedule}
            commitGantt={draftForAnotherSource || staffingMode ? undefined : commitGanttSchedule}
            draftState={draftForAnotherSource ? null : cellDraft}
            onDraftChange={setCellDraft}
            selectedId={fieldsTarget?.rowId ?? (selectedId ? `local:${selectedId}` : planningTarget?.localTaskId ? `local:${planningTarget.localTaskId}` : (planningTarget?.id ?? null))}
            onOpenLink={openUnifiedLink}
            onToggle={(id) =>
              setCollapsed((current) => {
                const next = new Set(current);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return next;
              })
            }
          />
        )}
        {team && selected && <aside className="team-inspector">{details}</aside>}
      </div>
      {!team && selected ? (
        <ModalPortal role="dialog" aria-label={zh ? '事项详情' : 'Item details'} onDismiss={closeDetails} dismissDisabled={busyIds.has(selected.task.id)}>
          <div className="astra-form-dialog astra-solid-form-surface" data-modal-surface="dialog" style={{ gridTemplateRows: 'minmax(0,1fr)' }}>
            {details}
          </div>
        </ModalPortal>
      ) : null}
    </section>
  );
  return (
    <TLDesignScope appearance={props.appearance} controlHeight={32}>
      {workspace}
      {planningDialog}
      {sourceEditDialog}
      {ignoredDialog}
      {planConfirmation}
      {view === 'gantt' && staffingMode && staffing && showStaffingImport ? (
        <PlanWorkbookImportDialog zh={zh} projects={projects} defaultProject={scope || undefined} roster={staffing.people.map((person) => person.name)} onCommit={importWorkbook} onClose={() => setShowStaffingImport(false)} />
      ) : null}
      {view === 'gantt' && staffingMode && staffing && staffingSettings ? (
        <PlanStaffingSettingsDialog
          zh={zh}
          rows={staffingChoices}
          columns={unified.columns}
          state={readPlanStaffing(staffingSettings.base) ?? staffing}
          initialParent={staffingSettings.parentId}
          onClose={() => setStaffingSettings(null)}
          onSaveGroup={updateStaffingGroup}
          onMergeFields={(ids) => (staffingSettings.base === schedule.data ? saveStaffing(setPlanStaffingMergeFields(staffing, ids)) : staffingStale)}
          onAddPeople={updateStaffingPeople}
        />
      ) : null}
      {view === 'gantt' && staffingMode && staffing && staffingTarget && staffingRowsById.has(staffingTarget.rowId) ? (
        <PlanStaffingAssignmentDialog
          key={`${staffingTarget.rowId}:${staffingTarget.date}`}
          zh={zh}
          rowTitle={staffingRowsById.get(staffingTarget.rowId)!.title}
          date={staffingTarget.date}
          people={staffing.people}
          original={staffingTarget.original}
          onSave={commitStaffingDates}
          onClose={() => setStaffingTarget(null)}
        />
      ) : null}
      {fieldsTarget ? (
        <UnifiedPlanItemFields
          key={'fields:' + (fieldsTarget.rowId ?? 'new')}
          language={lang}
          state={unified}
          rowId={fieldsTarget.rowId}
          title={fieldsTarget.title}
          projects={projects}
          statusDefinitions={props.statusDefinitions}
          sourceChanged={Boolean(fieldsTarget.sourcePrefix && (sourceChanged || (fieldsTarget.rowId?.startsWith('zt:') && !fieldsTarget.sourcePrefix.startsWith(identity.prefix(feed.instanceId)))))}
          sourceOptions={sourceOptions}
          onApply={saveUnified}
          onClose={() => setFieldsTarget(null)}
          onOpenLink={openUnifiedLink}
        />
      ) : null}
    </TLDesignScope>
  );
}

const zentaoStatusLabels: Record<string, string> = {
  active: '激活',
  cancel: '已取消',
  closed: '已关闭',
  doing: '进行中',
  done: '已完成',
  draft: '草稿',
  pause: '已暂停',
  resolved: '已解决',
  reviewing: '评审中',
  wait: '未开始',
};

function zentaoStatusLabel(item: ZentaoPlanItem, language: Language): string {
  if (language !== 'zh-CN') return item.status;
  return item.statusLabel ?? (Object.hasOwn(zentaoStatusLabels, item.status) ? zentaoStatusLabels[item.status]! : item.status);
}

function zentaoPlanPriority(value: string): string | undefined {
  const priority = value.trim().toLowerCase();
  if (/^p[0-4]$/u.test(priority)) return priority;
  if (/^[1-5]$/u.test(priority)) return `p${Number(priority) - 1}`;
  return undefined;
}

function zentaoStoryLabel(item: ZentaoPlanItem) {
  return item.storyTitle || (item.storyId ? `#${item.storyId}` : '—');
}

function zentaoPlanKey(item: Pick<ZentaoPlanItem, 'kind' | 'objectId'>) {
  return `${item.kind}:${item.objectId}`;
}

function zentaoFeedMessage(feed: ReturnType<typeof useZentaoPlanFeed>, zh: boolean): string | null {
  return feed.failed
    ? zh
      ? feed.items.length
        ? '禅道部分数据读取失败，已读取的事项仍可查看。'
        : '禅道读取失败，请重试。'
      : feed.items.length
        ? 'Some ZenTao data could not be loaded. Previously loaded items are still available.'
        : 'Could not load ZenTao. Try again.'
    : feed.loading
      ? zh
        ? '正在读取禅道…'
        : 'Loading ZenTao…'
      : feed.scope === 'project' && !feed.project
        ? zh
          ? '当前账号没有可选的进行中项目。'
          : 'This account has no active projects.'
        : feed.showExecution && !feed.executionId
          ? zh
            ? '这个禅道项目没有可选的执行。'
            : 'This ZenTao project has no available executions.'
          : feed.truncated
            ? zh
              ? '每类最多显示禅道返回的前 2,000 条。'
              : 'Showing up to 2,000 ZenTao items per type.'
            : null;
}

// 禅道范围等筛选并入计划页筛选行，右端与状态、优先级并列。
function ZentaoPlanScopeFields({
  instances,
  feed,
  language,
  showSetupHint,
  onScopeChange,
}: {
  instances: readonly ZentaoInstanceRecord[];
  feed: ReturnType<typeof useZentaoPlanFeed>;
  language: Language;
  showSetupHint: boolean;
  onScopeChange(): void;
}) {
  const zh = language === 'zh-CN';
  if (!instances.length) {
    return showSetupHint ? <span className="task-plan-zentao-message">{zh ? '在设置中连接禅道账号后，这里会显示指派给你的事项。' : 'Connect a ZenTao account in Settings to see items assigned to you.'}</span> : null;
  }
  return (
    <>
      <PlanFilterSelect
        aria-label={zh ? '禅道范围' : 'ZenTao scope'}
        value={feed.scope}
        options={[
          { value: 'assigned', label: zh ? '指派给我' : 'Assigned to me' },
          { value: 'participated', label: zh ? '我参与的' : 'Participated in' },
          { value: 'project', label: zh ? '全部项目事项' : 'All project items' },
        ]}
        onChange={(scope) => {
          feed.setScope(scope);
          onScopeChange();
        }}
      />
      {instances.length > 1 ? (
        <PlanFilterSelect
          aria-label={zh ? '禅道账号' : 'ZenTao account'}
          value={feed.instanceId}
          options={instances.map((entry) => ({ value: entry.id, label: `${entry.account} · ${new URL(entry.host).host}` }))}
          onChange={feed.selectInstance}
        />
      ) : null}
      {feed.scope === 'project' ? (
        <PlanFilterSelect
          aria-label={zh ? '禅道项目' : 'ZenTao project'}
          value={feed.project?.id ?? ''}
          options={feed.projects?.map((entry) => ({ value: entry.id, label: entry.name })) ?? []}
          disabled={!feed.projects?.length}
          onChange={feed.selectProject}
        />
      ) : null}
      {feed.showExecution ? (
        <PlanFilterSelect
          aria-label={zh ? '禅道执行' : 'ZenTao execution'}
          value={feed.executionId ?? ''}
          options={feed.executions?.map((entry) => ({ value: entry.id, label: entry.name })) ?? []}
          disabled={!feed.executions?.length}
          onChange={feed.selectExecution}
        />
      ) : null}
    </>
  );
}

// 刷新动作与读取状态放在标题操作区，和导入、新建按钮并列。
function ZentaoPlanRefreshAction({
  enabled,
  instances,
  feed,
  language,
  onOpenSettings,
}: {
  enabled: boolean;
  instances: readonly ZentaoInstanceRecord[];
  feed: ReturnType<typeof useZentaoPlanFeed>;
  language: Language;
  onOpenSettings(): void;
}) {
  const zh = language === 'zh-CN';
  const message = enabled ? zentaoFeedMessage(feed, zh) : null;
  return (
    <>
      <Button
        disabled={Boolean(instances.length && !enabled) || feed.loading || feed.refreshing}
        title={instances.length && !enabled ? (zh ? '选择包含禅道的来源后可以刷新' : 'Choose a source that includes ZenTao to refresh') : undefined}
        onClick={() => (instances.length ? feed.refresh() : onOpenSettings())}
      >
        {instances.length && feed.failed ? (zh ? '重试' : 'Retry') : zh ? '刷新禅道' : 'Refresh ZenTao'}
      </Button>
      {message ? (
        <span className="task-plan-zentao-message" role={feed.failed ? 'alert' : 'status'}>
          {message}
        </span>
      ) : null}
    </>
  );
}

function groupTimelineRows(items: UnifiedPlanItem[], collapsed: ReadonlySet<string>): UnifiedPlanRow[] {
  // 表格和甘特只消费同一份可见行。筛选不会额外补入已忽略或不匹配的父项。
  const visible = new Map(items.map((item) => [item.id, item]));
  const children = new Map<string | null, UnifiedPlanItem[]>();
  for (const item of visible.values()) {
    const parent = item.parentId && visible.has(item.parentId) ? item.parentId : null;
    const siblings = children.get(parent) ?? [];
    siblings.push(item);
    children.set(parent, siblings);
  }
  const rows: UnifiedPlanRow[] = [];
  const emitted = new Set<string>();
  function addRows(parentId: string | null) {
    for (const item of children.get(parentId) ?? []) {
      if (emitted.has(item.id)) continue;
      emitted.add(item.id);
      const expandable = children.has(item.id);
      const isCollapsed = expandable && collapsed.has(item.id);
      rows.push({ item, nested: parentId !== null, expandable, collapsed: isCollapsed });
      if (expandable && !isCollapsed) addRows(item.id);
    }
  }
  addRows(null);
  return rows;
}

interface PlanDetailsProps {
  item: PlanItem;
  draft?: PlanDateDraft;
  language: Language;
  project?: string;
  status: string;
  teamFields?: ReactNode;
  projectFields?: ReactNode;
  onOpenFields(): void;
  children: PlanItem[];
  requirements: PlanItem[];
  busy: boolean;
  onDraftChange(dates: TaskSchedule | null): void;
  onClose(): void;
  onSelect(item: PlanItem): void;
  onCreate(kind: 'task' | 'defect'): void;
  onOpen(): void;
  onDelete?(): Promise<void>;
  onOpenSource(url: string): Promise<void>;
  onContinue(signal: AbortSignal): Promise<boolean>;
  onSave(schedule: TaskSchedule | null): Promise<boolean>;
  onLink(id: string | null): Promise<boolean>;
  conversations: readonly NativeConversationChoice[];
  onOpenConversation(conversation: NativeConversationChoice): void;
}

const planDateFormat = 'YYYY-MM-DD';
const planDatePickerChinese = planDatePickerChineseModule.default ?? planDatePickerChineseModule;
const firstPlanDate = dayjs(new Date('0001-01-01T00:00:00'));
const lastPlanDate = dayjs(new Date('9999-12-31T00:00:00'));

function planPickerDate(value: string) {
  return value ? dayjs(new Date(`${value}T00:00:00`)) : null;
}

function planDetailsPopupContainer(trigger: HTMLElement): HTMLElement {
  return trigger.closest<HTMLElement>('.astra-form-dialog, .task-plan-details, .team-inspector, .task-plan') ?? trigger.ownerDocument.body;
}

/** 需求详情里只展示会话自身的运行状态，计划状态仍归需求。 */
function planConversationStateLabel(state: string, zh: boolean): string {
  const labels: Record<string, [string, string]> = {
    connecting: ['连接中', 'Connecting'],
    reconnecting: ['重连中', 'Reconnecting'],
    paused: ['已暂停', 'Paused'],
    queued: ['排队中', 'Queued'],
    streaming: ['进行中', 'Responding'],
    pending_approval: ['等待批准', 'Approval required'],
    pending_user_input: ['待回复', 'Waiting for input'],
    error: ['异常', 'Error'],
    legacy_readonly: ['旧会话只读', 'Legacy read-only'],
  };
  return labels[state]?.[zh ? 0 : 1] ?? state;
}

function PlanDetails(props: PlanDetailsProps) {
  const { item, busy, draft } = props;
  const zh = props.language === 'zh-CN';
  const [scheduleWarning, setScheduleWarning] = useState(false);
  const dates = draft?.dates ?? item.schedule ?? { startDate: '', endDate: '' };
  const startDate = planPickerDate(dates.startDate);
  const endDate = planPickerDate(dates.endDate);
  const validated = normalizeTaskSchedule(dates);
  const staleDraft = Boolean(draft && !samePlanDates(draft.original, item.task.schedule));
  const evolution = isEvolutionTask(item.task);
  const description = item.kind === 'defect' ? item.task.defectCurrentState : item.task.taskType === 'optimization' ? item.task.optimizationCurrentState : item.task.description;
  const zentaoStory = item.source?.kind === 'story' ? item.source : null;
  const detailCode = zentaoStory ? (zh ? `禅道需求 #${zentaoStory.objectId}` : `ZenTao requirement #${zentaoStory.objectId}`) : item.task.taskCode;
  const sourceUrl = item.source?.sourceUrl;
  const sourceSafe = sourceUrl && /^https?:\/\//iu.test(sourceUrl);
  const continueAction = useTaskDevelopment(props.language, props.onContinue);
  const linked = props.requirements.some((entry) => entry.task.id === item.requirementId) ? (item.requirementId ?? '') : '';
  const requirementConversations = props.conversations.filter((conversation) => !conversation.archived);
  const canResume = Boolean(taskDevelopmentConversation(item.task, props.conversations));
  const developLabel = canResume ? (zh ? '继续开发' : 'Continue development') : zh ? '进入开发' : 'Start development';
  const taskActions = (
    <>
      <Button type="primary" size="small" loading={continueAction.pending} disabled={busy} onClick={continueAction.execute}>
        {item.kind === 'requirement' ? (canResume ? (zh ? '继续会话' : 'Continue conversation') : zh ? '开始会话' : 'Start conversation') : developLabel}
      </Button>
      <Button size="small" disabled={continueAction.pending} onClick={props.onOpen}>
        {item.kind === 'requirement' ? (zh ? '需求详情' : 'Requirement details') : zh ? '任务详情' : 'Task details'}
      </Button>
    </>
  );

  async function submit() {
    if (!draft || !validated || staleDraft || busy) return;
    const saved = await props.onSave(validated);
    setScheduleWarning(!saved);
    if (saved) props.onDraftChange(null);
  }

  function changeDate(field: keyof TaskSchedule, value: string) {
    setScheduleWarning(false);
    const other = field === 'startDate' ? 'endDate' : 'startDate';
    props.onDraftChange({ ...dates, [field]: value, [other]: dates[other] || value });
  }

  return (
    <div className="task-plan-details-body">
      <header>
        <div>
          <small>{[props.project, detailCode].filter(Boolean).join(' · ')}</small>
          <h2>{item.task.title}</h2>
        </div>
        <Button type="text" className="task-plan-close" aria-label={zh ? '关闭详情' : 'Close details'} onClick={props.onClose}>
          <XIcon size={18} />
        </Button>
      </header>
      <div className="task-plan-detail-status task-plan-detail-actions">
        <Tag variant="outlined" color={planStatusTagColor(item.task.managementStatus)} className="task-plan-status">
          {props.status}
        </Tag>
        {evolution ? taskActions : null}
      </div>
      {evolution && continueAction.error ? <Alert type="error" title={continueAction.error} /> : null}
      {evolution && description?.trim() ? <p className="task-plan-description">{description}</p> : null}
      <div className="task-plan-detail-actions">
        <Button size="small" onClick={props.onOpenFields}>
          {zh ? '自定义字段与关联' : 'Custom fields & links'}
        </Button>
      </div>
      {props.projectFields}
      {props.teamFields}
      <Form className="task-plan-date-form" onFinish={() => void submit()}>
        <label>
          {zh ? '计划开始' : 'Planned start'}
          <DatePicker
            className="task-plan-date-picker"
            size="small"
            format={planDateFormat}
            locale={zh ? planDatePickerChinese : undefined}
            minDate={firstPlanDate}
            maxDate={endDate ?? lastPlanDate}
            value={startDate}
            getPopupContainer={planDetailsPopupContainer}
            disabled={busy || staleDraft}
            onChange={(date) => changeDate('startDate', date?.format(planDateFormat) ?? '')}
          />
        </label>
        <label>
          {zh ? '计划结束' : 'Planned end'}
          <DatePicker
            className="task-plan-date-picker"
            size="small"
            format={planDateFormat}
            locale={zh ? planDatePickerChinese : undefined}
            minDate={startDate ?? firstPlanDate}
            maxDate={lastPlanDate}
            value={endDate}
            getPopupContainer={planDetailsPopupContainer}
            disabled={busy || staleDraft}
            onChange={(date) => changeDate('endDate', date?.format(planDateFormat) ?? '')}
          />
        </label>
        {draft || scheduleWarning ? (
          <small className="task-plan-date-note" role={staleDraft || scheduleWarning ? 'alert' : 'status'}>
            {staleDraft
              ? zh
                ? '排期已被其他操作更新。草稿保留，请放弃草稿后按最新排期编辑。'
                : 'The schedule changed elsewhere. The draft is kept; discard it before editing the latest dates.'
              : scheduleWarning
                ? zh
                  ? '排期未保存，已保留草稿。'
                  : 'The schedule was not saved; your draft is kept.'
                : zh
                  ? '排期草稿未保存'
                  : 'Unsaved schedule draft'}
          </small>
        ) : null}
        {item.fromZentao ? <small className="task-plan-date-note">{zh ? '仅修改 Astra 排期，不回写禅道。' : 'Only the Astra schedule changes; ZenTao is not updated.'}</small> : null}
        <div className="task-plan-detail-actions">
          <Button htmlType="submit" size="small" type="primary" disabled={!draft || !validated || busy || staleDraft} loading={busy}>
            {zh ? '保存排期' : 'Save schedule'}
          </Button>
          {draft ? (
            <Button
              size="small"
              disabled={busy}
              onClick={() => {
                setScheduleWarning(false);
                props.onDraftChange(null);
              }}
            >
              {zh ? '放弃草稿' : 'Discard draft'}
            </Button>
          ) : item.task.schedule ? (
            <Button
              size="small"
              disabled={busy}
              onClick={async () => {
                setScheduleWarning(!(await props.onSave(null)));
              }}
            >
              {zh ? '清除排期' : 'Clear schedule'}
            </Button>
          ) : null}
          {item.schedule && !item.task.schedule ? <small>{zh ? '由子项汇总' : 'Calculated from children'}</small> : null}
        </div>
      </Form>
      {item.kind !== 'requirement' ? (
        <Select
          aria-label={zh ? '关联需求' : 'Linked requirement'}
          size="small"
          value={linked}
          options={[{ value: '', label: zh ? '未关联需求' : 'No linked requirement' }, ...props.requirements.map((entry) => ({ value: entry.task.id, label: entry.task.title }))]}
          getPopupContainer={planDetailsPopupContainer}
          onChange={(value) => {
            if (value !== linked) void props.onLink(value || null);
          }}
          disabled={busy || props.requirements.length === 0}
        />
      ) : (
        <>
          <div className="task-plan-detail-actions">
            <Button size="small" onClick={() => props.onCreate('task')}>
              {zh ? '拆任务' : 'Add task'}
            </Button>
            <Button size="small" onClick={() => props.onCreate('defect')}>
              {zh ? '登记 Bug' : 'Add bug'}
            </Button>
          </div>
          {props.children.length ? (
            <ul className="task-plan-child-list">
              {props.children.map((child) => (
                <li key={child.task.id}>
                  <TaskPlanTypeTag kind={child.kind} language={props.language} />
                  <Button type="text" className="task-plan-item-title" onClick={() => props.onSelect(child)}>
                    <span>{child.task.title}</span>
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
      {!evolution && description?.trim() ? <p className="task-plan-description">{description}</p> : null}
      {item.kind === 'requirement' ? (
        <section className="task-plan-conversations" aria-label={zh ? '需求会话' : 'Requirement conversations'}>
          <header>
            <strong>{zh ? `需求会话${requirementConversations.length ? ` · ${requirementConversations.length}` : ''}` : `Conversations${requirementConversations.length ? ` · ${requirementConversations.length}` : ''}`}</strong>
          </header>
          {requirementConversations.length ? (
            <ul className="task-plan-conversation-list">
              {requirementConversations.map((conversation) => (
                <li key={conversation.id}>
                  <Button type="text" className="task-plan-conversation-item" onClick={() => props.onOpenConversation(conversation)}>
                    <span>{conversation.title.trim() || item.task.title}</span>
                    {conversation.listRuntimeState && conversation.listRuntimeState !== 'ready' ? <small>{planConversationStateLabel(conversation.listRuntimeState, zh)}</small> : null}
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="task-plan-conversation-empty">{zh ? '还没有会话。点击“开始会话”会在需求分支下创建第一个会话。' : 'No conversations yet. Start a conversation to work on this requirement.'}</p>
          )}
        </section>
      ) : null}
      {!evolution && continueAction.error ? <Alert type="error" title={continueAction.error} /> : null}
      <footer className="task-plan-detail-actions">
        {!evolution ? taskActions : null}
        {sourceSafe ? (
          <Button size="small" onClick={() => void props.onOpenSource(sourceUrl)}>
            {zh ? '禅道原单' : 'Open in ZenTao'}
          </Button>
        ) : null}
        {props.onDelete ? (
          <Popconfirm
            title={zh ? '删除此本机任务？' : 'Delete this local task?'}
            description={zh ? '子任务保留为顶层任务。' : 'Child tasks are retained as top-level tasks.'}
            okText={zh ? '删除' : 'Delete'}
            cancelText={zh ? '取消' : 'Cancel'}
            okType="danger"
            onConfirm={props.onDelete}
            getPopupContainer={planDetailsPopupContainer}
          >
            <Button size="small" danger disabled={busy}>
              {zh ? '删除任务' : 'Delete task'}
            </Button>
          </Popconfirm>
        ) : null}
      </footer>
    </div>
  );
}
