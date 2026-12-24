import { isTaskPriority } from '@astra/shared';
import type { ScheduleData } from './personalScheduleModel.js';
import { ensurePlanStaffingPerson, hasPlanStaffingReceipt, readPlanStaffing, rememberPlanStaffingReceipt, setPlanStaffing, setPlanStaffingMergeFields } from './planStaffingModel.js';
import { addPlanField, createPlanItem, readUnifiedPlan, setPlanCellValue, setPlanRowMetadata, setUnifiedPlan } from './unifiedPlanModel.js';
import type { WorkbookStaffingImport } from './PlanWorkbookImportDialog.js';

type ImportResult = { ok: true; data: ScheduleData } | { ok: false; reason: 'duplicate' | 'invalid' | 'people' | 'field-conflict' };
const failure = (reason: Extract<ImportResult, { ok: false }>['reason']): ImportResult => ({ ok: false, reason });

/** 将同一批合成完整计划快照，调用方只执行一次已有的 CAS，无半批写入。 */
export async function preparePlanWorkbookImport(base: ScheduleData, input: WorkbookStaffingImport, status: string): Promise<ImportResult> {
  let plan = readUnifiedPlan(base);
  let staffing = readPlanStaffing(base);
  if (!staffing || !input.groups.length || input.groups.length > 500) return failure('invalid');
  const bytes = new TextEncoder().encode(JSON.stringify({ projectId: input.projectId ?? '', groups: input.groups }));
  const fingerprint = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (byte) => byte.toString(16).padStart(2, '0')).join('');
  const receiptId = 'xlsx:' + fingerprint;
  if (hasPlanStaffingReceipt(staffing, receiptId)) return failure('duplicate');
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
  for (const group of input.groups) {
    const priority = group.priority && isTaskPriority(group.priority) ? group.priority : 'p2';
    const parent = createPlanItem(plan, { title: group.title, kind: 'requirement', status, priority, projectId: input.projectId });
    if (!parent) return failure('invalid');
    const metadata = setPlanRowMetadata(parent.state, parent.item.id, { owner: group.owner, release: group.release, risk: group.risk });
    if (!metadata) return failure('invalid');
    plan = metadata;
    for (const [field, value] of [
      ['group', group.group],
      ['project', group.project],
    ] as const) {
      const columnId = neededFields.get(field);
      if (!columnId || !value) continue;
      const next = setPlanCellValue(plan, parent.item.id, columnId, value);
      if (!next) return failure('invalid');
      plan = next;
    }
    const children = [] as string[];
    for (const role of group.children) {
      const item = createPlanItem(plan, { title: role.role || '未命名岗位', kind: 'task', status, priority, projectId: input.projectId });
      if (!item) return failure('invalid');
      const next = setPlanRowMetadata(item.state, item.item.id, { role: role.role || '未命名岗位' });
      if (!next) return failure('invalid');
      plan = next;
      children.push(item.item.id);
      const assignments: Record<string, string[]> = {};
      for (const entry of role.assignments) {
        if (Object.hasOwn(assignments, entry.date)) return failure('invalid');
        const ids = new Set<string>();
        for (const raw of entry.people) {
          const name = raw.normalize('NFC').trim();
          let id = names.get(name);
          if (!id) {
            if (!input.allowNewNames) return failure('people');
            const added = ensurePlanStaffingPerson(staffing, name);
            if (!added) return failure('people');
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
  return data ? { ok: true, data } : failure('invalid');
}
