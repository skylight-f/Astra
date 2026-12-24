import { useSyncExternalStore } from 'react';
import { normalizeTaskSchedule, parseZentaoSourceLink, taskScheduleDate, taskScheduleDay, type TaskSchedule, type ZentaoInstanceRecord, type ZentaoLinkKind, type ZentaoPlanItem, type ZentaoSourceLink } from '@astra/shared';
import type { PlanItem, PlanKind } from './taskPlanModel.js';
import type { UnifiedPlanState } from './unifiedPlanModel.js';
import { readPlanStaffing, type PlanStaffingState } from './planStaffingModel.js';

export type Project = { id: string; name: string };
export type ScheduleItem = {
  id: string;
  title: string;
  code: string;
  kind: PlanKind;
  group: string;
  groupName: string;
  start?: number;
  end?: number;
  estimate?: number;
  remotePlan?: boolean;
  complete: boolean;
  priority: string;
  /** 仅显示本机规划状态，不改远端或真实业务执行状态。 */
  status?: string;
  /** 规划投影之前的源/本机任务日期，避免二次投影将覆盖值当成原始日期。 */
  sourceSchedule?: TaskSchedule | null;
  codeProject?: string;
  relatedProjects?: string[];
};
export type Work = { project: string; hours: Record<number, number>; start?: number; end?: number };
export type LocalPlan = {
  schedule?: TaskSchedule | null;
  status?: string;
  priority?: 'p0' | 'p1' | 'p2' | 'p3' | 'p4';
  owner?: string;
  role?: string;
  hours?: number;
  release?: string;
  risk?: string;
};
export type Allocation = { item: ScheduleItem; work: Work[]; manual?: boolean; cleared?: boolean; planning?: LocalPlan };
/** 单事项忽略只控制可见性，与旧项目范围忽略和实际投入独立。 */
export type IgnoredScheduleItem = { title: string; code: string; kind: PlanKind };
export type ScheduleData = { limit: number; ignored: Record<string, string>; entries: Record<string, Allocation>; ignoredItems?: Record<string, IgnoredScheduleItem>; unifiedPlan?: UnifiedPlanState; staffingPlan?: PlanStaffingState };
export const sharedWork = ':integration';
const key = 'astra:personal-schedule:v1';
const empty = (): ScheduleData => ({ limit: 8, ignored: {}, entries: {} });
const dictionary = (v: unknown) => v != null && typeof v === 'object' && !Array.isArray(v);
/** 只接受包含真实实例与账号身份的既有禅道排期键，未配置实例的退化键不参与规划编辑。 */
function isScopedPlanningItem(id: string): boolean {
  if (id.length > 2048) return false;
  const match = /^zt:(\[.*\]):(?:story|task|bug):[1-9]\d*$/u.exec(id);
  if (!match) return false;
  try {
    const account: unknown = JSON.parse(match[1]);
    return Array.isArray(account) && account.length === 4 && account.every((value) => typeof value === 'string') && Boolean(account[0] && account[1] && account[3]);
  } catch {
    return false;
  }
}

export function isScheduleItemIgnored(data: ScheduleData, id: string): boolean {
  return isScopedPlanningItem(id) && Object.hasOwn(data.ignoredItems ?? {}, id);
}

/** 与规划相同的 scoped identity；恢复仅删除可见性记录，不修改排期/工时、项目或远端。 */
export function setScheduleItemIgnored(data: ScheduleData, item: ScheduleItem): ScheduleData | null {
  if (!isScopedPlanningItem(item.id)) return null;
  return { ...data, ignoredItems: { ...data.ignoredItems, [item.id]: { title: item.title.slice(0, 400), code: item.code.slice(0, 100), kind: item.kind } } };
}

export function restoreScheduleItem(data: ScheduleData, id: string): ScheduleData | null {
  if (!isScheduleItemIgnored(data, id)) return null;
  const ignoredItems = { ...data.ignoredItems };
  delete ignoredItems[id];
  return { ...data, ignoredItems };
}

function normalizeLocalPlan(value: unknown): LocalPlan | null {
  if (!dictionary(value) || ![null, Object.prototype].includes(Object.getPrototypeOf(value))) return null;
  const raw = value as Record<string, unknown>;
  const plan: LocalPlan = {};
  for (const [key, item] of Object.entries(raw)) {
    if (key === 'schedule') {
      if (item === null) plan.schedule = null;
      else {
        if (!dictionary(item) || Object.keys(item as object).some((key) => key !== 'startDate' && key !== 'endDate')) return null;
        const schedule = normalizeTaskSchedule(item);
        if (!schedule) return null;
        plan.schedule = schedule;
      }
    } else if (key === 'priority') {
      if (typeof item !== 'string' || !['p0', 'p1', 'p2', 'p3', 'p4'].includes(item)) return null;
      plan.priority = item as LocalPlan['priority'];
    } else if (key === 'hours') {
      if (typeof item !== 'number' || !Number.isFinite(item) || item < 0.25 || item > 24) return null;
      plan.hours = item;
    } else if (key === 'status' || key === 'owner' || key === 'role' || key === 'release' || key === 'risk') {
      if (
        typeof item !== 'string' ||
        item.length > (key === 'risk' ? 1000 : 120) ||
        Array.from(item).some((character) => {
          const code = character.charCodeAt(0);
          return code < 32 || (code >= 127 && code <= 159);
        })
      )
        return null;
      const text = item.trim();
      if (key === 'status' && !text) return null;
      if (key === 'release' && text && taskScheduleDay(text) === null) return null;
      plan[key] = text;
    } else return null;
  }
  return plan;
}

export function localPlanFor(item: ScheduleItem, data: ScheduleData): LocalPlan | undefined {
  const planning = isScopedPlanningItem(item.id) ? normalizeLocalPlan(data.entries[item.id]?.planning) : null;
  return planning && Object.keys(planning).length ? planning : undefined;
}

/** 整份本机规划替换；不会移动或创建任何真实个人投入，也不会向禅道发送写入。 */
export function setLocalPlanning(data: ScheduleData, item: ScheduleItem, planning: LocalPlan | undefined): ScheduleData | null {
  if (!isScopedPlanningItem(item.id)) return null;
  const validated = normalizeLocalPlan(planning === undefined ? {} : planning);
  if (!validated) return null;
  const previous = data.entries[item.id];
  if (Object.keys(validated).length === 0) {
    if (previous?.planning === undefined) return data;
    // 单独创建的规划占位记录恢复继承后不留下空快照。任何真实项目、工时、范围、
    // 手工/清除状态或额外的历史字段继续原样保留。
    if (
      previous.manual === undefined &&
      previous.cleared === undefined &&
      Object.keys(previous).every((key) => ['item', 'work', 'planning'].includes(key)) &&
      previous.work.length === 1 &&
      previous.work[0]?.project === '' &&
      !hasPlannedWork(previous.work[0]) &&
      Object.keys(previous.work[0]).every((key) => ['project', 'hours'].includes(key))
    ) {
      const entries = { ...data.entries };
      delete entries[item.id];
      return { ...data, entries };
    }
  }
  const next: Allocation = previous ? { ...previous, item } : { item, work: [{ project: '', hours: {} }] };
  if (Object.keys(validated).length) next.planning = validated;
  else delete next.planning;
  return { ...data, entries: { ...data.entries, [item.id]: next } };
}

function dateRange(start?: number, end?: number): TaskSchedule | null {
  if (start == null || end == null || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) return null;
  try {
    return normalizeTaskSchedule({ startDate: taskScheduleDate(start), endDate: taskScheduleDate(end) });
  } catch {
    return null;
  }
}
function actualWorkRange(work: readonly Work[]): TaskSchedule | null {
  let first = Infinity;
  let last = -Infinity;
  const add = (day: number | undefined) => {
    if (day == null || !Number.isSafeInteger(day)) return;
    first = Math.min(first, day);
    last = Math.max(last, day);
  };
  for (const row of work) {
    add(row.start);
    add(row.end);
    for (const key of Object.keys(row.hours)) add(Number(key));
  }
  return dateRange(first, last);
}

function unionRanges(a: TaskSchedule | null, b: TaskSchedule | null): TaskSchedule | null {
  if (!a || !b) return a ?? b;
  return {
    startDate: a.startDate < b.startDate ? a.startDate : b.startDate,
    endDate: a.endDate > b.endDate ? a.endDate : b.endDate,
  };
}

/** 真实个人投入不能被规划覆盖；未设置规划时才继承源日期，明确清空不复活源排期。 */
export function effectivePlanSchedule(item: ScheduleItem, data: ScheduleData, sourceOrTaskRange?: TaskSchedule | null): TaskSchedule | null {
  const source = sourceOrTaskRange !== undefined ? sourceOrTaskRange : item.sourceSchedule !== undefined ? item.sourceSchedule : dateRange(item.start, item.end);
  if (!isScopedPlanningItem(item.id)) return source;
  const saved = data.entries[item.id];
  const planning = localPlanFor(item, data);
  const actual = actualWorkRange(saved?.work ?? []);
  if (planning?.schedule !== undefined) return unionRanges(planning.schedule, actual);
  return actual ?? (saved?.cleared ? null : source);
}

function readSchedule(raw: string | null): ScheduleData {
  if (!raw) return empty();
  const state = JSON.parse(raw) as ScheduleData;
  if (!Number.isFinite(state.limit) || state.limit <= 0 || state.limit > 24 || !dictionary(state.entries) || !dictionary(state.ignored) || Object.values(state.ignored).some((name) => typeof name !== 'string')) throw Error();
  if (state.ignoredItems !== undefined) {
    if (!dictionary(state.ignoredItems)) throw Error();
    for (const [id, item] of Object.entries(state.ignoredItems)) {
      if (!isScopedPlanningItem(id) || !dictionary(item) || typeof item.title !== 'string' || item.title.length > 400 || typeof item.code !== 'string' || item.code.length > 100 || !['requirement', 'task', 'defect'].includes(item.kind))
        throw Error();
    }
  }
  for (const [id, allocation] of Object.entries(state.entries)) {
    const { item, work } = allocation;
    // 未知或损坏的可选规划不影响历史工时读取，原始字段保留在账本；投影时单独检查。
    if (item.id !== id || ![item.title, item.code, item.group, item.groupName, item.priority].every((x) => typeof x === 'string') || !['requirement', 'task', 'defect'].includes(item.kind) || !Array.isArray(work) || !work.length)
      throw Error();
    if (new Set(work.map((w) => w.project)).size !== work.length) throw Error();
    if (item.relatedProjects != null && (!Array.isArray(item.relatedProjects) || item.relatedProjects.some((project) => typeof project !== 'string'))) throw Error();
    for (const w of work) {
      if (typeof w.project !== 'string' || !dictionary(w.hours) || Object.entries(w.hours).some(([day, h]) => !Number.isSafeInteger(Number(day)) || !Number.isFinite(h) || h <= 0 || h > 24)) throw Error();
      const days = Object.keys(w.hours).map(Number);
      if (days.length && w.start == null && w.end == null) {
        w.start = Math.min(...days);
        w.end = Math.max(...days);
      }
      if (w.start != null || w.end != null) {
        if (!Number.isSafeInteger(w.start) || !Number.isSafeInteger(w.end) || w.start! > w.end!) throw Error();
      }
    }
  }
  return state;
}
type ScheduleIssue = 'read' | 'write' | 'conflict' | null;
type ScheduleSnapshot = { data: ScheduleData; failed: boolean; canUndo: boolean; issue: ScheduleIssue };
type ScheduleStore = { data: ScheduleData; history: ScheduleData[]; raw: string | null; initialFailed: boolean; issue: ScheduleIssue; snapshot: ScheduleSnapshot };
let scheduleStore: ScheduleStore | null = null;
const scheduleListeners = new Set<() => void>();
function ensureScheduleStore(): ScheduleStore {
  if (!scheduleStore) {
    try {
      const raw = window.localStorage.getItem(key);
      const data = readSchedule(raw);
      scheduleStore = { data, history: [data], raw, initialFailed: false, issue: null, snapshot: { data, failed: false, canUndo: false, issue: null } };
    } catch {
      const data = empty();
      scheduleStore = { data, history: [data], raw: null, initialFailed: true, issue: 'read', snapshot: { data, failed: true, canUndo: false, issue: 'read' } };
    }
  }
  return scheduleStore;
}
function publishScheduleStore() {
  const store = ensureScheduleStore();
  store.snapshot = { data: store.data, failed: store.issue !== null, canUndo: !store.initialFailed && store.history.length > 1, issue: store.issue };
  for (const listener of scheduleListeners) listener();
}

/** 同步另一窗口的写入或读取失败后的恢复，不覆盖不可解析的原始记录。 */
function refreshPersonalSchedule(issue: ScheduleIssue = null): boolean {
  const store = ensureScheduleStore();
  try {
    const raw = window.localStorage.getItem(key);
    if (raw !== store.raw || store.initialFailed) {
      const data = readSchedule(raw);
      store.data = data;
      store.raw = raw;
      // 另一窗口已经更新，旧撤销栈不再对应当前版本。
      store.history = [data];
    }
    store.initialFailed = false;
    if (store.issue !== issue || store.snapshot.data !== store.data) {
      store.issue = issue;
      publishScheduleStore();
    }
    return true;
  } catch {
    store.initialFailed = true;
    store.issue = 'read';
    publishScheduleStore();
    return false;
  }
}

function scheduleStorageChanged(event: StorageEvent) {
  if (event.key === key || event.key === null) refreshPersonalSchedule();
}

function checkScheduleBase(store: ScheduleStore, expected: ScheduleData | undefined): boolean {
  if (store.initialFailed) return false;
  try {
    if (window.localStorage.getItem(key) !== store.raw) {
      refreshPersonalSchedule('conflict');
      return false;
    }
    if (expected && expected !== store.data) {
      store.issue = 'conflict';
      publishScheduleStore();
      return false;
    }
    return true;
  } catch {
    store.issue = 'read';
    publishScheduleStore();
    return false;
  }
}

function writeSchedule(store: ScheduleStore, next: ScheduleData): boolean {
  try {
    // 无法解析的旧 planning 可保持原样或明确重置，但不得通过其它写入引入或改写坏值。
    for (const [id, allocation] of Object.entries(next.entries)) {
      if (allocation.planning === undefined || (isScopedPlanningItem(id) && normalizeLocalPlan(allocation.planning))) continue;
      if (JSON.stringify(allocation.planning) !== JSON.stringify(store.data.entries[id]?.planning)) throw Error();
    }
    // 未知/损坏的人员安排需完整保留；其它计划/实际投入的保存不能覆盖它。
    const existingStaffing = store.data.staffingPlan;
    const nextStaffing = next.staffingPlan;
    if ((!readPlanStaffing(store.data) || !readPlanStaffing(next)) && JSON.stringify(existingStaffing) !== JSON.stringify(nextStaffing)) throw Error();
    const raw = JSON.stringify(next);
    readSchedule(raw);
    window.localStorage.setItem(key, raw);
    store.raw = raw;
    store.issue = null;
    return true;
  } catch {
    store.issue = 'write';
    publishScheduleStore();
    return false;
  }
}
function savePersonalSchedule(next: ScheduleData, expected?: ScheduleData): boolean {
  const store = ensureScheduleStore();
  if (!checkScheduleBase(store, expected) || !writeSchedule(store, next)) return false;
  store.history = [...store.history.slice(-30), next];
  store.data = next;
  publishScheduleStore();
  return true;
}
function savePersonalScheduleResult(next: ScheduleData, expected?: ScheduleData): { ok: true } | { ok: false; issue: ScheduleIssue } {
  return savePersonalSchedule(next, expected) ? { ok: true } : { ok: false, issue: ensureScheduleStore().issue };
}
function undoPersonalSchedule(expected?: ScheduleData): boolean {
  const store = ensureScheduleStore();
  if (!checkScheduleBase(store, expected) || store.history.length <= 1) return false;
  const previous = store.history[store.history.length - 2]!;
  if (!writeSchedule(store, previous)) return false;
  store.history = store.history.slice(0, -1);
  store.data = previous;
  publishScheduleStore();
  return true;
}
function subscribeSchedule(listener: () => void) {
  if (!scheduleListeners.size) window.addEventListener('storage', scheduleStorageChanged);
  scheduleListeners.add(listener);
  refreshPersonalSchedule();
  return () => {
    scheduleListeners.delete(listener);
    if (!scheduleListeners.size) window.removeEventListener('storage', scheduleStorageChanged);
  };
}

/** 计划页、事项清单和任务详情共用一份本机数据；跨窗口变化同步并拒绝陈旧写入。 */
export function usePersonalSchedule() {
  const snapshot = useSyncExternalStore(
    subscribeSchedule,
    () => ensureScheduleStore().snapshot,
    () => ensureScheduleStore().snapshot,
  );
  return {
    data: snapshot.data,
    save: savePersonalSchedule,
    saveResult: savePersonalScheduleResult,
    failed: snapshot.failed,
    issue: snapshot.issue,
    canUndo: snapshot.canUndo,
    undo: undoPersonalSchedule,
    retry: () => refreshPersonalSchedule(),
  };
}
export type ScheduleState = ReturnType<typeof usePersonalSchedule>;

// 禅道项目与代码项目分开标识。同一原单导入不同工作区后仍共用一份排期。
export function scheduleIdentity(instances: readonly ZentaoInstanceRecord[]) {
  const accounts = new Map(instances.map((v) => [v.id, JSON.stringify([v.id, v.host, v.basePath, v.account])]));
  const prefix = (id: string) => 'zt:' + (accounts.get(id) ?? JSON.stringify([id])) + ':';
  const byId = new Map(instances.map((instance) => [instance.id, instance]));
  const sourceMatches = (source: Pick<ZentaoSourceLink, 'instanceId' | 'kind' | 'objectId' | 'sourceUrl'>): boolean => {
    const instance = byId.get(source.instanceId);
    if (!instance || !instance.account || !/^[1-9]\d*$/u.test(source.objectId)) return false;
    try {
      const expected = new URL(`${instance.host}${instance.basePath}/${source.kind}-view-${encodeURIComponent(source.objectId)}.html`);
      const actual = new URL(source.sourceUrl);
      return !actual.username && !actual.password && !actual.search && !actual.hash && actual.href === expected.href;
    } catch {
      return false;
    }
  };
  return {
    prefix,
    issue: (instance: string, kind: string, id: string) => prefix(instance) + kind + ':' + id,
    project: (instance: string, id?: string) => (id && id !== '0' ? prefix(instance) + 'project:' + id : 'unknown'),
    accounts,
    sourceMatches,
  };
}
type Identity = ReturnType<typeof scheduleIdentity>;
/** 本地事项在排期数据中的稳定键，供归属需求后的项目拆分同步复用。 */
export function localScheduleItemId(item: PlanItem, identity: Identity): string {
  return item.source && identity.sourceMatches(item.source) ? identity.issue(item.source.instanceId, item.source.kind, item.source.objectId) : 'local:' + item.task.id;
}
function taskSourceLink(task: Pick<PlanItem['task'], 'sourceContextJson'>) {
  if (!task.sourceContextJson) return null;
  try {
    const context: unknown = JSON.parse(task.sourceContextJson);
    if (!context || typeof context !== 'object' || Array.isArray(context)) return null;
    return parseZentaoSourceLink((context as Record<string, unknown>).zentao);
  } catch {
    return null;
  }
}
export function scheduleItemIdForTask(task: Pick<PlanItem['task'], 'id' | 'sourceContextJson'>, identity: Identity): string {
  const source = taskSourceLink(task);
  return source && identity.sourceMatches(source) ? identity.issue(source.instanceId, source.kind, source.objectId) : 'local:' + task.id;
}
/** 从任务记录还原计划页使用的拆分项，供任务详情等独立入口编辑同一份排期。 */
export function scheduleItemForTask(task: PlanItem['task'], identity: Identity, projectNames: ReadonlyMap<string, string>, zh: boolean): ScheduleItem {
  const source = taskSourceLink(task);
  const id = scheduleItemIdForTask(task, identity);
  const sourceProject = source && identity.sourceMatches(source) ? identity.project(source.instanceId, source.projectId) : '';
  const group = sourceProject || 'astra:' + task.projectId;
  const groupName =
    group === 'unknown'
      ? zh
        ? '未关联禅道项目'
        : 'No linked ZenTao project'
      : group.startsWith('astra:')
        ? (projectNames.get(task.projectId) ?? (zh ? '未命名项目' : 'Unnamed project'))
        : zh
          ? '禅道 #' + group.split(':').at(-1)
          : 'ZenTao #' + group.split(':').at(-1);
  const kind: PlanKind = task.taskType === 'defect' ? 'defect' : task.taskType === 'requirement' ? 'requirement' : source?.kind === 'bug' ? 'defect' : source?.kind === 'story' ? 'requirement' : 'task';
  const day = (date?: string) => (date ? (taskScheduleDay(date) ?? undefined) : undefined);
  return {
    id,
    title: task.title,
    kind,
    code: source ? '#' + source.objectId : task.taskCode || '',
    priority: task.priority?.toUpperCase() ?? '',
    group,
    groupName,
    codeProject: task.projectId,
    start: day(task.schedule?.startDate),
    end: day(task.schedule?.endDate),
    complete: task.lifecycle?.state === 'completed' || task.lifecycle?.state === 'cancelled',
  };
}
/** 会话只提供默认拆分，打开页面不写入本地数据，手动选择后以用户决定为准。 */
export function workFor(item: ScheduleItem, data: ScheduleData): Work[] {
  const saved = data.entries[item.id];
  const rows = saved?.work ?? [];
  const assigned = rows.filter((w) => w.project);
  const projects = new Set(assigned.map((w) => w.project));
  if (!saved?.manual) {
    if (!projects.size && item.codeProject) projects.add(item.codeProject);
    for (const id of item.relatedProjects ?? []) projects.add(id);
  }
  const work = [...projects].map((project) => assigned.find((w) => w.project === project) ?? { project, hours: {} });
  const original = rows.find((w) => !w.project);
  // 禅道只给出任务总预计，不能据此推断每天或每个项目的个人投入。
  const planning = localPlanFor(item, data);
  const planningDate = planning?.schedule !== undefined;
  if ((planningDate || (item.remotePlan && !saved?.cleared)) && !item.complete && !rows.some(hasPlannedWork) && work.length <= 1) {
    const effective = effectivePlanSchedule(item, data);
    if (effective) return [{ project: work[0]?.project ?? '', start: taskScheduleDay(effective.startDate)!, end: taskScheduleDay(effective.endDate)!, hours: {} }];
  }
  if (!work.length) return [original ?? { project: '', hours: {} }];
  if (original && hasPlannedWork(original)) {
    // 旧数据仅在唯一代码项目没有独立投入时继承，其他情况等待显式归属。
    if (work.length === 1 && work[0].project !== sharedWork && !hasPlannedWork(work[0])) return [{ ...original, project: work[0].project }];
    work.push(original);
  }
  return work;
}
export function splitProjectsFor(item: ScheduleItem, data: ScheduleData): string[] {
  return workFor(item, data)
    .map((w) => w.project)
    .filter(Boolean);
}
export function hasPlannedWork(work: Work): boolean {
  return work.start != null || Object.keys(work.hours).length > 0;
}
export function pendingWork(item: ScheduleItem, rows: Work[]) {
  return item.complete ? [] : rows.filter((w) => !hasPlannedWork(w));
}
export function scheduleGroupName(item: ScheduleItem, zh: boolean) {
  if (item.group === 'unknown') return zh ? '未关联禅道项目' : 'No linked ZenTao project';
  if (item.group.startsWith('astra:')) return (zh ? '来源项目 · ' : 'Source project · ') + item.groupName;
  if (/^(禅道|ZenTao) #/.test(item.groupName)) return item.groupName;
  return (zh ? '禅道项目 · ' : 'ZenTao project · ') + item.groupName;
}
/** 调整已有归属时保留日期范围，同日投入累加。超出单日上限时拒绝整次写入。 */
function combineWork(target: Work, original: Work): Work {
  const hours = { ...target.hours };
  for (const [day, value] of Object.entries(original.hours)) hours[+day] = (hours[+day] ?? 0) + value;
  return { project: target.project, hours, ...span([target, original]) };
}
export function validHours(rows: Work[]) {
  return rows.every((w) => Object.entries(w.hours).every(([day, h]) => Number.isSafeInteger(Number(day)) && Number.isFinite(h) && h > 0 && h <= 24));
}

/** 同一个事项的各项目投入只累计一次，日容量按当前可见来源的全部事项计算。 */
export function scheduleDayHours(items: readonly ScheduleItem[], data: ScheduleData): Map<number, number> {
  const result = new Map<number, number>();
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    for (const work of workFor(item, data)) {
      for (const [day, hours] of Object.entries(work.hours)) result.set(Number(day), (result.get(Number(day)) ?? 0) + hours);
    }
  }
  return result;
}
export function updateScheduleItemProjects(data: ScheduleData, item: ScheduleItem, projectIds: readonly string[], destination?: string): ScheduleData | null {
  const previous = data.entries[item.id];
  const hadActual = previous?.work.some(hasPlannedWork) ?? false;
  // 规划日期只是未分配范围的显示投影；改变项目归属时不得将该范围写成真实个人安排。
  const work = hadActual ? workFor(item, data) : workFor(item, data).map(({ project, hours }) => ({ project, hours }));
  const wanted = new Set(projectIds.filter(Boolean));
  const next: Work[] = [...wanted].map((project) => work.find((w) => w.project === project) ?? { project, hours: {} });
  const active = work.find((w) => !w.project && hasPlannedWork(w));
  if (active) {
    const target = next.findIndex((w) => w.project === destination || (!destination && next.length === 1 && w.project !== sharedWork && !hasPlannedWork(w)));
    if (target < 0) next.push(active);
    else next[target] = combineWork(next[target], active);
  }
  if (!validHours(next)) return null;
  if (!next.length) next.push({ project: '', hours: {} });
  return { ...data, entries: { ...data.entries, [item.id]: { ...previous, item, work: next, manual: true, cleared: !next.some(hasPlannedWork) && (hadActual || previous?.cleared === true) } } };
}
export function buildScheduleItems(
  local: readonly PlanItem[],
  remote: readonly ZentaoPlanItem[],
  identity: Identity,
  instance: string,
  names: Map<string, string>,
  directory: Map<string, string>,
  completed: string,
  data: ScheduleData,
  zh: boolean,
  confirmedKinds: Readonly<Record<ZentaoLinkKind, boolean>>,
) {
  // 保留旧计划签名；原任务完成由真实生命周期确认，来源计划仍独立。
  void completed;
  const result = new Map<string, ScheduleItem>();
  const day = (date?: string) => (date ? (taskScheduleDay(date) ?? undefined) : undefined);
  const unknown = zh ? '未关联禅道项目' : 'No linked ZenTao project';
  const localKey = (i: PlanItem) => localScheduleItemId(i, identity);
  const localGroups = new Map(local.map((i) => [i.task.id, i.source && identity.sourceMatches(i.source) ? identity.project(i.source.instanceId, i.source.projectId) : undefined]));
  for (const i of local) {
    const { source, task } = i;
    const id = localKey(i);
    const previous = result.get(id);
    let group = localGroups.get(task.id);
    if (!group || group === 'unknown') group = (i.requirementId && localGroups.get(i.requirementId)) || data.entries[id]?.item.group || group || 'astra:' + task.projectId;
    const groupName =
      directory.get(group) ??
      (group.startsWith('astra:') ? names.get(task.projectId) : undefined) ??
      (data.entries[id]?.item.group === group ? data.entries[id]?.item.groupName : undefined) ??
      (group === 'unknown' ? unknown : (zh ? '禅道 #' : 'ZenTao #') + group.split(':').at(-1));
    result.set(id, {
      id,
      title: task.title,
      kind: i.kind,
      code: source ? '#' + source.objectId : task.taskCode || '',
      priority: task.priority?.toUpperCase() ?? '',
      group,
      groupName,
      codeProject: previous?.codeProject ?? task.projectId,
      relatedProjects: previous ? [...new Set([...(previous.relatedProjects ?? []), task.projectId])] : [],
      sourceSchedule: i.schedule,
      start: day(i.schedule?.startDate),
      end: day(i.schedule?.endDate),
      complete: (previous?.complete ?? true) && (task.lifecycle?.state === 'completed' || task.lifecycle?.state === 'cancelled'),
    });
  }
  const stories = new Map(remote.filter((i) => i.kind === 'story').map((i) => [i.objectId, i]));
  for (const r of remote) {
    const id = identity.issue(instance, r.kind, r.objectId);
    const existing = result.get(id);
    const story = r.storyId ? stories.get(r.storyId) : undefined;
    const original = identity.project(instance, r.projectId && r.projectId !== '0' ? r.projectId : story?.projectId);
    const saved = data.entries[id]?.item;
    const group = original === 'unknown' ? (existing?.group ?? saved?.group ?? original) : original;
    const groupName =
      group === 'unknown' ? unknown : directory.get(group) || r.projectName || story?.projectName || (existing?.group === group && existing.groupName) || (saved?.group === group && saved.groupName) || 'ZenTao #' + group.split(':').at(-1);
    result.set(id, {
      ...existing,
      id,
      group,
      groupName,
      code: '#' + r.objectId,
      kind: r.kind === 'story' ? 'requirement' : r.kind === 'bug' ? 'defect' : 'task',
      title: existing?.title ?? r.title,
      priority: existing?.priority || r.priority,
      estimate: r.estimate,
      remotePlan: r.kind === 'task' && (existing ? existing.sourceSchedule != null : !!(r.schedule || r.startDate || r.deadline)),
      sourceSchedule: existing ? (existing.sourceSchedule ?? null) : (r.schedule ?? normalizeTaskSchedule({ startDate: r.startDate ?? r.deadline, endDate: r.deadline ?? r.startDate })),
      start: existing ? existing.start : day(r.schedule?.startDate ?? r.startDate ?? r.deadline),
      end: existing ? existing.end : day(r.schedule?.endDate ?? r.deadline ?? r.startDate),
      complete: existing ? existing.complete : ['closed', 'done', 'cancel', 'resolved'].includes(r.status),
    });
  }
  // 当前范围成功并不代表全库对象消失。凡已有本机规划或投入均保留；无本机安排的旧快照仅在读取不完整时兜底。
  for (const { item, work } of Object.values(data.entries)) {
    if (result.has(item.id) || !item.id.startsWith(identity.prefix(instance))) continue;
    const remoteKind: ZentaoLinkKind = item.kind === 'requirement' ? 'story' : item.kind === 'defect' ? 'bug' : 'task';
    if (confirmedKinds[remoteKind] && !localPlanFor(item, data) && !work.some(hasPlannedWork)) continue;
    result.set(item.id, item);
  }
  return [...result.values()].map((item) => {
    if (!isScopedPlanningItem(item.id)) return item;
    const planning = localPlanFor(item, data);
    const sourceSchedule = item.sourceSchedule !== undefined ? item.sourceSchedule : dateRange(item.start, item.end);
    const effective = effectivePlanSchedule(item, data, sourceSchedule);
    return {
      ...item,
      sourceSchedule,
      priority: planning?.priority?.toUpperCase() ?? item.priority,
      status: planning?.status,
      start: day(effective?.startDate),
      end: day(effective?.endDate),
    };
  });
}
export function span(work: Work[]) {
  const planned = work.filter((w) => w.start != null && w.end != null);
  if (!planned.length) return null;
  return { start: Math.min(...planned.map((w) => w.start!)), end: Math.max(...planned.map((w) => w.end!)) };
}
export function setHours(w: Work, day: number, value: number, from?: number): Work {
  const hours = { ...w.hours };
  if (from != null) delete hours[from];
  if (value) hours[day] = (hours[day] ?? 0) + value;
  const days = Object.keys(hours).map(Number);
  const previousDays = Object.keys(w.hours).map(Number);
  const explicitRange = w.start != null && w.end != null && (previousDays.length === 0 || w.start < Math.min(...previousDays) || w.end > Math.max(...previousDays));
  // 删除最后一天的工时不等于清除用户单独设置的起止范围。
  if (!days.length && explicitRange) return { project: w.project, hours, start: w.start, end: w.end };
  const start = days.length ? Math.min(...days) : undefined,
    end = days.length ? Math.max(...days) : undefined;
  return { project: w.project, hours, start: start != null && w.start != null && from !== w.start ? Math.min(start, w.start) : start, end: end != null && w.end != null && from !== w.end ? Math.max(end, w.end) : end };
}
export type Adjustment = 'start' | 'end' | 'move';
// 拉长不增加工时，缩短时仅移动越界投入。汇总条调整时不平摊或重复计算子项工时。
export function adjust(work: Work[], which: Adjustment, delta: number) {
  const range = span(work);
  if (!delta || !range) return work;
  const start = Math.min(range.start + delta, range.end),
    end = Math.max(range.end + delta, range.start);
  return work.map((w) => {
    if (w.start == null || w.end == null) return w;
    if (which === 'move') return { ...w, start: w.start + delta, end: w.end + delta, hours: Object.fromEntries(Object.entries(w.hours).map(([key, h]) => [+key + delta, h])) };
    const a = which === 'start' ? (w.start === range.start ? start : Math.max(start, w.start)) : Math.min(end, w.start);
    const b = which === 'end' ? (w.end === range.end ? end : Math.min(end, w.end)) : Math.max(start, w.end);
    if (a === w.start && b === w.end) return w;
    const hours: Record<number, number> = {};
    for (const [key, h] of Object.entries(w.hours)) {
      const day = Math.max(a, Math.min(+key, b));
      hours[day] = (hours[day] ?? 0) + h;
    }
    return { ...w, start: a, end: b, hours };
  });
}
