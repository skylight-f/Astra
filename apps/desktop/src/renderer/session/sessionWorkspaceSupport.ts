import type { ConversationContextDraft } from '@astra/shared';
import { isConversationWorktreeOptions } from '@astra/shared';
import { CachedQuery } from '../cachedQuery.js';
import { modelCatalogGeneration } from '../features/integrations/modelCatalogEvents.js';
import { recordConversationAcceptancePerformance } from '../rendererPerformanceObservability.js';
import { bindDraftSystemMessages } from './conversationSystemMessages.js';
import { createInitialSessionState, sessionReducer } from './sessionReducer.js';
import { serviceTierWireOverride } from './serviceTierSelection.js';
import type {
  CodexConversationCapabilities,
  NativeCollaborationMode,
  NativeConversationAttentionKind,
  NativeConversationAttachment,
  NativeConversationChoice,
  NativeConversationStage,
  NativeConversationStartDispatchResult,
  NativeOperationAcceptance,
  NativePermissionMode,
  NativeSessionState,
  PluginSkillReference,
  SessionConversationOwner,
  StartNativeConversationRequest,
  StartProjectConversationRequest,
} from './sessionTypes.js';
import type { SessionControllerClient } from './useSessionController.js';
import type { ProjectSessionWorkspaceStartInput, SessionWorkspaceStartInput, SessionWorkspaceTask } from './SessionWorkspace.js';

export interface NativeConversationStartStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

type StartNativeConversationPayload =
  | {
      /** 首发保留结构化评论。 */
      conversationContext?: ConversationContextDraft;
      mode: 'create';
      source?: 'code_review';
      stageId?: string;
      content: string;
      attachments?: NativeConversationAttachment[];
      inheritConversationId?: string;
      permissionMode: NativePermissionMode;
      collaborationMode: NativeCollaborationMode;
      serviceTier?: string | null;
      model?: string;
      effort?: string;
      agentKind?: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'codebuddy' | 'doubao';
      goalObjective?: string;
      skillId?: string;
      pluginReferences?: PluginSkillReference[];
      expertMentions?: Array<{ employeeId: string }>;
      skillReferences?: Array<{ id: string }>;
      computerUseRequested?: boolean;
      displayText?: string;
    }
  | { mode: 'resume'; conversationId: string; content: string; collaborationMode: NativeCollaborationMode }
  | {
      mode: 'reference_legacy';
      sourceConversationId: string;
      messageIds: string[];
      content: string;
      permissionMode: NativePermissionMode;
      collaborationMode: NativeCollaborationMode;
    };

interface PersistedNativeConversationStartEnvelope {
  version: 1;
  fingerprint: string;
  request: StartNativeConversationRequest;
}

export interface NativeConversationStartEnvelopeManager {
  prepare(input: SessionWorkspaceStartInput): StartNativeConversationRequest;

  clearAccepted(input: SessionWorkspaceStartInput, request: StartNativeConversationRequest, acceptance: NativeOperationAcceptance, operationIdentity: string): boolean;
  pending(task: Pick<SessionWorkspaceTask, 'id' | 'projectId'>): StartNativeConversationRequest | null;

  clearPending(task: Pick<SessionWorkspaceTask, 'id' | 'projectId'>, request: StartNativeConversationRequest, acceptance: NativeOperationAcceptance, operationIdentity: string): boolean;
  discardPending(task: Pick<SessionWorkspaceTask, 'id' | 'projectId'>, request: StartNativeConversationRequest): boolean;
}

export async function loadLegacyConversationDetail<T>(conversation: NativeConversationChoice, load: (projectId: string, sourceConversationId: string) => Promise<T>): Promise<{ sourceConversationId: string; detail: T }> {
  if (conversation.transportKind === 'codex_native') throw new Error('Native conversations must load Snapshot V2 instead of legacy reference details.');
  const sourceConversationId = conversation.legacySourceConversationId ?? conversation.id;
  return { sourceConversationId, detail: await load(conversation.projectId, sourceConversationId) };
}

/** 每个项目的模型目录与其他读取共用缓存失效和在途合并规则。 */
interface ConversationCapabilitiesCacheEntry {
  query: CachedQuery<CodexConversationCapabilities>;
  generation: number;
}

const conversationCapabilitiesCache = new WeakMap<SessionControllerClient, Map<string, ConversationCapabilitiesCacheEntry>>();

function conversationCapabilitiesEntry(client: SessionControllerClient, projectId: string): ConversationCapabilitiesCacheEntry {
  let projectCache = conversationCapabilitiesCache.get(client);
  if (!projectCache) {
    projectCache = new Map();
    conversationCapabilitiesCache.set(client, projectCache);
  }
  const current = projectCache.get(projectId);
  const generation = modelCatalogGeneration();
  if (current) {
    projectCache.delete(projectId);
    projectCache.set(projectId, current);
    if (current.generation !== generation) {
      current.query.invalidate();
      current.generation = generation;
    }
    return current;
  }
  const created = { query: new CachedQuery(() => client.loadCodexConversationCapabilities!(projectId), 60_000), generation };
  projectCache.set(projectId, created);
  if (projectCache.size > 32) projectCache.delete(projectCache.keys().next().value!);
  return created;
}

/** 项目级模型目录在一分钟内复用；刷新不能让底部选择器退回空白。 */
export function preloadCodexConversationCapabilities(client: SessionControllerClient, projectId: string): Promise<CodexConversationCapabilities | null> {
  if (!client.loadCodexConversationCapabilities) return Promise.resolve(null);
  return conversationCapabilitiesEntry(client, projectId).query.load();
}

/** 显式配置变化撤销旧读取，普通刷新仍合并同一项目的请求。 */
export function refreshCodexConversationCapabilities(client: SessionControllerClient, projectId: string, force = false): Promise<CodexConversationCapabilities> {
  if (!client.loadCodexConversationCapabilities) return Promise.reject(new Error('模型选项读取不可用。'));
  const entry = conversationCapabilitiesEntry(client, projectId);
  return entry.query.load(force);
}

/** 同步读取已有项目能力，只用于首帧展示；提交仍由服务端重新复验。 */
export function readCachedCodexConversationCapabilities(client: SessionControllerClient, projectId: string): CodexConversationCapabilities | null {
  return conversationCapabilitiesEntry(client, projectId).query.getSnapshot().value;
}

/** 任务完整查询同步更新共享模型目录，并阻止较早的预读回执覆盖新快照。 */
export function cacheCodexConversationCapabilities(client: SessionControllerClient, capabilities: CodexConversationCapabilities, generation = modelCatalogGeneration()): void {
  if (generation !== modelCatalogGeneration()) return;
  /** 缓存仍按客户端和项目隔离，不保存任务仓库或上下文的独立副本。 */
  const entry = conversationCapabilitiesEntry(client, capabilities.projectId);
  entry.query.set({
    generationId: capabilities.generationId,
    initializedAt: capabilities.initializedAt,
    projectId: capabilities.projectId,
    preferredModel: capabilities.preferredModel,
    models: capabilities.models,
    codexAccount: capabilities.codexAccount,
    goals: capabilities.goals,
    available: capabilities.available,
    availabilityReason: capabilities.availabilityReason,
  });
}

/** 在尽力刷新历史记录前，先把已持久接受的启动结果转成可选会话行。 */
export function nativeConversationChoiceFromAcceptance(acceptance: NativeOperationAcceptance, task: Pick<SessionWorkspaceTask, 'id' | 'projectId' | 'title'>, now = new Date().toISOString()): NativeConversationChoice {
  const conversation = acceptance.conversation;
  const provider = isRecord(conversation.provider) ? conversation.provider : {};
  const nativeSession = isRecord(conversation.nativeSession) ? conversation.nativeSession : {};
  return {
    id: acceptance.conversation.id,
    ...nativeConversationWorkspaceFromAcceptance(conversation),
    /** 使用会话原始创建身份，续接回执不能改用本次续发操作身份。 */
    creationOperationIdentity: nullableStringField(conversation.creationOperationIdentity),
    projectId: stringField(conversation.projectId) ?? task.projectId,
    workItemId: stringField(conversation.workItemId) ?? task.id,
    title: stringField(conversation.title) ?? task.title,
    summary: nullableStringField(conversation.summary),
    status: stringField(conversation.status) ?? 'active',
    stage: conversationStageField(conversation.stage) ?? 'created',
    stageUpdatedAt: stringField(conversation.stageUpdatedAt) ?? stringField(conversation.createdAt) ?? now,
    transportKind: stringField(conversation.transportKind) ?? 'codex_native',
    providerId: stringField(conversation.providerId) ?? stringField(provider.id) ?? 'codex',
    providerThreadId: stringField(conversation.providerThreadId) ?? stringField(provider.threadId),
    providerModel: stringField(conversation.providerModel) ?? stringField(provider.model),
    providerState: stringField(conversation.providerState) ?? stringField(provider.state),
    nativeSession: {
      id: stringField(nativeSession.id) ?? stringField(conversation.providerThreadId) ?? stringField(provider.threadId),
      path: nullableStringField(nativeSession.path),
    },
    ...nativeAgentAndModelIdentity(conversation),
    permissionMode: permissionModeField(conversation.permissionMode),
    collaborationMode: conversation.collaborationMode === 'plan' ? 'plan' : 'default',
    createdAt: stringField(conversation.createdAt) ?? now,
    updatedAt: stringField(conversation.updatedAt) ?? now,
    /** 创建回执沿用持久发起时间，避免目录刷新前后改变排序依据。 */
    workStartedAt: nullableStringField(conversation.workStartedAt),
    archived: conversation.archived === true,
    hasUnreadAttention: conversation.hasUnreadAttention === true,
    attentionKind: conversationAttentionKindField(conversation.attentionKind),
    attentionRevision: typeof conversation.attentionRevision === 'number' ? conversation.attentionRevision : 0,
    attentionTurnId: nullableStringField(conversation.attentionTurnId),
    attentionUpdatedAt: nullableStringField(conversation.attentionUpdatedAt),
    pendingRequestKind: conversation.pendingRequestKind === 'user_input' ? 'user_input' : conversation.pendingRequestKind === 'approval' ? 'approval' : null,
    resumable: conversation.resumable !== false,
    readOnly: conversation.readOnly === true,
  };
}

export async function startNativeConversationWithDurableAcceptance<T>(options: {
  input: SessionWorkspaceStartInput;
  envelopeManager: NativeConversationStartEnvelopeManager;
  dispatch: (taskId: string, request: StartNativeConversationRequest) => Promise<NativeConversationStartDispatchResult>;
  onAccepted: (choice: NativeConversationChoice, displayState: NativeSessionState) => void | Promise<void>;
  refresh: (taskId: string) => Promise<T>;
}): Promise<{ choice: NativeConversationChoice; request: StartNativeConversationRequest; acceptance: NativeOperationAcceptance; refreshResult: T | null; refreshError: unknown | null }> {
  const startedAtMs = performance.now();
  const request = options.envelopeManager.prepare(options.input);
  const { acceptance, operationIdentity } = await options.dispatch(options.input.task.id, request);
  if (!isDurableNativeConversationAcceptance(request, acceptance, operationIdentity)) throw new Error('Native conversation start did not return a durable accepted operation.');
  options.envelopeManager.clearAccepted(options.input, request, acceptance, operationIdentity);
  const choice = nativeConversationChoiceFromAcceptance(acceptance, options.input.task);
  recordConversationAcceptancePerformance(choice.id, request.clientUserMessageId, startedAtMs);
  // 仅迁移本次提交的草稿；侧栏追问等无草稿入口不能接走主输入区错误。
  if (options.input.browserDraft) bindDraftSystemMessages(options.input.task.projectId, options.input.browserDraft.conversationId, choice.id);
  // acceptance 导航属于 durable 边界，必须先于摘要刷新发生。
  await options.onAccepted(choice, acceptedConversationStartDisplay(choice, request, acceptance));
  try {
    return { choice, request, acceptance, refreshResult: await options.refresh(options.input.task.id), refreshError: null };
  } catch (refreshError) {
    return { choice, request, acceptance, refreshResult: null, refreshError };
  }
}

interface PersistedProjectConversationStartEnvelope {
  version: 1;
  fingerprint: string;
  request: StartProjectConversationRequest;
}

export interface ProjectConversationStartEnvelopeManager {
  prepare(input: ProjectSessionWorkspaceStartInput): StartProjectConversationRequest;

  clearAccepted(input: ProjectSessionWorkspaceStartInput, request: StartProjectConversationRequest, acceptance: NativeOperationAcceptance, operationIdentity: string): boolean;
}

/** 项目级首发在请求前持久化完整输入 envelope，重载或未知结果重试时复用同一组身份。 */
export function createProjectConversationStartEnvelopeManager(options: {
  storage?: NativeConversationStartStorage;
  createId: () => string;
  releaseRequest?: (projectId: string, request: StartProjectConversationRequest) => void;
}): ProjectConversationStartEnvelopeManager {
  return {
    prepare(input) {
      if (!options.storage) throw new Error('Project conversation start requires durable local storage.');
      const requestPayload = buildProjectConversationStartPayload(input);
      const fingerprint = JSON.stringify({ projectId: input.owner.projectId, payload: requestPayload });
      const storageKey = projectConversationStartStorageKey(input.owner.projectId);
      const persisted = readPersistedProjectConversationStartEnvelope(options.storage, storageKey);
      if (persisted && persisted.fingerprint === fingerprint && projectRequestMatchesPayload(persisted.request, requestPayload)) return persisted.request;
      const request: StartProjectConversationRequest = { ...requestPayload, idempotencyKey: options.createId(), clientUserMessageId: options.createId() };
      try {
        options.storage.setItem(storageKey, JSON.stringify({ version: 1, fingerprint, request } satisfies PersistedProjectConversationStartEnvelope));
      } catch (error) {
        throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), { code: 'ASTRA_PROJECT_CONVERSATION_START_PERSIST_FAILED', cause: error });
      }
      return request;
    },
    clearAccepted(input, request, acceptance, operationIdentity) {
      if (!options.storage || !isDurableNativeConversationAcceptance(request, acceptance, operationIdentity)) return false;
      const requestPayload = buildProjectConversationStartPayload(input);
      const fingerprint = JSON.stringify({ projectId: input.owner.projectId, payload: requestPayload });
      const storageKey = projectConversationStartStorageKey(input.owner.projectId);
      const persisted = readPersistedProjectConversationStartEnvelope(options.storage, storageKey);
      if (!persisted || persisted.fingerprint !== fingerprint || persisted.request.idempotencyKey !== request.idempotencyKey || persisted.request.clientUserMessageId !== request.clientUserMessageId) return false;
      try {
        options.storage.removeItem(storageKey);
        options.releaseRequest?.(input.owner.projectId, request);
        return true;
      } catch {
        return false;
      }
    },
  };
}

export function projectConversationChoiceFromAcceptance(acceptance: NativeOperationAcceptance, owner: Extract<SessionConversationOwner, { kind: 'project' }>, now = new Date().toISOString()): NativeConversationChoice {
  const conversation = acceptance.conversation;
  const provider = isRecord(conversation.provider) ? conversation.provider : {};
  const nativeSession = isRecord(conversation.nativeSession) ? conversation.nativeSession : {};
  return {
    id: conversation.id,
    ...nativeConversationWorkspaceFromAcceptance(conversation),
    projectId: stringField(conversation.projectId) ?? owner.projectId,
    workItemId: nullableStringField(conversation.workItemId),
    title: stringField(conversation.title) ?? owner.projectName,
    summary: nullableStringField(conversation.summary),
    status: stringField(conversation.status) ?? 'active',
    stage: conversationStageField(conversation.stage) ?? 'created',
    stageUpdatedAt: stringField(conversation.stageUpdatedAt) ?? stringField(conversation.createdAt) ?? now,
    transportKind: stringField(conversation.transportKind) ?? 'codex_native',
    providerId: stringField(conversation.providerId) ?? stringField(provider.id) ?? 'codex',
    providerThreadId: stringField(conversation.providerThreadId) ?? stringField(provider.threadId),
    providerModel: stringField(conversation.providerModel) ?? stringField(provider.model),
    providerState: stringField(conversation.providerState) ?? stringField(provider.state),
    nativeSession: {
      id: stringField(nativeSession.id) ?? stringField(conversation.providerThreadId) ?? stringField(provider.threadId),
      path: nullableStringField(nativeSession.path),
    },
    ...nativeAgentAndModelIdentity(conversation),
    permissionMode: permissionModeField(conversation.permissionMode),
    collaborationMode: conversation.collaborationMode === 'plan' ? 'plan' : 'default',
    createdAt: stringField(conversation.createdAt) ?? now,
    updatedAt: stringField(conversation.updatedAt) ?? now,
    /** 项目会话与任务会话使用同一持久排序依据。 */
    workStartedAt: nullableStringField(conversation.workStartedAt),
    archived: conversation.archived === true,
    hasUnreadAttention: conversation.hasUnreadAttention === true,
    attentionKind: conversationAttentionKindField(conversation.attentionKind),
    attentionRevision: typeof conversation.attentionRevision === 'number' ? conversation.attentionRevision : 0,
    attentionTurnId: nullableStringField(conversation.attentionTurnId),
    attentionUpdatedAt: nullableStringField(conversation.attentionUpdatedAt),
    pendingRequestKind: conversation.pendingRequestKind === 'user_input' ? 'user_input' : conversation.pendingRequestKind === 'approval' ? 'approval' : null,
    resumable: conversation.resumable !== false,
    readOnly: conversation.readOnly === true,
  };
}

export async function startProjectConversationWithDurableAcceptance<T>(options: {
  input: ProjectSessionWorkspaceStartInput;
  envelopeManager: ProjectConversationStartEnvelopeManager;
  dispatch: (projectId: string, request: StartProjectConversationRequest) => Promise<NativeConversationStartDispatchResult>;
  onAccepted: (choice: NativeConversationChoice, displayState: NativeSessionState) => void | Promise<void>;
  refresh: (projectId: string) => Promise<T>;
}): Promise<{ choice: NativeConversationChoice; request: StartProjectConversationRequest; acceptance: NativeOperationAcceptance; refreshResult: T | null; refreshError: unknown | null }> {
  const startedAtMs = performance.now();
  const request = options.envelopeManager.prepare(options.input);
  const { acceptance, operationIdentity } = await options.dispatch(options.input.owner.projectId, request);
  if (!isDurableNativeConversationAcceptance(request, acceptance, operationIdentity)) throw new Error('Project conversation start did not return a durable accepted operation.');
  options.envelopeManager.clearAccepted(options.input, request, acceptance, operationIdentity);
  const choice = projectConversationChoiceFromAcceptance(acceptance, options.input.owner);
  recordConversationAcceptancePerformance(choice.id, request.clientUserMessageId, startedAtMs);
  // 浏览器草稿绑定首个成功会话；无草稿入口不迁移其他新会话的错误。
  if (options.input.browserDraft) bindDraftSystemMessages(options.input.owner.projectId, options.input.browserDraft.conversationId, choice.id);
  // 继承目录时不把尚未加载的工作树事实猜成项目直连。
  if (!request.inheritConversationId || request.workspaceMode) choice.workspaceMode ??= request.workspaceMode ?? 'direct';
  await options.onAccepted(choice, acceptedConversationStartDisplay(choice, request, acceptance));
  try {
    return { choice, request, acceptance, refreshResult: await options.refresh(options.input.owner.projectId), refreshError: null };
  } catch (refreshError) {
    return { choice, request, acceptance, refreshResult: null, refreshError };
  }
}

/** 接纳回执只生成已知消息的显示副本，权威快照和权限仍由控制器重新读取。 */
function acceptedConversationStartDisplay(
  choice: NativeConversationChoice,
  request: Pick<StartProjectConversationRequest, 'clientUserMessageId'> &
    Partial<Pick<StartProjectConversationRequest, 'content' | 'displayText' | 'attachments' | 'browserComments' | 'conversationContext' | 'model' | 'effort' | 'serviceTier'>>,
  acceptance: NativeOperationAcceptance,
): NativeSessionState {
  /** 未知模型不借用默认配置，等待正式快照补齐。 */
  const model = request.model ?? choice.providerModel;
  const base: NativeSessionState = {
    ...createInitialSessionState(),
    projectId: choice.projectId,
    conversationId: choice.id,
    providerThreadId: choice.providerThreadId ?? null,
    conversationState: 'starting_turn',
    queue: acceptance.queue ?? null,
    providerSettings: model
      ? {
          model,
          ...(request.effort ? { effort: request.effort } : {}),
          ...(Object.prototype.hasOwnProperty.call(request, 'serviceTier') ? { serviceTier: request.serviceTier } : {}),
        }
      : null,
  };
  const started = sessionReducer(base, {
    type: 'send_started',
    clientUserMessageId: request.clientUserMessageId,
    durableClientUserMessageId: request.clientUserMessageId,
    draft: (request.displayText ?? request.content) || stringField(acceptance.submission?.content) || '',
    attachments: request.attachments ?? [],
    submittedAttachments: request.attachments ?? [],
    browserSubmission: null,
    browserComments: request.browserComments ?? [],
    contextDraft: request.conversationContext ?? base.contextDraft,
    delivery: 'queue',
    previousConversationState: base.conversationState,
    startedAt: stringField(acceptance.submission?.createdAt) ?? choice.createdAt,
  });
  return sessionReducer(started, {
    type: 'send_accepted',
    clientUserMessageId: request.clientUserMessageId,
    status: stringField(acceptance.submission?.status) ?? 'queued',
    submissionId: acceptance.submission?.id,
    providerTurnId: stringField(acceptance.submission?.providerTurnId) ?? undefined,
    messageCreatedAt: stringField(acceptance.submission?.createdAt) ?? choice.createdAt,
  });
}

function buildProjectConversationStartPayload(input: ProjectSessionWorkspaceStartInput): Omit<StartProjectConversationRequest, 'idempotencyKey' | 'clientUserMessageId'> {
  if (!input.content.trim() && input.attachments.length === 0 && !input.browserDraft?.submission?.comments.length) throw new Error('Project conversation start content or attachments are required.');
  return {
    mode: 'create',
    ...(input.source ? { source: input.source, inheritConversationId: input.inheritConversationId } : input.inheritConversationId ? { inheritConversationId: input.inheritConversationId } : {}),
    ...(!input.inheritConversationId || input.source ? { workspaceMode: input.workspaceMode ?? 'direct' } : {}),
    ...(input.workItemId ? { workItemId: input.workItemId } : {}),
    ...(input.workspaceMode === 'worktree' && input.worktree ? { worktree: input.worktree } : {}),
    content: input.content,
    attachments: input.attachments,
    ...(input.browserDraft?.submission ? { browserComments: input.browserDraft.submission.comments, browserCommentContent: input.browserDraft.submission.content } : {}),
    ...(input.conversationContext ? { conversationContext: input.conversationContext } : {}),
    permissionMode: input.permissionMode ?? 'auto',
    collaborationMode: input.collaborationMode ?? 'default',
    ...(input.model ? { model: input.model } : {}),
    ...(input.effort ? { effort: input.effort } : {}),
    ...serviceTierWireOverride(input.serviceTierSelection),
    ...(input.contextCapacityTokens !== undefined ? { contextCapacityTokens: input.contextCapacityTokens } : {}),
    ...(input.goalObjective ? { goalObjective: input.goalObjective } : {}),
    ...(input.pluginReferences?.length ? { pluginReferences: input.pluginReferences } : {}),
    ...(input.expertMentions?.length ? { expertMentions: input.expertMentions } : {}),
    ...(input.skillReferences?.length ? { skillReferences: input.skillReferences } : {}),
    ...(input.computerUseRequested ? { computerUseRequested: true } : {}),
    ...(input.displayText ? { displayText: input.displayText } : {}),
  };
}

function projectConversationStartStorageKey(projectId: string): string {
  return `astra.project-conversation-start:v1:${encodeURIComponent(projectId)}`;
}

function readPersistedProjectConversationStartEnvelope(storage: NativeConversationStartStorage, storageKey: string): PersistedProjectConversationStartEnvelope | null {
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedProjectConversationStartEnvelope>;
    if (parsed.version !== 1 || typeof parsed.fingerprint !== 'string' || !isProjectConversationStartRequest(parsed.request)) return null;
    return parsed as PersistedProjectConversationStartEnvelope;
  } catch {
    return null;
  }
}

function isProjectConversationStartRequest(value: unknown): value is StartProjectConversationRequest {
  if (!isRecord(value)) return false;
  return (
    value.mode === 'create' &&
    (value.workspaceMode === undefined || value.workspaceMode === 'direct' || value.workspaceMode === 'worktree') &&
    (value.worktree === undefined || isConversationWorktreeOptions(value.worktree)) &&
    (value.source === undefined || value.source === 'code_review') &&
    (value.inheritConversationId === undefined || typeof value.inheritConversationId === 'string') &&
    (value.workItemId === undefined || (typeof value.workItemId === 'string' && Boolean(value.workItemId.trim()))) &&
    (value.source !== 'code_review' || (typeof value.inheritConversationId === 'string' && Boolean(value.inheritConversationId.trim()) && value.permissionMode === 'read-only' && value.collaborationMode === 'default')) &&
    typeof value.content === 'string' &&
    Array.isArray(value.attachments) &&
    (Boolean(value.content.trim()) || value.attachments.length > 0 || (Array.isArray(value.browserComments) && value.browserComments.length > 0)) &&
    (value.browserComments === undefined || (Array.isArray(value.browserComments) && value.browserComments.length <= 200 && value.browserComments.every(isRecord))) &&
    (value.browserCommentContent === undefined || typeof value.browserCommentContent === 'string') &&
    permissionModeField(value.permissionMode) !== undefined &&
    (value.collaborationMode === 'default' || value.collaborationMode === 'plan') &&
    serviceTierOverrideField(value.serviceTier) &&
    (value.model === undefined || typeof value.model === 'string') &&
    (value.effort === undefined || typeof value.effort === 'string') &&
    (value.goalObjective === undefined || (typeof value.goalObjective === 'string' && Boolean(value.goalObjective.trim()) && [...value.goalObjective].length <= 4_000)) &&
    isPluginSkillReferences(value.pluginReferences) &&
    isExpertMentions(value.expertMentions) &&
    isSkillReferences(value.skillReferences) &&
    (value.computerUseRequested === undefined || typeof value.computerUseRequested === 'boolean') &&
    (value.displayText === undefined || typeof value.displayText === 'string') &&
    typeof value.idempotencyKey === 'string' &&
    Boolean(value.idempotencyKey) &&
    typeof value.clientUserMessageId === 'string' &&
    Boolean(value.clientUserMessageId)
  );
}

function projectRequestMatchesPayload(request: StartProjectConversationRequest, payload: Omit<StartProjectConversationRequest, 'idempotencyKey' | 'clientUserMessageId'>): boolean {
  const requestPayload: Record<string, unknown> = { ...request };
  delete requestPayload.idempotencyKey;
  delete requestPayload.clientUserMessageId;
  return JSON.stringify(requestPayload) === JSON.stringify(payload);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPluginSkillReferences(value: unknown): value is PluginSkillReference[] | undefined {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.length <= 64 &&
      value.every((reference) => isRecord(reference) && (reference.kind === 'plugin' || reference.kind === 'skill') && typeof reference.id === 'string' && Boolean(reference.id.trim()) && reference.id.length <= 512))
  );
}

function isExpertMentions(value: unknown): value is Array<{ employeeId: string }> | undefined {
  return value === undefined || (Array.isArray(value) && value.length <= 8 && value.every((entry) => isRecord(entry) && typeof entry.employeeId === 'string' && Boolean(entry.employeeId)));
}

function isSkillReferences(value: unknown): value is Array<{ id: string }> | undefined {
  return value === undefined || (Array.isArray(value) && value.length <= 8 && value.every((entry) => isRecord(entry) && typeof entry.id === 'string' && Boolean(entry.id)));
}

export function stringField(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function nullableStringField(value: unknown): string | null {
  return value === null ? null : stringField(value);
}

/** 任务和项目会话从持久回执读取相同的工作区类型、身份和目录。 */
function nativeConversationWorkspaceFromAcceptance(conversation: Record<string, unknown>): Pick<NativeConversationChoice, 'workspaceMode' | 'executionPath' | 'workspaceId' | 'environmentId'> {
  return {
    workspaceMode: conversation.workspaceMode === 'direct' || conversation.workspaceMode === 'worktree' ? conversation.workspaceMode : undefined,
    executionPath: nullableStringField(conversation.executionPath),
    workspaceId: nullableStringField(conversation.workspaceId),
    environmentId: nullableStringField(conversation.environmentId),
  };
}

function nativeAgentAndModelIdentity(conversation: Record<string, unknown>): Pick<NativeConversationChoice, 'agent' | 'model'> {
  const agent = isRecord(conversation.agent) ? conversation.agent : {};
  const model = isRecord(conversation.model) ? conversation.model : {};
  const agentKind = agent.kind === 'codex' || agent.kind === 'pi' || agent.kind === 'claude' ? agent.kind : null;
  const agentTransport = agent.transport === 'app_server' || agent.transport === 'rpc' || agent.transport === 'sdk' ? agent.transport : null;
  const supportStatus = agent.supportStatus === 'framework_only' || agent.supportStatus === 'experimental' || agent.supportStatus === 'verified' ? agent.supportStatus : 'unavailable';
  return {
    agent: {
      kind: agentKind,
      transport: agentTransport,
      supportStatus,
      capabilitySnapshotId: nullableStringField(agent.capabilitySnapshotId),
    },
    model: {
      sourceId: nullableStringField(model.sourceId),
      id: nullableStringField(model.id),
    },
  };
}

function permissionModeField(value: unknown): NativePermissionMode | undefined {
  return value === 'read-only' || value === 'auto' || value === 'auto-review' || value === 'full-access' ? value : undefined;
}

function conversationAttentionKindField(value: unknown): NativeConversationAttentionKind {
  return value === 'unread' || value === 'completed' || value === 'failed' || value === 'interrupted' ? value : 'none';
}

function conversationStageField(value: unknown): NativeConversationStage | undefined {
  return value === 'created' ||
    value === 'connecting' ||
    value === 'queued' ||
    value === 'running' ||
    value === 'waiting_user' ||
    value === 'waiting_approval' ||
    value === 'completed' ||
    value === 'failed' ||
    value === 'paused' ||
    value === 'ready' ||
    value === 'archived'
    ? value
    : undefined;
}

/**
 * 把尚未获得 durable acceptance 的 start envelope 先写入 localStorage。
 * 同一输入即使刷新页面也复用相同 IDs；输入变化才替换 envelope，避免 unknown-outcome 重试创建重复 thread。
 */
export function createNativeConversationStartEnvelopeManager(options: {
  storage?: NativeConversationStartStorage;
  createId: () => string;
  releaseRequest?: (task: Pick<SessionWorkspaceTask, 'id' | 'projectId'>, request: StartNativeConversationRequest) => void;
}): NativeConversationStartEnvelopeManager {
  return {
    prepare(input) {
      if (!options.storage) throw new Error('Native conversation start requires durable local storage.');
      const payload = buildStartNativeConversationPayload(input);
      const fingerprint = startNativeConversationFingerprint(input, payload);
      const storageKey = startNativeConversationStorageKey(input.task);
      const persisted = readPersistedNativeConversationStartEnvelope(options.storage, storageKey);
      if (persisted && persisted.fingerprint === fingerprint && requestMatchesPayload(persisted.request, payload)) return persisted.request;

      const request = { ...payload, idempotencyKey: options.createId(), clientUserMessageId: options.createId() } as StartNativeConversationRequest;
      const envelope: PersistedNativeConversationStartEnvelope = { version: 1, fingerprint, request };
      try {
        options.storage.setItem(storageKey, JSON.stringify(envelope));
      } catch (error) {
        throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), { code: 'ASTRA_NATIVE_CONVERSATION_START_PERSIST_FAILED', cause: error });
      }
      return request;
    },
    clearAccepted(input, request, acceptance, operationIdentity) {
      if (!options.storage || !isDurableNativeConversationAcceptance(request, acceptance, operationIdentity)) return false;
      const payload = buildStartNativeConversationPayload(input);
      const fingerprint = startNativeConversationFingerprint(input, payload);
      const storageKey = startNativeConversationStorageKey(input.task);
      const persisted = readPersistedNativeConversationStartEnvelope(options.storage, storageKey);
      if (!persisted || persisted.fingerprint !== fingerprint || persisted.request.idempotencyKey !== request.idempotencyKey || persisted.request.clientUserMessageId !== request.clientUserMessageId) return false;
      try {
        options.storage.removeItem(storageKey);
        options.releaseRequest?.(input.task, request);
        return true;
      } catch {
        // 接受结果已经 durable；保留旧 envelope 只会安全地复用同一 idempotency key。
        return false;
      }
    },
    pending(task) {
      if (!options.storage) return null;
      return readPersistedNativeConversationStartEnvelope(options.storage, startNativeConversationStorageKey(task))?.request ?? null;
    },
    clearPending(task, request, acceptance, operationIdentity) {
      if (!options.storage || !isDurableNativeConversationAcceptance(request, acceptance, operationIdentity)) return false;
      const storageKey = startNativeConversationStorageKey(task);
      const persisted = readPersistedNativeConversationStartEnvelope(options.storage, storageKey);
      if (!persisted || persisted.request.idempotencyKey !== request.idempotencyKey || persisted.request.clientUserMessageId !== request.clientUserMessageId) return false;
      try {
        options.storage.removeItem(storageKey);
        options.releaseRequest?.(task, request);
        return true;
      } catch {
        return false;
      }
    },
    discardPending(task, request) {
      if (!options.storage) return false;
      const storageKey = startNativeConversationStorageKey(task);
      const persisted = readPersistedNativeConversationStartEnvelope(options.storage, storageKey);
      if (!persisted || persisted.request.idempotencyKey !== request.idempotencyKey || persisted.request.clientUserMessageId !== request.clientUserMessageId) return false;
      try {
        options.storage.removeItem(storageKey);
        options.releaseRequest?.(task, request);
        return true;
      } catch {
        return false;
      }
    },
  };
}

function buildStartNativeConversationPayload(input: SessionWorkspaceStartInput): StartNativeConversationPayload {
  const content = input.content.trim();
  if (input.mode === 'create') {
    if (!content && !input.attachments?.length && !input.browserDraft?.submission?.comments.length) throw new Error('Native conversation start content or attachments are required.');
    if (input.source === 'code_review' && (!input.inheritConversationId || !input.model)) {
      throw new Error('Code review requires an inherited conversation and an explicit model.');
    }
    return {
      mode: 'create',
      ...(input.source ? { source: input.source } : {}),
      ...(input.stageId ? { stageId: input.stageId } : {}),
      content,
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
      ...(input.browserDraft?.submission ? { browserComments: input.browserDraft.submission.comments, browserCommentContent: input.browserDraft.submission.content } : {}),
      ...(input.conversationContext ? { conversationContext: input.conversationContext } : {}),
      ...(input.inheritConversationId ? { inheritConversationId: input.inheritConversationId } : {}),
      permissionMode: input.permissionMode ?? 'auto',
      collaborationMode: input.collaborationMode ?? 'default',
      ...serviceTierWireOverride(input.serviceTierSelection),
      ...(input.contextCapacityTokens !== undefined ? { contextCapacityTokens: input.contextCapacityTokens } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
      ...(input.agentKind ? { agentKind: input.agentKind } : {}),
      ...(input.goalObjective ? { goalObjective: input.goalObjective } : {}),
      ...(input.skillId ? { skillId: input.skillId } : {}),
      ...(input.pluginReferences?.length ? { pluginReferences: input.pluginReferences } : {}),
      ...(input.expertMentions?.length ? { expertMentions: input.expertMentions } : {}),
      ...(input.skillReferences?.length ? { skillReferences: input.skillReferences } : {}),
      ...(input.computerUseRequested ? { computerUseRequested: true } : {}),
      ...(input.displayText ? { displayText: input.displayText } : {}),
    };
  }
  if (!content) throw new Error('Native conversation resume/reference content is required.');
  if (!input.conversation) throw new Error('An explicit conversation choice is required.');
  if (input.mode === 'resume') {
    if (input.conversation.transportKind !== 'codex_native' || !input.conversation.resumable) throw new Error('The selected conversation is not resumable.');
    return {
      mode: 'resume',
      conversationId: input.conversation.id,
      content,
      collaborationMode: input.collaborationMode ?? input.conversation.collaborationMode ?? 'default',
    };
  }
  const messageIds = [...new Set(input.legacyMessageIds ?? [])];
  if (messageIds.length === 0) throw new Error('Explicit legacy message ids are required.');
  return {
    mode: 'reference_legacy',
    sourceConversationId: input.conversation.legacySourceConversationId ?? input.conversation.id,
    messageIds,
    content,
    permissionMode: input.permissionMode ?? 'auto',
    collaborationMode: input.collaborationMode ?? 'default',
  };
}

function startNativeConversationFingerprint(input: SessionWorkspaceStartInput, payload: StartNativeConversationPayload): string {
  return JSON.stringify({ projectId: input.task.projectId, taskId: input.task.id, payload });
}

function startNativeConversationStorageKey(task: Pick<SessionWorkspaceTask, 'id' | 'projectId'>): string {
  return `astra.native-conversation-start:v1:${encodeURIComponent(task.projectId)}:${encodeURIComponent(task.id)}`;
}

function readPersistedNativeConversationStartEnvelope(storage: NativeConversationStartStorage, storageKey: string): PersistedNativeConversationStartEnvelope | null {
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedNativeConversationStartEnvelope>;
    if (parsed.version !== 1 || typeof parsed.fingerprint !== 'string' || !isStartNativeConversationRequest(parsed.request)) return null;
    return parsed as PersistedNativeConversationStartEnvelope;
  } catch {
    return null;
  }
}

function isStartNativeConversationRequest(value: unknown): value is StartNativeConversationRequest {
  if (typeof value !== 'object' || value === null) return false;
  const request = value as Partial<StartNativeConversationRequest>;
  if (typeof request.idempotencyKey !== 'string' || !request.idempotencyKey || typeof request.clientUserMessageId !== 'string' || !request.clientUserMessageId || typeof request.content !== 'string') return false;
  if (request.mode === 'create') {
    return (
      (Boolean(request.content.trim()) || (Array.isArray(request.attachments) && request.attachments.length > 0) || (Array.isArray(request.browserComments) && request.browserComments.length > 0)) &&
      (request.browserComments === undefined || (Array.isArray(request.browserComments) && request.browserComments.length <= 200 && request.browserComments.every(isRecord))) &&
      (request.browserCommentContent === undefined || typeof request.browserCommentContent === 'string') &&
      (request.source === undefined || request.source === 'code_review') &&
      (request.skillId === undefined || (typeof request.skillId === 'string' && /^[a-f0-9]{32}$/u.test(request.skillId))) &&
      (request.stageId === undefined || (typeof request.stageId === 'string' && Boolean(request.stageId))) &&
      (request.inheritConversationId === undefined || (typeof request.inheritConversationId === 'string' && Boolean(request.inheritConversationId))) &&
      (request.source !== 'code_review' ||
        (typeof request.inheritConversationId === 'string' &&
          Boolean(request.inheritConversationId) &&
          typeof request.model === 'string' &&
          Boolean(request.model) &&
          (request.effort === undefined || typeof request.effort === 'string') &&
          (request.agentKind === 'codex' || request.agentKind === 'pi' || request.agentKind === 'copilot' || request.agentKind === 'antigravity' || request.agentKind === 'codebuddy' || request.agentKind === 'doubao'))) &&
      permissionModeField(request.permissionMode) !== undefined &&
      (request.collaborationMode === 'default' || request.collaborationMode === 'plan') &&
      serviceTierOverrideField(request.serviceTier) &&
      (request.goalObjective === undefined || (typeof request.goalObjective === 'string' && Boolean(request.goalObjective.trim()) && [...request.goalObjective].length <= 4_000)) &&
      isPluginSkillReferences(request.pluginReferences) &&
      isExpertMentions(request.expertMentions) &&
      isSkillReferences(request.skillReferences) &&
      (request.computerUseRequested === undefined || typeof request.computerUseRequested === 'boolean') &&
      (request.displayText === undefined || typeof request.displayText === 'string')
    );
  }
  if (!request.content.trim()) return false;
  if (request.mode === 'resume') return typeof request.conversationId === 'string' && Boolean(request.conversationId) && (request.collaborationMode === 'default' || request.collaborationMode === 'plan');
  return (
    request.mode === 'reference_legacy' &&
    typeof request.sourceConversationId === 'string' &&
    Boolean(request.sourceConversationId) &&
    Array.isArray(request.messageIds) &&
    request.messageIds.length > 0 &&
    request.messageIds.every((messageId) => typeof messageId === 'string' && Boolean(messageId)) &&
    permissionModeField(request.permissionMode) !== undefined &&
    (request.collaborationMode === 'default' || request.collaborationMode === 'plan')
  );
}

function serviceTierOverrideField(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && Boolean(value.trim()));
}

function requestMatchesPayload(request: StartNativeConversationRequest, payload: StartNativeConversationPayload): boolean {
  const requestPayload: Record<string, unknown> = { ...request };
  delete requestPayload.idempotencyKey;
  delete requestPayload.clientUserMessageId;
  return JSON.stringify(requestPayload) === JSON.stringify(payload);
}

export function isDurableNativeConversationAcceptance(
  request: Pick<StartNativeConversationRequest | StartProjectConversationRequest, 'idempotencyKey'>,
  acceptance: NativeOperationAcceptance,
  operationIdentity = request.idempotencyKey,
): boolean {
  return (
    acceptance.operation.status === 'accepted' &&
    typeof acceptance.operation.id === 'string' &&
    acceptance.operation.id.length > 0 &&
    typeof request.idempotencyKey === 'string' &&
    request.idempotencyKey.length > 0 &&
    acceptance.operation.idempotencyKey === operationIdentity &&
    typeof acceptance.conversation.id === 'string' &&
    acceptance.conversation.id.length > 0
  );
}
