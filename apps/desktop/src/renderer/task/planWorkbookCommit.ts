import { isTaskPriority, taskScheduleDay } from '@astra/shared';
import type { ScheduleData } from './personalScheduleModel.js';
import { ensurePlanStaffingPerson, normalizePlanStaffingPersonName, planStaffingLimits, hasPlanStaffingReceipt, readPlanStaffing, rememberPlanStaffingReceipt, setPlanStaffing, setPlanStaffingMergeFields } from './planStaffingModel.js';
import { addPlanField, createPlanItem, normalizeUnifiedPlanText, unifiedPlanStandaloneLimit, readUnifiedPlan, setPlanCellValue, setPlanRowMetadata, setUnifiedPlan } from './unifiedPlanModel.js';
import { workbookImportGroupLimit } from './planWorkbookImport.js';
import type { WorkbookStaffingImport } from './PlanWorkbookImportDialog.js';

type ImportFailure = {
  ok: false;
  reason: 'duplicate' | 'invalid' | 'people' | 'field-conflict' | 'capacity' | 'ledger-conflict';
  field?: 'title' | 'role' | 'owner' | 'risk' | 'release' | 'priority' | 'group' | 'project' | 'date' | 'person';
  groupIndex?: number;
  roleIndex?: number;
  limit?: string;
};
export type ImportResult = { ok: true; data: ScheduleData } | ImportFailure;
const failure = (reason: ImportFailure['reason'], details: Omit<ImportFailure, 'ok' | 'reason'> = {}): ImportFailure => ({ ok: false, reason, ...details });
/** 将同一批合成完整计划快照，调用方只执行一次已有的 CAS，无半批写入。 */
export async function preparePlanWorkbookImport(base: ScheduleData, input: WorkbookStaffingImport, status: string): Promise<ImportResult> {
  let plan = readUnifiedPlan(base);
  let staffing = readPlanStaffing(base);
  if (!staffing || !setUnifiedPlan(base, plan)) return failure('ledger-conflict');
  if (!input.groups.length) return failure('invalid');
  if (input.groups.length > workbookImportGroupLimit) return failure('capacity', { limit: 'groups' });
  const bytes = new TextEncoder().encode(JSON.stringify({ projectId: input.projectId ?? '', groups: input.groups }));
  const fingerprint = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (byte) => byte.toString(16).padStart(2, '0')).join('');
  const receiptId = 'xlsx:' + fingerprint;
  if (hasPlanStaffingReceipt(staffing, receiptId)) return failure('duplicate');
  const roleCount = input.groups.reduce((sum, group) => sum + group.children.length, 0);
  if (plan.items.length + input.groups.length + roleCount > unifiedPlanStandaloneLimit) return failure('capacity', { limit: 'items' });
  if (Object.keys(staffing.groups).length + input.groups.filter((group) => group.children.length).length > planStaffingLimits.groups || input.groups.some((group) => group.children.length > planStaffingLimits.groupChildren))
    return failure('capacity', { limit: 'groups' });
  if ((staffing.importReceipts?.length ?? 0) >= planStaffingLimits.receipts) return failure('capacity', { limit: 'receipts' });
  let days = Object.values(staffing.assignments).reduce((sum, row) => sum + Object.keys(row).length, 0),
    assignments = Object.values(staffing.assignments)
      .flatMap((row) => Object.values(row))
      .reduce((sum, ids) => sum + ids.length, 0);
  const knownNames = new Set(staffing.people.map((person) => person.name));
  for (const [groupIndex, group] of input.groups.entries()) {
    const position = { groupIndex: groupIndex + 1 };
    for (const [field, max, multiline] of [
      ['title', 240, false],
      ['owner', 120, false],
      ['risk', 1000, true],
      ['group', 120, false],
      ['project', 120, false],
    ] as const) {
      const value = group[field];
      if ((field === 'title' || value !== undefined) && normalizeUnifiedPlanText(value, max, field !== 'title', multiline) !== value) return failure('invalid', { ...position, field });
    }
    if (group.release !== undefined && taskScheduleDay(group.release) === null) return failure('invalid', { ...position, field: 'release' });
    if (group.priority !== undefined && !isTaskPriority(group.priority)) return failure('invalid', { ...position, field: 'priority' });
    for (const [roleIndex, role] of group.children.entries()) {
      const detail = { ...position, roleIndex: roleIndex + 1 };
      if (normalizeUnifiedPlanText(role.role, 120, true) !== role.role) return failure('invalid', { ...detail, field: 'role' });
      const dates = new Set<string>();
      for (const entry of role.assignments) {
        if (taskScheduleDay(entry.date) === null || dates.has(entry.date) || !entry.people.length) return failure('invalid', { ...detail, field: 'date' });
        dates.add(entry.date);
        const names = new Set<string>();
        for (const name of entry.people) {
          if (normalizePlanStaffingPersonName(name) !== name) return failure('people', { ...detail, field: 'person' });
          names.add(name);
          knownNames.add(name);
        }
        if (names.size > planStaffingLimits.peoplePerDay) return failure('capacity', { ...detail, limit: 'day-people' });
        days++;
        assignments += names.size;
      }
    }
  }
  if (knownNames.size > planStaffingLimits.people) return failure('capacity', { limit: 'people' });
  if (days > planStaffingLimits.days || assignments > planStaffingLimits.assignments) return failure('capacity', { limit: 'assignments' });

  const projectText = 'Excel 表格项目';
  const groupText = 'Excel 组别';
  const neededFields = new Map<string, string>();
  for (const [field, label] of [
    ['group', groupText],
    ['project', projectText],
  ] as const) {
    if (!input.groups.some((group) => group[field])) continue;
    const existing = plan.columns.find((column) => column.label === label);
    if (existing?.builtin || (existing && existing.type !== 'text')) return failure('field-conflict');
    if (existing) neededFields.set(field, existing.id);
    else {
      const added = addPlanField(plan, { label, type: 'text', width: 140 });
      if (!added) return failure('field-conflict');
      plan = added.state;
      neededFields.set(field, added.column.id);
    }
  }
  const names = new Map(staffing.people.map((person) => [person.name, person.id]));
  const assignmentRows = { ...staffing.assignments };
  const groups = { ...staffing.groups };
  // 创建名单阶段不反复遍历已存在的排期，最终再与全部赋值一起做一次完整校验。
  staffing = { ...staffing, assignments: {}, groups: {} };
  for (const [groupIndex, group] of input.groups.entries()) {
    const position = { groupIndex: groupIndex + 1 };
    const priority = group.priority && isTaskPriority(group.priority) ? group.priority : 'p2';
    const parent = createPlanItem(plan, { title: group.title, kind: 'requirement', status, priority, projectId: input.projectId });
    if (!parent) return failure('invalid', { ...position, field: 'title' });
    const metadata = setPlanRowMetadata(parent.state, parent.item.id, { owner: group.owner, release: group.release, risk: group.risk });
    if (!metadata) return failure('ledger-conflict', position);
    plan = metadata;
    for (const [field, value] of [
      ['group', group.group],
      ['project', group.project],
    ] as const) {
      const columnId = neededFields.get(field);
      if (!columnId || !value) continue;
      const next = setPlanCellValue(plan, parent.item.id, columnId, value);
      if (!next) return failure('invalid', { ...position, field });
      plan = next;
    }
    const children = [] as string[];
    for (const [roleIndex, role] of group.children.entries()) {
      const detail = { ...position, roleIndex: roleIndex + 1 };
      const item = createPlanItem(plan, { title: role.role || '未命名岗位', kind: 'task', status, priority, projectId: input.projectId });
      if (!item) return failure('invalid', { ...detail, field: 'role' });
      const next = setPlanRowMetadata(item.state, item.item.id, { role: role.role || '未命名岗位' });
      if (!next) return failure('ledger-conflict', detail);
      plan = next;
      children.push(item.item.id);
      const assignments: Record<string, string[]> = {};
      for (const entry of role.assignments) {
        if (Object.hasOwn(assignments, entry.date)) return failure('invalid', { ...detail, field: 'date' });
        const ids = new Set<string>();
        for (const raw of entry.people) {
          const name = raw.normalize('NFC').trim();
          let id = names.get(name);
          if (!id) {
            if (!input.allowNewNames) return failure('people', { ...detail, field: 'person' });
            const added = ensurePlanStaffingPerson(staffing, name);
            if (!added) return failure('people', { ...detail, field: 'person' });
            staffing = added.state;
            id = added.person.id;
            names.set(name, id);
          }
          ids.add(id);
        }
        if (ids.size) assignments[entry.date] = [...ids];
      }
      if (Object.keys(assignments).length) assignmentRows[item.item.id] = assignments;
    }
    if (children.length) groups[parent.item.id] = children;
  }
  const fields = base.staffingPlan ? staffing.mergedColumns : [...new Set([...staffing.mergedColumns, 'title', 'priority', 'owner', 'release', 'risk', 'project', ...neededFields.values()])];
  const nextStaffing = setPlanStaffingMergeFields({ ...staffing, assignments: assignmentRows, groups }, fields);
  const savedStaffing = nextStaffing && rememberPlanStaffingReceipt(nextStaffing, receiptId);
  const withPlan = savedStaffing && setUnifiedPlan(base, plan);
  const data = withPlan && savedStaffing ? setPlanStaffing(withPlan, savedStaffing) : null;
  return data ? { ok: true, data } : failure('ledger-conflict');
}
