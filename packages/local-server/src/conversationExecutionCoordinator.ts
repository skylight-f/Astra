import { codexCredentialSlot, codexProfileForSlot, type CodexAccountProfileRegistry } from './codexAccountProfiles.js';
import { accountChangedError, codexHandoffSource, handoffRequiredError, type CodexSubmissionAccount } from './codexAccountHandoff.js';
import { isAcpAgentKind } from '@astra/ai-runtime';
import { createHash } from 'node:crypto';
import { sharedCodexHistoryText, userFacingErrorCause, type CodexBootstrapAdditionalContext, type PortableConversationContext } from '@astra/shared';
import type { CommandDeliveryRepository, ConversationExecutionRepository, ConversationRuntimeKind, ConversationSubmissionRepository, AstraConversationSubmissionRecord, AstraDatabase } from '@astra/storage';
import {
  applyPortableContextCompaction,
  planPortableContextCompaction,
  portableContextBudget,
  type PortableContextCompactionPlan,
  type PortableContextTargetCapabilities,
  PortableConversationContextBuilder,
} from './conversationPortableContext.js';
import type { ManagedPortableContextStore } from './managedPortableContextStore.js';
import type { CodexCompactionCheckpoints, CodexPortableContextCompactionResult } from './codexPortableContextCompaction.js';
import { conversationSubmissionDispatchEnvelope } from './codexNativeConversationPolicy.js';

export interface ConversationExecutionRoute {
  /** 随提交冻结的身份不写入模型可见的工作区信息。 */
  codexAccount?: CodexSubmissionAccount;
  /** 上下文容量不参与路由指纹，不能因此隐式新建线程。 */
  contextCapacity?: unknown;
  runtimeKind: ConversationRuntimeKind;
  connectionId: string | null;
  credentialSlotId: string | null;
  endpointIdentity: string;
  protocolFamily: string;
  modelId: string;
  effort: string | null;
  serviceTier: string | null;
  permissionMode: string;
  collaborationMode: string;
  workspaceIdentity: unknown;
  providerId: string | null;
  providerModel: string;
  providerProtocolVersion: string | null;
  providerBinaryVersion: string | null;
}

type ResumePoint = NonNullable<ReturnType<ConversationExecutionRepository['resumePoint']>>;

interface LifecycleInput {
  conversationId: string;
  route: ConversationExecutionRoute;
  queuedCodexProfileId?: string;
  targetCapabilities: PortableContextTargetCapabilities;
  userHistoryContent: unknown;
}

/** 交接与复用都按本轮冻结的容量计算，目录里的最大窗口只作为上限。 */
function handoffWindow(input: LifecycleInput): number | null {
  const capacity = input.route.contextCapacity as { contextCapacityTokens?: number | null; defaultContextWindow?: number | null } | undefined;
  const selected = capacity?.contextCapacityTokens ?? capacity?.defaultContextWindow;
  const available = input.targetCapabilities.contextWindow;
  if (!selected || !Number.isSafeInteger(selected) || selected < 1) return available;
  return available ? Math.min(available, selected) : selected;
}

export interface ConversationSegmentLifecycle {
  readonly requiresNewSegment: boolean;
  readonly resume?: ResumePoint;
  readonly codexProfileId?: string;
  readonly codexAccount?: CodexSubmissionAccount;
  readonly codexHandoffBudgetTokens?: number;
  readonly newSegmentReason: 'initial' | 'route_changed' | null;
  /** 托管运行时的本地预检先于真实响应。仅在首次模型响应后发布切换提示。 */
  readonly onFirstModelResponse?: () => void;
  readonly portableContext: PortableConversationContext | null;
  readonly codexBootstrapAdditionalContext: CodexBootstrapAdditionalContext | null;
  readonly contextCompactionPlan: PortableContextCompactionPlan | null;
  readonly codexCompactionCheckpoints?: CodexCompactionCheckpoints;
  prepare(submission: AstraConversationSubmissionRecord): Promise<void>;
  beginDispatch(): Promise<void>;
  nativeSessionReady(input: {
    nativeSessionId: string;
    nativeSessionPath?: string | null;
    providerId?: string | null;
    providerModel?: string | null;
    providerProtocolVersion?: string | null;
    providerBinaryVersion?: string | null;
    observedAt: string;
  }): void;
  adapterSerialized(configuration: unknown, evidence: unknown, observedAt: string): void;
  beginContextCompaction(observedAt: string): Promise<void>;
  completeContextCompaction(input: {
    summary: string;
    usage: {
      inputTokens: number | null;
      cachedInputTokens: number | null;
      cacheWriteInputTokens: number | null;
      outputTokens: number | null;
      reasoningOutputTokens: number | null;
      totalTokens: number | null;
    };
    evidence: unknown;
    completedAt: string;
  }): Promise<void>;
  failContextCompaction(error: unknown, failedAt: string): Promise<void>;
  bindCommandDelivery(input: { outboxId: string; providerId: string; providerGenerationId?: string | null }): void;
  markProviderWriteStarted(): void;
  /** 已有明确拒绝回执时可保留当前派发租约供原提交重试。 */
  rejectBeforeAcceptance(error: unknown, occurredAt: string, options?: { retry: true }): Promise<void>;
  acceptSynchronously(input: { providerTurnId: string; acceptedAt: string; runtimeEvidence: unknown; providerEcho?: unknown }): string;
  fail(error: unknown, occurredAt: string): Promise<void>;
}

interface CoordinatorOptions {
  db: AstraDatabase;
  execution: ConversationExecutionRepository;
  submissions: ConversationSubmissionRepository;
  portableContexts: ManagedPortableContextStore;
  commandDeliveries?: CommandDeliveryRepository;
  now: () => string;
  codexProfiles?: () => CodexAccountProfileRegistry | undefined;
  /** 派发换链前停止旧目标控制器，失败时不得创建新执行分段。 */
  beforeRouteSwitch?(input: { conversationId: string; nativeSessionId: string | null; runtimeKind: ConversationRuntimeKind }): Promise<void>;
  afterSwitchAccepted?(operationId: string, turnId: string): void;
  /** 同步校验整棵子会话树的执行上限，使用现有派发占用防止并发穿透。 */
  assertDispatchAllowed?(conversationId: string, leasedConversationIds: readonly string[]): void;
}

/**
 * 产品会话唯一执行协调器。
 * Provider 适配器只报告原生会话、请求写入和运行时接纳，不再自行决定分段提升与历史序号。
 */
export class ConversationExecutionCoordinator {
  private readonly portableContext: PortableConversationContextBuilder;
  private readonly leases = new Map<string, string>();

  constructor(private readonly options: CoordinatorOptions) {
    this.portableContext = new PortableConversationContextBuilder(options.execution);
  }

  /** 同账号沿用原生线程。旧快照未区分登录档，必须同时核对真实线程归属。 */
  private resolveRoute(conversationId: string, route: ConversationExecutionRoute, queuedCodexProfileId?: string) {
    const current = this.options.execution.currentSegment(conversationId);
    const snapshot = current?.executionSnapshotId ? this.options.execution.getExecutionSnapshot(current.executionSnapshotId) : undefined;
    const profiles = route.runtimeKind === 'codex' ? this.options.codexProfiles?.() : undefined;
    if (route.runtimeKind === 'codex' && !profiles && (queuedCodexProfileId || route.credentialSlotId?.startsWith(codexCredentialSlot() + ':')))
      throw executionError('ASTRA_CODEX_PROFILE_ACCOUNT_CHANGED', '当前环境无法核验这条消息绑定的 Codex 账号。');
    const codexProfileId = profiles ? codexProfileForSlot(route.credentialSlotId, queuedCodexProfileId) : undefined;
    const desiredFingerprint = routeFingerprint(route);
    let matches = snapshot?.routeFingerprint === desiredFingerprint;
    if (route.codexAccount && (!profiles || route.codexAccount.profileId !== codexProfileId)) throw accountChangedError();
    const source = profiles && codexProfileId ? codexHandoffSource(this.options.execution, profiles, conversationId, codexProfileId, route.codexAccount?.accountScopeId) : null;
    const accountChanged = source !== null;
    if (source && route.codexAccount?.approvedSourceSegmentId !== source) throw handoffRequiredError();
    if (profiles && current?.runtimeKind === 'codex' && current.nativeSessionId) {
      if (!accountChanged && snapshot?.credentialSlotId === codexCredentialSlot()) {
        matches = snapshot.routeFingerprint === routeFingerprint({ ...route, credentialSlotId: codexCredentialSlot() });
      }
    }
    const routeChanged = Boolean(current && (current.runtimeKind !== route.runtimeKind || accountChanged || !matches));
    return { current, desiredFingerprint, routeChanged, codexProfileId, accountChanged, source };
  }

  canSteer(conversationId: string, route: ConversationExecutionRoute): boolean {
    const { current, routeChanged } = this.resolveRoute(conversationId, route);
    return Boolean(current && !routeChanged);
  }

  /** 正常退出与崩溃恢复共用正式消息的投递证据。创建候选线程和压缩历史都不表示用户消息已发送。 */
  recoverInterruptedSwitch(submissionId: string, occurredAt: string): boolean {
    const { submissions, execution, commandDeliveries, db } = this.options;
    const submission = submissions.getById(submissionId);
    if (!commandDeliveries || !submission || submission.status !== 'dispatching' || submission.kind !== 'message' || submission.providerTurnId || submission.targetProviderTurnId || submission.acceptedAt) return false;
    const operation = execution.getSwitchBySubmission(submission.id);
    if (operation?.state !== 'provisional' || !operation.sourceSegmentId || operation.targetSegmentId !== submission.segmentId) return false;
    const delivery = commandDeliveries.get(conversationSubmissionDispatchEnvelope(submission).commandId);
    const attempt = delivery?.attempts.at(-1);
    if (delivery?.inbox.commandType !== 'conversation.submission.dispatch' || attempt?.destinationKind !== 'provider_turn' || attempt.resourceId !== submission.id) return false;
    if (attempt.state === 'provider_write_started' || attempt.outcome === 'outcome_unknown_after_write') {
      // 仍在返回途中的回执可以继续完成接纳。重启只查原线程，不重发。
      db.durableTransactionSync(() => execution.markOutcomeUnknown(operation.id, { code: 'ASTRA_SWITCH_DELIVERY_UNCONFIRMED' }, occurredAt));
      return true;
    }
    if (submission.submissionOutcome === 'outcome_unknown' || attempt.state !== 'prepared' || attempt.providerWriteStartedAt) return false;
    if (delivery.attempts.slice(0, -1).some((entry) => entry.outcome !== 'failed_before_write' && entry.outcome !== 'explicitly_rejected')) return false;
    const failure = { code: 'ASTRA_SWITCH_INTERRUPTED_BEFORE_WRITE', message: '退出时模型切换尚未完成，原消息未发送。可重试原消息或改用当前模型。' };
    db.durableTransactionSync(() => {
      // 与正式写出争用同一条 Outbox。收口后迟到的写出将被 markProviderWriteStarted 拒绝。
      commandDeliveries.recordOutcomeInCurrentTransaction({ outboxId: attempt.id, outcome: 'failed_before_write', evidence: failure, occurredAt });
      execution.failBeforeProviderWrite(operation.id, failure, occurredAt);
    });
    return true;
  }

  /** 仅在真实排到队首时尝试续接。不能验证身份的托管运行时继续使用独立新会话。 */
  async createDispatchLifecycle(input: LifecycleInput, idleCodex: (point: ResumePoint) => Promise<boolean>): Promise<ConversationSegmentLifecycle> {
    const { conversationId, route, targetCapabilities } = input;
    const { current, routeChanged, desiredFingerprint, accountChanged } = this.resolveRoute(conversationId, route, input.queuedCodexProfileId);
    if (!routeChanged || accountChanged || (route.runtimeKind !== 'pi' && route.runtimeKind !== 'codex')) return this.createLifecycle(input);
    const point = this.options.execution.resumePoint(conversationId, desiredFingerprint, route.workspaceIdentity);
    const window = handoffWindow(input);
    if (!point || !window) return this.createLifecycle(input);
    const snapshot = this.options.execution.getExecutionSnapshot(point.executionSnapshotId);
    if (!snapshot || snapshot.permissionMode !== route.permissionMode || snapshot.collaborationMode !== route.collaborationMode) return this.createLifecycle(input);
    if (!point.tokens || point.tokens + Math.ceil(targetCapabilities.currentInputUtf8Bytes / 4) > window * 0.7) return this.createLifecycle(input);
    if (route.runtimeKind === 'codex') {
      const owner = this.options.codexProfiles?.()?.lookupThreadOwner(point.nativeSessionId);
      if (!owner || !route.codexAccount || owner.profileId !== route.codexAccount.profileId || owner.accountScopeId !== route.codexAccount.accountScopeId || !(await idleCodex(point))) return this.createLifecycle(input);
    } else {
      const revision = (route.contextCapacity as { sourceRevision?: string } | undefined)?.sourceRevision;
      if (!revision || JSON.parse(snapshot.contextCapacityJson)?.sourceRevision !== revision) return this.createLifecycle(input);
    }
    if (this.options.execution.currentSegment(conversationId)?.id !== current?.id) throw executionError('ASTRA_CONVERSATION_ROUTE_CHANGED', '核对期间会话已变化，请重新发送。');
    return this.createLifecycle(input, point);
  }

  createLifecycle(input: LifecycleInput, resume?: ResumePoint): ConversationSegmentLifecycle {
    const { current, desiredFingerprint, routeChanged, codexProfileId, accountChanged, source } = this.resolveRoute(input.conversationId, input.route, input.queuedCodexProfileId);
    // 同一 Provider 会话的上下文生命周期由 Provider 自己管理；Astra 只在首次创建或真实换路由时建立新分段。
    const requiresNewSegment = !current || routeChanged;
    const newSegmentReason = !current ? 'initial' : routeChanged ? 'route_changed' : null;
    // 交接上下文包含历次分段，切回原账号或后续再换模型时也需要遮蔽凭据。
    const profiles = requiresNewSegment ? this.options.codexProfiles?.() : undefined;
    const sharedHistory =
      accountChanged ||
      (profiles &&
        this.options.execution.listSegments(input.conversationId).some((segment) => {
          if (segment.runtimeKind !== 'codex' || !['current', 'sealed'].includes(segment.state)) return false;
          const owner = segment.nativeSessionId ? profiles.lookupThreadOwner(segment.nativeSessionId) : null;
          if (!owner || !codexProfileId) return profiles.hasAdditionalProfiles();
          return owner.profileId !== codexProfileId || (input.route.codexAccount && owner.accountScopeId !== input.route.codexAccount.accountScopeId);
        }));
    if (resume && (!routeChanged || accountChanged)) throw executionError('ASTRA_CONVERSATION_ROUTE_CHANGED', '核对期间会话已变化，请重新发送。');
    const transferTarget = { ...input.targetCapabilities, contextWindow: handoffWindow(input), ...(sharedHistory ? { sharedAccountTextOnly: true } : {}) };
    if (resume?.tokens && transferTarget.contextWindow) transferTarget.contextWindow -= resume.tokens;
    const portableContext = requiresNewSegment ? this.portableContext.build(input.conversationId, transferTarget, input.route.runtimeKind === 'codex', resume?.throughSequence) : null;
    if (accountChanged && !portableContext?.entries.some((entry) => entry.sourceSegmentId === source)) {
      throw executionError('ASTRA_CODEX_HISTORY_UNAVAILABLE', '没有可安全交接的已确认历史，请先切回原账号同步会话。');
    }
    const codexTransfer = input.route.runtimeKind === 'codex' && Boolean(portableContext?.entries.length);
    const codexHandoffBudgetTokens = codexTransfer && transferTarget.contextWindow ? portableContextBudget(transferTarget.contextWindow) : undefined;
    const contextCompactionPlan = portableContext ? planPortableContextCompaction(portableContext, transferTarget, codexTransfer) : null;
    // 导入压缩会修改原生历史。只有新建的候选线程可以承接这种写入。
    if (resume && contextCompactionPlan) return this.createLifecycle(input);
    let executionSnapshotId: string | null = null;
    let switchOperationId: string | null = null;
    let segmentId: string | null = current?.id ?? null;
    let submissionId: string | null = null;
    let providerWriteStarted = false;
    let acceptedByRuntime = false;
    let onFirstModelResponse: (() => void) | undefined;
    let nativeSessionId: string | null = current?.nativeSessionId ?? null;
    let commandDelivery: { outboxId: string; providerId: string; providerGenerationId: string | null } | null = null;
    let commandDeliverySettled = false;
    let portableContextId: string | null = null;
    let compactionStartedAt: string | null = null;
    let compactionCompleted = false;
    let lastBatchRequestId: string | null = null;
    const recordCompactionUsage = (segmentId: string, turnId: string, usage: CodexPortableContextCompactionResult['usage'], startedAt: string | null, completedAt: string, observationIdentity?: string) =>
      this.options.execution.observeModelRequest({
        conversationId: input.conversationId,
        turnId,
        segmentId,
        requestKind: 'context_compaction',
        modelId: input.route.modelId,
        contextWindow: input.targetCapabilities.contextWindow,
        ...usage,
        estimatedUsd: null,
        usageComplete: Object.values(usage).every((value) => value !== null),
        providerRequestId: null,
        firstVisibleOutputAt: null,
        firstTextOutputAt: null,
        startedAt,
        completedAt,
        durationMs: startedAt ? Math.max(0, Date.parse(completedAt) - Date.parse(startedAt)) : null,
        measurementComplete: false,
        occurredAt: completedAt,
        ...(observationIdentity ? { observationIdentity } : {}),
      }).id;
    // 批次与整轮摘要分开保存，后续失败只影响本轮状态，不能冲掉已完成的前缀。
    const batchKey = (prefix: string) =>
      createHash('sha256')
        .update(JSON.stringify([desiredFingerprint, input.route.workspaceIdentity, codexProfileId, input.route.codexAccount?.accountScopeId, Boolean(sharedHistory), prefix]))
        .digest('hex');
    const checkpoints: CodexCompactionCheckpoints = {
      read: (prefix, through) => {
        if (!switchOperationId || this.options.execution.getSwitch(switchOperationId)?.state !== 'provisional') throw executionError('ASTRA_CONVERSATION_SWITCH_CANCELLED', '交接已停止。');
        if (!input.route.codexAccount?.accountScopeId) return null;
        return this.options.execution.completedCompactionBatch(input.conversationId, batchKey(prefix), through);
      },
      save: (prefix, through, batch, startedAt, result) => {
        const segment = segmentId;
        const contextId = portableContextId;
        if (!segment || !contextId || !submissionId) throw executionError('ASTRA_CONVERSATION_SEGMENT_NOT_PREPARED', '交接尚未完成准备。');
        const turnId = stableCompactionTurnId(input.conversationId, segment, submissionId);
        const completedAt = this.options.now();
        const summary = sharedHistory ? sharedCodexHistoryText(result.summary) : result.summary;
        this.options.db.durableTransactionSync(() => {
          lastBatchRequestId = recordCompactionUsage(segment, turnId, result.usage, startedAt, completedAt, `codex-compaction:${turnId}:${batch}`);
          if (!summary || !input.route.codexAccount?.accountScopeId) return;
          this.options.execution.recordContextCheckpoint({
            conversationId: input.conversationId,
            portableContextId: contextId,
            routeFingerprint: batchKey(prefix),
            throughModelHistorySequence: through,
            requestUsageId: lastBatchRequestId,
            summary: { kind: 'codex_batch_v1', summary, batch },
            status: 'completed',
            occurredAt: completedAt,
          });
        });
      },
    };

    const codexAdditionalContext = (): CodexBootstrapAdditionalContext | null => {
      if (!portableContext) return null;
      return this.portableContext.toCodexAdditionalContext(portableContext, input.route.workspaceIdentity);
    };

    return {
      requiresNewSegment,
      ...(contextCompactionPlan && codexTransfer ? { codexCompactionCheckpoints: checkpoints } : {}),
      ...(resume ? { resume } : {}),
      ...(codexProfileId ? { codexProfileId } : {}),
      ...(input.route.codexAccount ? { codexAccount: input.route.codexAccount } : {}),
      ...(codexHandoffBudgetTokens ? { codexHandoffBudgetTokens } : {}),
      newSegmentReason,
      get portableContext() {
        return portableContext;
      },
      get codexBootstrapAdditionalContext() {
        return codexAdditionalContext();
      },
      get contextCompactionPlan() {
        return compactionCompleted ? null : contextCompactionPlan;
      },
      get onFirstModelResponse() {
        return onFirstModelResponse;
      },
      prepare: async (submission) => {
        if (!this.options.execution.isDispatchEnabled()) throw executionError('ASTRA_CONVERSATION_DISPATCH_DISABLED', '统一会话存储仍在启动检查中，暂不允许派发。');
        if (submission.conversationId !== input.conversationId) throw executionError('ASTRA_CONVERSATION_SUBMISSION_SCOPE_MISMATCH', '提交不属于当前产品会话。');
        submissionId = submission.id;
        const existingSnapshot = submission.executionSnapshotId ? this.options.execution.getExecutionSnapshot(submission.executionSnapshotId) : undefined;
        const snapshotRouteChanged = Boolean(existingSnapshot && existingSnapshot.routeFingerprint !== desiredFingerprint);
        /**
         * 尚未被 Provider 接受的提交，其冻结路由只是入队当时的配置快照；用户此刻选定的模型与引擎才是这次发送的真实目标，
         * 因此按当前路由重建快照后继续派发。否则引擎迁移（codex → pi）会让队列里的消息永久停在「排队中」：
         * 路由指纹一旦因迁移而不同，这条提交就再也无法通过校验，既发不出去也无法自愈。
         * 已被 Provider 接受的提交仍按原样拒绝，避免运行中的轮次被中途换模型。
         */
        if (snapshotRouteChanged && submission.providerTurnId) {
          throw executionError('ASTRA_CONVERSATION_ROUTE_SNAPSHOT_MISMATCH', '提交冻结的语义路由与本次派发目标不一致。');
        }
        const snapshot =
          (existingSnapshot && !snapshotRouteChanged ? existingSnapshot : undefined) ??
          this.options.execution.createExecutionSnapshot({
            conversationId: input.conversationId,
            runtimeKind: input.route.runtimeKind,
            connectionId: input.route.connectionId,
            credentialSlotId: input.route.credentialSlotId,
            endpointIdentity: input.route.endpointIdentity,
            protocolFamily: input.route.protocolFamily,
            modelId: input.route.modelId,
            effort: input.route.effort,
            serviceTier: input.route.serviceTier,
            permissionMode: input.route.permissionMode,
            collaborationMode: input.route.collaborationMode,
            workspaceIdentity: input.route.workspaceIdentity,
            contextCapacity: input.route.contextCapacity,
            createdAt: this.options.now(),
          });
        executionSnapshotId = snapshot.id;
        this.options.execution.freezeSubmissionExecutionSnapshot({
          conversationId: input.conversationId,
          submissionId: submission.id,
          executionSnapshotId: snapshot.id,
        });
        if (!existingSnapshot || snapshotRouteChanged) {
          this.options.execution.appendConfigEvidence({
            conversationId: input.conversationId,
            submissionId: submission.id,
            layer: 'selected',
            configuration: { ...routeConfiguration(input.route), contextCapacity: input.route.contextCapacity ?? null },
            evidence: { source: 'composer_request' },
            observedAt: snapshot.createdAt,
          });
          this.options.execution.appendConfigEvidence({
            conversationId: input.conversationId,
            submissionId: submission.id,
            layer: 'frozen',
            configuration: { ...routeConfiguration(input.route), contextCapacity: input.route.contextCapacity ?? null },
            evidence: { executionSnapshotId: snapshot.id, routeFingerprint: snapshot.routeFingerprint },
            observedAt: snapshot.createdAt,
          });
        }
        await this.options.db.save();
      },
      beginDispatch: async () => {
        if (!submissionId || !executionSnapshotId) throw executionError('ASTRA_CONVERSATION_SEGMENT_NOT_PREPARED', '提交尚未冻结执行快照。');
        const activeLease = this.leases.get(input.conversationId);
        if (activeLease && activeLease !== submissionId) throw executionError('ASTRA_CONVERSATION_EXECUTION_LEASE_HELD', '产品会话已有一个活动切换操作。');
        this.leases.set(input.conversationId, submissionId);
        try {
          this.options.assertDispatchAllowed?.(input.conversationId, [...this.leases.keys()]);
          if (codexTransfer && sharedHistory && !codexHandoffBudgetTokens) throw executionError('ASTRA_CONTEXT_MODEL_WINDOW_UNAVAILABLE', '无法确认交接所需的上下文容量。');
          if (codexHandoffBudgetTokens && input.targetCapabilities.currentInputUtf8Bytes >= codexHandoffBudgetTokens * 4) throw executionError('ASTRA_CODEX_HANDOFF_TOO_LARGE', '本次输入超过交接预算。');
          if (this.options.execution.currentSegment(input.conversationId)?.id !== current?.id) throw executionError('ASTRA_CONVERSATION_ROUTE_CHANGED', '会话执行分段已变化，请确认最新历史后再发送。');
          // 同一路由续发也必须先收口已终态 submission 遗留的开放切换，不能只在创建新分段时自愈。
          this.options.execution.ensureSwitchSlotAvailable({ conversationId: input.conversationId, submissionId, occurredAt: this.options.now() });
          // 只有真实队首开始派发时才固定模型历史水位；入队阶段只冻结路由与权限配置。
          if (portableContext && !portableContextId) {
            portableContextId = this.options.portableContexts.record({
              conversationId: input.conversationId,
              throughModelHistorySequence: portableContext.throughModelHistorySequence,
              targetExecutionSnapshotId: executionSnapshotId,
              status: contextCompactionPlan ? 'compacting' : 'ready',
              content: portableContext,
              capabilityLosses: portableContext.capabilityLosses,
              estimatedInputTokens: contextCompactionPlan?.estimatedInputTokens ?? null,
              occurredAt: this.options.now(),
            });
          }
          if (requiresNewSegment) {
            if (current) await this.options.beforeRouteSwitch?.({ conversationId: input.conversationId, nativeSessionId: current.nativeSessionId, runtimeKind: current.runtimeKind });
            if (this.options.execution.currentSegment(input.conversationId)?.id !== current?.id) throw executionError('ASTRA_CONVERSATION_ROUTE_CHANGED', '交接期间会话执行分段已变化，请确认最新历史后再发送。');
            const operation = this.options.execution.beginSwitch({
              conversationId: input.conversationId,
              sourceHistorySequence: portableContext?.throughModelHistorySequence,
              ...(resume ? { resumeSegmentId: resume.segmentId } : {}),
              submissionId,
              executionSnapshotId,
              runtimeKind: input.route.runtimeKind,
              providerId: input.route.providerId,
              providerModel: input.route.providerModel,
              providerProtocolVersion: input.route.providerProtocolVersion,
              providerBinaryVersion: input.route.providerBinaryVersion,
              createdAt: this.options.now(),
            });
            switchOperationId = operation.id;
            segmentId = operation.targetSegmentId;
          } else if (current) {
            this.options.execution.bindSubmissionToCurrentSegment({ conversationId: input.conversationId, submissionId, executionSnapshotId, segmentId: current.id });
          }
          await this.options.db.save();
        } catch (error) {
          // 业务失败由调用方统一交给 fail 收口，避免预备失败被重复结算；本地占用立即释放。
          this.releaseLease(input.conversationId, submissionId);
          throw error;
        }
      },
      nativeSessionReady: (native) => {
        if (!submissionId || !executionSnapshotId || !segmentId) throw executionError('ASTRA_CONVERSATION_SEGMENT_NOT_PREPARED', '运行分段尚未完成本地预备。');
        if (switchOperationId) {
          this.options.execution.updateProvisionalNativeIdentity(switchOperationId, { ...native, updatedAt: native.observedAt });
        } else {
          const active = this.options.execution.currentSegment(input.conversationId);
          if (!active || active.id !== segmentId || active.nativeSessionId !== native.nativeSessionId) {
            throw executionError('ASTRA_CONVERSATION_SEGMENT_IDENTITY_MISMATCH', '运行时会话身份与当前分段不一致。');
          }
        }
        nativeSessionId = native.nativeSessionId;
      },
      adapterSerialized: (configuration, evidence, observedAt) => {
        if (!submissionId) throw executionError('ASTRA_CONVERSATION_SEGMENT_NOT_PREPARED', '运行分段尚未完成本地预备。');
        this.options.execution.appendConfigEvidence({
          conversationId: input.conversationId,
          submissionId,
          segmentId,
          layer: 'adapter_serialized',
          configuration,
          evidence,
          observedAt,
        });
      },
      beginContextCompaction: async (observedAt) => {
        if (!contextCompactionPlan || !portableContext || !portableContextId || !submissionId || !segmentId) return;
        compactionStartedAt = observedAt;
        const turnId = stableCompactionTurnId(input.conversationId, segmentId, submissionId);
        this.options.execution.appendProcessItem({
          conversationId: input.conversationId,
          turnId,
          segmentId,
          kind: 'context_compaction',
          status: 'in_progress',
          title: '上下文压缩',
          detail: { model: input.route.modelId, estimatedInputTokens: contextCompactionPlan.estimatedInputTokens },
          sourceEventId: `context-compaction:${submissionId}`,
          startedAt: observedAt,
        });
        await this.options.db.save();
      },
      completeContextCompaction: async (completed) => {
        if (!contextCompactionPlan || !portableContext || !portableContextId || !submissionId || !segmentId || compactionCompleted || isAcpAgentKind(input.route.runtimeKind)) return;
        const summary = sharedHistory ? sharedCodexHistoryText(completed.summary) : completed.summary;
        if (!summary) throw executionError('ASTRA_CODEX_HISTORY_UNAVAILABLE', '历史压缩没有返回可交接的正文。');
        applyPortableContextCompaction(portableContext, contextCompactionPlan, summary, input.route.runtimeKind);
        const turnId = stableCompactionTurnId(input.conversationId, segmentId, submissionId);
        // Codex 已逐批入账，完全命中缓存时不虚构模型请求。
        const requestId = codexTransfer ? lastBatchRequestId : recordCompactionUsage(segmentId, turnId, completed.usage, compactionStartedAt, completed.completedAt);
        this.options.portableContexts.update({ id: portableContextId, status: 'compacted', content: portableContext, updatedAt: completed.completedAt });
        this.options.execution.recordContextCheckpoint({
          conversationId: input.conversationId,
          portableContextId,
          routeFingerprint: desiredFingerprint,
          throughModelHistorySequence: portableContext.throughModelHistorySequence,
          requestUsageId: requestId,
          summary: { summary, evidence: completed.evidence },
          status: 'completed',
          occurredAt: completed.completedAt,
        });
        this.options.execution.appendProcessItem({
          conversationId: input.conversationId,
          turnId,
          segmentId,
          kind: 'context_compaction',
          status: 'completed',
          title: '上下文压缩',
          detail: { model: input.route.modelId, usage: completed.usage, evidence: completed.evidence },
          sourceEventId: `context-compaction:${submissionId}`,
          startedAt: compactionStartedAt ?? completed.completedAt,
          completedAt: completed.completedAt,
        });
        compactionCompleted = true;
        await this.options.db.save();
      },
      failContextCompaction: async (error, failedAt) => {
        if (!contextCompactionPlan || !portableContext || !portableContextId || !submissionId || !segmentId) return;
        const failure = serializeError(error);
        const turnId = stableCompactionTurnId(input.conversationId, segmentId, submissionId);
        this.options.portableContexts.update({ id: portableContextId, status: 'failed', content: portableContext, updatedAt: failedAt });
        this.options.execution.recordContextCheckpoint({
          conversationId: input.conversationId,
          portableContextId,
          routeFingerprint: desiredFingerprint,
          throughModelHistorySequence: portableContext.throughModelHistorySequence,
          requestUsageId: null,
          summary: { failure },
          status: 'failed',
          occurredAt: failedAt,
        });
        this.options.execution.appendProcessItem({
          conversationId: input.conversationId,
          turnId,
          segmentId,
          kind: 'context_compaction',
          status: 'failed',
          title: '上下文压缩失败',
          detail: failure,
          sourceEventId: `context-compaction:${submissionId}`,
          startedAt: compactionStartedAt ?? failedAt,
          completedAt: failedAt,
        });
        await this.options.db.save();
      },
      bindCommandDelivery: (delivery) => {
        if (!this.options.commandDeliveries) throw executionError('ASTRA_COMMAND_DELIVERY_STORE_REQUIRED', '会话派发没有可用的耐久 Command Delivery Store。');
        if (commandDelivery && commandDelivery.outboxId !== delivery.outboxId && !commandDeliverySettled) {
          throw executionError('ASTRA_COMMAND_DELIVERY_BINDING_CONFLICT', '同一会话提交不能绑定两个活动 Outbox 尝试。');
        }
        commandDelivery = {
          outboxId: delivery.outboxId,
          providerId: delivery.providerId,
          providerGenerationId: delivery.providerGenerationId ?? null,
        };
        commandDeliverySettled = false;
        providerWriteStarted = false;
      },
      markProviderWriteStarted: () => {
        if (providerWriteStarted) return;
        if (commandDelivery && this.options.commandDeliveries) {
          this.options.commandDeliveries.markProviderWriteStarted({ outboxId: commandDelivery.outboxId, occurredAt: this.options.now() });
        }
        providerWriteStarted = true;
      },
      rejectBeforeAcceptance: async (error, occurredAt, options) => {
        if (acceptedByRuntime) return;
        const rejection = serializeError(error);
        const mutateBusinessState = () => {
          if (options?.retry) return;
          if (switchOperationId) this.options.execution.rejectSwitchBeforeAcceptance(switchOperationId, rejection, occurredAt);
          else if (submissionId) this.options.execution.rejectCurrentSubmissionBeforeAcceptance(input.conversationId, submissionId, rejection, occurredAt);
        };
        if (commandDelivery && this.options.commandDeliveries) {
          this.options.db.durableTransactionSync(() => {
            mutateBusinessState();
            this.options.commandDeliveries!.recordOutcomeInCurrentTransaction({
              outboxId: commandDelivery!.outboxId,
              outcome: 'explicitly_rejected',
              evidence: rejection,
              providerId: commandDelivery!.providerId,
              providerGenerationId: commandDelivery!.providerGenerationId,
              nativeSessionId,
              occurredAt,
            });
            commandDeliverySettled = true;
          });
        } else {
          mutateBusinessState();
          await this.options.db.save();
        }
        if (options?.retry) {
          commandDelivery = null;
          providerWriteStarted = false;
        } else if (submissionId) this.releaseLease(input.conversationId, submissionId);
      },
      acceptSynchronously: (accepted) => {
        if (!submissionId || !segmentId || !nativeSessionId) throw executionError('ASTRA_CONVERSATION_SEGMENT_NOT_PREPARED', '运行分段尚未完成本地预备。');
        const turnId = this.options.execution.resolveAcceptedTurnId(input.conversationId, nativeSessionId, accepted.providerTurnId, stableTurnId(input.conversationId, segmentId, accepted.providerTurnId));
        this.options.execution.appendConfigEvidence({
          conversationId: input.conversationId,
          turnId,
          submissionId,
          segmentId,
          layer: 'runtime_acknowledged',
          configuration: routeConfiguration(input.route),
          evidence: accepted.runtimeEvidence,
          observedAt: accepted.acceptedAt,
        });
        let providerMismatch = false;
        if (accepted.providerEcho !== undefined) {
          const echoed = providerConfiguration(accepted.providerEcho);
          providerMismatch =
            (echoed.modelId !== null && echoed.modelId !== input.route.modelId) || (echoed.effort !== null && echoed.effort !== input.route.effort) || (echoed.serviceTier !== undefined && echoed.serviceTier !== input.route.serviceTier);
          this.options.execution.appendConfigEvidence({
            conversationId: input.conversationId,
            turnId,
            submissionId,
            segmentId,
            layer: 'provider_echo',
            configuration: echoed.raw,
            evidence: { providerEcho: accepted.providerEcho, verifiableFields: echoed.verifiableFields },
            mismatch: providerMismatch,
            observedAt: accepted.acceptedAt,
          });
        }
        const settleCommandReceipt =
          commandDelivery && this.options.commandDeliveries
            ? () =>
                this.options.commandDeliveries!.recordOutcomeInCurrentTransaction({
                  outboxId: commandDelivery!.outboxId,
                  outcome: 'accepted',
                  evidence: {
                    runtimeEvidence: accepted.runtimeEvidence,
                    providerEchoObserved: accepted.providerEcho !== undefined,
                  },
                  providerId: commandDelivery!.providerId,
                  providerGenerationId: commandDelivery!.providerGenerationId,
                  nativeSessionId,
                  nativeTurnId: accepted.providerTurnId,
                  occurredAt: accepted.acceptedAt,
                })
            : undefined;
        if (switchOperationId) {
          this.options.execution.acceptSwitchDurably(
            {
              operationId: switchOperationId,
              providerTurnId: accepted.providerTurnId,
              turnId,
              acceptanceEvidence: accepted.runtimeEvidence,
              userHistoryContent: input.userHistoryContent,
              acceptedAt: accepted.acceptedAt,
              sourceSealReason: 'route_switched',
            },
            settleCommandReceipt,
          );
        } else {
          this.options.execution.acceptOnCurrentSegmentDurably(
            {
              conversationId: input.conversationId,
              submissionId,
              segmentId,
              providerTurnId: accepted.providerTurnId,
              turnId,
              userHistoryContent: input.userHistoryContent,
              acceptedAt: accepted.acceptedAt,
            },
            settleCommandReceipt,
          );
        }
        acceptedByRuntime = true;
        commandDeliverySettled = commandDelivery !== null;
        if (switchOperationId && current && !providerMismatch) {
          const operationId = switchOperationId;
          if (input.route.runtimeKind === 'codex') this.options.afterSwitchAccepted?.(operationId, turnId);
          else onFirstModelResponse = () => this.options.afterSwitchAccepted?.(operationId, turnId);
        }
        if (providerMismatch) {
          try {
            this.options.execution.pauseQueuedAfterConfigurationMismatch(input.conversationId, submissionId, { expected: routeConfiguration(input.route), providerEcho: accepted.providerEcho }, accepted.acceptedAt);
          } catch (error) {
            // 持久接纳已经提交后不能再向适配器抛出“未接纳”；后处理失败只保留为持久警告。
            try {
              this.options.execution.persistWarning({
                conversationId: input.conversationId,
                warningKind: 'configuration_mismatch_pause_failed',
                payload: { submissionId, error: serializeError(error) },
                occurredAt: accepted.acceptedAt,
              });
            } catch {
              // 接纳事实优先；数据库后续保存仍会暴露底层持久化故障。
            }
          }
        }
        this.releaseLease(input.conversationId, submissionId);
        return turnId;
      },
      fail: async (error, occurredAt) => {
        if (acceptedByRuntime) return;
        // 退出流程可能在等待摘要时已经原子收口。迟到的准备错误不得覆盖未发送证据。
        if (!providerWriteStarted && switchOperationId && this.options.execution.getSwitch(switchOperationId)?.state === 'failed') {
          if (submissionId) this.releaseLease(input.conversationId, submissionId);
          return;
        }
        const failure = serializeError(error);
        const mutateBusinessState = () => {
          // 未写出用户消息时，取消、删除和替换的终态优先于迟到的准备失败。
          const currentSubmission = submissionId ? this.options.submissions.getById(submissionId) : undefined;
          if (!providerWriteStarted && currentSubmission && (currentSubmission.status === 'cancelled' || currentSubmission.status === 'deleted')) return;
          if (switchOperationId) {
            if (providerWriteStarted) this.options.execution.markOutcomeUnknown(switchOperationId, failure, occurredAt);
            else this.options.execution.failBeforeProviderWrite(switchOperationId, failure, occurredAt);
          } else if (submissionId) {
            if (providerWriteStarted) this.options.execution.markCurrentSubmissionOutcomeUnknown(input.conversationId, submissionId, failure, occurredAt);
            else this.options.execution.pauseCurrentSubmissionBeforeProviderWrite(input.conversationId, submissionId, failure, occurredAt);
          }
        };
        if (commandDelivery && this.options.commandDeliveries) {
          this.options.db.durableTransactionSync(() => {
            mutateBusinessState();
            this.options.commandDeliveries!.recordOutcomeInCurrentTransaction({
              outboxId: commandDelivery!.outboxId,
              outcome: providerWriteStarted ? 'outcome_unknown_after_write' : 'failed_before_write',
              evidence: failure,
              providerId: commandDelivery!.providerId,
              providerGenerationId: commandDelivery!.providerGenerationId,
              nativeSessionId,
              occurredAt,
            });
            commandDeliverySettled = true;
          });
        } else {
          mutateBusinessState();
          await this.options.db.save();
        }
        if (submissionId) this.releaseLease(input.conversationId, submissionId);
      },
    };
  }

  snapshot(conversationId: string, turnId?: string | null) {
    return this.options.execution.snapshot(conversationId, turnId);
  }

  private releaseLease(conversationId: string, submissionId: string): void {
    if (this.leases.get(conversationId) === submissionId) this.leases.delete(conversationId);
  }
}

/** 所有提交入口共用冻结路由比较，插话不能偷偷改变正在运行的模型或模式。 */
export function routeFingerprint(route: ConversationExecutionRoute): string {
  return createHash('sha256')
    .update(JSON.stringify([route.runtimeKind, route.connectionId, route.endpointIdentity, route.protocolFamily, route.modelId, route.credentialSlotId]))
    .digest('hex');
}

function routeConfiguration(route: ConversationExecutionRoute): Record<string, unknown> {
  return {
    runtimeKind: route.runtimeKind,
    connectionId: route.connectionId,
    credentialSlotId: route.credentialSlotId,
    endpointIdentity: route.endpointIdentity,
    protocolFamily: route.protocolFamily,
    modelId: route.modelId,
    effort: route.effort,
    serviceTier: route.serviceTier,
    permissionMode: route.permissionMode,
    collaborationMode: route.collaborationMode,
  };
}

function stableTurnId(conversationId: string, segmentId: string, providerTurnId: string): string {
  return `conversation_turn_${createHash('sha256').update(`${conversationId}\0${segmentId}\0${providerTurnId}`).digest('hex').slice(0, 24)}`;
}

function stableCompactionTurnId(conversationId: string, segmentId: string, submissionId: string): string {
  return `conversation_compaction_turn_${createHash('sha256').update(`${conversationId}\0${segmentId}\0${submissionId}`).digest('hex').slice(0, 24)}`;
}

function serializeError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    const candidate = error as Error & { code?: unknown };
    return { name: error.name, message: error.message, code: typeof candidate.code === 'string' ? candidate.code : null, ...(error.cause ? { cause: userFacingErrorCause(error.cause) } : {}) };
  }
  return { message: String(error) };
}

function providerConfiguration(value: unknown): {
  modelId: string | null;
  effort: string | null;
  serviceTier: string | null | undefined;
  raw: Record<string, unknown>;
  verifiableFields: string[];
} {
  const raw = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const modelId = typeof raw.model === 'string' ? raw.model : typeof raw.modelId === 'string' ? raw.modelId : null;
  const effort = typeof raw.effort === 'string' ? raw.effort : typeof raw.reasoningEffort === 'string' ? raw.reasoningEffort : null;
  const hasServiceTier = Object.prototype.hasOwnProperty.call(raw, 'serviceTier') && (raw.serviceTier === null || typeof raw.serviceTier === 'string');
  return {
    modelId,
    effort,
    serviceTier: hasServiceTier ? (raw.serviceTier as string | null) : undefined,
    raw,
    verifiableFields: [modelId !== null ? 'modelId' : null, effort !== null ? 'effort' : null, hasServiceTier ? 'serviceTier' : null].filter((entry): entry is string => entry !== null),
  };
}

function executionError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}
