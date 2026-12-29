import type { EvolutionAnalysisRunRecord, EvolutionEventRecord, EvolutionEventSeverity, EvolutionProposalCategory, EvolutionProposalRecord, EvolutionRepository } from '@astra/storage';
import type { EvolutionSettings } from './evolutionSettings.js';
import { evolutionErrorSignal, formatEvolutionTimes } from './evolutionTask.js';

export interface EvolutionAnalysisOutcome {
  run: EvolutionAnalysisRunRecord;
  eventsExamined: number;
  clustersUpdated: number;
  proposalsCreated: number;
  proposalsUpdated: number;
  newProposalIds: string[];
  verificationsEvaluated: number;
  proposalsVerified: number;
  proposalsIneffective: number;
}

interface ProposalCandidate {
  dedupeKey: string;
  category: EvolutionProposalCategory;
  title: string;
  summary: string;
  rationale: string;
  recommendation: string;
  evidence: unknown[];
  impactScore: number;
  confidence: number;
  clusterId?: string | null;
}

interface ErrorGroup {
  fingerprint: string;
  category: string;
  name: string;
  severity: EvolutionEventSeverity;
  count: number;
  sessions: Set<string>;
  firstSeenAt: string;
  lastSeenAt: string;
  messages: Map<string, number>;
}

const severityRank: Record<EvolutionEventSeverity, number> = { info: 0, warning: 1, error: 2, critical: 3 };

function strongerSeverity(left: EvolutionEventSeverity, right: EvolutionEventSeverity): EvolutionEventSeverity {
  return severityRank[right] > severityRank[left] ? right : left;
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function categoryRecommendation(category: string): string {
  switch (category) {
    case 'network':
      return '检查本机网络、代理和连接超时处理，确认断网或代理异常时能给出明确提示并支持恢复。';
    case 'storage':
      return '检查数据库写入、磁盘空间和迁移路径，优先确认是否存在不可重试的持久化失败。';
    case 'conversation':
      return '检查会话提交、队列调度与运行恢复链路，定位失败后是否保留用户输入并提供重试入口。';
    case 'automation':
      return '检查自动化运行、目标解析和通知确认逻辑，避免同一错误重复触发或静默失败。';
    case 'ui':
      return '检查触发该错误的界面交互与输入校验，补齐错误兜底和可操作的恢复提示。';
    case 'runtime':
      return '检查运行时进程、模型连接和工具调用状态，确认异常退出后的恢复路径。';
    default:
      return '按聚类证据定位根因并评估修复范围；优先处理高影响会话，修复后观察同类错误是否下降。';
  }
}

function buildErrorGroups(events: EvolutionEventRecord[]): ErrorGroup[] {
  const groups = new Map<string, ErrorGroup>();
  for (const event of events) {
    if (event.kind !== 'error') continue;
    const existing = groups.get(event.fingerprint);
    if (!existing) {
      groups.set(event.fingerprint, {
        fingerprint: event.fingerprint,
        category: event.category,
        name: event.name,
        severity: event.severity,
        count: 1,
        sessions: new Set(event.sessionId ? [event.sessionId] : []),
        firstSeenAt: event.occurredAt,
        lastSeenAt: event.occurredAt,
        messages: new Map(event.message ? [[event.message, 1]] : []),
      });
      continue;
    }
    existing.count += 1;
    existing.severity = strongerSeverity(existing.severity, event.severity);
    if (event.sessionId) existing.sessions.add(event.sessionId);
    if (event.occurredAt < existing.firstSeenAt) existing.firstSeenAt = event.occurredAt;
    if (event.occurredAt > existing.lastSeenAt) existing.lastSeenAt = event.occurredAt;
    if (event.message) existing.messages.set(event.message, (existing.messages.get(event.message) ?? 0) + 1);
  }
  return [...groups.values()];
}

function topMessage(messages: Map<string, number>): string {
  let selected = '';
  let count = 0;
  for (const [message, occurrences] of messages) {
    if (occurrences > count) {
      selected = message;
      count = occurrences;
    }
  }
  return selected;
}

function analyzeBehavior(events: EvolutionEventRecord[]): ProposalCandidate[] {
  const byName = new Map<
    string,
    {
      name: string;
      total: number;
      failed: number;
      sessions: Set<string>;
      durations: number[];
      repeatSessions: Map<string, string[]>;
    }
  >();
  for (const event of events) {
    if (event.kind !== 'behavior' && event.kind !== 'performance') continue;
    const detail = event.detail;
    let group = byName.get(event.name);
    if (!group) {
      group = { name: event.name, total: 0, failed: 0, sessions: new Set(), durations: [], repeatSessions: new Map() };
      byName.set(event.name, group);
    }
    group.total += 1;
    if (detail.outcome === 'failed' || detail.success === false || event.severity === 'error') group.failed += 1;
    if (event.sessionId) group.sessions.add(event.sessionId);
    if (typeof detail.durationMs === 'number' && Number.isFinite(detail.durationMs) && detail.durationMs >= 0) group.durations.push(detail.durationMs);
    // 导航/选择事件的不同目标共用事件名，正常浏览不属于重复提交。
    if (event.sessionId && !['navigation.switch', 'settings.open', 'skill.select'].includes(event.name)) {
      const stamps = group.repeatSessions.get(event.sessionId) ?? [];
      stamps.push(event.occurredAt);
      group.repeatSessions.set(event.sessionId, stamps);
    }
  }
  const candidates: ProposalCandidate[] = [];
  for (const group of byName.values()) {
    if (group.failed >= 3 && (group.failed / group.total >= 0.15 || group.failed >= 10)) {
      const failureRate = group.failed / group.total;
      candidates.push({
        dedupeKey: `interaction_failure:${group.name}`,
        category: 'interaction',
        title: `优化失败操作：${group.name}`,
        summary: `近 ${group.total} 次操作中有 ${group.failed} 次失败（${Math.round(failureRate * 100)}%），影响 ${group.sessions.size} 个会话。`,
        rationale: '同一操作反复失败通常意味着入口校验、状态反馈或恢复路径存在摩擦，需要先核对失败时的上下文再决定改进方式。',
        recommendation: '检查该操作失败时的服务端错误和用户可见提示：确认输入是否可提前校验、失败后是否保留当前输入、是否提供明确的重试或替代入口；改进后观察失败率是否下降。',
        evidence: [
          {
            type: 'behavior_pattern',
            name: group.name,
            total: group.total,
            failed: group.failed,
            failureRate: round(failureRate),
            affectedSessions: group.sessions.size,
          },
        ],
        impactScore: Math.min(100, round(group.failed * 10 + failureRate * 45, 1)),
        confidence: Math.min(0.95, round(0.45 + group.failed / 40 + Math.min(group.sessions.size, 10) / 50, 2)),
      });
    }

    let repeatedSessions = 0;
    let extraRepeats = 0;
    for (const stamps of group.repeatSessions.values()) {
      if (stamps.length < 3) continue;
      const sorted = [...stamps].sort();
      let windowStart = 0;
      let maxInWindow = 0;
      for (let end = 0; end < sorted.length; end += 1) {
        while (Date.parse(sorted[end]!) - Date.parse(sorted[windowStart]!) > 120_000) windowStart += 1;
        maxInWindow = Math.max(maxInWindow, end - windowStart + 1);
      }
      if (maxInWindow >= 3) {
        repeatedSessions += 1;
        extraRepeats += maxInWindow - 2;
      }
    }
    if (repeatedSessions >= 1 && extraRepeats >= 3) {
      candidates.push({
        dedupeKey: `interaction_repeat:${group.name}`,
        category: 'interaction',
        title: `减少重复操作：${group.name}`,
        summary: `${repeatedSessions} 个会话在 2 分钟内重复触发同一操作，合计多余触发 ${extraRepeats} 次。`,
        rationale: '短时间重复触发可能来自误触、缺少反馈、操作未生效或入口不易发现，适合优先评估交互反馈和防重复提交。',
        recommendation: '核对该操作连续触发时的界面状态：确认点击后是否有即时反馈、是否可安全防抖去重、是否需要快捷入口或保留草稿；不要简单屏蔽用户操作，优先降低理解和等待成本。',
        evidence: [
          {
            type: 'behavior_repetition',
            name: group.name,
            total: group.total,
            repeatedSessions,
            extraRepeats,
            windowSeconds: 120,
          },
        ],
        impactScore: Math.min(100, round(extraRepeats * 8 + repeatedSessions * 10, 1)),
        confidence: Math.min(0.9, round(0.4 + extraRepeats / 20 + repeatedSessions / 20, 2)),
      });
    }

    if (group.durations.length >= 3) {
      const sorted = [...group.durations].sort((left, right) => left - right);
      const average = sorted.reduce((sum, value) => sum + value, 0) / sorted.length;
      const p90 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))]!;
      if (average >= 3000 || p90 >= 6000) {
        candidates.push({
          dedupeKey: `performance:${group.name}`,
          category: 'performance',
          title: `优化操作耗时：${group.name}`,
          summary: `平均耗时 ${Math.round(average)} ms，P90 为 ${Math.round(p90)} ms（共 ${group.durations.length} 次采样）。`,
          rationale: '操作耗时稳定偏高会直接拖慢高频工作流，先确认耗时发生在本地计算、持久化还是远端等待。',
          recommendation: '按采样上下文拆分等待阶段，优先缓存可复用结果、减少阻塞主线程的同步工作，并给长耗时步骤提供进度反馈；优化后对比同一指标的趋势。',
          evidence: [
            {
              type: 'behavior_duration',
              name: group.name,
              sampleCount: group.durations.length,
              averageDurationMs: Math.round(average),
              p90DurationMs: Math.round(p90),
              affectedSessions: group.sessions.size,
            },
          ],
          impactScore: Math.min(100, round(average / 80 + p90 / 200, 1)),
          confidence: Math.min(0.9, round(0.45 + Math.min(group.durations.length, 20) / 60, 2)),
        });
      }
    }
  }
  return candidates;
}

function failureCount(events: EvolutionEventRecord[]): number {
  return events.filter((event) => event.detail.outcome === 'failed' || event.detail.success === false || event.severity === 'error').length;
}

function repeatExtra(events: EvolutionEventRecord[]): number {
  const bySession = new Map<string, string[]>();
  for (const event of events) {
    if (!event.sessionId) continue;
    const stamps = bySession.get(event.sessionId) ?? [];
    stamps.push(event.occurredAt);
    bySession.set(event.sessionId, stamps);
  }
  let extra = 0;
  for (const stamps of bySession.values()) {
    if (stamps.length < 3) continue;
    const sorted = [...stamps].sort();
    let windowStart = 0;
    let maxInWindow = 0;
    for (let end = 0; end < sorted.length; end += 1) {
      while (Date.parse(sorted[end]!) - Date.parse(sorted[windowStart]!) > 120_000) windowStart += 1;
      maxInWindow = Math.max(maxInWindow, end - windowStart + 1);
    }
    if (maxInWindow >= 3) extra += maxInWindow - 2;
  }
  return extra;
}

function averageDuration(events: EvolutionEventRecord[]): number | null {
  const durations = events.flatMap((event) => (typeof event.detail.durationMs === 'number' && Number.isFinite(event.detail.durationMs) && event.detail.durationMs >= 0 ? [event.detail.durationMs] : []));
  if (durations.length === 0) return null;
  return round(durations.reduce((sum, value) => sum + value, 0) / durations.length, 1);
}

function evidenceRecord(proposal: { evidence: unknown[] }): Record<string, unknown> {
  const first = proposal.evidence[0];
  return first && typeof first === 'object' && !Array.isArray(first) ? (first as Record<string, unknown>) : {};
}

const verificationWindowMs = 7 * 86_400_000;
const verificationEventLimit = 20_000;

interface VerificationMetric {
  name: string;
  minSamples: number;
  verifiedThreshold: number;
  ineffectiveThreshold: number;
  select: (event: EvolutionEventRecord) => boolean;
  measure: (events: EvolutionEventRecord[]) => number | null;
  capture: 'error' | 'behavior';
}

function verificationMetric(proposal: EvolutionProposalRecord): VerificationMetric | null {
  const evidence = evidenceRecord(proposal);
  const name = typeof evidence.name === 'string' ? evidence.name : null;
  const behavior = (event: EvolutionEventRecord) => (event.kind === 'behavior' || event.kind === 'performance') && event.name === name;
  const failureRate = (events: EvolutionEventRecord[]) => (events.length ? round(failureCount(events) / events.length, 4) : null);
  if (proposal.category === 'error_fix' && evidence.type === 'error_cluster' && typeof evidence.fingerprint === 'string' && evidence.fingerprint) {
    return {
      name: 'error_count',
      minSamples: 1,
      verifiedThreshold: 0.7,
      ineffectiveThreshold: 1.2,
      capture: 'error',
      select: (event) => event.kind === 'error' && event.fingerprint === evidence.fingerprint,
      measure: (events) => events.length,
    };
  }
  if (proposal.category === 'interaction' && evidence.type === 'behavior_pattern' && name) {
    return { name: 'failure_rate', minSamples: 3, verifiedThreshold: 0.7, ineffectiveThreshold: 1.2, capture: 'behavior', select: behavior, measure: failureRate };
  }
  if (proposal.category === 'interaction' && evidence.type === 'behavior_repetition' && name) {
    return { name: 'extra_repeats', minSamples: 3, verifiedThreshold: 0.65, ineffectiveThreshold: 1.25, capture: 'behavior', select: (event) => behavior(event) && Boolean(event.sessionId), measure: repeatExtra };
  }
  if (proposal.category === 'performance' && evidence.type === 'behavior_duration' && name) {
    return {
      name: 'average_duration_ms',
      minSamples: 3,
      verifiedThreshold: 0.85,
      ineffectiveThreshold: 1.1,
      capture: 'behavior',
      select: (event) => behavior(event) && typeof event.detail.durationMs === 'number' && Number.isFinite(event.detail.durationMs) && event.detail.durationMs >= 0,
      measure: averageDuration,
    };
  }
  if (proposal.category === 'workflow' && evidence.type === 'workflow_delivery' && (evidence.worstMode === 'queue' || evidence.worstMode === 'steer_now')) {
    return {
      name: 'workflow_delivery_failure_rate',
      minSamples: 5,
      verifiedThreshold: 0.7,
      ineffectiveThreshold: 1.2,
      capture: 'behavior',
      select: (event) => event.kind === 'behavior' && event.name === 'conversation.send' && event.detail.delivery === evidence.worstMode,
      measure: failureRate,
    };
  }
  return null;
}

export interface EvolutionCaptureContinuity {
  errorSince: string | null;
  behaviorSince: string | null;
}

function captureSince(continuity: EvolutionCaptureContinuity | undefined, metric: VerificationMetric): string | null {
  return (metric.capture === 'error' ? continuity?.errorSince : continuity?.behaviorSince) ?? null;
}

function coversWindow(continuity: EvolutionCaptureContinuity | undefined, metric: VerificationMetric, from: string): boolean {
  const since = captureSince(continuity, metric);
  return !since || since <= from;
}

function captureAvailable(settings: EvolutionSettings, metric: VerificationMetric): boolean {
  return settings.enabled && settings.retentionDays >= 7 && (metric.capture === 'error' ? settings.errorCaptureEnabled : settings.behaviorCaptureEnabled);
}

function sampleMetric(repository: EvolutionRepository, metric: VerificationMetric, from: string, until: string): { value: number | null; count: number } {
  const events = repository.listEventsInRange(from, until, verificationEventLimit);
  // 数据达到上限时不能确认窗口完整，也不能将零错误当作已修复。
  if (events.length >= verificationEventLimit) return { value: null, count: 0 };
  const related = events.filter(metric.select);
  return { value: related.length >= metric.minSamples ? metric.measure(related) : null, count: related.length };
}

/** 实施确认时固定前七天基线，不依赖后续可能被保留策略清理的原始事件。 */
export function captureEvolutionVerificationBaseline(options: {
  repository: EvolutionRepository;
  settings: EvolutionSettings;
  captureContinuity?: EvolutionCaptureContinuity;
  proposal: EvolutionProposalRecord;
  now: Date;
}): Record<string, unknown> {
  const implementedAt = options.now.toISOString();
  const baselineWindowStart = new Date(options.now.getTime() - verificationWindowMs).toISOString();
  const metric = verificationMetric(options.proposal);
  const sample =
    metric && captureAvailable(options.settings, metric) && coversWindow(options.captureContinuity, metric, baselineWindowStart) ? sampleMetric(options.repository, metric, baselineWindowStart, implementedAt) : { value: null, count: 0 };
  return {
    metric: metric?.name ?? null,
    baseline: sample.value,
    baselineSampleCount: sample.count,
    baselineWindowStart,
    baselineWindowEnd: implementedAt,
    implementedAt,
    note: sample.value === null ? '实施前缺少可比较样本，继续观察。' : '已记录实施前基线，等待实施后七天的样本。',
  };
}

/** 仅实际实施后，按固定七天基线与等长后续窗口比较。 */
function evaluateDueProposals(options: { repository: EvolutionRepository; settings: EvolutionSettings; captureContinuity?: EvolutionCaptureContinuity; now: Date }): { evaluated: number; verified: number; ineffective: number } {
  const nowIso = options.now.toISOString();
  const proposals = options.repository.listDueVerifications(nowIso);
  let evaluated = 0;
  let verified = 0;
  let ineffective = 0;
  for (const proposal of proposals) {
    const implementedAt = proposal.implementedAt;
    const implementedTime = implementedAt ? Date.parse(implementedAt) : NaN;
    const metric = verificationMetric(proposal);
    if (!metric || !Number.isFinite(implementedTime) || options.now.getTime() - implementedTime < verificationWindowMs) continue;
    evaluated += 1;
    const baselineResult = proposal.verificationResult ?? {};
    const baseline = baselineResult.metric === metric.name && typeof baselineResult.baseline === 'number' && Number.isFinite(baselineResult.baseline) ? baselineResult.baseline : null;
    const currentWindowStart = new Date(options.now.getTime() - verificationWindowMs).toISOString();
    const continuousSince = captureSince(options.captureContinuity, metric);
    const available = captureAvailable(options.settings, metric) && coversWindow(options.captureContinuity, metric, currentWindowStart);
    const current = available ? sampleMetric(options.repository, metric, currentWindowStart, nowIso) : { value: null, count: 0 };
    const base = {
      ...baselineResult,
      metric: metric.name,
      baseline,
      current: current.value,
      currentSampleCount: current.count,
      currentWindowStart,
      currentWindowEnd: nowIso,
      captureContinuousSince: continuousSince,
      implementedAt,
      evaluatedAt: nowIso,
    };
    const earliestContinuousEnd = continuousSince ? Date.parse(continuousSince) + verificationWindowMs : 0;
    const nextObservationAt = earliestContinuousEnd > options.now.getTime() ? earliestContinuousEnd : options.now.getTime() + verificationWindowMs;
    let status: 'accepted' | 'verified' | 'ineffective' = 'accepted';
    let ratio: number | null = null;
    if (baseline !== null && current.value !== null && (baseline > 0 || current.value > 0)) {
      ratio = baseline > 0 ? round(current.value / baseline, 3) : 99;
      if (baseline > 0 && ratio <= metric.verifiedThreshold) {
        status = 'verified';
        verified += 1;
      } else if (ratio >= metric.ineffectiveThreshold) {
        status = 'ineffective';
        ineffective += 1;
      }
    }
    options.repository.recordProposalVerification(proposal.id, {
      status,
      result: {
        ...base,
        ratio,
        outcome: status === 'accepted' ? 'observing' : status,
        note: status !== 'accepted' ? null : !available ? '采集未覆盖完整七天，等待新的连续观察窗口。' : baseline === null || current.value === null ? '等待完整、可比较的实施前后样本。' : '指标变化未达到验证阈值，继续观察。',
      },
      nextDueAt: status === 'accepted' ? new Date(nextObservationAt).toISOString() : null,
      now: nowIso,
    });
  }
  return { evaluated, verified, ineffective };
}

/** 从 Skill 选择与带 Skill 的操作结果中归纳 Skill 改进建议，并比较不同提交方式的失败差异。 */
function analyzeSkillAndWorkflow(events: EvolutionEventRecord[]): ProposalCandidate[] {
  const skillNames = new Map<string, string>();
  for (const event of events) {
    const skillId = event.detail.skillId;
    const skillName = event.detail.skillName;
    if (typeof skillId === 'string' && typeof skillName === 'string' && skillName.trim()) skillNames.set(skillId, skillName.trim());
  }
  const skillStats = new Map<string, { total: number; failed: number; sessions: Set<string> }>();
  for (const event of events) {
    if (event.kind !== 'behavior' && event.kind !== 'performance') continue;
    const skillIds = Array.isArray(event.detail.skillIds) ? event.detail.skillIds.filter((value): value is string => typeof value === 'string' && value.length > 0) : [];
    for (const skillId of new Set(skillIds)) {
      const stat = skillStats.get(skillId) ?? { total: 0, failed: 0, sessions: new Set<string>() };
      stat.total += 1;
      if (event.detail.outcome === 'failed' || event.detail.success === false || event.severity === 'error') stat.failed += 1;
      if (event.sessionId) stat.sessions.add(event.sessionId);
      skillStats.set(skillId, stat);
    }
  }
  const candidates: ProposalCandidate[] = [];
  for (const [skillId, stat] of skillStats) {
    const failureRate = stat.total > 0 ? stat.failed / stat.total : 0;
    if (stat.total < 5 || stat.failed < 3 || failureRate < 0.2) continue;
    const skillName = skillNames.get(skillId) ?? skillId.slice(0, 12);
    candidates.push({
      dedupeKey: `skill:${skillId}`,
      category: 'skill',
      title: `改进 Skill：${skillName}`,
      summary: `使用该 Skill 的 ${stat.total} 次操作中有 ${stat.failed} 次失败（${Math.round(failureRate * 100)}%），影响 ${stat.sessions.size} 个会话。`,
      rationale: '同一 Skill 被反复调用且失败率偏高，可能来自触发说明不够明确、前置条件或工具权限约束缺失、输出格式不稳定，或失败后缺少恢复提示。',
      recommendation: '核对 Skill 的说明与调用约束：补充适用场景、必要输入和工具权限边界，明确失败时的降级或重试方式；不要直接删除用户操作入口，改进后对比同类会话的失败率。',
      evidence: [
        {
          type: 'skill_usage',
          skillId,
          skillName,
          total: stat.total,
          failed: stat.failed,
          failureRate: round(failureRate),
          affectedSessions: stat.sessions.size,
        },
      ],
      impactScore: Math.min(95, round(stat.failed * 10 + failureRate * 40 + stat.sessions.size * 4, 1)),
      confidence: Math.min(0.9, round(0.42 + stat.failed / 25 + Math.min(stat.sessions.size, 10) / 40, 2)),
    });
  }

  const byDelivery = new Map<string, { total: number; failed: number }>();
  for (const event of events) {
    if (event.name !== 'conversation.send' || event.kind !== 'behavior') continue;
    const mode = event.detail.delivery;
    if (mode !== 'queue' && mode !== 'steer_now') continue;
    const stat = byDelivery.get(mode) ?? { total: 0, failed: 0 };
    stat.total += 1;
    if (event.detail.outcome === 'failed' || event.detail.success === false || event.severity === 'error') stat.failed += 1;
    byDelivery.set(mode, stat);
  }
  const modes = [...byDelivery.entries()].map(([mode, stat]) => ({ mode, ...stat, rate: stat.total > 0 ? stat.failed / stat.total : 0 }));
  if (modes.length === 2) {
    const sorted = [...modes].sort((left, right) => right.rate - left.rate);
    const worst = sorted[0]!;
    const better = sorted[1]!;
    if (worst.total >= 5 && worst.failed >= 3 && worst.rate >= 0.15 && (better.total === 0 || worst.rate >= Math.max(better.rate * 1.8, better.rate + 0.1))) {
      const worstLabel = worst.mode === 'steer_now' ? '直接引导' : '队列提交';
      const betterLabel = better.mode === 'steer_now' ? '直接引导' : '队列提交';
      candidates.push({
        dedupeKey: `workflow:conversation_delivery:${worst.mode}`,
        category: 'workflow',
        title: `调整会话提交方式：减少${worstLabel}失败`,
        summary: `${worstLabel} ${worst.total} 次中有 ${worst.failed} 次失败（${Math.round(worst.rate * 100)}%），明显高于${betterLabel}的 ${Math.round(better.rate * 100)}%。`,
        rationale: '不同提交路径的失败率存在稳定差异，说明部分问题来自交互流程或当前运行状态下的提交策略，而不是单一模型错误。',
        recommendation: '评估高失败路径的触发条件：在运行中或状态未就绪时优先提示并切换到更稳定的提交方式，保留用户原输入，并补充失败后的明确恢复入口；同时保留高级用户绕过入口。',
        evidence: [
          {
            type: 'workflow_delivery',
            worstMode: worst.mode,
            worstTotal: worst.total,
            worstFailed: worst.failed,
            worstFailureRate: round(worst.rate, 4),
            betterMode: better.mode,
            betterTotal: better.total,
            betterFailed: better.failed,
            betterFailureRate: round(better.rate, 4),
          },
        ],
        impactScore: Math.min(90, round(worst.failed * 9 + worst.rate * 35, 1)),
        confidence: Math.min(0.88, round(0.45 + worst.failed / 30 + worst.total / 80, 2)),
      });
    }
  }
  return candidates;
}

function memoryCandidates(verifiedProposals: EvolutionProposalRecord[]): ProposalCandidate[] {
  return verifiedProposals.map((proposal) => ({
    dedupeKey: `memory:${proposal.dedupeKey}`,
    category: 'memory',
    title: `沉淀已验证经验：${proposal.title}`,
    summary: '该优化提案经过采纳后指标对比已被验证有效，可将处理经验沉淀为长期记忆供后续同类问题参考。',
    rationale: `提案「${proposal.title}」验证有效，原始判断与效果数据见证据；长期记忆只作为建议候选，不自动写入或覆盖现有记忆。`,
    recommendation: '由用户确认是否将“问题特征、处理方式和验证指标”写入长期记忆，并明确适用范围（全局或具体项目）与有效期；写入前先检查是否已有冲突记忆。',
    evidence: [
      {
        type: 'verified_proposal',
        proposalId: proposal.id,
        dedupeKey: proposal.dedupeKey,
        category: proposal.category,
        verificationResult: proposal.verificationResult,
      },
    ],
    impactScore: Math.min(85, round(45 + proposal.impactScore * 0.35, 1)),
    confidence: 0.82,
  }));
}

/** 规则先行地汇总错误与操作行为，生成待审核的结构化优化提案。 */
export function analyzeEvolution(options: { repository: EvolutionRepository; settings: EvolutionSettings; captureContinuity?: EvolutionCaptureContinuity; trigger: 'scheduled' | 'manual'; now?: Date }): EvolutionAnalysisOutcome {
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const windowStart = new Date(now.getTime() - options.settings.retentionDays * 86_400_000).toISOString();
  const run = options.repository.startAnalysisRun({ trigger: options.trigger, windowStart });
  try {
    const removed = options.repository.deleteEventsOlderThan(windowStart);
    const events = options.repository.listEventsForAnalysis(windowStart);
    const verification = evaluateDueProposals({ repository: options.repository, settings: options.settings, captureContinuity: options.captureContinuity, now });
    const errorGroups = buildErrorGroups(events);
    const candidates: ProposalCandidate[] = [];
    for (const group of errorGroups) {
      const affectedSessions = group.sessions.size;
      const sampleMessage = topMessage(group.messages);
      const signal = evolutionErrorSignal(sampleMessage);
      const sampleCount = group.messages.get(sampleMessage) ?? 0;
      // 同一指纹可能合并多个 HTTP 状态码，不能把代表样本当成全部事件。
      const mixed = Boolean(signal && sampleCount < group.count);
      const scope = affectedSessions ? `涉及 ${affectedSessions} 个已记录会话` : '未记录关联会话';
      const summary = `${group.count} 次，${scope}${signal ? `，主要表现为 ${signal.label}` : ''}`;
      const cluster = options.repository.upsertCluster({
        fingerprint: group.fingerprint,
        kind: 'error',
        category: group.category,
        name: group.name,
        severity: group.severity,
        summary,
        count: group.count,
        affectedSessions,
        firstSeenAt: group.firstSeenAt,
        lastSeenAt: group.lastSeenAt,
        analyzedAt: nowIso,
      });
      if (cluster.status === 'active' && (group.count >= options.settings.minErrorCount || group.severity === 'critical')) {
        const missingUiContext = group.name === 'ui.error' && !signal;
        const title = signal ? (mixed ? `排查 ${signal.operation} 的高频异常` : `修复 ${signal.label}`) : missingUiContext ? '补充界面异常的操作入口与错误码' : `排查 ${group.category} 异常 · ${group.name}`;
        candidates.push({
          dedupeKey: `error:${group.fingerprint}`,
          category: 'error_fix',
          title,
          summary: formatEvolutionTimes(`近 ${options.settings.retentionDays} 天出现 ${group.count} 次，${scope}。${mixed ? `其中 ${sampleCount} 次为 ${signal?.label}。` : ''}首次 ${group.firstSeenAt}，最近 ${group.lastSeenAt}。`),
          rationale: `${group.category} · ${group.name}，错误指纹 ${group.fingerprint.slice(0, 12)}。${missingUiContext ? '事件缺少可定位的操作和错误码，尚不能判断这些异常是否同源。' : '相同指纹用于聚合，具体根因仍需结合调用路径核实。'}`,
          recommendation: signal?.http
            ? `检查 ${signal.operation} 的路由处理、调用方和依赖异常，区分业务拒绝与服务端故障，核对状态码和客户端恢复行为。`
            : missingUiContext
              ? '检查界面异常上报入口，补充脱敏的操作标识和稳定错误码，再按操作分组定位。'
              : categoryRecommendation(group.category),
          evidence: [
            {
              type: 'error_cluster',
              name: group.name,
              category: group.category,
              clusterId: cluster.id,
              fingerprint: group.fingerprint,
              count: group.count,
              affectedSessions,
              firstSeenAt: group.firstSeenAt,
              lastSeenAt: group.lastSeenAt,
              sampleMessage: sampleMessage.slice(0, 240),
            },
          ],
          impactScore: Math.min(100, round(group.count * 6 + affectedSessions * 8 + severityRank[group.severity] * 5, 1)),
          confidence: missingUiContext ? 0 : Math.min(0.95, round(0.45 + group.count / 25 + affectedSessions / 30, 2)),
          clusterId: cluster.id,
        });
      }
    }
    candidates.push(...analyzeBehavior(events), ...analyzeSkillAndWorkflow(events), ...memoryCandidates(options.repository.listVerifiedProposalsAwaitingMemory()));
    // 已处理提案不占本轮名额；新建议优先，避免高分待审核旧建议反复挤占名额。
    const eligible = candidates.flatMap((candidate) => {
      const existing = options.repository.getProposalByDedupeKey(candidate.dedupeKey);
      return existing && existing.status !== 'pending' ? [] : [{ candidate, existing }];
    });
    eligible.sort((left, right) => Number(Boolean(left.existing)) - Number(Boolean(right.existing)) || right.candidate.impactScore - left.candidate.impactScore);
    const selected = eligible.slice(0, options.settings.maxProposalsPerRun).map(({ candidate }) => candidate);
    const newProposalIds: string[] = [];
    let updatedProposals = 0;
    for (const candidate of selected) {
      const result = options.repository.upsertProposal(candidate, nowIso);
      if (result.created) newProposalIds.push(result.proposal.id);
      else updatedProposals += 1;
    }
    const summary =
      `检查 ${events.length} 条本机事件，更新 ${errorGroups.length} 个错误聚类，评估 ${candidates.length} 条建议并写入 ${selected.length} 条（新增 ${newProposalIds.length}，更新 ${updatedProposals}）` +
      `${verification.evaluated ? `，验证 ${verification.evaluated} 条已采纳提案（有效 ${verification.verified}，无效 ${verification.ineffective}）` : ''}` +
      `${removed ? `，清理 ${removed} 条过期事件` : ''}。`;
    const finished = options.repository.finishAnalysisRun(run.id, {
      status: 'completed',
      eventsExamined: events.length,
      clustersUpdated: errorGroups.length,
      proposalsCreated: newProposalIds.length,
      summary,
    });
    return {
      run: finished,
      eventsExamined: events.length,
      clustersUpdated: errorGroups.length,
      proposalsCreated: newProposalIds.length,
      newProposalIds,
      proposalsUpdated: updatedProposals,
      verificationsEvaluated: verification.evaluated,
      proposalsVerified: verification.verified,
      proposalsIneffective: verification.ineffective,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    options.repository.finishAnalysisRun(run.id, {
      status: 'failed',
      eventsExamined: 0,
      clustersUpdated: 0,
      proposalsCreated: 0,
      summary: '分析失败，未修改提案。',
      errorMessage: message,
    });
    throw error;
  }
}
