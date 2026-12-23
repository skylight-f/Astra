import { digitalTeamWorkflowSchemaGeneration, validateDigitalTeamWorkflowDefinition, type DigitalTeamEdge, type DigitalTeamNode, type DigitalTeamWorkflowDefinition, type DigitalTeamWorkflowTemplateRecord } from './digitalTeamWorkflow.js';
import type { WorkflowBinding, WorkflowInvokeNode } from './workflowPrimitives.js';

/** 老板一期只接受业务分工，不接受模型提供的授权、工具、运行参数或项目外任务。 */
export interface DigitalDispatchWork {
  id: string;
  title: string;
  templateId: string;
  templateRevision: number;
  dependsOn: string[];
  deliverable: string;
}

export interface DigitalDispatchDraft {
  projectId: string;
  goal: string;
  acceptance: string;
  work: DigitalDispatchWork[];
}

/** 保留稳定节点身份，便于已有运行投影和图谱准确连接。 */
export const digitalDispatchJoinNodeId = 'dispatch_join';
export const digitalDispatchAcceptanceNodeId = 'dispatch_acceptance';
export const digitalDispatchMaximumWorkItems = 16;
const maximumFrozenNodes = 512;

export class DigitalDispatchPlanError extends Error {
  readonly code = 'ASTRA_DIGITAL_DISPATCH_PLAN_INVALID';
}

function invalid(message: string): never {
  throw new DigitalDispatchPlanError(message);
}

function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !keys.every((key) => Object.hasOwn(value, key)) || Object.keys(value).some((key) => !keys.includes(key))) {
    return invalid('分工草案字段不完整，或包含未授权的额外配置。');
  }
  return value as Record<string, unknown>;
}

function requiredText(value: unknown, max: number, label: string): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.trim().length > max ||
    Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return (code < 32 && ![9, 10, 13].includes(code)) || code === 127;
    })
  )
    return invalid(`${label}不能为空或超过长度限制。`);
  return value.trim();
}
function identity(value: unknown, label: string): string {
  const id = requiredText(value, 256, label);
  if (Array.from(id).some((character) => character.charCodeAt(0) < 33)) invalid(`${label}不是有效身份。`);
  return id;
}
function workId(value: unknown): string {
  const id = requiredText(value, 64, '分工编号');
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/u.test(id) || id.startsWith('dispatch_') || ['constructor', 'prototype', '__proto__'].includes(id)) invalid('分工编号只能使用字母、数字、下划线和连字符，不能与总流程系统节点重名。');
  return id;
}

/** 拓扑排序既验证依赖关系，也为画布生成稳定层次。 */
function dispatchOrder(work: readonly DigitalDispatchWork[]): { ordered: DigitalDispatchWork[]; levelById: Map<string, number> } {
  const byId = new Map(work.map((item) => [item.id, item]));
  if (byId.size !== work.length) invalid('分工编号不能重复。');
  const remaining = new Set(byId.keys());
  const levelById = new Map<string, number>();
  const ordered: DigitalDispatchWork[] = [];
  for (const item of work) {
    if (item.dependsOn.includes(item.id) || new Set(item.dependsOn).size !== item.dependsOn.length || item.dependsOn.some((id) => !byId.has(id))) invalid('分工引用了自身、重复或不存在的依赖。');
  }
  while (remaining.size) {
    const ready = work.filter((item) => remaining.has(item.id) && item.dependsOn.every((id) => levelById.has(id)));
    if (!ready.length) invalid('分工依赖不能形成循环。');
    for (const item of ready) {
      levelById.set(item.id, item.dependsOn.length ? 1 + Math.max(...item.dependsOn.map((id) => levelById.get(id)!)) : 0);
      ordered.push(item);
      remaining.delete(item.id);
    }
  }
  return { ordered, levelById };
}

/** 不信任模型返回的 JSON，通过封闭字段和结构校验生成独立草案。 */
export function parseDigitalDispatchDraft(value: unknown): DigitalDispatchDraft {
  const input = record(value, ['projectId', 'goal', 'acceptance', 'work']);
  if (!Array.isArray(input.work) || !input.work.length || input.work.length > digitalDispatchMaximumWorkItems) invalid(`请填写 1 到 ${digitalDispatchMaximumWorkItems} 项分工。`);
  const draft: DigitalDispatchDraft = {
    projectId: identity(input.projectId, '项目'),
    goal: requiredText(input.goal, 4000, '总体目标'),
    acceptance: requiredText(input.acceptance, 4000, '总体验收标准'),
    work: input.work.map((candidate) => {
      const item = record(candidate, ['id', 'title', 'templateId', 'templateRevision', 'dependsOn', 'deliverable']);
      if (typeof item.templateRevision !== 'number' || !Number.isSafeInteger(item.templateRevision) || item.templateRevision < 1) invalid('分工必须引用真实的团队模板修订。');
      if (!Array.isArray(item.dependsOn) || item.dependsOn.length >= digitalDispatchMaximumWorkItems) invalid('分工依赖需要使用有限的分工编号列表。');
      return {
        id: workId(item.id),
        title: requiredText(item.title, 160, '分工标题'),
        templateId: identity(item.templateId, '团队模板'),
        templateRevision: item.templateRevision,
        dependsOn: item.dependsOn.map(workId),
        deliverable: requiredText(item.deliverable, 2000, '交付要求'),
      };
    }),
  };
  dispatchOrder(draft.work);
  return draft;
}

function templateCatalog(templates: readonly DigitalTeamWorkflowTemplateRecord[]): Map<string, DigitalTeamWorkflowTemplateRecord> {
  const catalog = new Map<string, DigitalTeamWorkflowTemplateRecord>();
  for (const template of templates) {
    if (catalog.has(template.id)) invalid('团队模板目录存在重复身份。');
    catalog.set(template.id, template);
  }
  return catalog;
}

/** 只接受已保存、当前项目可用、完全只读的团队，递归检查任何子流程。 */
function verifyTemplate(projectId: string, templateId: string, revision: number, catalog: ReadonlyMap<string, DigitalTeamWorkflowTemplateRecord>, ancestors: readonly string[], budget: { nodes: number }): void {
  const template = catalog.get(templateId);
  if (!template || !template.ready || template.revision !== revision || (template.projectId !== null && template.projectId !== projectId)) invalid('团队不存在、不可用、不属于当前项目或模板修订已改变，请重新选择。');
  if (ancestors.includes(templateId) || ancestors.length >= 4) invalid('团队的子流程不能循环引用，且不能超过支持的嵌套深度。');
  const definition = template.definition;
  if (definition.schemaGeneration !== digitalTeamWorkflowSchemaGeneration || validateDigitalTeamWorkflowDefinition(definition).length) invalid('团队模板尚未通过当前流程校验。');
  if (definition.projectMemoryPolicy?.autoApplyStableExperience || definition.repairEmployeeId || (definition.maxRepairRounds ?? 0) > 0) invalid('一期调度不允许自动修复或自动应用项目经验，请选择明确的只读团队。');
  budget.nodes += definition.nodes.length;
  if (budget.nodes > maximumFrozenNodes) invalid('本次调度的团队及子流程超过配置节点限制。');
  for (const node of definition.nodes) {
    if (node.type === 'employee') {
      if (node.data.executionMode !== 'read_only' || node.data.startStatusId || node.data.completionStatusId || node.data.triggerStatusId || node.data.settings?.delegation)
        invalid('一期只支持只读员工分工，不允许代码变更、模型再次委派或模板改变任务状态。');
      continue;
    }
    if (node.type === 'invoke') {
      if (node.data.capability.kind === 'tool') invalid('一期老板调度不允许工具原语调用，请选择只读团队。');
      if (node.data.capability.kind === 'workflow') verifyTemplate(projectId, node.data.capability.templateId, node.data.capability.templateRevision, catalog, [...ancestors, templateId], budget);
      continue;
    }
    // 人工等待由既有运行权限处理，定时等待是明确流程事实，外部事件入口不纳入一期。
    if (node.type === 'await' && node.data.mode === 'event') invalid('一期不接入外部事件驱动的团队。');
    if (!['await', 'route', 'join'].includes(node.type)) invalid('团队包含不支持的执行节点。');
  }
}

/** 供 UI 和模型候选目录过滤同一份安全团队契约；服务端执行前仍必须重编译。 */
export function digitalDispatchTemplateEligible(projectId: string, template: DigitalTeamWorkflowTemplateRecord, templates: readonly DigitalTeamWorkflowTemplateRecord[]): boolean {
  try {
    verifyTemplate(projectId, template.id, template.revision, templateCatalog(templates), [], { nodes: 3 });
    return true;
  } catch {
    return false;
  }
}

const literal = (value: string): WorkflowBinding => ({ source: 'literal', value });
const upstream = (nodeId: string): WorkflowBinding => ({ source: 'node', nodeId, path: '' });

/** 编译现有 LangGraph 工作流。根图冻结模板引用；子图实际修订、角色和权限由运行内核冻结。 */
export function compileDigitalDispatchPlan(value: unknown, templates: readonly DigitalTeamWorkflowTemplateRecord[]): DigitalTeamWorkflowDefinition {
  const draft = parseDigitalDispatchDraft(value);
  const catalog = templateCatalog(templates);
  const budget = { nodes: draft.work.length + 2 };
  for (const item of draft.work) verifyTemplate(draft.projectId, item.templateId, item.templateRevision, catalog, [], budget);
  const { ordered, levelById } = dispatchOrder(draft.work);
  const rows = new Map<number, number>();
  const nodes: DigitalTeamNode[] = ordered.map((item): WorkflowInvokeNode => {
    const level = levelById.get(item.id)!;
    const row = rows.get(level) ?? 0;
    rows.set(level, row + 1);
    return {
      id: item.id,
      type: 'invoke',
      position: { x: level * 320, y: row * 180 },
      data: {
        title: item.title,
        capability: { kind: 'workflow', templateId: item.templateId, templateRevision: item.templateRevision },
        inputs: {
          goal: literal(draft.goal),
          acceptance: literal(draft.acceptance),
          workTitle: literal(item.title),
          expectedDeliverable: literal(item.deliverable),
          description: literal(`本分工：${item.title}\n交付要求：${item.deliverable}`),
          ...Object.fromEntries(item.dependsOn.map((id) => [`upstream_${id}`, upstream(id)])),
        },
      },
    };
  });
  const lastLevel = Math.max(...levelById.values());
  nodes.push(
    { id: digitalDispatchJoinNodeId, type: 'join', position: { x: (lastLevel + 1) * 320, y: 0 }, data: { title: '汇总各团队成果' } },
    {
      id: digitalDispatchAcceptanceNodeId,
      type: 'await',
      position: { x: (lastLevel + 2) * 320, y: 0 },
      data: {
        title: '总体验收',
        mode: 'human',
        actorIds: ['initiator'],
        timeoutMs: 7 * 86_400_000,
        onTimeout: 'fail',
        inputs: { goal: literal(draft.goal), acceptance: literal(draft.acceptance), results: upstream(digitalDispatchJoinNodeId) },
        // 既有等待回应的通用语义并不等同于批准；必须以实际肯定的验收值才允许完成。
        outputSchema: { type: 'object', required: ['approved'], properties: { approved: { type: 'boolean', enum: [true] }, reason: { type: 'string' } } },
      },
    },
  );
  const edges: DigitalTeamEdge[] = [];
  /** 不拼接用户提供的身份作为边 ID，避免相同字符串组合产生碰撞。 */
  const connect = (source: string, target: string): void => {
    edges.push({ id: `dispatch_edge_${edges.length + 1}`, source, target });
  };
  for (const item of ordered) {
    for (const dependency of item.dependsOn) connect(dependency, item.id);
    // 汇总每一份真实分工，而不只是末端团队，保留独立审查全部产物的入口。
    connect(item.id, digitalDispatchJoinNodeId);
  }
  connect(digitalDispatchJoinNodeId, digitalDispatchAcceptanceNodeId);
  const definition: DigitalTeamWorkflowDefinition = {
    engine: 'langgraph',
    schemaGeneration: digitalTeamWorkflowSchemaGeneration,
    nodes,
    edges,
    viewport: { x: 0, y: 0, zoom: 1 },
    maxRepairRounds: 0,
  };
  if (validateDigitalTeamWorkflowDefinition(definition).length) invalid('生成的总流程未通过正式工作流校验。');
  return definition;
}

/** 总任务事实使用已校验业务草案；权限只能来自调用方强制的只读运行入口。 */
export function digitalDispatchTaskFacts(value: unknown): Record<string, unknown> {
  const draft = parseDigitalDispatchDraft(value);
  return { source: 'digital_dispatch', goal: draft.goal, acceptance: draft.acceptance, dispatchPlan: draft, allowCodeChanges: false, allowTests: false, allowGitCommit: false };
}

/** 自然语言入口仅提出选择建议，不创建任务、不执行模型返回的权限和控制参数。 */
export interface DigitalDispatchTriageInput {
  text: string;
  modelId: string;
}

export interface DigitalDispatchTriageCandidate {
  /** 正式父任务所属项目，用于在进入模型目录前再次核对范围。 */
  projectId: string;
  taskId: string;
  /** 读取候选时的真实任务修订，不由模型生成。 */
  expectedTaskUpdatedAt: string;
  title: string;
  goal: string;
  acceptance: string;
  status: string;
}

/** 固定的传输字段；非既有任务建议的身份和版本必须为空。 */
export interface DigitalDispatchTriageDecision {
  kind: 'new' | 'existing' | 'ambiguous';
  reason: string;
  taskId: string | null;
  expectedTaskUpdatedAt: string | null;
  goal: string | null;
  acceptance: string | null;
}

/** 仅在用户选择并确认后由已有 project scope Command Envelope 提交。 */
export interface DigitalDispatchAppendInput {
  taskId: string;
  expectedTaskUpdatedAt: string;
  text: string;
}

/** 增量指令记录与第一次批准的冻结计划分离；命令身份负责幂等，而非修改既有运行。 */
export interface DigitalDispatchSupplement {
  id: string;
  taskId: string;
  text: string;
  createdAt: string;
  actorId: string;
  taskUpdatedAt: string;
}

export const digitalDispatchMaximumTriageCandidates = 32;
const triageCandidateStatuses = new Set(['draft', 'ready', 'running', 'paused', 'waiting_confirmation', 'completed', 'failed', 'cancelled', 'blocked']);
const historicalTriageCandidateStatuses = new Set(['completed', 'failed', 'cancelled']);

export class DigitalDispatchTriageError extends Error {
  readonly code = 'ASTRA_DIGITAL_DISPATCH_TRIAGE_INVALID';
}

function invalidTriage(message: string): never {
  throw new DigitalDispatchTriageError(message);
}

/** 复用严格业务字段验证，但自然语言入口返回明确的输入错误，不混用编排错误。 */
function triageRecord(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length || !keys.every((key) => Object.hasOwn(value, key))) invalidTriage('指令或模型建议含有不受支持的字段，请人工确认。');
  return value as Record<string, unknown>;
}
function triageText(value: unknown, max: number, label: string): string {
  try {
    return requiredText(value, max, label);
  } catch {
    return invalidTriage(`${label}不能为空或超出长度限制。`);
  }
}
function triageIdentity(value: unknown, label: string): string {
  try {
    return identity(value, label);
  } catch {
    return invalidTriage(`${label}无效。`);
  }
}
function nullableTriageText(value: unknown, max: number, label: string): string | null {
  return value === null ? null : triageText(value, max, label);
}

/** 保留数据库返回的准确值，不将任务版号转换、截断或由模型重写。 */
function taskRevision(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(value)) return invalidTriage('目标版本不可核验，请重新读取。');
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== (value.includes('.') ? value : value.replace(/Z$/u, '.000Z'))) return invalidTriage('目标版本不可核验，请重新读取。');
  return value;
}

/** 提供有限真实候选给模型。即使上层目录包含错误记录，也不能泄露其他项目或让重复身份被自动选中。 */
export function prepareDigitalDispatchTriageCandidates(projectId: string, candidates: readonly DigitalDispatchTriageCandidate[]): DigitalDispatchTriageCandidate[] {
  const scopedProjectId = triageIdentity(projectId, '项目');
  const byId = new Map<string, DigitalDispatchTriageCandidate>();
  const duplicated = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue;
    try {
      const id = triageIdentity(candidate.taskId, '父任务');
      // 相同身份的任何重复记录存在版本或项目歧义，全部排除而不是选择较早/较晚的那一项。
      if (byId.has(id) || duplicated.has(id)) {
        byId.delete(id);
        duplicated.add(id);
        continue;
      }
      // 先登记身份，再核对其事实，使同一身份的无效记录与有效记录即使顺序颠倒也不会混用。
      byId.set(id, candidate);
    } catch {
      continue;
    }
  }
  const result: DigitalDispatchTriageCandidate[] = [];
  for (const [taskId, candidate] of byId) {
    try {
      if (candidate.projectId !== scopedProjectId || candidate.taskId !== taskId || !triageCandidateStatuses.has(candidate.status)) continue;
      const verified = {
        projectId: scopedProjectId,
        taskId,
        expectedTaskUpdatedAt: taskRevision(candidate.expectedTaskUpdatedAt),
        title: triageText(candidate.title, 240, '任务标题'),
        goal: triageText(candidate.goal, 4000, '原目标'),
        acceptance: triageText(candidate.acceptance, 4000, '原验收标准'),
        status: candidate.status,
      };
      result.push(verified);
      if (result.length === digitalDispatchMaximumTriageCandidates) break;
    } catch {
      // 记录的身份、版本或业务事实缺失，要求用户自行核对，不把不可靠候选交给模型。
    }
  }
  return result;
}

export function parseDigitalDispatchTriageInput(value: unknown): DigitalDispatchTriageInput {
  const input = triageRecord(value, ['text', 'modelId']);
  return { text: triageText(input.text, 4000, '指令'), modelId: triageText(input.modelId, 512, '模型') };
}

/** 模型只能提供业务方向和自然语言理由；任务版本必须绑定实际提供给模型的候选快照。 */
export function parseDigitalDispatchTriageDecision(value: unknown, context: { projectId: string; candidates: readonly DigitalDispatchTriageCandidate[] }): DigitalDispatchTriageDecision {
  let decoded = value;
  if (typeof value === 'string') {
    if (value.length > 16_384) return invalidTriage('模型建议超过长度限制，请手动选择。');
    try {
      const text = value.trim();
      const fenced = /^\x60\x60\x60(?:json)?\s*([\s\S]*?)\s*\x60\x60\x60$/iu.exec(text);
      decoded = JSON.parse(fenced?.[1] ?? text);
    } catch {
      return invalidTriage('模型未提供可校验的建议，请手动选择。');
    }
  }
  const input = triageRecord(decoded, ['kind', 'reason', 'taskId', 'goal', 'acceptance']);
  if (input.kind !== 'new' && input.kind !== 'existing' && input.kind !== 'ambiguous') invalidTriage('模型建议类型无效，请手动选择。');
  const modelReason = triageText(input.reason, 600, '选择理由');
  const goal = nullableTriageText(input.goal, 4000, '新目标');
  const acceptance = nullableTriageText(input.acceptance, 4000, '新验收标准');
  const candidates = prepareDigitalDispatchTriageCandidates(context.projectId, context.candidates);
  const ambiguous = (reason: string): DigitalDispatchTriageDecision => ({ kind: 'ambiguous', reason, taskId: null, expectedTaskUpdatedAt: null, goal: null, acceptance: null });

  if (input.kind === 'existing') {
    if (goal !== null || acceptance !== null) return ambiguous('模型建议补充已有目标，但同时提供了新的目标或验收标准。请手动选择，不会修改既有计划。');
    const match = typeof input.taskId === 'string' ? candidates.find((candidate) => candidate.taskId === input.taskId) : undefined;
    if (!match) return ambiguous('模型建议的目标不存在、已失效或版本无法核验，请从当前项目的真实目标中手动选择。');
    const historical = historicalTriageCandidateStatuses.has(match.status) ? '；历史目标仅可追加记录，不会重新运行或变更既有计划' : '';
    return {
      kind: 'existing',
      reason: `模型建议：${modelReason}\n已核验候选：${match.title}（${match.status}）${historical}。仍需人工确认。`,
      taskId: match.taskId,
      expectedTaskUpdatedAt: match.expectedTaskUpdatedAt,
      goal,
      acceptance,
    };
  }
  if (input.kind === 'new' && input.taskId === null && goal !== null && acceptance !== null) return { kind: 'new', reason: `模型建议：${modelReason}。仍需人工确认。`, taskId: null, expectedTaskUpdatedAt: null, goal, acceptance };
  if (input.kind === 'new') return ambiguous('模型的新增建议包含既有任务身份或缺少可核验的目标及验收要求，请手动补齐后确认。');
  return ambiguous(`模型无法明确识别唯一目标：${modelReason}。请选择新增或当前项目已有目标。`);
}

/** 限定追加命令只含文本及准确任务版本，拒绝试图修改冻结的计划、权限或执行状态。 */
export function parseDigitalDispatchAppendInput(value: unknown): DigitalDispatchAppendInput {
  const input = triageRecord(value, ['taskId', 'expectedTaskUpdatedAt', 'text']);
  return { taskId: triageIdentity(input.taskId, '父任务'), expectedTaskUpdatedAt: taskRevision(input.expectedTaskUpdatedAt), text: triageText(input.text, 4000, '补充指令') };
}
