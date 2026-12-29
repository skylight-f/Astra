import type { AstraTaskRecord, EvolutionProposalRecord } from '@astra/storage';

type ProposalContent = Pick<EvolutionProposalRecord, 'summary' | 'rationale' | 'recommendation' | 'evidence'>;

export type EvolutionTaskReference = Pick<AstraTaskRecord, 'id' | 'taskCode' | 'title' | 'projectId'>;

export type EvolutionTaskInput = {
  proposalId: string;
  projectId: string;
  title: string;
  description: string;
  priority: 'p1' | 'p2' | 'p3';
} & ({ taskType: 'defect'; defectCurrentState: string; defectExpectedOutcome: string; defectReproductionSteps: string } | { taskType: 'optimization'; optimizationCurrentState: string; optimizationExpectedOutcome: string });

/** 只把采集器能确认的接口模板或操作码带进标题和开发草稿，不转发任意错误正文。 */
export function evolutionErrorSignal(sample: unknown) {
  if (typeof sample !== 'string') return null;
  const http = /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS) (\/api\/[\w/:.*-]+) -> HTTP (5\d\d)$/u.exec(sample);
  if (http) {
    const operation = `${http[1]} ${http[2]}`;
    return { operation, label: `${operation} 返回 HTTP ${http[3]}`, http: true };
  }
  const ui = /^([A-Z][A-Z0-9_]{1,63}|unknown): ((?:(?:GET|POST|PUT|PATCH|DELETE|HEAD) )?\/api\/[a-z][a-z-]{0,39}|[a-zA-Z][\w.-]{0,63})$/u.exec(sample);
  if (!ui) return null;
  const label = [ui[2], ui[1]].filter((value) => value !== 'unknown').join(' · ');
  return label ? { operation: label, label, http: false } : null;
}

function primaryEvidence(proposal: ProposalContent): Record<string, unknown> {
  const item = proposal.evidence[0];
  return item && typeof item === 'object' && !Array.isArray(item) ? (item as Record<string, unknown>) : {};
}

/** 供人阅读的时间保留时区，原始时间戳仍在提案证据中。 */
export function formatEvolutionTimes(text: string): string {
  return text.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/gu, (value) => {
    const time = new Date(value);
    return Number.isFinite(time.getTime()) ? time.toLocaleString('zh-CN', { timeZoneName: 'short' }) : value;
  });
}

function defectContent(proposal: ProposalContent) {
  const evidence = primaryEvidence(proposal);
  const signal = evolutionErrorSignal(evidence.sampleMessage);
  const fingerprint = typeof evidence.fingerprint === 'string' && /^[a-f0-9]{12,}$/iu.test(evidence.fingerprint) ? evidence.fingerprint.slice(0, 12) : '';
  const missingUiContext = !signal && (evidence.name === 'ui.error' || evidence.sampleMessage === 'unknown: unknown');
  const current = [signal && !proposal.summary.includes(signal.label) ? signal.label : '', formatEvolutionTimes(proposal.summary), proposal.rationale].filter(Boolean).join('\n');
  const expected = missingUiContext
    ? '可根据操作入口和稳定错误码区分界面异常，采集内容不包含用户输入、完整网址或凭据。'
    : signal?.http
      ? `${signal.operation} 在正常输入下按接口约定返回结果。异常输入或依赖不可用时，返回可识别的错误并给出恢复提示。`
      : '原操作在正常条件下可完成，失败时保留输入并提供明确的原因和恢复方式。';
  const investigation = missingUiContext
    ? '检查界面错误上报与脱敏逻辑，确认哪些调用缺少操作标识或错误码。'
    : signal?.http
      ? `在隔离环境定位调用 ${signal.operation} 的入口，核对请求条件、依赖状态和服务端异常。`
      : `在隔离环境核对${signal ? `「${signal.operation}」对应的` : ''}操作入口、输入条件和错误日志。`;
  return {
    taskType: 'defect' as const,
    defectCurrentState: current,
    defectExpectedOutcome: [expected, proposal.recommendation, '验证正常与异常路径，并对比同一指纹的错误次数。'].filter(Boolean).join('\n'),
    defectReproductionSteps: [
      '日志未记录完整复现步骤，以下为排查建议。',
      `1. 在上述时间范围内查找${fingerprint ? `指纹为 ${fingerprint} 的` : '对应'}错误事件。`,
      `2. ${investigation}`,
      '3. 确认触发条件后记录最小复现步骤，对照修复前后的结果。',
    ].join('\n'),
  };
}

function optimizationContent(proposal: ProposalContent) {
  const metric = primaryEvidence(proposal).type;
  const verification =
    metric === 'behavior_duration'
      ? '对比同一操作的平均耗时和 P90 耗时，同时确认成功率没有下降。'
      : metric === 'behavior_repetition'
        ? '对比相同时间窗口内的重复触发次数，并确认正常的连续操作不受影响。'
        : metric === 'behavior_pattern' || metric === 'workflow_delivery'
          ? '对比相同操作和采样条件下的失败率，并确认失败后可恢复。'
          : '按相同条件对比改进前后的操作结果。';
  return {
    taskType: 'optimization' as const,
    optimizationCurrentState: [proposal.summary, proposal.rationale].filter(Boolean).join('\n'),
    optimizationExpectedOutcome: [proposal.recommendation, verification].filter(Boolean).join('\n'),
  };
}

/** 任务详情、计划和模型上下文均使用任务类型对应的正文。 */
export function buildEvolutionTaskInput(proposal: EvolutionProposalRecord, projectId: string): EvolutionTaskInput {
  const isDefect = proposal.category === 'error_fix';
  const signal = isDefect && evolutionErrorSignal(primaryEvidence(proposal).sampleMessage);
  const title = signal && proposal.title.startsWith('修复高频错误') ? `修复 ${signal.label}` : proposal.title;
  return {
    proposalId: proposal.id,
    projectId,
    title: `[自进化] ${title}`.slice(0, 200),
    description: formatEvolutionTimes(proposal.summary),
    priority: proposal.impactScore >= 70 ? 'p1' : proposal.impactScore >= 40 ? 'p2' : 'p3',
    ...(isDefect ? defectContent(proposal) : optimizationContent(proposal)),
  };
}

/** 旧版只在描述中保存提案。查询时解析旧格式，保留用户已编辑的字段，不迁移或回写数据库。 */
export function projectLegacyEvolutionTask(task: AstraTaskRecord): AstraTaskRecord {
  if (!task.id.startsWith('evolution_task_') || (task.taskType !== 'defect' && task.taskType !== 'optimization') || !task.description.includes('\n\n判断依据：\n')) return task;
  let source: unknown;
  try {
    source = JSON.parse(task.sourceContextJson);
  } catch {
    return task;
  }
  if (!source || typeof source !== 'object' || !('type' in source) || source.type !== 'evolution' || !('evolutionProposalId' in source) || typeof source.evolutionProposalId !== 'string' || !source.evolutionProposalId.trim()) return task;
  const [summary, analysis] = task.description.split('\n\n判断依据：\n');
  const [rationale, advice] = analysis?.split('\n\n建议方案：\n') ?? [];
  const [recommendation, raw] = advice?.split('\n\n证据：\n') ?? [];
  if (!summary || !rationale || !recommendation) return task;
  let evidence: unknown = [];
  try {
    if (raw) evidence = JSON.parse(raw);
  } catch {
    // 旧描述有长度上限，证据可能截断，仍可使用前三段。
  }
  const proposal = { summary: summary.replace('影响 0 个会话', '未记录关联会话'), rationale, recommendation, evidence: Array.isArray(evidence) ? evidence : [] };
  if (task.taskType === 'defect') {
    const fields = defectContent(proposal);
    return {
      ...task,
      defectCurrentState: task.defectCurrentState || fields.defectCurrentState,
      defectExpectedOutcome: task.defectExpectedOutcome || fields.defectExpectedOutcome,
      defectReproductionSteps: task.defectReproductionSteps || fields.defectReproductionSteps,
    };
  }
  const fields = optimizationContent(proposal);
  return {
    ...task,
    optimizationCurrentState: task.optimizationCurrentState || fields.optimizationCurrentState,
    optimizationExpectedOutcome: task.optimizationExpectedOutcome || fields.optimizationExpectedOutcome,
  };
}
