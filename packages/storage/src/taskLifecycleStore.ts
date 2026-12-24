import { createHash } from 'node:crypto';
import type { TaskLifecycleSnapshot, TaskLifecycleCommandInput, TaskLifecycleState, TaskManagementStatusConfig, TaskExecutionProgress } from '@astra/shared';
import type { AstraDatabasePort } from './databasePort.js';

type Row = { task_id: string; state: TaskLifecycleState; revision: number; changed_at: string; legacy_status: string | null; legacy_review_reason: TaskLifecycleSnapshot['legacyReviewReason'] | null };
type TaskRow = { id: string; project_id: string; management_status: string; status: string; updated_at: string; archived: number };
const schemaId = '20261224_0001_task_lifecycle_v1';
/** 数据回填发生在 Core 完成旧设置统一后，不属于 SQLite 结构迁移。 */
const backfillKey = 'task.lifecycle.legacy-backfill.v1';
const schema = [
  `CREATE TABLE IF NOT EXISTS task_lifecycle (
    task_id TEXT PRIMARY KEY REFERENCES tasks(id),
    state TEXT NOT NULL CHECK(state IN ('open','completed','cancelled','legacy_review')),
    revision INTEGER NOT NULL CHECK(revision >= 1), changed_at TEXT NOT NULL,
    legacy_status TEXT, legacy_review_reason TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS task_lifecycle_transitions (
    command_id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
    from_state TEXT NOT NULL, to_state TEXT NOT NULL,
    from_revision INTEGER NOT NULL, to_revision INTEGER NOT NULL CHECK(to_revision = from_revision + 1),
    input_digest TEXT NOT NULL, actor_id TEXT NOT NULL, changed_at TEXT NOT NULL,
    UNIQUE(task_id,to_revision)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_task_lifecycle_state ON task_lifecycle(state, task_id)',
];
function checksum(value: string): string {
  return 'sha256:' + createHash('sha256').update(value).digest('hex');
}
function ledger(db: AstraDatabasePort, id: string, digest: string): boolean {
  const row = db.get<{ checksum: string }>('SELECT checksum FROM schema_migrations WHERE migration_id = ?', [id]);
  if (row && row.checksum !== digest) throw new Error('任务生命周期迁移账本不匹配。');
  return Boolean(row);
}
function recordMigration(db: AstraDatabasePort, id: string, digest: string): void {
  db.execute('INSERT INTO schema_migrations(migration_id,description,checksum,applied_at) VALUES(?,?,?,?)', [id, '任务生命周期独立事实', digest, new Date().toISOString()]);
}
export function migrateTaskLifecycleSchema(db: AstraDatabasePort): void {
  db.transaction(() => {
    const digest = checksum(schema.join(';'));
    const exists = ledger(db, schemaId, digest);
    for (const sql of schema) db.execute(sql);
    if (!exists) recordMigration(db, schemaId, digest);
  });
}
/** 旧状态受历史自动迁移、标签重命名和自动化影响，无法证明最终验收；所有歧义保留待核对。 */
export function backfillTaskLifecycles(
  db: AstraDatabasePort,
  config: TaskManagementStatusConfig,
  archive?: {
    configurations?: Record<string, TaskManagementStatusConfig>;
    replacements?: Record<string, Record<string, string>>;
    canonicalReplacements?: Record<string, string>;
  } | null,
): boolean {
  return db.transaction(() => {
    const digest = checksum('conservative-legacy-v1:known-nonterminal-open;archived-terminal-or-unknown-review;no-effects');
    // Core 启动时 schema_migrations 已有降级写围栏；不能重新开启围栏来登记业务数据回填。
    const previous = db.get<{ value_json: string }>('SELECT value_json FROM settings WHERE key=?', [backfillKey]);
    if (previous) {
      const marker = JSON.parse(previous.value_json) as { checksum?: unknown };
      if (marker.checksum !== digest) throw new Error('任务生命周期回填账本不匹配。');
      return false;
    }
    const known = new Set(config.statuses.map((status) => status.id));
    const terminal = new Set([config.roles.completedStatusId, config.roles.cancelledStatusId, 'completed', 'cancelled']);
    const rows = db.select<TaskRow>('SELECT id,project_id,management_status,status,updated_at,archived FROM tasks WHERE deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM task_lifecycle l WHERE l.task_id=tasks.id)');
    for (const row of rows) {
      const archivedRoles = archive?.configurations?.[row.project_id]?.roles;
      // 归档身份可被以前的设置迁移映射到现标签；历史终态不能据现角色直接推断为开放。
      const legacyTerminal = [archivedRoles?.completedStatusId, archivedRoles?.cancelledStatusId]
        .filter((value): value is string => typeof value === 'string')
        .some((value) => {
          const replacement = archive?.replacements?.[row.project_id]?.[value] ?? value;
          return value === row.management_status || replacement === row.management_status || archive?.canonicalReplacements?.[replacement] === row.management_status;
        });
      const terminalLabel = legacyTerminal || terminal.has(row.management_status) || row.status === 'completed' || row.status === 'cancelled';
      const reason = terminalLabel ? 'unverified_terminal' : !known.has(row.management_status) ? 'unknown_legacy_status' : null;
      db.execute('INSERT INTO task_lifecycle(task_id,state,revision,changed_at,legacy_status,legacy_review_reason) VALUES(?,?,?,?,?,?)', [row.id, reason ? 'legacy_review' : 'open', 1, row.updated_at, row.management_status, reason]);
    }
    // 回填数据及标记同一事务提交。旧结构账本和 downgrade fence 完全不变。
    const appliedAt = new Date().toISOString();
    db.execute('INSERT INTO settings(key,value_json,updated_at) VALUES(?,?,?)', [backfillKey, JSON.stringify({ checksum: digest, appliedAt }), appliedAt]);
    return true;
  });
}
export function missingTaskLifecycle(legacyStatus?: string): TaskLifecycleSnapshot {
  return { state: 'legacy_review', revision: 0, changedAt: null, legacyStatus, legacyReviewReason: 'unmigrated' };
}
function snapshot(row: Row): TaskLifecycleSnapshot {
  return {
    state: row.state,
    revision: row.revision,
    changedAt: row.changed_at,
    ...(row.legacy_status === null ? {} : { legacyStatus: row.legacy_status }),
    ...(row.legacy_review_reason === null ? {} : { legacyReviewReason: row.legacy_review_reason }),
  };
}
function conflict(message: string, code = 'ASTRA_TASK_LIFECYCLE_CONFLICT'): never {
  throw Object.assign(new Error(message), { code, statusCode: 409 });
}
export class TaskLifecycleRepository {
  constructor(private readonly db: AstraDatabasePort) {}
  private available(): boolean {
    return Boolean(this.db.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_lifecycle'"));
  }
  get(taskId: string, legacyStatus?: string): TaskLifecycleSnapshot {
    return this.getMany([taskId]).get(taskId) ?? missingTaskLifecycle(legacyStatus);
  }
  getMany(taskIds: readonly string[]): Map<string, TaskLifecycleSnapshot> {
    const result = new Map<string, TaskLifecycleSnapshot>();
    if (!taskIds.length || !this.available()) return result;
    for (let offset = 0; offset < taskIds.length; offset += 200) {
      const batch = taskIds.slice(offset, offset + 200);
      for (const row of this.db.select<Row>(`SELECT * FROM task_lifecycle WHERE task_id IN (${batch.map(() => '?').join(',')})`, [...batch])) result.set(row.task_id, snapshot(row));
    }
    return result;
  }
  /** 批量读取正在进行的耐久事实，不能从普通对话结束推导任务已完成。 */
  getProgress(taskIds: readonly string[], lifecycle: ReadonlyMap<string, TaskLifecycleSnapshot>): Map<string, TaskExecutionProgress> {
    const result = new Map<string, TaskExecutionProgress>();
    for (const id of taskIds) result.set(id, { state: 'idle', queued: 0, running: 0, pendingInput: 0, pendingReview: 0, blocked: 0, continuable: 0, reported: 0 });
    const queries: Array<[string, keyof Omit<TaskExecutionProgress, 'state'>, string]> = [
      [
        'conversation_turns',
        'running',
        "SELECT c.work_item_id AS id,count(*) AS n FROM conversation_turns x JOIN conversations c ON c.id=x.conversation_id WHERE c.archived=0 AND x.status IN ('dispatching','running') AND c.work_item_id IN ($ids) GROUP BY c.work_item_id",
      ],
      [
        'conversation_submissions',
        'queued',
        "SELECT c.work_item_id AS id,count(*) AS n FROM conversation_submissions x JOIN conversations c ON c.id=x.conversation_id WHERE c.archived=0 AND x.status='queued' AND c.work_item_id IN ($ids) GROUP BY c.work_item_id",
      ],
      [
        'conversation_submissions',
        'running',
        "SELECT c.work_item_id AS id,count(*) AS n FROM conversation_submissions x JOIN conversations c ON c.id=x.conversation_id WHERE c.archived=0 AND x.status IN ('dispatching','active') AND c.work_item_id IN ($ids) GROUP BY c.work_item_id",
      ],
      [
        'conversation_submissions',
        'continuable',
        "SELECT c.work_item_id AS id,count(*) AS n FROM conversation_submissions x JOIN conversations c ON c.id=x.conversation_id JOIN task_lifecycle l ON l.task_id=c.work_item_id WHERE c.archived=0 AND x.status='paused' AND x.created_at>=l.changed_at AND c.work_item_id IN ($ids) GROUP BY c.work_item_id",
      ],
      [
        'conversation_turns',
        'continuable',
        "SELECT c.work_item_id AS id,count(*) AS n FROM conversation_turns x JOIN conversations c ON c.id=x.conversation_id JOIN task_lifecycle l ON l.task_id=c.work_item_id WHERE c.archived=0 AND x.status IN ('paused','interrupted') AND x.created_at>=l.changed_at AND NOT EXISTS (SELECT 1 FROM conversation_turns newer WHERE newer.conversation_id=x.conversation_id AND (newer.created_at>x.created_at OR (newer.created_at=x.created_at AND newer.id>x.id))) AND c.work_item_id IN ($ids) GROUP BY c.work_item_id",
      ],
      [
        'conversation_turns',
        'reported',
        "SELECT c.work_item_id AS id,count(*) AS n FROM conversation_turns x JOIN conversations c ON c.id=x.conversation_id JOIN task_lifecycle l ON l.task_id=c.work_item_id WHERE c.archived=0 AND x.status='completed' AND x.created_at>=l.changed_at AND x.completed_at>=l.changed_at AND c.work_item_id IN ($ids) GROUP BY c.work_item_id",
      ],
      [
        'task_work_deliverables',
        'reported',
        "SELECT d.task_id AS id,count(*) AS n FROM task_work_deliverables d JOIN task_work_runs r ON r.id=d.run_id AND r.task_id=d.task_id JOIN task_lifecycle l ON l.task_id=d.task_id WHERE d.status='accepted' AND r.created_at>=l.changed_at AND d.created_at>=l.changed_at AND d.accepted_at>=l.changed_at AND d.task_id IN ($ids) GROUP BY d.task_id",
      ],
      ['digital_employee_executions', 'queued', "SELECT task_id AS id,count(*) AS n FROM digital_employee_executions WHERE status='queued' AND task_id IN ($ids) GROUP BY task_id"],
      ['digital_employee_executions', 'running', "SELECT task_id AS id,count(*) AS n FROM digital_employee_executions WHERE status IN ('dispatching','running','delivery_pending') AND task_id IN ($ids) GROUP BY task_id"],
      ['digital_employee_executions', 'pendingInput', "SELECT task_id AS id,count(*) AS n FROM digital_employee_executions WHERE status='waiting' AND task_id IN ($ids) GROUP BY task_id"],
      [
        'digital_employee_executions',
        'blocked',
        "SELECT x.task_id AS id,count(*) AS n FROM digital_employee_executions x JOIN task_lifecycle l ON l.task_id=x.task_id WHERE x.status='blocked' AND x.created_at>=l.changed_at AND x.task_id IN ($ids) GROUP BY x.task_id",
      ],
      [
        'digital_employee_executions',
        'reported',
        "SELECT x.task_id AS id,count(*) AS n FROM digital_employee_executions x JOIN task_lifecycle l ON l.task_id=x.task_id WHERE x.status='delivered' AND x.created_at>=l.changed_at AND x.completed_at>=l.changed_at AND x.task_id IN ($ids) GROUP BY x.task_id",
      ],
      [
        'conversation_server_requests',
        'pendingInput',
        "SELECT c.work_item_id AS id,count(*) AS n FROM conversation_server_requests x JOIN conversations c ON c.id=x.conversation_id WHERE c.archived=0 AND x.status='pending' AND c.work_item_id IN ($ids) GROUP BY c.work_item_id",
      ],
      [
        'conversation_plan_actions',
        'pendingInput',
        "SELECT c.work_item_id AS id,count(*) AS n FROM conversation_plan_actions x JOIN conversations c ON c.id=x.conversation_id WHERE c.archived=0 AND x.status='pending' AND c.work_item_id IN ($ids) GROUP BY c.work_item_id",
      ],
      ['task_work_runs', 'running', "SELECT task_id AS id,count(*) AS n FROM task_work_runs WHERE status IN ('dispatching','active') AND task_id IN ($ids) GROUP BY task_id"],
      ['task_work_runs', 'queued', "SELECT task_id AS id,count(*) AS n FROM task_work_runs WHERE status='prepared' AND task_id IN ($ids) GROUP BY task_id"],
      ['task_work_runs', 'blocked', "SELECT task_id AS id,count(*) AS n FROM task_work_runs WHERE status='outcome_unknown' AND task_id IN ($ids) GROUP BY task_id"],
      [
        'task_work_decisions',
        'pendingReview',
        "SELECT d.task_id AS id,count(*) AS n FROM task_work_decisions d JOIN task_work_deliverables a ON a.id=d.deliverable_id JOIN task_work_items w ON w.id=d.work_item_id AND w.current_run_id=a.run_id WHERE d.status='pending' AND d.kind='deliverable_acceptance' AND a.status='submitted' AND d.task_id IN ($ids) GROUP BY d.task_id",
      ],
      ['task_work_decisions', 'pendingInput', "SELECT task_id AS id,count(*) AS n FROM task_work_decisions WHERE status='pending' AND kind!='deliverable_acceptance' AND task_id IN ($ids) GROUP BY task_id"],
      [
        'digital_team_workflow_runs',
        'running',
        "SELECT task_id AS id,count(*) AS n FROM digital_team_workflow_runs WHERE status IN ('planning','executing','integrating','verifying','summarizing') AND control_state='running' AND task_id IN ($ids) GROUP BY task_id",
      ],
      ['digital_team_workflow_runs', 'pendingReview', "SELECT task_id AS id,count(*) AS n FROM digital_team_workflow_runs WHERE status='awaiting_final_approval' AND task_id IN ($ids) GROUP BY task_id"],
      ['digital_team_workflow_runs', 'pendingInput', "SELECT task_id AS id,count(*) AS n FROM digital_team_workflow_runs WHERE status='awaiting_plan_approval' AND task_id IN ($ids) GROUP BY task_id"],
      [
        'digital_team_workflow_runs',
        'continuable',
        "SELECT x.task_id AS id,count(*) AS n FROM digital_team_workflow_runs x JOIN task_lifecycle l ON l.task_id=x.task_id WHERE x.control_state='paused' AND x.status NOT IN ('completed','failed','cancelled','outcome_unknown') AND x.created_at>=l.changed_at AND x.task_id IN ($ids) GROUP BY x.task_id",
      ],
      [
        'digital_team_workflow_runs',
        'reported',
        "SELECT x.task_id AS id,count(*) AS n FROM digital_team_workflow_runs x JOIN task_lifecycle l ON l.task_id=x.task_id WHERE x.status='completed' AND x.created_at>=l.changed_at AND x.completed_at>=l.changed_at AND x.final_approved_at>=l.changed_at AND x.task_id IN ($ids) GROUP BY x.task_id",
      ],
      ['digital_team_workflow_runs', 'blocked', "SELECT task_id AS id,count(*) AS n FROM digital_team_workflow_runs WHERE status='outcome_unknown' AND task_id IN ($ids) GROUP BY task_id"],
    ];
    // 数量为投影事实数，不是人工百分比或去重后的团队数。
    const hasLifecycle = this.available();
    for (const [table, key, sql] of queries) {
      if (!hasLifecycle && sql.includes('JOIN task_lifecycle')) continue;
      if (!this.db.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", [table])) continue;
      for (let offset = 0; offset < taskIds.length; offset += 200) {
        const ids = taskIds.slice(offset, offset + 200);
        for (const row of this.db.select<{ id: string; n: number }>(sql.replace('$ids', ids.map(() => '?').join(',')), [...ids])) {
          const target = result.get(row.id);
          if (target) target[key] += row.n;
        }
      }
    }
    for (const [id, progress] of result) {
      const state = lifecycle.get(id)?.state;
      progress.state =
        state === 'completed' || state === 'cancelled'
          ? 'closed'
          : progress.pendingReview
            ? 'awaiting_review'
            : progress.pendingInput
              ? 'waiting_input'
              : progress.blocked
                ? 'blocked'
                : progress.running
                  ? 'running'
                  : progress.queued
                    ? 'queued'
                    : state === 'legacy_review' || !state
                      ? 'legacy_review'
                      : progress.continuable
                        ? 'can_continue'
                        : progress.reported
                          ? 'work_reported'
                          : 'idle';
    }
    return result;
  }
  create(taskId: string, changedAt: string): TaskLifecycleSnapshot {
    this.db.execute("INSERT INTO task_lifecycle(task_id,state,revision,changed_at) VALUES(?,'open',1,?)", [taskId, changedAt]);
    return { state: 'open', revision: 1, changedAt };
  }
  /** 关闭时拒绝仍在执行或等待确认的工作；不关闭会话、不杀进程、不回收工作树。 */
  private assertInactive(taskId: string): void {
    // 首次发送/恢复可能尚未创建 turn。只检查实际派发命令最新的耐久尝试，不把历史成功回执视作仍在途。
    if (
      this.db.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='command_outbox'") &&
      this.db.get(
        `SELECT 1 FROM command_inbox i JOIN command_outbox o ON o.command_id=i.command_id
          WHERE o.attempt=(SELECT MAX(a.attempt) FROM command_outbox a WHERE a.command_id=i.command_id)
            AND (o.state IN ('prepared','provider_write_started') OR o.outcome='outcome_unknown_after_write')
            AND ((i.scope_kind='task' AND i.scope_id=? AND i.command_type IN ('conversation.task.create','work_management.task.run','work_management.task.continue','work_management.task.retry'))
              OR (i.scope_kind='product_conversation' AND i.scope_id IN (SELECT id FROM conversations WHERE work_item_id=?) AND i.command_type IN ('conversation.message.submit','conversation.queue.resume','conversation.queue.recover','conversation.submission.dispatch'))
              OR (i.scope_kind='submission' AND i.scope_id IN (SELECT s.id FROM conversation_submissions s JOIN conversations c ON c.id=s.conversation_id WHERE c.work_item_id=?) AND i.command_type IN ('conversation.queue.retry','conversation.queue.send_now','conversation.queue.reroute','conversation.submission.dispatch'))
              OR (i.scope_kind='approval' AND i.scope_id IN (SELECT r.id FROM conversation_server_requests r JOIN conversations c ON c.id=r.conversation_id WHERE c.work_item_id=?) AND i.command_type IN ('conversation.server_request.respond','conversation.plan_implementation.respond')))
            LIMIT 1`,
        [taskId, taskId, taskId, taskId],
      )
    ) {
      conflict('任务仍有尚未确认的派发命令，请先核对执行结果。', 'ASTRA_TASK_LIFECYCLE_ACTIVE_WORK');
    }
    const queries = [
      ['conversation_turns', "SELECT 1 FROM conversation_turns t JOIN conversations c ON c.id=t.conversation_id WHERE c.work_item_id=? AND t.status IN ('queued','dispatching','running','waiting','paused') LIMIT 1"],
      ['conversation_submissions', "SELECT 1 FROM conversation_submissions s JOIN conversations c ON c.id=s.conversation_id WHERE c.work_item_id=? AND s.status IN ('queued','dispatching','active','paused') LIMIT 1"],
      ['conversation_server_requests', "SELECT 1 FROM conversation_server_requests r JOIN conversations c ON c.id=r.conversation_id WHERE c.work_item_id=? AND r.status='pending' LIMIT 1"],
      ['conversation_plan_actions', "SELECT 1 FROM conversation_plan_actions a JOIN conversations c ON c.id=a.conversation_id WHERE c.work_item_id=? AND a.status='pending' LIMIT 1"],
      ['runtime_sessions', "SELECT 1 FROM runtime_sessions WHERE task_id=? AND deleted_at IS NULL AND status IN ('running','orphan_detected') LIMIT 1"],
      ['task_work_decisions', "SELECT 1 FROM task_work_decisions WHERE task_id=? AND status='pending' LIMIT 1"],
      ['digital_employee_executions', "SELECT 1 FROM digital_employee_executions WHERE task_id=? AND status IN ('queued','dispatching','running','waiting','delivery_pending') LIMIT 1"],
      ['task_work_deliverables', "SELECT 1 FROM task_work_deliverables d JOIN task_work_items w ON w.id=d.work_item_id AND w.current_run_id=d.run_id WHERE d.task_id=? AND d.status='submitted' LIMIT 1"],
      ['task_work_runs', "SELECT 1 FROM task_work_runs WHERE task_id=? AND status IN ('prepared','dispatching','active','waiting_input','outcome_unknown') LIMIT 1"],
      ['digital_team_workflow_runs', "SELECT 1 FROM digital_team_workflow_runs WHERE task_id=? AND status NOT IN ('completed','failed','cancelled') LIMIT 1"],
    ] as const;
    for (const [table, query] of queries)
      if (this.db.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", [table]) && this.db.get(query, [taskId])) conflict('任务仍有执行中、暂停或等待决策的工作，请先处理执行，再关闭任务。', 'ASTRA_TASK_LIFECYCLE_ACTIVE_WORK');
  }
  transition(input: TaskLifecycleCommandInput & { taskId: string; commandId: string; actorId: string }, assertCanComplete: () => void): TaskLifecycleSnapshot {
    return this.db.transaction(() => {
      const { taskId, commandId, actorId, action, confirmed, resolution, expectedRevision, expectedUpdatedAt } = input;
      if (
        confirmed !== true ||
        !actorId ||
        !commandId ||
        !Number.isSafeInteger(expectedRevision) ||
        expectedRevision < 1 ||
        typeof expectedUpdatedAt !== 'string' ||
        !['complete', 'cancel', 'reopen', 'resolve_legacy'].includes(action) ||
        (action === 'resolve_legacy' ? !resolution || !['open', 'completed', 'cancelled'].includes(resolution) : resolution !== undefined)
      )
        conflict('任务生命周期命令不完整。');
      const digest = checksum(JSON.stringify([taskId, actorId, action, expectedRevision, expectedUpdatedAt, resolution]));
      const previous = this.db.get<{ task_id: string; input_digest: string; to_state: TaskLifecycleState; to_revision: number; changed_at: string }>('SELECT * FROM task_lifecycle_transitions WHERE command_id=?', [commandId]);
      const task = this.db.get<TaskRow>('SELECT id,project_id,management_status,status,updated_at,archived FROM tasks WHERE id=? AND deleted_at IS NULL', [taskId]);
      if (previous) {
        if (previous.task_id !== taskId || previous.input_digest !== digest) conflict('任务命令标识已被其他操作使用。');
        const legacyStatus = this.get(taskId).legacyStatus;
        return { state: previous.to_state, revision: previous.to_revision, changedAt: previous.changed_at, ...(legacyStatus === undefined ? {} : { legacyStatus }) };
      }
      if (!task || task.archived) conflict('任务不存在或已归档。');
      const before = this.get(taskId);
      if (before.revision !== expectedRevision || task.updated_at !== expectedUpdatedAt) conflict('任务已变更，请刷新后再确认。');
      let after: TaskLifecycleState;
      if (before.state === 'legacy_review' && action === 'resolve_legacy' && resolution) after = resolution;
      else if (before.state === 'open' && action === 'complete') after = 'completed';
      else if (before.state === 'open' && action === 'cancel') after = 'cancelled';
      else if ((before.state === 'completed' || before.state === 'cancelled') && action === 'reopen') after = 'open';
      else return conflict('任务当前生命周期不允许该操作。');
      if (after !== 'open') {
        this.assertInactive(taskId);
        if (after === 'completed') assertCanComplete();
      }
      const at = new Date(Math.max(Date.now(), Date.parse(task.updated_at) + 1 || 0)).toISOString();
      this.db.execute('UPDATE task_lifecycle SET state=?,revision=?,changed_at=?,legacy_review_reason=NULL WHERE task_id=? AND revision=?', [after, before.revision + 1, at, taskId, before.revision]);
      this.db.execute('UPDATE tasks SET updated_at=? WHERE id=?', [at, taskId]);
      this.db.execute('INSERT INTO task_lifecycle_transitions(command_id,task_id,from_state,to_state,from_revision,to_revision,input_digest,actor_id,changed_at) VALUES(?,?,?,?,?,?,?,?,?)', [
        commandId,
        taskId,
        before.state,
        after,
        before.revision,
        before.revision + 1,
        digest,
        actorId,
        at,
      ]);
      return this.get(taskId);
    });
  }
}
