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
  reviewNote: string | null;
  verificationDueAt: string | null;
  verificationResult: Record<string, unknown> | null;
  appliedAction: EvolutionAppliedAction | null;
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
  'SELECT id, dedupe_key, category, title, summary, rationale, recommendation, evidence_json, impact_score, confidence, status, revision, cluster_id, created_at, updated_at, reviewed_at, review_note, verification_due_at, verification_result_json, applied_action_json FROM evolution_proposals';
const analysisRunSelect = 'SELECT id, trigger, status, started_at, completed_at, window_start, events_examined, clusters_updated, proposals_created, summary, error_message FROM evolution_analysis_runs';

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

  listProposals(input: { status?: EvolutionProposalStatus; limit?: number } = {}): EvolutionProposalRecord[] {
    const limit = Math.max(1, Math.min(input.limit ?? 200, 500));
    const rows = input.status
      ? this.db.select<DbProposalRow>(`${proposalSelect} WHERE status = ? ORDER BY impact_score DESC, created_at DESC LIMIT ?`, [input.status, limit])
      : this.db.select<DbProposalRow>(`${proposalSelect} ORDER BY impact_score DESC, created_at DESC LIMIT ?`, [limit]);
    return rows.map(mapProposalRow);
  }

  /** 从持久化验证结果恢复尚未生成记忆提案的候选，已审核过的记忆提案不重复创建。 */
  listVerifiedProposalsAwaitingMemory(limit = 500): EvolutionProposalRecord[] {
    const rows = this.db.select<DbProposalRow>(
      `${proposalSelect} WHERE status = 'verified' AND category <> 'memory'
       AND json_extract(verification_result_json, '$.outcome') = 'verified'
       AND NOT EXISTS (SELECT 1 FROM evolution_proposals AS memory WHERE memory.dedupe_key = 'memory:' || evolution_proposals.dedupe_key)
       ORDER BY impact_score DESC, created_at DESC, id DESC LIMIT ?`,
      [Math.max(1, Math.min(limit, 500))],
    );
    return rows.map(mapProposalRow);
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
    const evidenceJson = JSON.stringify(input.evidence).slice(0, 32_000);
    if (existing) {
      if (existing.status !== 'pending') return { proposal: mapProposalRow(existing), created: false };
      const revision = existing.revision + 1;
      this.db.execute(
        `UPDATE evolution_proposals SET category = ?, title = ?, summary = ?, rationale = ?, recommendation = ?, evidence_json = ?, impact_score = ?, confidence = ?, cluster_id = ?, verification_due_at = ?, revision = ?, updated_at = ? WHERE id = ? AND revision = ?`,
        [
          input.category,
          truncate(input.title, 200),
          truncate(input.summary, 1000),
          truncate(input.rationale, 2000),
          truncate(input.recommendation, 4000),
          evidenceJson,
          input.impactScore,
          input.confidence,
          input.clusterId ?? null,
          input.verificationDueAt ?? null,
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
        truncate(input.rationale, 2000),
        truncate(input.recommendation, 4000),
        evidenceJson,
        input.impactScore,
        input.confidence,
        input.clusterId ?? null,
        now,
        now,
        input.verificationDueAt ?? null,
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
      // 显式采纳开启新的观察窗口，不沿用待审核提案的旧截止日。
      const verificationDueAt = status === 'accepted' && existing.status !== 'accepted' ? new Date(Date.parse(now) + 7 * 86_400_000).toISOString() : status === 'accepted' ? existing.verification_due_at : null;
      this.db.execute(`UPDATE evolution_proposals SET status = ?, revision = ?, reviewed_at = COALESCE(?, reviewed_at), review_note = ?, verification_due_at = ?, updated_at = ? WHERE id = ? AND revision = ?`, [
        status,
        nextRevision,
        reviewedAt,
        note ? truncate(note, 1000) : existing.review_note,
        verificationDueAt,
        now,
        id,
        expectedRevision,
      ]);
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
        null,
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
