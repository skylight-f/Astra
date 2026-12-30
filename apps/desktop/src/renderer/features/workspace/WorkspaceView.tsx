import '../digital-teams/digitalCollaboration.css';
import { WorkspaceBrowserProvider, WorkspaceBrowserPanel } from './WorkspaceBrowser.js';
import { WorkspaceHeaderProvider, WorkspaceHeaderTabs } from './WorkspaceHeaderTabs.js';
import { SettingsTransferDialog } from '../../settings/SettingsTransferDialog.js';
import { gitToolDisabled, useOfficialWorkbench } from '../git/officialWorkbench.js';
import { sidebarMenuItems } from './sidebarMenu.js';
import { ProjectLocationContext, ProjectLocationNotice, useProjectLocation } from './ProjectLocationNotice.js';
import { ProjectSourceWorktreeSelect, SourceTreeVisibility } from '../../code/ProjectSourceWorktreeSelect.js';
import { WorkspaceTerminal } from '../runtime/WorkspaceTerminal.js';
import { useProjectTerminalVisibility } from '../runtime/useProjectTerminalVisibility.js';
import { AccentColorContext } from '../../ui/accentColor.js';
import { WorkspaceIcon } from '../../ui/WorkspaceIcon.js';
import { hasDesktopWindowsTitleBar, WindowsTitleBar } from '../../ui/WindowsTitleBar.js';
import type { ProjectGitFileStatusSnapshot } from '@astra/git-core';
import type { ProjectSourceWorkspaceHandle } from '../../code/ProjectSourceWorkspace.js';
import { isMacOSPlatform, platformShortcutLabel } from '../../platform.js';
import { astraDistribution, astraReleaseBaseUrl, toolPages } from '../../tooling/index.js';
import { compareConversationWorkStartedDesc, describeUserFacingError, faultReportContext, isManagedWorkspaceId, temporaryWorkspaceId, type CommandRun } from '@astra/shared';
import { MotionPresence } from '../../ui/MotionPresence.js';
import { SettingsSaveStatus, useSettingsAutosave, type SettingsSaveState } from '../../settings/useSettingsAutosave.js';
import { FileTextIcon } from '@phosphor-icons/react/dist/csr/FileText';
import type { UpdateAppShellSettingsRequest } from '../settings/settingsContracts.js';
import type { ProjectSourceContentMatch, SidebarConversationFilters, SidebarConversationGroup } from '@astra/shared';
import { formatVisibleApplicationError, reportApplicationError, setApplicationErrorContext, VisibleApplicationError } from '../../ui/ApplicationErrorDialog.js';
import type { EvolutionTaskTarget } from '../evolution/evolutionContracts.js';
import { RuntimeXtermPane } from '../runtime/RuntimeXtermPane.js';
import { handleInlineRailKeyboardNavigation, resolveTaskManagementStatusConfig } from './workspaceSupport.js';
import { useModelSetup } from '../../settings/useModelSetup.js';
import { ModelProviderOverviewCards } from '../../settings/ModelProviderOverview.js';
import type { ModelProviderSummaries, ModelProviderSummary, ModelProviderSummaryId } from '../../settings/modelProviderSummary.js';
import { MagnifyingGlassIcon as MagnifyingGlass } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import type { Icon } from '@phosphor-icons/react';
import { SlidersHorizontalIcon } from '@phosphor-icons/react/dist/csr/SlidersHorizontal';
import { FolderIcon } from '@phosphor-icons/react/dist/csr/Folder';
import { ChartBarIcon } from '@phosphor-icons/react/dist/csr/ChartBar';
import { BrainIcon } from '@phosphor-icons/react/dist/csr/Brain';
import { ListChecksIcon } from '@phosphor-icons/react/dist/csr/ListChecks';
import { PlugsConnectedIcon } from '@phosphor-icons/react/dist/csr/PlugsConnected';
import { CubeIcon } from '@phosphor-icons/react/dist/csr/Cube';
import { BrowserIcon } from '@phosphor-icons/react/dist/csr/Browser';
import { GlobeIcon } from '@phosphor-icons/react/dist/csr/Globe';
import { ChatCircleDotsIcon } from '@phosphor-icons/react/dist/csr/ChatCircleDots';
import { PuzzlePieceIcon } from '@phosphor-icons/react/dist/csr/PuzzlePiece';
import { TerminalIcon } from '@phosphor-icons/react/dist/csr/Terminal';
import { CommandIcon } from '@phosphor-icons/react/dist/csr/Command';
import { ArrowCircleUpIcon } from '@phosphor-icons/react/dist/csr/ArrowCircleUp';
import { DatabaseIcon } from '@phosphor-icons/react/dist/csr/Database';
import { SparkleIcon } from '@phosphor-icons/react/dist/csr/Sparkle';
import { useMessageInbox } from '../message-assistant/useMessageInbox.js';
import { Activity, lazy, Suspense, useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';
import { ProjectBottomPanel } from './ProjectBottomPanel.js';
import { ProjectToolsWorkspace, ProjectGitPanel } from './ProjectToolsWorkspace.js';
import type { ProjectRecord } from '../../apiClient.js';
import { openThirdPartyTaskExternalInMain } from '../../appShellBridge.js';
import { readCodeHostIssue } from '../integrations/codeHostingClient.js';
import { conversationDisplayTitle } from '../../session/conversationDisplayTitle.js';
import { resolveConversationTreeRuntimeState } from '../../session/ProjectConversationTree.js';
import { NotificationCenter } from '../notifications/NotificationCenter.js';
import { useNotifications } from '../notifications/useNotifications.js';
import type { NativeConversationChoice } from '../../session/sessionTypes.js';
import { persistPendingConflictAiStart } from '../../task/pendingConflictAiStart.js';
import { useZentaoInstances } from '../../task/useZentaoInstances.js';
import { SettingsPagination, settingsPage, settingsPageSize } from '../../settings/SettingsPagination.js';
import { defaultTaskTableEnumSortOrders, normalizeTaskTableEnumSortOrders } from '../../task/taskWorkspaceModel.js';
import { AstraSelect } from '../../AstraSelect.js';
import { Button } from '../../ui/Button.js';
import { ModalPortal } from '../../ui/ModalPortal.js';
import { GitDeliveryCommandRunContext } from '../../git/GitDeliveryProgress.js';
import { taskAgentRunStatusLabels } from '../../task/TaskRunStatusChip.js';
import { WorkspaceDrawer } from '../../ui/WorkspaceDrawer.js';
import { formatRuntimeAdapterDetectionFacts, InlineRecoveryPrompt, ProjectCreateDialog, ProjectStartGuide, ProjectWorkspaceNavigation, SidebarNav } from './WorkspaceChrome.js';
import { GENERIC_SHELL_CRITICAL_CONFIRMATION_PHRASE } from './workspaceFormatters.js';
import {
  controlBusyProps,
  executionHostSupportsConversationSource,
  formatArchivedConversationDate,
  formatReleaseArtifactKind,
  formatReleaseAutoUpdateLabel,
  formatReleasePresenceStatus,
  formatReleaseUpdateChannel,
  formatReleaseUpdateLabel,
  formatReleaseUpdateReason,
  formatReleaseWaitingForItems,
  formatRuntimeSessionStatus,
  formatRuntimeAdapterDisplayName,
  NativeSettingsPane,
  PROJECT_SIDEBAR_MIN_WIDTH,
  type SettingsCategory,
  TaskCreateModal,
  withTaskAttachmentField,
  TaskDeleteRelationshipDialog,
  TaskEnumOrderEditor,
  taskHierarchyDepth,
  TaskTableLayoutDecisionDialog,
  TaskTerminalCleanupDialog,
} from './workspaceSupport.js';
import type { WorkspaceQueryState } from './useWorkspaceQueryState.js';
import type { WorkspaceDomainActions } from './useWorkspaceDomainActions.js';
import type { WorkspaceOperations } from './useWorkspaceOperations.js';
import type { TaskRecord } from '../tasks/taskContracts.js';
import type { KnowledgeCitation, KnowledgeCitationRef } from '@astra/shared';
import type { KnowledgeReferenceDestination } from '../knowledge/KnowledgeReferenceDialog.js';
import { appendKnowledgeReferenceText, openKnowledgeReferenceEvent } from '../knowledge/knowledgeReferenceLink.js';

/** 设置由独立窗口打开时，返回按钮关闭该窗口并回焦主窗口，而非在工作区内跳转。 */
function isStandaloneSettingsWindow(): boolean {
  return typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('settingsWindow') === '1';
}

const TaskWorkspace = lazy(() => import('../../task/TaskWorkspace.js').then((module) => ({ default: module.TaskWorkspace })));
const TaskPlanWorkspace = lazy(() => import('../../task/TaskPlanWorkspace.js').then((module) => ({ default: module.TaskPlanWorkspace })));
const MessageAssistantWorkspace = lazy(() => import('../message-assistant/MessageAssistantWorkspace.js').then((module) => ({ default: module.MessageAssistantWorkspace })));
const PersonalScheduleWorkspace = lazy(() => import('../schedule/PersonalScheduleWorkspace.js').then((module) => ({ default: module.PersonalScheduleWorkspace })));
const KnowledgeWorkspace = lazy(() => import('../knowledge/KnowledgeWorkspace.js').then((module) => ({ default: module.KnowledgeWorkspace })));
/** 抖音管理界面仅在对应页面打开时加载。 */
const FileManagerWorkspace = lazy(() => import('../file-manager/FileManagerWorkspace.js').then((module) => ({ default: module.FileManagerWorkspace })));
const DouyinWorkspace = lazy(() => import('../douyin/DouyinWorkspace.js').then((module) => ({ default: module.DouyinWorkspace })));
const KnowledgeReferenceDialog = lazy(() => import('../knowledge/KnowledgeReferenceDialog.js').then((module) => ({ default: module.KnowledgeReferenceDialog })));
const KnowledgeReferenceViewer = lazy(() => import('../knowledge/KnowledgeReferenceDialog.js').then((module) => ({ default: module.KnowledgeReferenceViewer })));
const PlanTaskCreateModal = lazy(() => import('../../task/PlanDialogs.js').then((module) => ({ default: module.PlanTaskCreateModal })));
const PlanZentaoImportModal = lazy(() => import('../../task/PlanDialogs.js').then((module) => ({ default: module.PlanZentaoImportModal })));
const LazyZentaoImportModal = lazy(() => import('../../task/ZentaoSyncModal.js').then((module) => ({ default: module.ZentaoImportModal })));
const LazyTaskGitReviewModal = lazy(() => import('../../task/TaskGitReviewModal.js').then((module) => ({ default: module.TaskGitReviewModal })));
const LazyTaskGitMergeModal = lazy(() => import('../../task/TaskGitMergeModal.js').then((module) => ({ default: module.TaskGitMergeModal })));
const PlanZentaoStoryImportModal = lazy(() => import('../../task/PlanDialogs.js').then((module) => ({ default: module.PlanZentaoStoryImportModal })));
const LazyWorkspaceSearch = lazy(() => import('../../code/WorkspaceSearch.js').then((module) => ({ default: module.WorkspaceSearch })));
const LazyProjectMessageSearchDialog = lazy(() => import('../../session/ProjectMessageSearchDialog.js').then((module) => ({ default: module.ProjectMessageSearchDialog })));
const LazyAutomaticUpdateDialog = lazy(() => import('../release/AutomaticUpdateDialog.js').then((module) => ({ default: module.AutomaticUpdateDialog })));
const LazyProjectSettingsPane = lazy(() => import('../../settings/ProjectSettingsPane.js').then((module) => ({ default: module.ProjectSettingsPane })));

/** 模型接入状态留在首页，设置和对话框只在打开时加载。 */
const ModelSetupDialog = lazy(() => import('../../settings/ModelSetup.js').then((module) => ({ default: module.ModelSetupDialog })));
/** 账户设置与接入对话框复用同一按需模块。 */
const CodexAccountSettings = lazy(() => import('../../settings/ModelSetup.js').then((module) => ({ default: module.CodexAccountSettings })));
/** Copilot 设置按需载入，避免常驻工作面启动账号查询。 */
/** 模型供应商页复用原生账号区块。 */
const AntigravityAccountSettings = lazy(() => import('../../settings/AntigravityAccountSettings.js').then((module) => ({ default: module.AntigravityAccountSettings })));
const CodeBuddyAccountSettings = lazy(() => import('../../settings/CodeBuddyAccountSettings.js').then((module) => ({ default: module.CodeBuddyAccountSettings })));
const DoubaoAccountSettings = lazy(() => import('../../settings/DoubaoAccountSettings.js').then((module) => ({ default: module.DoubaoAccountSettings })));
const CopilotAccountSettings = lazy(() => import('../../settings/CopilotAccountSettings.js').then((module) => ({ default: module.CopilotAccountSettings })));
/** GlobalAgentSettingsPane 仅在对应页面打开时加载。 */
const GlobalAgentSettingsPane = lazy(() => import('../../settings/GlobalAgentSettingsPane.js').then((module) => ({ default: module.GlobalAgentSettingsPane })));
/** TerminalSettingsPane 仅在对应页面打开时加载。 */
const TerminalSettingsPane = lazy(() => import('../../settings/TerminalSettingsPane.js').then((module) => ({ default: module.TerminalSettingsPane })));
/** BrowserSettingsPane 仅在对应页面打开时加载。 */
const BrowserSettingsPane = lazy(() => import('../../settings/BrowserSettingsPane.js').then((module) => ({ default: module.BrowserSettingsPane })));
/** GeneralSettingsPane 仅在对应页面打开时加载。 */
const MenuBarUsageSettingsPane = lazy(() => import('../../settings/MenuBarUsageSettingsPane.js').then((module) => ({ default: module.MenuBarUsageSettingsPane })));
const GeneralSettingsPane = lazy(() => import('../../settings/GeneralSettingsPane.js').then((module) => ({ default: module.GeneralSettingsPane })));
/** NetworkSettingsPane 仅在对应页面打开时加载。 */
const NetworkSettingsPane = lazy(() => import('../../settings/NetworkSettingsPane.js').then((module) => ({ default: module.NetworkSettingsPane })));
/** ModelConnectionsSettingsPane 仅在对应页面打开时加载。 */
const ModelConnectionsSettingsPane = lazy(() => import('../../settings/ModelConnectionsSettingsPane.js').then((module) => ({ default: module.ModelConnectionsSettingsPane })));
/** ZentaoSettingsPane 仅在对应页面打开时加载。 */
const ZentaoSettingsPane = lazy(() => import('../../settings/ZentaoSettingsPane.js').then((module) => ({ default: module.ZentaoSettingsPane })));
const RemoteRepositories = lazy(() => import('../integrations/RemoteRepositories.js').then((module) => ({ default: module.RemoteRepositories })));
/** CodexUsageSettingsPane 仅在对应页面打开时加载。 */
const CodexUsageSettingsPane = lazy(() => import('../../settings/CodexUsageSettingsPane.js').then((module) => ({ default: module.CodexUsageSettingsPane })));
/** MemorySettingsPane 仅在对应页面打开时加载。 */
const MemorySettingsPane = lazy(() => import('../memory/MemorySettingsPane.js').then((module) => ({ default: module.MemorySettingsPane })));
/** ImRobotSettingsPane 仅在对应页面打开时加载。 */
const ImRobotSettingsPane = lazy(() => import('../telegram/ImRobotSettingsPane.js').then((module) => ({ default: module.ImRobotSettingsPane })));
/** CommandCenterPanel 仅在对应页面打开时加载。 */
const CommandCenterPanel = lazy(() => import('../../CommandCenterPanel.js').then((module) => ({ default: module.CommandCenterPanel })));
/** 通知、项目入口和交付记录共用同一项目命令弹窗。 */
const ProjectCommandDialog = lazy(() => import('../../CommandCenterPanel.js').then((module) => ({ default: module.ProjectCommandDialog })));
/** DigitalEmployeeTemplatesSettings 仅在对应页面打开时加载。 */
const DigitalCollaborationWorkspace = lazy(() => import('../digital-teams/DigitalCollaborationWorkspace.js').then((module) => ({ default: module.DigitalCollaborationWorkspace })));
const DigitalEmployeeTemplatesSettings = lazy(() => import('../digital-employees/DigitalEmployeeTemplatesSettings.js').then((module) => ({ default: module.DigitalEmployeeTemplatesSettings })));
/** CodexConfigImportSettings 仅在对应页面打开时加载。 */
const CodexConfigImportSettings = lazy(() => import('../../settings/CodexConfigImportSettings.js').then((module) => ({ default: module.CodexConfigImportSettings })));
/** CodexRemoteControlSettings 仅在对应页面打开时加载。 */
const CodexRemoteControlSettings = lazy(() => import('../../settings/CodexRemoteControlSettings.js').then((module) => ({ default: module.CodexRemoteControlSettings })));
/** TaskManagementStatusEditor 仅在对应页面打开时加载。 */
/** StorageAnalysisPane 只在缓存与数据页打开时加载，避免启动时扫描数据根。 */
const StorageAnalysisPane = lazy(() => import('../../settings/StorageAnalysisPane.js').then((module) => ({ default: module.StorageAnalysisPane })));
/** EvolutionInsightsPane 只在打开自进化洞察页时加载。 */
const EvolutionInsightsPane = lazy(() => import('../../settings/EvolutionInsightsPane.js').then((module) => ({ default: module.EvolutionInsightsPane })));

/** 工作区统一保留按需加载边界，模块就绪前不显示瞬时文字占位。 */
export function WorkspaceView(input: { state: WorkspaceQueryState; domainActions: WorkspaceDomainActions; operations: WorkspaceOperations }) {
  const [settingsSearchQuery, setSettingsSearchQuery] = useState('');
  /** 全局和项目搜索共同保留目标行列，等待源码工作区就绪后打开。 */
  const [pendingGlobalSource, setPendingGlobalSource] = useState<{ projectId: string; relativePath: string; line: number; column?: number } | null>(null);
  /** 一次编辑一个字段，新增字段无需继续拉长页面。 */
  const [taskField, setTaskField] = useState<'priority' | 'runStatus'>('priority');
  const [zentaoImportOpen, setZentaoImportOpen] = useState(false);
  const [planImport, setPlanImport] = useState<{ kind: 'items' | 'story'; projectId: string; tasks: TaskRecord[] } | null>(null);
  const { state, domainActions, operations } = input;
  const [knowledgeSource, setKnowledgeSource] = useState<KnowledgeCitation>();
  const [knowledgeReference, setKnowledgeReference] = useState<{ kind: 'open'; reference: KnowledgeCitationRef } | { kind: 'insert'; citation: KnowledgeCitation; destination: KnowledgeReferenceDestination }>();
  useEffect(() => {
    const open = (event: Event) => {
      const reference = (event as CustomEvent<KnowledgeCitationRef | undefined>).detail;
      if (reference) setKnowledgeReference({ kind: 'open', reference });
    };
    window.addEventListener(openKnowledgeReferenceEvent, open);
    return () => window.removeEventListener(openKnowledgeReferenceEvent, open);
  }, []);
  /** 设置分段之间切换时保留来源。直接启动设置时仍回到项目。 */
  const [settingsOrigin, setSettingsOrigin] = useState<typeof state.activeNavTarget>('projects');
  const pendingImport = useRef<typeof planImport>(null);
  useEffect(() => {
    if (state.activeNavTarget === 'settings') return;
    setSettingsOrigin(state.activeNavTarget);
    pendingImport.current = null;
  }, [state.activeNavTarget]);
  /** 创建和导入入口共用服务端验证的实例，不按是否保存密码猜测登录。 */
  const zentaoInstances = useZentaoInstances(state.props.commandClient);
  useEffect(() => {
    /** 尚未选择实例时保留入口开关；已选实例失效（退出登录或删除）才清空禅道目标。 */
    const selectedInstanceId = state.taskCreateForm.zentao?.instanceId;
    if (selectedInstanceId && !zentaoInstances.some((instance) => instance.id === selectedInstanceId)) state.setTaskCreateForm((current) => ({ ...current, zentao: undefined, zentaoOnly: false }));
  }, [zentaoInstances, state.taskCreateForm.zentao?.instanceId, state.setTaskCreateForm]);
  /** 通知和交付时间线打开同一命令详情，底层会话保留原位置。 */
  const [commandRunTarget, setCommandRunTarget] = useState<Pick<CommandRun, 'id' | 'projectId'> | null>(null);
  /** 详情组件回传真实可见身份，加载失败或关闭不会提前已读。 */
  const [visibleNotificationCommandRun, setVisibleNotificationCommandRun] = useState<CommandRun | null>(null);
  /** 项目以当前目录为准，删除后不继续展示可操作详情。 */
  const commandRunProject = state.snapshot.projects.find((project) => project.id === commandRunTarget?.projectId);
  /** 进入会话后通知状态仍驻留，等待准确正文可见再确认已读。 */
  const inbox = useMessageInbox(state.props.commandClient ?? null, state.props.onSubscribeRealtimeEvents, state.activeNavTarget === 'messages');
  const notifications = useNotifications({
    client: state.props.commandClient ?? null,
    subscribe: state.props.onSubscribeRealtimeEvents,
    language: state.appShellSettings.appLanguage,
    visibleConversationId: state.selectedNativeConversation?.id ?? null,
    visibleProjectId: state.selectedNativeConversation?.projectId ?? null,
    contentVisible: state.astraWindowForeground && state.latestConversationContentVisible && state.nativeConversationStatusSyncState === 'connected',
    onOpenConversation: async (item) => {
      if (!item.conversationId || !state.props.nativeConversationClient) throw new Error('会话服务尚未连接。');
      /** 从真实会话选择接口读取准确项目和会话，再沿用工作台导航。 */
      const choice = await state.props.nativeConversationClient.loadNativeConversationChoice(item.projectId, item.conversationId);
      return domainActions.selectNativeConversation(choice);
    },
    visibleTaskId: state.taskDetail && state.taskDetail.id === state.taskDetailPaneTaskId ? state.taskDetail.id : null,
    visibleTaskProjectId: state.taskDetail?.projectId ?? null,
    taskContentVisible: state.astraWindowForeground && state.activeNavTarget === 'projects' && state.activeProjectSection === 'tasks' && state.activeProjectId === state.taskDetail?.projectId,
    onOpenTask: async (item) => {
      /** 点击时重新核对任务及项目，已删除或移动的记录不误导航。 */
      const client = state.props.nativeConversationClient?.tasks;
      if (!client) throw new Error('任务服务尚未连接。');
      const task = await client.loadTask(item.taskId);
      if (!state.snapshot.projects.some((project) => project.id === task.projectId)) throw new Error('任务所属项目不可用。');
      openSearchedTask(task.id, task.projectId);
    },
    visibleCommandRun: visibleNotificationCommandRun,
    commandContentVisible: state.astraWindowForeground && Boolean(commandRunTarget && commandRunProject),
    /** 只叠加原详情弹窗，同一已打开执行保留真实可见回执。 */
    onOpenCommand: async (item) => {
      if (!state.props.commandClient) throw new Error('命令服务尚未连接。');
      if (!state.snapshot.projects.some((project) => project.id === item.projectId)) throw new Error('命令所属项目不可用。');
      setCommandRunTarget(item);
    },
  });
  useEffect(
    () =>
      window.astra?.onOpenTaskNotification?.((target) => {
        if (!target.taskId || !target.projectId) {
          window.dispatchEvent(new Event('astra:task-reminders:show'));
          return;
        }
        // 系统点击复用通知列表中的准确身份，成功显示详情后再确认。
        void (async () => {
          const client = state.props.nativeConversationClient?.tasks;
          if (!client) return;
          let cursor: string | undefined;
          do {
            const page = await client.loadTaskReminders(cursor);
            const item = page.items.find((entry) => entry.id === target.reminderId);
            if (item) {
              await notifications.open({ ...item, source: 'task' });
              return;
            }
            cursor = page.nextCursor ?? undefined;
          } while (cursor);
          openSearchedTask(target.taskId!, target.projectId!);
        })().catch(() => window.dispatchEvent(new Event('astra:task-reminders:show')));
      }),
    [state.props.nativeConversationClient, notifications],
  );
  const {
    actionState,
    activeNavTarget,
    activeProjectId,
    activeProjectSection,
    activeTaskManagementStatusConfig,
    activeTaskManagementStatusLabels,
    activeTaskTableColumns,
    appShellSettings,
    projectRestored,
    archivedConversationError,
    archivedConversationLoadState,
    archivedConversations,
    automaticUpdateIndicator,
    codexConfigImportError,
    codexConfigImportLoading,
    codexConfigImportPreview,
    codexConfigImportResult,
    codexUsageRevision,
    conversationDrawer,
    creatingProjectBusy,
    creatingTaskBusy,
    currentProjectTasks,
    currentTaskConversationChoices,
    dataPortabilityStatusCopy,
    genericShellCriticalConfirmed,
    genericShellRisk,
    gitDiffCopy,
    homeSectionStates,
    setHomeRefreshRevision,
    loadTaskBoard,
    loadingDiffBusy,
    loadingRuntimeBusy,
    loadingTemplatesBusy,
    localizedGenericShellRisk,
    mergeTaskRecord,
    nativeConversationGroups,
    nativeConversationRuntimeStates,
    nativeConversationStatusSyncState,
    nativeConversationBackgroundStale,
    nativeConversationTaskRunStatuses,
    orderedProjects,
    projectCodeWorkspaceMode,
    projectCreateDialogOpen,
    projectCreateError,
    projectCreateForm,
    projectCreationReady,
    projectDetail,
    projectDirectoryChoosing,
    projectSidebarResizing,
    projectSourceWorkspaceRef,
    sourceWorkspaceTarget,
    globalAgentSettingsRef,
    globalAgentSettingsDirty,
    setGlobalAgentSettingsDirty,
    requestWorkspaceLeaveRef,
    projectedRuntimeLogOutput,
    props,
    releaseStatus,
    releaseLoadState,
    setReleaseLoadRevision,
    releaseUpdateBusy,
    releaseUpdateCheckState,
    releaseUpdateStatus,
    restoringArchivedConversationId,
    runtime,
    runtimeAdapterChecks,
    runtimeAdapters,
    runtimeConfirmation,
    runtimeConfirmationStatusCopy,
    runtimeFavoriteOnly,
    runtimeGenericShellCommand,
    runtimeGenericShellCriticalConfirmation,
    runtimeInput,
    runtimeLogCopyStatusCopy,
    runtimeLogExportStatusCopy,
    runtimeLogSearchQuery,
    runtimeLogs,
    runtimeLogsCollapsed,
    runtimeSearchQuery,
    runtimeSessions,
    runtimeShowArchived,
    runtimeStatus,
    secondaryDrawerCopy,
    selectedNativeConversation,
    selectedNativeConversationId,
    selectedProject,
    selectedTaskIds,
    sessionWorkspaceCopy,
    setAppShellSettings,
    setConversationDrawer,
    setProjectCreateError,
    setProjectCreateForm,
    setRuntimeConfirmation,
    setRuntimeConfirmationCommand,
    setRuntimeConfirmationStatus,
    setRuntimeFavoriteOnly,
    setRuntimeGenericShellCommand,
    setRuntimeGenericShellCriticalConfirmation,
    setRuntimeInput,
    setRuntimeLogSearchQuery,
    setRuntimeLogsCollapsed,
    setRuntimeSearchQuery,
    setRuntimeShowArchived,
    setSettingsCategory,
    setSourceWorkspaceDirty,
    setSessionDrawerTarget,
    setTaskCreateForm,
    setTaskDeleteDialogTaskId,
    setTaskGitMergeTaskId,
    setTaskSearchQuery,
    setTaskTableLayoutDraft,
    setTaskTagFilter,
    settingsCategory,
    settingsWorkspaceCopy,
    snapshot,
    taskQuery,
    loadTaskPage,
    sourceWorkspaceLeaveDialogOpen,
    sourceWorkspaceSaveBusy,
    storageRecoveryFault,
    taskBoardLoadState,
    taskBoardSnapshots,
    taskBulkActionStatus,
    sessionDrawerReady,
    sessionDrawerTarget,
    taskCreateError,
    taskCreateForm,
    taskCreateModalOpen,
    taskCreateTitleInputRef,
    taskDeleteDialogTaskId,
    taskDetailPaneTaskId,
    taskDetailPresentation,
    taskGitDeliveryRevision,
    taskGitDeliveryChangedRef,
    taskGitMergeTaskId,
    taskGitReviewState,
    taskModelPushError,
    taskModelPushEntry,
    taskModelPushTaskId,
    taskPageViewMode,
    taskSearchQuery,
    taskStatusFilter,
    taskStatusFilterValues,
    taskTableLayoutDirty,
    taskTableLayoutSaveBusy,
    taskTableLayoutLeaveDialogOpen,
    taskTagFilter,
    taskTemplates,
    taskTerminalCleanupConfirmation,
    pendingTaskStatuses,
    taskWorkspaceCopy,
    uiCopy,
    updatingTaskBusy,
    visibleTasks,
    projectGitOpen,
    projectCommandsProjectId,
    setProjectCommandsProjectId,
    workspaceScrollRef,
  } = state;
  /** 错误入队时固定当前工作面身份，不采集标题、正文或文件内容。 */
  useEffect(() => {
    const projectVisible = activeNavTarget === 'projects' || activeNavTarget === 'conversations';
    const conversation = state.latestConversationContentVisible || (sessionDrawerTarget && sessionDrawerReady) ? selectedNativeConversation : undefined;
    return setApplicationErrorContext({
      ...faultReportContext(conversation),
      view: activeNavTarget,
      projectId: conversation?.projectId ?? (projectVisible ? activeProjectId : undefined),
      taskId: conversation?.workItemId ?? (projectVisible && activeProjectSection === 'tasks' && state.taskDetail?.id === taskDetailPaneTaskId ? taskDetailPaneTaskId : undefined),
      conversationId: conversation?.id,
    });
  }, [activeNavTarget, activeProjectId, activeProjectSection, selectedNativeConversation, sessionDrawerTarget, sessionDrawerReady, state.latestConversationContentVisible, state.taskDetail?.id, taskDetailPaneTaskId]);
  const {
    addTaskCreateAttachments,
    applyThirdPartyTaskExtract,
    changeConversations,
    archiveConversation,
    renameConversation,
    assignConversationWorkItem,
    moveConversationToProject,
    deleteConversation,
    deleteArchivedConversations,
    authorizeTaskCreateFiles,
    changedFiles,
    chooseProjectDirectoryForCreate,
    closeProjectCreateDialog,
    closeTaskCreateModal,
    closeTaskGitReview,
    createCurrentProject,
    deleteProject,
    materializeTaskCreateResources,
    openProjectCreateDialog,
    openTaskConflictAiConversation,
    openTaskConversationDrawer,
    openNativeConversationPage,
    openTaskCreateModal,
    openTaskCreateForTeam,
    openTaskDetailPane,
    taskCopyLoading,
    openTaskGitDelivery,
    openThirdPartyLinkInBrowser,
    persistCodeWorkspacePreference,
    prepareNewConversationDraft,
    startWorkItemConversation,
    readTaskCreateClipboardResources,
    refreshArchivedConversations,
    refreshNativeConversationChoices,
    refreshOpenTaskEvents,
    removeTaskCreateAttachment,
    renameProjectDisplayName,
    resolveTaskTerminalCleanupConfirmation,
    restoreTaskConversation,
    runStorageRecoveryPreflightAndRestart,
    revealProjectInFinder,
    selectNativeConversation,
    submitTaskCreateModal,
    taskDetailPaneTask,
    taskPriorityLabels,
    taskTableEnumSortOrders,
    updateTaskContent,
    updateTaskCreateForm,
    updateTaskCreatePriority,
    updateTaskCreateType,
  } = domainActions;
  const {
    activateCodexConfig,
    archiveRuntimeSession,
    beginSaveTaskTableLayoutAndLeave,
    cancelSourceWorkspaceLeave,
    cancelTaskTableLayoutLeave,
    checkReleaseUpdate,
    checkRuntimeAdapter,
    clearNetworkCache,
    clearTaskSelection,
    closeTaskDetail,
    confirmAndStartGenericRuntime,
    copyRuntimeLogs,
    createGenericRuntimeConfirmation,
    createTaskFromRuntimeSession,
    createTaskFromTemplate,
    deleteRuntimeSession,
    deleteTaskWithRelationshipStrategy,
    discardSourceWorkspaceAndLeave,
    discardTaskTableLayoutAndLeave,
    transferDialog,
    setTransferDialog,
    exportLocalSettings,
    exportRuntimeLogs,
    generateRuntimeSessionSummary,
    handleMainNavigate,
    handleProjectSidebarResizeKeyDown,
    handleProjectSidebarResizePointerDown,
    handleWindowDragPointerDown,
    importCodexConfig,
    importLocalSettings,
    interruptRuntimeSession,
    loadGitDiff,
    loadRuntimeStatus,
    loadRuntimeTerminalSnapshot,
    loadTaskTemplates,
    moveTaskBoardTask,
    openProjectSection,
    toggleProjectGit,
    closeProjectGit,
    openProjectCommands,
    projectSidebarMaximumWidth,
    projectSidebarShellStyle,
    projectSidebarWidth,
    refreshCodexConfigImport,
    refreshRuntimeSessions,
    rejectGenericRuntimeConfirmation,
    openKnowledgeConversationDraft,
    renderNativeConversationWorkspace,
    renderTaskDetailPaneContent,
    digitalTeamEntrySelection,
    digitalTeamTask,
    openDigitalCollaborationEntry,
    returnFromDigitalTeam,
    resetProjectSidebarWidth,
    resizeRuntimeSession,
    restoreRuntimeSession,
    runBulkTaskDelete,
    saveSourceWorkspaceAndLeave,
    saveTaskPageViewMode,
    saveTaskStatusFilter,
    saveTaskTableLayout,
    sendRuntimeInput,
    setRuntimeSessionFavorite,
    startRuntimeSession,
    stopRuntimeSession,
    toggleAllVisibleTaskSelection,
    toggleCollapsedProject,
    togglePinnedProject,
    toggleTaskSelection,
    updateTaskBoardSettings,
    workspaceDrawerPortalStyle,
  } = operations;

  const updateButtonBusy = !automaticUpdateIndicator && releaseUpdateBusy;
  const receiveEvolutionTask = useEffectEvent(async ({ id, projectId, destination }: EvolutionTaskTarget) => {
    try {
      const opened = await domainActions.openTaskDestination({ id, projectId, evolution: true }, destination, AbortSignal.timeout(55_000));
      return { opened };
    } catch (error) {
      return { opened: false, error: formatVisibleApplicationError(error, appShellSettings.appLanguage === 'zh-CN' ? 'zh-CN' : 'en') };
    }
  });
  useEffect(() => {
    if (isStandaloneSettingsWindow()) return;
    return window.astra?.onOpenEvolutionTask?.((target) => receiveEvolutionTask(target));
  }, []);

  async function openEvolutionTask({ id, projectId }: { id: string; projectId: string }, destination: EvolutionTaskTarget['destination'], signal: AbortSignal) {
    if (!isStandaloneSettingsWindow()) return domainActions.openTaskDestination({ id, projectId, evolution: true }, destination, signal);
    if (!window.astra?.openEvolutionTask) throw new Error(appShellSettings.appLanguage === 'zh-CN' ? '请重启应用后在主窗口打开任务。' : 'Restart the app to open the task in the main window.');
    const result = await window.astra.openEvolutionTask({ id, projectId, destination });
    if (result.error) throw new Error(result.error);
    if (result.opened) window.close();
    return result.opened;
  }

  /** 任务详情各展示形态统一用任务编码作为顶栏身份，避免重复展示泛化标题。 */
  const taskDetailPresentationLabel = taskDetailPaneTask
    ? taskDetailPaneTask.taskType === 'requirement'
      ? `${appShellSettings.appLanguage === 'zh-CN' ? '需求' : 'Requirement'} ${taskDetailPaneTask.taskCode?.trim() || taskDetailPaneTask.id}`
      : `${taskWorkspaceCopy.taskCodeLabel ?? (appShellSettings.appLanguage === 'zh-CN' ? '任务编码' : 'Task code')} ${taskDetailPaneTask.taskCode?.trim() || taskDetailPaneTask.id}`
    : taskWorkspaceCopy.detailPaneLabel;
  const lastConversationByProject = useRef(new Map<string, string>());
  useEffect(() => {
    if (activeNavTarget === 'conversations' && selectedNativeConversation?.projectId === activeProjectId && selectedNativeConversation) {
      lastConversationByProject.current.set(selectedNativeConversation.projectId, selectedNativeConversation.id);
    }
  }, [activeNavTarget, activeProjectId, selectedNativeConversation]);
  const openProjectView: typeof openProjectSection = (project, section, codeMode = 'source') => {
    if (section === 'sessions') {
      const group = nativeConversationGroups.find((item) => item.projectId === project.id);
      const previous = lastConversationByProject.current.get(project.id);
      let latest: NativeConversationChoice | undefined;
      // 保持直接会话优先遍历的顺序：历史选中项优先，无历史时只取排序首项，不复制并排序完整列表。
      for (const conversations of [group?.conversations ?? [], ...(group?.tasks.map((task) => task.conversations) ?? [])]) {
        for (const conversation of conversations) {
          if (conversation.projectId !== project.id || conversation.archived) continue;
          if (conversation.id === previous) {
            latest = conversation;
            break;
          }
          if (!latest || compareConversationWorkStartedDesc(conversation, latest) < 0) latest = conversation;
        }
        if (latest && latest.id === previous) break;
      }
      if (latest) {
        void selectNativeConversation(latest).then(
          (selected) => {
            if (!selected) openProjectSection(project, section, codeMode);
          },
          () => openProjectSection(project, section, codeMode),
        );
        return;
      }
    }
    openProjectSection(project, section, codeMode);
  };
  const [messageTarget, setMessageTarget] = useState<{ id: string } | null>(null);
  useEffect(
    () =>
      window.astra?.onOpenMessageThread?.((id) => {
        handleMainNavigate('messages');
        setMessageTarget({ id });
      }),
    [handleMainNavigate],
  );
  /** 编辑器懒加载完成后才消费全局源码搜索，避免首次打开丢失文件定位。 */
  const [sourceReady, setSourceReady] = useState(false);
  /** 离开保护与文件定位始终引用当前唯一的源码编辑器。 */
  const setSourceRef = useCallback(
    (workspace: ProjectSourceWorkspaceHandle | null) => {
      projectSourceWorkspaceRef.current = workspace;
      setSourceReady(Boolean(workspace));
    },
    [projectSourceWorkspaceRef],
  );
  useEffect(() => {
    if (!sourceReady || !pendingGlobalSource || pendingGlobalSource.projectId !== activeProjectId || activeProjectSection !== 'code' || !projectSourceWorkspaceRef.current) return;
    setPendingGlobalSource(null);
    void projectSourceWorkspaceRef.current.openFile(pendingGlobalSource.relativePath, pendingGlobalSource.line, pendingGlobalSource.column);
  }, [sourceReady, activeProjectId, activeProjectSection, pendingGlobalSource, projectSourceWorkspaceRef]);
  /** 文件预览编辑统一导航到现有源码页，切换工作树仍经过未保存保护。 */
  useEffect(
    () =>
      window.astra?.onFilePreviewSourceWorkspaceRequested?.((workspace) => {
        /** 业务项目必须仍在当前工作台，临时作用域不能伪装成新项目。 */
        const project = snapshot.projects.find((candidate) => candidate.id === workspace.ownerProjectId);
        if (!project) {
          reportApplicationError(new Error('文件所属项目已不可用。'), { language: appShellSettings.appLanguage === 'zh-CN' ? 'zh-CN' : 'en' });
          return;
        }
        openProjectSection(project, 'code', 'source', workspace);
      }),
    [snapshot.projects, appShellSettings.appLanguage, openProjectSection],
  );
  /** 源码页挂载后消费已授权的文件或目录位置。 */
  useEffect(() => {
    if (!sourceReady || !sourceWorkspaceTarget || sourceWorkspaceTarget.ownerProjectId !== activeProjectId || activeProjectSection !== 'code') return;
    if (sourceWorkspaceTarget.directoryPath) projectSourceWorkspaceRef.current?.revealDirectory(sourceWorkspaceTarget.directoryPath);
    else if (sourceWorkspaceTarget.relativePath) void projectSourceWorkspaceRef.current?.openFile(sourceWorkspaceTarget.relativePath, 1);
  }, [sourceReady, sourceWorkspaceTarget, activeProjectId, activeProjectSection, projectSourceWorkspaceRef]);
  /** 团队执行读取最新任务授权与修订，避免授权保存后继续携带旧任务进入下一次操作。 */
  const currentDigitalTeamTask = digitalTeamTask ? (snapshot.tasks.find((task) => task.id === digitalTeamTask.id) ?? digitalTeamTask) : undefined;
  const modelSetup = useModelSetup({
    client: props.nativeConversationClient ?? null,
    settings: appShellSettings,
    onSettingsSaved: state.setAppShellSettings,
    settingsActive: activeNavTarget === 'settings' && settingsCategory === 'models',
  });
  /** 模型供应商页顶部的概览只接收各区块摘要；字段未变化时不触发重渲染。 */
  const [modelProviderSummaries, setModelProviderSummaries] = useState<ModelProviderSummaries>({});
  const reportModelProviderSummary = useCallback((id: ModelProviderSummaryId, summary: ModelProviderSummary) => {
    setModelProviderSummaries((current) => {
      const previous = current[id];
      if (
        previous &&
        previous.connected === summary.connected &&
        previous.pending === summary.pending &&
        previous.models === summary.models &&
        previous.connections === summary.connections &&
        previous.configured === summary.configured &&
        (previous.attention ?? null) === (summary.attention ?? null)
      ) {
        return current;
      }
      return { ...current, [id]: summary };
    });
  }, []);
  /** 侧栏选项与当前详情相互关联，键盘和读屏均可定位内容。 */
  const settingsPanelId = useId();
  /** 顶部已打开项目随开关即时保存，重启后按原顺序恢复。 */
  const saveOpenProjectSlots = useCallback(
    (slotProjectIds: string[]) => {
      const currentIds = appShellSettings.openProjectSlotIds ?? [];
      if (currentIds.length === slotProjectIds.length && currentIds.every((id, index) => id === slotProjectIds[index])) return;
      setAppShellSettings((current) => ({ ...current, openProjectSlotIds: slotProjectIds }));
      const client = props.nativeConversationClient?.settings;
      if (!client) return;
      void client.saveAppShellSettings({ openProjectSlotIds: slotProjectIds }).catch((error: unknown) => {
        reportApplicationError(error, { language: appShellSettings.appLanguage === 'zh-CN' ? 'zh-CN' : 'en' });
      });
    },
    [appShellSettings.openProjectSlotIds, appShellSettings.appLanguage, props.nativeConversationClient, setAppShellSettings],
  );
  /** 当前项目变化即写入本机设置，重启后恢复为活跃标签。 */
  const savedActiveProjectIdRef = useRef<string | null>(null);
  const selectedProjectId = selectedProject?.id ?? null;
  useEffect(() => {
    if (!projectRestored || savedActiveProjectIdRef.current === selectedProjectId) return;
    const firstSelection = savedActiveProjectIdRef.current === null;
    savedActiveProjectIdRef.current = selectedProjectId;
    const client = props.nativeConversationClient?.settings;
    if (!client || !selectedProjectId) return;
    /** 启动恢复的同一项目不重复写盘。 */
    if (firstSelection && appShellSettings.lastActiveProjectId === selectedProjectId) return;
    void client.saveAppShellSettings({ lastActiveProjectId: selectedProjectId }).catch((error: unknown) => {
      reportApplicationError(error, { language: appShellSettings.appLanguage === 'zh-CN' ? 'zh-CN' : 'en' });
    });
  }, [projectRestored, selectedProjectId, appShellSettings.lastActiveProjectId, appShellSettings.appLanguage, props.nativeConversationClient]);
  /** 归档筛选只作用于当前列表，不修改任何会话。 */
  const [archiveQuery, setArchiveQuery] = useState('');
  /** 恢复失败归属于归档列表，不升级为全局弹窗。 */
  const [archiveActionError, setArchiveActionError] = useState<unknown>(null);
  /** 归档会话的批量删除选择，只与当前筛选结果取交集后生效。 */
  const [selectedArchiveIds, setSelectedArchiveIds] = useState<readonly string[]>([]);
  /** 删除确认目标：单条、选中条目或当前筛选下的全部条目。 */
  const [archiveDeleteTarget, setArchiveDeleteTarget] = useState<readonly NativeConversationChoice[] | null>(null);
  /** 删除期间禁止重复提交。 */
  const [archiveDeleteBusy, setArchiveDeleteBusy] = useState(false);
  /** 任务字段的写入状态；仅提交该页拥有的偏好。 */
  const taskAutosave = useSettingsAutosave();
  /** 两个复合页共享各自页面标题处的保存反馈。 */
  const [modelSaveState, setModelSaveState] = useState<SettingsSaveState>('idle');
  /** 漏斗立即响应；复用客户端串行队列只保存该字段，不回填旧的整份设置响应。 */
  function saveSidebarConversationFilters(filters: SidebarConversationFilters): void {
    setAppShellSettings((current) => ({ ...current, sidebarConversationFilters: filters }));
    /** 本机设置与项目、任务使用同一持久数据根，重启不依赖界面缓存。 */
    const client = props.nativeConversationClient?.settings;
    if (!client) return;
    void client.saveAppShellSettings({ sidebarConversationFilters: filters }).catch((error: unknown) => {
      reportApplicationError(error, { language: appShellSettings.appLanguage === 'zh-CN' ? 'zh-CN' : 'en' });
    });
  }
  /** 手动会话分组同样独立局部保存，避免通用设置保存回滚最新分组。 */
  function saveSidebarConversationGroups(groups: SidebarConversationGroup[]): void {
    setAppShellSettings((current) => ({ ...current, sidebarConversationGroups: groups }));
    const client = props.nativeConversationClient?.settings;
    if (!client) return;
    void client.saveAppShellSettings({ sidebarConversationGroups: groups }).catch((error: unknown) => {
      reportApplicationError(error, { language: appShellSettings.appLanguage === 'zh-CN' ? 'zh-CN' : 'en' });
    });
  }
  /** 只保存任务字段排序偏好，不将退役状态维护参数附带写回。 */
  function saveTaskFields(patch: Pick<UpdateAppShellSettingsRequest, 'taskTableEnumSortOrders'>): void | Promise<boolean> {
    setAppShellSettings((current) => ({ ...current, ...patch }));
    /** 客户端串行保存，避免与通用设置互相覆盖。 */
    const client = props.nativeConversationClient?.settings;
    if (!client) return;
    return taskAutosave.save(async () => {
      await client.saveAppShellSettings(patch);
    });
  }
  /** 项目快速筛选与文字搜索同时生效。 */
  const [archiveProjectId, setArchiveProjectId] = useState('');
  /** 分页状态随列表缩短自动夹紧。 */
  const [archiveRequestedPage, setArchiveRequestedPage] = useState(1);
  /** 恢复操作保留原条目，并由归档区域承接失败原因。 */
  async function restoreArchivedConversation(conversation: NativeConversationChoice): Promise<void> {
    setArchiveActionError(null);
    try {
      await restoreTaskConversation(conversation);
    } catch (error) {
      setArchiveActionError(error);
    }
  }
  /** 单条、选中和全部删除共用同一个确认弹窗；删除失败归属于归档列表。 */
  function requestArchiveDelete(conversations: readonly NativeConversationChoice[]): void {
    if (conversations.length === 0 || archiveDeleteBusy) return;
    setArchiveActionError(null);
    setArchiveDeleteTarget(conversations);
  }
  function dismissArchiveDelete(): void {
    if (!archiveDeleteBusy) setArchiveDeleteTarget(null);
  }
  async function confirmArchiveDelete(): Promise<void> {
    const target = archiveDeleteTarget;
    if (!target || archiveDeleteBusy) return;
    setArchiveDeleteBusy(true);
    /** 先关闭自身确认框，让可能触发的工作树清理确认独占弹窗层。 */
    setArchiveDeleteTarget(null);
    try {
      await deleteArchivedConversations(target);
      setSelectedArchiveIds((current) => current.filter((id) => !target.some((conversation) => conversation.id === id)));
    } catch (error) {
      setArchiveActionError(error);
    } finally {
      setArchiveDeleteBusy(false);
    }
  }
  /** 列表变化时一次关联项目和任务，搜索时不再逐条扫描全部任务。 */
  const archiveItems = useMemo(() => {
    /** 任务编号和标题来自当前任务记录。 */
    const tasks = new Map(snapshot.tasks.map((task) => [task.id, task]));
    /** 项目名称来自当前项目记录。 */
    const projects = new Map(snapshot.projects.map((project) => [project.id, project]));
    return archivedConversations.map((conversation) => ({ conversation, task: tasks.get(conversation.workItemId ?? ''), project: projects.get(conversation.projectId) }));
  }, [archivedConversations, snapshot.tasks, snapshot.projects]);
  /** 标题、项目与任务编号使用相同的检索词。 */
  const normalizedArchiveQuery = archiveQuery.trim().toLocaleLowerCase();
  /** 空检索直接复用列表，不额外生成数组。 */
  const filteredArchives = useMemo(
    () =>
      !archiveProjectId && !normalizedArchiveQuery
        ? archiveItems
        : archiveItems.filter(
            ({ conversation, task, project }) =>
              (!archiveProjectId || conversation.projectId === archiveProjectId) &&
              (!normalizedArchiveQuery || `${conversation.title} ${task?.title ?? ''} ${task?.taskCode ?? ''} ${project?.name ?? ''}`.toLocaleLowerCase().includes(normalizedArchiveQuery)),
          ),
    [archiveItems, archiveProjectId, normalizedArchiveQuery],
  );
  // 删除某个项目最后一条记录后，不保留一个已无法从下拉菜单选择的筛选值。
  useEffect(() => {
    if (archivedConversationLoadState !== 'ready' || !archiveProjectId || archiveItems.some(({ conversation }) => conversation.projectId === archiveProjectId)) return;
    setArchiveProjectId('');
    setSelectedArchiveIds([]);
    setArchiveRequestedPage(1);
  }, [archiveItems, archiveProjectId, archivedConversationLoadState]);
  /** 当前展示页始终对应有效记录范围。 */
  const archivePage = settingsPage(filteredArchives.length, archiveRequestedPage);
  /** 选择只保留仍匹配筛选的条目，避免隐藏项被批量删除。 */
  const selectedArchiveIdSet = useMemo(() => new Set(selectedArchiveIds), [selectedArchiveIds]);
  const selectedArchiveConversations = useMemo(() => filteredArchives.filter(({ conversation }) => selectedArchiveIdSet.has(conversation.id)).map(({ conversation }) => conversation), [filteredArchives, selectedArchiveIdSet]);
  const normalizedSettingsQuery = settingsSearchQuery.trim().toLocaleLowerCase();
  const { navigation, ready: pluginsReady, source: sourcePlugin } = useOfficialWorkbench();
  const menuItems = useMemo(() => sidebarMenuItems(appShellSettings.appLanguage === 'zh-CN', navigation), [appShellSettings.appLanguage, navigation]);
  /** 每个设置入口绑定语义图标，复用既有线性图标库与导航结构。 */
  const settingsGroups = [
    {
      group: settingsWorkspaceCopy.sectionGroups.personal,
      items: [
        ['general', settingsWorkspaceCopy.categories.general, SlidersHorizontalIcon],
        ['menu-bar', settingsWorkspaceCopy.categories['menu-bar'], ChartBarIcon],
        ['memory', settingsWorkspaceCopy.categories.memory, BrainIcon],
        ['network', settingsWorkspaceCopy.categories.network, GlobeIcon],
      ],
    },
    {
      group: settingsWorkspaceCopy.sectionGroups.workspace,
      items: [
        ['projects', settingsWorkspaceCopy.categories.projects, FolderIcon],
        ['tasks', settingsWorkspaceCopy.categories.tasks, ListChecksIcon],
      ],
    },
    {
      group: settingsWorkspaceCopy.sectionGroups.integrations,
      items: [
        ['models', settingsWorkspaceCopy.categories.models, CubeIcon],
        ['usage', settingsWorkspaceCopy.categories.usage, ChartBarIcon],
        ['runtime', settingsWorkspaceCopy.categories.runtime, PlugsConnectedIcon],
        ['browser', settingsWorkspaceCopy.categories.browser, BrowserIcon],
        // IM 接入名称同时用于侧栏展示与设置搜索。
        ['im', appShellSettings.appLanguage === 'zh-CN' ? 'IM 接入' : 'IM Integrations', ChatCircleDotsIcon],
        ['zentao', settingsWorkspaceCopy.categories.zentao, PuzzlePieceIcon],
      ],
    },
    {
      group: settingsWorkspaceCopy.sectionGroups.coding,
      items: [
        ['agents', settingsWorkspaceCopy.categories.agents, FileTextIcon],
        ['commands', settingsWorkspaceCopy.categories.commands, CommandIcon],
        ['terminal', settingsWorkspaceCopy.categories.terminal, TerminalIcon],
      ],
    },
    {
      group: settingsWorkspaceCopy.sectionGroups.maintenance,
      items: [
        ['release', settingsWorkspaceCopy.categories.release, ArrowCircleUpIcon],
        ['evolution', settingsWorkspaceCopy.categories.evolution, SparkleIcon],
        ['data', settingsWorkspaceCopy.categories.data, DatabaseIcon],
      ],
    },
  ] as Array<{ group: string; items: Array<[SettingsCategory, string, Icon]> }>;
  const settingsKeywords: Partial<Record<SettingsCategory, string>> = {
    general: `侧边功能菜单 侧边栏 侧边菜单 侧栏 sidebar menu ${menuItems.map((item) => item.label).join(' ')}`,
    projects: '删除项目 重命名 delete rename',
    agents: 'AGENTS.md 全局规则 global rules',
  };
  const visibleSettingsGroups = settingsGroups
    .map((group) => ({
      ...group,
      items: group.items.filter(([id, label]) => !normalizedSettingsQuery || `${group.group} ${label} ${id} ${settingsKeywords[id] ?? ''}`.toLocaleLowerCase().includes(normalizedSettingsQuery)),
    }))
    .filter((group) => group.items.length > 0);
  const visibleSettingsItems = visibleSettingsGroups.flatMap((group) => group.items);
  const CreateTaskDialog = activeNavTarget === 'plan' ? PlanTaskCreateModal : TaskCreateModal;
  const settingsNavigationTabStop = visibleSettingsItems.some(([id]) => id === settingsCategory) ? settingsCategory : visibleSettingsItems[0]?.[0];
  const sourceUrl = sourcePlugin?.entry;
  const ProjectSourceWorkspace = useMemo(() => (sourceUrl ? lazy(() => import('../../code/sourcePluginHost.js').then((module) => module.activateSource(sourceUrl))) : null), [sourceUrl]);
  const gitEntry = navigation?.find((item) => item.surface === 'project.git');
  const sourceEntry = navigation?.find((item) => item.surface === 'project.source');
  const projectViewActive = activeNavTarget === 'projects' || activeNavTarget === 'conversations';
  const projectSessionSourceListVisible = projectViewActive && Boolean(selectedProject) && activeProjectSection === 'sessions';
  const sessionCodexParityVisible = projectSessionSourceListVisible;
  const checkLocation = props.commandClient?.projects.checkProjectLocation;
  const location = useProjectLocation(activeNavTarget === 'projects' || activeNavTarget === 'conversations' ? selectedProject : undefined, checkLocation);
  const locationUpdate = props.onUpdateProject;
  const locationNotice =
    selectedProject && location.issue?.reason && checkLocation && locationUpdate ? (
      <ProjectLocationNotice
        key={selectedProject.id + selectedProject.localPath}
        projects={orderedProjects}
        issue={location.issue}
        project={selectedProject}
        check={checkLocation}
        choose={props.onChooseProjectDirectory}
        ignore={location.ignore}
        zh={appShellSettings.appLanguage === 'zh-CN'}
        confirm={async (preview, name) => {
          const change = await locationUpdate(selectedProject.id, { name, localPath: preview.path, relocationToken: preview.token, mergedProjectId: preview.owner?.id });
          state.setSnapshot(change);
          state.setHomeRefreshRevision((value) => value + 1);
        }}
      />
    ) : null;

  /** 项目工具与源码工作区共用应用语言。 */
  const codeWorkspaceZh = appShellSettings.appLanguage === 'zh-CN';
  /** 旧项目的工作树目标不能覆盖新项目源码，目录身份始终跟随所属项目。 */
  const activeSourceTarget = sourceWorkspaceTarget?.ownerProjectId === selectedProject?.id && activeProjectSection === 'code' && (activeNavTarget === 'projects' || activeNavTarget === 'conversations') ? sourceWorkspaceTarget : null;
  /** 工具只绑定当前选中的真实项目，临时会话不提供项目操作。 */
  const projectToolsVisible = Boolean(selectedProject && !isManagedWorkspaceId(selectedProject.id));
  /** 搜索入口和平台快捷键共用弹窗状态，项目范围在弹窗内选择。 */
  const [searchOpen, setSearchOpen] = useState(false);
  /** 更新入口先展示当前版本的更新日志，再由主进程执行既有安全更新动作。 */
  const [automaticUpdateDialogOpen, setAutomaticUpdateDialogOpen] = useState(false);
  const startupUpdatePrompted = useRef(false);
  useEffect(() => {
    if (!automaticUpdateIndicator || automaticUpdateIndicator.phase === 'idle') {
      setAutomaticUpdateDialogOpen(false);
    } else if (automaticUpdateIndicator.promptOnStartup && !startupUpdatePrompted.current && !isStandaloneSettingsWindow()) {
      // 下载进度与就绪状态共用一次提示，选“稍后”后仍可从侧栏主动打开。
      startupUpdatePrompted.current = true;
      setAutomaticUpdateDialogOpen(true);
    }
  }, [automaticUpdateIndicator]);
  function openAutomaticUpdate(): void {
    if (automaticUpdateIndicator && automaticUpdateIndicator.phase !== 'idle') {
      setAutomaticUpdateDialogOpen(true);
      return;
    }
    void checkReleaseUpdate();
  }
  /** 侧栏按用户发言关键词检索当前项目，与右上角全局搜索相互独立。 */
  const [messageSearchOpen, setMessageSearchOpen] = useState(false);
  /** 搜索弹窗首次打开后再加载，关闭后保持挂载以保留检索词。 */
  const [workspaceSearchMounted, setWorkspaceSearchMounted] = useState(false);
  const [messageSearchMounted, setMessageSearchMounted] = useState(false);
  useEffect(() => {
    if (searchOpen) setWorkspaceSearchMounted(true);
  }, [searchOpen]);
  useEffect(() => {
    if (messageSearchOpen) setMessageSearchMounted(true);
  }, [messageSearchOpen]);
  /** 所有项目源码搜索结果共用文件导航与未保存保护。 */
  function openSourceMatch(project: ProjectRecord, match: ProjectSourceContentMatch): void {
    if (activeSourceTarget?.project.id === project.id) {
      void projectSourceWorkspaceRef.current?.openFile(match.relativePath, match.line, match.column);
      return;
    }
    if (!sourceEntry) {
      reportApplicationError(new Error(codeWorkspaceZh ? '请先在插件市场安装并启用 Astra 源码。' : 'Install and enable Astra Source first.'), { language: codeWorkspaceZh ? 'zh-CN' : 'en' });
      return;
    }
    setPendingGlobalSource({ projectId: project.id, relativePath: match.relativePath, line: match.line, column: match.column });
    openProjectSection(project, 'code', 'source');
  }
  useEffect(() => {
    /** 使用平台常见的项目内容查找快捷键，不覆盖输入框的普通查找。 */
    function openWorkspaceSearch(event: KeyboardEvent): void {
      if (event.defaultPrevented || event.isComposing || event.repeat || !event.shiftKey || event.altKey || event.key.toLowerCase() !== 'f') return;
      if (!(isMacOSPlatform() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return;
      // 已有弹窗保持其键盘边界，避免跨模态层启动新的搜索。
      if (document.querySelector('[aria-modal="true"]:not([aria-hidden="true"])')) return;
      event.preventDefault();
      setSearchOpen(true);
    }
    window.addEventListener('keydown', openWorkspaceSearch);
    return () => window.removeEventListener('keydown', openWorkspaceSearch);
  }, []);
  /** 源码继续占用主页面；Git 打开不影响此页面的挂载状态。 */
  const sourceVisible = !!sourceEntry && (activeNavTarget === 'projects' || activeNavTarget === 'conversations') && activeProjectSection === 'code';
  /** 源码目录沿用 Git 工作台的文件状态快照。 */
  const [projectCodeGitSnapshot, setProjectCodeGitSnapshot] = useState<ProjectGitFileStatusSnapshot | null>(null);
  /** 项目终端按项目共享，同一项目内所有会话共用同一组终端。 */
  const [terminalOpen, setTerminalOpen] = useProjectTerminalVisibility(selectedProject?.id);
  const gitDisabled = gitToolDisabled() || !props.nativeConversationClient;
  const gitVisible = projectViewActive && projectToolsVisible && !gitDisabled && projectGitOpen;
  const projectTerminalOpen = Boolean(projectViewActive && projectToolsVisible && props.commandClient && terminalOpen && !gitVisible);
  const activeTool = gitVisible ? 'git' : projectTerminalOpen ? 'terminal' : null;
  function closeBottomPanel() {
    closeProjectGit();
    setTerminalOpen(false);
    document.querySelector<HTMLElement>(`[data-project-tool="${activeTool}"]`)?.focus({ preventScroll: true });
  }
  /** 终端与列表和正文共用项目网格，跨列停靠。 */
  const [terminalHost, setTerminalHost] = useState<HTMLDivElement | null>(null);
  /** 终端与 Git 共用底部区域，后打开的一方收起另一方。 */
  const previousTerminalOpenRef = useRef(terminalOpen);
  const previousProjectGitOpenRef = useRef(projectGitOpen);
  useEffect(() => {
    if (terminalOpen && !previousTerminalOpenRef.current && projectGitOpen) closeProjectGit();
    else if (projectGitOpen && !previousProjectGitOpenRef.current && terminalOpen) setTerminalOpen(false);
    previousTerminalOpenRef.current = terminalOpen;
    previousProjectGitOpenRef.current = projectGitOpen;
  }, [terminalOpen, projectGitOpen, closeProjectGit, setTerminalOpen]);
  /** 会话主动打开文件或网页时，释放底部工具占用的原生显示区域。 */
  const revealSessionContext = useCallback(() => {
    closeProjectGit();
    setTerminalOpen(false);
  }, [closeProjectGit, setTerminalOpen]);
  /** 命令内容按调用项目取值，背景页面保持原位。 */
  const commandsProject = snapshot.projects.find((project) => project.id === projectCommandsProjectId);
  /** 右侧入口、原有导航与草稿保护不另存项目身份。 */
  useEffect(() => {
    const open = () => {
      closeProjectGit();
      setSettingsCategory('models');
      handleMainNavigate('settings');
    };
    window.addEventListener('astra:open-model-settings', open);
    return () => window.removeEventListener('astra:open-model-settings', open);
  }, [closeProjectGit, setSettingsCategory, handleMainNavigate]);
  useEffect(() => {
    if (pluginsReady && !sourceEntry && selectedProject && activeProjectSection === 'code' && projectViewActive) openProjectSection(selectedProject, 'sessions');
  }, [pluginsReady, sourceEntry, selectedProject, activeProjectSection, projectViewActive, openProjectSection]);
  useEffect(() => {
    if (gitDisabled && projectGitOpen) closeProjectGit();
  }, [gitDisabled, projectGitOpen, closeProjectGit]);
  const projectToolRail = (
    <nav className="project-workspace-tool-rail" hidden={!projectViewActive || !projectToolsVisible} data-workspace-tool-slot="right" aria-label={codeWorkspaceZh ? '工作区工具' : 'Workspace tools'}>
      {projectToolsVisible && selectedProject ? (
        <>
          {!gitDisabled && gitEntry?.placement !== 'left' && (
            <Button
              unstyled
              type="button"
              className={projectGitOpen ? 'is-active' : ''}
              onClick={toggleProjectGit}
              aria-label={platformShortcutLabel((gitEntry?.title ?? 'Git') + ' (⌘2)')}
              data-icon-tooltip={platformShortcutLabel((gitEntry?.title ?? 'Git') + ' (⌘2)')}
              aria-keyshortcuts={`${isMacOSPlatform() ? 'Meta' : 'Control'}+2`}
              data-project-tool="git"
              aria-expanded={projectGitOpen}
              aria-controls="project-tool-panel"
            >
              <WorkspaceIcon name="branch" size={20} weight="duotone" />
            </Button>
          )}
          {sourceEntry?.placement === 'right' && (
            <Button
              unstyled
              type="button"
              className={sourceVisible ? 'is-active' : ''}
              onClick={() => openProjectSection(selectedProject, 'code', 'source')}
              aria-label={platformShortcutLabel(codeWorkspaceZh ? '源码（⌘3）' : 'Source (⌘3)')}
              data-icon-tooltip={platformShortcutLabel(codeWorkspaceZh ? '源码（⌘3）' : 'Source (⌘3)')}
              aria-keyshortcuts={`${isMacOSPlatform() ? 'Meta' : 'Control'}+3`}
              data-project-tool="source"
              aria-current={sourceVisible ? 'page' : undefined}
            >
              <WorkspaceIcon name="source" size={20} weight="duotone" />
            </Button>
          )}
          <Button
            unstyled
            type="button"
            className={projectCommandsProjectId === selectedProject.id ? 'is-active' : ''}
            disabled={!props.commandClient}
            onClick={() => openProjectCommands(selectedProject.id)}
            aria-label={platformShortcutLabel(codeWorkspaceZh ? '命令（⌘4）' : 'Commands (⌘4)')}
            data-icon-tooltip={platformShortcutLabel(codeWorkspaceZh ? '命令（⌘4）' : 'Commands (⌘4)')}
            aria-keyshortcuts={`${isMacOSPlatform() ? 'Meta' : 'Control'}+4`}
            data-project-tool="commands"
            aria-haspopup="dialog"
            aria-expanded={projectCommandsProjectId === selectedProject.id}
          >
            <WorkspaceIcon name="commands" size={20} weight="duotone" />
          </Button>
          {props.commandClient ? (
            <WorkspaceTerminal
              key={selectedProject.id}
              project={selectedProject}
              client={props.commandClient}
              language={appShellSettings.appLanguage}
              dockHost={terminalHost}
              open={projectTerminalOpen}
              onOpenChange={(open) => {
                if (open) closeProjectGit();
                setTerminalOpen(open);
              }}
            />
          ) : (
            <Button unstyled type="button" disabled aria-label={codeWorkspaceZh ? '终端' : 'Terminal'} data-icon-tooltip={codeWorkspaceZh ? '终端' : 'Terminal'} data-project-tool="terminal">
              <WorkspaceIcon name="terminal" size={20} weight="duotone" />
            </Button>
          )}
        </>
      ) : null}
    </nav>
  );

  /** 项目内的会话按直接关联的工作项聚合，供计划页查看与继续；与侧栏分组一致。 */
  const planConversationsByTask = useMemo(() => {
    const collected = new Map<string, Map<string, NativeConversationChoice>>();
    const add = (conversation: NativeConversationChoice): void => {
      if (conversation.archived || !conversation.workItemId) return;
      const key = conversation.workItemId;
      const byId = collected.get(key) ?? new Map<string, NativeConversationChoice>();
      byId.set(conversation.id, conversation);
      collected.set(key, byId);
    };
    for (const group of nativeConversationGroups) {
      // 项目目录和任务目录可能有短暂不同步，合并去重才能完整识别已归属会话。
      for (const conversation of group.conversations ?? []) add(conversation);
      for (const task of group.tasks) for (const conversation of task.conversations) add(conversation);
    }
    return new Map([...collected].map(([workItemId, byId]) => [workItemId, [...byId.values()]] as const));
  }, [nativeConversationGroups]);

  /** 搜索结果与计划页统一打开需求/任务详情抽屉，不再跳转项目任务列表。 */
  async function appendKnowledgeReferenceToTask(projectId: string, taskId: string, markdown: string): Promise<void> {
    const client = props.commandClient;
    if (!client) throw new Error('任务服务尚未连接。');
    const latest = await client.loadTask(taskId);
    if (latest.id !== taskId || latest.projectId !== projectId || !latest.updatedAt || Reflect.get(latest, 'archived')) {
      throw new Error(appShellSettings.appLanguage === 'zh-CN' ? '目标任务已移动、归档或不可用，请重新选择。' : 'The task was moved, archived or is no longer available.');
    }
    if (typeof latest.note !== 'string') {
      throw new Error(appShellSettings.appLanguage === 'zh-CN' ? '没有读到完整的任务备注，未保存引用，请重试。' : 'The full task note could not be read. The reference was not saved; try again.');
    }
    const note = appendKnowledgeReferenceText(latest.note, markdown);
    if (note !== latest.note) {
      const updated = await client.updateTask(taskId, { note, expectedUpdatedAt: latest.updatedAt });
      mergeTaskRecord({ ...updated, note });
    }
    void openTaskDetailPane(taskId);
  }

  function openSearchedTask(taskId: string, projectId: string): void {
    /** 项目以现有排序目录为准，已删除的结果不再打开。 */
    const project = orderedProjects.find((candidate) => candidate.id === projectId);
    if (!project) return;
    void openTaskDetailPane(taskId);
  }

  function openPlannedTask(task: TaskRecord): void {
    const project = snapshot.projects.find((item) => item.id === task.projectId);
    if (!project) return;
    mergeTaskRecord(task);
    void openTaskDetailPane(task.id);
  }

  /** 日程页在当前项目上下文中打开事项，关闭抽屉后恢复原项目。 */
  function openScheduledPlan(task: TaskRecord): void {
    const project = snapshot.projects.find((item) => item.id === task.projectId);
    if (!project) return;
    mergeTaskRecord(task);
    void openTaskDetailPane(task.id, 'side_peek', { returnToProjectId: activeProjectId });
  }

  /** 搜索提示与读屏名称共用平台快捷键。 */
  const workspaceSearchLabel = platformShortcutLabel(codeWorkspaceZh ? '搜索（⇧⌘F）' : 'Search (⇧⌘F)');
  /** 标题栏沿用全局搜索和现有快捷键。 */
  const workspaceSearchTrigger = (
    <Button
      unstyled
      type="button"
      className={`project-workspace-search-trigger${searchOpen ? ' is-active' : ''}`}
      onClick={() => setSearchOpen(true)}
      aria-label={workspaceSearchLabel}
      data-icon-tooltip={workspaceSearchLabel}
      aria-keyshortcuts={`${isMacOSPlatform() ? 'Meta' : 'Control'}+Shift+F`}
      data-project-tool="search"
      aria-haspopup="dialog"
      aria-expanded={searchOpen}
    >
      <WorkspaceIcon name="search" size={16} weight="duotone" />
      <span>{codeWorkspaceZh ? '全局搜索' : 'Search everywhere'}</span>
      <kbd>{platformShortcutLabel('⇧⌘F')}</kbd>
    </Button>
  );

  /** Windows 桌面宿主使用自定义标题栏，其余平台保留系统窗口边框。 */
  const customWindowsTitleBar = hasDesktopWindowsTitleBar();
  /** 会话与停靠侧栏中的命令详情共用工作台弹窗。 */
  const workspace = (
    <main
      className={`astra-shell ai-native-shell macos-ai-app${isMacOSPlatform() ? '' : ' astra-platform-windows'}${customWindowsTitleBar ? ' astra-windows-custom-titlebar' : ''} codex-thread-workbench workspace-product-shell theme-${appShellSettings.appearance}${activeNavTarget === 'settings' ? ' settings-dedicated-shell' : ''}${activeNavTarget === 'settings' && isStandaloneSettingsWindow() ? ' settings-standalone-window' : ''}${activeNavTarget === 'skills' ? ' skills-dedicated-shell' : ''}${['digital-collaboration', 'digital-teams'].includes(activeNavTarget) ? ' digital-teams-dedicated-shell' : ''}${activeNavTarget === 'automations' ? ' automations-dedicated-shell' : ''}${sessionCodexParityVisible ? ' session-codex-parity-v1' : ''}${projectSessionSourceListVisible ? ' project-session-source-list-shell' : ''} project-navigation-rail-shell`}
      data-theme={appShellSettings.appearance}
      data-language={appShellSettings.appLanguage}
      data-project-tools-visible="true"
      data-project-sidebar-resizing={projectSidebarResizing ? 'true' : 'false'}
      style={projectSidebarShellStyle}
      lang={uiCopy.documentLang}
      aria-label={uiCopy.shellAriaLabel}
      onPointerDown={handleWindowDragPointerDown}
    >
      <MotionPresence>
        {knowledgeReference ? (
          <Suspense fallback={null}>
            {knowledgeReference.kind === 'open' ? (
              <KnowledgeReferenceViewer
                key={JSON.stringify(knowledgeReference.reference)}
                reference={knowledgeReference.reference}
                client={props.commandClient?.knowledge}
                zh={appShellSettings.appLanguage === 'zh-CN'}
                onClose={() => setKnowledgeReference(undefined)}
                onBrowse={(citation) => {
                  setKnowledgeReference(undefined);
                  setKnowledgeSource(citation);
                  handleMainNavigate('knowledge');
                }}
              />
            ) : props.commandClient?.knowledge ? (
              <KnowledgeReferenceDialog
                citation={knowledgeReference.citation}
                destination={knowledgeReference.destination}
                client={props.commandClient.knowledge}
                zh={appShellSettings.appLanguage === 'zh-CN'}
                projects={snapshot.projects.filter((project) => !isManagedWorkspaceId(project.id))}
                initialProjectId={activeProjectId}
                loadTasks={props.commandClient.loadTasks}
                onConversation={openKnowledgeConversationDraft}
                onNewTask={(projectId, markdown) => {
                  openTaskCreateModal(null, { projectId, taskType: 'task', chooseProject: true });
                  setTaskCreateForm((current) => ({ ...current, note: markdown, knowledgeReferenceTitle: knowledgeReference.citation.title }));
                }}
                onTask={appendKnowledgeReferenceToTask}
                onClose={() => setKnowledgeReference(undefined)}
              />
            ) : null}
          </Suspense>
        ) : null}
      </MotionPresence>
      {workspaceSearchMounted ? (
        <Suspense fallback={null}>
          <LazyWorkspaceSearch
            sourceWorkspace={activeSourceTarget}
            projects={orderedProjects}
            tasks={snapshot.tasks}
            conversationGroups={nativeConversationGroups}
            loadTaskSearchPage={props.nativeConversationClient?.tasks.loadTaskSummaries}
            searchConversationContent={props.nativeConversationClient?.conversations.searchConversationContent}
            loadConversationGroups={props.nativeConversationClient?.conversations.loadProjectConversationChoiceGroups}
            knowledgeClient={props.commandClient?.knowledge}
            gitSnapshot={projectCodeGitSnapshot}
            open={searchOpen}
            language={appShellSettings.appLanguage}
            onClose={() => setSearchOpen(false)}
            onOpenProject={(project) => openProjectSection(project, 'sessions')}
            onOpenTask={openSearchedTask}
            onOpenConversation={(conversation) => selectNativeConversation(conversation)}
            onOpenKnowledgeMatch={(match, libraryName) => {
              setKnowledgeSource({ libraryId: match.libraryId, documentId: match.documentId, revision: match.revision, passage: match.passage, title: match.title, libraryName, excerpt: match.excerpt });
              handleMainNavigate('knowledge');
            }}
            onOpenSourceMatch={openSourceMatch}
          />
        </Suspense>
      ) : null}
      {messageSearchMounted ? (
        <Suspense fallback={null}>
          <LazyProjectMessageSearchDialog
            open={messageSearchOpen}
            project={selectedProject ?? null}
            conversationGroups={nativeConversationGroups}
            searchUserMessages={props.nativeConversationClient?.conversations.searchUserMessages}
            language={appShellSettings.appLanguage}
            onClose={() => setMessageSearchOpen(false)}
            onOpenConversation={(conversation) => selectNativeConversation(conversation)}
          />
        </Suspense>
      ) : null}
      <MotionPresence>
        {automaticUpdateDialogOpen && automaticUpdateIndicator && automaticUpdateIndicator.phase !== 'idle' ? (
          <Suspense fallback={null}>
            <LazyAutomaticUpdateDialog
              state={automaticUpdateIndicator}
              language={appShellSettings.appLanguage}
              releaseBaseUrl={astraReleaseBaseUrl}
              releaseRepository={astraDistribution.repository}
              releaseTagPrefix={astraDistribution.releaseTagPrefix}
              onClose={() => setAutomaticUpdateDialogOpen(false)}
            />
          </Suspense>
        ) : null}
      </MotionPresence>
      <MotionPresence>
        {commandsProject && props.commandClient ? (
          <Suspense fallback={null}>
            <ProjectCommandDialog key={commandsProject.id} project={commandsProject} projects={orderedProjects} client={props.commandClient} language={appShellSettings.appLanguage} onClose={() => setProjectCommandsProjectId(null)} />
          </Suspense>
        ) : null}
      </MotionPresence>
      <MotionPresence>
        {commandRunTarget && commandRunProject && props.commandClient ? (
          <Suspense fallback={null}>
            <ProjectCommandDialog
              key={commandRunTarget.id}
              project={commandRunProject}
              projects={orderedProjects}
              client={props.commandClient}
              language={appShellSettings.appLanguage}
              initialRunId={commandRunTarget.id}
              onRunDetailVisible={setVisibleNotificationCommandRun}
              onClose={() => setCommandRunTarget(null)}
            />
          </Suspense>
        ) : null}
      </MotionPresence>
      <Suspense fallback={null}>
        <MotionPresence>{modelSetup.step ? <ModelSetupDialog controller={modelSetup} /> : null}</MotionPresence>
      </Suspense>
      {/* 删除确认属于工作台公共操作，会话中的任务详情也必须能立即显示。 */}
      <MotionPresence>
        {currentProjectTasks.find((task) => task.id === taskDeleteDialogTaskId) ? (
          <TaskDeleteRelationshipDialog
            task={currentProjectTasks.find((task) => task.id === taskDeleteDialogTaskId)}
            allTasks={currentProjectTasks}
            busy={updatingTaskBusy}
            language={appShellSettings.appLanguage}
            onCancel={() => setTaskDeleteDialogTaskId(null)}
            onConfirm={(input) => {
              if (taskDeleteDialogTaskId) return deleteTaskWithRelationshipStrategy(taskDeleteDialogTaskId, input);
            }}
          />
        ) : null}
      </MotionPresence>
      <MotionPresence>
        {Boolean(taskGitMergeTaskId) && (snapshot.tasks.find((task) => task.id === taskGitMergeTaskId) ?? null) ? (
          <Suspense fallback={null}>
            <LazyTaskGitMergeModal
              open={Boolean(taskGitMergeTaskId)}
              language={appShellSettings.appLanguage}
              task={snapshot.tasks.find((task) => task.id === taskGitMergeTaskId) ?? null}
              projectName={snapshot.projects.find((project) => project.id === snapshot.tasks.find((task) => task.id === taskGitMergeTaskId)?.projectId)?.name}
              currentConversationWorkspaceId={selectedNativeConversation?.workItemId === taskGitMergeTaskId ? selectedNativeConversation.workspaceId : null}
              refreshRevision={taskGitDeliveryRevision}
              client={props.nativeConversationClient ?? null}
              executionReady={executionHostSupportsConversationSource(props.executionHostTransition, 'conflict_resolution')}
              onQueueConflictAiStart={persistPendingConflictAiStart}
              onChanged={() => (taskGitMergeTaskId ? Promise.all([refreshNativeConversationChoices(taskGitMergeTaskId), refreshOpenTaskEvents(taskGitMergeTaskId)]).then(() => undefined) : Promise.resolve())}
              onOpenConversation={(taskId, conversationId) => openTaskConflictAiConversation(taskId, conversationId)}
              onClose={() => {
                // 关闭后再刷新共享快照，避免提交过程中重置交付弹窗的文件选择。
                if (taskGitMergeTaskId) taskGitDeliveryChangedRef.current(taskGitMergeTaskId);
                setTaskGitMergeTaskId(null);
              }}
            />
          </Suspense>
        ) : null}
      </MotionPresence>
      <MotionPresence>
        {taskDetailPaneTask && taskDetailPresentation === 'side_peek' ? (
          <WorkspaceDrawer
            presentation="floating"
            backdrop="dimmed"
            size="standard"
            label={taskDetailPresentationLabel}
            backdropLabel={taskWorkspaceCopy.detailPaneBackdrop}
            closeLabel={taskWorkspaceCopy.detailPaneClose}
            className="task-detail-floating-drawer"
            portalStyle={workspaceDrawerPortalStyle}
            onClose={closeTaskDetail}
          >
            {renderTaskDetailPaneContent()}
          </WorkspaceDrawer>
        ) : null}
      </MotionPresence>
      <MotionPresence>
        {taskDetailPaneTask && taskDetailPresentation === 'center_peek' ? (
          <ModalPortal rootClassName="task-detail-center-portal" backdropClassName="task-detail-center-backdrop" onDismiss={closeTaskDetail} role="dialog" aria-label={taskDetailPresentationLabel}>
            <section className="task-detail-center-dialog" data-modal-surface="dialog">
              <header className="task-detail-presentation-header">
                <strong>{taskDetailPresentationLabel}</strong>
                <Button variant="secondary" size="compact" onClick={closeTaskDetail} aria-label={taskWorkspaceCopy.detailPaneClose}>
                  {appShellSettings.appLanguage === 'zh-CN' ? '关闭' : 'Close'}
                </Button>
              </header>
              {renderTaskDetailPaneContent()}
            </section>
          </ModalPortal>
        ) : null}
      </MotionPresence>

      <div className="window-drag-strip" aria-hidden="true">
        {activeNavTarget === 'settings' && isStandaloneSettingsWindow() ? (appShellSettings.appLanguage === 'zh-CN' ? '设置' : 'Settings') : null}
      </div>
      {/* 常规连接和同步不占用全局提示；只有列表可能过期时说明数据新鲜度。 */}
      {nativeConversationStatusSyncState === 'stale' || nativeConversationStatusSyncState === 'reconnecting' || nativeConversationBackgroundStale ? (
        <output className="conversation-status-sync-indicator" data-state={nativeConversationStatusSyncState === 'connected' ? 'stale' : nativeConversationStatusSyncState} role="status" aria-live="polite" aria-atomic="true">
          <span>
            {nativeConversationBackgroundStale && nativeConversationStatusSyncState === 'connected'
              ? appShellSettings.appLanguage === 'zh-CN'
                ? '部分后台项目会话状态可能过期，正在自动恢复'
                : 'Some background project conversations may be outdated. Recovering automatically.'
              : appShellSettings.appLanguage === 'zh-CN'
                ? '会话列表可能不是最新状态，正在自动恢复'
                : 'The conversation list may be outdated. Recovering automatically.'}
          </span>
        </output>
      ) : null}
      {storageRecoveryFault ? (
        <InlineRecoveryPrompt
          className="storage-recovery-prompt"
          title={
            storageRecoveryFault.phase === 'failed'
              ? appShellSettings.appLanguage === 'zh-CN'
                ? '存储恢复未完成'
                : 'Storage recovery did not complete'
              : appShellSettings.appLanguage === 'zh-CN'
                ? '存储已停止写入'
                : 'Storage writes have stopped'
          }
          body={
            appShellSettings.appLanguage === 'zh-CN'
              ? storageRecoveryFault.readsAvailable
                ? 'Astra 仍可读取现有数据。检查通过后将重启全部相关进程。'
                : 'Astra 已停止读写。检查通过后将重启全部相关进程。'
              : storageRecoveryFault.readsAvailable
                ? 'Existing data is still readable. Astra will restart all related processes after the check succeeds.'
                : 'Reads and writes have stopped. Astra will restart all related processes after the check succeeds.'
          }
          actions={[
            {
              label:
                storageRecoveryFault.phase === 'running'
                  ? appShellSettings.appLanguage === 'zh-CN'
                    ? '正在检查'
                    : 'Checking'
                  : storageRecoveryFault.phase === 'failed'
                    ? appShellSettings.appLanguage === 'zh-CN'
                      ? '重新检查'
                      : 'Check again'
                    : appShellSettings.appLanguage === 'zh-CN'
                      ? '检查并重启'
                      : 'Check and restart',
              onAction: () => void runStorageRecoveryPreflightAndRestart(),
              busy: storageRecoveryFault.phase === 'running',
              disabled: storageRecoveryFault.phase === 'running',
            },
          ]}
        />
      ) : null}
      <MotionPresence>
        {projectCreateDialogOpen ? (
          <ProjectCreateDialog
            open={projectCreateDialogOpen}
            form={projectCreateForm}
            busy={creatingProjectBusy}
            directoryBusy={projectDirectoryChoosing}
            error={projectCreateError}
            copy={uiCopy.sidebar}
            onNameChange={(name) => {
              setProjectCreateForm((current) => ({ ...current, name }));
              if (projectCreateError) setProjectCreateError(undefined);
            }}
            onStartTemporary={() => prepareNewConversationDraft(true)}
            onChooseDirectory={() => chooseProjectDirectoryForCreate()}
            onClose={closeProjectCreateDialog}
            onSubmit={(event) => createCurrentProject(event)}
          />
        ) : null}
      </MotionPresence>
      <MotionPresence>
        {taskTerminalCleanupConfirmation ? (
          <TaskTerminalCleanupDialog
            confirmation={taskTerminalCleanupConfirmation}
            language={appShellSettings.appLanguage}
            onCancel={() => resolveTaskTerminalCleanupConfirmation(false)}
            onConfirm={() => resolveTaskTerminalCleanupConfirmation(true)}
          />
        ) : null}
      </MotionPresence>
      <MotionPresence>
        {archiveDeleteTarget ? (
          <ModalPortal
            rootClassName="settings-archive-delete-dialog-portal-root"
            backdropClassName="settings-archive-delete-dialog-backdrop"
            dismissDisabled={archiveDeleteBusy}
            onDismiss={dismissArchiveDelete}
            role="alertdialog"
            aria-labelledby="settings-archive-delete-dialog-title"
            aria-describedby="settings-archive-delete-dialog-description"
          >
            <div className="settings-archive-delete-dialog astra-solid-form-surface">
              <header className="settings-archive-delete-dialog-header">
                <strong id="settings-archive-delete-dialog-title">{settingsWorkspaceCopy.data.archivedDeleteDialogTitle}</strong>
              </header>
              <div className="settings-archive-delete-dialog-body">
                <p id="settings-archive-delete-dialog-description">{settingsWorkspaceCopy.data.archivedDeleteDialogDescription(archiveDeleteTarget.length)}</p>
              </div>
              <footer className="settings-archive-delete-dialog-footer">
                <Button variant="secondary" size="regular" onClick={dismissArchiveDelete} disabled={archiveDeleteBusy}>
                  {settingsWorkspaceCopy.data.archivedDeleteDialogCancel}
                </Button>
                <Button type="button" variant="danger" size="regular" busy={archiveDeleteBusy} disabled={archiveDeleteBusy} onClick={() => void confirmArchiveDelete()}>
                  {archiveDeleteBusy ? settingsWorkspaceCopy.data.archivedDeleteDialogBusy : settingsWorkspaceCopy.data.archivedDeleteDialogConfirm(archiveDeleteTarget.length)}
                </Button>
              </footer>
            </div>
          </ModalPortal>
        ) : null}
      </MotionPresence>
      <MotionPresence>
        {sourceWorkspaceLeaveDialogOpen ? (
          <TaskTableLayoutDecisionDialog
            open={sourceWorkspaceLeaveDialogOpen}
            title={appShellSettings.appLanguage === 'zh-CN' ? (globalAgentSettingsDirty ? '全局规则尚未保存' : '代码修改尚未保存') : 'Changes have not been saved'}
            description={appShellSettings.appLanguage === 'zh-CN' ? '未保存的修改会丢失。请保存、放弃修改，或取消本次操作。' : 'Unsaved changes will be lost. Save, discard changes, or cancel this action.'}
            busy={sourceWorkspaceSaveBusy}
            actions={[
              { id: 'cancel-source-leave', label: appShellSettings.appLanguage === 'zh-CN' ? '取消' : 'Cancel', onClick: cancelSourceWorkspaceLeave },
              {
                id: 'discard-source-leave',
                label: appShellSettings.appLanguage === 'zh-CN' ? '放弃' : 'Discard',
                variant: 'danger',
                onClick: discardSourceWorkspaceAndLeave,
              },
              {
                id: 'save-source-leave',
                label: appShellSettings.appLanguage === 'zh-CN' ? (globalAgentSettingsDirty ? '保存' : '保存全部') : globalAgentSettingsDirty ? 'Save' : 'Save all',
                variant: 'primary',
                onClick: () => void saveSourceWorkspaceAndLeave(),
              },
            ]}
            onCancel={cancelSourceWorkspaceLeave}
          />
        ) : null}
      </MotionPresence>
      <MotionPresence>
        {taskTableLayoutLeaveDialogOpen ? (
          <TaskTableLayoutDecisionDialog
            open={taskTableLayoutLeaveDialogOpen}
            title={appShellSettings.appLanguage === 'zh-CN' ? '任务列表布局尚未保存' : 'Task list layout is not saved'}
            description={appShellSettings.appLanguage === 'zh-CN' ? '离开后，本次列显隐、排序、位置和宽度修改将丢失。' : 'Leaving now will discard your column visibility, sort, order, and width changes.'}
            actions={[
              {
                id: 'continue-editing',
                label: appShellSettings.appLanguage === 'zh-CN' ? '继续编辑' : 'Continue editing',
                onClick: cancelTaskTableLayoutLeave,
              },
              {
                id: 'discard-leave',
                label: appShellSettings.appLanguage === 'zh-CN' ? '放弃更改并离开' : 'Discard changes and leave',
                variant: 'danger',
                onClick: discardTaskTableLayoutAndLeave,
              },
              {
                id: 'save-leave',
                label: appShellSettings.appLanguage === 'zh-CN' ? '保存并离开' : 'Save and leave',
                variant: 'primary',
                onClick: beginSaveTaskTableLayoutAndLeave,
              },
            ]}
            onCancel={cancelTaskTableLayoutLeave}
          />
        ) : null}
      </MotionPresence>
      {activeNavTarget !== 'settings' || !isStandaloneSettingsWindow() ? (
        <ProjectWorkspaceNavigation
          menuItems={menuItems}
          sidebarMenuIds={appShellSettings.sidebarMenuIds}
          pluginsReady={pluginsReady}
          search={workspaceSearchTrigger}
          tools={projectToolRail}
          notifications={
            <NotificationCenter
              model={notifications}
              language={appShellSettings.appLanguage}
              pendingApprovals={state.nativeConversationChoices.filter(
                (choice) =>
                  !choice.archived &&
                  !choice.taskPushCreating &&
                  choice.listingScope !== 'subagent_internal' &&
                  choice.listingScope !== 'expert_internal' &&
                  resolveConversationTreeRuntimeState(choice, state.nativeConversationRuntimeStates) === 'pending_approval',
              )}
            />
          }
          gitOpen={gitVisible}
          closeGit={closeProjectGit}
          pendingMessages={inbox.data?.unread ?? 0}
          hasLocationIssue={location.hasIssue}
          onRevealLocationIssue={location.reveal}
          project={selectedProject}
          projects={orderedProjects}
          onSelectProject={(project) => openProjectView(project, sourceVisible ? 'code' : projectViewActive && activeProjectSection === 'remote' && !isManagedWorkspaceId(project.id) ? 'remote' : 'sessions')}
          canCreateProject={projectCreationReady && !creatingProjectBusy}
          createProjectBusy={creatingProjectBusy}
          activeNavTarget={activeNavTarget}
          section={selectedProject ? activeProjectSection : 'sessions'}
          codeMode={projectCodeWorkspaceMode}
          language={appShellSettings.appLanguage}
          onOpen={(section, codeMode) => (selectedProject ? openProjectView(selectedProject, section, codeMode) : handleMainNavigate('projects'))}
          onNavigate={handleMainNavigate}
          onCreateProject={openProjectCreateDialog}
          onStartTemporary={() => prepareNewConversationDraft(true)}
          onCreateConversation={() => prepareNewConversationDraft()}
          openProjectSlotIds={appShellSettings.openProjectSlotIds}
          onChangeOpenProjectSlots={saveOpenProjectSlots}
          conversationGroups={nativeConversationGroups}
          conversationStates={nativeConversationRuntimeStates}
        />
      ) : null}
      <div className="project-workspace-status-bar" data-workspace-tool-slot="bottom" aria-hidden="true" />
      {projectSessionSourceListVisible ? (
        <SidebarNav
          activeNavTarget={activeNavTarget}
          activeProjectId={activeProjectId}
          activeProjectSection={activeProjectSection}
          activeProjectCodeMode={projectCodeWorkspaceMode}
          projects={orderedProjects}
          pinnedProjectIds={appShellSettings.pinnedProjectIds}
          collapsedProjectIds={appShellSettings.collapsedProjectIds}
          conversationFilters={appShellSettings.sidebarConversationFilters}
          onConversationFiltersChange={saveSidebarConversationFilters}
          sidebarConversationGroups={appShellSettings.sidebarConversationGroups}
          onSidebarConversationGroupsChange={saveSidebarConversationGroups}
          conversationGroups={nativeConversationGroups}
          selectedConversationId={selectedNativeConversationId}
          conversationStates={nativeConversationRuntimeStates}
          automaticUpdateIndicator={automaticUpdateIndicator}
          appLanguage={appShellSettings.appLanguage}
          appearance={appShellSettings.appearance}
          canCreateProject={projectCreationReady && !creatingProjectBusy}
          createProjectBusy={creatingProjectBusy}
          onCreateProject={openProjectCreateDialog}
          onCreateConversation={() => prepareNewConversationDraft()}
          onOpenMessageSearch={() => setMessageSearchOpen(true)}
          onSelectConversation={(conversation) => selectNativeConversation(conversation)}
          onPrepareConversation={state.prioritizeConversation}
          onBatchConversations={props.nativeConversationClient ? changeConversations : undefined}
          onArchiveConversation={props.nativeConversationClient ? archiveConversation : undefined}
          onStartWorkItemConversation={(workItemId) => startWorkItemConversation(workItemId, { keepCurrentProject: true })}

          onRenameConversation={props.nativeConversationClient ? renameConversation : undefined}
          onAssignWorkItem={props.nativeConversationClient ? assignConversationWorkItem : undefined}
          onMoveConversationToProject={props.nativeConversationClient ? moveConversationToProject : undefined}
          onDeleteConversation={props.nativeConversationClient ? deleteConversation : undefined}
          onOpenAutomaticUpdate={openAutomaticUpdate}
          onOpenProjectSection={openProjectSection}
          onTogglePinnedProject={togglePinnedProject}
          onToggleProjectCollapsed={(projectId) => toggleCollapsedProject(projectId)}
          onRevealProjectInFinder={(projectPath) => revealProjectInFinder(projectPath)}
          onRenameProject={(projectId, displayName) => renameProjectDisplayName(projectId, displayName)}
          onConfirmProjectDelete={deleteProject}
        />
      ) : null}
      {projectSessionSourceListVisible ? (
        <div
          className="project-sidebar-resizer astra-pane-divider"
          role="separator"
          aria-label={appShellSettings.appLanguage === 'zh-CN' ? '调整项目侧边栏宽度' : 'Resize project sidebar'}
          aria-orientation="vertical"
          aria-valuemin={PROJECT_SIDEBAR_MIN_WIDTH}
          aria-valuemax={projectSidebarMaximumWidth}
          aria-valuenow={projectSidebarWidth}
          aria-valuetext={appShellSettings.appLanguage === 'zh-CN' ? `${projectSidebarWidth} 像素` : `${projectSidebarWidth} pixels`}
          tabIndex={0}
          onDoubleClick={resetProjectSidebarWidth}
          onKeyDown={handleProjectSidebarResizeKeyDown}
          onPointerDown={handleProjectSidebarResizePointerDown}
        />
      ) : null}
      <section className="workspace ai-workspace">
        <ProjectLocationContext.Provider value={selectedProject && projectSessionSourceListVisible && locationNotice ? { projectId: selectedProject.id, notice: locationNotice } : null}>
          <ProjectToolsWorkspace
            project={projectToolsVisible ? selectedProject : undefined}
            open={gitVisible}
            sourceVisible={sourceVisible}
            fileSearchOpen={searchOpen}
            terminalOpen={projectTerminalOpen}
            onRevealSessionContext={revealSessionContext}
            mainRef={workspaceScrollRef}
            gitClient={props.nativeConversationClient}
            onSnapshot={setProjectCodeGitSnapshot}
          >
            {!projectSessionSourceListVisible && locationNotice}
            {sourceVisible && selectedProject && !projectToolsVisible ? (
              <section className="workspace-view workspace-view-project-code">
                <div className="source-project-empty">
                  <p>{codeWorkspaceZh ? '当前会话没有项目目录，请切换到本地项目查看源码。' : 'This conversation has no project folder. Switch to a local project to view source.'}</p>
                  <Button onClick={openProjectCreateDialog} disabled={!projectCreationReady || creatingProjectBusy}>
                    {codeWorkspaceZh ? '创建本地项目' : 'Create local project'}
                  </Button>
                </div>
              </section>
            ) : sourceVisible && selectedProject && ProjectSourceWorkspace ? (
              <section className="workspace-view workspace-view-project-code project-code-workspace" aria-label={codeWorkspaceZh ? '项目源码' : 'Project source'}>
                <div className="project-code-mode-host">
                  <div className="project-code-mode-pane">
                    <SourceTreeVisibility ownerProjectId={selectedProject.id} project={activeSourceTarget?.project ?? selectedProject}>
                      <Suspense key={activeSourceTarget?.project.localPath ?? selectedProject.localPath} fallback={null}>
                        <style>{sourcePlugin?.css}</style>
                        <ProjectSourceWorkspace
                          key={activeSourceTarget?.project.id ?? selectedProject.id}
                          ref={setSourceRef}
                          ownerProjectId={selectedProject.id}
                          project={activeSourceTarget?.project ?? selectedProject}
                          language={appShellSettings.appLanguage}
                          preference={
                            activeSourceTarget?.project.id.startsWith('file-source:')
                              ? { activeFile: activeSourceTarget.relativePath || null, openFiles: activeSourceTarget.relativePath ? [activeSourceTarget.relativePath] : [], expandedDirectories: [], treeWidth: 240 }
                              : appShellSettings.codeWorkspaceByProject?.[selectedProject.id]
                          }
                          workspaceSelector={
                            <ProjectSourceWorktreeSelect
                              projectId={selectedProject.id}
                              currentRoot={activeSourceTarget?.project.id.startsWith('file-source:') ? activeSourceTarget.project.localPath : undefined}
                              language={appShellSettings.appLanguage}
                              onSelect={(workspace) => openProjectSection(selectedProject, 'code', 'source', workspace.project.id === selectedProject.id ? null : workspace)}
                            />
                          }
                          gitSnapshot={activeSourceTarget?.project.id.startsWith('file-source:') ? undefined : projectCodeGitSnapshot}
                          onPreferenceChange={activeSourceTarget?.project.id.startsWith('file-source:') ? undefined : (preference) => persistCodeWorkspacePreference(selectedProject.id, preference)}
                          onDirtyChange={setSourceWorkspaceDirty}
                          onOpenExternal={(relativePath, line) => props.onOpenSource?.({ sourceRef: relativePath, lineStart: line, projectRoot: activeSourceTarget?.project.localPath ?? selectedProject.localPath })}
                        />
                      </Suspense>
                    </SourceTreeVisibility>
                  </div>
                </div>
              </section>
            ) : null}
            {activeNavTarget === 'projects' && Object.values(homeSectionStates).some((entry) => entry.state === 'error') ? (
              <div className="workspace-query-status" role="status">
                {Object.entries(homeSectionStates)
                  .filter(([, entry]) => entry.state === 'error')
                  .map(([section, entry]) => (
                    <div key={section}>
                      <span>{section === 'attention' ? '会话摘要' : '集成状态'}读取失败。</span>
                      <VisibleApplicationError error={entry.error} language={appShellSettings.appLanguage === 'zh-CN' ? 'zh-CN' : 'en'} />
                    </div>
                  ))}
                <Button unstyled type="button" onClick={() => setHomeRefreshRevision((revision) => revision + 1)}>
                  重试
                </Button>
              </div>
            ) : null}
            <Suspense fallback={null}>
              {projectViewActive && !selectedProject ? (
                <ProjectStartGuide language={appShellSettings.appLanguage} busy={projectDirectoryChoosing || creatingProjectBusy} available={projectCreationReady} onChooseFolder={() => chooseProjectDirectoryForCreate()} />
              ) : null}
              {activeNavTarget === 'skills' ? (
                <toolPages.extensions
                  client={props.nativeConversationClient ?? null}
                  language={appShellSettings.appLanguage}
                  projectId={activeProjectId}
                  onChooseDirectory={props.onChooseProjectDirectory}
                  onOpenDirectory={props.onOpenLocalDirectory}
                />
              ) : null}
              {activeNavTarget === 'digital-collaboration' || activeNavTarget === 'digital-employees' || activeNavTarget === 'digital-teams' ? (
                <div className="collaboration-shell">
                  <WorkspaceHeaderTabs
                    menu={activeNavTarget}
                    label={appShellSettings.appLanguage === 'zh-CN' ? '数字协作导航' : 'Collaboration navigation'}
                    value={activeNavTarget}
                    options={[
                      { value: 'digital-collaboration', label: appShellSettings.appLanguage === 'zh-CN' ? '工作台' : 'Desk', icon: <WorkspaceIcon name="tasks" /> },
                      { value: 'digital-employees', label: appShellSettings.appLanguage === 'zh-CN' ? '数字员工' : 'Employees', icon: <WorkspaceIcon name="employee" /> },
                      { value: 'digital-teams', label: appShellSettings.appLanguage === 'zh-CN' ? '团队模板' : 'Team templates', icon: <WorkspaceIcon name="users" /> },
                    ]}
                    onChange={handleMainNavigate}
                  />
                  <div className="collaboration-body">
                    {activeNavTarget === 'digital-collaboration' ? (
                      <DigitalCollaborationWorkspace
                        client={props.commandClient ?? null}
                        projects={snapshot.projects.filter((project) => !isManagedWorkspaceId(project.id))}
                        language={appShellSettings.appLanguage}
                        onNavigate={handleMainNavigate}
                        onOpenRun={(run, nodeId) => openDigitalCollaborationEntry({ kind: 'run', runId: run.id, projectId: run.projectId, nodeId })}
                        onOpenTemplate={(templateId, projectId, task) => openDigitalCollaborationEntry({ kind: 'template', templateId, projectId }, task)}
                      />
                    ) : null}
                    {/* 全局员工管理直接复用原页面，项目员工绑定仍由项目设置承载。 */}
                    {activeNavTarget === 'digital-employees' ? (
                      <DigitalEmployeeTemplatesSettings
                        client={props.commandClient ?? null}
                        skillClient={props.nativeConversationClient ?? null}
                        language={appShellSettings.appLanguage}
                        assignment={
                          props.commandClient
                            ? {
                                client: props.commandClient,
                                projects: snapshot.projects.filter((project) => !isManagedWorkspaceId(project.id)),
                                initialProjectId: activeProjectId,
                                onOpenTask: async (task) => {
                                  const project = snapshot.projects.find((candidate) => candidate.id === task.projectId);
                                  if (!project || isManagedWorkspaceId(project.id)) throw new Error(appShellSettings.appLanguage === 'zh-CN' ? '项目已不可用，请重新选择。' : 'The project is unavailable.');
                                  const returnToProjectId = state.activeProjectIdRef.current ?? activeProjectId;
                                  state.activeProjectIdRef.current = project.id;
                                  state.setProjectDetail(project);
                                  mergeTaskRecord(task);
                                  await openTaskDetailPane(task.id, 'side_peek', { returnToProjectId });
                                },
                              }
                            : undefined
                        }
                      />
                    ) : null}
                    {activeNavTarget === 'digital-teams' ? (
                      <Suspense fallback={null}>
                        <toolPages.digitalTeams
                          renderEmployeeCreator={(onFinish) => (
                            <Suspense fallback={null}>
                              <DigitalEmployeeTemplatesSettings client={props.commandClient ?? null} skillClient={props.nativeConversationClient ?? null} language={appShellSettings.appLanguage} onFinishCreation={onFinish} />
                            </Suspense>
                          )}
                          key={`${digitalTeamTask?.id ?? 'team'}:${digitalTeamEntrySelection?.kind ?? 'manage'}:${digitalTeamEntrySelection?.kind === 'template' ? digitalTeamEntrySelection.templateId : digitalTeamEntrySelection?.kind === 'run' ? digitalTeamEntrySelection.runId : ''}`}
                          task={currentDigitalTeamTask}
                          onCreateTask={openTaskCreateForTeam}
                          initialSelection={digitalTeamEntrySelection}
                          onBackToTask={currentDigitalTeamTask ? returnFromDigitalTeam : undefined}
                          client={props.commandClient ?? null}
                          projects={snapshot.projects}
                          initialProjectId={digitalTeamEntrySelection && 'projectId' in digitalTeamEntrySelection ? (digitalTeamEntrySelection.projectId ?? activeProjectId) : activeProjectId}
                          language={appShellSettings.appLanguage}
                          onOpenConversation={async (projectId, conversationId) => {
                            if (!props.nativeConversationClient) return;
                            const choice = await props.nativeConversationClient.loadNativeConversationChoice(projectId, conversationId);
                            await selectNativeConversation(choice);
                          }}
                        />
                      </Suspense>
                    ) : null}
                  </div>
                </div>
              ) : null}
              {/* 任务、会话和全局团队共用同一个任务创建入口。 */}
              <MotionPresence>
                {taskCreateModalOpen ? (
                  <Suspense fallback={null}>
                    <CreateTaskDialog
                      {...(activeNavTarget === 'plan' ? { appearance: appShellSettings.appearance } : {})}
                      zentaoClient={props.commandClient}
                      zentaoInstances={zentaoInstances}
                      onZentaoChange={(zentao, only) => setTaskCreateForm((current) => ({ ...current, zentao, zentaoOnly: Boolean(only) }))}
                      projects={taskCreateForm.chooseProject ? snapshot.projects.filter((project) => project.id !== temporaryWorkspaceId) : snapshot.projects}
                      onProjectChange={(projectId) => setTaskCreateForm((current) => ({ ...current, projectId, parentTaskId: null }))}
                      open={taskCreateModalOpen}
                      copy={taskWorkspaceCopy}
                      form={taskCreateForm}
                      parentTasks={snapshot.tasks.filter((task) => task.projectId === taskCreateForm.projectId && taskHierarchyDepth(task, snapshot.tasks) < 3)}
                      error={taskCreateError}
                      busy={creatingTaskBusy}
                      sourceLoading={taskCopyLoading}
                      titleInputRef={taskCreateTitleInputRef}
                      onFormChange={updateTaskCreateForm}
                      onTaskTypeChange={updateTaskCreateType}
                      onPriorityChange={updateTaskCreatePriority}
                      onParentChange={(parentTaskId) => setTaskCreateForm((current) => ({ ...current, parentTaskId }))}
                      onAuthorizeFiles={authorizeTaskCreateFiles}
                      onMaterializeResources={materializeTaskCreateResources}
                      onReadClipboardResources={readTaskCreateClipboardResources}
                      onParseThirdPartyLink={async (url, onMetadata) =>
                        (await readCodeHostIssue(props.commandClient?.codeHosting, taskCreateForm.projectId, url)) ?? props.onParseThirdPartyTaskLink?.(url, onMetadata) ?? { kind: 'unsupported', sourceUrl: url }
                      }
                      onApplyThirdPartyTaskInfo={applyThirdPartyTaskExtract}
                      onOpenThirdPartyLink={openThirdPartyLinkInBrowser}
                      onAddAttachments={addTaskCreateAttachments}
                      onLoadAttachmentPreview={props.onLoadTaskAttachmentPreview}
                      onOpenAttachment={props.onOpenTaskAttachment}
                      onRemoveAttachment={removeTaskCreateAttachment}
                      onRemoveKnowledgeReference={() => setTaskCreateForm((current) => ({ ...current, note: undefined, knowledgeReferenceTitle: undefined }))}
                      language={appShellSettings.appLanguage}
                      onClose={closeTaskCreateModal}
                      onSubmit={(event, pushAfterCreate) => submitTaskCreateModal(event, pushAfterCreate)}
                    />
                  </Suspense>
                ) : null}
              </MotionPresence>
              {activeNavTarget === 'automations' ? (
                <toolPages.automations
                  onOpenConversation={async ({ projectId, conversationId }) => {
                    if (!props.nativeConversationClient) throw new Error('会话服务尚未连接。');
                    const choice = await props.nativeConversationClient.loadNativeConversationChoice(projectId, conversationId);
                    return selectNativeConversation(choice);
                  }}
                  client={props.commandClient ?? null}
                  projects={snapshot.projects}
                  language={appShellSettings.appLanguage}
                />
              ) : null}
              {activeNavTarget === 'knowledge' ? (
                <Suspense fallback={null}>
                  <KnowledgeWorkspace
                    client={props.commandClient?.knowledge}
                    language={appShellSettings.appLanguage}
                    onReference={(citation, destination) => setKnowledgeReference({ kind: 'insert', citation, destination })}
                    openReference={knowledgeSource}
                    onOpenedReference={() => setKnowledgeSource(undefined)}
                  />
                </Suspense>
              ) : null}
              {activeNavTarget === 'file-manager' ? (
                <Suspense fallback={null}>
                  <FileManagerWorkspace language={appShellSettings.appLanguage} />
                </Suspense>
              ) : null}
              {activeNavTarget === 'douyin' ? (
                <Suspense fallback={null}>
                  <DouyinWorkspace client={props.commandClient ?? null} language={appShellSettings.appLanguage} />
                </Suspense>
              ) : null}
              {activeNavTarget === 'messages' ? (
                <MessageAssistantWorkspace
                  client={props.commandClient ?? null}
                  zh={appShellSettings.appLanguage === 'zh-CN'}
                  appearance={appShellSettings.appearance}
                  projects={snapshot.projects.filter((project) => !isManagedWorkspaceId(project.id))}
                  inbox={inbox}
                  target={messageTarget}
                  clearTarget={setMessageTarget}
                  saveImages={materializeTaskCreateResources}
                  onCreateTask={({ projectId, title, description, attachments }) => {
                    openTaskCreateModal(null, { taskType: 'task', chooseProject: true, projectId });
                    setTaskCreateForm((current) => ({ ...current, title, description, attachments: withTaskAttachmentField(attachments, 'description') }));
                  }}
                />
              ) : null}
              {activeNavTarget === 'schedule' ? (
                <PersonalScheduleWorkspace
                  client={props.commandClient ?? null}
                  language={appShellSettings.appLanguage}
                  statusRoles={activeTaskManagementStatusConfig.roles}
                  projects={snapshot.projects}
                  knownTasks={snapshot.tasks}
                  loadProjectTasks={props.onLoadTasks}
                  onOpenPlan={openScheduledPlan}
                  onCreateScheduleTask={() => {
                    openTaskCreateModal(null, { taskType: 'task', chooseProject: true, allowZentaoOnly: true });
                    setTaskCreateForm((current) => ({ ...current, chooseProject: true, projectId: '' }));
                  }}
                  onCreateTask={(event) => {
                    const zh = appShellSettings.appLanguage === 'zh-CN';
                    const dateFormat = new Intl.DateTimeFormat(appShellSettings.appLanguage, { year: 'numeric', month: 'short', day: 'numeric' });
                    const timeFormat = new Intl.DateTimeFormat(appShellSettings.appLanguage, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
                    const range = event.allDay
                      ? `${dateFormat.format(new Date(`${event.start.slice(0, 10)}T00:00:00`))} · ${zh ? '全天' : 'All day'}`
                      : (() => {
                          const start = new Date(event.start);
                          const end = new Date(event.end);
                          const startDate = dateFormat.format(start);
                          const endDate = dateFormat.format(end);
                          return startDate === endDate ? `${startDate} ${timeFormat.format(start)}–${timeFormat.format(end)}` : `${startDate} ${timeFormat.format(start)} – ${endDate} ${timeFormat.format(end)}`;
                        })();
                    openTaskCreateModal(null, { taskType: 'task', allowZentaoOnly: true });
                    setTaskCreateForm((current) => ({
                      ...current,
                      chooseProject: true,
                      projectId: '',
                      title: event.title,
                      description: [zh ? '来源 · 钉钉 · 我的日历' : 'Source · DingTalk · My Calendar', range, event.location].filter(Boolean).join('\n'),
                    }));
                  }}
                />
              ) : null}
              {activeNavTarget === 'plan' || (activeNavTarget === 'settings' && settingsOrigin === 'plan') ? (
                <Activity mode={activeNavTarget === 'plan' ? 'visible' : 'hidden'}>
                  <Suspense fallback={null}>
                    <TaskPlanWorkspace
                      projects={snapshot.projects}
                      activeProjectId={activeProjectId}
                      taskDetailOpen={Boolean(taskDetailPaneTask)}
                      knownTasks={snapshot.tasks}
                      loadProjectTasks={props.onLoadTasks}
                      statusDefinitions={resolveTaskManagementStatusConfig(appShellSettings).statuses}
                      completedStatusId={resolveTaskManagementStatusConfig(appShellSettings).roles.completedStatusId}
                      language={appShellSettings.appLanguage}
                      appearance={appShellSettings.appearance}
                      zentaoInstances={zentaoInstances}
                      zentaoClient={props.commandClient ?? undefined}
                      onOpenZentaoSettings={(intent) => {
                        pendingImport.current = intent ?? null;
                        setSettingsCategory('zentao');
                        handleMainNavigate('settings');
                      }}
                      onCreate={(taskType, projectId, parent) => {
                        if (parent) mergeTaskRecord(parent);
                        openTaskCreateModal(parent?.id ?? null, { projectId, taskType, chooseProject: true });
                      }}
                      onImport={props.commandClient ? (projectId, tasks) => setPlanImport({ kind: 'items', projectId, tasks }) : undefined}
                      onImportStory={props.commandClient ? (projectId, tasks) => setPlanImport({ kind: 'story', projectId, tasks }) : undefined}
                      onOpenSource={async (url) => (await openThirdPartyTaskExternalInMain({ astra: globalThis.window.astra, url })).opened}
                      onOpen={openPlannedTask}
                      onContinue={(task, signal) => domainActions.openTaskDestination(task, 'development', signal)}
                      onDeleteTask={(taskId) => deleteTaskWithRelationshipStrategy(taskId, { childStrategy: 'make_roots' })}
                      onUpdateContent={updateTaskContent}
                      onUpdateCellContent={(taskId, input) => updateTaskContent(taskId, input, { strictExpectedVersion: true })}
                      onUpdateRelationship={domainActions.updateTaskRelationships}
                      conversationsByTask={planConversationsByTask}
                      onOpenConversation={(conversation) => void domainActions.selectNativeConversation(conversation)}
                    />
                    {planImport?.kind === 'story' && props.commandClient ? (
                      <PlanZentaoStoryImportModal
                        appearance={appShellSettings.appearance}
                        instances={zentaoInstances}
                        language={appShellSettings.appLanguage}
                        client={props.commandClient}
                        defaultProjectId={planImport.projectId}
                        projects={snapshot.projects.filter((project) => project.id !== temporaryWorkspaceId)}
                        existingTasks={[...snapshot.tasks, ...planImport.tasks]}
                        onImported={mergeTaskRecord}
                        onOpen={(task) => {
                          setPlanImport(null);
                          openPlannedTask(task);
                        }}
                        onClose={() => setPlanImport(null)}
                      />
                    ) : planImport?.kind === 'items' ? (
                      <PlanZentaoImportModal
                        appearance={appShellSettings.appearance}
                        instances={zentaoInstances}
                        open
                        language={appShellSettings.appLanguage}
                        client={props.commandClient}
                        projectId={planImport.projectId}
                        projectName={snapshot.projects.find((project) => project.id === planImport.projectId)?.name}
                        existingTasks={planImport.tasks}
                        onImported={mergeTaskRecord}
                        onClose={() => setPlanImport(null)}
                      />
                    ) : null}
                  </Suspense>
                </Activity>
              ) : null}

              {projectViewActive && selectedProject && activeProjectSection === 'remote' ? (
                <Suspense fallback={null}>
                  {projectToolsVisible && props.commandClient ? (
                    <RemoteRepositories
                      key={selectedProject.id}
                      project={selectedProject}
                      client={props.commandClient}
                      tasks={snapshot.tasks}
                      zh={codeWorkspaceZh}
                      onSettings={() => {
                        setSettingsCategory('zentao');
                        handleMainNavigate('settings');
                      }}
                      onImport={(draft) => {
                        openTaskCreateModal(null, { projectId: selectedProject.id });
                        applyThirdPartyTaskExtract(draft);
                      }}
                      onOpenTask={(id) => openTaskDetailPane(id)}
                    />
                  ) : (
                    <div className="source-project-empty">{codeWorkspaceZh ? '请选择本地项目查看远程仓库。' : 'Choose a local project to view remote repositories.'}</div>
                  )}
                </Suspense>
              ) : null}

              {projectViewActive && snapshot.projects.length > 0 && (activeProjectSection === 'tasks' || activeProjectSection === 'sessions') ? (
                <section
                  className={`workspace-view ${activeProjectSection === 'tasks' ? 'workspace-view-project-tasks' : 'workspace-view-project-sessions'}`}
                  aria-label={activeProjectSection === 'tasks' ? taskWorkspaceCopy.viewAria : sessionWorkspaceCopy.viewAria}
                >
                  <section
                    className={`workspace-detail-pane ${activeProjectSection === 'tasks' ? 'task-management-detail-pane' : 'conversation-detail-pane'}`}
                    aria-label={activeProjectSection === 'tasks' ? taskWorkspaceCopy.detailAria : sessionWorkspaceCopy.detailAria}
                  >
                    {activeProjectSection === 'tasks' ? (
                      <Suspense fallback={null}>
                        {/* 默认仍是完整宽度的任务列表；看板可按项目切换，只有全页详情会临时替换任务工作区。 */}
                        {taskDetailPaneTask && taskDetailPresentation === 'full_page' ? (
                          <section className="task-detail-full-page" aria-label={taskDetailPresentationLabel}>
                            <header className="task-detail-presentation-header">
                              <Button variant="secondary" size="compact" onClick={closeTaskDetail}>
                                {appShellSettings.appLanguage === 'zh-CN' ? '返回任务' : 'Back to tasks'}
                              </Button>
                              <strong>{taskDetailPresentationLabel}</strong>
                            </header>
                            {renderTaskDetailPaneContent()}
                          </section>
                        ) : (
                          <TaskWorkspace
                            appearance={appShellSettings.appearance}
                            projectName={selectedProject?.name}
                            tasks={currentProjectTasks}
                            boardTasks={visibleTasks}
                            selectedTaskId={taskDetailPaneTaskId}
                            selectedTaskIds={selectedTaskIds}
                            searchQuery={taskSearchQuery}
                            statusFilter={taskStatusFilter}
                            tagFilter={taskTagFilter}
                            deadlineFilter={state.taskDeadlineFilter}
                            deadlineNow={state.taskDeadlineNow}
                            onDeadlineFilterChange={state.setTaskDeadlineFilter}
                            statusOptions={taskStatusFilterValues}
                            statusLabels={activeTaskManagementStatusLabels}
                            statusDefinitions={activeTaskManagementStatusConfig.statuses}
                            completedStatusId={activeTaskManagementStatusConfig.roles.completedStatusId}
                            cancelledStatusId={activeTaskManagementStatusConfig.roles.cancelledStatusId}
                            runStatusLabels={taskAgentRunStatusLabels[appShellSettings.appLanguage]}
                            priorityOptions={taskWorkspaceCopy.taskCreatePriorityOptions}
                            copy={taskWorkspaceCopy}
                            appLanguage={appShellSettings.appLanguage}
                            runtime={runtime}
                            runtimeSessions={runtimeSessions}
                            taskConversations={currentTaskConversationChoices}
                            conversationRunStatuses={nativeConversationTaskRunStatuses}
                            taskTableColumns={activeTaskTableColumns}
                            taskTableEnumSortOrders={taskTableEnumSortOrders}
                            taskTableLayoutDirty={taskTableLayoutDirty}
                            taskTableLayoutSaveBusy={taskTableLayoutSaveBusy}
                            creatingTaskBusy={creatingTaskBusy}
                            pendingTaskStatuses={pendingTaskStatuses}
                            bulkActionBusy={updatingTaskBusy}
                            bulkActionStatus={taskBulkActionStatus}
                            modelPushEntry={
                              taskModelPushTaskId && (taskModelPushEntry === 'checking' || taskModelPushEntry === 'error')
                                ? { taskId: taskModelPushTaskId, status: taskModelPushEntry, error: taskModelPushEntry === 'error' ? taskModelPushError : null }
                                : undefined
                            }
                            taskActionBusy={updatingTaskBusy}
                            listState={activeProjectId && !taskQuery.pages[activeProjectId]?.loaded ? (taskQuery.pages[activeProjectId]?.state === 'error' ? 'error' : 'loading') : 'ready'}
                            hasMoreTasks={activeProjectId ? taskQuery.pages[activeProjectId]?.hasMore : false}
                            loadingMoreTasks={activeProjectId ? taskQuery.pages[activeProjectId]?.state === 'loading' : false}
                            taskPageError={activeProjectId ? taskQuery.pages[activeProjectId]?.error : null}
                            onLoadMoreTasks={activeProjectId ? () => void loadTaskPage(activeProjectId, false, taskSearchQuery.trim().toLowerCase(), state.taskDeadlineFilter) : undefined}
                            activeProjectId={activeProjectId}
                            pageViewMode={taskPageViewMode}
                            taskBoardSnapshot={activeProjectId ? (taskBoardSnapshots[activeProjectId] ?? null) : null}
                            taskBoardLoading={activeProjectId ? Boolean(taskBoardLoadState[activeProjectId]?.loading) : false}
                            taskBoardError={activeProjectId ? (taskBoardLoadState[activeProjectId]?.error ?? null) : null}
                            onSearchChange={setTaskSearchQuery}
                            onStatusFilterChange={(filter) => saveTaskStatusFilter(filter)}
                            onTagFilterChange={setTaskTagFilter}
                            onTaskTableColumnsChange={(preferences) => setTaskTableLayoutDraft({ preferences })}
                            onSaveTaskTableLayout={() => saveTaskTableLayout()}
                            onCreateTask={() => openTaskCreateModal()}
                            onOpenZentaoImport={zentaoInstances.length ? () => setZentaoImportOpen(true) : undefined}
                            onOpenTaskDetail={(taskId, mode) => openTaskDetailPane(taskId, mode)}
                            onPushTaskToNewConversation={(taskId) => startWorkItemConversation(taskId)}
                            onOpenTaskCodeDelivery={(taskId) => openTaskGitDelivery(taskId)}
                            onDeleteTask={(taskId) => setTaskDeleteDialogTaskId(taskId)}
                            onOpenTaskConversation={(taskId, conversationId) => openTaskConversationDrawer(taskId, conversationId)}
                            onPageViewModeChange={(viewMode) => saveTaskPageViewMode(viewMode)}
                            onReloadTaskBoard={activeProjectId ? () => void loadTaskBoard(activeProjectId) : undefined}
                            onUpdateTaskBoard={updateTaskBoardSettings}
                            onMoveTaskBoardTask={moveTaskBoardTask}
                            onLoadTaskAttachmentPreview={props.onLoadTaskAttachmentPreview}
                            onToggleTaskSelection={toggleTaskSelection}
                            onToggleAllVisibleTaskSelection={toggleAllVisibleTaskSelection}
                            onClearTaskSelection={clearTaskSelection}
                            onTaskPriorityChange={updateTaskContent}
                            onBulkTaskDelete={(taskIds) => runBulkTaskDelete(taskIds)}
                            onRetryTaskList={activeProjectId ? () => void loadTaskPage(activeProjectId, true, taskSearchQuery.trim().toLowerCase(), state.taskDeadlineFilter) : undefined}
                            onOpenProjectCode={selectedProject && sourceEntry ? () => openProjectSection(selectedProject, 'code') : undefined}
                            controlBusyProps={controlBusyProps}
                          />
                        )}

                        <LazyZentaoImportModal
                          instances={zentaoInstances}
                          open={zentaoImportOpen && zentaoInstances.length > 0}
                          language={appShellSettings.appLanguage}
                          client={props.commandClient}
                          projectId={activeProjectId}
                          projectName={selectedProject?.name}
                          existingTasks={snapshot.tasks}
                          onImported={mergeTaskRecord}
                          onClose={() => setZentaoImportOpen(false)}
                        />
                      </Suspense>
                    ) : sessionDrawerTarget ? null : (
                      // 任务详情抽屉打开时保留会话正文和滚动位置，供关闭后继续阅读。
                      renderNativeConversationWorkspace((taskId) => void openTaskDetailPane(taskId))
                    )}

                    <MotionPresence>
                      {conversationDrawer ? (
                        <WorkspaceDrawer
                          presentation="sheet"
                          backdrop="dimmed"
                          size="wide"
                          label={sessionWorkspaceCopy.secondaryDrawerLabel}
                          backdropLabel={sessionWorkspaceCopy.secondaryDrawerBackdrop}
                          closeLabel={sessionWorkspaceCopy.secondaryDrawerClose}
                          className={`conversation-drawer conversation-drawer-shell conversation-drawer-sheet-${conversationDrawer}`}
                          portalStyle={workspaceDrawerPortalStyle}
                          onClose={() => setConversationDrawer(undefined)}
                        >
                          {conversationDrawer === 'runtime' ? (
                            <section className="product-drawer-pane conversation-drawer-sheet conversation-drawer-sheet-runtime runtime-workbench" aria-label={sessionWorkspaceCopy.runtimeDrawer.runtimeEnvironment}>
                              {/* Runtime 抽屉只表达真实运行能力和确认状态，按“状态、适配器、高风险、会话、日志”连续行组织。 */}
                              <div className="drawer-header-row">
                                <strong>{sessionWorkspaceCopy.runtimeDrawer.runtimeEnvironment}</strong>
                                <Button unstyled type="button" onClick={loadRuntimeStatus} disabled={!props.onLoadRuntimeStatus || loadingRuntimeBusy} {...controlBusyProps(loadingRuntimeBusy)}>
                                  {sessionWorkspaceCopy.runtimeDrawer.refresh}
                                </Button>
                              </div>
                              <section className="runtime-status-row-list" aria-label={sessionWorkspaceCopy.runtimeDrawer.runtimeStatus}>
                                <div className="runtime-capability-state-row">
                                  <strong>{runtime.aiCli.name}</strong>
                                  <span>{runtime.aiCli.available ? sessionWorkspaceCopy.runtimeDrawer.detectedCommand(runtime.aiCli.command) : sessionWorkspaceCopy.runtimeDrawer.waitingForCommand(runtime.aiCli.command)}</span>
                                </div>
                                <div className="runtime-capability-state-row">
                                  <strong>{sessionWorkspaceCopy.runtimeDrawer.terminalBackend}</strong>
                                  <span>{runtime.terminal?.pty.available ? (appShellSettings.appLanguage === 'zh-CN' ? '交互式终端' : 'Interactive terminal') : appShellSettings.appLanguage === 'zh-CN' ? '命令输出' : 'Command output'}</span>
                                  <em>
                                    {runtime.terminal
                                      ? runtime.terminal.pty.available
                                        ? appShellSettings.appLanguage === 'zh-CN'
                                          ? '可以输入命令并查看输出。'
                                          : 'Enter commands and view their output.'
                                        : appShellSettings.appLanguage === 'zh-CN'
                                          ? '可以查看命令输出，暂不支持交互式输入。'
                                          : 'Command output is available; interactive input is not supported.'
                                      : sessionWorkspaceCopy.runtimeDrawer.terminalPending}
                                  </em>
                                </div>
                              </section>
                              {runtimeAdapters.length > 0 ? (
                                <section className="runtime-adapter-list runtime-adapter-row-list" aria-label={sessionWorkspaceCopy.runtimeDrawer.runtimeAdaptersAria}>
                                  <strong>{sessionWorkspaceCopy.runtimeDrawer.runtimeAdaptersTitle}</strong>
                                  {runtimeAdapters.map((adapter) => {
                                    const checked = runtimeAdapterChecks[adapter.id];
                                    return (
                                      <div className="runtime-adapter-row" key={adapter.id}>
                                        <span className="runtime-row-copy">
                                          <strong>{formatRuntimeAdapterDisplayName(adapter.id, runtimeAdapters, sessionWorkspaceCopy.runtimeDrawer)}</strong>
                                          <span>
                                            {adapter.command} ·{' '}
                                            {checked ? (checked.available ? sessionWorkspaceCopy.runtimeDrawer.adapterAvailable : sessionWorkspaceCopy.runtimeDrawer.adapterUnavailable) : sessionWorkspaceCopy.runtimeDrawer.adapterUnchecked}
                                          </span>
                                          <small>{formatRuntimeAdapterDetectionFacts(adapter, checked, appShellSettings.appLanguage)}</small>
                                        </span>
                                        <span className="runtime-row-command-rail">
                                          <Button unstyled type="button" onClick={() => checkRuntimeAdapter(adapter.id)} disabled={loadingRuntimeBusy} {...controlBusyProps(loadingRuntimeBusy)}>
                                            {sessionWorkspaceCopy.runtimeDrawer.checkAdapter}
                                          </Button>
                                        </span>
                                      </div>
                                    );
                                  })}
                                </section>
                              ) : null}
                              {runtimeAdapters.some((adapter) => adapter.id === 'generic') ? (
                                <section className="runtime-generic-shell-risk-list runtime-generic-shell-row-list" aria-label={sessionWorkspaceCopy.runtimeDrawer.genericShellRiskAria}>
                                  <strong>{sessionWorkspaceCopy.runtimeDrawer.genericShellRiskTitle}</strong>
                                  {/* Generic shell 会启动真实本机命令，输入、预览、确认状态必须拆开，避免被误解为普通表单。 */}
                                  <section className="runtime-generic-shell-input-row" aria-label={sessionWorkspaceCopy.runtimeDrawer.genericShellCommandAria}>
                                    <span className="runtime-generic-shell-copy">
                                      <strong>{sessionWorkspaceCopy.runtimeDrawer.genericShellCommandTitle}</strong>
                                      <small>{sessionWorkspaceCopy.runtimeDrawer.genericShellCommandHelp}</small>
                                    </span>
                                    <span className="runtime-generic-shell-field">
                                      <input
                                        aria-label={sessionWorkspaceCopy.runtimeDrawer.genericShellCommandAria}
                                        placeholder={sessionWorkspaceCopy.runtimeDrawer.genericShellCommandPlaceholder}
                                        value={runtimeGenericShellCommand}
                                        onChange={(event) => {
                                          setRuntimeGenericShellCommand(event.currentTarget.value);
                                          setRuntimeGenericShellCriticalConfirmation('');
                                          setRuntimeConfirmation(undefined);
                                          setRuntimeConfirmationCommand('');
                                          setRuntimeConfirmationStatus({ kind: 'changed' });
                                        }}
                                      />
                                    </span>
                                  </section>
                                  <section className="runtime-shell-preview-row" aria-label={sessionWorkspaceCopy.runtimeDrawer.commandPreviewAria}>
                                    <span className="runtime-generic-shell-copy">
                                      <strong>{sessionWorkspaceCopy.runtimeDrawer.commandPreviewTitle}</strong>
                                      <small>{sessionWorkspaceCopy.runtimeDrawer.commandPreviewHelp}</small>
                                    </span>
                                    <span>{runtimeGenericShellCommand.trim() ? `sh -lc ${runtimeGenericShellCommand.trim()}` : sessionWorkspaceCopy.runtimeDrawer.emptyShellCommand}</span>
                                    <em>{sessionWorkspaceCopy.runtimeDrawer.genericShellRiskSummary(localizedGenericShellRisk.label, localizedGenericShellRisk.reason)}</em>
                                  </section>
                                  {genericShellRisk.level === 'critical' ? (
                                    <section className="runtime-generic-shell-input-row" aria-label={sessionWorkspaceCopy.runtimeDrawer.criticalPhraseAria}>
                                      <span className="runtime-generic-shell-copy">
                                        <strong>{sessionWorkspaceCopy.runtimeDrawer.criticalPhraseTitle}</strong>
                                        <small>{sessionWorkspaceCopy.runtimeDrawer.criticalPhraseHelp(GENERIC_SHELL_CRITICAL_CONFIRMATION_PHRASE)}</small>
                                      </span>
                                      <span className="runtime-generic-shell-field">
                                        <input
                                          aria-label={sessionWorkspaceCopy.runtimeDrawer.criticalPhraseAria}
                                          placeholder={GENERIC_SHELL_CRITICAL_CONFIRMATION_PHRASE}
                                          value={runtimeGenericShellCriticalConfirmation}
                                          onChange={(event) => setRuntimeGenericShellCriticalConfirmation(event.currentTarget.value)}
                                        />
                                      </span>
                                    </section>
                                  ) : null}
                                  <section className="runtime-generic-shell-state-row" aria-label={sessionWorkspaceCopy.runtimeDrawer.confirmationStateAria}>
                                    <span className="runtime-generic-shell-copy">
                                      <strong>{sessionWorkspaceCopy.runtimeDrawer.confirmationStateTitle}</strong>
                                      <small>{sessionWorkspaceCopy.runtimeDrawer.confirmationStateHelp}</small>
                                    </span>
                                    <span>{runtimeConfirmationStatusCopy}</span>
                                  </section>
                                  {runtimeConfirmation?.status === 'rejected' ? (
                                    <section className="runtime-generic-shell-rejected-row" aria-label={sessionWorkspaceCopy.runtimeDrawer.rejectedAria}>
                                      <span className="runtime-generic-shell-copy">
                                        <strong>{sessionWorkspaceCopy.runtimeDrawer.rejectedTitle}</strong>
                                        <small>{sessionWorkspaceCopy.runtimeDrawer.rejectedHelp}</small>
                                      </span>
                                      <span>{runtimeConfirmation.rejectedReason ?? sessionWorkspaceCopy.runtimeDrawer.rejectedReasonFallback}</span>
                                    </section>
                                  ) : null}
                                  <div className="runtime-generic-shell-command-rail">
                                    <Button
                                      unstyled
                                      type="button"
                                      onClick={createGenericRuntimeConfirmation}
                                      disabled={!props.onCreateRuntimeConfirmation || !activeProjectId || !runtimeGenericShellCommand.trim() || loadingRuntimeBusy}
                                      {...controlBusyProps(loadingRuntimeBusy)}
                                    >
                                      {sessionWorkspaceCopy.runtimeDrawer.createGenericShellConfirmation}
                                    </Button>
                                    {runtimeConfirmation?.status === 'pending' ? (
                                      <Button unstyled type="button" onClick={rejectGenericRuntimeConfirmation} disabled={!props.onRejectRuntimeOperation || loadingRuntimeBusy} {...controlBusyProps(loadingRuntimeBusy)}>
                                        {sessionWorkspaceCopy.runtimeDrawer.rejectGenericShellConfirmation}
                                      </Button>
                                    ) : null}
                                    {runtimeConfirmation?.status !== 'rejected' ? (
                                      <Button
                                        unstyled
                                        type="button"
                                        onClick={confirmAndStartGenericRuntime}
                                        disabled={!props.onConfirmRuntimeOperation || !runtimeConfirmation || runtimeConfirmation.status !== 'pending' || !genericShellCriticalConfirmed || loadingRuntimeBusy}
                                        {...controlBusyProps(loadingRuntimeBusy)}
                                      >
                                        {sessionWorkspaceCopy.runtimeDrawer.confirmAndStartGenericShell}
                                      </Button>
                                    ) : null}
                                  </div>
                                  {runtimeConfirmation?.status === 'pending' ? (
                                    <section className="runtime-generic-shell-state-row" aria-label={sessionWorkspaceCopy.runtimeDrawer.rejectImpactAria}>
                                      <span className="runtime-generic-shell-copy">
                                        <strong>{sessionWorkspaceCopy.runtimeDrawer.rejectImpactTitle}</strong>
                                        <small>{sessionWorkspaceCopy.runtimeDrawer.rejectImpactHelp}</small>
                                      </span>
                                      <span>{sessionWorkspaceCopy.runtimeDrawer.rejectImpactBody}</span>
                                    </section>
                                  ) : null}
                                </section>
                              ) : null}
                              <section className="runtime-session-list runtime-session-row-list" aria-label={sessionWorkspaceCopy.runtimeDrawer.runtimeSessions}>
                                <div className="drawer-header-row">
                                  <strong>{sessionWorkspaceCopy.runtimeDrawer.runtimeSessions}</strong>
                                  <Button unstyled type="button" onClick={startRuntimeSession} disabled={!activeProjectId || !runtime.aiCli.available || loadingRuntimeBusy} {...controlBusyProps(loadingRuntimeBusy)}>
                                    {sessionWorkspaceCopy.runtimeDrawer.startRuntimeSession}
                                  </Button>
                                </div>
                                <div className="runtime-session-filter-grid runtime-session-filter-row" aria-label={sessionWorkspaceCopy.runtimeDrawer.runtimeSessionSearch}>
                                  {/* 会话筛选拆成显式搜索行和开关行，避免 label 把输入、复选框和布局语义混在一起。 */}
                                  <section className="runtime-session-filter-control-row" aria-label={sessionWorkspaceCopy.runtimeDrawer.searchSessions}>
                                    <span className="runtime-session-filter-copy">
                                      <strong>{sessionWorkspaceCopy.runtimeDrawer.searchSessions}</strong>
                                      <small>{sessionWorkspaceCopy.runtimeDrawer.searchSessionsHelp}</small>
                                    </span>
                                    <span className="runtime-session-filter-field">
                                      <input type="search" aria-label={sessionWorkspaceCopy.runtimeDrawer.searchSessions} value={runtimeSearchQuery} onChange={(event) => setRuntimeSearchQuery(event.currentTarget.value)} />
                                    </span>
                                  </section>
                                  <span className="runtime-session-filter-toggle-row">
                                    <input aria-label={sessionWorkspaceCopy.runtimeDrawer.favoritesOnly} type="checkbox" checked={runtimeFavoriteOnly} onChange={(event) => setRuntimeFavoriteOnly(event.currentTarget.checked)} />
                                    <span>{sessionWorkspaceCopy.runtimeDrawer.favoritesOnly}</span>
                                  </span>
                                  <span className="runtime-session-filter-toggle-row">
                                    <input aria-label={sessionWorkspaceCopy.runtimeDrawer.showArchived} type="checkbox" checked={runtimeShowArchived} onChange={(event) => setRuntimeShowArchived(event.currentTarget.checked)} />
                                    <span>{sessionWorkspaceCopy.runtimeDrawer.showArchived}</span>
                                  </span>
                                  <Button unstyled type="button" onClick={refreshRuntimeSessions} disabled={!props.onLoadRuntimeSessions || loadingRuntimeBusy} {...controlBusyProps(loadingRuntimeBusy)}>
                                    {sessionWorkspaceCopy.runtimeDrawer.applyFilters}
                                  </Button>
                                </div>
                                {runtimeSessions.length === 0 ? (
                                  <span className="runtime-session-empty-row">{sessionWorkspaceCopy.runtimeDrawer.emptyRuntimeSessions}</span>
                                ) : (
                                  runtimeSessions.slice(0, 5).map((session) => (
                                    <div className="runtime-session-row" key={session.id}>
                                      <span className="runtime-row-copy">
                                        <strong>{[session.command, ...session.args].join(' ')}</strong>
                                        <span>
                                          {formatRuntimeSessionStatus(session.status, sessionWorkspaceCopy.runtimeDrawer)} · {session.cwd}
                                        </span>
                                        <small>{session.summary ?? sessionWorkspaceCopy.runtimeDrawer.sessionSummaryFallback}</small>
                                      </span>
                                      <div className="runtime-session-action-rail" aria-label={sessionWorkspaceCopy.runtimeDrawer.runtimeSessionActionsAria}>
                                        {/* 会话行先暴露高频主操作，低频整理/导出/删除收进第二行动作，避免继续复用任务按钮堆。 */}
                                        <span className="runtime-session-primary-command-rail">
                                          <Button unstyled type="button" onClick={() => generateRuntimeSessionSummary(session.id)}>
                                            {sessionWorkspaceCopy.runtimeDrawer.generateSummary}
                                          </Button>
                                          <Button unstyled type="button" onClick={() => createTaskFromRuntimeSession(session)}>
                                            {sessionWorkspaceCopy.runtimeDrawer.createTaskFromSession}
                                          </Button>
                                        </span>
                                        <span className="runtime-session-secondary-command-rail">
                                          <Button unstyled type="button" onClick={() => setRuntimeSessionFavorite(session)}>
                                            {session.favorite ? sessionWorkspaceCopy.runtimeDrawer.unfavoriteSession : sessionWorkspaceCopy.runtimeDrawer.favoriteSession}
                                          </Button>
                                          {session.archived ? (
                                            <Button unstyled type="button" onClick={() => restoreRuntimeSession(session.id)}>
                                              {sessionWorkspaceCopy.runtimeDrawer.restoreSession}
                                            </Button>
                                          ) : (
                                            <Button unstyled type="button" onClick={() => archiveRuntimeSession(session.id)}>
                                              {sessionWorkspaceCopy.runtimeDrawer.archiveSession}
                                            </Button>
                                          )}
                                          <Button unstyled type="button" onClick={() => exportRuntimeLogs(session.id)}>
                                            {sessionWorkspaceCopy.runtimeDrawer.exportCurrentLog}
                                          </Button>
                                          <Button unstyled type="button" className="runtime-session-danger-action" onClick={() => deleteRuntimeSession(session.id)}>
                                            {sessionWorkspaceCopy.runtimeDrawer.deleteSession}
                                          </Button>
                                        </span>
                                      </div>
                                      {session.status === 'running' ? (
                                        <section className="runtime-session-live-controls" aria-label={sessionWorkspaceCopy.runtimeDrawer.runtimeInputAria}>
                                          {/* 运行中输入拆成说明列和控件列，避免 label 包住按钮造成抽屉内部继续像临时表单。 */}
                                          <section className="runtime-session-compose-row" aria-label={sessionWorkspaceCopy.runtimeDrawer.runtimeInputSendAria}>
                                            <span className="runtime-session-compose-copy">
                                              <strong>{sessionWorkspaceCopy.runtimeDrawer.runtimeInputTitle}</strong>
                                              <small>{sessionWorkspaceCopy.runtimeDrawer.runtimeInputHelp}</small>
                                            </span>
                                            <span className="runtime-session-compose-field">
                                              <input aria-label={sessionWorkspaceCopy.runtimeDrawer.runtimeInputAria} value={runtimeInput} onChange={(event) => setRuntimeInput(event.currentTarget.value)} />
                                              <Button unstyled type="button" onClick={() => sendRuntimeInput(session.id)} disabled={!runtimeInput.trim() || loadingRuntimeBusy} {...controlBusyProps(loadingRuntimeBusy)}>
                                                {sessionWorkspaceCopy.runtimeDrawer.sendRuntimeInput}
                                              </Button>
                                            </span>
                                          </section>
                                          <span className="runtime-session-terminal-command-rail" aria-label={sessionWorkspaceCopy.runtimeDrawer.terminalControlsAria}>
                                            <Button unstyled type="button" onClick={() => interruptRuntimeSession(session.id)}>
                                              {sessionWorkspaceCopy.runtimeDrawer.interrupt}
                                            </Button>
                                            <Button unstyled type="button" onClick={() => resizeRuntimeSession(session.id)}>
                                              {sessionWorkspaceCopy.runtimeDrawer.resizeTerminal}
                                            </Button>
                                            <Button unstyled type="button" onClick={() => loadRuntimeTerminalSnapshot(session.id)}>
                                              {sessionWorkspaceCopy.runtimeDrawer.loadTerminalSnapshot}
                                            </Button>
                                            <Button unstyled type="button" className="runtime-session-stop-action" onClick={() => stopRuntimeSession(session.id)}>
                                              {sessionWorkspaceCopy.runtimeDrawer.stopSession}
                                            </Button>
                                          </span>
                                        </section>
                                      ) : null}
                                      {session.status === 'orphan_detected' ? (
                                        <section className="runtime-session-orphan-controls" aria-label={sessionWorkspaceCopy.runtimeDrawer.orphanControlsAria}>
                                          {/* 孤儿会话只保留风险说明和终止入口，避免伪装成可继续输入的运行中表单。 */}
                                          <span className="runtime-session-orphan-copy">
                                            <strong>{sessionWorkspaceCopy.runtimeDrawer.orphanTitle(session.pid ?? sessionWorkspaceCopy.runtimeDrawer.unknownPid)}</strong>
                                            <small>{sessionWorkspaceCopy.runtimeDrawer.orphanHelp}</small>
                                          </span>
                                          <span className="runtime-session-orphan-command-rail">
                                            <Button unstyled type="button" className="runtime-session-orphan-stop-action" onClick={() => stopRuntimeSession(session.id)}>
                                              {sessionWorkspaceCopy.runtimeDrawer.orphanStop}
                                            </Button>
                                          </span>
                                        </section>
                                      ) : null}
                                    </div>
                                  ))
                                )}
                              </section>
                              {runtimeLogs.length > 0 ? (
                                <section className="runtime-log-workbench" aria-label={sessionWorkspaceCopy.runtimeDrawer.logsAria}>
                                  <div className="runtime-log-toolbar">
                                    <span className="runtime-log-title">
                                      <strong>{sessionWorkspaceCopy.runtimeDrawer.logsTitle}</strong>
                                      <small>{sessionWorkspaceCopy.runtimeDrawer.logsHelp}</small>
                                    </span>
                                    <span className="runtime-log-command-rail" aria-label={sessionWorkspaceCopy.runtimeDrawer.logActionsAria}>
                                      {/* Runtime 日志抽屉只保留一条工具栏：搜索、复制、折叠和导出聚合到同一组，避免表单和按钮继续散落。 */}
                                      <Button unstyled type="button" onClick={copyRuntimeLogs}>
                                        {sessionWorkspaceCopy.runtimeDrawer.copyLogs}
                                      </Button>
                                      <Button unstyled type="button" onClick={() => setRuntimeLogsCollapsed((current) => !current)}>
                                        {runtimeLogsCollapsed ? sessionWorkspaceCopy.runtimeDrawer.expandLogs : sessionWorkspaceCopy.runtimeDrawer.collapseLogs}
                                      </Button>
                                      <span className="sr-only">{sessionWorkspaceCopy.runtimeDrawer.expandLogs}</span>
                                      <Button unstyled type="button" onClick={() => exportRuntimeLogs(runtimeLogs[0]?.sessionId ?? '')}>
                                        {sessionWorkspaceCopy.runtimeDrawer.exportCurrentLog}
                                      </Button>
                                    </span>
                                  </div>
                                  <section className="runtime-log-search-control-row" aria-label={sessionWorkspaceCopy.runtimeDrawer.logSearchAria}>
                                    <span className="runtime-log-search-copy">
                                      <strong>{sessionWorkspaceCopy.runtimeDrawer.logSearchTitle}</strong>
                                      <small>{sessionWorkspaceCopy.runtimeDrawer.logSearchHelp}</small>
                                    </span>
                                    <span className="runtime-log-search-field">
                                      <input type="search" aria-label={sessionWorkspaceCopy.runtimeDrawer.logSearchTitle} value={runtimeLogSearchQuery} onChange={(event) => setRuntimeLogSearchQuery(event.currentTarget.value)} />
                                    </span>
                                  </section>
                                  <div className="runtime-log-state-row">
                                    <small>{sessionWorkspaceCopy.runtimeDrawer.logExportState(runtimeLogExportStatusCopy, runtimeLogCopyStatusCopy)}</small>
                                    <span className="log-legend">{sessionWorkspaceCopy.runtimeDrawer.logLegend}</span>
                                  </div>
                                  <div className="runtime-log-stream" aria-label={sessionWorkspaceCopy.runtimeDrawer.rawOutputAria}>
                                    <RuntimeXtermPane
                                      logs={runtimeLogs}
                                      enabled={runtimeStatus?.terminal?.provider === 'node-pty' && runtimeStatus.terminal.pty.available === true}
                                      ariaLabel={sessionWorkspaceCopy.runtimeDrawer.terminalAria}
                                    />
                                    {!runtimeLogsCollapsed ? <code className="runtime-log-line output">{projectedRuntimeLogOutput}</code> : <span>{sessionWorkspaceCopy.runtimeDrawer.collapsedLogs}</span>}
                                  </div>
                                </section>
                              ) : null}
                            </section>
                          ) : null}

                          {conversationDrawer === 'changes' ? (
                            <section className="product-drawer-pane conversation-drawer-sheet conversation-drawer-sheet-changes conversation-change-workbench" aria-label={secondaryDrawerCopy.changesLabel}>
                              <div className="drawer-header-row">
                                <strong>{gitDiffCopy.title}</strong>
                                <Button unstyled type="button" onClick={loadGitDiff} disabled={!props.onLoadGitDiff || loadingDiffBusy} {...controlBusyProps(loadingDiffBusy)}>
                                  {loadingDiffBusy ? secondaryDrawerCopy.loadingDiff : secondaryDrawerCopy.loadDiff}
                                </Button>
                              </div>
                              {changedFiles.length === 0 ? (
                                <section className="conversation-change-empty-row" aria-label={secondaryDrawerCopy.noLoadedChangesAria}>
                                  <span className="conversation-change-file-copy">
                                    <strong>{secondaryDrawerCopy.noLoadedChangesTitle}</strong>
                                    <small>{secondaryDrawerCopy.noLoadedChangesHelp}</small>
                                  </span>
                                </section>
                              ) : (
                                <div className="conversation-change-file-list" aria-label={secondaryDrawerCopy.changedFilesAria}>
                                  {changedFiles.slice(0, 12).map((file) => (
                                    <article className="conversation-change-file-row" key={file}>
                                      <span className="conversation-change-file-copy">
                                        <strong>{file}</strong>
                                        <small>{secondaryDrawerCopy.realGitDiffFile}</small>
                                      </span>
                                      <span className="conversation-change-file-meta">{secondaryDrawerCopy.loaded}</span>
                                    </article>
                                  ))}
                                </div>
                              )}
                            </section>
                          ) : null}

                          {conversationDrawer === 'templates' ? (
                            <section className="product-drawer-pane conversation-drawer-sheet conversation-drawer-sheet-templates task-template-workbench" aria-label={secondaryDrawerCopy.templatesLabel}>
                              {/* 任务模板抽屉只负责选择真实模板并创建任务，模板说明和套用动作必须在同一行内可扫描。 */}
                              <div className="drawer-header-row">
                                <strong>{secondaryDrawerCopy.templatesLabel}</strong>
                                <Button unstyled type="button" onClick={loadTaskTemplates} disabled={!props.onLoadTaskTemplates || loadingTemplatesBusy} {...controlBusyProps(loadingTemplatesBusy)}>
                                  {actionState === 'loading-templates' ? secondaryDrawerCopy.loadingTemplates : secondaryDrawerCopy.loadTemplates}
                                </Button>
                              </div>
                              <section className="task-template-list" aria-label={secondaryDrawerCopy.templateListAria}>
                                {taskTemplates.length === 0 ? (
                                  <div className="task-template-empty-row" aria-label={secondaryDrawerCopy.emptyTemplatesAria}>
                                    <span className="task-template-copy">
                                      <strong>{secondaryDrawerCopy.emptyTemplatesTitle}</strong>
                                      <span>{secondaryDrawerCopy.emptyTemplatesHelp}</span>
                                    </span>
                                    <span className="task-template-command-rail">
                                      <Button unstyled type="button" onClick={loadTaskTemplates} disabled={!props.onLoadTaskTemplates || loadingTemplatesBusy} {...controlBusyProps(loadingTemplatesBusy)}>
                                        {actionState === 'loading-templates' ? secondaryDrawerCopy.loadingTemplates : secondaryDrawerCopy.loadTemplates}
                                      </Button>
                                    </span>
                                  </div>
                                ) : (
                                  taskTemplates.map((template) => (
                                    <div className="task-template-row" key={template.id}>
                                      <span className="task-template-copy">
                                        <strong>{template.name}</strong>
                                        <span>{template.description || (template.builtIn ? secondaryDrawerCopy.builtInTaskTemplate : secondaryDrawerCopy.projectTaskTemplate)}</span>
                                        <small>{template.builtIn ? secondaryDrawerCopy.builtInTemplate : secondaryDrawerCopy.projectTemplate}</small>
                                      </span>
                                      <span className="task-template-command-rail">
                                        <Button unstyled type="button" onClick={() => createTaskFromTemplate(template.id)}>
                                          {secondaryDrawerCopy.applyTemplate}
                                        </Button>
                                      </span>
                                    </div>
                                  ))
                                )}
                              </section>
                            </section>
                          ) : null}
                        </WorkspaceDrawer>
                      ) : null}
                    </MotionPresence>
                  </section>
                </section>
              ) : null}

              <MotionPresence>
                {sessionDrawerTarget ? (
                  <WorkspaceDrawer
                    presentation="floating"
                    backdrop="dimmed"
                    size="wide"
                    label={appShellSettings.appLanguage === 'zh-CN' ? '当前会话' : 'Current conversation'}
                    backdropLabel={taskWorkspaceCopy.taskConversationDrawerBackdrop}
                    closeLabel={taskWorkspaceCopy.taskConversationDrawerClose}
                    headerAction={
                      <Button
                        variant="secondary"
                        size="compact"
                        disabled={!sessionDrawerReady}
                        onClick={() => {
                          if (sessionDrawerReady && selectedNativeConversation) return openNativeConversationPage(selectedNativeConversation);
                        }}
                      >
                        {appShellSettings.appLanguage === 'zh-CN' ? '进入会话页' : 'Open conversation page'}
                      </Button>
                    }
                    className={`task-conversation-drawer session-codex-parity-v1 theme-${appShellSettings.appearance}`}
                    portalStyle={workspaceDrawerPortalStyle}
                    onClose={() => setSessionDrawerTarget(undefined)}
                  >
                    {sessionDrawerReady ? (
                      renderNativeConversationWorkspace((taskId) => {
                        setSessionDrawerTarget(undefined);
                        void openTaskDetailPane(taskId);
                      })
                    ) : sessionDrawerTarget.status === 'empty' ? (
                      <section className="task-conversation-drawer-loading" role="status">
                        <p>{appShellSettings.appLanguage === 'zh-CN' ? '此任务尚未创建会话。' : 'This task has no conversation yet.'}</p>
                      </section>
                    ) : sessionDrawerTarget.status === 'error' ? (
                      <section className="task-conversation-drawer-loading task-conversation-drawer-error" role="status">
                        <p>{taskWorkspaceCopy.taskConversationDrawerUnavailable}</p>
                        {sessionDrawerTarget.taskId ? (
                          <Button variant="secondary" size="compact" onClick={() => openTaskConversationDrawer(sessionDrawerTarget.taskId!, sessionDrawerTarget.conversationId)}>
                            {taskWorkspaceCopy.taskConversationDrawerRetry}
                          </Button>
                        ) : null}
                      </section>
                    ) : (
                      <section className="task-conversation-drawer-loading" role="status" aria-live="polite">
                        {taskWorkspaceCopy.taskConversationDrawerLoading}
                      </section>
                    )}
                  </WorkspaceDrawer>
                ) : null}
              </MotionPresence>

              <MotionPresence>
                {Boolean(taskGitReviewState) && (snapshot.tasks.find((task) => task.id === taskGitReviewState?.taskId) ?? null) ? (
                  <Suspense fallback={null}>
                    <LazyTaskGitReviewModal
                      open={Boolean(taskGitReviewState)}
                      language={appShellSettings.appLanguage}
                      task={snapshot.tasks.find((task) => task.id === taskGitReviewState?.taskId) ?? null}
                      projectName={snapshot.projects.find((project) => project.id === snapshot.tasks.find((task) => task.id === taskGitReviewState?.taskId)?.projectId)?.name}
                      client={props.nativeConversationClient ?? null}
                      mode={taskGitReviewState?.mode ?? 'commit'}
                      preferredWorkspaceId={taskGitReviewState?.workspaceId}
                      onClose={closeTaskGitReview}
                    />
                  </Suspense>
                ) : null}
              </MotionPresence>

              {activeNavTarget === 'settings' ? (
                <section className="workspace-view workspace-view-settings settings-reference-shell" aria-label={settingsWorkspaceCopy.viewAria}>
                  <aside className="settings-sidebar-shell" aria-label={settingsWorkspaceCopy.categoryListAria}>
                    <Button
                      unstyled
                      type="button"
                      className="settings-return-button"
                      onClick={() => {
                        if (isStandaloneSettingsWindow()) return window.close();
                        const intent = pendingImport.current;
                        pendingImport.current = null;
                        if (settingsOrigin === 'plan' && intent && zentaoInstances.length && snapshot.projects.some((project) => project.id === intent.projectId)) setPlanImport(intent);
                        handleMainNavigate(settingsOrigin);
                      }}
                    >
                      <span aria-hidden="true">←</span>
                      <span>{settingsWorkspaceCopy.returnToApp}</span>
                    </Button>
                    <span className="settings-query-field">
                      <MagnifyingGlass aria-hidden="true" weight="regular" />
                      <input
                        className="settings-query-control"
                        type="search"
                        aria-label={settingsWorkspaceCopy.searchAria}
                        placeholder={settingsWorkspaceCopy.searchPlaceholder}
                        value={settingsSearchQuery}
                        onChange={(event) => setSettingsSearchQuery(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') {
                            event.preventDefault();
                            setSettingsSearchQuery('');
                          }
                        }}
                      />
                    </span>
                    <nav
                      className="settings-section-nav settings-sidebar-nav"
                      aria-label={settingsWorkspaceCopy.categoryListAria}
                      role="tablist"
                      aria-orientation="vertical"
                      data-inline-rail-keyboard="vertical"
                      onKeyDown={handleInlineRailKeyboardNavigation}
                    >
                      {visibleSettingsGroups.map((group) => (
                        <div className="settings-sidebar-group" role="presentation" key={group.group}>
                          <span className="settings-sidebar-group-title" role="presentation">
                            {group.group}
                          </span>
                          {group.items.map(([id, label, SectionIcon]) => (
                            <Button
                              unstyled
                              key={id}
                              id={`${settingsPanelId}-${id}`}
                              type="button"
                              className={`settings-section-button ${settingsCategory === id ? 'selected' : ''}`}
                              role="tab"
                              aria-controls={settingsPanelId}
                              aria-selected={settingsCategory === id}
                              tabIndex={settingsNavigationTabStop === id ? 0 : -1}
                              data-inline-rail-item="true"
                              onClick={() => setSettingsCategory(id)}
                            >
                              <SectionIcon className="settings-section-icon" weight="regular" aria-hidden="true" />
                              <span className="settings-section-label">{label}</span>
                            </Button>
                          ))}
                        </div>
                      ))}
                    </nav>
                    {visibleSettingsItems.length === 0 ? <p role="status">{appShellSettings.appLanguage === 'zh-CN' ? '没有匹配的设置分段' : 'No matching settings sections'}</p> : null}
                  </aside>
                  <section key={settingsCategory} id={settingsPanelId} role="tabpanel" tabIndex={0} className="settings-detail-pane" aria-labelledby={`${settingsPanelId}-${settingsCategory}`}>
                    <div className="settings-content-column">
                      {settingsCategory === 'menu-bar' ? <MenuBarUsageSettingsPane value={appShellSettings} client={props.nativeConversationClient ?? null} onChange={setAppShellSettings} /> : null}
                      {settingsCategory === 'general' ? (
                        <GeneralSettingsPane value={appShellSettings} menuItems={menuItems} onMenuSaved={state.publishSidebarMenu} client={props.nativeConversationClient?.settings ?? null} onChange={setAppShellSettings} />
                      ) : null}
                      {settingsCategory === 'projects' ? (
                        <Suspense fallback={null}>
                          <LazyProjectSettingsPane
                            title={settingsWorkspaceCopy.categories.projects}
                            zh={appShellSettings.appLanguage === 'zh-CN'}
                            projects={orderedProjects.filter((project) => !isManagedWorkspaceId(project.id))}
                            currentId={selectedProjectId}
                            busy={creatingProjectBusy}
                            onCreate={projectCreationReady ? openProjectCreateDialog : undefined}
                            onRename={props.onUpdateProject ? renameProjectDisplayName : undefined}
                            onDelete={props.onDeleteProject ? deleteProject : undefined}
                          />
                        </Suspense>
                      ) : null}
                      {settingsCategory === 'agents' ? (
                        <GlobalAgentSettingsPane
                          ref={globalAgentSettingsRef}
                          language={appShellSettings.appLanguage}
                          client={props.nativeConversationClient?.settings ?? null}
                          onDirtyChange={setGlobalAgentSettingsDirty}
                          onRequestLeave={(leave) => requestWorkspaceLeaveRef.current(leave)}
                        />
                      ) : null}
                      {settingsCategory === 'usage' ? (
                        <CodexUsageSettingsPane
                          client={props.nativeConversationClient ?? null}
                          language={appShellSettings.appLanguage}
                          refreshRevision={codexUsageRevision}
                          providerId={props.shellNavigation?.usageProviderId}
                          onProviderChange={props.shellNavigation?.onUsageProviderChange}
                          taskClient={props.nativeConversationClient?.tasks ?? null}
                          projects={orderedProjects.map((project) => ({ id: project.id, name: project.name }))}
                        />
                      ) : null}
                      {settingsCategory === 'memory' && props.nativeConversationClient ? (
                        <MemorySettingsPane
                          client={props.nativeConversationClient.memory}
                          language={appShellSettings.appLanguage}
                          projects={snapshot.projects.map((project) => ({ id: project.id, name: project.name }))}
                          initialProjectId={projectDetail?.id}
                        />
                      ) : null}
                      {settingsCategory === 'tasks' ? (
                        <section className="settings-product-pane task-list-settings-pane" aria-label={settingsWorkspaceCopy.categories.tasks}>
                          <header className="settings-page-heading">
                            <span>
                              <h2 className="settings-page-title">{settingsWorkspaceCopy.categories.tasks}</h2>
                            </span>
                            <SettingsSaveStatus status={taskAutosave.status} language={appShellSettings.appLanguage} />
                          </header>
                          <div className="task-fields-workspace">
                            <nav className="task-field-nav" aria-label={appShellSettings.appLanguage === 'zh-CN' ? '任务字段' : 'Task fields'}>
                              {(['priority', 'runStatus'] as const).map((field) => (
                                <Button unstyled className="task-field-tab" key={field} type="button" aria-current={taskField === field ? 'page' : undefined} onClick={() => setTaskField(field)}>
                                  {
                                    {
                                      priority: appShellSettings.appLanguage === 'zh-CN' ? '优先级' : 'Priority',
                                      runStatus: appShellSettings.appLanguage === 'zh-CN' ? '运行状态' : 'Run status',
                                    }[field]
                                  }
                                </Button>
                              ))}
                            </nav>
                            <fieldset className="task-field-detail" onInput={() => taskAutosave.reset()} disabled={taskAutosave.status === 'saving'}>
                              <section className="settings-product-section" aria-labelledby="task-list-sort-settings-title">
                                <header className="settings-section-heading">
                                  <strong id="task-list-sort-settings-title">{appShellSettings.appLanguage === 'zh-CN' ? '其他字段的排序规则' : 'Sort order for other fields'}</strong>
                                  <span>
                                    {appShellSettings.appLanguage === 'zh-CN'
                                      ? '优先级和运行状态仍为系统固定值；拖动定义升序，降序会反转该顺序。此设置对所有项目生效。'
                                      : 'Priority and run status remain fixed system values. Drag to define ascending order; descending reverses it. This applies to every project.'}
                                  </span>
                                </header>
                                <div className="task-enum-order-grid task-enum-order-grid-secondary">
                                  {taskField === 'priority' ? (
                                    <TaskEnumOrderEditor
                                      language={appShellSettings.appLanguage}
                                      title={appShellSettings.appLanguage === 'zh-CN' ? '优先级' : 'Priority'}
                                      description={appShellSettings.appLanguage === 'zh-CN' ? 'P0 至 P4 的业务顺序' : 'Business order for P0 through P4'}
                                      items={taskTableEnumSortOrders.priority.map((value) => ({ value, label: taskPriorityLabels[value] }))}
                                      onChange={(priority) => saveTaskFields({ taskTableEnumSortOrders: normalizeTaskTableEnumSortOrders({ ...appShellSettings.taskTableEnumSortOrders, priority }) })}
                                    />
                                  ) : (
                                    <TaskEnumOrderEditor
                                      language={appShellSettings.appLanguage}
                                      title={appShellSettings.appLanguage === 'zh-CN' ? '运行状态' : 'Run status'}
                                      description={appShellSettings.appLanguage === 'zh-CN' ? 'AI 工作状态的排序' : 'AI work status order'}
                                      items={taskTableEnumSortOrders.runStatus.map((value) => ({ value, label: taskAgentRunStatusLabels[appShellSettings.appLanguage][value] }))}
                                      onChange={(runStatus) => saveTaskFields({ taskTableEnumSortOrders: normalizeTaskTableEnumSortOrders({ ...appShellSettings.taskTableEnumSortOrders, runStatus }) })}
                                    />
                                  )}
                                </div>
                                <div className="task-list-settings-actions">
                                  <Button variant="secondary" size="compact" onClick={() => saveTaskFields({ taskTableEnumSortOrders: { ...taskTableEnumSortOrders, [taskField]: defaultTaskTableEnumSortOrders[taskField] } })}>
                                    {appShellSettings.appLanguage === 'zh-CN' ? '恢复默认顺序' : 'Restore default order'}
                                  </Button>
                                </div>
                              </section>
                            </fieldset>
                          </div>
                        </section>
                      ) : null}
                      {settingsCategory === 'runtime' ? (
                        <section className="settings-product-pane" aria-label={settingsWorkspaceCopy.categories.runtime}>
                          <header className="settings-page-heading">
                            <span>
                              <h2 className="settings-page-title">{settingsWorkspaceCopy.categories.runtime}</h2>
                              <p>{appShellSettings.appLanguage === 'zh-CN' ? '管理远程接管与 Codex 配置导入。' : 'Manage remote control and Codex configuration import.'}</p>
                            </span>
                          </header>
                          <CodexRemoteControlSettings language={appShellSettings.appLanguage} client={props.nativeConversationClient?.remoteControl ?? null} />
                          <CodexConfigImportSettings
                            language={appShellSettings.appLanguage}
                            preview={codexConfigImportPreview}
                            result={codexConfigImportResult}
                            loading={codexConfigImportLoading}
                            error={codexConfigImportError}
                            onRefresh={refreshCodexConfigImport}
                            onImport={importCodexConfig}
                            onActivate={activateCodexConfig}
                          />
                        </section>
                      ) : null}
                      {settingsCategory === 'terminal' ? <TerminalSettingsPane client={props.commandClient ?? null} language={appShellSettings.appLanguage} appearance={appShellSettings.appearance} /> : null}
                      {settingsCategory === 'browser' ? (
                        <BrowserSettingsPane language={appShellSettings.appLanguage} appSettings={appShellSettings} client={props.nativeConversationClient?.settings ?? null} onAppSettingsChange={setAppShellSettings} />
                      ) : null}
                      {settingsCategory === 'network' ? <NetworkSettingsPane value={appShellSettings} client={props.nativeConversationClient ?? null} onChange={setAppShellSettings} /> : null}
                      {settingsCategory === 'models' ? (
                        <div className="model-provider-page">
                          <header className="settings-page-heading model-provider-page-heading">
                            <span>
                              <h2 className="settings-page-title">{settingsWorkspaceCopy.categories.models}</h2>
                              <p>{appShellSettings.appLanguage === 'zh-CN' ? '统一查看订阅账号、可用模型与自定义供应商连接。' : 'Review subscription accounts, available models, and custom provider connections in one place.'}</p>
                            </span>
                            <SettingsSaveStatus status={modelSaveState} language={appShellSettings.appLanguage} />
                          </header>
                          <ModelProviderOverviewCards summaries={modelProviderSummaries} zh={appShellSettings.appLanguage === 'zh-CN'} />
                          <div className="model-provider-section-heading">
                            <h3>{appShellSettings.appLanguage === 'zh-CN' ? '订阅账号' : 'Subscription accounts'}</h3>
                            <small>{appShellSettings.appLanguage === 'zh-CN' ? '登录后即可在会话中选择对应模型' : 'Sign in to use each provider’s models in conversations'}</small>
                          </div>
                          <section className="model-provider-accounts" aria-label={appShellSettings.appLanguage === 'zh-CN' ? '订阅账号' : 'Subscription accounts'}>
                            <CodexAccountSettings controller={modelSetup} onSummaryChange={(summary) => reportModelProviderSummary('codex', summary)} />
                            <CopilotAccountSettings client={props.nativeConversationClient ?? null} language={appShellSettings.appLanguage} onSummaryChange={(summary) => reportModelProviderSummary('copilot', summary)} />
                            <AntigravityAccountSettings client={props.nativeConversationClient ?? null} language={appShellSettings.appLanguage} onSummaryChange={(summary) => reportModelProviderSummary('antigravity', summary)} />
                            <CodeBuddyAccountSettings client={props.nativeConversationClient ?? null} language={appShellSettings.appLanguage} onSummaryChange={(summary) => reportModelProviderSummary('codebuddy', summary)} />
                            <DoubaoAccountSettings client={props.nativeConversationClient ?? null} language={appShellSettings.appLanguage} onSummaryChange={(summary) => reportModelProviderSummary('doubao', summary)} />
                          </section>
                          <ModelConnectionsSettingsPane
                            language={appShellSettings.appLanguage}
                            client={props.nativeConversationClient ?? null}
                            onSaveStateChange={setModelSaveState}
                            onSummaryChange={(summary) => reportModelProviderSummary('custom', summary)}
                          />
                        </div>
                      ) : null}
                      {settingsCategory === 'zentao' ? <ZentaoSettingsPane language={appShellSettings.appLanguage} client={props.nativeConversationClient ?? null} /> : null}
                      {settingsCategory === 'im' ? <ImRobotSettingsPane onOpenMessages={() => handleMainNavigate('messages')} client={props.commandClient ?? null} language={appShellSettings.appLanguage} /> : null}
                      {settingsCategory === 'commands' && props.commandClient ? (
                        <CommandCenterPanel mode="settings" projects={orderedProjects.filter((project) => !isManagedWorkspaceId(project.id))} client={props.commandClient} language={appShellSettings.appLanguage} />
                      ) : null}
                      {settingsCategory === 'release' ? (
                        <section className="settings-product-pane" aria-label={settingsWorkspaceCopy.categories.release}>
                          <h2 className="settings-page-title">{settingsWorkspaceCopy.categories.release}</h2>
                          <div className="settings-group-stack">
                            <section className="release-update-workbench" aria-label={settingsWorkspaceCopy.release.updateAria}>
                              <section className="release-update-command-row" aria-label={settingsWorkspaceCopy.release.updateActionAria}>
                                <span className="release-update-copy">
                                  <strong>{settingsWorkspaceCopy.release.updateTitle}</strong>
                                  <small role="status">
                                    {releaseUpdateStatus?.error
                                      ? describeUserFacingError(releaseUpdateStatus.error, appShellSettings.appLanguage).message
                                      : releaseUpdateCheckState === 'failed'
                                        ? settingsWorkspaceCopy.release.updateFailed
                                        : releaseUpdateStatus && formatReleaseUpdateReason(releaseUpdateStatus, settingsWorkspaceCopy.release)}
                                  </small>
                                </span>
                                <span className="release-update-field">
                                  {/* 进入页面只读取清单，主动检查由更新日志弹窗或原生更新窗口继续处理。 */}
                                  <span>
                                    {releaseUpdateBusy
                                      ? settingsWorkspaceCopy.release.checking
                                      : releaseUpdateCheckState === 'failed'
                                        ? settingsWorkspaceCopy.release.updateStatusLabels.unavailable
                                        : releaseUpdateStatus
                                          ? formatReleaseUpdateLabel(releaseUpdateStatus, settingsWorkspaceCopy.release)
                                          : settingsWorkspaceCopy.release.notChecked}
                                  </span>
                                  {automaticUpdateIndicator ? <small>{settingsWorkspaceCopy.release.installHelp}</small> : null}
                                </span>
                                <span className="release-update-command-rail">
                                  <Button unstyled type="button" onClick={() => openAutomaticUpdate()} disabled={updateButtonBusy || (!automaticUpdateIndicator && !props.onCheckReleaseUpdate)} {...controlBusyProps(updateButtonBusy)}>
                                    {updateButtonBusy ? settingsWorkspaceCopy.release.checking : releaseUpdateCheckState === 'failed' ? settingsWorkspaceCopy.release.retryCheck : settingsWorkspaceCopy.release.checkUpdates}
                                  </Button>
                                </span>
                              </section>
                              <section className="release-update-version-row" aria-label={settingsWorkspaceCopy.release.versionAria}>
                                <span className="release-update-copy">
                                  <strong>{settingsWorkspaceCopy.release.versionTitle}</strong>
                                  <small>
                                    {releaseUpdateStatus?.checkedAt
                                      ? settingsWorkspaceCopy.release.checkedAt(formatArchivedConversationDate(releaseUpdateStatus.checkedAt, appShellSettings.appLanguage))
                                      : settingsWorkspaceCopy.release.notChecked}
                                  </small>
                                </span>
                                <span className="release-update-field">
                                  <span>{settingsWorkspaceCopy.release.currentVersion(releaseUpdateStatus?.currentVersion ?? releaseStatus?.autoUpdate.currentVersion ?? '—')}</span>
                                  <span>{settingsWorkspaceCopy.release.latestVersion(releaseUpdateCheckState === 'failed' ? '—' : (releaseUpdateStatus?.latestVersion ?? '—'))}</span>
                                  {releaseUpdateStatus ? <small>{formatReleaseUpdateChannel(releaseUpdateStatus.channel, settingsWorkspaceCopy.release)}</small> : null}
                                </span>
                                <span className="release-update-command-rail">
                                  <a href={releaseUpdateStatus?.releasePageUrl ?? `${astraReleaseBaseUrl}/latest`}>GitHub Release</a>
                                </span>
                              </section>
                            </section>
                            <section className="release-technical-details">
                              <h3>{appShellSettings.appLanguage === 'zh-CN' ? '安装包与发布详情' : 'Package and release details'}</h3>
                              <section className="release-update-artifact-row" aria-label={settingsWorkspaceCopy.release.artifactAria}>
                                <span className="release-update-copy">
                                  <strong>{settingsWorkspaceCopy.release.artifactTitle}</strong>
                                  <small>
                                    {releaseUpdateStatus?.artifact
                                      ? `${releaseUpdateStatus.artifact.arch} · ${formatReleaseArtifactKind(releaseUpdateStatus.artifact.kind, settingsWorkspaceCopy.release)}`
                                      : settingsWorkspaceCopy.release.waitingArtifact}
                                  </small>
                                </span>
                                <span className="release-update-field">
                                  {releaseUpdateStatus?.artifact ? (
                                    <>
                                      <span>{releaseUpdateStatus.artifact.fileName}</span>
                                      <small>{releaseUpdateStatus.artifact.sha256}</small>
                                    </>
                                  ) : (
                                    <span>{releaseUpdateStatus ? settingsWorkspaceCopy.release.noArtifact : settingsWorkspaceCopy.release.notChecked}</span>
                                  )}
                                </span>
                                <span className="release-update-command-rail">
                                  {releaseUpdateStatus ? <span className="settings-action-meta">{settingsWorkspaceCopy.release.recommendedActions[releaseUpdateStatus.recommendedAction]}</span> : null}
                                </span>
                              </section>
                              {!releaseStatus ? (
                                <section className="settings-product-section" aria-busy={releaseLoadState === 'loading'}>
                                  <p role="status">
                                    {appShellSettings.appLanguage === 'zh-CN'
                                      ? releaseLoadState === 'loading'
                                        ? '正在读取本机发布状态…'
                                        : '无法读取本机发布状态，请重试。'
                                      : releaseLoadState === 'loading'
                                        ? 'Loading local release status…'
                                        : 'Unable to load local release status. Please retry.'}
                                  </p>
                                  {releaseLoadState === 'failed' ? (
                                    <Button unstyled type="button" onClick={() => setReleaseLoadRevision((value) => value + 1)}>
                                      {appShellSettings.appLanguage === 'zh-CN' ? '重试' : 'Retry'}
                                    </Button>
                                  ) : null}
                                </section>
                              ) : (
                                <>
                                  <section className="settings-state-row settings-release-signing-state-row" aria-label={settingsWorkspaceCopy.release.signingAria}>
                                    <span className="settings-row-copy">
                                      <strong>{settingsWorkspaceCopy.release.signingTitle}</strong>
                                    </span>
                                    <span className="settings-row-field">
                                      <span>{formatReleasePresenceStatus('signing', releaseStatus.signing, settingsWorkspaceCopy.release)}</span>
                                      <small>{settingsWorkspaceCopy.release.signingEnvironmentOnly}</small>
                                    </span>
                                  </section>
                                  <section className="settings-state-row settings-release-notarization-state-row" aria-label={settingsWorkspaceCopy.release.notarizationAria}>
                                    <span className="settings-row-copy">
                                      <strong>{settingsWorkspaceCopy.release.notarizationTitle}</strong>
                                    </span>
                                    <span className="settings-row-field">
                                      <span>{formatReleasePresenceStatus('notarization', releaseStatus.notarization, settingsWorkspaceCopy.release)}</span>
                                      <small>{settingsWorkspaceCopy.release.notarizationDescription}</small>
                                    </span>
                                  </section>
                                  <section className="settings-state-row settings-release-cask-state-row" aria-label={settingsWorkspaceCopy.release.caskAria}>
                                    <span className="settings-row-copy">
                                      <strong>{settingsWorkspaceCopy.release.caskTitle}</strong>
                                    </span>
                                    <span className="settings-row-field">
                                      <span>{formatReleasePresenceStatus('homebrewCask', releaseStatus.homebrewCask, settingsWorkspaceCopy.release)}</span>
                                      <small>{releaseStatus.readiness.canBuildUnsignedArtifacts ? settingsWorkspaceCopy.release.unsignedBuildAvailable : settingsWorkspaceCopy.release.unsignedBuildUnavailable}</small>
                                    </span>
                                  </section>
                                  <section className="settings-log-row release-detail-row" aria-label={settingsWorkspaceCopy.release.detailAria}>
                                    <span className="settings-row-copy">
                                      <strong>{settingsWorkspaceCopy.release.detailTitle}</strong>
                                      <small>{settingsWorkspaceCopy.release.detailDescription}</small>
                                    </span>
                                    <span className="settings-row-field settings-evidence-list">
                                      <span>
                                        {settingsWorkspaceCopy.release.autoUpdateReserved} · {formatReleaseAutoUpdateLabel(releaseStatus.autoUpdate, settingsWorkspaceCopy.release)}
                                      </span>
                                      {releaseStatus.autoUpdate.changelogPath ? <small>{releaseStatus.autoUpdate.changelogPath}</small> : null}
                                      <small>{formatReleaseWaitingForItems(releaseStatus.readiness.waitingFor, settingsWorkspaceCopy.release)}</small>
                                      <small>{formatReleaseWaitingForItems(releaseStatus.autoUpdate.waitingFor, settingsWorkspaceCopy.release)}</small>
                                    </span>
                                    <span className="settings-row-action-rail">
                                      <span className="settings-action-meta">{settingsWorkspaceCopy.release.realReleaseStatus}</span>
                                    </span>
                                  </section>
                                </>
                              )}
                            </section>
                          </div>
                        </section>
                      ) : null}
                      {settingsCategory === 'evolution' ? (
                        <Suspense fallback={null}>
                          <EvolutionInsightsPane
                            language={appShellSettings.appLanguage === 'zh-CN' ? 'zh-CN' : 'en-US'}
                            client={props.commandClient?.evolution ?? null}
                            activeProjectId={isStandaloneSettingsWindow() ? undefined : activeProjectId}
                            onOpenTask={openEvolutionTask}
                            subscribe={props.onSubscribeRealtimeEvents}
                            projects={orderedProjects.filter((project) => !isManagedWorkspaceId(project.id)).map((project) => ({ id: project.id, name: project.name }))}
                          />
                        </Suspense>
                      ) : null}
                      {settingsCategory === 'data' ? (
                        <section className="settings-product-pane" aria-label={settingsWorkspaceCopy.categories.data}>
                          <h2 className="settings-page-title">{settingsWorkspaceCopy.categories.data}</h2>
                          <NativeSettingsPane label={settingsWorkspaceCopy.data.paneTitle} className="deep-settings-pane data-settings-pane">
                            <StorageAnalysisPane language={appShellSettings.appLanguage === 'zh-CN' ? 'zh-CN' : 'en-US'} />
                            <section className="settings-data-portability-row" aria-label={settingsWorkspaceCopy.data.portabilityAria}>
                              <span className="settings-row-copy">
                                <strong>{settingsWorkspaceCopy.data.localLogDirectoryTitle}</strong>
                              </span>
                              <span className="settings-row-field">{appShellSettings.localLogDirectory}</span>
                            </section>
                            <section className="settings-data-portability-row" aria-label={settingsWorkspaceCopy.data.configurationTitle}>
                              <span className="settings-row-copy">
                                <strong>{settingsWorkspaceCopy.data.configurationTitle}</strong>
                                <small>{settingsWorkspaceCopy.data.configurationDescription}</small>
                              </span>
                              <span className="settings-row-field">
                                <small role="status">{dataPortabilityStatusCopy}</small>
                              </span>
                              <span className="settings-row-action-rail">
                                <Button unstyled type="button" onClick={() => setTransferDialog({ mode: 'export' })} disabled={!props.onExportLocalSettings || loadingRuntimeBusy} {...controlBusyProps(loadingRuntimeBusy)}>
                                  {settingsWorkspaceCopy.data.exportSettings}
                                </Button>
                                <Button unstyled type="button" onClick={() => importLocalSettings()} disabled={!props.onImportLocalSettings || loadingRuntimeBusy} {...controlBusyProps(loadingRuntimeBusy)}>
                                  {settingsWorkspaceCopy.data.importSettings}
                                </Button>
                              </span>
                            </section>
                            {transferDialog && (
                              <SettingsTransferDialog
                                zh={appShellSettings.appLanguage === 'zh-CN'}
                                mode={transferDialog.mode}
                                busy={loadingRuntimeBusy}
                                cancel={() => setTransferDialog(null)}
                                submit={transferDialog.mode === 'export' ? exportLocalSettings : importLocalSettings}
                              />
                            )}
                            <section className="settings-data-portability-row" aria-label={settingsWorkspaceCopy.data.cacheAria}>
                              <span className="settings-row-copy">
                                <strong>{settingsWorkspaceCopy.data.cacheTitle}</strong>
                                <small>{settingsWorkspaceCopy.data.cacheDescription}</small>
                              </span>
                              <span className="settings-row-field" />
                              <span className="settings-row-action-rail">
                                <Button unstyled type="button" onClick={clearNetworkCache} disabled={!window.astra?.clearNetworkCache || loadingRuntimeBusy} {...controlBusyProps(loadingRuntimeBusy)}>
                                  {settingsWorkspaceCopy.data.clearNetworkCache}
                                </Button>
                              </span>
                            </section>
                          </NativeSettingsPane>
                          <section className="settings-archived-conversations-row" aria-label={settingsWorkspaceCopy.data.archivedConversationsAria}>
                            <span className="settings-row-copy">
                              <strong>{settingsWorkspaceCopy.data.archivedConversationsTitle}</strong>
                              <small>{settingsWorkspaceCopy.data.archivedConversationsDescription}</small>
                            </span>
                            <div className="settings-archive-filters">
                              <AstraSelect
                                size="regular"
                                ariaLabel={appShellSettings.appLanguage === 'zh-CN' ? '筛选归档项目' : 'Filter archived projects'}
                                value={archiveProjectId}
                                onChange={(id) => {
                                  setArchiveProjectId(id);
                                  setSelectedArchiveIds([]);
                                  setArchiveRequestedPage(1);
                                }}
                                options={[
                                  { value: '', label: appShellSettings.appLanguage === 'zh-CN' ? '全部项目' : 'All projects' },
                                  ...Array.from(new Map(archiveItems.map(({ conversation, project }) => [conversation.projectId, { value: conversation.projectId, label: project?.name ?? conversation.projectId }])).values()),
                                ]}
                              />
                              <input
                                type="search"
                                className="settings-list-search"
                                aria-label={appShellSettings.appLanguage === 'zh-CN' ? '搜索归档会话' : 'Search archived conversations'}
                                placeholder={appShellSettings.appLanguage === 'zh-CN' ? '搜索标题、项目或任务编号' : 'Search title, project or task'}
                                value={archiveQuery}
                                onChange={(event) => {
                                  setArchiveQuery(event.currentTarget.value);
                                  setSelectedArchiveIds([]);
                                  setArchiveRequestedPage(1);
                                }}
                              />
                            </div>
                            <div className="settings-archive-actions">
                              <label className="settings-archive-select-all">
                                <input
                                  type="checkbox"
                                  aria-label={settingsWorkspaceCopy.data.selectAllArchivedConversations}
                                  checked={filteredArchives.length > 0 && selectedArchiveConversations.length === filteredArchives.length}
                                  disabled={archivedConversationLoadState === 'loading' || archiveDeleteBusy || filteredArchives.length === 0}
                                  onChange={(event) => setSelectedArchiveIds(event.currentTarget.checked ? filteredArchives.map(({ conversation }) => conversation.id) : [])}
                                />
                                <span>{settingsWorkspaceCopy.data.selectAllArchivedConversations}</span>
                              </label>
                              {selectedArchiveConversations.length > 0 ? <small className="settings-archive-actions-output">{settingsWorkspaceCopy.data.archivedSelectedCount(selectedArchiveConversations.length)}</small> : null}
                              {archiveDeleteBusy ? <small className="settings-archive-actions-output">{settingsWorkspaceCopy.data.deletingArchivedConversations}</small> : null}
                              <Button
                                unstyled
                                type="button"
                                className="settings-archive-delete-button"
                                disabled={selectedArchiveConversations.length === 0 || archiveDeleteBusy || !props.nativeConversationClient}
                                onClick={() => requestArchiveDelete(selectedArchiveConversations)}
                              >
                                {settingsWorkspaceCopy.data.deleteSelectedArchivedConversations}
                              </Button>
                              <Button
                                unstyled
                                type="button"
                                className="settings-archive-delete-button"
                                disabled={filteredArchives.length === 0 || archiveDeleteBusy || !props.nativeConversationClient}
                                onClick={() => requestArchiveDelete(filteredArchives.map(({ conversation }) => conversation))}
                              >
                                {settingsWorkspaceCopy.data.deleteAllArchivedConversations}
                              </Button>
                            </div>
                            <span className="settings-archived-conversation-list" aria-live="polite">
                              {archivedConversationLoadState === 'loading' ? <small>{settingsWorkspaceCopy.data.loadingArchivedConversations}</small> : null}
                              {archivedConversationLoadState === 'error' ? (
                                <span className="settings-archived-conversation-state" role="alert">
                                  <VisibleApplicationError error={archivedConversationError ?? settingsWorkspaceCopy.data.archivedConversationsError} language={appShellSettings.appLanguage === 'zh-CN' ? 'zh-CN' : 'en'} />
                                  <Button unstyled type="button" onClick={() => refreshArchivedConversations()}>
                                    {settingsWorkspaceCopy.data.retryArchivedConversations}
                                  </Button>
                                </span>
                              ) : null}
                              {archiveActionError ? (
                                <small role="alert">
                                  <VisibleApplicationError error={archiveActionError} language={appShellSettings.appLanguage === 'zh-CN' ? 'zh-CN' : 'en'} />
                                </small>
                              ) : null}
                              {archivedConversationLoadState === 'ready' && filteredArchives.length === 0 ? (
                                <small>
                                  {normalizedArchiveQuery || archiveProjectId
                                    ? appShellSettings.appLanguage === 'zh-CN'
                                      ? '没有匹配的归档会话。'
                                      : 'No matching archived conversations.'
                                    : settingsWorkspaceCopy.data.emptyArchivedConversations}
                                </small>
                              ) : null}
                              {filteredArchives.slice((archivePage - 1) * settingsPageSize, archivePage * settingsPageSize).map(({ conversation, task, project }) => {
                                return (
                                  <span className="settings-archived-conversation-item" key={conversation.id}>
                                    <input
                                      type="checkbox"
                                      className="settings-archived-conversation-check"
                                      aria-label={settingsWorkspaceCopy.data.archivedConversationSelectionAria(conversationDisplayTitle(conversation.title, task?.title, appShellSettings.appLanguage))}
                                      checked={selectedArchiveIdSet.has(conversation.id)}
                                      disabled={archiveDeleteBusy}
                                      onChange={(event) => {
                                        // React 可能延迟执行状态更新，事件返回后 currentTarget 已经失效。
                                        const checked = event.currentTarget.checked;
                                        setSelectedArchiveIds((current) => (checked ? [...current, conversation.id] : current.filter((id) => id !== conversation.id)));
                                      }}
                                    />
                                    <span className="settings-archived-conversation-copy">
                                      <strong>{conversationDisplayTitle(conversation.title, task?.title, appShellSettings.appLanguage)}</strong>
                                      <small>
                                        {task
                                          ? settingsWorkspaceCopy.data.archivedConversationContext(project?.name ?? conversation.projectId, task.taskCode ?? task.id)
                                          : settingsWorkspaceCopy.data.archivedProjectConversationContext(project?.name ?? conversation.projectId)}
                                      </small>
                                      <time className="settings-archive-date" dateTime={conversation.updatedAt}>
                                        {formatArchivedConversationDate(conversation.updatedAt, appShellSettings.appLanguage)}
                                      </time>
                                    </span>
                                    <span className="settings-archived-conversation-actions">
                                      <Button unstyled type="button" disabled={restoringArchivedConversationId !== null || archiveDeleteBusy} onClick={() => restoreArchivedConversation(conversation)}>
                                        {restoringArchivedConversationId === conversation.id ? settingsWorkspaceCopy.data.restoringArchivedConversation : settingsWorkspaceCopy.data.restoreArchivedConversation}
                                      </Button>
                                      <Button
                                        unstyled
                                        type="button"
                                        className="settings-archive-delete-button"
                                        disabled={restoringArchivedConversationId !== null || archiveDeleteBusy || !props.nativeConversationClient}
                                        onClick={() => requestArchiveDelete([conversation])}
                                      >
                                        {settingsWorkspaceCopy.data.deleteArchivedConversation}
                                      </Button>
                                    </span>
                                  </span>
                                );
                              })}
                            </span>
                            <SettingsPagination
                              label={settingsWorkspaceCopy.data.archivedConversationsTitle}
                              language={appShellSettings.appLanguage}
                              total={filteredArchives.length}
                              page={archivePage}
                              onChange={setArchiveRequestedPage}
                              disabled={archivedConversationLoadState === 'loading'}
                            />
                          </section>
                        </section>
                      ) : null}
                    </div>
                  </section>
                </section>
              ) : null}
            </Suspense>
          </ProjectToolsWorkspace>
        </ProjectLocationContext.Provider>
      </section>
      {projectToolsVisible && selectedProject && !isStandaloneSettingsWindow() && (
        <ProjectBottomPanel
          key={selectedProject.id}
          projectId={selectedProject.id}
          active={activeTool}
          zh={codeWorkspaceZh}
          gitAvailable={!gitDisabled}
          terminalAvailable={!!props.commandClient}
          terminalHost={setTerminalHost}
          onClose={closeBottomPanel}
          onSelect={(tool) => {
            if (tool === activeTool) return;
            if (tool === 'git') {
              setTerminalOpen(false);
              toggleProjectGit();
            } else {
              closeProjectGit();
              setTerminalOpen(true);
            }
          }}
        >
          {!gitDisabled && props.nativeConversationClient && (
            <ProjectGitPanel project={selectedProject} gitClient={props.nativeConversationClient} open={gitVisible} language={appShellSettings.appLanguage} appearance={appShellSettings.appearance} onClose={closeBottomPanel} />
          )}
        </ProjectBottomPanel>
      )}
      {activeNavTarget !== 'settings' && <WorkspaceBrowserPanel language={appShellSettings.appLanguage} />}
    </main>
  );
  return (
    <AccentColorContext.Provider value={appShellSettings.accentColor}>
      <GitDeliveryCommandRunContext.Provider value={props.commandClient ? setCommandRunTarget : null}>
        {customWindowsTitleBar ? <WindowsTitleBar appearance={appShellSettings.appearance} language={appShellSettings.appLanguage} /> : null}
        <WorkspaceBrowserProvider>
          <WorkspaceHeaderProvider active={activeNavTarget}>{workspace}</WorkspaceHeaderProvider>
        </WorkspaceBrowserProvider>
      </GitDeliveryCommandRunContext.Provider>
    </AccentColorContext.Provider>
  );
}
