import { taskScheduleDate, taskScheduleDay } from '@astra/shared';
import type { ScheduleData } from './personalScheduleModel.js';
import { isUnifiedPlanRowKey } from './unifiedPlanModel.js';

/** 名单和每日安排仅属于本机计划，不代表企业通讯录身份或实际工时。 */
export type PlanStaffingPerson = { id: string; name: string };
export type PlanStaffingState = {
  version: 1;
  people: PlanStaffingPerson[];
  /** 真实计划行、ISO 日历日与本地名单 ID 集合。 */
  assignments: Record<string, Record<string, string[]>>;
  /** 本机父子分组；顺序由用户安排，不修改 Astra/禅道原关联。 */
  groups: Record<string, string[]>;
  mergedColumns: string[];
  importReceipts?: string[];
};

const maximumPeople = 500;
const maximumGroups = 2000;
const maximumGroupChildren = 500;
const maximumRows = 10000;
const maximumDays = 12000;
const maximumRange = 366;
const maximumPeoplePerDay = 32;
const maximumAssignments = 30000;
const maximumMergedColumns = 64;
const maximumReceipts = 1000;
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const personIdPattern = new RegExp('^person:' + uuid + '$', 'u');
const customColumnPattern = new RegExp('^custom:' + uuid + '$', 'u');
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value)));
const keys = (value: Record<string, unknown>, allowed: readonly string[]) => Object.keys(value).every((key) => allowed.includes(key));
const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];
function personId(value: unknown): value is string {
  return typeof value === 'string' && personIdPattern.test(value);
}
export function normalizePlanStaffingPersonName(value: unknown): string | null {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cf}]/u.test(value)) return null;
  const name = value.trim().normalize('NFC');
  return name.length > 0 && name.length <= 120 ? name : null;
}
const personName = normalizePlanStaffingPersonName;
export const planStaffingLimits = {
  people: maximumPeople,
  groups: maximumGroups,
  groupChildren: maximumGroupChildren,
  rows: maximumRows,
  days: maximumDays,
  peoplePerDay: maximumPeoplePerDay,
  assignments: maximumAssignments,
  receipts: maximumReceipts,
} as const;
function columnId(value: unknown): value is string {
  return typeof value === 'string' && value !== 'role' && !['constructor', 'prototype', '__proto__'].includes(value) && (/^[A-Za-z][A-Za-z0-9_-]{0,119}$/u.test(value) || customColumnPattern.test(value));
}
function receiptId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9:_-]{1,256}$/u.test(value) && !['constructor', 'prototype', '__proto__'].includes(value);
}
function emptyState(): PlanStaffingState {
  return { version: 1, people: [], assignments: {}, groups: {}, mergedColumns: ['title'] };
}

function parse(value: unknown): PlanStaffingState | null {
  if (
    !record(value) ||
    !keys(value, ['version', 'people', 'assignments', 'groups', 'mergedColumns', 'importReceipts']) ||
    value.version !== 1 ||
    !Array.isArray(value.people) ||
    value.people.length > maximumPeople ||
    !record(value.assignments) ||
    !record(value.groups) ||
    !Array.isArray(value.mergedColumns) ||
    value.mergedColumns.length > maximumMergedColumns
  )
    return null;
  const people: PlanStaffingPerson[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const member of value.people) {
    if (!record(member) || !keys(member, ['id', 'name']) || !personId(member.id) || typeof member.name !== 'string' || personName(member.name) !== member.name || ids.has(member.id) || names.has(member.name)) return null;
    ids.add(member.id);
    names.add(member.name);
    people.push({ id: member.id, name: member.name });
  }
  if (!value.mergedColumns.every(columnId) || unique(value.mergedColumns).length !== value.mergedColumns.length) return null;
  const assignments: PlanStaffingState['assignments'] = {};
  const entries = Object.entries(value.assignments);
  if (entries.length > maximumRows) return null;
  let days = 0;
  let count = 0;
  for (const [rowId, row] of entries) {
    if (!isUnifiedPlanRowKey(rowId) || !record(row) || !Object.keys(row).length) return null;
    const allocation: Record<string, string[]> = {};
    for (const [date, members] of Object.entries(row)) {
      if (taskScheduleDay(date) === null || !Array.isArray(members) || !members.length || members.length > maximumPeoplePerDay || !members.every((member) => personId(member) && ids.has(member)) || unique(members).length !== members.length)
        return null;
      if (++days > maximumDays || (count += members.length) > maximumAssignments) return null;
      allocation[date] = [...members];
    }
    assignments[rowId] = allocation;
  }
  const groups: PlanStaffingState['groups'] = {};
  const groupEntries = Object.entries(value.groups);
  if (groupEntries.length > maximumGroups) return null;
  const parentIds = new Set(groupEntries.map(([id]) => id));
  const childIds = new Set<string>();
  for (const [parent, children] of groupEntries) {
    if (!isUnifiedPlanRowKey(parent) || !Array.isArray(children) || !children.length || children.length > maximumGroupChildren) return null;
    for (const child of children) {
      if (!isUnifiedPlanRowKey(child) || parentIds.has(child) || childIds.has(child)) return null;
      childIds.add(child);
      if (childIds.size > maximumRows) return null;
    }
    groups[parent] = [...children];
  }
  let importReceipts: string[] | undefined;
  if (value.importReceipts !== undefined) {
    if (!Array.isArray(value.importReceipts) || value.importReceipts.length > maximumReceipts || !value.importReceipts.every(receiptId) || unique(value.importReceipts).length !== value.importReceipts.length) return null;
    importReceipts = [...value.importReceipts];
  }
  return { version: 1, people, assignments, groups, mergedColumns: [...value.mergedColumns], ...(importReceipts ? { importReceipts } : {}) };
}

/** 不识别的可选版本或损坏计划只读保护；缺失才提供初始空名单。 */
export function readPlanStaffing(data: ScheduleData): PlanStaffingState | null {
  return data.staffingPlan === undefined ? emptyState() : parse(data.staffingPlan);
}

/** 仅组合原账本；持久提交沿用 usePersonalSchedule.save 的跨窗口 CAS。 */
export function setPlanStaffing(data: ScheduleData, state: PlanStaffingState): ScheduleData | null {
  if (!readPlanStaffing(data)) return null;
  const next = parse(state);
  return next ? { ...data, staffingPlan: next } : null;
}

/** 同一个本地名单名称重复使用时只复用身份，不创建新的人员。 */
export function ensurePlanStaffingPerson(state: PlanStaffingState, input: string): { state: PlanStaffingState; person: PlanStaffingPerson } | null {
  const base = parse(state);
  const name = personName(input);
  if (!base || !name) return null;
  const existing = base.people.find((member) => member.name === name);
  if (existing) return { state: base, person: existing };
  if (base.people.length >= maximumPeople) return null;
  const person = { id: 'person:' + globalThis.crypto.randomUUID(), name };
  const next = parse({ ...base, people: [...base.people, person] });
  return next ? { state: next, person } : null;
}

/** 显式替换这段日期的名单；空名单清空此段，仅本机计划安排，不影响个人投入。 */
export function setPlanStaffingAssignments(state: PlanStaffingState, rowId: string, startDate: string, endDate: string, personIds: readonly string[]): PlanStaffingState | null {
  const base = parse(state);
  const first = taskScheduleDay(startDate);
  const last = taskScheduleDay(endDate);
  if (!base || !isUnifiedPlanRowKey(rowId) || first === null || last === null || last < first || last - first + 1 > maximumRange || !Array.isArray(personIds)) return null;
  const selected = unique(personIds);
  if (selected.length > maximumPeoplePerDay || !selected.every((id) => personId(id) && base.people.some((member) => member.id === id))) return null;
  const assignments = { ...base.assignments };
  const row = { ...assignments[rowId] };
  for (let day = first; day <= last; day++) {
    const date = taskScheduleDate(day);
    if (selected.length) row[date] = [...selected];
    else delete row[date];
  }
  if (Object.keys(row).length) assignments[rowId] = row;
  else delete assignments[rowId];
  return parse({ ...base, assignments });
}

export function planStaffingPeopleForDay(state: PlanStaffingState, rowId: string, day: string): PlanStaffingPerson[] {
  const selected = state.assignments[rowId]?.[day] ?? [];
  const directory = new Map(state.people.map((member) => [member.id, member]));
  return selected.flatMap((id) => {
    const member = directory.get(id);
    return member ? [{ ...member }] : [];
  });
}

/** 分组覆盖是本机布局，不跨组移动子项、不允许嵌套；解绑不会删除日排或原行。 */
export function updatePlanStaffingGroup(state: PlanStaffingState, parentId: string, childIds: readonly string[]): PlanStaffingState | null {
  const base = parse(state);
  if (!base || !isUnifiedPlanRowKey(parentId) || !Array.isArray(childIds) || !childIds.every(isUnifiedPlanRowKey)) return null;
  const children = unique(childIds);
  if (children.length > maximumGroupChildren || children.includes(parentId)) return null;
  const groups = { ...base.groups };
  if (children.length) groups[parentId] = children;
  else delete groups[parentId];
  return parse({ ...base, groups });
}

/** 只保存列 ID；可见性及字段真实存在由工作台的当前列交集决定。岗位不允许合并。 */
export function setPlanStaffingMergeFields(state: PlanStaffingState, columnIds: readonly string[]): PlanStaffingState | null {
  const base = parse(state);
  if (!base || !Array.isArray(columnIds) || !columnIds.every(columnId)) return null;
  return parse({ ...base, mergedColumns: unique(columnIds) });
}

export function planStaffingReferencesRow(state: PlanStaffingState | null, rowId: string): boolean {
  // 未知版本不允许猜测没有引用，调用方需保守阻止删除。
  if (!state) return true;
  return Boolean(Object.hasOwn(state.assignments, rowId) || Object.hasOwn(state.groups, rowId) || Object.values(state.groups).some((children) => children.includes(rowId)));
}

export function hasPlanStaffingReceipt(state: PlanStaffingState, id: string): boolean {
  return receiptId(id) && Boolean(state.importReceipts?.includes(id));
}
export function rememberPlanStaffingReceipt(state: PlanStaffingState, id: string): PlanStaffingState | null {
  const base = parse(state);
  if (!base || !receiptId(id)) return null;
  if (hasPlanStaffingReceipt(base, id)) return base;
  return parse({ ...base, importReceipts: [...(base.importReceipts ?? []), id] });
}
