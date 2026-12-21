import {
  buildTaskPushLayout,
  type TaskPushContextConversationOption,
  type TaskPushConversationHistory,
  type TaskPushContextOption,
  type TaskPushMessageLayout,
  type TaskPushNoteOption,
  type TaskPushParentContextOption,
  type TaskPushPromptAttachment,
  type TaskPushPromptParentContext,
  type TaskPushPromptRelatedContext,
  type TaskPushRelatedContextOption,
  type TaskPushSupplementalAttachment,
} from '@astra/shared';
import type {
  CodexConversationCapabilities,
  CodexTaskPushCapabilities,
  NativeConversationAttachment,
  NativePermissionMode,
  NativeServiceTierSelection,
  TaskPushSupplementalAttachmentDraft,
  TaskPushSupplementalAttachmentInput,
} from '../session/sessionTypes.js';
import { hasAvailableConversationModel, resolveModelCapability } from '../session/modelSelection.js';
import type { TaskRecord } from '../apiClient.js';
import { normalizeServiceTierSelection } from '../session/serviceTierSelection.js';
import { browserProjectModelPreferenceStorage, readProjectModelPreferences, readProjectPermissionMode, writeProjectModelPreferences } from '../session/projectModelPreferences.js';
import { readSkillWorkflowDefault } from '../features/skills/skillWorkflowPreferences.js';

export interface TaskModelPushForm {
  /** 缺省使用模型默认，具体数值仅用于本次工作。 */
  contextCapacityTokens?: number | null;
  stageId?: string;
  model: string;
  effort: string;
  serviceTier: NativeServiceTierSelection;
  serviceTierDowngraded: boolean;
  workMode: 'default' | 'plan';
  permissionMode: NativePermissionMode;
  skillId: string;
  workspaceMode: 'direct' | 'worktree';
  /** 工作方式经过用户选择或来自项目记忆时，不再被后台发现覆盖。 */
  workspaceModeSelected?: boolean;
  /** 首次发现 Git 后固定默认方式，不因后台清单变空而静默切换成直接目录。 */
  workspaceModeResolved?: boolean;
  /** 已展示的仓库集合发生变化时，创建前要求用户核对新清单。 */
  repositorySelectionNeedsReview?: boolean;
  taskBranchMode: 'create' | 'existing';
  environmentId: string;
  directConcurrencyConfirmed: boolean;
  repositorySelections: Record<string, { sourceRef: string; branchName: string; includeLocalChanges: boolean }>;
  currentConversationIds: string[];
  /** 当前窗口的备注发送选择，不作为项目偏好保存。 */
  includeNote?: boolean;
  parentContextSelections: Record<string, { selected: boolean; conversationIds: string[]; attachmentKeys: string[] }>;
  relatedContextSelections: Record<string, { selected: boolean; conversationIds: string[]; attachmentKeys: string[] }>;
  supplementalInfo: string;
  supplementalAttachments: TaskPushSupplementalAttachmentDraft[];
}

export type TaskModelPushModalStatus = 'loading' | 'ready' | 'submitting' | 'error';

/** 入口只根据已读取的账号和项目目录选择下一步，不替换模型或启动执行。 */
export function resolveTaskModelPushEntry(capabilities: CodexConversationCapabilities, hasConfiguredProvider: boolean): 'confirmation' | 'choose' | 'custom' {
  if (hasAvailableConversationModel(capabilities)) return 'confirmation';
  return hasConfiguredProvider ? 'custom' : 'choose';
}

/** 项目内复用推送选项，不保存分支、历史会话、补充信息和并发确认。 */
export type TaskModelPushPreferences = Pick<TaskModelPushForm, 'model' | 'effort' | 'serviceTier' | 'workMode' | 'permissionMode'> & Partial<Pick<TaskModelPushForm, 'workspaceMode' | 'contextCapacityTokens' | 'skillId'>>;

type TaskPushRepositoryCapability = CodexTaskPushCapabilities['repositories'][number];
export type TaskPushSourceRef = TaskPushRepositoryCapability['sourceRefs'][number];
type TaskPushContextCapability = CodexTaskPushCapabilities['parentContextOptions'][number] | CodexTaskPushCapabilities['relatedContextOptions'][number];
type TaskPushEnvironmentCapability = NonNullable<CodexTaskPushCapabilities['existingEnvironments']>[number];

interface TaskPushCommonSource {
  /** 分支树展示去掉完整引用命名空间后的名称。 */
  ref: string;
  label: string;
  kind: TaskPushSourceRef['kind'];
  group: string;
  refsByRepository: Record<string, string>;
}

/** 统一兼容混合版本运行服务缺失的可选上下文集合；模型与仓库等创建必需能力仍保持严格校验。 */
export function normalizeTaskModelPushCapabilities(capabilities: CodexTaskPushCapabilities): CodexTaskPushCapabilities {
  const normalizeContext = <T extends TaskPushContextCapability>(option: T): T => ({
    ...option,
    conversations: Array.isArray(option.conversations) ? option.conversations : [],
    attachments: Array.isArray(option.attachments) ? option.attachments : [],
  });
  return {
    ...capabilities,
    currentAttachmentOptions: Array.isArray(capabilities.currentAttachmentOptions) ? capabilities.currentAttachmentOptions : [],
    currentConversationOptions: Array.isArray(capabilities.currentConversationOptions) ? capabilities.currentConversationOptions : [],
    parentContextOptions: Array.isArray(capabilities.parentContextOptions) ? capabilities.parentContextOptions.map(normalizeContext) : [],
    relatedContextOptions: Array.isArray(capabilities.relatedContextOptions) ? capabilities.relatedContextOptions.map(normalizeContext) : [],
    existingEnvironments: Array.isArray(capabilities.existingEnvironments) ? capabilities.existingEnvironments : [],
  };
}

function taskPushSourceIdentity(source: TaskPushSourceRef): string {
  return JSON.stringify([source.kind, source.kind === 'remote' ? source.group : '', source.label]);
}

/** 分支树使用短引用，表单通过原候选恢复完整引用。 */
export function taskPushBranchRef(source: TaskPushSourceRef): string {
  return source.ref.replace(/^refs\/(?:heads|remotes)\//u, '');
}

/** 只聚合每个仓库都唯一存在的同来源分支，避免批量选择时猜测真实 Git 引用。 */
export function resolveTaskPushCommonSources(repositories: TaskPushRepositoryCapability[]): TaskPushCommonSource[] {
  if (repositories.length < 2) return [];
  const sourcesByRepository = repositories.map((repository) => {
    const sourcesByIdentity = new Map<string, TaskPushSourceRef[]>();
    for (const source of repository.sourceRefs) {
      const key = taskPushSourceIdentity(source);
      const matches = sourcesByIdentity.get(key) ?? [];
      matches.push(source);
      sourcesByIdentity.set(key, matches);
    }
    return sourcesByIdentity;
  });
  const commonSources: TaskPushCommonSource[] = [];
  for (const [key, firstMatches] of sourcesByRepository[0] ?? []) {
    if (firstMatches.length !== 1) continue;
    const refsByRepository: Record<string, string> = {};
    let complete = true;
    for (let index = 0; index < repositories.length; index += 1) {
      const repository = repositories[index];
      const matches = sourcesByRepository[index]?.get(key);
      if (!repository || matches?.length !== 1) {
        complete = false;
        break;
      }
      refsByRepository[repository.id] = matches[0]!.ref;
    }
    if (!complete) continue;
    const source = firstMatches[0]!;
    commonSources.push({ ref: taskPushBranchRef(source), label: source.label, kind: source.kind, group: source.kind === 'remote' ? source.group : '', refsByRepository });
  }
  return commonSources.sort((left, right) => {
    if (left.kind !== right.kind) return left.kind === 'local' ? -1 : 1;
    return left.group.localeCompare(right.group) || left.label.localeCompare(right.label);
  });
}

export function taskPushEnvironmentLabel(environment: TaskPushEnvironmentCapability, zh: boolean, availableAfterStop = false): string {
  const branches = Array.from(new Set(environment.repositories.map((repository) => repository.branchName)));
  const branchLabel = branches.length === 1 ? branches[0]! : branches.join(zh ? '、' : ', ');
  const repositoryLabel = environment.repositories.length === 1 ? environment.repositories[0]!.repositoryName : zh ? `${environment.repositories.length} 个仓库` : `${environment.repositories.length} repositories`;
  const unavailableLabel = availableAfterStop
    ? zh
      ? ' · 停止后继续'
      : ' · continue after stop'
    : environment.unavailableReason === 'active_conversation'
      ? zh
        ? ' · 正有会话使用'
        : ' · active conversation'
      : environment.unavailableReason === 'closed_workspace'
        ? zh
          ? ' · 已部分关闭'
          : ' · partially closed'
        : '';
  return `${branchLabel} · ${repositoryLabel}${unavailableLabel}`;
}

/** 推送确认与待创建会话共用首发内容，备注参数由本次选择提供。 */
export function buildTaskModelPushLayout(
  task: Pick<TaskRecord, 'id' | 'taskCode' | 'title' | 'taskType' | 'description' | 'defectCurrentState' | 'defectExpectedOutcome' | 'defectReproductionSteps' | 'optimizationCurrentState' | 'optimizationExpectedOutcome' | 'tags'>,
  supplementalInfo: string,
  currentAttachments: TaskPushPromptAttachment[] = [],
  currentConversationHistory: TaskPushConversationHistory[] = [],
  parentContexts: TaskPushPromptParentContext[] = [],
  relatedContexts: TaskPushPromptRelatedContext[] = [],
  supplementalAttachments: TaskPushSupplementalAttachment[] = [],
  note?: TaskPushNoteOption,
): TaskPushMessageLayout {
  return buildTaskPushLayout({
    taskId: task.id,
    taskCode: task.taskCode,
    taskTitle: task.title,
    taskType: task.taskType,
    taskDescription: task.description,
    defectCurrentState: task.defectCurrentState,
    defectExpectedOutcome: task.defectExpectedOutcome,
    defectReproductionSteps: task.defectReproductionSteps,
    optimizationCurrentState: task.optimizationCurrentState,
    optimizationExpectedOutcome: task.optimizationExpectedOutcome,
    tags: task.tags,
    note: note?.text,
    attachments: note ? [...currentAttachments, ...note.attachments] : currentAttachments,
    conversationHistory: currentConversationHistory,
    supplementalInfo,
    supplementalAttachments,
    parentContexts,
    relatedContexts,
  });
}

export function taskPushSupplementalLayoutAttachments(attachments: TaskPushSupplementalAttachmentDraft[]): TaskPushSupplementalAttachment[] {
  return attachments.map((attachment) => ({
    key: attachment.taskPushAttachmentKey,
    name: attachment.name,
    kind: attachment.kind ?? (attachment.mime === 'inode/directory' ? 'directory' : attachment.mime.startsWith('image/') ? 'image' : 'file'),
    mimeType: attachment.mime,
    size: attachment.size,
  }));
}

export function taskPushSupplementalRequestAttachments(attachments: TaskPushSupplementalAttachmentDraft[]): TaskPushSupplementalAttachmentInput[] {
  return attachments.map((attachment) => {
    const metadata = {
      taskPushAttachmentKey: attachment.taskPushAttachmentKey,
      name: attachment.name,
      mime: attachment.mime,
      size: attachment.size,
      kind: attachment.kind ?? (attachment.mime === 'inode/directory' ? ('directory' as const) : attachment.mime.startsWith('image/') ? ('image' as const) : ('file' as const)),
    };
    if (attachment.localPath) return { ...metadata, localPath: attachment.localPath };
    if (attachment.uploadRef) return { ...metadata, uploadRef: attachment.uploadRef };
    throw new Error('本次推送附件缺少本机资源身份。');
  });
}

export function taskPushSupplementalAttachmentIdentity(attachment: NativeConversationAttachment): string {
  return attachment.localPath ?? attachment.uploadRef;
}

function createSupplementalAttachmentKey(): string {
  const id = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `task-push-supplemental-${id}`;
}

export function mergeTaskPushSupplementalAttachments(current: TaskPushSupplementalAttachmentDraft[], added: NativeConversationAttachment[]): TaskPushSupplementalAttachmentDraft[] {
  const byIdentity = new Map(current.map((attachment) => [taskPushSupplementalAttachmentIdentity(attachment), attachment]));
  for (const attachment of added) {
    const identity = taskPushSupplementalAttachmentIdentity(attachment);
    if (byIdentity.has(identity)) continue;
    byIdentity.set(identity, { ...attachment, taskPushAttachmentKey: createSupplementalAttachmentKey() });
  }
  return [...byIdentity.values()];
}

/** 预览只投影用户选中的会话身份，正文由服务端在发送时读取。 */
export function selectedTaskPushConversationHistory(options: TaskPushContextConversationOption[], conversationIds: string[]): TaskPushConversationHistory[] {
  const selectedConversationIds = new Set(conversationIds);
  return options.filter((conversation) => selectedConversationIds.has(conversation.id) && conversation.available).map(({ id, title }) => ({ id, title }));
}

/** 按服务端给出的根到父顺序生成正文上下文；附件只走结构化通道，不进入文本。 */
export function selectedTaskPushParentContexts(options: TaskPushParentContextOption[], selections: TaskModelPushForm['parentContextSelections']): TaskPushPromptParentContext[] {
  return selectedTaskPushContexts(options, selections);
}

export function selectedTaskPushRelatedContexts(options: TaskPushRelatedContextOption[], selections: TaskModelPushForm['relatedContextSelections']): TaskPushPromptRelatedContext[] {
  return selectedTaskPushContexts(options, selections);
}

function selectedTaskPushContexts<T extends TaskPushContextOption>(
  options: T[],
  selections: Record<string, { selected: boolean; conversationIds: string[]; attachmentKeys: string[] }>,
): Array<TaskPushPromptParentContext | TaskPushPromptRelatedContext> {
  return options.flatMap((option) => {
    const selection = selections[option.taskId];
    if (!selection?.selected) return [];
    const selectedAttachmentKeys = new Set(selection.attachmentKeys);
    return [
      {
        taskId: option.taskId,
        taskCode: option.taskCode,
        taskTitle: option.taskTitle,
        taskType: option.taskType,
        taskDescription: option.taskDescription,
        defectCurrentState: option.defectCurrentState,
        defectExpectedOutcome: option.defectExpectedOutcome,
        defectReproductionSteps: option.defectReproductionSteps,
        optimizationCurrentState: option.optimizationCurrentState,
        optimizationExpectedOutcome: option.optimizationExpectedOutcome,
        tags: option.tags,
        attachments: option.attachments.filter((attachment) => selectedAttachmentKeys.has(attachment.key) && attachment.available),
        conversationHistory: selectedTaskPushConversationHistory(option.conversations, selection.conversationIds),
      },
    ];
  });
}

export type TaskPushContextSelections = TaskModelPushForm['parentContextSelections'];

/** 读取项目记住的推送配置：模型选项来自该模型自己的记录，权限来自项目最近一次使用。 */
export function readTaskModelPushPreferences(storage: Pick<Storage, 'getItem'> | undefined, projectId: string, model?: string): TaskModelPushPreferences | null {
  const preferences = readProjectModelPreferences(storage, projectId, model);
  if (!preferences) return null;
  /** 权限跟随项目，与具体模型无关；旧记录缺少权限时回退为只读。 */
  return { ...preferences, permissionMode: readProjectPermissionMode(storage, projectId) ?? 'read-only' };
}

/** 确认推送时保存该项目与模型的选择，并把本次权限记为项目最近使用的权限。 */
export function writeTaskModelPushPreferences(storage: Pick<Storage, 'getItem' | 'setItem'> | undefined, projectId: string, form: TaskModelPushForm): void {
  writeProjectModelPreferences(
    storage,
    projectId,
    {
      model: form.model,
      effort: form.effort,
      serviceTier: form.serviceTier,
      contextCapacityTokens: form.contextCapacityTokens ?? null,
      skillId: form.skillId,
      workMode: form.workMode,
      ...(form.workspaceModeSelected ? { workspaceMode: form.workspaceMode } : {}),
    },
    form.permissionMode,
  );
}

/** 模型下拉和接入模型共用同一套项目记忆恢复规则。 */
export function selectTaskModelPushModel(form: TaskModelPushForm, models: ReadonlyArray<CodexConversationCapabilities['models'][number]>, projectId: string, model: string): TaskModelPushForm {
  /** 能力目录确认模型来源及可选推理等级。 */
  const capability = resolveModelCapability(models, model);
  /** 使用目录中的完整身份区分同名模型。 */
  const modelId = capability?.id ?? model;
  /** 推送和对话共用本机项目记忆。 */
  const storage = browserProjectModelPreferenceStorage();
  /** 旧记录可能只包含模型名，需用能力目录确认其来源。 */
  const last = readTaskModelPushPreferences(storage, projectId);
  /** 指定模型优先；旧模型名只在目录中唯一匹配时恢复。 */
  const remembered = readTaskModelPushPreferences(storage, projectId, modelId) ?? (resolveModelCapability(models, last?.model)?.id === modelId ? last : null);
  /** 不支持的速度仍沿用现有降级提示。 */
  const normalizedTier = normalizeServiceTierSelection(remembered?.serviceTier ?? { type: 'standard' }, capability);
  return {
    ...form,
    model: modelId,
    effort: remembered && capability?.supportedReasoningEfforts.includes(remembered.effort) ? remembered.effort : (capability?.defaultReasoningEffort ?? capability?.supportedReasoningEfforts[0] ?? ''),
    serviceTier: normalizedTier.selection,
    serviceTierDowngraded: normalizedTier.downgraded,
    contextCapacityTokens: remembered?.contextCapacityTokens ?? null,
    workMode: remembered?.workMode ?? 'default',
    // 权限跟随项目而不是模型，切换模型保留用户当前选择。
    permissionMode: form.permissionMode,
    skillId: remembered?.skillId ?? readSkillWorkflowDefault('task_push'),
    workspaceMode: remembered?.workspaceMode ?? form.workspaceMode,
    workspaceModeSelected: remembered?.workspaceMode ? true : form.workspaceModeSelected,
  };
}

/** 模型目录可先初始化配置；仓库和上下文仍由完整任务查询补齐。 */
export function resolveTaskModelPushInitialForm(
  capabilities: Pick<CodexConversationCapabilities, 'models' | 'preferredModel'> & Partial<Pick<CodexTaskPushCapabilities, 'repositories' | 'existingEnvironments'>>,
  remembered: TaskModelPushPreferences | null,
  skillId = '',
): TaskModelPushForm {
  /** 未读取仓库时不猜测工作区方式，完整查询会继续执行原有协调。 */
  const repositories = capabilities.repositories ?? [];
  const availableModels = capabilities.models.filter((model) => model.available !== false);
  const rememberedModel = resolveModelCapability(availableModels, remembered?.model);
  // 已记住或已配置的模型失效时等待用户明确选择。
  const requestedModel = remembered?.model || capabilities.preferredModel;
  const selectedModel = requestedModel ? resolveModelCapability(availableModels, requestedModel) : availableModels[0];
  const effort = rememberedModel && remembered && selectedModel?.supportedReasoningEfforts.includes(remembered.effort) ? remembered.effort : (selectedModel?.defaultReasoningEffort ?? selectedModel?.supportedReasoningEfforts[0] ?? '');
  // 模型目录未就绪不能阻断本地仓库表单，模型到达后由既有选择器补齐模型能力。
  const normalizedServiceTier = selectedModel ? normalizeServiceTierSelection(remembered?.serviceTier ?? { type: 'standard' }, selectedModel) : { selection: remembered?.serviceTier ?? { type: 'standard' as const }, downgraded: false };
  const firstAvailableEnvironment = capabilities.existingEnvironments?.find((environment) => environment.available);
  return {
    contextCapacityTokens: remembered?.contextCapacityTokens ?? null,
    model: selectedModel?.id ?? requestedModel ?? '',
    effort,
    serviceTier: normalizedServiceTier.selection,
    serviceTierDowngraded: normalizedServiceTier.downgraded,
    workMode: remembered?.workMode ?? 'default',
    // 当前项目没有选择记忆时，权限必须回退为只读。
    permissionMode: remembered?.permissionMode ?? 'read-only',
    skillId: remembered?.skillId ?? skillId,
    workspaceMode: remembered?.workspaceMode ?? (repositories.length > 0 ? 'worktree' : 'direct'),
    workspaceModeSelected: Boolean(remembered?.workspaceMode),
    workspaceModeResolved: repositories.length > 0,
    taskBranchMode: 'create',
    environmentId: firstAvailableEnvironment?.id ?? '',
    directConcurrencyConfirmed: false,
    repositorySelections: Object.fromEntries(
      repositories.map((repository) => {
        const currentSourceRef = repository.sourceRefs.find((source) => source.current)?.ref ?? '';
        return [
          repository.id,
          {
            // 来源默认使用真实当前本地分支，远端来源始终由用户明确选择。
            sourceRef: currentSourceRef,
            branchName: repository.suggestedBranchName,
            includeLocalChanges: !repository.headSha,
          },
        ];
      }),
    ),
    currentConversationIds: [],
    includeNote: false,
    parentContextSelections: {},
    relatedContextSelections: {},
    supplementalInfo: '',
    supplementalAttachments: [],
  };
}

/** 只更新仓库选择，保留整张推送草稿；仓库或来源消失时要求重新核对。 */
export function reconcileTaskPushRepositories(form: TaskModelPushForm, capabilities: CodexTaskPushCapabilities): TaskModelPushForm {
  /** 旧选择的键集合用于识别仓库新增或移除，首次加载不触发复核。 */
  const previousIds = Object.keys(form.repositorySelections);
  /** 已展示清单变化后不能静默改变本次隔离范围。 */
  const changed = previousIds.length > 0 && (previousIds.length !== capabilities.repositories.length || capabilities.repositories.some((repository) => !previousIds.includes(repository.id)));
  /** 已选来源消失后明确要求重选，禁止切换到其他默认分支。 */
  const sourceMissing = capabilities.repositories.some((repository) => {
    const sourceRef = form.repositorySelections[repository.id]?.sourceRef;
    return Boolean(sourceRef) && !repository.sourceRefs.some((source) => source.ref === sourceRef);
  });
  return {
    ...form,
    workspaceMode: form.workspaceModeSelected || form.workspaceModeResolved ? form.workspaceMode : capabilities.repositories.length > 0 ? 'worktree' : 'direct',
    workspaceModeResolved: form.workspaceModeResolved || capabilities.repositories.length > 0,
    repositorySelectionNeedsReview: form.repositorySelectionNeedsReview || changed || sourceMissing,
    repositorySelections: Object.fromEntries(
      capabilities.repositories.map((repository) => {
        /** 保留仍存在的来源及用户填写的新分支名，失效来源清空以要求重选。 */
        const previous = form.repositorySelections[repository.id];
        /** 来源失效时同时撤销带入原目录改动，避免重选来源后沿用旧勾选。 */
        const sourceAvailable = repository.sourceRefs.some((source) => source.ref === previous?.sourceRef);
        return [
          repository.id,
          previous
            ? { ...previous, sourceRef: sourceAvailable ? previous.sourceRef : '', includeLocalChanges: sourceAvailable && (!repository.headSha || previous.includeLocalChanges) }
            : {
                sourceRef: repository.sourceRefs.find((source) => source.current)?.ref ?? '',
                branchName: repository.suggestedBranchName,
                includeLocalChanges: !repository.headSha,
              },
        ];
      }),
    ),
  };
}
