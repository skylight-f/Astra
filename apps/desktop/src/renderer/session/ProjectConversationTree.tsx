import { ModalPortal } from '../ui/ModalPortal.js';
import { reportApplicationError } from '../ui/ApplicationErrorDialog.js';
import { CheckSquareIcon as CheckSquare } from '@phosphor-icons/react/dist/csr/CheckSquare';
import { SquareIcon as Square } from '@phosphor-icons/react/dist/csr/Square';
import { TrashIcon as Trash } from '@phosphor-icons/react/dist/csr/Trash';
import { GitBranchIcon as GitBranch } from '@phosphor-icons/react/dist/csr/GitBranch';
import { type AnimationEvent, Fragment, lazy, Suspense, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { ArchiveIcon as Archive } from '@phosphor-icons/react/dist/csr/Archive';
import { ChatCircleIcon as ChatCircle } from '@phosphor-icons/react/dist/csr/ChatCircle';
import { CheckCircleIcon as CheckCircle } from '@phosphor-icons/react/dist/csr/CheckCircle';
import { CircleNotchIcon as CircleNotch } from '@phosphor-icons/react/dist/csr/CircleNotch';
import { ClockIcon as Clock } from '@phosphor-icons/react/dist/csr/Clock';
import { EyeSlashIcon as EyeSlash } from '@phosphor-icons/react/dist/csr/EyeSlash';
import { FolderIcon as Folder } from '@phosphor-icons/react/dist/csr/Folder';
import { CaretDownIcon as CaretDown } from '@phosphor-icons/react/dist/csr/CaretDown';
import { CaretRightIcon as CaretRight } from '@phosphor-icons/react/dist/csr/CaretRight';
import { PauseCircleIcon as PauseCircle } from '@phosphor-icons/react/dist/csr/PauseCircle';
import { PencilSimpleIcon as PencilSimple } from '@phosphor-icons/react/dist/csr/PencilSimple';
import { PlusIcon as Plus } from '@phosphor-icons/react/dist/csr/Plus';
import { ShieldCheckIcon as ShieldCheck } from '@phosphor-icons/react/dist/csr/ShieldCheck';
import { WarningIcon as Warning } from '@phosphor-icons/react/dist/csr/Warning';
import { WarningCircleIcon as WarningCircle } from '@phosphor-icons/react/dist/csr/WarningCircle';
import type { NativeConversationChoice, NativeSessionState } from './sessionTypes.js';
import { hasUnfinishedConversationTurn } from './conversationQueuePresentation.js';
import { selectConversationQueueIssue } from './sessionSelectors.js';
import { parseModelRef, sidebarConversationGroupNameMaxLength, type SidebarConversationGroup } from '@astra/shared';
import type { SessionUiLanguage } from './ThreadItemView.js';
import {
  buildWorkItemContext,
  buildWorkItemConversationLayout,
  changeConversationSelection,
  conversationNavigationId,
  findConversationCustomGroup,
  flattenProjectConversations,
  type ConversationSelection,
  type FlattenedConversation,
  type WorkItemContext,
} from './conversationTreeProjection.js';
import { hasPendingAsyncQuestion } from './asyncQuestionState.js';
import { useListReorderMotion } from '../ui/useListReorderMotion.js';
import { useNewItemMotionIds } from '../ui/useNewItemMotion.js';
import type { TaskAgentRunStatus } from '../apiClient.js';
import { taskAgentRunStatusLabels } from '../task/TaskRunStatusChip.js';
import { beginConversationNavigationTrace } from '../performanceTraceContext.js';
import { ConversationContextMenu, ConversationGroupNameDialog, type ConversationContextMenuLanguage, type ConversationProjectOption } from './ConversationContextMenu.js';
import { VisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import { Button } from '../ui/Button.js';
import type { AppShellSettings } from '../features/settings/settingsContracts.js';
import { builtinModelProviderName, ModelProviderBadge, useModelProviderAppearances } from '../modelProviderAppearance.js';

const LazyConfirmPopconfirm = lazy(() => import('../ui/ConfirmPopconfirm.js').then((module) => ({ default: module.ConfirmPopconfirm })));

export interface ProjectConversationTaskGroup {
  taskId: string;
  taskCode: string;
  taskTitle: string;
  /** 事项类型（任务/需求/缺陷/优化），用于分组标题展示。 */
  taskType?: string;
  parentTaskId?: string | null;
  updatedAt?: string;
  conversations: NativeConversationChoice[];
}

export interface ProjectConversationGroup {
  projectId: string;
  projectName: string;
  conversations?: NativeConversationChoice[];
  tasks: ProjectConversationTaskGroup[];
}

export type ConversationTreeRuntimeState = 'connecting' | 'reconnecting' | 'paused' | 'queued' | 'ready' | 'streaming' | 'pending_approval' | 'pending_user_input' | 'error' | 'legacy_readonly';

export interface ProjectConversationTreeProps {
  groups: ProjectConversationGroup[];
  /** 全部项目分组：工作项分组与关联菜单跨项目解析工作项时使用。 */
  workItemGroups?: ProjectConversationGroup[];
  /** 同一个侧栏的所有树共享完整工作项索引。 */
  workItemContext?: WorkItemContext;
  selectedConversationId?: string | null;
  conversationStates?: Record<string, ConversationTreeRuntimeState>;
  onSelectConversation: (conversation: NativeConversationChoice) => void;
  /** 悬停和键盘焦点可提高目标会话的预取优先级。 */
  onPrepareConversation?: (conversationId: string) => void;
  onStartConversation?: (taskId: string) => void;
  /** 在指定工作项下新建会话。 */
  onStartWorkItemConversation?: (workItemId: string) => void;
  onBatchConversations?: (items: readonly NativeConversationChoice[], action: 'archive' | 'delete') => Promise<void>;
  onArchiveConversation?: (conversation: NativeConversationChoice) => Promise<void> | void;
  /** 重命名会话 */
  onRenameConversation?: (conversation: NativeConversationChoice, newTitle: string) => Promise<void> | void;
  /** 调整会话关联的工作项；null 表示移出关联。 */
  onAssignWorkItem?: (conversation: NativeConversationChoice, workItemId: string | null) => Promise<void> | void;
  /** 切换会话所属项目。 */
  onMoveConversationToProject?: (conversation: NativeConversationChoice, projectId: string) => Promise<void> | void;
  /** 当前项目的手动会话分组，按定义顺序展示在需求分组之前。 */
  customGroups?: readonly SidebarConversationGroup[];
  /** 新建手动分组；提供初始会话身份时同时归入。 */
  onCreateCustomGroup?: (name: string, initialConversationIds?: readonly string[]) => void;
  /** 重命名手动分组。 */
  onRenameCustomGroup?: (groupId: string, name: string) => void;
  /** 解散手动分组，组内会话保留。 */
  onDeleteCustomGroup?: (groupId: string) => void;
  /** 调整会话所属手动分组；null 表示移出分组。 */
  onAssignCustomGroup?: (conversation: NativeConversationChoice, groupId: string | null) => void;
  /** 可切换的业务项目列表。 */
  projects?: readonly ConversationProjectOption[];
  /** 彻底删除会话 */
  onDeleteConversation?: (conversation: NativeConversationChoice) => Promise<void> | void;
  language: SessionUiLanguage;
  appearance: AppShellSettings['appearance'];
  compactProjectLabel?: boolean;
  query?: string;
  showEmptyState?: boolean;
  emptyState?: ReactNode;
  /** 普通会话的展示数量，进行中的会话不占用此额度。 */
  visibleConversationCount?: number;
  onShowMore?: () => void;
}

/** 会话树标题、运行状态和快捷操作的界面文案。 */
const labels = {
  'zh-CN': {
    aria: '项目会话',
    empty: '暂无会话',
    newThread: '新建会话',
    selectTask: '选择任务',
    ready: '会话就绪',
    /** 工作区图标的提示与读屏文案。 */
    workspaceMode: { worktree: '工作树', direct: '项目目录' },
    connecting: '正在连接',
    reconnecting: '正在重连',
    paused: '会话已暂停，等待恢复',
    queued: '待发送',
    streaming: '正在响应',
    pending_approval: '等待批准',
    pending_user_input: '需要用户输入',
    error: '会话错误',
    legacy_readonly: '旧会话，只读',
    archive: '归档会话',
    archiveLegacyUnavailable: '旧版只读会话无法与 Codex 线程同步归档',
    archiving: '正在归档',
    deleting: '正在删除',
    showMore: '展开更多',
  },
  'en-US': {
    aria: 'Project conversations',
    empty: 'No conversations yet',
    newThread: 'New conversation',
    selectTask: 'Choose task',
    ready: 'Thread ready',
    /** 工作区图标的提示与读屏文案。 */
    workspaceMode: { worktree: 'Worktree', direct: 'Project folder' },
    connecting: 'Connecting',
    reconnecting: 'Reconnecting',
    paused: 'Conversation paused, waiting to resume',
    queued: 'Queued',
    streaming: 'Responding',
    pending_approval: 'Approval required',
    pending_user_input: 'User input required',
    error: 'Thread error',
    legacy_readonly: 'Legacy, read-only',
    archive: 'Archive conversation',
    archiveLegacyUnavailable: 'Legacy read-only conversations cannot be archived together with their Codex thread',
    archiving: 'Archiving',
    deleting: 'Deleting',
    showMore: 'Show more',
  },
} as const;

/** 日期分栏文案；只作浏览锚点，不改变会话的排序方式。 */
const dateGroupLabels = {
  'zh-CN': { today: '今天', yesterday: '昨天', previous7: '近 7 天', previous30: '近 30 天', earlier: '更早' },
  'en-US': { today: 'Today', yesterday: 'Yesterday', previous7: 'Previous 7 days', previous30: 'Previous 30 days', earlier: 'Earlier' },
} as const;

type ConversationDateGroupKey = keyof (typeof dateGroupLabels)['zh-CN'];

/** 与列表排序共用 workStartedAt ?? createdAt，按本地自然日边界把会话归入日期分栏。 */
function conversationDateGroupKey(conversation: Pick<NativeConversationChoice, 'workStartedAt' | 'createdAt'>, now: Date): ConversationDateGroupKey {
  const time = Date.parse(conversation.workStartedAt ?? conversation.createdAt);
  if (!Number.isFinite(time)) return 'earlier';
  const dayMs = 24 * 60 * 60 * 1000;
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (time >= startOfToday) return 'today';
  if (time >= startOfToday - dayMs) return 'yesterday';
  if (time >= startOfToday - 7 * dayMs) return 'previous7';
  if (time >= startOfToday - 30 * dayMs) return 'previous30';
  return 'earlier';
}

/** 按会话更新时间平铺项目内容，键盘导航只包含当前可见项。 */
export function ProjectConversationTree(props: ProjectConversationTreeProps) {
  const copy = labels[props.language];
  const providerAppearances = useModelProviderAppearances();
  /** 行末共用位置只显示当前动作的进度。 */
  const [pendingRowAction, setPendingRowAction] = useState<{ conversationId: string; label: string } | null>(null);
  /** 失败提示归属于触发操作的会话行。 */
  const [rowActionError, setRowActionError] = useState<{ conversationId: string; error: unknown } | null>(null);
  /** 工作项分组可折叠，默认展开以直接看到分组下的会话。 */
  const [collapsedRequirements, setCollapsedRequirements] = useState<ReadonlySet<string>>(new Set());
  /** 在绘制禁用态之前也阻止重复点击。 */
  const rowActionRequestRef = useRef(false);
  /** 右键菜单状态 */
  const [contextMenuState, setContextMenuState] = useState<{
    conversation: NativeConversationChoice;
    position: { x: number; y: number };
  } | null>(null);
  const normalizedQuery = props.query?.trim().toLocaleLowerCase() ?? '';
  /** 全目录排序只由原始项目数据与语言决定；搜索、选中或运行态刷新复用结果。 */
  const flattenedAllGroups = useMemo(() => props.groups.map((project) => ({ project, conversations: flattenProjectConversations(project, '', props.language) })), [props.groups, props.language]);
  /** 搜索模式不限制数量，运行图标刷新无需重做完整可见分组。 */
  const statesForLimit = normalizedQuery || props.visibleConversationCount === undefined ? undefined : props.conversationStates;
  /** 搜索命中全部展示；数量限制只折叠普通会话，进行中的会话始终保留。 */
  const flattenedGroups = useMemo(
    () =>
      flattenedAllGroups.map(({ project, conversations: all }) => {
        const conversations = normalizedQuery ? all.filter((entry) => entry.displayTitle.toLocaleLowerCase().includes(normalizedQuery)) : all;
        let ordinaryConversationCount = 0;
        return {
          project,
          conversations,
          visibleConversations:
            normalizedQuery || props.visibleConversationCount === undefined
              ? conversations
              : conversations.filter(({ conversation }) => {
                  const runStatus = taskRunStatusFromConversationTreeState(resolveConversationTreeRuntimeState(conversation, statesForLimit));
                  if (runStatus === 'running' || runStatus === 'connecting' || runStatus === 'reconnecting') return true;
                  return ordinaryConversationCount++ < Math.max(0, props.visibleConversationCount!);
                }),
        };
      }),
    [flattenedAllGroups, normalizedQuery, props.visibleConversationCount, statesForLimit],
  );
  const workItemGroups = props.workItemGroups?.length ? props.workItemGroups : props.groups;
  const workItemContext = useMemo(() => props.workItemContext ?? buildWorkItemContext(workItemGroups), [props.workItemContext, workItemGroups]);
  /** 手动分组与需求分组同样只在浏览态展示；已归入分组的会话从需求分组和平铺列表中移出，避免重复显示。 */
  const customLayouts = useMemo(() => {
    const groups = props.customGroups;
    if (!groups?.length || !props.compactProjectLabel || normalizedQuery) return null;
    return new Map(
      flattenedGroups.map(({ project, visibleConversations }) => {
        const claimed = new Set<string>();
        const items = groups
          .filter((group) => group.projectId === project.projectId)
          .map((group) => {
            const conversations = visibleConversations.filter((entry) => {
              const id = conversationNavigationId(entry.conversation);
              if (claimed.has(id)) return false;
              if (group.conversationIds.includes(id) || group.conversationIds.includes(entry.conversation.id)) {
                claimed.add(id);
                return true;
              }
              return false;
            });
            return { group, conversations };
          });
        return [project.projectId, { groups: items, remaining: visibleConversations.filter((entry) => !claimed.has(conversationNavigationId(entry.conversation))) }] as const;
      }),
    );
  }, [props.customGroups, props.compactProjectLabel, normalizedQuery, flattenedGroups]);
  const workItemLayouts = useMemo(
    () =>
      props.compactProjectLabel && !normalizedQuery
        ? new Map(flattenedGroups.map(({ project, visibleConversations }) => [project.projectId, buildWorkItemConversationLayout(customLayouts?.get(project.projectId)?.remaining ?? visibleConversations, workItemContext.workItems)]))
        : null,
    [flattenedGroups, customLayouts, workItemContext, props.compactProjectLabel, normalizedQuery],
  );
  /** 工作项与手动分组会把时间不连续的会话排在一起，范围选择和焦点都按展开后的行序计算。 */
  const visibleConversations = useMemo(
    () =>
      flattenedGroups.flatMap(({ project, visibleConversations }) => {
        const custom = customLayouts?.get(project.projectId);
        const customEntries = custom ? custom.groups.flatMap(({ group, conversations }) => (collapsedRequirements.has(`custom:${group.id}`) ? [] : conversations)) : [];
        const layout = workItemLayouts?.get(project.projectId);
        const remaining = layout
          ? layout.flatMap((item) => {
              if (item.kind === 'conversation') return [item.entry];
              return collapsedRequirements.has(item.group.id) ? [] : item.group.conversations;
            })
          : (custom?.remaining ?? visibleConversations);
        return [...customEntries, ...remaining];
      }),
    [flattenedGroups, customLayouts, workItemLayouts, collapsedRequirements],
  );
  const conversationIds = useMemo(() => visibleConversations.map((entry) => conversationNavigationId(entry.conversation)), [visibleConversations]);
  /** 仅在可见成员或顺序变化时平移原有行，状态图标刷新不重启动效。 */
  const conversationListRef = useListReorderMotion<HTMLElement>(JSON.stringify(conversationIds));
  const allConversationIds = useMemo(() => flattenedAllGroups.flatMap((group) => group.conversations.map((entry) => conversationNavigationId(entry.conversation))), [flattenedAllGroups]);
  const enteringConversationIds = useNewItemMotionIds(allConversationIds);
  const fallbackTabStopId = props.selectedConversationId && conversationIds.includes(props.selectedConversationId) ? null : (conversationIds[0] ?? null);

  const zh = props.language === 'zh-CN';
  const [selection, setSelection] = useState<ConversationSelection | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const selectable = useMemo(() => visibleConversations.map(({ conversation }) => conversation).filter((item) => !item.taskPushCreating && !item.archived), [visibleConversations]);
  const selectableIds = useMemo(() => new Set(selectable.map(conversationNavigationId)), [selectable]);
  const selected = useMemo(() => (selection ? selectable.filter((item) => selection.ids.has(conversationNavigationId(item))) : []), [selection, selectable]);
  const allSelected = selected.length > 0 && selected.length === selectable.length;
  const canArchive = selected.length > 0 && selected.every((item) => resolveConversationTreeRuntimeState(item, props.conversationStates) !== 'legacy_readonly');
  const deleteTitle = zh ? `删除选中的 ${selected.length} 个会话？` : `Delete ${selected.length} selected conversations?`;

  // 筛选或实时更新移除的行不保留勾选，防止重新出现后被误删。
  useEffect(() => {
    if (!selection || batchBusy) return;
    if (!selectable.length || (selection.ids.size && !selected.length)) setSelection(null);
    else if (selected.length !== selection.ids.size || (selection.anchorId && !selectableIds.has(selection.anchorId))) {
      const ids = new Set(selected.map(conversationNavigationId));
      setSelection({ ids, anchorId: selection.anchorId && ids.has(selection.anchorId) ? selection.anchorId : undefined });
    } else return;
    setConfirmDelete(false);
  }, [selection, batchBusy, selectable.length, selectableIds, selected]);

  function toggleAll() {
    setSelection({ ids: allSelected ? new Set() : selectableIds });
  }

  function selectRow(id: string, extend: boolean, fromId = props.selectedConversationId) {
    if (!props.onBatchConversations || rowActionRequestRef.current || confirmDelete) return;
    setSelection((current) => changeConversationSelection(current, selectableIds, id, extend, fromId));
  }

  function handleListKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (selection && !batchBusy && !confirmDelete) {
      if (event.key === 'Escape') {
        event.stopPropagation();
        event.preventDefault();
        setSelection(null);
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
        event.stopPropagation();
        event.preventDefault();
        if (!allSelected) toggleAll();
        return;
      }
    }
    const extend = event.shiftKey && !event.altKey && props.onBatchConversations && !batchBusy && !confirmDelete;
    const move = handleTreeKeyDown(event, extend ? selectableIds : undefined);
    if (extend && move) selectRow(move.to, true, move.from);
  }

  async function submitBatch(action: 'archive' | 'delete') {
    if (!props.onBatchConversations || rowActionRequestRef.current || !selected.length) return;
    rowActionRequestRef.current = true;
    setConfirmDelete(false);
    setBatchBusy(true);
    try {
      await props.onBatchConversations(selected, action);
    } catch (error) {
      const title = action === 'delete' ? (zh ? '批量删除结果' : 'Batch deletion results') : zh ? '批量归档结果' : 'Batch archive results';
      reportApplicationError(error, { language: zh ? 'zh-CN' : 'en', ...(error instanceof AggregateError ? { title } : {}) });
    } finally {
      rowActionRequestRef.current = false;
      setBatchBusy(false);
    }
  }

  /** 归档和完成任务共用行内进度与错误反馈。 */
  async function runRowAction(conversationId: string, label: string, run: () => Promise<void> | void): Promise<void> {
    if (rowActionRequestRef.current) return;
    rowActionRequestRef.current = true;
    setPendingRowAction({ conversationId, label });
    setRowActionError(null);
    try {
      await run();
    } catch (error) {
      setRowActionError({ conversationId, error });
    } finally {
      rowActionRequestRef.current = false;
      setPendingRowAction(null);
    }
  }

  /** 右键菜单与行末归档按钮调用同一个会话操作。 */
  function archiveConversation(conversation: NativeConversationChoice): Promise<void> | undefined {
    /** 客户端就绪后才有持久化归档入口。 */
    const archive = props.onArchiveConversation;
    if (archive) return runRowAction(conversation.id, copy.archiving, () => archive(conversation));
  }

  /** 彻底删除会话与归档共用行内进度与错误反馈。 */
  function deleteConversation(conversation: NativeConversationChoice): Promise<void> | undefined {
    const remove = props.onDeleteConversation;
    if (remove) return runRowAction(conversation.id, copy.deleting, () => remove(conversation));
  }

  /** 右键菜单处理 */
  function handleContextMenu(event: ReactMouseEvent<HTMLButtonElement>, conversation: NativeConversationChoice): void {
    event.preventDefault();
    event.stopPropagation();
    if (selection || conversation.taskPushCreating) return;
    event.currentTarget.focus({ preventScroll: true });
    /** 菜单放在当前行右侧，和项目菜单保持相同间隙。 */
    const rect = event.currentTarget.getBoundingClientRect();
    setContextMenuState({
      conversation,
      position: { x: rect.right + 6, y: rect.top },
    });
  }

  function handleCloseContextMenu(): void {
    setContextMenuState(null);
  }

  /** 分组重命名弹窗状态。 */
  const [renameGroupTarget, setRenameGroupTarget] = useState<SidebarConversationGroup | undefined>();
  const [renameGroupDraft, setRenameGroupDraft] = useState('');
  /** 从右键菜单「新建分组并归入」打开的命名弹窗。 */
  const [newGroupConversation, setNewGroupConversation] = useState<NativeConversationChoice | null>(null);
  const [newGroupName, setNewGroupName] = useState('');

  function openRenameGroupDialog(group: SidebarConversationGroup): void {
    setRenameGroupTarget(group);
    setRenameGroupDraft(group.name);
  }

  function submitRenameGroup(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const name = renameGroupDraft.trim().slice(0, sidebarConversationGroupNameMaxLength);
    if (!name || !renameGroupTarget) return;
    if (name !== renameGroupTarget.name) props.onRenameCustomGroup?.(renameGroupTarget.id, name);
    setRenameGroupTarget(undefined);
    setRenameGroupDraft('');
  }

  /** 创建分组并可选同时归入触发右键菜单的会话。 */
  function submitNewGroup(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const name = newGroupName.trim().slice(0, sidebarConversationGroupNameMaxLength);
    if (!name) return;
    props.onCreateCustomGroup?.(name, newGroupConversation ? [conversationNavigationId(newGroupConversation)] : undefined);
    setNewGroupConversation(null);
    setNewGroupName('');
  }

  /** 渲染平铺会话及其运行状态和快捷入口；浏览态按最近活动日期插入分栏标题。 */
  function renderConversationItems(conversations: FlattenedConversation[], options?: { showDateGroups?: boolean; preferConversationTitle?: boolean }) {
    const now = new Date();
    let lastDateGroup: ConversationDateGroupKey | null = null;
    const showDateGroups = options?.showDateGroups !== false;
    return conversations.map(({ conversation, displayTitle: taskDisplayTitle }) => {
      const navigationId = conversationNavigationId(conversation);
      /** 工作项分组内优先显示会话自己的标题，工作项标题只作空标题回退。 */
      const displayTitle = options?.preferConversationTitle ? conversation.title.trim() || taskDisplayTitle : taskDisplayTitle;
      /** 搜索命中列表保持平铺，只在实际浏览时提示日期归属。 */
      const dateGroup = normalizedQuery || !showDateGroups ? null : conversationDateGroupKey(conversation, now);
      /** 同一分栏只在首个会话前显示标题，数量限制截断后也按可见行重新计算。 */
      const dateGroupHeader = dateGroup && dateGroup !== lastDateGroup ? dateGroup : null;
      lastDateGroup = dateGroup ?? lastDateGroup;
      const current = navigationId === props.selectedConversationId;
      const canSelect = selectableIds.has(navigationId);
      /** 历史缓存缺少展示身份时，仍可使用已有的持久型号。 */
      const model = conversation.displayModel ?? conversation.model;
      const legacyRef = !conversation.displayModel && !model?.sourceId ? parseModelRef(model?.id ?? conversation.providerModel ?? '') : null;
      const sourceId = model?.sourceId ?? legacyRef?.sourceId ?? (builtinModelProviderName(conversation.agent?.kind ?? conversation.providerId) ? (conversation.agent?.kind ?? conversation.providerId) : null);
      const modelId = legacyRef?.modelId ?? model?.id ?? conversation.providerModel;
      const sourceName = providerAppearances.get(sourceId ?? '')?.name ?? builtinModelProviderName(sourceId);
      const modelTooltip = [sourceName, modelId].filter(Boolean).join(' / ');
      /** 工作区类型未取得时先保留图标位置，避免把工作树暂时显示为目录。 */
      const workspaceMode = conversation.workspaceId || conversation.environmentId ? 'worktree' : conversation.workspaceMode;
      const workspaceLabel = workspaceMode ? copy.workspaceMode[workspaceMode] : undefined;
      /** 与运行状态筛选和数量限制共用实时状态，缺失时回退到目录快照。 */
      const runtimeState = resolveConversationTreeRuntimeState(conversation, props.conversationStates);
      /** 行末快捷操作只针对会话自身，任务归属不触发生命周期操作。 */
      const showAction = !selection && runtimeState === 'ready' && !conversation.archived && !conversation.readOnly && !conversation.taskPushCreating && Boolean(props.onArchiveConversation);
      const pendingLabel = pendingRowAction?.conversationId === conversation.id ? pendingRowAction.label : undefined;
      const actionLabel = pendingLabel ?? copy.archive;
      /** 只给尚未打开的持久会话安排后台读取。 */
      const prepareConversation = () => {
        if (!selection && !current && conversation.transportKind === 'codex_native' && !conversation.taskPushCreating) props.onPrepareConversation?.(conversation.id);
      };
      return (
        <Fragment key={navigationId}>
          {dateGroupHeader ? <li className="session-conversation-date-group">{dateGroupLabels[props.language][dateGroupHeader]}</li> : null}
          <li className="session-conversation-tree-item" data-list-motion-id={navigationId} data-motion-surface="list-item" data-motion-state={enteringConversationIds.has(navigationId) ? 'entering' : undefined}>
            <Button
              data-busy-behavior="background"
              unstyled
              type="button"
              className={`session-conversation-tree-row${current ? ' is-current' : ''}`}
              aria-current={current ? 'page' : undefined}
              aria-pressed={selection?.ids.has(navigationId)}
              aria-haspopup={selection || conversation.taskPushCreating ? undefined : 'menu'}
              aria-expanded={contextMenuState?.conversation.id === conversation.id}
              aria-busy={Boolean(pendingLabel)}
              disabled={Boolean(pendingLabel || batchBusy || (selection && !canSelect))}
              tabIndex={current || navigationId === fallbackTabStopId ? 0 : -1}
              data-conversation-tree-item={navigationId}
              data-conversation-runtime-state={runtimeState}
              data-icon-tooltip={modelTooltip ? `${displayTitle} · ${modelTooltip}` : displayTitle}
              data-icon-tooltip-provider={Boolean(modelTooltip) || undefined}
              onPointerEnter={prepareConversation}
              onFocus={prepareConversation}
              onClick={(event) => {
                if (selection || (props.onBatchConversations && (event.shiftKey || event.metaKey || event.ctrlKey))) {
                  selectRow(navigationId, event.shiftKey);
                  return;
                }
                if (!current && conversation.transportKind === 'codex_native' && !conversation.taskPushCreating) {
                  beginConversationNavigationTrace(conversation.projectId, conversation.id);
                }
                return props.onSelectConversation(conversation);
              }}
              onContextMenu={(event) => handleContextMenu(event, conversation)}
              onKeyDown={(event) => {
                // 菜单键与 Shift+F10 提供右键操作的键盘入口。
                if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
                if (selection || conversation.taskPushCreating) return;
                event.preventDefault();
                event.stopPropagation();
                /** 键盘与右键在同一位置打开，窗口边界由共用菜单处理。 */
                const rect = event.currentTarget.getBoundingClientRect();
                setContextMenuState({ conversation, position: { x: rect.right + 6, y: rect.top } });
              }}
            >
              {selection ? (
                selection.ids.has(navigationId) ? (
                  <CheckSquare size={16} weight="fill" aria-hidden="true" />
                ) : (
                  <Square size={16} aria-hidden="true" />
                )
              ) : (
                <ModelProviderBadge sourceId={sourceId} sourceName={sourceName} model={modelId} />
              )}
              <span
                className="session-conversation-workspace-icon"
                data-workspace-mode={workspaceMode ?? undefined}
                role={workspaceLabel ? 'img' : undefined}
                aria-label={workspaceLabel}
                data-icon-tooltip={workspaceLabel ? [workspaceLabel, conversation.executionPath].filter(Boolean).join(' · ') : undefined}
              >
                {workspaceMode === 'worktree' ? <GitBranch aria-hidden="true" /> : workspaceMode === 'direct' ? <Folder aria-hidden="true" /> : null}
              </span>
              <span className="session-conversation-title" data-icon-tooltip={displayTitle}>
                {displayTitle}
              </span>
              {!pendingLabel ? <ConversationRowState conversation={conversation} runtimeState={runtimeState} language={props.language} /> : !showAction ? <ConversationStatusIcon status="running" label={pendingLabel} /> : null}
            </Button>
            {showAction ? (
              <Button
                unstyled
                type="button"
                className="session-conversation-row-action"
                aria-label={`${actionLabel} · ${displayTitle}`}
                aria-busy={Boolean(pendingLabel)}
                aria-disabled={Boolean(pendingRowAction) || undefined}
                data-icon-tooltip={actionLabel}
                onContextMenu={(event) => handleContextMenu(event, conversation)}
                onClick={() => {
                  void archiveConversation(conversation);
                }}
              >
                {pendingLabel ? <ConversationStatusIcon status="running" label={pendingLabel} /> : <Archive aria-hidden="true" />}
              </Button>
            ) : null}
            {rowActionError?.conversationId === conversation.id ? (
              <span className="session-conversation-row-error" role="alert">
                <VisibleApplicationError error={rowActionError.error} language={props.language === 'zh-CN' ? 'zh-CN' : 'en'} />
              </span>
            ) : null}
          </li>
        </Fragment>
      );
    });
  }

  const contextMenuWorkItemId = contextMenuState ? contextMenuState.conversation.workItemId : null;
  /** 右键菜单只列出当前会话所属项目的手动分组。 */
  const contextMenuCustomGroups = contextMenuState ? (props.customGroups ?? []).filter((group) => group.projectId === contextMenuState.conversation.projectId) : [];
  const contextMenuCustomGroup = contextMenuState ? findConversationCustomGroup(contextMenuCustomGroups, contextMenuState.conversation) : undefined;

  return (
    <>
      <nav ref={conversationListRef} className="session-project-conversation-tree" aria-label={copy.aria} onKeyDown={handleListKeyDown}>
        {selection && (
          <div className="conversation-batch-bar" aria-busy={batchBusy}>
            <Button unstyled type="button" disabled={batchBusy} onClick={toggleAll}>
              {allSelected ? (zh ? '取消全选' : 'Clear') : zh ? '全选' : 'All'}
            </Button>
            <span aria-live="polite">{batchBusy ? (zh ? `处理中 · 剩余 ${selected.length}` : `${selected.length} left`) : zh ? `已选 ${selected.length}` : `${selected.length} selected`}</span>
            <Button unstyled type="button" aria-label={copy.archive} data-icon-tooltip={copy.archive} disabled={!canArchive || batchBusy} onClick={() => submitBatch('archive')}>
              <Archive size={16} />
            </Button>
            <Button unstyled type="button" aria-label={deleteTitle} data-icon-tooltip={zh ? '删除' : 'Delete'} disabled={!selected.length || batchBusy} onClick={() => setConfirmDelete(true)}>
              <Trash size={16} />
            </Button>
            <Button unstyled type="button" disabled={batchBusy} onClick={() => setSelection(null)}>
              {zh ? '取消' : 'Cancel'}
            </Button>
          </div>
        )}
        {flattenedGroups.map(({ project, conversations, visibleConversations }) => {
          /** 手动分组优先展示；其余会话沿用需求分组与时间混排。 */
          const custom = customLayouts?.get(project.projectId);
          const remainingConversations = custom?.remaining ?? visibleConversations;
          const workItemLayout = workItemLayouts?.get(project.projectId) ?? null;
          return (
            <section className="session-conversation-project-group" key={project.projectId} aria-label={project.projectName}>
              {!props.compactProjectLabel && props.onStartConversation ? <ProjectConversationHeader project={project} language={props.language} onStartConversation={props.onStartConversation} /> : null}
              {custom && custom.groups.length > 0 ? (
                <ul className="session-conversation-project-items session-requirement-groups session-custom-groups">
                  {custom.groups.map(({ group, conversations: groupConversations }) => {
                    const collapsedKey = `custom:${group.id}`;
                    const collapsed = collapsedRequirements.has(collapsedKey);
                    const toggleLabel = collapsed ? (zh ? `展开分组：${group.name}` : `Expand group: ${group.name}`) : zh ? `折叠分组：${group.name}` : `Collapse group: ${group.name}`;
                    return (
                      <li key={group.id} className="session-requirement-group" data-custom-group="true">
                        <div className="session-requirement-group-header">
                          <Button
                            unstyled
                            type="button"
                            className="session-requirement-toggle"
                            aria-expanded={!collapsed}
                            aria-label={toggleLabel}
                            onClick={() =>
                              setCollapsedRequirements((current) => {
                                const next = new Set(current);
                                if (!next.delete(collapsedKey)) next.add(collapsedKey);
                                return next;
                              })
                            }
                          >
                            {collapsed ? <CaretRight aria-hidden="true" /> : <CaretDown aria-hidden="true" />}
                            <span className="session-requirement-kind" data-kind="custom">
                              {zh ? '分组' : 'Group'}
                            </span>
                            <span className="session-requirement-title" data-icon-tooltip={group.name}>
                              {group.name}
                            </span>
                            <span className="session-requirement-count">{groupConversations.length}</span>
                          </Button>
                          {props.onRenameCustomGroup ? (
                            <Button
                              unstyled
                              type="button"
                              className="session-requirement-new"
                              aria-label={zh ? `重命名分组：${group.name}` : `Rename group: ${group.name}`}
                              data-icon-tooltip={zh ? '重命名分组' : 'Rename group'}
                              onClick={() => openRenameGroupDialog(group)}
                            >
                              <PencilSimple aria-hidden="true" />
                            </Button>
                          ) : null}
                          {props.onDeleteCustomGroup ? (
                            <Suspense fallback={null}>
                              <LazyConfirmPopconfirm
                                title={zh ? `删除分组“${group.name}”？` : `Delete group “${group.name}”?`}
                                description={zh ? '仅解散该分组，组内会话会恢复按需求或时间显示，不会被删除。' : 'Only the group is removed; its conversations remain and return to the regular list.'}
                                okText={zh ? '删除分组' : 'Delete group'}
                                cancelText={zh ? '取消' : 'Cancel'}
                                onConfirm={() => props.onDeleteCustomGroup?.(group.id)}
                              >
                                <Button unstyled type="button" className="session-requirement-new" aria-label={zh ? `删除分组：${group.name}` : `Delete group: ${group.name}`} data-icon-tooltip={zh ? '删除分组' : 'Delete group'}>
                                  <Trash aria-hidden="true" />
                                </Button>
                              </LazyConfirmPopconfirm>
                            </Suspense>
                          ) : null}
                        </div>
                        {!collapsed ? <ul className="session-requirement-conversations">{renderConversationItems(groupConversations, { showDateGroups: false, preferConversationTitle: true })}</ul> : null}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
              {workItemLayout && workItemLayout.length > 0 ? (
                <ul className="session-conversation-project-items session-requirement-groups">
                  {workItemLayout.map((item) => {
                    if (item.kind === 'conversation') {
                      return renderConversationItems([item.entry], { showDateGroups: false, preferConversationTitle: true });
                    }
                    const group = item.group;
                    const collapsed = collapsedRequirements.has(group.id);
                    const groupConversations = group.conversations;
                    const toggleLabel = collapsed
                      ? props.language === 'zh-CN'
                        ? `展开工作项：${group.title}`
                        : `Expand work item: ${group.title}`
                      : props.language === 'zh-CN'
                        ? `折叠工作项：${group.title}`
                        : `Collapse work item: ${group.title}`;
                    return (
                      <li key={group.id} className="session-requirement-group">
                        <div className="session-requirement-group-header">
                          <Button
                            unstyled
                            type="button"
                            className="session-requirement-toggle"
                            aria-expanded={!collapsed}
                            aria-label={toggleLabel}
                            onClick={() =>
                              setCollapsedRequirements((current) => {
                                const next = new Set(current);
                                if (!next.delete(group.id)) next.add(group.id);
                                return next;
                              })
                            }
                          >
                            {collapsed ? <CaretRight aria-hidden="true" /> : <CaretDown aria-hidden="true" />}
                            <span className="session-requirement-kind" data-kind={group.kind}>
                              {workItemKindLabel(group.kind, props.language)}
                            </span>
                            <span className="session-requirement-title" data-icon-tooltip={group.title}>
                              {group.title}
                            </span>
                            <span className="session-requirement-count">{groupConversations.length}</span>
                          </Button>
                          {props.onStartWorkItemConversation ? (
                            <Button
                              unstyled
                              type="button"
                              className="session-requirement-new"
                              aria-label={props.language === 'zh-CN' ? `在工作项下新建会话：${group.title}` : `Start conversation for work item: ${group.title}`}
                              data-icon-tooltip={props.language === 'zh-CN' ? '在工作项下新建会话' : 'New conversation for work item'}
                              onClick={() => props.onStartWorkItemConversation?.(group.id)}
                            >
                              <Plus aria-hidden="true" />
                            </Button>
                          ) : null}
                        </div>
                        {!collapsed ? <ul className="session-requirement-conversations">{renderConversationItems(groupConversations, { showDateGroups: false, preferConversationTitle: true })}</ul> : null}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <ul className="session-conversation-project-items">{renderConversationItems(remainingConversations)}</ul>
              )}
              {remainingConversations.length === 0 && !custom?.groups.length && props.showEmptyState !== false ? <p className="session-conversation-project-empty">{props.emptyState ?? copy.empty}</p> : null}
              {!normalizedQuery && props.onShowMore && remainingConversations.length < conversations.length ? (
                <Button unstyled type="button" className="session-conversation-show-more" onClick={props.onShowMore}>
                  {copy.showMore}
                </Button>
              ) : null}
            </section>
          );
        })}
      </nav>
      {confirmDelete && selection && (
        <ModalPortal rootClassName="conversation-rename-dialog-portal-root" backdropClassName="conversation-rename-dialog-backdrop" onDismiss={() => setConfirmDelete(false)} role="alertdialog" aria-label={deleteTitle}>
          <div className="conversation-rename-dialog astra-solid-form-surface">
            <header className="conversation-rename-dialog-header">
              <strong>{deleteTitle}</strong>
            </header>
            <div className="conversation-rename-dialog-body">
              <p>
                {zh
                  ? '这些会话及 Astra 保存的本地内容（附件、图片、工具结果、Skill 快照与变更记录）将被永久删除，无法恢复。源目录文件和用量记录会保留。关联的 Codex 线程会归档，仍可在 Codex 中恢复。'
                  : 'These conversations and their local Astra data (attachments, images, tool results, skill snapshots and change records) will be permanently deleted. Source project files and usage records are kept. Linked Codex threads are archived and can be restored in Codex.'}
              </p>
            </div>
            <footer className="conversation-rename-dialog-footer">
              <Button variant="secondary" onClick={() => setConfirmDelete(false)}>
                {zh ? '取消' : 'Cancel'}
              </Button>
              <Button variant="danger" onClick={() => submitBatch('delete')}>
                {zh ? '确认删除' : 'Delete'}
              </Button>
            </footer>
          </div>
        </ModalPortal>
      )}
      {/* 右键菜单 */}
      <ConversationContextMenu
        conversation={contextMenuState?.conversation ?? ({} as NativeConversationChoice)}
        open={contextMenuState !== null}
        position={contextMenuState?.position ?? { x: 0, y: 0 }}
        onClose={handleCloseContextMenu}
        language={props.language as ConversationContextMenuLanguage}
        onBatch={props.onBatchConversations && contextMenuState && !pendingRowAction && !contextMenuState.conversation.archived ? () => selectRow(conversationNavigationId(contextMenuState.conversation), false) : undefined}
        onArchive={props.onArchiveConversation && contextMenuState && resolveConversationTreeRuntimeState(contextMenuState.conversation, props.conversationStates) !== 'legacy_readonly' ? archiveConversation : undefined}
        onRename={props.onRenameConversation}
        onDelete={props.onDeleteConversation ? deleteConversation : undefined}
        onAssignWorkItem={props.onAssignWorkItem}
        workItems={workItemContext.options}
        currentWorkItemId={contextMenuWorkItemId}
        customGroups={contextMenuCustomGroups}
        currentCustomGroupId={contextMenuCustomGroup?.id ?? null}
        onAssignCustomGroup={props.onAssignCustomGroup}
        onCreateCustomGroupWithConversation={props.onCreateCustomGroup ? (conversation, name) => props.onCreateCustomGroup?.(name, [conversationNavigationId(conversation)]) : undefined}
        onMoveConversationToProject={props.onMoveConversationToProject}
        projects={props.projects}
      />
      {renameGroupTarget && (
        <ConversationGroupNameDialog
          title={zh ? '重命名分组' : 'Rename group'}
          label={zh ? '分组名称' : 'Group name'}
          placeholder={zh ? '输入分组名称' : 'Enter group name'}
          cancelLabel={zh ? '取消' : 'Cancel'}
          submitLabel={zh ? '保存' : 'Save'}
          name={renameGroupDraft}
          onNameChange={setRenameGroupDraft}
          onClose={() => {
            setRenameGroupTarget(undefined);
            setRenameGroupDraft('');
          }}
          onSubmit={submitRenameGroup}
        />
      )}
      {newGroupConversation && (
        <ConversationGroupNameDialog
          title={zh ? '新建会话分组' : 'New conversation group'}
          label={zh ? '分组名称' : 'Group name'}
          placeholder={zh ? '输入分组名称' : 'Enter group name'}
          cancelLabel={zh ? '取消' : 'Cancel'}
          submitLabel={zh ? '保存' : 'Save'}
          name={newGroupName}
          onNameChange={setNewGroupName}
          onClose={() => {
            setNewGroupConversation(null);
            setNewGroupName('');
          }}
          onSubmit={submitNewGroup}
        />
      )}
    </>
  );
}

/** 工作项类型缩写：任务/需求/缺陷/优化。 */
function workItemKindLabel(kind: string, language: SessionUiLanguage): string {
  if (language === 'zh-CN') {
    if (kind === 'requirement') return '需求';
    if (kind === 'defect') return '缺陷';
    if (kind === 'optimization') return '优化';
    return '任务';
  }
  if (kind === 'requirement') return 'Req';
  if (kind === 'defect') return 'Bug';
  if (kind === 'optimization') return 'Opt';
  return 'Task';
}

function ProjectConversationHeader(props: { project: ProjectConversationGroup; language: SessionUiLanguage; onStartConversation: (taskId: string) => void }) {
  const copy = labels[props.language];
  const [menuOpen, setMenuOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!menuOpen) return;
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutsidePointer);
    return () => document.removeEventListener('pointerdown', closeOnOutsidePointer);
  }, [menuOpen]);

  function openMenu(): void {
    setMenuOpen(true);
    window.requestAnimationFrame(() => itemRefs.current[0]?.focus());
  }

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      setMenuOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = itemRefs.current.filter((item): item is HTMLButtonElement => Boolean(item));
    if (items.length === 0) return;
    event.preventDefault();
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Home') items[0]?.focus();
    else if (event.key === 'End') items.at(-1)?.focus();
    else {
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      items[(current + delta + items.length) % items.length]?.focus();
    }
  }

  return (
    <header className="session-conversation-project-header">
      <span className="session-conversation-project-label">
        <Folder aria-hidden="true" />
        <strong>{props.project.projectName}</strong>
      </span>
      <div ref={rootRef} className="session-conversation-create-control">
        <Button
          unstyled
          ref={triggerRef}
          type="button"
          aria-label={`${copy.newThread}: ${props.project.projectName}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          disabled={props.project.tasks.length === 0}
          onClick={() => (menuOpen ? setMenuOpen(false) : openMenu())}
        >
          <Plus aria-hidden="true" />
        </Button>
        <div className="session-conversation-task-menu" role="menu" inert={!menuOpen} aria-hidden={!menuOpen} aria-label={copy.selectTask} hidden={!menuOpen} onKeyDown={handleMenuKeyDown}>
          {props.project.tasks.map((task, index) => (
            <Button
              unstyled
              key={task.taskId}
              ref={(element) => {
                itemRefs.current[index] = element;
              }}
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                return props.onStartConversation(task.taskId);
              }}
            >
              <strong>{task.taskCode}</strong>
              <span>{task.taskTitle}</span>
            </Button>
          ))}
        </div>
      </div>
    </header>
  );
}

function ConversationRowState(props: { conversation: NativeConversationChoice; runtimeState: ConversationTreeRuntimeState; language: SessionUiLanguage }) {
  const presentation = conversationStatusPresentation(props.conversation, props.runtimeState, props.language);
  return presentation ? <ConversationStatusIcon {...presentation} /> : null;
}

/** 会话行和项目汇总使用相同的运行态、未读提示及文案。 */
function conversationStatusPresentation(conversation: NativeConversationChoice, runtimeState: ConversationTreeRuntimeState, language: SessionUiLanguage): { status: ConversationStatusIconKind; label: string } | null {
  const runStatus = taskRunStatusFromConversationTreeState(runtimeState);
  if (runStatus === 'paused') return { status: runStatus, label: labels[language].paused };
  if (runStatus !== 'idle') {
    return { status: runStatus, label: taskAgentRunStatusLabels[language][runStatus] };
  }
  if (conversation.hasUnreadAttention) {
    if (conversation.attentionKind === 'failed') return { status: 'failed', label: taskAgentRunStatusLabels[language].failed };
    if (conversation.attentionKind === 'interrupted') return { status: 'interrupted', label: language === 'zh-CN' ? '本轮已中断' : 'Turn interrupted' };
    if (conversation.attentionKind === 'completed') return { status: 'completed', label: language === 'zh-CN' ? '已完成' : 'Completed' };
    return { status: 'unread', label: language === 'zh-CN' ? '有未读回复' : 'Unread reply' };
  }
  return null;
}

type ConversationStatusIconKind = TaskAgentRunStatus | 'completed' | 'interrupted' | 'unread';

/** 需要处理的状态优先于执行中，其余状态通过悬停摘要保留。 */
const projectConversationStatusPriority: ConversationStatusIconKind[] = ['waiting_approval', 'waiting_user', 'failed', 'running', 'reconnecting', 'connecting', 'paused', 'interrupted', 'completed', 'unread', 'legacy_readonly'];

/** 汇总完整项目会话，包含任务会话，不受侧栏搜索和折叠数量影响。 */
export function summarizeProjectConversationStatuses(
  groups: ProjectConversationGroup[],
  conversationStates: Record<string, ConversationTreeRuntimeState> | undefined,
  language: SessionUiLanguage,
): Map<string, { status: ConversationStatusIconKind; label: string }> {
  const result = new Map<string, { status: ConversationStatusIconKind; label: string }>();
  for (const group of groups) {
    const counts = new Map<ConversationStatusIconKind, { count: number; label: string }>();
    const seen = new Set<string>();
    for (const conversation of [...(group.conversations ?? []), ...group.tasks.flatMap((task) => task.conversations)]) {
      const id = conversationNavigationId(conversation);
      if (conversation.archived || seen.has(id)) continue;
      seen.add(id);
      const presentation = conversationStatusPresentation(conversation, resolveConversationTreeRuntimeState(conversation, conversationStates), language);
      if (!presentation) continue;
      const count = counts.get(presentation.status)?.count ?? 0;
      counts.set(presentation.status, { count: count + 1, label: presentation.label });
    }
    const statuses = projectConversationStatusPriority.filter((status) => counts.has(status));
    const status = statuses[0];
    if (!status) continue;
    const label = statuses
      .map((kind) => {
        const entry = counts.get(kind)!;
        return `${entry.label} ${entry.count}`;
      })
      .join(' · ');
    result.set(group.projectId, { status, label });
  }
  return result;
}

/** 将旋转起点固定到文档时钟，使晚挂载、重新显示的图标保持同一角度。 */
function synchronizeConversationSpinner(element: SVGSVGElement | null): void {
  // 只对齐浏览器已有的动画；减少动态效果时没有动画，不额外启动计时器。
  for (const animation of element?.getAnimations() ?? []) {
    animation.startTime = 0;
  }
}

/** 会话行与项目汇总共用状态图标，旋转状态统一使用文档时钟。 */
export function ConversationStatusIcon(props: { status: ConversationStatusIconKind; label: string }) {
  /** 按运行状态选择图标，并保留统一的无障碍说明。 */
  let icon = null;
  if (props.status === 'connecting' || props.status === 'reconnecting' || props.status === 'running') {
    icon = (
      <CircleNotch ref={synchronizeConversationSpinner} onAnimationStart={(event: AnimationEvent<SVGSVGElement>) => synchronizeConversationSpinner(event.currentTarget)} className="session-conversation-state-spinner" aria-hidden="true" />
    );
  } else if (props.status === 'waiting_user') {
    icon = <ChatCircle aria-hidden="true" />;
  } else if (props.status === 'waiting_approval') {
    icon = <ShieldCheck aria-hidden="true" />;
  } else if (props.status === 'paused') {
    icon = <PauseCircle aria-hidden="true" />;
  } else if (props.status === 'failed') {
    icon = <Warning aria-hidden="true" />;
  } else if (props.status === 'interrupted') {
    icon = <WarningCircle aria-hidden="true" />;
  } else if (props.status === 'completed') {
    icon = <CheckCircle aria-hidden="true" />;
  } else if (props.status === 'unread') {
    icon = <span className="workspace-unread-dot" aria-hidden="true" />;
  } else if (props.status === 'legacy_readonly') {
    icon = <EyeSlash aria-hidden="true" />;
  } else if (props.status === 'not_started' || props.status === 'idle') {
    icon = <Clock aria-hidden="true" />;
  }

  return (
    <span className={`session-conversation-status-icon is-${props.status}`} role="img" aria-label={props.label} data-icon-tooltip={props.label}>
      {icon}
    </span>
  );
}

/** 会话图标与筛选共用运行状态映射，排队沿用运行中。 */
export function taskRunStatusFromConversationTreeState(runtimeState: ConversationTreeRuntimeState): TaskAgentRunStatus {
  if (runtimeState === 'connecting') return 'connecting';
  if (runtimeState === 'reconnecting') return 'reconnecting';
  if (runtimeState === 'streaming' || runtimeState === 'queued') return 'running';
  if (runtimeState === 'pending_user_input') return 'waiting_user';
  if (runtimeState === 'pending_approval') return 'waiting_approval';
  if (runtimeState === 'paused') return 'paused';
  if (runtimeState === 'error') return 'failed';
  if (runtimeState === 'legacy_readonly') return 'legacy_readonly';
  return 'idle';
}

/** 图标与筛选按同一顺序读取实时状态，缺失时回退到会话列表投影。 */
export function resolveConversationTreeRuntimeState(conversation: NativeConversationChoice, conversationStates?: Record<string, ConversationTreeRuntimeState>): ConversationTreeRuntimeState {
  /** 运行状态仍采用实时投影；异步待回复独立保留，避免历史分页或后台刷新漏掉原题。 */
  const runtimeState = conversationStates?.[conversationNavigationId(conversation)] ?? conversationStates?.[conversation.id] ?? conversationTreeRuntimeStateFromConversation(conversation);
  if (conversation.hasPendingAsyncQuestion && runtimeState !== 'pending_approval') return 'pending_user_input';
  return conversation.operationAgentRunning && runtimeState === 'ready' ? 'streaming' : runtimeState;
}

/** 将当前已连接 controller 的权威状态映射为全局 source tree 的可读状态。 */
export function conversationTreeRuntimeStateFromSession(state: NativeSessionState): ConversationTreeRuntimeState {
  if (state.conversationState === 'legacy_readonly') return 'legacy_readonly';
  if (state.snapshot?.archived || state.snapshot?.providerState === 'closed' || state.snapshot?.providerState === 'archived' || (state.queue?.state.type === 'paused' && state.queue.state.reason === 'provider_archived')) return 'ready';
  // 回复和审批只依据仍待处理的请求。队列的 waiting 可能是解决请求前的快照。
  const pending = state.pendingRequests.find((request) => {
    if (request.status !== 'pending' || (request.turnId && state.terminalTurnIds[request.turnId])) return false;
    // 实时请求可能仍携带本地轮次 ID，而终态事件使用原生 ID。
    const providerTurnId = request.payload.turnId;
    return typeof providerTurnId !== 'string' || !state.terminalTurnIds[providerTurnId];
  });
  if (pending) return pending.type === 'request_user_input' || pending.type === 'userInput' ? 'pending_user_input' : 'pending_approval';
  if (state.planImplementationRequests.some((request) => request.status === 'pending') || hasPendingAsyncQuestion(state)) return 'pending_user_input';

  // 工具单次报错不能盖过未结束的任务。反过来，终态回执应覆盖迟到的活动快照。
  const queue = state.queue;
  const activeSubmission = queue?.submissions.some((submission) => (submission.status === 'dispatching' || submission.status === 'active') && (!submission.providerTurnId || !state.terminalTurnIds[submission.providerTurnId]));
  if (hasUnfinishedConversationTurn(state) || activeSubmission || state.conversationState === 'starting_turn') return 'streaming';
  if (!state.activeTurnId && (state.conversationState === 'active_prework' || state.conversationState === 'active_final_answer')) return 'streaming';
  const issue = selectConversationQueueIssue(state);
  if (issue) return issue;
  if (queue?.submissions.some((submission) => submission.status === 'queued')) return 'queued';
  if (state.conversationState === 'turn_failed') return 'error';
  return 'ready';
}

export function conversationTreeRuntimeStateFromConversation(
  conversation: Pick<NativeConversationChoice, 'status' | 'stage' | 'transportKind' | 'providerState' | 'pendingRequestKind' | 'listRuntimeState'> & { readOnly?: boolean },
): ConversationTreeRuntimeState {
  if (conversation.listRuntimeState) return conversation.listRuntimeState;
  if (conversation.transportKind !== 'codex_native') return 'legacy_readonly';
  if (conversation.pendingRequestKind === 'approval') return 'pending_approval';
  if (conversation.pendingRequestKind === 'user_input') return 'pending_user_input';
  if (conversation.providerState === 'failed' || conversation.status === 'failed' || conversation.status === 'error') return 'error';
  return 'ready';
}

function handleTreeKeyDown(event: KeyboardEvent<HTMLElement>, selectableIds?: ReadonlySet<string>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-conversation-tree-item]:not(:disabled)')).filter((item) => !selectableIds || selectableIds.has(item.dataset.conversationTreeItem!));
  if (items.length === 0) return;
  /** 主按钮与快捷按钮共享同一行的导航位置。 */
  const focusedRow = (event.target as HTMLElement).closest('.session-conversation-tree-item')?.querySelector<HTMLButtonElement>('[data-conversation-tree-item]');
  const currentIndex = focusedRow ? items.indexOf(focusedRow) : -1;
  const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : event.key === 'ArrowDown' ? Math.min(items.length - 1, Math.max(0, currentIndex + 1)) : Math.max(0, currentIndex < 0 ? 0 : currentIndex - 1);
  event.preventDefault();
  event.stopPropagation();
  const next = items[nextIndex];
  if (!next) return;
  items.forEach((item) => {
    item.tabIndex = item === next ? 0 : -1;
  });
  next.focus();
  if (focusedRow) return { from: focusedRow.dataset.conversationTreeItem!, to: next.dataset.conversationTreeItem! };
}
