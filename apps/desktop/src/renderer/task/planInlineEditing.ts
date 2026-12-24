import { normalizeTaskSchedule, taskScheduleDay, type TaskSchedule } from '@astra/shared';
import { hasPlannedWork, sharedWork, splitProjectsFor, updateScheduleItemProjects, type LocalPlan, type ScheduleData, type ScheduleItem } from './personalScheduleModel.js';
import type { UnifiedPlanRowMetadata, UnifiedPlanValue } from './unifiedPlanModel.js';

export type PlanMetadataField = 'owner' | 'role' | 'hours' | 'release' | 'risk';
export type PlanDateField = 'startDate' | 'endDate';
export type PlanFieldPatch<T> = { ok: true; next: T } | { ok: false; reason: 'invalid' | 'paired' | 'planned-work' };
export const planMetadataFields: ReadonlySet<string> = new Set(['owner', 'role', 'hours', 'release', 'risk']);

export function samePlanFieldValue(a: UnifiedPlanValue, b: UnifiedPlanValue): boolean {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((part, index) => part === b[index]);
  return a === b;
}

/** 已有区间的另一端从不自动移位、删除或交换。首个日期可组成同一天的区间。 */
export function updateInlinePlanDate(base: TaskSchedule | null, field: PlanDateField, input: UnifiedPlanValue): PlanFieldPatch<TaskSchedule | null> {
  if (input === null || input === '') return base ? { ok: false, reason: 'paired' } : { ok: true, next: null };
  if (typeof input !== 'string' || taskScheduleDay(input) === null) return { ok: false, reason: 'invalid' };
  const next = normalizeTaskSchedule({
    startDate: field === 'startDate' ? input : (base?.startDate ?? input),
    endDate: field === 'endDate' ? input : (base?.endDate ?? input),
  });
  return next ? { ok: true, next } : { ok: false, reason: 'paired' };
}

/** 只写表格中正在编辑的本机字段；关联、来源和原有人时不成组替换。 */
export function updateInlinePlanMetadata<T extends LocalPlan | UnifiedPlanRowMetadata>(base: T, field: PlanMetadataField, input: UnifiedPlanValue): PlanFieldPatch<T> {
  const next = { ...base };
  if (field === 'hours') {
    if (input === null || input === '') delete next.hours;
    else if (typeof input !== 'number' || !Number.isFinite(input) || input < 0.25 || input > 24) return { ok: false, reason: 'invalid' };
    else next.hours = input;
  } else {
    const text = input === null ? '' : input;
    if (typeof text !== 'string' || text.length > (field === 'risk' ? 1000 : 120) || /\p{Cc}/u.test(text)) return { ok: false, reason: 'invalid' };
    if (field === 'release' && text && taskScheduleDay(text) === null) return { ok: false, reason: 'invalid' };
    next[field] = text.trim();
  }
  return { ok: true, next };
}

/** 单元格不迁移或合并任何真实个人安排。已有投入的移除/合并仍走专用确认。 */
export function updateInlineProjectAllocation(data: ScheduleData, item: ScheduleItem, input: UnifiedPlanValue, knownProjects: ReadonlySet<string>): PlanFieldPatch<ScheduleData> {
  if (input !== null && (!Array.isArray(input) || input.some((id) => typeof id !== 'string' || (id !== sharedWork && !knownProjects.has(id))) || new Set(input).size !== input.length)) return { ok: false, reason: 'invalid' };
  const proposed = input === null ? [] : input;
  const current = new Set(splitProjectsFor(item, data));
  if (proposed.length === current.size && proposed.every((id) => current.has(id))) return { ok: true, next: data };
  const nextProjects = new Set(proposed);
  if (data.entries[item.id]?.work.some((row) => hasPlannedWork(row) && (row.project ? !nextProjects.has(row.project) : nextProjects.size > 0))) return { ok: false, reason: 'planned-work' };
  const next = updateScheduleItemProjects(data, item, proposed);
  return next ? { ok: true, next } : { ok: false, reason: 'invalid' };
}
