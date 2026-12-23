import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type WheelEvent } from 'react';
import { taskScheduleDay } from '@astra/shared';
import { Button } from '../ui/Button.js';
import { FormDialog } from '../ui/FormDialog.js';
import { AstraSelect } from '../AstraSelect.js';
import { PlanDayLabel } from './PlanDayLabel.js';
import { formatPlanRange, planDays, type planPeriod } from './taskPlanModel.js';
import { TaskPlanTypeTag, type PlanTimelineItem, type PlanTimelineRow } from './TaskPlanTimeline.js';
import {
  comparePlanValues,
  getPlanCellValue,
  matchesPlanFilters,
  setPlanLayout,
  setPlanFilters,
  setPlanSort,
  updatePlanColumn,
  type UnifiedPlanColumn,
  type UnifiedPlanFilter,
  type UnifiedPlanState,
  type UnifiedPlanValue,
} from './unifiedPlanModel.js';
import { PlanColumnConfigDialog } from './PlanColumnConfigDialog.js';
import './unifiedPlanBoard.css';

export interface UnifiedPlanItem extends PlanTimelineItem {
  code?: string;
  /** 包含导入原单编号与未单列展示的事项搜索信息。 */
  searchTerms?: readonly string[];
  sourceLabel?: string;
  priority?: string;
  requirementLabel?: string;
  severity?: string;
  owner?: string;
  role?: string;
  hours?: number;
  release?: string;
  risk?: string;
  externalLinks?: { label: string; url: string }[];
}
export type UnifiedPlanRow = Omit<PlanTimelineRow, 'item'> & { item: UnifiedPlanItem };
interface Props {
  language: 'zh-CN' | 'en-US';
  today: string;
  period: ReturnType<typeof planPeriod>;
  rows: UnifiedPlanRow[];
  state: UnifiedPlanState;
  onStateChange(state: UnifiedPlanState): void | boolean;
  selectedId: string | null;
  loading?: boolean;
  failed?: boolean;
  onNavigateDate?(date: string): void;
  onRangeChange?(range: { first: number; last: number }): void;
  onToggle?(id: string): void;
  onOpenLink?(url: string): void;
}
function labelFor(column: UnifiedPlanColumn, zh: boolean) {
  return zh ? column.label : column.labelEn || column.label;
}
function kindText(item: UnifiedPlanItem, zh: boolean) {
  return item.kind === 'requirement' ? (zh ? '需求' : 'Requirement') : item.kind === 'defect' ? 'Bug' : zh ? '任务' : 'Task';
}
function valueFor(state: UnifiedPlanState, item: UnifiedPlanItem, id: string, zh: boolean): UnifiedPlanValue {
  switch (id) {
    case 'title':
      return item.title;
    case 'code':
      return item.code ?? null;
    case 'kind':
      return kindText(item, zh);
    case 'source':
      return item.sourceLabel ?? null;
    case 'project':
      return item.projectLabel ?? item.project?.name ?? null;
    case 'status':
      return item.status;
    case 'priority':
      return item.priority ?? null;
    case 'startDate':
      return item.schedule?.startDate ?? null;
    case 'endDate':
      return item.schedule?.endDate ?? null;
    case 'owner':
      return item.owner ?? null;
    case 'role':
      return item.role ?? null;
    case 'hours':
      return item.hours ?? null;
    case 'release':
      return item.release ?? null;
    case 'risk':
      return item.risk ?? null;
    case 'requirement':
      return item.requirementLabel ?? null;
    case 'severity':
      return item.severity ?? null;
    case 'links':
      return [...(item.externalLinks ?? []).map((link) => link.label), ...(item.sourceUrl ? [zh ? '原单' : 'Original'] : [])].join(' · ') || null;
    default:
      return getPlanCellValue(state, item.id, id);
  }
}
function display(value: UnifiedPlanValue, zh: boolean) {
  return value === null || value === '' ? '—' : typeof value === 'boolean' ? (value ? (zh ? '是' : 'Yes') : zh ? '否' : 'No') : String(value);
}
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const columnMin = 72;
const columnMax = 640;
const splitMin = 280;
const splitMax = 2400;
function isSafeLink(raw: string) {
  try {
    const url = new URL(raw);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}
type Drag = { start: number; origin: number; preview: (value: number) => void; commit: (value: number) => void; min: number; max: number };
function separator(event: PointerEvent<HTMLElement>, origin: number, min: number, max: number, preview: Drag['preview'], commit: Drag['commit'], drag: React.MutableRefObject<Drag | null>) {
  if (event.button !== 0) return;
  event.preventDefault();
  event.currentTarget.setPointerCapture(event.pointerId);
  drag.current = { start: event.clientX, origin, min, max, preview, commit };
}
function moveSeparator(event: PointerEvent<HTMLElement>, drag: React.MutableRefObject<Drag | null>, finish = false) {
  const current = drag.current;
  if (!current) return;
  const value = clamp(Math.round(current.origin + event.clientX - current.start), current.min, current.max);
  if (finish) {
    drag.current = null;
    current.commit(value);
  } else current.preview(value);
}
function keySeparator(event: KeyboardEvent<HTMLElement>, value: number, min: number, max: number, commit: Drag['commit']) {
  let next: number;
  if (event.key === 'Home') next = min;
  else if (event.key === 'End') next = max;
  else if (event.key === 'ArrowLeft') next = value - (event.shiftKey ? 40 : 10);
  else if (event.key === 'ArrowRight') next = value + (event.shiftKey ? 40 : 10);
  else return;
  event.preventDefault();
  commit(clamp(next, min, max));
}

type FilterOperator = UnifiedPlanFilter['operator'];
const filterLabels: Record<FilterOperator, [string, string]> = {
  contains: ['包含', 'Contains'],
  equals: ['等于', 'Equals'],
  notEquals: ['不等于', 'Does not equal'],
  isEmpty: ['为空', 'Is empty'],
  notEmpty: ['不为空', 'Is not empty'],
  gte: ['大于或等于', 'At least'],
  lte: ['小于或等于', 'At most'],
};
function filterOperators(column: UnifiedPlanColumn): FilterOperator[] {
  return [...(column.type === 'text' ? (['contains'] as const) : []), 'equals', 'notEquals', ...(column.type === 'number' || column.type === 'date' ? (['gte', 'lte'] as const) : []), 'isEmpty', 'notEmpty'];
}
function filterWithoutValue(operator: FilterOperator) {
  return operator === 'isEmpty' || operator === 'notEmpty';
}
type FilterFormRow = { key: string; columnId: string; operator: FilterOperator; value: string };
function toFilterRows(filters: UnifiedPlanFilter[]): FilterFormRow[] {
  return filters.map((filter, index) => ({ key: 'existing-' + index, columnId: filter.columnId, operator: filter.operator, value: filter.value === undefined || filter.value === null ? '' : String(filter.value) }));
}
function filterDraftValue(column: UnifiedPlanColumn, raw: string): UnifiedPlanValue | null {
  if (!raw.trim()) return null;
  if (column.type === 'number') {
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  }
  if (column.type === 'checkbox') return raw === 'true' ? true : raw === 'false' ? false : null;
  return raw;
}
/** 字段筛选独立草稿，保存冲突时不覆盖同一账本的其他字段配置。 */
function PlanFieldFilters({ state, zh, onApply, onClose }: { state: UnifiedPlanState; zh: boolean; onApply(next: UnifiedPlanState | null): boolean; onClose(): void }) {
  const [base, setBase] = useState(() => JSON.stringify([state.columns, state.filters]));
  const [draft, setDraft] = useState(() => toFilterRows(state.filters));
  const [error, setError] = useState('');
  const nextId = useRef(0);
  const stale = base !== JSON.stringify([state.columns, state.filters]);
  const dirty = JSON.stringify(draft.map(({ columnId, operator, value }) => ({ columnId, operator, value }))) !== JSON.stringify(toFilterRows(state.filters).map(({ columnId, operator, value }) => ({ columnId, operator, value })));
  function change(key: string, patch: Partial<FilterFormRow>) {
    setError('');
    setDraft((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }
  function add() {
    const column = state.columns.find((entry) => entry.visible) ?? state.columns[0];
    if (!column) return;
    setDraft((rows) => [...rows, { key: 'new-' + nextId.current++, columnId: column.id, operator: filterOperators(column)[0], value: '' }]);
  }
  function submit() {
    if (stale) return;
    const converted: UnifiedPlanFilter[] = [];
    for (const row of draft) {
      const column = state.columns.find((entry) => entry.id === row.columnId);
      if (!column || !filterOperators(column).includes(row.operator)) {
        setError(zh ? '有条件的字段已不可用，请重新选择。' : 'A filter field is unavailable. Select it again.');
        return;
      }
      if (filterWithoutValue(row.operator)) {
        converted.push({ columnId: column.id, operator: row.operator });
        continue;
      }
      const value = filterDraftValue(column, row.value);
      if (value === null) {
        setError(zh ? '请填写每个条件的有效值。' : 'Enter a valid value for each condition.');
        return;
      }
      converted.push({ columnId: column.id, operator: row.operator, value });
    }
    const next = setPlanFilters(state, converted);
    if (!next) {
      setError(zh ? '条件不合法，请检查数值、日期和字段类型。' : 'Check filter values, dates and field types.');
      return;
    }
    if (onApply(next)) onClose();
    else setError(zh ? '筛选未保存，草稿保留。请重新核对最新状态。' : 'Filters were not saved. Your draft is retained. Check the latest state.');
  }
  return (
    <FormDialog
      title={zh ? '字段筛选' : 'Field filters'}
      description={zh ? '所有条件同时满足时才显示事项，表格与甘特图使用相同结果。字段配置保存在本机计划。' : 'Items must match every condition. The table and Gantt chart use the same results. Filters are saved locally.'}
      className="unified-plan-filter-dialog"
      zh={zh}
      busy={false}
      submitLabel={zh ? '应用筛选' : 'Apply filters'}
      submitDisabled={stale || !dirty}
      onClose={() => {
        if (!dirty || window.confirm(zh ? '筛选条件尚未保存，确认放弃？' : 'Discard unsaved filter changes?')) onClose();
      }}
      onSubmit={submit}
    >
      {stale ? (
        <div className="unified-plan-filter-message" role="alert">
          <p>{zh ? '字段或筛选条件已在其他位置改变，请重新读取后设置。' : 'Fields or filters changed elsewhere. Reload before editing.'}</p>
          <Button
            size="compact"
            onClick={() => {
              if (window.confirm(zh ? '重新读取会丢弃此筛选草稿，继续？' : 'Reloading discards this filter draft. Continue?')) {
                setBase(JSON.stringify([state.columns, state.filters]));
                setDraft(toFilterRows(state.filters));
                setError('');
              }
            }}
          >
            {zh ? '重新读取条件' : 'Reload conditions'}
          </Button>
        </div>
      ) : null}
      {draft.map((row, index) => {
        const column = state.columns.find((entry) => entry.id === row.columnId);
        const fieldLabel = (zh ? '筛选字段 ' : 'Filter field ') + (index + 1);
        const opLabel = (zh ? '筛选条件 ' : 'Filter operator ') + (index + 1);
        const valueLabel = (zh ? '筛选值 ' : 'Filter value ') + (index + 1);
        return (
          <div className="unified-plan-filter-rule" key={row.key}>
            <label>
              <span>{fieldLabel}</span>
              <AstraSelect
                size="regular"
                ariaLabel={fieldLabel}
                value={row.columnId}
                disabled={stale}
                options={state.columns.map((entry) => ({ value: entry.id, label: labelFor(entry, zh) }))}
                onChange={(columnId) => {
                  const selected = state.columns.find((entry) => entry.id === columnId);
                  if (selected) change(row.key, { columnId, operator: filterOperators(selected)[0], value: '' });
                }}
              />
            </label>
            <label>
              <span>{opLabel}</span>
              <AstraSelect
                size="regular"
                ariaLabel={opLabel}
                value={row.operator}
                disabled={stale || !column}
                options={(column ? filterOperators(column) : []).map((operator) => ({ value: operator, label: filterLabels[operator][zh ? 0 : 1] }))}
                onChange={(operator) => {
                  if (column && filterOperators(column).includes(operator as FilterOperator)) change(row.key, { operator: operator as FilterOperator, value: filterWithoutValue(operator as FilterOperator) ? '' : row.value });
                }}
              />
            </label>
            <label>
              <span>{valueLabel}</span>
              {!column || filterWithoutValue(row.operator) ? (
                <span className="unified-plan-filter-no-value">—</span>
              ) : column.type === 'select' || column.type === 'checkbox' ? (
                <AstraSelect
                  size="regular"
                  ariaLabel={valueLabel}
                  value={row.value}
                  disabled={stale}
                  options={[
                    { value: '', label: zh ? '请选择' : 'Select…' },
                    ...(column.type === 'checkbox'
                      ? [
                          { value: 'true', label: zh ? '是' : 'Yes' },
                          { value: 'false', label: zh ? '否' : 'No' },
                        ]
                      : (column.options ?? []).map((option) => ({ value: option, label: option }))),
                  ]}
                  onChange={(value) => change(row.key, { value })}
                />
              ) : (
                <input
                  aria-label={valueLabel}
                  type={column.type === 'number' ? 'number' : column.type === 'date' ? 'date' : 'text'}
                  step={column.type === 'number' ? 'any' : undefined}
                  value={row.value}
                  disabled={stale}
                  onChange={(event) => change(row.key, { value: event.target.value })}
                />
              )}
            </label>
            <Button
              size="compact"
              disabled={stale}
              aria-label={(zh ? '移除条件 ' : 'Remove condition ') + (index + 1)}
              onClick={() => {
                setDraft((rows) => rows.filter((entry) => entry.key !== row.key));
                setError('');
              }}
            >
              {zh ? '移除' : 'Remove'}
            </Button>
          </div>
        );
      })}
      {!draft.length ? <p className="unified-plan-filter-empty">{zh ? '未设置字段条件，显示所有符合其他筛选的事项。' : 'No field filters. Show all items matching the other filters.'}</p> : null}
      <div className="unified-plan-filter-actions">
        <Button size="compact" disabled={stale || draft.length >= 32} onClick={add}>
          {zh ? '新增条件' : 'Add condition'}
        </Button>
        <Button
          size="compact"
          disabled={stale || !draft.length}
          onClick={() => {
            setDraft([]);
            setError('');
          }}
        >
          {zh ? '清除全部条件' : 'Clear all conditions'}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="unified-plan-filter-message">
          {error}
        </p>
      ) : null}
    </FormDialog>
  );
}

/** 共同垂直滚动面只构建一组行。左右各自横滚，所有行和日期轴使用同一个宽度模型。 */
export function UnifiedPlanBoard({ language, today, period, rows, state, onStateChange, selectedId, loading, failed, onNavigateDate, onRangeChange, onToggle, onOpenLink }: Props) {
  const zh = language === 'zh-CN';
  const board = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const tableScroll = useRef<HTMLDivElement>(null);
  const timelineScroll = useRef<HTMLDivElement>(null);
  const latest = useRef({ state, onStateChange });
  latest.current = { state, onStateChange };
  const drag = useRef<Drag | null>(null);
  const [available, setAvailable] = useState(800);
  const [splitPreview, setSplitPreview] = useState<number | null>(null);
  const [columnPreview, setColumnPreview] = useState<{ id: string; width: number } | null>(null);
  const [search, setSearch] = useState('');
  const [showConfig, setShowConfig] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const notifiedRange = useRef('');
  const [offsets, setOffsets] = useState({ table: 0, timeline: 0 });
  const [scrollbarWidth, setScrollbarWidth] = useState(0);
  const columns = state.columns.filter((column) => column.visible);
  const widthFor = (column: UnifiedPlanColumn) => (columnPreview?.id === column.id ? columnPreview.width : column.width);
  const gridTemplate = columns.map((column) => widthFor(column) + 'px').join(' ');
  const tableWidth = columns.reduce((sum, column) => sum + widthFor(column), 0);
  const visualSplitMin = Math.min(splitMin, Math.floor(available / 2));
  const actualSplitMax = Math.max(visualSplitMin, Math.min(splitMax, available - 160 - scrollbarWidth - 8));
  const split = clamp(splitPreview ?? state.layout.leftWidth, visualSplitMin, actualSplitMax);
  const start = period.first - period.length;
  const count = period.length * 3;
  const dayWidth = period.scale === 'week' ? 72 : 42;
  const timelineWidth = dayWidth * count;
  const viewportTimelineWidth = Math.max(0, available - split - scrollbarWidth - 7);
  const days = useMemo(() => planDays(start, count), [start, count]);
  const todayDay = taskScheduleDay(today);
  const query = search.trim().toLocaleLowerCase();
  const visibleRows = useMemo(() => {
    const resolve = (item: UnifiedPlanItem, id: string) => valueFor(state, item, id, zh);
    const filtered = rows.filter(
      ({ item }) =>
        matchesPlanFilters(state, (id) => resolve(item, id)) &&
        (!query ||
          [item.title, item.code, ...(item.searchTerms ?? []), ...state.columns.map((column) => resolve(item, column.id))].some((value) =>
            String(value ?? '')
              .toLocaleLowerCase()
              .includes(query),
          )),
    );
    const order = state.sort;
    return order ? [...filtered].sort((a, b) => comparePlanValues(resolve(a.item, order.columnId), resolve(b.item, order.columnId)) * (order.direction === 'asc' ? 1 : -1)) : filtered;
  }, [rows, state, zh, query]);
  useLayoutEffect(() => {
    const el = board.current;
    if (!el) return;
    const scroller = body.current;
    let frame: number | null = null;
    let lastWidth = -1;
    let lastScrollbar = -1;
    const measure = () => {
      const width = el.clientWidth;
      const scrollbar = scroller ? Math.max(0, scroller.offsetWidth - scroller.clientWidth) : 0;
      if (width !== lastWidth) {
        lastWidth = width;
        setAvailable(width);
      }
      if (scrollbar !== lastScrollbar) {
        lastScrollbar = scrollbar;
        setScrollbarWidth(scrollbar);
      }
    };
    measure();
    const observer = new ResizeObserver(() => {
      // 两侧共用滚动区；在下一帧同步尺寸，避免尺寸通知期间再次改变所观察的容器。
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        measure();
      });
    });
    observer.observe(el);
    if (scroller) observer.observe(scroller);
    return () => {
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, []);
  useLayoutEffect(() => {
    if (timelineScroll.current) timelineScroll.current.scrollLeft = period.length * dayWidth;
  }, [period.first, period.length, dayWidth]);
  useLayoutEffect(() => {
    const el = timelineScroll.current;
    if (!el) return;
    const first = start + Math.floor(offsets.timeline / dayWidth);
    const last = Math.min(start + count - 1, start + Math.ceil((offsets.timeline + el.clientWidth) / dayWidth) - 1);
    const key = first + ':' + last;
    if (key !== notifiedRange.current) {
      notifiedRange.current = key;
      onRangeChange?.({ first, last });
    }
  }, [offsets.timeline, start, count, dayWidth, split, available, onRangeChange]);
  function save(next: UnifiedPlanState | null) {
    if (!next) {
      setSaveFailed(true);
      return false;
    }
    const result = latest.current.onStateChange(next);
    setSaveFailed(result === false);
    return result !== false;
  }
  function commitSplit(finalWidth: number) {
    setSplitPreview(null);
    if (actualSplitMax < splitMin) return;
    const current = latest.current;
    const next = setPlanLayout(current.state, { leftWidth: clamp(finalWidth, splitMin, splitMax) });
    save(next);
  }
  function commitColumn(id: string, finalWidth: number) {
    setColumnPreview(null);
    const current = latest.current;
    save(updatePlanColumn(current.state, id, { width: finalWidth }));
  }
  function sort(column: UnifiedPlanColumn) {
    const current = latest.current;
    const previous = current.state.sort;
    const next = setPlanSort(current.state, previous?.columnId === column.id ? (previous.direction === 'asc' ? { columnId: column.id, direction: 'desc' } : null) : { columnId: column.id, direction: 'asc' });
    save(next);
  }
  function horizontalWheel(event: WheelEvent, side: 'table' | 'timeline') {
    const amount = event.deltaX || (event.shiftKey ? event.deltaY : 0);
    if (!amount) return;
    const scroll = side === 'table' ? tableScroll.current : timelineScroll.current;
    if (scroll) scroll.scrollLeft += amount * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroll.clientWidth : 1);
  }
  function revealFocus(event: React.FocusEvent<HTMLElement>, side: 'table' | 'timeline') {
    const holder = event.currentTarget;
    const focused = event.target as HTMLElement;
    const pane = holder.getBoundingClientRect();
    const target = focused.getBoundingClientRect();
    const scroll = side === 'table' ? tableScroll.current : timelineScroll.current;
    if (!scroll || focused === holder) return;
    if (target.left < pane.left) scroll.scrollLeft += target.left - pane.left;
    else if (target.right > pane.right && target.width < pane.width) scroll.scrollLeft += target.right - pane.right;
  }
  function syncOffset(side: 'table' | 'timeline', value: number) {
    setOffsets((previous) => (previous[side] === value ? previous : { ...previous, [side]: value }));
  }
  const style = {
    '--unified-left': split + 'px',
    '--unified-scrollbar': scrollbarWidth + 'px',
    '--unified-table-width': tableWidth + 'px',
    '--unified-timeline-width': timelineWidth + 'px',
    '--unified-day-width': dayWidth + 'px',
    '--unified-table-offset': offsets.table + 'px',
    '--unified-timeline-offset': offsets.timeline + 'px',
    '--unified-grid': gridTemplate,
  } as CSSProperties;
  return (
    <section className="unified-plan-board" ref={board} style={style} aria-label={zh ? '统一计划工作台' : 'Unified planning board'}>
      <div className="unified-plan-tools">
        <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={zh ? '搜索事项或字段' : 'Search items or fields'} aria-label={zh ? '搜索事项或字段' : 'Search items or fields'} />
        <span role="status">
          {visibleRows.length}/{rows.length} {zh ? '项' : 'items'}
          {loading ? (zh ? ' · 正在刷新…' : ' · Refreshing…') : ''}
          {failed ? (zh ? ' · 来源读取失败' : ' · Source unavailable') : ''}
        </span>
        <Button size="compact" onClick={() => setShowFilters(true)} aria-label={zh ? '字段筛选' : 'Field filters'}>
          {zh ? '字段筛选' : 'Field filters'}
          {state.filters.length ? ' (' + state.filters.length + ')' : ''}
        </Button>
        {state.filters.length ? (
          <Button size="compact" onClick={() => save(setPlanFilters(latest.current.state, []))}>
            {zh ? '清除筛选' : 'Clear filters'}
          </Button>
        ) : null}
        <Button size="compact" onClick={() => setShowConfig(true)}>
          {zh ? '字段与布局' : 'Fields & layout'}
        </Button>
        {saveFailed ? <span role="alert">{zh ? '布局未保存，请重新核对。' : 'Layout not saved. Please review and try again.'}</span> : null}
      </div>
      <div className="unified-plan-head unified-plan-pair">
        <div className="unified-plan-clip" onWheel={(event) => horizontalWheel(event, 'table')} onFocus={(event) => revealFocus(event, 'table')}>
          <div className="unified-plan-columns unified-plan-table-track" role="row">
            {columns.map((column) => {
              const direction = state.sort?.columnId === column.id ? state.sort.direction : undefined;
              const width = widthFor(column);
              return (
                <div role="columnheader" aria-sort={direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : 'none'} className="unified-plan-column-head" key={column.id}>
                  <button type="button" className="unified-plan-sort" onClick={() => sort(column)} title={labelFor(column, zh)}>
                    {labelFor(column, zh)}
                    {direction ? (direction === 'asc' ? ' ↑' : ' ↓') : ''}
                  </button>
                  <span
                    role="separator"
                    tabIndex={0}
                    aria-orientation="vertical"
                    aria-label={(zh ? '调整列宽：' : 'Resize column: ') + labelFor(column, zh)}
                    aria-valuemin={columnMin}
                    aria-valuemax={columnMax}
                    aria-valuenow={width}
                    className="unified-plan-column-resize"
                    onPointerDown={(event) =>
                      separator(
                        event,
                        width,
                        columnMin,
                        columnMax,
                        (next) => setColumnPreview({ id: column.id, width: next }),
                        (next) => commitColumn(column.id, next),
                        drag,
                      )
                    }
                    onPointerMove={(event) => moveSeparator(event, drag)}
                    onPointerUp={(event) => moveSeparator(event, drag, true)}
                    onPointerCancel={() => {
                      drag.current = null;
                      setColumnPreview(null);
                    }}
                    onKeyDown={(event) => keySeparator(event, width, columnMin, columnMax, (next) => commitColumn(column.id, next))}
                  />
                </div>
              );
            })}
          </div>
        </div>
        <div
          className="unified-plan-divider"
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={zh ? '调整表格和甘特图宽度' : 'Resize table and timeline'}
          aria-valuemin={actualSplitMax < splitMin ? visualSplitMin : splitMin}
          aria-valuemax={actualSplitMax}
          aria-valuenow={split}
          aria-disabled={actualSplitMax < splitMin || undefined}
          onPointerDown={(event) => actualSplitMax >= splitMin && separator(event, split, splitMin, actualSplitMax, setSplitPreview, commitSplit, drag)}
          onPointerMove={(event) => moveSeparator(event, drag)}
          onPointerUp={(event) => moveSeparator(event, drag, true)}
          onPointerCancel={() => {
            drag.current = null;
            setSplitPreview(null);
          }}
          onKeyDown={(event) => actualSplitMax >= splitMin && keySeparator(event, split, splitMin, actualSplitMax, commitSplit)}
        />
        <div className="unified-plan-clip" onWheel={(event) => horizontalWheel(event, 'timeline')}>
          <div className="unified-plan-days unified-plan-timeline-track" role="row">
            {days.map((day, index) => (
              <div role="columnheader" key={day.date} data-today={day.date === today || undefined} data-rest={day.rest || undefined} aria-label={day.date}>
                <PlanDayLabel day={day} zh={zh} />
                {index === 0 || day.date.endsWith('-01') ? <small className="unified-plan-month">{day.date.slice(0, 7)}</small> : null}
              </div>
            ))}
          </div>
        </div>
      </div>
      <div ref={body} className="unified-plan-body" role="region" aria-label={zh ? '事项与时间轴' : 'Items and timeline'} tabIndex={0}>
        {!visibleRows.length ? (
          <div className="unified-plan-empty">
            {loading
              ? zh
                ? '正在读取事项…'
                : 'Loading items…'
              : failed
                ? zh
                  ? '暂无法读取事项，请刷新来源。'
                  : 'Items unavailable. Refresh source data.'
                : query || state.filters.length
                  ? zh
                    ? '没有符合筛选的事项。'
                    : 'No matching items.'
                  : zh
                    ? '暂无计划事项。'
                    : 'No planning items.'}
          </div>
        ) : null}
        {visibleRows.map(({ item, nested, expandable, collapsed }) => {
          const first = item.schedule ? taskScheduleDay(item.schedule.startDate) : null;
          const last = item.schedule ? taskScheduleDay(item.schedule.endDate) : null;
          const scheduled = first !== null && last !== null && last >= first;
          const inRange = scheduled && last >= start && first < start + count;
          const left = inRange ? Math.max(0, first - start) * dayWidth : 0;
          const width = inRange ? (Math.min(last, start + count - 1) - Math.max(first, start) + 1) * dayWidth : 0;
          const range = item.schedule && scheduled ? formatPlanRange(item.schedule, language, true) : '';
          const visibleBar = inRange && left + width > offsets.timeline && left < offsets.timeline + viewportTimelineWidth;
          const label = [item.code, item.title].filter(Boolean).join(' · ');
          const open = (event: React.MouseEvent<HTMLElement>) => item.onOpen(event.currentTarget);
          const links = [...(item.sourceUrl ? [{ label: zh ? '打开原单' : 'Open original', url: item.sourceUrl }] : []), ...(item.externalLinks ?? [])].filter(
            (link, index, array) => isSafeLink(link.url) && array.findIndex((other) => other.url === link.url) === index,
          );
          return (
            <div className="unified-plan-row unified-plan-pair" key={item.id} data-row-id={item.id} data-selected={item.id === selectedId || undefined}>
              <div className="unified-plan-clip" onWheel={(event) => horizontalWheel(event, 'table')} onFocus={(event) => revealFocus(event, 'table')}>
                <div className="unified-plan-columns unified-plan-table-track" role="row">
                  {columns.map((column) => {
                    const value = valueFor(state, item, column.id, zh);
                    const text = display(value, zh);
                    return (
                      <div className="unified-plan-cell" role="cell" key={column.id} title={column.id === 'links' ? undefined : text}>
                        {column.id === 'title' ? (
                          <div className="unified-plan-title" data-nested={nested || undefined}>
                            {expandable && onToggle ? (
                              <button type="button" className="unified-plan-expand" aria-expanded={!collapsed} aria-label={(collapsed ? (zh ? '展开 ' : 'Expand ') : zh ? '折叠 ' : 'Collapse ') + label} onClick={() => onToggle(item.id)}>
                                {collapsed ? '▸' : '▾'}
                              </button>
                            ) : null}
                            <button type="button" className="unified-plan-cell-button" disabled={item.busy} onClick={open}>
                              {item.title}
                            </button>
                          </div>
                        ) : column.id === 'source' && item.sourceUrl && isSafeLink(item.sourceUrl) && onOpenLink ? (
                          <div className="unified-plan-source-cell">
                            <button type="button" className="unified-plan-cell-button" disabled={item.busy} onClick={open}>
                              {text}
                            </button>
                            <button type="button" className="unified-plan-link" title={zh ? '打开原单' : 'Open original'} aria-label={(zh ? '打开原单 ' : 'Open original ') + label} onClick={() => onOpenLink(item.sourceUrl!)}>
                              ↗
                            </button>
                          </div>
                        ) : column.id === 'links' && links.length && onOpenLink ? (
                          <div className="unified-plan-links">
                            {links.map((link) => (
                              <button key={link.url} type="button" className="unified-plan-link" title={link.label} onClick={() => onOpenLink(link.url)}>
                                {link.label}
                              </button>
                            ))}
                          </div>
                        ) : (
                          <button type="button" className="unified-plan-cell-button" disabled={item.busy} onClick={open} aria-label={label + ' · ' + labelFor(column, zh) + ': ' + text}>
                            {column.id === 'kind' ? <TaskPlanTypeTag kind={item.kind} language={language} /> : text}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
              <div
                className="unified-plan-row-divider unified-plan-row-grip"
                aria-hidden="true"
                onPointerDown={(event) => actualSplitMax >= splitMin && separator(event, split, splitMin, actualSplitMax, setSplitPreview, commitSplit, drag)}
                onPointerMove={(event) => moveSeparator(event, drag)}
                onPointerUp={(event) => moveSeparator(event, drag, true)}
                onPointerCancel={() => {
                  drag.current = null;
                  setSplitPreview(null);
                }}
              />
              <div className="unified-plan-clip" onWheel={(event) => horizontalWheel(event, 'timeline')} onFocus={(event) => revealFocus(event, 'timeline')}>
                <div className="unified-plan-time-row unified-plan-timeline-track">
                  {todayDay !== null && todayDay >= start && todayDay < start + count ? <i className="unified-plan-today-line" style={{ left: (todayDay - start) * dayWidth }} aria-hidden="true" /> : null}
                  {visibleBar ? (
                    <button
                      type="button"
                      className="unified-plan-bar"
                      data-kind={item.kind}
                      data-complete={item.complete || undefined}
                      title={label + ' · ' + range}
                      aria-label={label + ' · ' + range}
                      disabled={item.busy}
                      style={{ left: Math.max(left + 3, offsets.timeline + 1), width: Math.max(10, Math.min(left + width - 3, offsets.timeline + viewportTimelineWidth - 1) - Math.max(left + 3, offsets.timeline + 1)) }}
                      onClick={open}
                    >
                      {item.title}
                    </button>
                  ) : (
                    <div className="unified-plan-date-message" style={{ left: offsets.timeline + 8 }}>
                      {scheduled && onNavigateDate ? (
                        <button
                          type="button"
                          className="unified-plan-link"
                          onClick={() => {
                            if (inRange && timelineScroll.current) timelineScroll.current.scrollLeft = left;
                            else onNavigateDate(item.schedule!.startDate);
                          }}
                        >
                          {zh ? '定位排期' : 'Locate schedule'} · {range}
                        </button>
                      ) : (
                        <button type="button" className="unified-plan-link" disabled={item.busy} onClick={open}>
                          {scheduled ? range : zh ? '安排日期' : 'Schedule dates'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <div className="unified-plan-scrollbars unified-plan-pair">
        <div className="unified-plan-horizontal-scroll" ref={tableScroll} role="region" tabIndex={0} aria-label={zh ? '表格横向滚动' : 'Scroll table horizontally'} onScroll={(event) => syncOffset('table', event.currentTarget.scrollLeft)}>
          <div style={{ width: tableWidth }} />
        </div>
        <div className="unified-plan-row-divider" aria-hidden="true" />
        <div
          className="unified-plan-horizontal-scroll"
          ref={timelineScroll}
          role="region"
          tabIndex={0}
          aria-label={zh ? '甘特图横向滚动' : 'Scroll timeline horizontally'}
          onScroll={(event) => syncOffset('timeline', event.currentTarget.scrollLeft)}
        >
          <div style={{ width: timelineWidth }} />
        </div>
      </div>
      {showFilters ? <PlanFieldFilters state={state} zh={zh} onApply={save} onClose={() => setShowFilters(false)} /> : null}
      {showConfig ? <PlanColumnConfigDialog language={language} state={state} onApply={save} onClose={() => setShowConfig(false)} /> : null}
    </section>
  );
}
