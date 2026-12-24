/** 工具页面唯一的宿主适配面：只导出控件、契约和现有客户端能力。 */
export { MotionPresence } from '../ui/MotionPresence.js';
export { WorkspaceHeaderActions, WorkspaceHeaderTabs, useWorkspaceTab } from '../features/workspace/WorkspaceHeaderTabs.js';
/** 工具页通过宿主识别内部临时工作区，沿用共享标识而不直接依赖系统包。 */
export { temporaryWorkspaceId } from '@astra/shared';
/** 自动化工具页通过宿主复用执行日校验和按规则时区转换时间的共享函数。 */
export { automationHasExplicitEvents, automationNeedsLifecycleReview, automationEventTaskMissing, formatAutomationOnceInput, formatAstraDateTime, hasValidAutomationWeekdays, parseAutomationOnceInput } from '@astra/shared';
/** 自动化工具页的动作和员工目录类型统一由宿主暴露。 */
export { type AutomationActionKind } from '@astra/shared';
export { type DigitalEmployeeTemplateRecord } from '../features/digital-employees/digitalEmployeeContracts.js';
export { formatVisibleApplicationError, VisibleApplicationError, reportApplicationError } from '../ui/ApplicationErrorDialog.js';
export { type CodexTaskPushModelCapability } from '../session/sessionTypes.js';
export { type DashboardClient, type ProjectRecord } from '../apiClient.js';
export { Button } from '../ui/Button.js';
export { SourceListRow } from '../ui/SourceListRow.js';
export { PaneSeparator } from '../ui/PaneSeparator.js';
export { registerAutomationDraftGuard, allowAutomationWorkspaceLeave } from '../features/workspace/automationDraftGuard.js';
/** 设置工具沿用计划等真实工作区的统一空态控件。 */
export { Empty as WorkspaceEmptyState } from '@skylight-f/tl-design';
/** 工具页行为埋点通过宿主统一出口上报。 */
export { trackEvolutionEvent } from '../features/evolution/evolutionTelemetry.js';
export { FormDialog } from '../ui/FormDialog.js';
export { ClockTimeInput } from '../ui/ClockTimeInput.js';
export { AstraSelect } from '../AstraSelect.js';
export {
  type McpConfigurationCatalog,
  type McpServerRemovalResult,
  type PluginApprovalMode,
  type PluginDescriptor,
  type PluginDirectSource,
  type PluginInstallSource,
  type PluginMarketplaceCatalog,
  type PluginScope,
  type SkillCatalog,
  type SkillDescriptor,
  type SkillInstallSource,
} from '../features/codex/codexContracts.js';
export { codexCapabilitiesChangedEvent } from '../features/codex/codexApiClient.js';
export { SkillSelector, skillCatalogChangedEvent } from '../features/skills/SkillSelector.js';
export {
  type AutomationBlockStrategy,
  type AutomationConversationMode,
  type AutomationDraftGenerationInput,
  type AutomationDraftGenerationResult,
  type AutomationPermissionMode,
  type AutomationRunRecord,
  type AutomationTaskInput,
  type AutomationTaskRecord,
  type AutomationTriggerKind,
} from '../features/automations/automationContracts.js';
export { Collapsible } from '../ui/Collapsible.js';
export { type NativeConversationAppClient } from '../features/workspace/workspaceSupport.js';
export { AstraApiError } from '../transport/localApiTransport.js';
export { readSkillWorkflowPreferences, skillWorkflowDefinitions, type SkillWorkflowId, writeSkillWorkflowDefault } from '../features/skills/skillWorkflowPreferences.js';
export { officialWorkbench, useOfficialWorkbench } from '../features/git/officialWorkbench.js';

/** 与开发设置共用真正命令管理组件；仅打开命令页时解析。 */
import { lazy } from 'react';
export const CommandCenterPanel = lazy(() => import('../CommandCenterPanel.js').then((module) => ({ default: module.CommandCenterPanel })));
