import { createHash } from 'node:crypto';
import type { AstraDatabasePort, SqlValue } from './databasePort.js';
import { randomId } from './randomId.js';

/** 进化反馈闭环使用独立账本，原始事件与建议分离，任何建议都不会直接改写业务数据。 */
const migrationId = '20261223_evolution_feedback_loop';

export const evolutionEventKinds = ['error', 'behavior', 'performance'] as const;
export type EvolutionEventKind = (typeof evolutionEventKinds)[number];

export const evolutionEventSeverities = ['info', 'warning', 'error', 'critical'] as const;
export type EvolutionEventSeverity = (typeof evolutionEventSeverities)[number];

export const evolutionProposalCategories = ['error_fix', 'interaction', 'performance', 'memory', 'skill', 'workflow', 'config'] as const;
export type EvolutionProposalCategory = (typeof evolutionProposalCategories)[number];

export const evolutionProposalStatuses = ['pending', 'accepted', 'rejected', 'dismissed', 'verified', 'ineffective'] as const;
export type EvolutionProposalStatus = (typeof evolutionProposalStatuses)[number];

export const evolutionClusterStatuses = ['active', 'ignored', 'resolved'] as const;
export type EvolutionClusterStatus = (typeof evolutionClusterStatuses)[number];

export type EvolutionStoreErrorCode = 'ASTRA_EVOLUTION_INVALID_ARGUMENT' | 'ASTRA_EVOLUTION_NOT_FOUND' | 'ASTRA_EVOLUTION_REVISION_CONFLICT' | 'ASTRA_EVOLUTION_SCHEMA_CONFLICT';

export class EvolutionStoreError extends Error {
  readonly name = 'EvolutionStoreError';

  constructor(
    readonly code: EvolutionStoreErrorCode,
    message: string,
    readonly details: Readonly<Record<string, string | number | boolean | null>> = {},
  ) {
    super(message);
  }
}

export interface EvolutionEventRecord {
  id: string;
  kind: EvolutionEventKind;
  category: string;
  name: string;
  fingerprint: string;
  severity: EvolutionEventSeverity;
  source: string;
  message: string;
  detail: Record<string, unknown>;
  sessionId: string | null;
  occurredAt: string;
  createdAt: string;
}

export interface RecordEvolutionEventInput {
  kind: EvolutionEventKind;
  category?: string;
  name: string;
  fingerprint?: string;
  severity?: EvolutionEventSeverity;
  source?: string;
  message?: string;
  detail?: Record<string, unknown>;
  sessionId?: string | null;
  occurredAt?: string;
}

export interface EvolutionClusterRecord {
  id: string;
  fingerprint: string;
  kind: EvolutionEventKind;
  category: string;
  name: string;
  severity: EvolutionEventSeverity;
  summary: string;
  count: number;
  affectedSessions: number;
  firstSeenAt: string;
  lastSeenAt: string;
  status: EvolutionClusterStatus;
  firstAnalyzedAt: string;
  lastAnalyzedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertEvolutionClusterInput {
  fingerprint: string;
  kind: EvolutionEventKind;
  category: string;
  name: string;
  severity: EvolutionEventSeverity;
  summary: string;
  count: number;
  affectedSessions: number;
  firstSeenAt: string;
  lastSeenAt: string;
  analyzedAt: string;
}

export type EvolutionAppliedAction =
  | {
      kind: 'task';
      taskId: string;
      projectId: string;
      title: string;
      createdAt: string;
    }
  | {
      kind: 'memory';
      memoryId: string;
      memoryKey: string;
      scopeKind: 'global' | 'project';
      scopeId: string;
      content: string;
      createdAt: string;
    };

export interface EvolutionProposalRecord {
  id: string;
  dedupeKey: string;
  category: EvolutionProposalCategory;
  title: string;
  summary: string;
  rationale: string;
  recommendation: string;
  evidence: unknown[];
  impactScore: number;
  confidence: number;
  status: EvolutionProposalStatus;
  revision: number;
  clusterId: string | null;
  createdAt: string;
  updatedAt: string;
  reviewedAt: string | null;
  implementedAt: string | null;
  canMarkImplemented: boolean;
  reviewNote: string | null;
  verificationDueAt: string | null;
  verificationResult: Record<string, unknown> | null;
  appliedAction: EvolutionAppliedAction | null;
}

function canVerifyEvidence(category: EvolutionProposalCategory, evidence: unknown[]): boolean {
  const first = evidence[0];
  if (!first || typeof first !== 'object' || Array.isArray(first)) return false;
  const item = first as Record<string, unknown>;
  const nonempty = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
  if (category === 'error_fix') return item.type === 'error_cluster' && nonempty(item.fingerprint);
  if (category === 'interaction') return (item.type === 'behavior_pattern' || item.type === 'behavior_repetition') && nonempty(item.name);
  if (category === 'performance') return item.type === 'behavior_duration' && nonempty(item.name);
  if (category === 'workflow') return item.type === 'workflow_delivery' && (item.worstMode === 'queue' || item.worstMode === 'steer_now');
  return false;
}

export interface UpsertEvolutionProposalInput {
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
  verificationDueAt?: string | null;
  /** 模型假设独立保存，不覆盖可验证的规则事实。 */
  aiEnrichment?: { rootCause: string; actionPlan: string; verification: string };
}

export interface EvolutionAnalysisRunRecord {
  id: string;
  trigger: 'scheduled' | 'manual';
  status: 'running' | 'completed' | 'failed';
  startedAt: string;
  completedAt: string | null;
  windowStart: string;
  eventsExamined: number;
  clustersUpdated: number;
  proposalsCreated: number;
  summary: string;
  errorMessage: string | null;
}

export interface EvolutionStats {
  eventCounts: Record<EvolutionEventKind, number>;
  eventsLast24Hours: number;
  activeClusters: number;
  pendingProposals: number;
  totalProposals: number;
}

/** 将错误消息中的动态值归一化，保证同一故障可以稳定聚合。 */
export function evolutionEventFingerprint(input: { kind: string; category?: string; name: string; message?: string }): string {
  const normalized = (input.message ?? '')
    .replace(/\b[0-9a-f]{8,}\b/giu, '<id>')
    .replace(/\b\d+(?:\.\d+)?\b/gu, '<n>')
    .replace(/\s+/gu, ' ')
    .trim()
    .toLocaleLowerCase();
  return createHash('sha256')
    .update(`${input.kind}|${input.category ?? ''}|${input.name}|${normalized}`)
    .digest('hex')
    .slice(0, 40);
}

export function migrateEvolutionSchema(db: AstraDatabasePort): void {
  const schema = [
    `CREATE TABLE IF NOT EXISTS evolution_events (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK(kind IN ('error','behavior','performance')),
      category TEXT NOT NULL,
      name TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      severity TEXT NOT NULL CHECK(severity IN ('info','warning','error','critical')),
      source TEXT NOT NULL,
      message TEXT NOT NULL DEFAULT '',
      detail_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(detail_json)),
      session_id TEXT,
      occurred_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_evolution_events_kind_occurred ON evolution_events(kind, occurred_at)`,
    `CREATE INDEX IF NOT EXISTS idx_evolution_events_fingerprint ON evolution_events(fingerprint, occurred_at)`,
    `CREATE INDEX IF NOT EXISTS idx_evolution_events_created ON evolution_events(created_at)`,
    `CREATE TABLE IF NOT EXISTS evolution_clusters (
      id TEXT PRIMARY KEY,
      fingerprint TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL CHECK(kind IN ('error','behavior','performance')),
      category TEXT NOT NULL,
      name TEXT NOT NULL,
      severity TEXT NOT NULL CHECK(severity IN ('info','warning','error','critical')),
      summary TEXT NOT NULL,
      count INTEGER NOT NULL CHECK(count >= 0),
      affected_sessions INTEGER NOT NULL CHECK(affected_sessions >= 0),
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','ignored','resolved')),
      first_analyzed_at TEXT NOT NULL,
      last_analyzed_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_evolution_clusters_status ON evolution_clusters(status, kind, count)`,
    `CREATE TABLE IF NOT EXISTS evolution_proposals (
      id TEXT PRIMARY KEY,
      dedupe_key TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL CHECK(category IN ('error_fix','interaction','performance','memory','skill','workflow','config')),
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      rationale TEXT NOT NULL,
      recommendation TEXT NOT NULL,
      evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)),
      impact_score REAL NOT NULL DEFAULT 0,
      confidence REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','rejected','dismissed','verified','ineffective')),
      revision INTEGER NOT NULL DEFAULT 1,
      cluster_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      reviewed_at TEXT,
      review_note TEXT,
      verification_due_at TEXT,
      verification_result_json TEXT CHECK(verification_result_json IS NULL OR json_valid(verification_result_json))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_evolution_proposals_status ON evolution_proposals(status, impact_score DESC, created_at DESC)`,
    `CREATE TABLE IF NOT EXISTS evolution_analysis_runs (
      id TEXT PRIMARY KEY,
      trigger TEXT NOT NULL CHECK(trigger IN ('scheduled','manual')),
      status TEXT NOT NULL CHECK(status IN ('running','completed','failed')),
      started_at TEXT NOT NULL,
      completed_at TEXT,
      window_start TEXT NOT NULL,
      events_examined INTEGER NOT NULL DEFAULT 0,
      clusters_updated INTEGER NOT NULL DEFAULT 0,
      proposals_created INTEGER NOT NULL DEFAULT 0,
      summary TEXT NOT NULL DEFAULT '',
      error_message TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_evolution_analysis_runs_started ON evolution_analysis_runs(started_at DESC)`,
  ];
  const checksum = `sha256:${createHash('sha256').update(schema.join('\n')).digest('hex')}`;
  db.transaction(() => {
    const previous = db.get<{ checksum: string }>('SELECT checksum FROM schema_migrations WHERE migration_id = ?', [migrationId]);
    if (previous && previous.checksum !== checksum) throw new EvolutionStoreError('ASTRA_EVOLUTION_SCHEMA_CONFLICT', '进化反馈闭环迁移定义与账本不一致。');
    for (const statement of schema) db.execute(statement);
    const now = new Date().toISOString();
    db.execute('INSERT OR IGNORE INTO schema_migrations(migration_id, description, checksum, applied_at) VALUES (?, ?, ?, ?)', [migrationId, '自进化事件、聚类与优化提案账本', checksum, now]);
  });
  /** 既有账本按增量迁移补齐已执行动作字段，避免修改首个迁移校验和。 */
  const actionMigrationId = '20261223_evolution_applied_actions';
  const columns = db.select<{ name: string }>('PRAGMA table_info(evolution_proposals)');
  if (!columns.some((column) => column.name === 'applied_action_json')) {
    db.transaction(() => {
      db.execute('ALTER TABLE evolution_proposals ADD COLUMN applied_action_json TEXT CHECK(applied_action_json IS NULL OR json_valid(applied_action_json))');
      const now = new Date().toISOString();
      const actionChecksum = `sha256:${createHash('sha256').update(actionMigrationId).digest('hex')}`;
      db.execute('INSERT OR IGNORE INTO schema_migrations(migration_id, description, checksum, applied_at) VALUES (?, ?, ?, ?)', [actionMigrationId, '自进化提案已执行动作引用', actionChecksum, now]);
    });
  }
  // 旧提案的采纳、建任务及历史验证都不能反推出实际实施时间。
  const implementationMigrationId = '20261223_evolution_implementation_window';
  const implementationSchema = 'ALTER TABLE evolution_proposals ADD COLUMN implemented_at TEXT';
  const implementationReset = "UPDATE evolution_proposals SET verification_due_at = NULL, verification_result_json = NULL WHERE status = 'accepted' AND implemented_at IS NULL";
  const implementationChecksum = `sha256:${createHash('sha256')
    .update(implementationSchema + '\n' + implementationReset)
    .digest('hex')}`;
  db.transaction(() => {
    const previous = db.get<{ checksum: string }>('SELECT checksum FROM schema_migrations WHERE migration_id = ?', [implementationMigrationId]);
    if (previous && previous.checksum !== implementationChecksum) throw new EvolutionStoreError('ASTRA_EVOLUTION_SCHEMA_CONFLICT', '进化实施窗口迁移定义与账本不一致。');
    if (previous) return;
    if (!db.select<{ name: string }>('PRAGMA table_info(evolution_proposals)').some((column) => column.name === 'implemented_at')) db.execute(implementationSchema);
    db.execute(implementationReset);
    db.execute('INSERT INTO schema_migrations(migration_id, description, checksum, applied_at) VALUES (?, ?, ?, ?)', [implementationMigrationId, '自进化提案实际实施与观察窗口', implementationChecksum, new Date().toISOString()]);
  });
}

interface DbEventRow {
  id: string;
  kind: EvolutionEventKind;
  category: string;
  name: string;
  fingerprint: string;
  severity: EvolutionEventSeverity;
  source: string;
  message: string;
  detail_json: string;
  session_id: string | null;
  occurred_at: string;
  created_at: string;
}

interface DbClusterRow {
  id: string;
  fingerprint: string;
  kind: EvolutionEventKind;
  category: string;
  name: string;
  severity: EvolutionEventSeverity;
  summary: string;
  count: number;
  affected_sessions: number;
  first_seen_at: string;
  last_seen_at: string;
  status: EvolutionClusterStatus;
  first_analyzed_at: string;
  last_analyzed_at: string;
  created_at: string;
  updated_at: string;
}

interface DbProposalRow {
  id: string;
  dedupe_key: string;
  category: EvolutionProposalCategory;
  title: string;
  summary: string;
  rationale: string;
  recommendation: string;
  evidence_json: string;
  impact_score: number;
  confidence: number;
  status: EvolutionProposalStatus;
  revision: number;
  cluster_id: string | null;
  created_at: string;
  updated_at: string;
  reviewed_at: string | null;
  implemented_at: string | null;
  review_note: string | null;
  verification_due_at: string | null;
  verification_result_json: string | null;
  applied_action_json: string | null;
}

interface DbAnalysisRunRow {
  id: string;
  trigger: 'scheduled' | 'manual';
  status: 'running' | 'completed' | 'failed';
  started_at: string;
  completed_at: string | null;
  window_start: string;
  events_examined: number;
  clusters_updated: number;
  proposals_created: number;
  summary: string;
  error_message: string | null;
}

function truncate(value: string, maximum: number): string {
  return value.length <= maximum ? value : `${value.slice(0, maximum)}…`;
}

function parseJsonObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function parseJsonArray(value: string): unknown[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function mapEventRow(row: DbEventRow): EvolutionEventRecord {
  return {
    id: row.id,
    kind: row.kind,
    category: row.category,
    name: row.name,
    fingerprint: row.fingerprint,
    severity: row.severity,
    source: row.source,
    message: row.message,
    detail: parseJsonObject(row.detail_json),
    sessionId: row.session_id,
    occurredAt: row.occurred_at,
    createdAt: row.created_at,
  };
}

function mapClusterRow(row: DbClusterRow): EvolutionClusterRecord {
  return {
    id: row.id,
    fingerprint: row.fingerprint,
    kind: row.kind,
    category: row.category,
    name: row.name,
    severity: row.severity,
    summary: row.summary,
    count: row.count,
    affectedSessions: row.affected_sessions,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    status: row.status,
    firstAnalyzedAt: row.first_analyzed_at,
    lastAnalyzedAt: row.last_analyzed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapProposalRow(row: DbProposalRow): EvolutionProposalRecord {
  return {
    id: row.id,
    dedupeKey: row.dedupe_key,
    category: row.category,
    title: row.title,
    summary: row.summary,
    rationale: row.rationale,
    recommendation: row.recommendation,
    evidence: parseJsonArray(row.evidence_json),
    impactScore: row.impact_score,
    confidence: row.confidence,
    status: row.status,
    revision: row.revision,
    clusterId: row.cluster_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    reviewedAt: row.reviewed_at,
    implementedAt: row.implemented_at,
    canMarkImplemented: row.status === 'accepted' && !row.implemented_at && canVerifyEvidence(row.category, parseJsonArray(row.evidence_json)),
    reviewNote: row.review_note,
    verificationDueAt: row.verification_due_at,
    verificationResult: row.verification_result_json ? parseJsonObject(row.verification_result_json) : null,
    appliedAction: row.applied_action_json ? (parseJsonObject(row.applied_action_json) as unknown as EvolutionAppliedAction) : null,
  };
}

function mapAnalysisRunRow(row: DbAnalysisRunRow): EvolutionAnalysisRunRecord {
  return {
    id: row.id,
    trigger: row.trigger,
    status: row.status,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    windowStart: row.window_start,
    eventsExamined: row.events_examined,
    clustersUpdated: row.clusters_updated,
    proposalsCreated: row.proposals_created,
    summary: row.summary,
    errorMessage: row.error_message,
  };
}

const eventSelect = 'SELECT id, kind, category, name, fingerprint, severity, source, message, detail_json, session_id, occurred_at, created_at FROM evolution_events';
const clusterSelect = 'SELECT id, fingerprint, kind, category, name, severity, summary, count, affected_sessions, first_seen_at, last_seen_at, status, first_analyzed_at, last_analyzed_at, created_at, updated_at FROM evolution_clusters';
const proposalSelect =
  'SELECT id, dedupe_key, category, title, summary, rationale, recommendation, evidence_json, impact_score, confidence, status, revision, cluster_id, created_at, updated_at, reviewed_at, review_note, verification_due_at, verification_result_json, applied_action_json, implemented_at FROM evolution_proposals';
const analysisRunSelect = 'SELECT id, trigger, status, started_at, completed_at, window_start, events_examined, clusters_updated, proposals_created, summary, error_message FROM evolution_analysis_runs';

type EvolutionAiEnrichment = NonNullable<UpsertEvolutionProposalInput['aiEnrichment']>;
const aiRootMarkers = ['模型根因分析：', '模型根因假设（历史分析，供参考）：'];
const aiPlanMarkers = ['模型行动方案：', '模型行动建议（历史分析，供参考）：'];
const aiVerificationMarkers = ['验证建议：', '模型验证建议（供参考）：'];

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function ruleEvidenceIdentity(category: EvolutionProposalCategory, dedupeKey: string, evidence: unknown[]): string | null {
  const item = recordOf(evidence[0]);
  const key =
    item.type === 'error_cluster'
      ? item.fingerprint
      : item.type === 'behavior_pattern' || item.type === 'behavior_repetition' || item.type === 'behavior_duration'
        ? item.name
        : item.type === 'skill_usage'
          ? item.skillId
          : item.type === 'workflow_delivery'
            ? item.worstMode
            : item.type === 'verified_proposal'
              ? item.proposalId
              : null;
  return typeof key === 'string' && key.length > 0 ? JSON.stringify([category, dedupeKey, item.type, key]) : null;
}

function splitAiParts(text: string, markerGroups: string[][]): { rule: string; parts: string[] } {
  const paragraphs = text.split('\n\n');
  const parts = markerGroups.map((markers) => paragraphs.flatMap((paragraph) => markers.flatMap((marker) => (paragraph.startsWith(marker) ? [paragraph.slice(marker.length)] : []))).at(-1) ?? '');
  return { rule: paragraphs.filter((paragraph) => !markerGroups.flat().some((marker) => paragraph.startsWith(marker))).join('\n\n'), parts };
}

function prepareProposalFacts(input: UpsertEvolutionProposalInput, existing: DbProposalRow | undefined, now: string): { rationale: string; recommendation: string; evidenceJson: string } {
  const ruleEvidence = input.evidence.filter((item) => recordOf(item).type !== 'ai_enrichment');
  const identity = ruleEvidenceIdentity(input.category, input.dedupeKey, ruleEvidence);
  const rationale = splitAiParts(input.rationale, [aiRootMarkers]);
  const recommendation = splitAiParts(input.recommendation, [aiPlanMarkers, aiVerificationMarkers]);
  let enrichment: (EvolutionAiEnrichment & { analyzedAt: string }) | null = null;
  if (identity && input.aiEnrichment) enrichment = { ...input.aiEnrichment, analyzedAt: now };
  else if (identity && existing) {
    const previousEvidence = parseJsonArray(existing.evidence_json);
    if (identity === ruleEvidenceIdentity(existing.category, existing.dedupe_key, previousEvidence)) {
      const stored = previousEvidence.map(recordOf).find((item) => item.type === 'ai_enrichment' && item.identity === identity);
      if (stored && typeof stored.analyzedAt === 'string') {
        const text = (value: unknown) => (typeof value === 'string' ? value : '');
        enrichment = { rootCause: text(stored.rootCause), actionPlan: text(stored.actionPlan), verification: text(stored.verification), analyzedAt: stored.analyzedAt };
      } else {
        // 兼容旧版本已保存的附加段，随后改为结构化数据，不再重复拼接。
        const rootCause = splitAiParts(existing.rationale, [aiRootMarkers]).parts[0] ?? '';
        const [actionPlan = '', verification = ''] = splitAiParts(existing.recommendation, [aiPlanMarkers, aiVerificationMarkers]).parts;
        if (rootCause || actionPlan) enrichment = { rootCause, actionPlan, verification, analyzedAt: existing.updated_at };
      }
    }
  }
  if (identity && enrichment) {
    const bounded = {
      type: 'ai_enrichment',
      identity,
      analyzedAt: enrichment.analyzedAt,
      rootCause: truncate(enrichment.rootCause, 800),
      actionPlan: truncate(enrichment.actionPlan, 1600),
      verification: truncate(enrichment.verification, 600),
    };
    const evidenceJson = JSON.stringify([...ruleEvidence, bounded]);
    if (evidenceJson.length <= 32_000) {
      return {
        rationale: [rationale.rule, bounded.rootCause ? `${aiRootMarkers[1]}${bounded.rootCause}` : ''].filter(Boolean).join('\n\n'),
        recommendation: [recommendation.rule, bounded.actionPlan ? `${aiPlanMarkers[1]}${bounded.actionPlan}` : '', bounded.verification ? `${aiVerificationMarkers[1]}${bounded.verification}` : ''].filter(Boolean).join('\n\n'),
        evidenceJson,
      };
    }
  }
  const evidenceJson = JSON.stringify(ruleEvidence);
  if (evidenceJson.length > 32_000) throw new EvolutionStoreError('ASTRA_EVOLUTION_INVALID_ARGUMENT', '提案证据超过存储上限。');
  return { rationale: rationale.rule, recommendation: recommendation.rule, evidenceJson };
}

export class EvolutionRepository {
  constructor(
    private readonly db: AstraDatabasePort,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  recordEvent(input: RecordEvolutionEventInput): EvolutionEventRecord {
    const name = input.name.trim();
    if (!name || name.length > 160) throw new EvolutionStoreError('ASTRA_EVOLUTION_INVALID_ARGUMENT', '事件名称必须为 1-160 个字符。');
    if (!evolutionEventKinds.includes(input.kind)) throw new EvolutionStoreError('ASTRA_EVOLUTION_INVALID_ARGUMENT', '未知的事件类型。');
    const occurredAt = input.occurredAt && Number.isFinite(Date.parse(input.occurredAt)) ? new Date(input.occurredAt).toISOString() : this.now();
    const createdAt = this.now();
    const category = truncate((input.category ?? 'general').trim() || 'general', 80);
    const message = truncate((input.message ?? '').replace(/\s+/gu, ' ').trim(), 1000);
    const fingerprint = input.fingerprint ?? evolutionEventFingerprint({ kind: input.kind, category, name, message });
    const detailText = JSON.stringify(input.detail ?? {});
    const detailJson = detailText.length <= 16_000 ? detailText : JSON.stringify({ truncated: true });
    const record: EvolutionEventRecord = {
      id: `evo_event_${randomId(16)}`,
      kind: input.kind,
      category,
      name: truncate(name, 160),
      fingerprint,
      severity: input.severity && evolutionEventSeverities.includes(input.severity) ? input.severity : input.kind === 'error' ? 'error' : 'info',
      source: truncate((input.source ?? 'local').trim() || 'local', 80),
      message,
      detail: parseJsonObject(detailJson),
      sessionId: input.sessionId ? truncate(input.sessionId, 120) : null,
      occurredAt,
      createdAt,
    };
    this.db.execute(
      `INSERT INTO evolution_events (id, kind, category, name, fingerprint, severity, source, message, detail_json, session_id, occurred_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [record.id, record.kind, record.category, record.name, record.fingerprint, record.severity, record.source, record.message, detailJson, record.sessionId, record.occurredAt, record.createdAt],
    );
    return record;
  }

  listEvents(input: { kind?: EvolutionEventKind; limit?: number; since?: string } = {}): EvolutionEventRecord[] {
    const clauses: string[] = [];
    const params: SqlValue[] = [];
    if (input.kind) {
      clauses.push('kind = ?');
      params.push(input.kind);
    }
    if (input.since) {
      clauses.push('occurred_at >= ?');
      params.push(input.since);
    }
    const limit = Math.max(1, Math.min(input.limit ?? 100, 1000));
    params.push(limit);
    return this.db.select<DbEventRow>(`${eventSelect}${clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''} ORDER BY occurred_at DESC, id DESC LIMIT ?`, params).map(mapEventRow);
  }

  listEventsForAnalysis(since: string, limit = 20_000): EvolutionEventRecord[] {
    return this.db.select<DbEventRow>(`${eventSelect} WHERE occurred_at >= ? ORDER BY occurred_at DESC, id DESC LIMIT ?`, [since, limit]).reverse().map(mapEventRow);
  }

  listEventsInRange(since: string, until: string, limit = 20_000): EvolutionEventRecord[] {
    return this.db.select<DbEventRow>(`${eventSelect} WHERE occurred_at >= ? AND occurred_at < ? ORDER BY occurred_at DESC, id DESC LIMIT ?`, [since, until, limit]).reverse().map(mapEventRow);
  }

  deleteEventsOlderThan(before: string): number {
    const row = this.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM evolution_events WHERE occurred_at < ?', [before]);
    this.db.execute('DELETE FROM evolution_events WHERE occurred_at < ?', [before]);
    return row?.count ?? 0;
  }

  clearEvents(): number {
    const row = this.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM evolution_events');
    this.db.execute('DELETE FROM evolution_events');
    return row?.count ?? 0;
  }

  upsertCluster(input: UpsertEvolutionClusterInput): EvolutionClusterRecord {
    const existing = this.db.get<DbClusterRow>(`${clusterSelect} WHERE fingerprint = ?`, [input.fingerprint]);
    const createdAt = existing?.created_at ?? input.analyzedAt;
    const updatedAt = input.analyzedAt;
    if (existing) {
      this.db.execute(`UPDATE evolution_clusters SET kind = ?, category = ?, name = ?, severity = ?, summary = ?, count = ?, affected_sessions = ?, first_seen_at = ?, last_seen_at = ?, last_analyzed_at = ?, updated_at = ? WHERE id = ?`, [
        input.kind,
        input.category,
        input.name,
        input.severity,
        truncate(input.summary, 1000),
        input.count,
        input.affectedSessions,
        input.firstSeenAt,
        input.lastSeenAt,
        input.analyzedAt,
        updatedAt,
        existing.id,
      ]);
    } else {
      this.db.execute(
        `INSERT INTO evolution_clusters (id, fingerprint, kind, category, name, severity, summary, count, affected_sessions, first_seen_at, last_seen_at, status, first_analyzed_at, last_analyzed_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
        [
          `evo_cluster_${randomId(16)}`,
          input.fingerprint,
          input.kind,
          input.category,
          truncate(input.name, 160),
          input.severity,
          truncate(input.summary, 1000),
          input.count,
          input.affectedSessions,
          input.firstSeenAt,
          input.lastSeenAt,
          input.analyzedAt,
          input.analyzedAt,
          createdAt,
          updatedAt,
        ],
      );
    }
    return mapClusterRow(this.db.get<DbClusterRow>(`${clusterSelect} WHERE fingerprint = ?`, [input.fingerprint])!);
  }

  listClusters(input: { status?: EvolutionClusterStatus; limit?: number } = {}): EvolutionClusterRecord[] {
    const limit = Math.max(1, Math.min(input.limit ?? 200, 500));
    const rows = input.status
      ? this.db.select<DbClusterRow>(`${clusterSelect} WHERE status = ? ORDER BY last_seen_at DESC, count DESC LIMIT ?`, [input.status, limit])
      : this.db.select<DbClusterRow>(`${clusterSelect} ORDER BY last_seen_at DESC, count DESC LIMIT ?`, [limit]);
    return rows.map(mapClusterRow);
  }

  setClusterStatus(id: string, status: EvolutionClusterStatus): EvolutionClusterRecord {
    if (!evolutionClusterStatuses.includes(status)) throw new EvolutionStoreError('ASTRA_EVOLUTION_INVALID_ARGUMENT', '未知的聚类状态。');
    const existing = this.db.get<DbClusterRow>(`${clusterSelect} WHERE id = ?`, [id]);
    if (!existing) throw new EvolutionStoreError('ASTRA_EVOLUTION_NOT_FOUND', '聚类不存在。');
    this.db.execute('UPDATE evolution_clusters SET status = ?, updated_at = ? WHERE id = ?', [status, this.now(), id]);
    return mapClusterRow(this.db.get<DbClusterRow>(`${clusterSelect} WHERE id = ?`, [id])!);
  }

  listProposals(input: { status?: EvolutionProposalStatus; limit?: number; offset?: number } = {}): EvolutionProposalRecord[] {
    const limit = Math.max(1, Math.min(input.limit ?? 200, 500));
    const offset = Number.isSafeInteger(input.offset) ? Math.max(0, input.offset!) : 0;
    const rows = input.status
      ? this.db.select<DbProposalRow>(`${proposalSelect} WHERE status = ? ORDER BY impact_score DESC, created_at DESC, id DESC LIMIT ? OFFSET ?`, [input.status, limit, offset])
      : this.db.select<DbProposalRow>(`${proposalSelect} ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'accepted' THEN 1 ELSE 2 END, impact_score DESC, created_at DESC, id DESC LIMIT ? OFFSET ?`, [limit, offset]);
    return rows.map(mapProposalRow);
  }

  /** 从持久化验证结果恢复尚未生成记忆提案的候选，已审核过的记忆提案不重复创建。 */
  listVerifiedProposalsAwaitingMemory(limit = 500): EvolutionProposalRecord[] {
    const rows = this.db.select<DbProposalRow>(
      `${proposalSelect} WHERE status = 'verified' AND category <> 'memory' AND implemented_at IS NOT NULL
       AND json_extract(verification_result_json, '$.outcome') = 'verified'
       AND NOT EXISTS (SELECT 1 FROM evolution_proposals AS memory WHERE memory.dedupe_key = 'memory:' || evolution_proposals.dedupe_key)
       ORDER BY impact_score DESC, created_at DESC, id DESC LIMIT ?`,
      [Math.max(1, Math.min(limit, 500))],
    );
    return rows.map(mapProposalRow);
  }

  listDueVerifications(now: string, limit = 500): EvolutionProposalRecord[] {
    return this.db
      .select<DbProposalRow>(
        `${proposalSelect} WHERE status = 'accepted' AND implemented_at IS NOT NULL AND verification_due_at IS NOT NULL AND verification_due_at <= ?
       ORDER BY verification_due_at ASC, id ASC LIMIT ?`,
        [now, Math.max(1, Math.min(limit, 500))],
      )
      .map(mapProposalRow);
  }

  getProposal(id: string): EvolutionProposalRecord | undefined {
    const row = this.db.get<DbProposalRow>(`${proposalSelect} WHERE id = ?`, [id]);
    return row ? mapProposalRow(row) : undefined;
  }

  /** 使用唯一键直接读取，不受展示列表的数量上限影响。 */
  getProposalByDedupeKey(dedupeKey: string): EvolutionProposalRecord | undefined {
    const row = this.db.get<DbProposalRow>(`${proposalSelect} WHERE dedupe_key = ?`, [dedupeKey]);
    return row ? mapProposalRow(row) : undefined;
  }

  upsertProposal(input: UpsertEvolutionProposalInput, now = this.now()): { proposal: EvolutionProposalRecord; created: boolean } {
    const existing = this.db.get<DbProposalRow>(`${proposalSelect} WHERE dedupe_key = ?`, [input.dedupeKey]);
    if (existing && existing.status !== 'pending') return { proposal: mapProposalRow(existing), created: false };
    const facts = prepareProposalFacts(input, existing, now);
    if (existing) {
      const revision = existing.revision + 1;
      this.db.execute(
        `UPDATE evolution_proposals SET category = ?, title = ?, summary = ?, rationale = ?, recommendation = ?, evidence_json = ?, impact_score = ?, confidence = ?, cluster_id = ?, verification_due_at = ?, revision = ?, updated_at = ? WHERE id = ? AND revision = ?`,
        [
          input.category,
          truncate(input.title, 200),
          truncate(input.summary, 1000),
          truncate(facts.rationale, 2000),
          truncate(facts.recommendation, 4000),
          facts.evidenceJson,
          input.impactScore,
          input.confidence,
          input.clusterId ?? null,
          null,
          revision,
          now,
          existing.id,
          existing.revision,
        ],
      );
      return { proposal: mapProposalRow(this.db.get<DbProposalRow>(`${proposalSelect} WHERE id = ?`, [existing.id])!), created: false };
    }
    const id = `evo_proposal_${randomId(16)}`;
    this.db.execute(
      `INSERT INTO evolution_proposals (id, dedupe_key, category, title, summary, rationale, recommendation, evidence_json, impact_score, confidence, status, revision, cluster_id, created_at, updated_at, verification_due_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 1, ?, ?, ?, ?)`,
      [
        id,
        input.dedupeKey,
        input.category,
        truncate(input.title, 200),
        truncate(input.summary, 1000),
        truncate(facts.rationale, 2000),
        truncate(facts.recommendation, 4000),
        facts.evidenceJson,
        input.impactScore,
        input.confidence,
        input.clusterId ?? null,
        now,
        now,
        null,
      ],
    );
    return { proposal: mapProposalRow(this.db.get<DbProposalRow>(`${proposalSelect} WHERE id = ?`, [id])!), created: true };
  }

  reviewProposal(id: string, expectedRevision: number, status: EvolutionProposalStatus, note: string | null, now = this.now()): EvolutionProposalRecord {
    if (!evolutionProposalStatuses.includes(status)) throw new EvolutionStoreError('ASTRA_EVOLUTION_INVALID_ARGUMENT', '未知的提案状态。');
    return this.db.transaction(() => {
      const existing = this.db.get<DbProposalRow>(`${proposalSelect} WHERE id = ?`, [id]);
      if (!existing) throw new EvolutionStoreError('ASTRA_EVOLUTION_NOT_FOUND', '提案不存在。');
      if (existing.revision !== expectedRevision) {
        throw new EvolutionStoreError('ASTRA_EVOLUTION_REVISION_CONFLICT', '提案已被更新，请重新加载后再操作。', { expectedRevision, actualRevision: existing.revision });
      }
      const reviewedAt = ['accepted', 'rejected', 'dismissed', 'verified', 'ineffective'].includes(status) ? now : null;
      const nextRevision = existing.revision + 1;
      // 采纳仅审核建议；重新开启审核时不继承历史实施或验证事实。
      const restarting = status === 'accepted' && existing.status !== 'accepted';
      const verificationDueAt = status === 'accepted' && !restarting ? existing.verification_due_at : null;
      this.db.execute(
        `UPDATE evolution_proposals SET status = ?, revision = ?, reviewed_at = COALESCE(?, reviewed_at), review_note = ?, verification_due_at = ?, implemented_at = ?, verification_result_json = ?, updated_at = ? WHERE id = ? AND revision = ?`,
        [
          status,
          nextRevision,
          reviewedAt,
          note ? truncate(note, 1000) : existing.review_note,
          verificationDueAt,
          restarting ? null : existing.implemented_at,
          restarting ? null : existing.verification_result_json,
          now,
          id,
          expectedRevision,
        ],
      );
      return mapProposalRow(this.db.get<DbProposalRow>(`${proposalSelect} WHERE id = ?`, [id])!);
    });
  }

  /** 采纳建议后记录实际生成的任务引用；重复请求返回同一任务，不再创建新任务。 */
  recordAppliedAction(id: string, expectedRevision: number, action: EvolutionAppliedAction, now = this.now()): EvolutionProposalRecord {
    return this.db.transaction(() => {
      const existing = this.db.get<DbProposalRow>(`${proposalSelect} WHERE id = ?`, [id]);
      if (!existing) throw new EvolutionStoreError('ASTRA_EVOLUTION_NOT_FOUND', '提案不存在。');
      if (existing.revision !== expectedRevision) {
        throw new EvolutionStoreError('ASTRA_EVOLUTION_REVISION_CONFLICT', '提案已被更新，请重新加载后再操作。', { expectedRevision, actualRevision: existing.revision });
      }
      const nextRevision = existing.revision + 1;
      const nextStatus = existing.status === 'pending' ? 'accepted' : existing.status;
      this.db.execute(`UPDATE evolution_proposals SET status = ?, revision = ?, reviewed_at = COALESCE(reviewed_at, ?), applied_action_json = ?, verification_due_at = ?, updated_at = ? WHERE id = ? AND revision = ?`, [
        nextStatus,
        nextRevision,
        now,
        JSON.stringify(action),
        existing.implemented_at ? existing.verification_due_at : null,
        now,
        id,
        expectedRevision,
      ]);
      return mapProposalRow(this.db.get<DbProposalRow>(`${proposalSelect} WHERE id = ?`, [id])!);
    });
  }

  /** 用户确认实际实施：独立于采纳和任务创建，重复请求不重置实施时间。 */
  markProposalImplemented(id: string, expectedRevision: number, baseline: Record<string, unknown>, now = this.now()): EvolutionProposalRecord {
    return this.db.transaction(() => {
      const existing = this.db.get<DbProposalRow>(`${proposalSelect} WHERE id = ?`, [id]);
      if (!existing) throw new EvolutionStoreError('ASTRA_EVOLUTION_NOT_FOUND', '提案不存在。');
      if (existing.implemented_at) return mapProposalRow(existing);
      if (existing.revision !== expectedRevision) {
        throw new EvolutionStoreError('ASTRA_EVOLUTION_REVISION_CONFLICT', '提案已被更新，请重新加载后再操作。', { expectedRevision, actualRevision: existing.revision });
      }
      if (!mapProposalRow(existing).canMarkImplemented) throw new EvolutionStoreError('ASTRA_EVOLUTION_INVALID_ARGUMENT', '当前提案不支持自动效果验证，或尚未采纳。');
      const dueAt = new Date(Date.parse(now) + 7 * 86_400_000).toISOString();
      this.db.execute('UPDATE evolution_proposals SET implemented_at = ?, verification_due_at = ?, verification_result_json = ?, revision = ?, updated_at = ? WHERE id = ? AND revision = ?', [
        now,
        dueAt,
        JSON.stringify({ ...baseline, implementedAt: now, outcome: 'observing' }),
        existing.revision + 1,
        now,
        id,
        expectedRevision,
      ]);
      return mapProposalRow(this.db.get<DbProposalRow>(`${proposalSelect} WHERE id = ?`, [id])!);
    });
  }

  /** 周期分析回写验证结论；待提案不经过此入口，验证状态只来自效果对比。 */
  recordProposalVerification(id: string, input: { status: 'accepted' | 'verified' | 'ineffective'; result: Record<string, unknown>; nextDueAt: string | null; now?: string }): EvolutionProposalRecord {
    const now = input.now ?? this.now();
    return this.db.transaction(() => {
      const existing = this.db.get<DbProposalRow>(`${proposalSelect} WHERE id = ?`, [id]);
      if (!existing) throw new EvolutionStoreError('ASTRA_EVOLUTION_NOT_FOUND', '提案不存在。');
      if (existing.status !== 'accepted' || !existing.implemented_at) throw new EvolutionStoreError('ASTRA_EVOLUTION_INVALID_ARGUMENT', '提案尚未实施，无法自动验证。');
      const nextRevision = existing.revision + 1;
      this.db.execute(`UPDATE evolution_proposals SET status = ?, revision = ?, verification_result_json = ?, verification_due_at = ?, updated_at = ? WHERE id = ?`, [
        input.status,
        nextRevision,
        JSON.stringify(input.result),
        input.nextDueAt,
        now,
        id,
      ]);
      return mapProposalRow(this.db.get<DbProposalRow>(`${proposalSelect} WHERE id = ?`, [id])!);
    });
  }

  startAnalysisRun(input: { trigger: 'scheduled' | 'manual'; windowStart: string }): EvolutionAnalysisRunRecord {
    const record: EvolutionAnalysisRunRecord = {
      id: `evo_analysis_${randomId(16)}`,
      trigger: input.trigger,
      status: 'running',
      startedAt: this.now(),
      completedAt: null,
      windowStart: input.windowStart,
      eventsExamined: 0,
      clustersUpdated: 0,
      proposalsCreated: 0,
      summary: '',
      errorMessage: null,
    };
    this.db.execute(
      `INSERT INTO evolution_analysis_runs (id, trigger, status, started_at, completed_at, window_start, events_examined, clusters_updated, proposals_created, summary, error_message)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [record.id, record.trigger, record.status, record.startedAt, record.completedAt, record.windowStart, record.eventsExamined, record.clustersUpdated, record.proposalsCreated, record.summary, record.errorMessage],
    );
    return record;
  }

  finishAnalysisRun(id: string, input: { status: 'completed' | 'failed'; eventsExamined: number; clustersUpdated: number; proposalsCreated: number; summary: string; errorMessage?: string | null }): EvolutionAnalysisRunRecord {
    const completedAt = this.now();
    this.db.execute(`UPDATE evolution_analysis_runs SET status = ?, completed_at = ?, events_examined = ?, clusters_updated = ?, proposals_created = ?, summary = ?, error_message = ? WHERE id = ?`, [
      input.status,
      completedAt,
      input.eventsExamined,
      input.clustersUpdated,
      input.proposalsCreated,
      truncate(input.summary, 2000),
      input.errorMessage ? truncate(input.errorMessage, 1000) : null,
      id,
    ]);
    return mapAnalysisRunRow(this.db.get<DbAnalysisRunRow>(`${analysisRunSelect} WHERE id = ?`, [id])!);
  }

  listAnalysisRuns(limit = 20): EvolutionAnalysisRunRecord[] {
    return this.db.select<DbAnalysisRunRow>(`${analysisRunSelect} ORDER BY started_at DESC, id DESC LIMIT ?`, [Math.max(1, Math.min(limit, 100))]).map(mapAnalysisRunRow);
  }

  stats(): EvolutionStats {
    const eventCounts: Record<EvolutionEventKind, number> = { error: 0, behavior: 0, performance: 0 };
    for (const row of this.db.select<{ kind: EvolutionEventKind; count: number }>('SELECT kind, COUNT(*) AS count FROM evolution_events GROUP BY kind')) eventCounts[row.kind] = row.count;
    const yesterday = new Date(Date.parse(this.now()) - 86_400_000).toISOString();
    const recent = this.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM evolution_events WHERE occurred_at >= ?', [yesterday]);
    const active = this.db.get<{ count: number }>("SELECT COUNT(*) AS count FROM evolution_clusters WHERE status = 'active'");
    const pending = this.db.get<{ count: number }>("SELECT COUNT(*) AS count FROM evolution_proposals WHERE status = 'pending'");
    const total = this.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM evolution_proposals');
    return {
      eventCounts,
      eventsLast24Hours: recent?.count ?? 0,
      activeClusters: active?.count ?? 0,
      pendingProposals: pending?.count ?? 0,
      totalProposals: total?.count ?? 0,
    };
  }
}
