import { createHash, randomUUID } from 'node:crypto';
import { lifecycleAllowsDispatch, type AutomationActionConfig, type AutomationExecutionReference, type AutomationExecutionState, type CommandActor, type TaskManagementStatus } from '@astra/shared';
import {
  CommandRunRepository,
  ConversationRepository,
  ConversationSubmissionRepository,
  ConversationTurnRepository,
  type DigitalEmployeeAutomationRecord,
  DigitalEmployeeAutomationRepository,
  type DigitalEmployeeExecutionRecord,
  DigitalEmployeeExecutionRepository,
  type DigitalEmployeeExecutionSource,
  DigitalEmployeeProjectEventRepository,
  type DigitalEmployeeRecord,
  DigitalEmployeeRepository,
  ProjectRepository,
  TaskEventRepository,
  TaskIntegrationRepository,
  TaskRepository,
  TaskStageRepository,
  TaskWorkspaceRepository,
  type AstraProjectRecord,
  type AstraTaskRecord,
  type AstraIdempotencyRequestRecord,
  type AstraTaskWorkspaceRecord,
} from '@astra/storage';
import type { FastifyInstance } from 'fastify';
import type { ConversationCapabilityQueryApplication } from './conversationCapabilityQueryApplication.js';
import { conversationWorkExecutionState } from './conversationWorkExecutionState.js';
import type { TaskStageApplication } from './taskStageApplication.js';
import type { CreateUserTaskInput } from './workManagementCoreCommandRoutes.js';
import { WorkManagementCommandApplication } from './workManagementCommandApplication.js';
import type { WorkspaceGitCommandApplication } from './workspaceGitCommandApplication.js';
import type { WorkspaceGitCommandRouteOperations } from './workspaceGitCommandRoutes.js';
import type { TaskWorkManagementController } from './taskWorkManagement.js';

const DEFAULT_TICK_MS = 10_000;
const LEASE_MS = 45_000;

interface DigitalEmployeeOrchestratorOptions {
  /** 旧 API 新建的规则在任何消费前移交给唯一普通调度器。 */
  migrateAutomations?(): void;
  /** 已移交的员工自动化只允许由统一调度器消费。 */
  isAutomationMigrated?(automationId: string): boolean;
  /** 项目流程的唯一指派入口；仅未配置流程时返回空。 */
  acceptProjectWorkflowAssignment?(input: {
    projectId: string;
    taskId: string;
    employeeId: string;
    executionId: string | null;
    source: string;
    sourceRef: string;
    /** 已有任务的本次自动化指令，由项目流程入口判断是否能接纳。 */
    automationInstruction?: string;
    context?: { permissionMode: 'read-only' | 'auto' | 'auto-review' | 'full-access' };
    /** 异步流程预检结束后，在接纳事务内复核自动化控制状态。 */
    assertCanAccept?: () => void;
  }): Promise<{ workflowRunId: string } | null>;
  /** 历史排队执行接入流程后读取完整流程终态。 */
  readProjectWorkflowRun?(runId: string, execution: { taskId: string; projectId: string }): AutomationExecutionState | undefined;
  readLegacyAcceptance?(scope: string, key: string): AstraIdempotencyRequestRecord | undefined;
  server: FastifyInstance;
  apiToken: string;
  workManagement: WorkManagementCommandApplication;
  workspaceGit: WorkspaceGitCommandApplication;
  workspaceGitOperations: WorkspaceGitCommandRouteOperations;
  employees: DigitalEmployeeRepository;
  automations: DigitalEmployeeAutomationRepository;
  executions: DigitalEmployeeExecutionRepository;
  projectEvents: DigitalEmployeeProjectEventRepository;
  projects: ProjectRepository;
  tasks: TaskRepository;
  taskEvents: TaskEventRepository;
  taskIntegrations: Pick<TaskIntegrationRepository, 'listByTask'>;
  taskWorkspaces: TaskWorkspaceRepository;
  stages: TaskStageRepository;
  taskStageApplication: TaskStageApplication;
  conversations: ConversationRepository;
  conversationSubmissions: ConversationSubmissionRepository;
  /** 读取 Provider 的确认终态，停止请求本身不能释放工作队列。 */
  conversationTurns: ConversationTurnRepository;
  commandRuns: CommandRunRepository;
  conversationCapabilities: ConversationCapabilityQueryApplication;
  taskWorkManagement: TaskWorkManagementController;
  executeTaskConversationIdempotent(project: AstraProjectRecord, task: AstraTaskRecord, body: Record<string, unknown>, idempotencyKey: string): Promise<{ statusCode: number; body: unknown }>;
  readTaskWorkspaceSnapshot(project: AstraProjectRecord, workspace: AstraTaskWorkspaceRecord): Promise<Record<string, unknown>>;
  createTask(input: CreateUserTaskInput, taskId: string, context: { commandId: string; operationIdentity: string; actor: CommandActor }): AstraTaskRecord;
  resolveDefaultManagementStatus(projectId: string): TaskManagementStatus;
  resolveCompletedManagementStatus(projectId: string): TaskManagementStatus;
  isTaskTerminal(task: AstraTaskRecord): boolean;
  appendAuditLog(input: { actorType: string; actorRef?: string; action: string; resourceType: string; resourceId?: string; payload: Record<string, unknown>; createdAt?: string }): void;
  publishRealtimeEvent(type: string, payload: Record<string, unknown>): unknown;
  save(): Promise<void>;
  now?(): Date;
  tickMs?: number;
}

export interface DigitalEmployeeOrchestrator {
  /** 统一自动化按规则筛选领取已有任务，不创建替代任务。 */
  selectEligibleAutomationTask(projectId: string, employeeId: string, taskId?: string, filter?: AutomationActionConfig['taskFilter']): AstraTaskRecord | null;
  /** 普通自动化复用员工工作接纳，返回真实执行关联。 */
  queueAutomatedAssignment(input: {
    projectId: string;
    taskId: string;
    employeeId: string;
    sourceRef: string;
    /** 已有任务使用冻结指令作为本次执行输入。 */
    automationInstruction?: string;
    bypassWorkflow?: boolean;
    permissionMode?: 'read-only' | 'auto' | 'auto-review' | 'full-access';
    /** 每个新接纳分支在写入前调用，原回执重放不受影响。 */
    assertCanAccept: () => void;
  }): Promise<AutomationExecutionReference | null>;
  kick(): void;
  close(): Promise<void>;
}

/**
 * 数字员工执行器只消费耐久工作与游标。每次 tick 有界、同一时刻只运行一个批次；
 * Provider/Git/命令中心写入均走既有 Command ledger，结果未知时禁止自动补发。
 */
export function createDigitalEmployeeOrchestrator(options: DigitalEmployeeOrchestratorOptions): DigitalEmployeeOrchestrator {
  const owner = `digital-employee-orchestrator:${randomUUID()}`;
  const now = options.now ?? (() => new Date());
  const tickMs = Math.max(2_000, Math.min(60_000, options.tickMs ?? DEFAULT_TICK_MS));
  let timer: ReturnType<typeof setTimeout> | null = null;
  let active: Promise<void> | null = null;
  let closed = false;

  const schedule = (delay = tickMs) => {
    if (closed || timer) return;
    timer = setTimeout(() => {
      timer = null;
      void run();
    }, delay);
    timer.unref?.();
  };

  const run = async () => {
    if (closed) return;
    if (active) {
      schedule();
      return;
    }
    active = tick()
      .catch((error) => {
        options.appendAuditLog({
          actorType: 'worker',
          actorRef: owner,
          action: 'digital_employee.orchestrator.tick_failed',
          resourceType: 'digital_employee_orchestrator',
          resourceId: owner,
          payload: { error: serializeError(error) },
          createdAt: now().toISOString(),
        });
      })
      .finally(() => {
        active = null;
        schedule();
      });
    await active;
  };

  async function tick(): Promise<void> {
    options.migrateAutomations?.();
    // 新指派只走 Task Work；这里仅维持已有 staged 协作记录的收口能力。
    for (const candidate of options.executions.listRecoverable(50).filter((execution) => execution.executionMode === 'staged')) {
      if (closed) return;
      const lease = options.executions.claim(candidate.id, owner, new Date(now().getTime() + LEASE_MS).toISOString());
      if (!lease) continue;
      try {
        await processExecution(lease);
      } catch (error) {
        await failExecution(lease, error);
      } finally {
        options.executions.releaseLease(lease.id, owner);
        await options.save();
      }
    }
  }

  async function queueExecution(input: {
    employee: DigitalEmployeeRecord;
    task: AstraTaskRecord;
    automation?: DigitalEmployeeAutomationRecord;
    source: DigitalEmployeeExecutionSource;
    sourceRef: string;
    eventIdentity?: string;
    /** 从本次运行的冻结修订取指令，新建任务已通过需求正文提供。 */
    automationInstruction?: string;
    /** 调研工作不进入项目研发流程。 */
    bypassWorkflow?: boolean;
    /** 自动化权限只能收紧员工和任务的既有授权。 */
    permissionMode?: 'read-only' | 'auto' | 'auto-review' | 'full-access';
    /** 预检期间的暂停或删除必须阻止尚未接纳的工作。 */
    assertCanAccept: () => void;
  }): Promise<AutomationExecutionReference | null> {
    const originalAssert = input.assertCanAccept;
    input.assertCanAccept = () => {
      originalAssert();
      if (!lifecycleAllowsDispatch(options.tasks.getById(input.task.id)?.lifecycle)) throw orchestratorError('ASTRA_TASK_LIFECYCLE_CLOSED', '当前任务不能接纳新工作。', false);
    };
    input.assertCanAccept();
    if (input.employee.entrypoint?.kind !== 'agent' || input.employee.entrypointMigrationState !== 'ready') {
      throw orchestratorError('ASTRA_DIGITAL_EMPLOYEE_AGENT_ENTRYPOINT_REQUIRED', '数字员工必须通过 Agent 会话执行；自动化不会运行旧版入口配置。', false);
    }
    if (!input.bypassWorkflow && options.acceptProjectWorkflowAssignment) {
      const accepted = await options.acceptProjectWorkflowAssignment({
        projectId: input.task.projectId,
        taskId: input.task.id,
        employeeId: input.employee.id,
        executionId: null,
        source: input.source,
        sourceRef: input.sourceRef,
        ...(input.automationInstruction ? { automationInstruction: input.automationInstruction } : {}),
        ...(input.permissionMode ? { context: { permissionMode: input.permissionMode } } : {}),
        assertCanAccept: input.assertCanAccept,
      });
      if (accepted) {
        if (input.automation && input.eventIdentity) options.automations.recordEventReceipt({ automationId: input.automation.id, eventIdentity: input.eventIdentity, executionId: null, createdAt: now().toISOString() });
        await options.save();
        return { kind: 'workflow', id: accepted.workflowRunId, taskId: input.task.id };
      }
    }
    /** 统一自动化沿旧安排的正式接纳回执等待整份原计划，不另建工作。 */
    if (input.source === 'automation' && !input.automation) {
      const planned = await options.taskWorkManagement.claimPlannedAutomationWork({
        taskId: input.task.id,
        employeeId: input.employee.id,
        sourceRef: input.sourceRef,
        automationInstruction: input.automationInstruction,
        permissionMode: input.permissionMode,
        assertCanAccept: input.assertCanAccept,
      });
      if (planned !== undefined) return planned;
    }
    /** 有阶段安排的任务只领取其中的分工，不另建整份任务的重复执行。 */
    if (options.taskWorkManagement.claimPlannedWork(input.task.id, input.employee.id)) {
      if (input.automation && input.eventIdentity) options.automations.recordEventReceipt({ automationId: input.automation.id, eventIdentity: input.eventIdentity, executionId: null, createdAt: now().toISOString() });
      await options.save();
      return null;
    }
    const sourceRef = input.source === 'task_pool' ? input.sourceRef : `${input.employee.id}:${input.sourceRef}`;
    const created = await options.taskWorkManagement.createAutomatedWorkItem({
      taskId: input.task.id,
      employeeId: input.employee.id,
      sourceRef,
      automationInstruction: input.automationInstruction,
      permissionMode: input.permissionMode,
      assertCanAccept: input.assertCanAccept,
    });
    if (input.automation && input.eventIdentity) options.automations.recordEventReceipt({ automationId: input.automation.id, eventIdentity: input.eventIdentity, executionId: null, createdAt: now().toISOString() });
    options.taskEvents.create({
      taskId: input.task.id,
      eventType: 'task.work_item.automation_created',
      title: '自动化已创建数字员工工作项',
      payload: { workItemId: created.item.id, runId: created.run.id, employeeId: input.employee.id, source: input.source, automationId: input.automation?.id ?? null, entrypointKind: 'agent' },
    });
    await options.save();
    return { kind: 'task_work', id: created.run.id, taskId: input.task.id, ...(created.run.conversationId ? { conversationId: created.run.conversationId } : {}) };
  }

  async function processExecution(execution: DigitalEmployeeExecutionRecord): Promise<void> {
    /** 新流程接纳后的历史执行只跟随整个流程，不再监视首个员工会话。 */
    const workflowRunId = execution.deliveryState.projectWorkflowRunId;
    if (typeof workflowRunId === 'string') {
      const state = options.readProjectWorkflowRun?.(workflowRunId, execution);
      if (!state || state.status === 'outcome_unknown') throw orchestratorError('ASTRA_DIGITAL_EMPLOYEE_WORKFLOW_OUTCOME_UNKNOWN', '项目流程的执行结果未知，不能重复指派。', true);
      if (execution.status === 'queued') options.executions.update(execution.id, { status: 'dispatching' });
      if (execution.status === 'queued' || execution.status === 'dispatching') options.executions.update(execution.id, { status: 'running' });
      if (state.status === 'running' || state.status === 'awaiting_review') return;
      if (state.status !== 'completed') throw orchestratorError(state.errorCode ?? 'ASTRA_DIGITAL_EMPLOYEE_WORKFLOW_FAILED', state.errorMessage ?? '项目流程未完成交付。', false);
      if (execution.status !== 'delivery_pending') options.executions.update(execution.id, { status: 'delivery_pending' });
      options.executions.update(execution.id, { status: 'delivered', completedAt: now().toISOString() });
      return;
    }
    if (execution.status === 'queued' || execution.status === 'dispatching') {
      await recoverAcceptedLegacyExecution(execution);
      return;
    }
    if (execution.status === 'running' || execution.status === 'waiting') {
      await monitorConversation(execution);
      return;
    }
    if (execution.status === 'delivery_pending') await processDelivery(execution);
  }

  /** Never call the submission/assignment API for historical staged rows: it can create work if no receipt exists. */
  async function recoverAcceptedLegacyExecution(execution: DigitalEmployeeExecutionRecord): Promise<void> {
    const key = `digital-employee:${execution.id}:attempt:${execution.attempt}`;
    const scope = `task-conversation:${execution.taskId}`;
    const receipt = options.readLegacyAcceptance?.(scope, key);
    function unverified(): never {
      throw orchestratorError('ASTRA_DIGITAL_EMPLOYEE_ACCEPTANCE_NOT_DURABLE', '旧阶段执行没有可核实的原始接纳回执，须人工核对；不会自动重发。', true);
    }
    if (!receipt || receipt.scope !== scope || receipt.idempotencyKey !== key || receipt.httpStatus !== 202 || receipt.status === 'failed' || !receipt.responseJson) unverified();
    let body: unknown;
    try {
      body = JSON.parse(receipt.responseJson);
    } catch {
      return unverified();
    }
    if (
      !isRecord(body) ||
      !isRecord(body.operation) ||
      body.operation.status !== 'accepted' ||
      body.operation.idempotencyKey !== key ||
      !isRecord(body.conversation) ||
      typeof body.conversation.id !== 'string' ||
      !isRecord(body.submission) ||
      typeof body.submission.id !== 'string' ||
      body.submission.conversationId !== body.conversation.id
    )
      unverified();
    const conversation = options.conversations.getById(body.conversation.id);
    const submission = options.conversationSubmissions.getById(body.submission.id);
    if (
      !conversation ||
      conversation.workItemId !== execution.taskId ||
      conversation.projectId !== execution.projectId ||
      (execution.conversationId && execution.conversationId !== conversation.id) ||
      !submission ||
      submission.conversationId !== conversation.id ||
      submission.idempotencyKey !== key
    )
      unverified();
    const attempt = options.stages.getAttemptByConversation(conversation.id);
    if (!attempt || attempt.taskId !== execution.taskId || attempt.stageId !== execution.currentStageId || attempt.workExecutionId !== execution.id || attempt.employeeId !== execution.employeeId || attempt.submissionId !== submission.id)
      unverified();
    if (execution.status === 'queued') options.executions.update(execution.id, { status: 'dispatching' });
    const updated = options.executions.update(execution.id, { status: 'running', conversationId: conversation.id, environmentId: conversation.environmentId, errorCode: null, errorMessage: null });
    publishExecution(updated);
    await monitorConversation(updated);
  }

  async function monitorConversation(execution: DigitalEmployeeExecutionRecord): Promise<void> {
    if (!execution.conversationId) throw orchestratorError('ASTRA_DIGITAL_EMPLOYEE_CONVERSATION_MISSING', '数字员工执行缺少关联会话身份。', true);
    const conversation = options.conversations.getById(execution.conversationId);
    if (!conversation || conversation.workItemId !== execution.taskId || conversation.projectId !== execution.projectId) throw orchestratorError('ASTRA_DIGITAL_EMPLOYEE_CONVERSATION_MISSING', '数字员工关联会话已经不可用。', true);
    if (execution.executionMode === 'staged' && execution.status === 'waiting') {
      const candidateId = typeof execution.deliveryState.candidateDeliverableId === 'string' ? execution.deliveryState.candidateDeliverableId : null;
      const candidate = candidateId ? options.stages.getDeliverable(candidateId) : null;
      if (candidate && candidate.taskId === execution.taskId && candidate.stageId === execution.currentStageId && candidate.status === 'submitted') {
        // 候选交付物已耐久化后，等待态只由用户的交接、返工或最终确认命令推进。
        // 重复监控已完成会话会徒增执行修订，使用户刚打开的确认弹窗立即过期。
        return;
      }
    }
    const submissions = options.conversationSubmissions.listByConversation(conversation.id);
    const turns = options.conversationTurns.listByConversation(conversation.id);
    const originalAttempt = options.stages.getAttemptByConversation(conversation.id);
    const originalKey = `digital-employee:${execution.id}:attempt:${execution.attempt}`;
    const original = originalAttempt?.submissionId ? options.conversationSubmissions.getById(originalAttempt.submissionId) : undefined;
    if (
      !originalAttempt ||
      originalAttempt.taskId !== execution.taskId ||
      originalAttempt.stageId !== execution.currentStageId ||
      originalAttempt.workExecutionId !== execution.id ||
      originalAttempt.employeeId !== execution.employeeId ||
      !original ||
      original.conversationId !== conversation.id ||
      original.idempotencyKey !== originalKey ||
      submissions.some((submission) => submission.id !== original.id) ||
      turns.some((turn) => turn.clientSubmissionId && turn.clientSubmissionId !== original.id)
    ) {
      throw orchestratorError('ASTRA_DIGITAL_EMPLOYEE_ACCEPTANCE_NOT_DURABLE', '旧阶段会话缺少唯一原始提交或存在其他轮次，请核对原交付物。', true);
    }
    const executionState = conversationWorkExecutionState(conversation, [original], turns);
    if (executionState.type === 'cancelled') {
      await failExecution(execution, orchestratorError(executionState.code, executionState.message, false), true);
      return;
    }
    if (executionState.type === 'blocked') throw orchestratorError(executionState.code, executionState.message, false, true);
    if (executionState.type === 'failed') throw orchestratorError(executionState.code, executionState.message, false);
    if (executionState.type === 'outcome_unknown') throw orchestratorError(executionState.code, executionState.message, true);
    if (executionState.type === 'waiting') {
      if (execution.status !== 'waiting') publishExecution(options.executions.update(execution.id, { status: 'waiting' }));
      return;
    }
    if (executionState.type !== 'completed') {
      if (execution.status !== 'running') publishExecution(options.executions.update(execution.id, { status: 'running' }));
      return;
    }
    if (execution.executionMode === 'staged') {
      if (!execution.currentStageId) throw orchestratorError('ASTRA_DIGITAL_EMPLOYEE_STAGE_MISSING', '阶段化工作执行缺少当前阶段身份。', true);
      const attempt = options.stages.getAttemptByConversation(conversation.id);
      if (!attempt || attempt.stageId !== execution.currentStageId || attempt.workExecutionId !== execution.id) {
        throw orchestratorError('ASTRA_DIGITAL_EMPLOYEE_STAGE_ATTEMPT_NOT_DURABLE', '已完成会话不属于当前阶段尝试。', true);
      }
      const workflow = await options.taskStageApplication.captureLatestConversationOutput(execution.taskId, execution.currentStageId, {
        operationIdentity: `digital-employee-final-output:${execution.id}:${execution.currentStageId}:${attempt.attemptNumber}`,
      });
      const stage = workflow.stages.find((candidate) => candidate.id === execution.currentStageId);
      const deliverable = stage?.deliverables.filter((candidate) => candidate.attemptId === attempt.id).sort((left, right) => right.version - left.version)[0];
      if (!deliverable || deliverable.status !== 'submitted') throw orchestratorError('ASTRA_DIGITAL_EMPLOYEE_DELIVERABLE_NOT_DURABLE', '数字员工最终回复未能固化为待确认交付物。', true);
      const waiting = options.executions.update(execution.id, {
        status: 'waiting',
        completedAt: now().toISOString(),
        deliveryState: {
          candidateDeliverableId: deliverable.id,
          candidateDeliverableVersion: deliverable.version,
          candidateStageId: deliverable.stageId,
          candidateContentSha256: deliverable.contentSha256,
        },
      });
      options.taskEvents.create({
        taskId: execution.taskId,
        eventType: 'task.digital_employee.stage_output_ready',
        title: '数字员工阶段方案已生成，等待确认',
        payload: { executionId: execution.id, stageId: deliverable.stageId, attemptId: attempt.id, deliverableId: deliverable.id, version: deliverable.version },
      });
      publishExecution(waiting);
      return;
    }
    throw orchestratorError('ASTRA_DIGITAL_EMPLOYEE_ACCEPTANCE_NOT_DURABLE', '旧执行类型没有可核实的阶段交付事实。', true);
  }

  /** Historical grants cannot initiate or repeat Git, deployment or task completion. */
  async function processDelivery(execution: DigitalEmployeeExecutionRecord): Promise<void> {
    if (execution.deliveryStage === 'done' || execution.deliveryStage === 'complete') {
      await markDelivered(execution, '历史执行交付阶段已收口；任务生命周期仍由用户确认。');
      return;
    }
    if (execution.deliveryStage === 'deploy') {
      const runId = typeof execution.deliveryState.deployRunId === 'string' ? execution.deliveryState.deployRunId : null;
      const round = typeof execution.deliveryState.deployRunRound === 'number' ? Math.max(0, Math.trunc(execution.deliveryState.deployRunRound)) : 0;
      const expected = stableIdentity('command_run_employee', `${execution.id}\0deploy\0${execution.attempt}\0${round}`);
      const run = runId === expected ? options.commandRuns.getById(runId) : undefined;
      if (run && run.projectId === execution.projectId && run.commandId === execution.employeeSnapshot.deployCommandId) {
        if (['starting', 'running', 'stopping'].includes(run.status)) return;
        if (run.status === 'succeeded') {
          await markDelivered(execution, '原部署命令已有明确成功回执；不会自动完成任务。');
          return;
        }
      }
    }
    throw orchestratorError('ASTRA_DIGITAL_EMPLOYEE_DELIVERY_OUTCOME_UNKNOWN', '历史交付动作没有完整、可核实的原回执，请人工核对 Git 或部署现场；Astra 不会自动执行或重发。', true);
  }

  async function markDelivered(execution: DigitalEmployeeExecutionRecord, message: string): Promise<void> {
    const updated = options.executions.update(execution.id, { status: 'delivered', deliveryStage: 'done', completedAt: now().toISOString(), errorCode: null, errorMessage: null });
    options.taskEvents.create({
      taskId: execution.taskId,
      eventType: 'task.digital_employee.delivered',
      title: '数字员工工作执行已完成',
      payload: { executionId: execution.id, employeeId: execution.employeeId, message, deliveryState: updated.deliveryState },
    });
    options.appendAuditLog({
      actorType: 'worker',
      actorRef: execution.employeeId,
      action: 'digital_employee.execution.delivered',
      resourceType: 'digital_employee_execution',
      resourceId: execution.id,
      payload: { projectId: execution.projectId, taskId: execution.taskId, message, deliveryState: updated.deliveryState },
      createdAt: now().toISOString(),
    });
    publishExecution(updated);
    await options.save();
  }

  /** 将已确认取消、执行失败、结果未知和 Provider 阻塞分别落为准确终态。 */
  async function failExecution(execution: DigitalEmployeeExecutionRecord, error: unknown, cancelled = false): Promise<void> {
    const failure = normalizeOrchestratorError(error);
    const status = failure.recoveryRequired || failure.blocked ? 'blocked' : cancelled ? 'cancelled' : 'failed';
    const current = options.executions.getById(execution.id);
    if (!current || current.status === 'delivered' || current.status === 'cancelled') return;
    const retryUnsafe = retryWouldDuplicateUnknownWork(failure.code);
    const deliveryState = retryUnsafe ? { ...current.deliveryState, retryUnsafe: true } : current.deliveryState;
    if (current.executionMode === 'staged' && current.conversationId) {
      const attempt = options.stages.getAttemptByConversation(current.conversationId);
      if (
        attempt &&
        attempt.workExecutionId === current.id &&
        attempt.taskId === current.taskId &&
        attempt.stageId === current.currentStageId &&
        attempt.employeeId === current.employeeId &&
        (attempt.status === 'starting' || attempt.status === 'active')
      ) {
        options.stages.failAttempt(attempt.id, { outcomeUnknown: failure.recoveryRequired, error: { code: failure.code, message: failure.message } });
      }
    }
    const updated = options.executions.update(execution.id, { status, deliveryState, errorCode: failure.code, errorMessage: failure.message, completedAt: now().toISOString() });
    options.taskEvents.create({
      taskId: execution.taskId,
      eventType: status === 'cancelled' ? 'task.digital_employee.cancelled' : 'task.digital_employee.failed',
      title: status === 'blocked' ? '数字员工执行已阻塞' : status === 'cancelled' ? '数字员工执行已取消' : '数字员工执行失败',
      payload: { executionId: execution.id, employeeId: execution.employeeId, code: failure.code, message: failure.message, recoveryRequired: failure.recoveryRequired, retryUnsafe },
    });
    options.appendAuditLog({
      actorType: 'worker',
      actorRef: execution.employeeId,
      action: status === 'blocked' ? 'digital_employee.execution.blocked' : status === 'cancelled' ? 'digital_employee.execution.cancelled' : 'digital_employee.execution.failed',
      resourceType: 'digital_employee_execution',
      resourceId: execution.id,
      payload: { projectId: execution.projectId, taskId: execution.taskId, code: failure.code, message: failure.message, recoveryRequired: failure.recoveryRequired, retryUnsafe },
      createdAt: now().toISOString(),
    });
    publishExecution(updated);
    await options.save();
  }

  function selectEligibleTask(employee: DigitalEmployeeRecord, filter: AutomationActionConfig['taskFilter']): AstraTaskRecord | null {
    return (
      options.tasks
        .listByProject(employee.projectId)
        .find(
          (task) =>
            taskMatchesAutomation(task, employee, filter) &&
            !options.taskWorkManagement.hasExistingTaskWork(task.id) &&
            !options.executions.listByTask(task.id).some((execution) => ['queued', 'dispatching', 'running', 'waiting', 'delivery_pending'].includes(execution.status)),
        ) ?? null
    );
  }

  function taskMatchesAutomation(task: AstraTaskRecord, employee: DigitalEmployeeRecord, filter: AutomationActionConfig['taskFilter']): boolean {
    if (task.projectId !== employee.projectId || !lifecycleAllowsDispatch(task.lifecycle)) return false;
    if (!filter) return true;
    if (filter.managementStatuses?.length) return false;
    if (filter.lifecycleStates?.length && !filter.lifecycleStates.includes(task.lifecycle!.state)) return false;
    if (filter.taskTypes.length > 0 && !filter.taskTypes.includes(task.taskType)) return false;
    if (filter.requiredTags.length > 0 && filter.requiredTags.some((tag) => !task.tags.includes(tag))) return false;
    return true;
  }

  function publishExecution(execution: DigitalEmployeeExecutionRecord): void {
    options.publishRealtimeEvent('digital_employee.execution.changed', {
      projectId: execution.projectId,
      taskId: execution.taskId,
      executionId: execution.id,
      employeeId: execution.employeeId,
      status: execution.status,
      deliveryStage: execution.deliveryStage,
      updatedAt: execution.updatedAt,
    });
  }

  schedule(2_000);
  return {
    selectEligibleAutomationTask: (projectId, employeeId, taskId, filter) => {
      /** 员工身份只用于指派，领取条件来自本次自动化规则。 */
      const employee = options.employees.ensureProjectEmployee(projectId, employeeId);
      if (!employee.enabled) throw orchestratorError('ASTRA_DIGITAL_EMPLOYEE_DISABLED', '自动化选择的员工未启用。', false);
      /** 指定任务与事件任务同样遵守规则筛选条件。 */
      const task = taskId ? options.tasks.getById(taskId) : selectEligibleTask(employee, filter);
      return task && taskMatchesAutomation(task, employee, filter) ? task : null;
    },
    queueAutomatedAssignment: async (input) => {
      const task = options.tasks.getById(input.taskId);
      if (!task || task.projectId !== input.projectId) throw orchestratorError('ASTRA_DIGITAL_EMPLOYEE_TASK_UNAVAILABLE', '自动化目标任务已不可用。', false);
      const employee = options.employees.ensureProjectEmployee(input.projectId, input.employeeId);
      if (!employee.enabled) throw orchestratorError('ASTRA_DIGITAL_EMPLOYEE_DISABLED', '自动化选择的员工未启用。', false);
      return queueExecution({
        employee,
        task,
        source: 'automation',
        sourceRef: input.sourceRef,
        automationInstruction: input.automationInstruction,
        bypassWorkflow: input.bypassWorkflow,
        permissionMode: input.permissionMode,
        assertCanAccept: input.assertCanAccept,
      });
    },
    kick: () => {
      if (timer) clearTimeout(timer);
      timer = null;
      schedule(0);
    },
    close: async () => {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = null;
      await active;
    },
  };
}

function stableIdentity(prefix: string, seed: string): string {
  return `${prefix}_${createHash('sha256').update(seed).digest('hex').slice(0, 32)}`;
}

interface OrchestratorFailure extends Error {
  code: string;
  recoveryRequired: boolean;
  blocked: boolean;
}

/** 构造可区分结果未知与外部服务阻塞的编排错误。 */
function orchestratorError(code: string, message: string, recoveryRequired: boolean, blocked = false): OrchestratorFailure {
  return Object.assign(new Error(message), { code, recoveryRequired, blocked });
}

/** 统一数字员工异常，同时保留 Provider 阻塞而非执行失败的语义。 */
function normalizeOrchestratorError(error: unknown): { code: string; message: string; recoveryRequired: boolean; blocked: boolean } {
  if (error instanceof Error) {
    const candidate = error as Error & { code?: unknown; recoveryRequired?: unknown; blocked?: unknown };
    const code = typeof candidate.code === 'string' ? candidate.code : 'ASTRA_DIGITAL_EMPLOYEE_EXECUTION_FAILED';
    const outcomeUnknown = code.includes('OUTCOME_UNKNOWN') || candidate.recoveryRequired === true;
    return { code, message: error.message || '数字员工执行失败。', recoveryRequired: outcomeUnknown, blocked: candidate.blocked === true };
  }
  return { code: 'ASTRA_DIGITAL_EMPLOYEE_EXECUTION_FAILED', message: '数字员工执行失败。', recoveryRequired: false, blocked: false };
}

function retryWouldDuplicateUnknownWork(code: string): boolean {
  return (
    code.includes('OUTCOME_UNKNOWN') ||
    code.includes('ACCEPTANCE_NOT_DURABLE') ||
    code === 'ASTRA_DIGITAL_EMPLOYEE_CONVERSATION_MISSING' ||
    code === 'ASTRA_DIGITAL_EMPLOYEE_MERGE_EVIDENCE_MISSING' ||
    code === 'ASTRA_DIGITAL_EMPLOYEE_DEPLOY_RUN_MISSING'
  );
}

function serializeError(error: unknown): Record<string, unknown> {
  const normalized = normalizeOrchestratorError(error);
  return normalized;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
