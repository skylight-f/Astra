import { normalizeTaskSchedule, taskScheduleDay, type TaskSchedule } from '@astra/shared';
import type { ScheduleData } from './personalScheduleModel.js';
import type { PlanKind } from './taskPlanModel.js';

export type UnifiedPlanFieldType = 'text' | 'number' | 'date' | 'select' | 'checkbox' | 'multiselect' | 'person' | 'project';
export type UnifiedPlanValue = string | number | boolean | string[] | null;
export type UnifiedPlanReferenceOption = { id: string; name: string };
export type UnifiedPlanPriority = 'p0' | 'p1' | 'p2' | 'p3' | 'p4';
export type UnifiedPlanColumn = { id: string; label: string; labelEn?: string; type: UnifiedPlanFieldType; builtin: boolean; visible: boolean; width: number; options?: string[] };
export type UnifiedPlanFilter = { columnId: string; operator: 'contains' | 'equals' | 'notEquals' | 'isEmpty' | 'notEmpty' | 'gte' | 'lte'; value?: UnifiedPlanValue };
export type UnifiedPlanSort = { columnId: string; direction: 'asc' | 'desc' };
export type UnifiedPlanLayout = { leftWidth: number; scale: 'week' | 'month' };
export type UnifiedPlanLink = { id: string; label: string; url: string };
export type UnifiedPlanSourceRef = { scopedKey: string; kind: 'story' | 'task' | 'bug'; objectId: string; sourceUrl: string };
export type UnifiedPlanRowMetadata = { owner?: string; role?: string; hours?: number; release?: string; risk?: string; links?: UnifiedPlanLink[]; source?: UnifiedPlanSourceRef };
export type UnifiedPlanStandalone = {
  id: string;
  title: string;
  description: string;
  kind: PlanKind;
  status: string;
  priority: UnifiedPlanPriority;
  schedule: TaskSchedule | null;
  projectId?: string;
  createdAt: string;
  updatedAt: string;
};
export type UnifiedPlanItemInput = {
  title: string;
  description?: string;
  kind?: PlanKind;
  status?: string;
  priority?: UnifiedPlanPriority;
  schedule?: TaskSchedule | null;
  projectId?: string | null;
};
export type UnifiedPlanState = {
  version: 1 | 2;
  columns: UnifiedPlanColumn[];
  layout: UnifiedPlanLayout;
  filters: UnifiedPlanFilter[];
  sort?: UnifiedPlanSort;
  values: Record<string, Record<string, UnifiedPlanValue>>;
  items: UnifiedPlanStandalone[];
  metadata: Record<string, UnifiedPlanRowMetadata>;
};

const builtin = (id: string, label: string, labelEn: string, type: UnifiedPlanFieldType, width: number, visible = true): UnifiedPlanColumn => ({ id, label, labelEn, type, builtin: true, width, visible });
export const defaultPlanColumns: readonly UnifiedPlanColumn[] = [
  builtin('title', '事项', 'Item', 'text', 240),
  builtin('kind', '类型', 'Type', 'text', 96),
  builtin('code', '编号', 'Code', 'text', 100, false),
  builtin('source', '来源', 'Source', 'text', 100),
  builtin('project', '项目', 'Project', 'text', 140),
  builtin('requirement', '关联需求', 'Requirement', 'text', 144, false),
  builtin('severity', '严重程度', 'Severity', 'text', 108, false),
  builtin('status', '状态', 'Status', 'text', 112),
  builtin('priority', '优先级', 'Priority', 'text', 92),
  builtin('owner', '负责人', 'Owner', 'text', 116),
  builtin('role', '角色', 'Role', 'text', 100, false),
  builtin('hours', '日负荷（小时）', 'Daily hours', 'number', 116, false),
  builtin('release', '发布日期', 'Release date', 'date', 124, false),
  builtin('risk', '风险', 'Risk', 'text', 150, false),
  builtin('startDate', '开始日期', 'Start date', 'date', 124),
  builtin('endDate', '结束日期', 'End date', 'date', 124),
  builtin('links', '关联', 'Links', 'text', 112, false),
];
const maxCustomColumns = 48;
const maxStandaloneItems = 2000;
export const unifiedPlanStandaloneLimit = maxStandaloneItems;
const maxRows = 10000;
const types: readonly UnifiedPlanFieldType[] = ['text', 'number', 'date', 'select', 'checkbox', 'multiselect', 'person', 'project'];
const extendedType = (type: UnifiedPlanFieldType) => type === 'multiselect' || type === 'person' || type === 'project';
const choiceType = (type: UnifiedPlanFieldType) => type === 'select' || type === 'multiselect' || type === 'person';
const priorities = ['p0', 'p1', 'p2', 'p3', 'p4'] as const;
const kinds = ['requirement', 'task', 'defect'] as const;
const operators = ['contains', 'equals', 'notEquals', 'isEmpty', 'notEmpty', 'gte', 'lte'] as const;
const keys = (value: Record<string, unknown>, allowed: readonly string[]) => Object.keys(value).every((key) => allowed.includes(key));
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value)));
const hasControl = (value: string, allowNewline = false) =>
  Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return (code < 32 && !(allowNewline && (code === 9 || code === 10 || code === 13))) || (code >= 127 && code <= 159);
  });
export function normalizeUnifiedPlanText(value: unknown, max: number, empty = false, allowNewline = false): string | undefined {
  if (typeof value !== 'string' || value.length > max || hasControl(value, allowNewline)) return undefined;
  const result = value.trim();
  return result || (empty ? '' : undefined);
}
const text = normalizeUnifiedPlanText;
function finite(value: unknown, low: number, high: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high;
}
function random(prefix: string): string {
  return prefix + globalThis.crypto.randomUUID();
}
function strictTime(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
function stableLocalId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 && !hasControl(value) && value.trim() === value && !['__proto__', 'constructor', 'prototype'].includes(value);
}

function scopedIdentity(key: string): { kind: UnifiedPlanSourceRef['kind']; objectId: string; host: string; basePath: string } | null {
  if (key.length > 2048 || hasControl(key)) return null;
  const match = /^zt:(\[.*\]):(story|task|bug):([1-9]\d*)$/u.exec(key);
  if (!match) return null;
  try {
    const account: unknown = JSON.parse(match[1]);
    if (!Array.isArray(account) || account.length !== 4 || account.some((value) => typeof value !== 'string') || !account[0] || !account[1] || !account[3] || JSON.stringify(account) !== match[1]) return null;
    const origin = verifiedPlanUrl(account[1]);
    if (!origin || new URL(origin).origin !== account[1] || (account[2] !== '' && (!account[2].startsWith('/') || account[2].endsWith('/') || account[2].includes('?') || account[2].includes('#')))) return null;
    return { kind: match[2] as UnifiedPlanSourceRef['kind'], objectId: match[3], host: account[1], basePath: account[2] };
  } catch {
    return null;
  }
}

export function isUnifiedPlanRowKey(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.startsWith('local:')) return stableLocalId(value.slice(6));
  if (/^plan:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(value)) return true;
  return scopedIdentity(value) !== null;
}

/** 仅验证跳转地址，不主动加载、解析网页或调用外部服务。 */
export function verifiedPlanUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 4096 || value !== value.trim() || hasControl(value) || /\s|\\/u.test(value)) return null;
  try {
    const url = new URL(value);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !url.hostname || url.username || url.password || !/^https?:\/\//iu.test(value)) return null;
    return url.href;
  } catch {
    return null;
  }
}
export function verifiedPlanLinkUrl(value: unknown): string | null {
  const url = verifiedPlanUrl(value);
  return url && new URL(url).protocol === 'https:' ? url : null;
}
export function createPlanLink(label: string, url: string): UnifiedPlanLink | null {
  const safeUrl = verifiedPlanLinkUrl(url);
  const safeLabel = text(label, 120);
  return safeUrl && safeLabel ? { id: random('link:'), label: safeLabel, url: safeUrl } : null;
}
export function verifyPlanSourceRef(value: unknown): UnifiedPlanSourceRef | null {
  if (!record(value) || !keys(value, ['scopedKey', 'kind', 'objectId', 'sourceUrl']) || typeof value.scopedKey !== 'string') return null;
  const identity = scopedIdentity(value.scopedKey);
  const sourceUrl = verifiedPlanUrl(value.sourceUrl);
  if (!identity || !sourceUrl || value.kind !== identity.kind || value.objectId !== identity.objectId) return null;
  const expected = verifiedPlanUrl(`${identity.host}${identity.basePath}/${identity.kind}-view-${identity.objectId}.html`);
  return sourceUrl === expected ? { scopedKey: value.scopedKey, kind: identity.kind, objectId: identity.objectId, sourceUrl } : null;
}

function defaultState(): UnifiedPlanState {
  return { version: 1, columns: defaultPlanColumns.map((column) => ({ ...column })), layout: { leftWidth: 720, scale: 'week' }, filters: [], values: {}, items: [], metadata: {} };
}
function columnOptions(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 40) return null;
  const options = value.map((entry) => text(entry, 120));
  if (options.some((entry) => entry === undefined) || new Set(options).size !== options.length) return null;
  return options as string[];
}
function validWidth(value: unknown): value is number {
  return finite(value, 72, 640) && Number.isInteger(value);
}
function customColumn(value: unknown): UnifiedPlanColumn | null {
  if (
    !record(value) ||
    !keys(value, ['id', 'label', 'type', 'builtin', 'visible', 'width', 'options']) ||
    typeof value.id !== 'string' ||
    !/^custom:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(value.id) ||
    value.builtin !== false ||
    typeof value.visible !== 'boolean' ||
    !validWidth(value.width) ||
    !types.includes(value.type as UnifiedPlanFieldType)
  )
    return null;
  const label = text(value.label, 120);
  if (!label) return null;
  const type = value.type as UnifiedPlanFieldType;
  const options = choiceType(type) ? columnOptions(value.options) : undefined;
  if (options === null || (!choiceType(type) && value.options !== undefined)) return null;
  return { id: value.id, label, type, builtin: false, visible: value.visible, width: value.width, ...(options ? { options } : {}) };
}
function valueFor(column: UnifiedPlanColumn, value: unknown): value is UnifiedPlanValue {
  if (value === null) return true;
  if (column.type === 'text') return typeof value === 'string' && text(value, 2000, true, true) !== undefined;
  if (column.type === 'number') return finite(value, -1e12, 1e12);
  if (column.type === 'date') return taskScheduleDay(value) !== null;
  if (column.type === 'checkbox') return typeof value === 'boolean';
  if (column.type === 'project') return stableLocalId(value);
  if (column.type === 'multiselect')
    return Array.isArray(value) && value.length > 0 && value.length <= 40 && new Set(value).size === value.length && value.every((entry) => typeof entry === 'string' && Boolean(column.options?.includes(entry)));
  return typeof value === 'string' && Boolean(column.options?.includes(value));
}
function layoutValue(value: unknown): UnifiedPlanLayout | null {
  if (!record(value) || !keys(value, ['leftWidth', 'scale']) || !finite(value.leftWidth, 280, 2400) || !Number.isInteger(value.leftWidth) || (value.scale !== 'week' && value.scale !== 'month')) return null;
  return { leftWidth: value.leftWidth, scale: value.scale };
}
function filterValue(value: unknown, columns: readonly UnifiedPlanColumn[]): UnifiedPlanFilter | null {
  if (!record(value) || !keys(value, ['columnId', 'operator', 'value']) || typeof value.columnId !== 'string' || !operators.includes(value.operator as UnifiedPlanFilter['operator'])) return null;
  const column = columns.find((entry) => entry.id === value.columnId);
  if (!column) return null;
  const operator = value.operator as UnifiedPlanFilter['operator'];
  if (operator === 'isEmpty' || operator === 'notEmpty') return { columnId: column.id, operator };
  if (value.value === null || value.value === undefined) return null;
  // 内置字段的实际投影由业务侧提供；校验操作和值类型，不构造任务状态或来源。
  if (column.type === 'multiselect') {
    // 字符串为精确选项成员，数组为精确集合；不按逗号拼接的字符串匹配。
    if (operator === 'contains' || operator === 'equals' || operator === 'notEquals') {
      if (typeof value.value === 'string' && column.options?.includes(value.value)) return { columnId: column.id, operator, value: value.value };
      if (operator !== 'contains' && valueFor(column, value.value) && Array.isArray(value.value)) return { columnId: column.id, operator, value: [...value.value] };
    }
    return null;
  }
  if (operator === 'contains') return typeof value.value === 'string' && text(value.value, 2000) !== undefined && column.type === 'text' ? { columnId: column.id, operator, value: value.value } : null;
  if ((operator === 'gte' || operator === 'lte') && column.type !== 'number' && column.type !== 'date') return null;
  if (!valueFor(column, value.value)) return null;
  return { columnId: column.id, operator, value: value.value };
}
function sortValue(value: unknown, columns: readonly UnifiedPlanColumn[]): UnifiedPlanSort | undefined {
  if (!record(value) || !keys(value, ['columnId', 'direction']) || typeof value.columnId !== 'string' || !columns.some((column) => column.id === value.columnId) || (value.direction !== 'asc' && value.direction !== 'desc')) return undefined;
  return { columnId: value.columnId, direction: value.direction };
}

function itemValue(value: unknown): UnifiedPlanStandalone | null {
  if (
    !record(value) ||
    !keys(value, ['id', 'title', 'description', 'kind', 'status', 'priority', 'schedule', 'projectId', 'createdAt', 'updatedAt']) ||
    typeof value.id !== 'string' ||
    !value.id.startsWith('plan:') ||
    !isUnifiedPlanRowKey(value.id) ||
    !strictTime(value.createdAt) ||
    !strictTime(value.updatedAt) ||
    !kinds.includes(value.kind as PlanKind) ||
    !priorities.includes(value.priority as UnifiedPlanPriority)
  )
    return null;
  const title = text(value.title, 240);
  const description = text(value.description, 12000, true, true);
  const status = text(value.status, 120);
  const schedule = value.schedule === null ? null : normalizeTaskSchedule(value.schedule);
  if (!title || description === undefined || !status || (value.schedule !== null && !schedule) || (value.projectId !== undefined && !stableLocalId(value.projectId))) return null;
  return {
    id: value.id,
    title,
    description,
    kind: value.kind as PlanKind,
    status,
    priority: value.priority as UnifiedPlanPriority,
    schedule,
    ...(value.projectId !== undefined ? { projectId: value.projectId as string } : {}),
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}
function metadataValue(value: unknown): UnifiedPlanRowMetadata | null {
  if (!record(value) || !keys(value, ['owner', 'role', 'hours', 'release', 'risk', 'links', 'source'])) return null;
  const result: UnifiedPlanRowMetadata = {};
  for (const key of ['owner', 'role', 'risk'] as const) {
    if (value[key] === undefined) continue;
    const normalized = text(value[key], key === 'risk' ? 1000 : 120, true, key === 'risk');
    if (normalized === undefined) return null;
    result[key] = normalized;
  }
  if (value.hours !== undefined) {
    if (!finite(value.hours, 0.25, 24)) return null;
    result.hours = value.hours;
  }
  if (value.release !== undefined) {
    if (value.release !== '' && taskScheduleDay(value.release) === null) return null;
    result.release = value.release as string;
  }
  if (value.links !== undefined) {
    if (!Array.isArray(value.links) || value.links.length > 30) return null;
    const seen = new Set<string>();
    const links: UnifiedPlanLink[] = [];
    for (const entry of value.links) {
      if (!record(entry) || !keys(entry, ['id', 'label', 'url']) || typeof entry.id !== 'string' || !/^link:[a-f0-9-]{36}$/u.test(entry.id) || seen.has(entry.id)) return null;
      const label = text(entry.label, 120);
      const url = verifiedPlanLinkUrl(entry.url);
      if (!label || !url) return null;
      seen.add(entry.id);
      links.push({ id: entry.id, label, url });
    }
    if (links.length) result.links = links;
  }
  if (value.source !== undefined) {
    const source = verifyPlanSourceRef(value.source);
    if (!source) return null;
    result.source = source;
  }
  return result;
}

/** 独立从可选字段恢复，损坏的自定义值不能让旧排期、事项或其它有效列失效。 */
function normalizeState(value: unknown): UnifiedPlanState {
  const initial = defaultState();
  if (!record(value) || (value.version !== 1 && value.version !== 2)) return initial;
  const columns: UnifiedPlanColumn[] = [];
  const seen = new Set<string>();
  let customCount = 0;
  if (Array.isArray(value.columns)) {
    for (const entry of value.columns) {
      if (!record(entry) || typeof entry.id !== 'string' || seen.has(entry.id)) continue;
      const base = defaultPlanColumns.find((column) => column.id === entry.id);
      const column = base ? { ...base, visible: base.id === 'title' ? true : typeof entry.visible === 'boolean' ? entry.visible : base.visible, width: validWidth(entry.width) ? entry.width : base.width } : customColumn(entry);
      if (!column || (!column.builtin && (customCount >= maxCustomColumns || (value.version === 1 && extendedType(column.type))))) continue;
      if (!column.builtin) customCount += 1;
      seen.add(column.id);
      columns.push(column);
    }
  }
  for (const column of defaultPlanColumns) if (!seen.has(column.id)) columns.push({ ...column });
  const items: UnifiedPlanStandalone[] = [];
  const itemIds = new Set<string>();
  if (Array.isArray(value.items))
    for (const entry of value.items) {
      const item = itemValue(entry);
      if (!item || itemIds.has(item.id) || items.length >= maxStandaloneItems) continue;
      items.push(item);
      itemIds.add(item.id);
    }
  const applicableRow = (key: string) => isUnifiedPlanRowKey(key) && (!key.startsWith('plan:') || itemIds.has(key));
  const values: UnifiedPlanState['values'] = {};
  if (record(value.values))
    for (const [rowKey, row] of Object.entries(value.values).slice(0, maxRows)) {
      if (!applicableRow(rowKey) || !record(row)) continue;
      const cells: Record<string, UnifiedPlanValue> = {};
      for (const column of columns) if (!column.builtin && Object.hasOwn(row, column.id) && valueFor(column, row[column.id]) && row[column.id] !== null) cells[column.id] = row[column.id] as UnifiedPlanValue;
      if (Object.keys(cells).length) values[rowKey] = cells;
    }
  const metadata: UnifiedPlanState['metadata'] = {};
  if (record(value.metadata))
    for (const [rowKey, entry] of Object.entries(value.metadata).slice(0, maxRows)) {
      if (!applicableRow(rowKey) || !record(entry)) continue;
      // 各可选元信息单独恢复；坏来源链接不应清掉负责人或其它有效链接。
      const fields: UnifiedPlanRowMetadata = {};
      for (const key of ['owner', 'role', 'hours', 'release', 'risk', 'source'] as const) {
        if (entry[key] === undefined) continue;
        const part = metadataValue({ [key]: entry[key] });
        if (part) Object.assign(fields, part);
      }
      if (Array.isArray(entry.links)) {
        const list: UnifiedPlanLink[] = [];
        for (const link of entry.links.slice(0, 30)) {
          const item = metadataValue({ links: [link] })?.links?.[0];
          if (item && !list.some((other) => other.id === item.id)) list.push(item);
        }
        if (list.length) fields.links = list;
      }
      if (Object.keys(fields).length) metadata[rowKey] = fields;
    }
  const filters: UnifiedPlanFilter[] = Array.isArray(value.filters)
    ? value.filters.slice(0, 32).flatMap((filter) => {
        const parsed = filterValue(filter, columns);
        return parsed ? [parsed] : [];
      })
    : [];
  const sort = sortValue(value.sort, columns);
  return { version: value.version, columns, layout: layoutValue(value.layout) ?? initial.layout, filters, ...(sort ? { sort } : {}), values, items, metadata };
}

/** 无损读取旧账本；不对 localStorage 发隐式迁移写入。 */
export function readUnifiedPlan(data: ScheduleData): UnifiedPlanState {
  return normalizeState(data.unifiedPlan);
}

function canonical(value: unknown): string {
  const sort = (entry: unknown): unknown =>
    Array.isArray(entry)
      ? entry.map(sort)
      : record(entry)
        ? Object.fromEntries(
            Object.keys(entry)
              .filter((key) => entry[key] !== undefined)
              .sort()
              .map((key) => [key, sort(entry[key])]),
          )
        : entry;
  return JSON.stringify(sort(value));
}
/** 所有实际写入由原计划 store 的 save(..., expected) CAS 执行。 */
export function setUnifiedPlan(data: ScheduleData, state: UnifiedPlanState): ScheduleData | null {
  // 不覆盖其它版本的未识别新数据，避免将未来 schema 当成空白账本。
  if (data.unifiedPlan !== undefined) {
    const previous = data.unifiedPlan;
    if (!record(previous) || (previous.version !== 1 && previous.version !== 2) || (previous.version === 2 && state.version !== 2)) return null;
    // 读取时仍容忍旧版损坏数据作展示；保存不能将未知/无效字段或值静默丢弃。
    const restored = normalizeState(previous);
    if (
      ['values', 'items', 'metadata', 'filters', 'sort'].some((key) => {
        const raw = previous[key as keyof typeof previous];
        const normalized = restored[key as keyof UnifiedPlanState];
        return raw !== undefined && canonical(raw) !== canonical(normalized);
      })
    )
      return null;
    if (Array.isArray(previous.columns)) {
      const rawCustom = previous.columns.filter((column) => !record(column) || !defaultPlanColumns.some((builtin) => builtin.id === column.id));
      if (canonical(rawCustom) !== canonical(restored.columns.filter((column) => !column.builtin))) return null;
    }
  }
  try {
    const normalized = normalizeState(state);
    if (canonical(state) !== canonical(normalized)) return null;
    return { ...data, unifiedPlan: normalized };
  } catch {
    return null;
  }
}
function rowExists(state: UnifiedPlanState, rowKey: string): boolean {
  return isUnifiedPlanRowKey(rowKey) && (!rowKey.startsWith('plan:') || state.items.some((item) => item.id === rowKey));
}
export function getPlanCellValue(state: UnifiedPlanState, rowKey: string, columnId: string): UnifiedPlanValue {
  const column = state.columns.find((entry) => entry.id === columnId && !entry.builtin);
  const value = state.values[rowKey]?.[columnId];
  return column && rowExists(state, rowKey) && valueFor(column, value) ? value : null;
}
export function setPlanCellValue(state: UnifiedPlanState, rowKey: string, columnId: string, value: UnifiedPlanValue): UnifiedPlanState | null {
  const column = state.columns.find((entry) => entry.id === columnId && !entry.builtin);
  if (!column || !rowExists(state, rowKey) || !valueFor(column, value)) return null;
  const values = { ...state.values },
    row = { ...values[rowKey] };
  if (value === null) delete row[columnId];
  else row[columnId] = Array.isArray(value) ? [...value] : value;
  if (Object.keys(row).length) values[rowKey] = row;
  else delete values[rowKey];
  if (Object.keys(values).length > maxRows) return null;
  return { ...state, values };
}
export function getPlanRowMetadata(state: UnifiedPlanState, rowKey: string): UnifiedPlanRowMetadata | undefined {
  return rowExists(state, rowKey) ? state.metadata[rowKey] : undefined;
}
export function setPlanRowMetadata(state: UnifiedPlanState, rowKey: string, metadata: UnifiedPlanRowMetadata | undefined): UnifiedPlanState | null {
  if (!rowExists(state, rowKey)) return null;
  const validated = metadata === undefined ? {} : metadataValue(metadata);
  if (!validated) return null;
  const next = { ...state.metadata };
  if (Object.keys(validated).length) next[rowKey] = validated;
  else delete next[rowKey];
  if (Object.keys(next).length > maxRows) return null;
  return { ...state, metadata: next };
}
export function createPlanItem(state: UnifiedPlanState, input: UnifiedPlanItemInput): { state: UnifiedPlanState; item: UnifiedPlanStandalone } | null {
  if (state.items.length >= maxStandaloneItems || !record(input) || !keys(input, ['title', 'description', 'kind', 'status', 'priority', 'schedule', 'projectId'])) return null;
  const time = new Date().toISOString();
  const item = itemValue({
    id: random('plan:'),
    title: input.title,
    description: input.description ?? '',
    kind: input.kind ?? 'task',
    status: input.status ?? 'draft',
    priority: input.priority ?? 'p2',
    schedule: input.schedule ?? null,
    ...(input.projectId != null ? { projectId: input.projectId } : {}),
    createdAt: time,
    updatedAt: time,
  });
  return item ? { state: { ...state, items: [...state.items, item] }, item } : null;
}
export function updatePlanItem(state: UnifiedPlanState, id: string, patch: Partial<UnifiedPlanItemInput>): UnifiedPlanState | null {
  const previous = state.items.find((item) => item.id === id);
  if (!previous || !record(patch) || !keys(patch, ['title', 'description', 'kind', 'status', 'priority', 'schedule', 'projectId'])) return null;
  const candidate = { ...previous, ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)), updatedAt: new Date().toISOString() };
  if (patch.projectId === null) delete candidate.projectId;
  const item = itemValue(candidate);
  return item ? { ...state, items: state.items.map((entry) => (entry.id === id ? item : entry)) } : null;
}
export function removePlanItem(state: UnifiedPlanState, id: string): UnifiedPlanState | null {
  if (!state.items.some((entry) => entry.id === id)) return null;
  const values = { ...state.values },
    metadata = { ...state.metadata };
  delete values[id];
  delete metadata[id];
  return { ...state, items: state.items.filter((entry) => entry.id !== id), values, metadata };
}

export function addPlanField(state: UnifiedPlanState, input: { label: string; type: UnifiedPlanFieldType; options?: string[]; width?: number }): { state: UnifiedPlanState; column: UnifiedPlanColumn } | null {
  if (state.columns.filter((entry) => !entry.builtin).length >= maxCustomColumns) return null;
  const column = customColumn({ id: random('custom:'), label: input.label, type: input.type, builtin: false, visible: true, width: input.width ?? 140, ...(input.options !== undefined ? { options: input.options } : {}) });
  if (!column || state.columns.some((entry) => entry.label.toLowerCase() === column.label.toLowerCase())) return null;
  return { state: { ...state, version: extendedType(column.type) ? 2 : state.version, columns: [...state.columns, column] }, column };
}
export function updatePlanColumn(state: UnifiedPlanState, columnId: string, patch: Partial<Pick<UnifiedPlanColumn, 'label' | 'type' | 'options' | 'visible' | 'width'>>): UnifiedPlanState | null {
  const previous = state.columns.find((entry) => entry.id === columnId);
  if (!previous || !record(patch) || !keys(patch, ['label', 'type', 'options', 'visible', 'width'])) return null;
  if (previous.builtin && Object.keys(patch).some((key) => key !== 'visible' && key !== 'width')) return null;
  const candidate = { ...previous, ...patch };
  if (candidate.id === 'title' && !candidate.visible) return null;
  if (!validWidth(candidate.width) || typeof candidate.visible !== 'boolean') return null;
  if (!choiceType(candidate.type) && candidate.options !== undefined) delete candidate.options;
  const column = previous.builtin ? candidate : customColumn(candidate);
  if (!column || state.columns.some((entry) => entry.id !== columnId && entry.label.toLowerCase() === column.label.toLowerCase())) return null;
  const values = { ...state.values };
  const filters = state.filters.map((filter) => ({ ...filter }));
  const typeChanged = column.type !== previous.type;
  const hasValues = Object.values(state.values).some((row) => Object.hasOwn(row, columnId));
  const hasFilters = filters.some((filter) => filter.columnId === columnId);
  // 人员/项目 ID 不能在其它类型中冒充显示名或跨目录改变身份。
  if (typeChanged && (hasValues || hasFilters) && [previous.type, column.type].some((type) => type === 'person' || type === 'project')) return null;
  for (const [rowKey, row] of Object.entries(state.values)) {
    if (!Object.hasOwn(row, columnId)) continue;
    const existing = row[columnId];
    let converted = existing;
    if (previous.type === 'select' && column.type === 'multiselect' && typeof existing === 'string') converted = [existing];
    if (previous.type === 'multiselect' && column.type === 'select' && Array.isArray(existing)) {
      if (existing.length !== 1) return null;
      converted = existing[0];
    }
    if (!valueFor(column, converted)) return null;
    if (converted !== existing) values[rowKey] = { ...row, [columnId]: converted };
  }
  if (previous.type === 'multiselect' && column.type === 'select') {
    for (const filter of filters) {
      if (filter.columnId !== columnId) continue;
      if (Array.isArray(filter.value)) {
        if (filter.value.length !== 1) return null;
        filter.value = filter.value[0];
      }
      if (filter.operator === 'contains') filter.operator = 'equals';
    }
  }
  const columns = state.columns.map((entry) => (entry.id === columnId ? column : entry));
  if (filters.some((filter) => !filterValue(filter, columns))) return null;
  return { ...state, version: extendedType(column.type) ? 2 : state.version, columns, values, filters };
}
export function removePlanField(state: UnifiedPlanState, columnId: string): UnifiedPlanState | null {
  if (!state.columns.some((entry) => entry.id === columnId && !entry.builtin)) return null;
  const values: UnifiedPlanState['values'] = {};
  for (const [rowKey, row] of Object.entries(state.values)) {
    const next = { ...row };
    delete next[columnId];
    if (Object.keys(next).length) values[rowKey] = next;
  }
  const result = { ...state, columns: state.columns.filter((entry) => entry.id !== columnId), values, filters: state.filters.filter((filter) => filter.columnId !== columnId) };
  if (result.sort?.columnId === columnId) delete result.sort;
  return result;
}
export function movePlanColumn(state: UnifiedPlanState, columnId: string, toIndex: number): UnifiedPlanState | null {
  const from = state.columns.findIndex((entry) => entry.id === columnId);
  if (from < 0 || !Number.isInteger(toIndex) || toIndex < 0 || toIndex >= state.columns.length) return null;
  const columns = [...state.columns];
  const [column] = columns.splice(from, 1);
  columns.splice(toIndex, 0, column);
  return { ...state, columns };
}
export function setPlanLayout(state: UnifiedPlanState, patch: Partial<UnifiedPlanLayout>): UnifiedPlanState | null {
  const layout = layoutValue({ ...state.layout, ...patch });
  return layout ? { ...state, layout } : null;
}
export function setPlanFilters(state: UnifiedPlanState, filters: UnifiedPlanFilter[]): UnifiedPlanState | null {
  if (!Array.isArray(filters) || filters.length > 32) return null;
  const normalized = filters.map((filter) => filterValue(filter, state.columns));
  return normalized.some((filter) => !filter) ? null : { ...state, filters: normalized as UnifiedPlanFilter[] };
}
export function setPlanSort(state: UnifiedPlanState, sort: UnifiedPlanSort | null): UnifiedPlanState | null {
  if (sort === null) {
    const next = { ...state };
    delete next.sort;
    return next;
  }
  const value = sortValue(sort, state.columns);
  return value ? { ...state, sort: value } : null;
}
export function comparePlanValues(a: UnifiedPlanValue, b: UnifiedPlanValue): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const next = a[i].localeCompare(b[i], undefined, { numeric: true, sensitivity: 'base' }) || (a[i] < b[i] ? -1 : a[i] > b[i] ? 1 : 0);
      if (next) return next;
    }
    return a.length - b.length;
  }
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}
export function matchesPlanFilters(state: UnifiedPlanState, resolveValue: (columnId: string) => UnifiedPlanValue): boolean {
  return state.filters.every((filter) => {
    const value = resolveValue(filter.columnId),
      empty = value === null || value === '' || (Array.isArray(value) && value.length === 0);
    const target = filter.value ?? null;
    if (filter.operator === 'isEmpty') return empty;
    if (filter.operator === 'notEmpty') return !empty;
    if (Array.isArray(value) || Array.isArray(target)) {
      const equal = Array.isArray(value) && (Array.isArray(target) ? value.length === target.length && target.every((entry) => value.includes(entry)) : typeof target === 'string' && value.includes(target));
      if (filter.operator === 'contains' || filter.operator === 'equals') return equal;
      if (filter.operator === 'notEquals') return !equal;
      return false;
    }
    if (filter.operator === 'contains') return typeof value === 'string' && typeof target === 'string' && value.toLocaleLowerCase().includes(target.toLocaleLowerCase());
    if (filter.operator === 'equals') return value === target;
    if (filter.operator === 'notEquals') return value !== target;
    if (empty || target === null) return false;
    const compare = comparePlanValues(value, target);
    return filter.operator === 'gte' ? compare >= 0 : compare <= 0;
  });
}
