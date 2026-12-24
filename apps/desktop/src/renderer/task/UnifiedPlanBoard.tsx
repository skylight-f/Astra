import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Dispatch, type SetStateAction, type KeyboardEvent, type PointerEvent, type WheelEvent } from 'react';
import { taskScheduleDay } from '@astra/shared';
import { Button } from '../ui/Button.js';
import { PlanContextMenu, type PlanContextMenuItem } from './PlanContextMenu.js';
import { copyText } from '../ui/clipboard.js';
import { FormDialog } from '../ui/FormDialog.js';
import { PlanDateField, usePlanConfirm } from './PlanOperationControls.js';
import { FunnelSimpleIcon } from '@phosphor-icons/react/dist/csr/FunnelSimple';
import { SlidersHorizontalIcon } from '@phosphor-icons/react/dist/csr/SlidersHorizontal';
import { PencilSimpleIcon } from '@phosphor-icons/react/dist/csr/PencilSimple';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { TrashIcon } from '@phosphor-icons/react/dist/csr/Trash';
import { AstraSelect } from '../AstraSelect.js';
import { PlanDayLabel } from './PlanDayLabel.js';
import { planDays, type planPeriod, type PlanDay } from './taskPlanModel.js';
import { TaskPlanTypeTag, type PlanTimelineItem, type PlanTimelineRow } from './TaskPlanTimeline.js';
import {
  comparePlanValues,
  defaultPlanColumns,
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
import {
  UnifiedPlanCellEditor,
  describePlanCellDisplay,
  planCellDraftValue,
  samePlanCellValue,
  type UnifiedPlanCellDescription,
  type UnifiedPlanCellDraft,
  type UnifiedPlanCellEdit,
  type UnifiedPlanCellCommitResult,
} from './UnifiedPlanCell.js';
export type { UnifiedPlanCellDescription, UnifiedPlanCellDraft, UnifiedPlanCellEdit, UnifiedPlanCellCommitResult } from './UnifiedPlanCell.js';
import { dayWidthFor, usePlanTimelineWindow } from './usePlanTimelineWindow.js';
import { PlanGanttTrack } from './PlanGanttTrack.js';
import { sameGanttSnapshot, type PlanGanttSnapshot, type PlanGanttMutation, type PlanGanttResult, type PlanGanttUndo } from './planGanttRange.js';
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
export type UnifiedPlanRow = Omit<PlanTimelineRow, 'item'> & {
  item: UnifiedPlanItem;
};
export interface UnifiedPlanStaffing {
  labels: ReadonlyMap<string, string>;
  groups: Readonly<Record<string, readonly string[]>>;
  mergedColumns: readonly string[];
  renderTimelineRow(input: { item: UnifiedPlanItem; days: readonly PlanDay[]; start: number; dayWidth: number; offset: number; viewportWidth: number }): ReactNode;
  toolbar?: ReactNode;
  onConfigureGroup?(rowId: string): void;
  canConfigureGroup?(rowId: string): boolean;
  onToggleMergeField?(columnId: string, merge: boolean): string | null;
}
type PlanContextTarget = ({ kind: 'cell'; rowId: string; columnId: string } | { kind: 'column'; columnId: string } | { kind: 'row'; rowId: string }) & { x: number; y: number; anchor: HTMLElement; token: number };
type CopiedPlanCell = { rowId: string; columnId: string; type: UnifiedPlanCellDescription['type']; value: UnifiedPlanValue; multiple: boolean; scope: string };
function canPastePlanValue(description: UnifiedPlanCellDescription, value: UnifiedPlanValue): boolean {
  if (value === null || value === '') return false;
  const choice = (id: string) => description.options?.some((option) => option.id === id && !option.disabled) === true;
  switch (description.type) {
    case 'text':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'date':
      return typeof value === 'string' && taskScheduleDay(value) !== null;
    case 'checkbox':
      return typeof value === 'boolean';
    case 'select':
      return typeof value === 'string' && choice(value);
    case 'multiselect':
      return Array.isArray(value) && value.length > 0 && new Set(value).size === value.length && value.every(choice);
    default:
      return false; // 人员/项目的跨行身份不由剪贴板推断。
  }
}
interface Props {
  staffing?: UnifiedPlanStaffing;
  onNewItem?(): void;
  clipboardScope?(rowId: string): string | null;
  workbenchDraftBlocked?: boolean;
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
  describeCell?(item: UnifiedPlanItem, column: UnifiedPlanColumn): UnifiedPlanCellDescription | undefined;
  commitCell?(edit: UnifiedPlanCellEdit): Promise<UnifiedPlanCellCommitResult>;
  describeGantt?(item: UnifiedPlanItem): PlanGanttSnapshot | null;
  commitGantt?(edit: PlanGanttMutation): Promise<PlanGanttResult>;
  /** 父级可在同窗切换工作面时保留草稿，不会自动保存业务值。 */
  draftState?: UnifiedPlanCellDraft | null;
  onDraftChange?: Dispatch<SetStateAction<UnifiedPlanCellDraft | null>>;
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
type Drag = {
  start: number;
  origin: number;
  preview: (value: number) => void;
  commit: (value: number) => void;
  min: number;
  max: number;
};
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
  if (column.type === 'multiselect') return ['contains', 'notEquals', 'isEmpty', 'notEmpty'];
  return [...(column.type === 'text' ? (['contains'] as const) : []), 'equals', 'notEquals', ...(column.type === 'number' || column.type === 'date' ? (['gte', 'lte'] as const) : []), 'isEmpty', 'notEmpty'];
}
function filterWithoutValue(operator: FilterOperator) {
  return operator === 'isEmpty' || operator === 'notEmpty';
}
type FilterFormRow = {
  key: string;
  columnId: string;
  operator: FilterOperator;
  value: string;
};
function toFilterRows(filters: UnifiedPlanFilter[]): FilterFormRow[] {
  return filters.map((filter, index) => ({
    key: 'existing-' + index,
    columnId: filter.columnId,
    operator: filter.operator,
    value: filter.value === undefined || filter.value === null ? '' : String(filter.value),
  }));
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
function PlanFieldFilters({
  state,
  zh,
  onApply,
  onClose,
  optionsFor,
}: {
  state: UnifiedPlanState;
  zh: boolean;
  onApply(next: UnifiedPlanState | null): boolean;
  onClose(): void;
  optionsFor(column: UnifiedPlanColumn): readonly { id: string; label: string; disabled?: boolean }[];
}) {
  const { confirm, confirmation } = usePlanConfirm(zh);
  const currentState = useRef(state);
  currentState.current = state;
  const [base, setBase] = useState(() => JSON.stringify([state.columns, state.filters]));
  const [draft, setDraft] = useState(() => toFilterRows(state.filters));
  const [error, setError] = useState('');
  const nextId = useRef(0);
  const stale = base !== JSON.stringify([state.columns, state.filters]);
  const dirty =
    JSON.stringify(
      draft.map(({ columnId, operator, value }) => ({
        columnId,
        operator,
        value,
      })),
    ) !==
    JSON.stringify(
      toFilterRows(state.filters).map(({ columnId, operator, value }) => ({
        columnId,
        operator,
        value,
      })),
    );
  function change(key: string, patch: Partial<FilterFormRow>) {
    setError('');
    setDraft((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }
  function add() {
    const column = state.columns.find((entry) => entry.visible) ?? state.columns[0];
    if (!column) return;
    setDraft((rows) => [
      ...rows,
      {
        key: 'new-' + nextId.current++,
        columnId: column.id,
        operator: filterOperators(column)[0],
        value: '',
      },
    ]);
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
    <>
      <FormDialog
        title={zh ? '字段筛选' : 'Field filters'}
        description={zh ? '所有条件同时满足时才显示事项，表格与甘特图使用相同结果。字段配置保存在本机计划。' : 'Items must match every condition. The table and Gantt chart use the same results. Filters are saved locally.'}
        className="unified-plan-filter-dialog"
        zh={zh}
        busy={false}
        submitLabel={zh ? '应用筛选' : 'Apply filters'}
        submitDisabled={stale || !dirty}
        onClose={async () => {
          if (
            !dirty ||
            (await confirm({
              title: zh ? '放弃筛选草稿？' : 'Discard filter draft?',
              description: zh ? '尚未保存的筛选条件将被丢弃，原有筛选不变。' : 'Unsaved filter changes will be discarded. Existing filters stay unchanged.',
              acceptLabel: zh ? '放弃草稿' : 'Discard draft',
            }))
          )
            onClose();
        }}
        onSubmit={submit}
      >
        {stale ? (
          <div className="unified-plan-filter-message" role="alert">
            <p>{zh ? '字段或筛选条件已在其他位置改变，请重新读取后设置。' : 'Fields or filters changed elsewhere. Reload before editing.'}</p>
            <Button
              size="compact"
              onClick={async () => {
                if (
                  await confirm({
                    title: zh ? '重新读取筛选配置？' : 'Reload filter settings?',
                    description: zh ? '此操作将放弃尚未保存的筛选草稿，读取当前最新配置。' : 'This discards the unsaved filter draft and loads the latest settings.',
                    acceptLabel: zh ? '重新读取' : 'Reload',
                  })
                ) {
                  const next = currentState.current;
                  setBase(JSON.stringify([next.columns, next.filters]));
                  setDraft(toFilterRows(next.filters));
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
                  options={state.columns.map((entry) => ({
                    value: entry.id,
                    label: labelFor(entry, zh),
                  }))}
                  onChange={(columnId) => {
                    const selected = state.columns.find((entry) => entry.id === columnId);
                    if (selected)
                      change(row.key, {
                        columnId,
                        operator: filterOperators(selected)[0],
                        value: '',
                      });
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
                  options={(column ? filterOperators(column) : []).map((operator) => ({
                    value: operator,
                    label: filterLabels[operator][zh ? 0 : 1],
                  }))}
                  onChange={(operator) => {
                    if (column && filterOperators(column).includes(operator as FilterOperator))
                      change(row.key, {
                        operator: operator as FilterOperator,
                        value: filterWithoutValue(operator as FilterOperator) ? '' : row.value,
                      });
                  }}
                />
              </label>
              <label>
                <span>{valueLabel}</span>
                {!column || filterWithoutValue(row.operator) ? (
                  <span className="unified-plan-filter-no-value">—</span>
                ) : ['select', 'multiselect', 'person', 'project', 'checkbox'].includes(column.type) ? (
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
                        : optionsFor(column).map((option) => ({
                            value: option.id,
                            label: option.label,
                          }))),
                    ]}
                    onChange={(value) => change(row.key, { value })}
                  />
                ) : column.type === 'date' ? (
                  <PlanDateField zh={zh} label={valueLabel} value={row.value} disabled={stale} onChange={(value) => change(row.key, { value })} />
                ) : (
                  <input
                    aria-label={valueLabel}
                    type={column.type === 'number' ? 'number' : 'text'}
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
                <TrashIcon size={15} aria-hidden="true" />
                {zh ? '移除' : 'Remove'}
              </Button>
            </div>
          );
        })}
        {!draft.length ? <p className="unified-plan-filter-empty">{zh ? '未设置字段条件，显示所有符合其他筛选的事项。' : 'No field filters. Show all items matching the other filters.'}</p> : null}
        <div className="unified-plan-filter-actions">
          <Button size="compact" disabled={stale || draft.length >= 32} onClick={add}>
            <PlusIcon size={15} aria-hidden="true" />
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
      {confirmation}
    </>
  );
}

/** 共同垂直滚动面只构建一组行。左右各自横滚，所有行和日期轴使用同一个宽度模型。 */
export function UnifiedPlanBoard({
  language,
  today,
  period,
  rows,
  state,
  onStateChange,
  selectedId,
  loading,
  failed,
  onNavigateDate,
  onRangeChange,
  onToggle,
  onOpenLink,
  describeCell,
  commitCell,
  describeGantt,
  commitGantt,
  draftState,
  onDraftChange,
  staffing,
  onNewItem,
  clipboardScope,
  workbenchDraftBlocked,
}: Props) {
  const zh = language === 'zh-CN';
  const { confirm: confirmRow, confirmation: rowConfirmation } = usePlanConfirm(zh);
  const board = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const tableScroll = useRef<HTMLDivElement>(null);
  const timelineScroll = useRef<HTMLDivElement>(null);
  const latest = useRef({ state, onStateChange });
  latest.current = { state, onStateChange };
  const drag = useRef<Drag | null>(null);
  const [available, setAvailable] = useState(800);
  const [splitPreview, setSplitPreview] = useState<number | null>(null);
  const [columnPreview, setColumnPreview] = useState<{
    id: string;
    width: number;
  } | null>(null);
  const [search, setSearch] = useState('');
  const contextGeneration = useRef(0);
  const [contextMenu, setContextMenu] = useState<PlanContextTarget | null>(null);
  const [contextNotice, setContextNotice] = useState('');
  const [contextFeedback, setContextFeedback] = useState('');
  const [copiedCell, setCopiedCell] = useState<CopiedPlanCell | null>(null);
  const copyGeneration = useRef(0);
  useEffect(() => {
    if (!contextNotice) return;
    const timer = window.setTimeout(() => setContextNotice(''), 2600);
    return () => window.clearTimeout(timer);
  }, [contextNotice]);
  const [showConfig, setShowConfig] = useState<{ columnId?: string; creating?: boolean } | null>(null);
  const [selectedCell, setSelectedCell] = useState<{
    rowId: string;
    columnId: string;
  } | null>(null);
  const [localDraft, setLocalDraft] = useState<UnifiedPlanCellDraft | null>(null);
  const controlledDraft = draftState !== undefined && Boolean(onDraftChange);
  const draft = controlledDraft ? draftState : localDraft;
  const setDraft = controlledDraft ? onDraftChange! : setLocalDraft;
  const [ganttUndo, setGanttUndo] = useState<PlanGanttUndo | null>(null);
  const [ganttPendingRow, setGanttPendingRow] = useState<string | null>(null);
  const [ganttError, setGanttError] = useState('');
  const ganttPending = useRef(false);
  const latestGantt = useRef({ rows, describeGantt, commitGantt, draft, workbenchDraftBlocked, staffing, ganttUndo });
  latestGantt.current = { rows, describeGantt, commitGantt, draft, workbenchDraftBlocked, staffing, ganttUndo };
  const ganttStale = () => ({ ok: false as const, message: zh ? '排期或来源已变化。请核对后重试。' : 'Dates or source changed. Review before retrying.' });
  async function changeGantt(input: PlanGanttMutation, undo = false): Promise<PlanGanttResult> {
    const current = latestGantt.current;
    const row = current.rows.find(({ item }) => item.id === input.rowId)?.item;
    const snapshot = row && current.describeGantt?.(row);
    if (ganttPending.current || current.draft || current.workbenchDraftBlocked || current.staffing || !row || row.busy || !snapshot || !sameGanttSnapshot(snapshot, input.expected) || !current.commitGantt) {
      return ganttStale();
    }
    ganttPending.current = true;
    setGanttPendingRow(input.rowId);
    setGanttError('');
    try {
      const result = await current.commitGantt(input);
      if (result.ok) {
        setGanttUndo(undo ? null : { rowId: input.rowId, before: input.expected, after: result.after });
        setContextNotice(undo ? (zh ? '已撤销排期调整' : 'Schedule edit undone') : zh ? '计划日期已保存' : 'Planned dates saved');
      }
      return result;
    } catch {
      return { ok: false, message: zh ? '计划日期未保存，请核对后重试。' : 'Planned dates were not saved. Review before retrying.' };
    } finally {
      ganttPending.current = false;
      setGanttPendingRow(null);
    }
  }
  async function undoGantt() {
    const action = latestGantt.current.ganttUndo;
    if (!action) return false;
    const result = await changeGantt({ rowId: action.rowId, expected: action.after, range: action.before.range, inherit: action.before.storage === 'inherited' }, true);
    if (!result.ok) setGanttError(result.message);
    return result.ok;
  }
  const latestDeleteRows = useRef({ rows, draft, workbenchDraftBlocked });
  latestDeleteRows.current = { rows, draft, workbenchDraftBlocked };
  const committing = useRef(false);
  const cellNodes = useRef(new Map<string, HTMLButtonElement>());
  const draftStatus = useRef<HTMLDivElement>(null);
  const cellKey = (rowId: string, columnId: string) => JSON.stringify([rowId, columnId]);
  const describe = (item: UnifiedPlanItem, column: UnifiedPlanColumn): UnifiedPlanCellDescription =>
    describeCell?.(item, column) ?? {
      value: valueFor(state, item, column.id, zh),
      editable: false,
      type: column.type,
      options: column.options?.map((value) => ({ id: value, label: value })),
    };

  const [showFilters, setShowFilters] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [tableOffset, setTableOffset] = useState(0);
  const [scrollbarWidth, setScrollbarWidth] = useState(0);
  const columns = state.columns.filter((column) => column.visible || (staffing && (column.id === 'role' || column.id === 'title')));
  if (staffing && defaultPlanColumns.every((column, index) => state.columns[index]?.id === column.id)) {
    // 只为原厂字段顺序提供排程默认值。自定义过列顺序则完全尊重用户配置。
    const common = ['title', 'role', 'priority', 'owner', 'project'];
    const rank = (id: string) => (common.includes(id) ? common.indexOf(id) : common.length);
    columns.sort((left, right) => rank(left.id) - rank(right.id));
  }
  const widthFor = (column: UnifiedPlanColumn) => (columnPreview?.id === column.id ? columnPreview.width : column.width);
  const gridTemplate = columns.map((column) => widthFor(column) + 'px').join(' ');
  const tableWidth = columns.reduce((sum, column) => sum + widthFor(column), 0);
  const paneWidth = Math.max(0, available - scrollbarWidth - 7);
  // 排程至少尽量保留三个日期；极窄时让日期与表格各保留可操作空间，不改保存的分栏偏好。
  const timelineMinimum = staffing ? Math.min(paneWidth, 3 * dayWidthFor(period), Math.max(dayWidthFor(period), paneWidth - 120)) : 160;
  const actualSplitMax = Math.max(0, Math.min(splitMax, paneWidth - timelineMinimum));
  const visualSplitMin = Math.min(splitMin, Math.floor(paneWidth / 2), actualSplitMax);
  const preferredSplit = clamp(state.layout.leftWidth, visualSplitMin, actualSplitMax);
  const split = clamp(splitPreview ?? state.layout.leftWidth, visualSplitMin, actualSplitMax);
  const viewportTimelineWidth = Math.max(0, paneWidth - split);
  const { start, count, offset: timelineOffset, dayWidth, onScroll: onTimelineScroll, scrollBy: scrollTimelineBy } = usePlanTimelineWindow(period, viewportTimelineWidth, timelineScroll, onRangeChange);
  const timelineWidth = dayWidth * count;
  const days = useMemo(() => planDays(start, count), [start, count]);
  const todayDay = taskScheduleDay(today);
  const query = search.trim().toLocaleLowerCase();
  const filteredRows = useMemo(() => {
    const parentTextByChild = new Map<string, readonly string[]>();
    if (query && staffing) {
      const byId = new Map(rows.map(({ item }) => [item.id, item]));
      for (const [parentId, children] of Object.entries(staffing.groups)) {
        const parent = byId.get(parentId);
        if (parent) for (const child of children) parentTextByChild.set(child, [parent.title, ...(parent.searchTerms ?? [])]);
      }
    }
    const resolve = (item: UnifiedPlanItem, id: string) => {
      const column = state.columns.find((entry) => entry.id === id);
      const custom = column && !column.builtin ? describeCell?.(item, column) : undefined;
      return custom ? custom.value : valueFor(state, item, id, zh);
    };
    const filtered = rows.filter(
      ({ item }) =>
        matchesPlanFilters(state, (id) => resolve(item, id)) &&
        (!query ||
          [
            item.title,
            item.code,
            ...(item.searchTerms ?? []),
            ...(parentTextByChild.get(item.id) ?? []),
            ...state.columns.flatMap((column) => {
              const description = describeCell?.(item, column);
              return [resolve(item, column.id), description ? describePlanCellDisplay(description, zh) : null];
            }),
          ].some((value) =>
            String(value ?? '')
              .toLocaleLowerCase()
              .includes(query),
          )),
    );
    const order = state.sort;
    return order ? [...filtered].sort((a, b) => comparePlanValues(resolve(a.item, order.columnId), resolve(b.item, order.columnId)) * (order.direction === 'asc' ? 1 : -1)) : filtered;
  }, [rows, state, zh, query, describeCell, staffing]);
  // 仅按真实可见事项 ID 分组，父被筛掉或折叠时不虚构父单元格。
  const staffingGroups: UnifiedPlanRow[][] = [];
  if (staffing) {
    const byId = new Map(filteredRows.map((row) => [row.item.id, row]));
    const used = new Set<string>();
    const membership = new Map<string, string>();
    for (const [parentId, ids] of Object.entries(staffing.groups)) {
      if (!byId.has(parentId)) continue;
      for (const id of ids) if (id !== parentId && byId.has(id) && !membership.has(id) && !Object.hasOwn(staffing.groups, id)) membership.set(id, parentId);
    }
    const children = new Map<string, UnifiedPlanRow[]>();
    for (const row of filteredRows) {
      const parentId = membership.get(row.item.id);
      if (parentId) {
        const siblings = children.get(parentId) ?? [];
        siblings.push(row);
        children.set(parentId, siblings);
      }
    }
    for (const row of filteredRows) {
      const parentId = membership.get(row.item.id) ?? row.item.id;
      if (used.has(parentId)) continue;
      const parent = byId.get(parentId)!;
      const members = children.get(parentId) ?? [];
      const configuredOrder = staffing.groups[parentId];
      const order = configuredOrder && new Map(configuredOrder.map((id, index) => [id, index]));
      // 显式的表格排序优先；没有列排序时按用户已保存的岗位顺序展示。
      if (order && !state.sort) members.sort((left, right) => (order.get(left.item.id) ?? 0) - (order.get(right.item.id) ?? 0));
      const group = [parent, ...members];
      group.forEach((entry) => used.add(entry.item.id));
      staffingGroups.push(group);
    }
  }
  const visibleRows = staffing ? staffingGroups.flat() : filteredRows;
  const mergedOwners = new Map<string, string>();
  const groupMerges = new Map<string, Set<string>>();
  const childDetailColumns = new Map<string, string>();
  for (const group of staffingGroups) {
    if (group.length < 2) continue;
    const parent = group[0].item;
    const merged = new Set(
      columns
        .filter(
          (column) =>
            staffing!.mergedColumns.includes(column.id) &&
            column.id !== 'title' &&
            column.id !== 'role' &&
            group.every(({ item }) => {
              const a = describe(parent, column),
                b = describe(item, column);
              // 这些父级说明字段的空子值仅在此视图继承展示，绝不写入子记录。
              const inherits = (!column.builtin || ['owner', 'risk', 'release'].includes(column.id)) && (b.value === null || b.value === '');
              // 项目必须有确切原始身份；不得以同名来源或聚合标题误合并。
              if (column.id === 'project' && (!parent.project?.id || parent.project.id !== item.project?.id)) return false;
              return inherits || (samePlanCellValue(a.value, b.value) && describePlanCellDisplay(a, zh) === describePlanCellDisplay(b, zh));
            }),
        )
        .map((column) => column.id),
    );
    if (draft && group.slice(1).some(({ item }) => item.id === draft.rowId)) merged.delete(draft.columnId);
    const detailColumn = ['role', 'owner', 'kind', ...columns.map((column) => column.id)].find((id) => id !== 'title' && columns.some((column) => column.id === id) && !merged.has(id));
    if (staffing!.mergedColumns.includes('title') && detailColumn && !(draft?.columnId === 'title' && group.slice(1).some(({ item }) => item.id === draft.rowId))) {
      merged.add('title');
      childDetailColumns.set(parent.id, detailColumn);
    }
    groupMerges.set(parent.id, merged);
    for (const child of group.slice(1)) for (const id of merged) mergedOwners.set(cellKey(child.item.id, id), parent.id);
  }
  const cellOwner = (rowId: string, columnId: string) => mergedOwners.get(cellKey(rowId, columnId)) ?? rowId;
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
    if (actualSplitMax < splitMin || finalWidth === preferredSplit) return;
    const current = latest.current;
    const next = setPlanLayout(current.state, {
      leftWidth: clamp(finalWidth, splitMin, splitMax),
    });
    save(next);
  }
  function commitColumn(id: string, finalWidth: number) {
    setColumnPreview(null);
    const current = latest.current;
    save(updatePlanColumn(current.state, id, { width: finalWidth }));
  }
  function focusCell(rowId: string, columnId: string) {
    rowId = cellOwner(rowId, columnId);
    setSelectedCell({ rowId, columnId });
    requestAnimationFrame(() => cellNodes.current.get(cellKey(rowId, columnId))?.focus({ preventScroll: false }));
  }
  function nextCell(rowId: string, columnId: string, direction: 'next' | 'previous' | 'down' | 'up' | 'left' | 'right') {
    const row = visibleRows.findIndex((entry) => entry.item.id === rowId);
    const col = columns.findIndex((entry) => entry.id === columnId);
    if (row < 0 || col < 0) return false;
    if (staffing && (direction === 'next' || direction === 'previous')) {
      const cells = visibleRows.flatMap(({ item }) => columns.filter((column) => cellOwner(item.id, column.id) === item.id).map((column) => ({ rowId: item.id, columnId: column.id })));
      const index = cells.findIndex((cell) => cell.rowId === rowId && cell.columnId === columnId);
      const target = cells[index + (direction === 'next' ? 1 : -1)];
      if (index < 0 || !target) return false;
      focusCell(target.rowId, target.columnId);
      return true;
    }
    let r = row,
      c = col;
    if (direction === 'down') r++;
    if (direction === 'up') r--;
    if (direction === 'left') c--;
    if (direction === 'right') c++;
    if (direction === 'next') {
      c++;
      if (c >= columns.length) {
        c = 0;
        r++;
      }
    }
    if (direction === 'previous') {
      c--;
      if (c < 0) {
        c = columns.length - 1;
        r--;
      }
    }
    if (r < 0 || r >= visibleRows.length || c < 0 || c >= columns.length) return false;
    // 合并单元格只有一个真实编辑目标；纵向键跳过同一个跨行格。
    const currentOwner = cellOwner(rowId, columnId);
    if ((direction === 'down' || direction === 'up') && c === col) {
      const delta = direction === 'up' ? -1 : 1;
      while (r >= 0 && r < visibleRows.length && cellOwner(visibleRows[r].item.id, columns[c].id) === currentOwner) r += delta;
      if (r < 0 || r >= visibleRows.length) return false;
    }
    focusCell(visibleRows[r].item.id, columns[c].id);
    return true;
  }
  function startCell(item: UnifiedPlanItem, column: UnifiedPlanColumn, description: UnifiedPlanCellDescription) {
    if (committing.current || draft?.pending || !commitCell || !description.editable || item.busy) return;
    if (draft) {
      // 不能用新单元格覆盖待提交的草稿。保留原目标，用户可以继续或取消。
      setDraft({
        ...draft,
        error: zh ? '请先保存或取消正在编辑的单元格。' : 'Save or cancel the pending cell first.',
      });
      return;
    }
    setSelectedCell({ rowId: item.id, columnId: column.id });
    setDraft({
      rowId: item.id,
      columnId: column.id,
      rowLabel: item.title,
      columnLabel: labelFor(column, zh),
      description,
      value: description.value,
    });
  }
  function cancelCell() {
    if (!draft || draft.pending || committing.current) return;
    const previous = draft;
    setDraft(null);
    if (visibleRows.some((row) => row.item.id === previous.rowId) && columns.some((column) => column.id === previous.columnId)) focusCell(previous.rowId, previous.columnId);
  }
  async function saveCell(direction?: 'next' | 'previous' | 'down', supplied?: UnifiedPlanCellDraft) {
    if (supplied && draft) return false;
    const previous = supplied ?? draft;
    if (!previous || previous.pending || !commitCell || committing.current) return false;
    const row = rows.find((entry) => entry.item.id === previous.rowId);
    const column = state.columns.find((entry) => entry.id === previous.columnId);
    const current = row && column ? describe(row.item, column) : null;
    if (
      !current?.editable ||
      (supplied !== undefined && (supplied.value === null ? current.clearable !== true : !row || !column || column.builtin || !clipboardScope?.(row.item.id) || !canPastePlanValue(current, supplied.value))) ||
      current.type !== previous.description.type ||
      Boolean(current.multiple) !== Boolean(previous.description.multiple) ||
      current.revision !== previous.description.revision ||
      !samePlanCellValue(current.value, previous.description.value)
    ) {
      setDraft({
        ...previous,
        error: zh ? '事项或字段已发生变化，未覆盖新数据。请取消后重新编辑。' : 'The item or field changed. New data was not overwritten. Cancel and edit again.',
      });
      return false;
    }
    const converted = planCellDraftValue(previous);
    if (!converted.ok) {
      setDraft({
        ...previous,
        error: zh ? '请输入有效数值。' : 'Enter a valid number.',
      });
      return false;
    }
    if (samePlanCellValue(previous.description.value, converted.value)) {
      setDraft(null);
      if (!direction || !nextCell(previous.rowId, previous.columnId, direction)) focusCell(previous.rowId, previous.columnId);
      return true;
    }
    committing.current = true;
    setDraft({ ...previous, pending: true, error: undefined });
    try {
      const result = await commitCell({
        rowId: previous.rowId,
        columnId: previous.columnId,
        previous: previous.description.value,
        value: converted.value,
        revision: previous.description.revision,
      });
      if (!result.ok) {
        setDraft({ ...previous, error: result.message, pending: false });
        return false;
      }
      setDraft(null);
      if (!direction || !nextCell(previous.rowId, previous.columnId, direction)) focusCell(previous.rowId, previous.columnId);
      return true;
    } catch (cause) {
      setDraft({
        ...previous,
        pending: false,
        error: cause instanceof Error ? cause.message : zh ? '保存未确认，请核对后重试。' : 'Save not confirmed. Review and retry.',
      });
      return false;
    } finally {
      committing.current = false;
    }
  }
  function cellKeyDown(event: KeyboardEvent<HTMLButtonElement>, item: UnifiedPlanItem, column: UnifiedPlanColumn, description: UnifiedPlanCellDescription) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault();
      event.stopPropagation();
      const anchor = event.currentTarget,
        rect = anchor.getBoundingClientRect();
      setContextFeedback('');
      setContextMenu({
        token: ++contextGeneration.current,
        kind: 'cell',
        rowId: item.id,
        columnId: column.id,
        anchor,
        x: rect.left + 12,
        y: rect.bottom,
      });
      return;
    }
    const directions: Record<string, 'up' | 'down' | 'left' | 'right' | 'previous' | 'next'> = {
      ArrowUp: 'up',
      ArrowDown: 'down',
      ArrowLeft: 'left',
      ArrowRight: 'right',
      Tab: event.shiftKey ? 'previous' : 'next',
    };
    const direction = directions[event.key];
    if (direction && nextCell(item.id, column.id, direction)) {
      event.preventDefault();
      return;
    }
    if (event.key === 'Enter' || event.key === 'F2') {
      if (description.editable) {
        event.preventDefault();
        startCell(item, column, description);
      }
    } else if (event.key === 'Escape' && draft) {
      event.preventDefault();
      cancelCell();
    }
  }
  function optionsFor(column: UnifiedPlanColumn) {
    const known = rows.flatMap(({ item }) => describe(item, column).options ?? []);
    return Array.from(new Map([...known, ...(column.options ?? []).map((id) => ({ id, label: id }))].map((option) => [option.id, option])).values());
  }
  const selectedVisible =
    selectedCell && cellOwner(selectedCell.rowId, selectedCell.columnId) === selectedCell.rowId && visibleRows.some((entry) => entry.item.id === selectedCell.rowId) && columns.some((column) => column.id === selectedCell.columnId);
  const selectedItem = selectedCell ? rows.find(({ item }) => item.id === selectedCell.rowId)?.item : undefined;
  const selectedColumn = selectedCell ? columns.find((column) => column.id === selectedCell.columnId) : undefined;
  const selectedDescription = selectedItem && selectedColumn ? describe(selectedItem, selectedColumn) : null;
  const draftItem = draft ? rows.find(({ item }) => item.id === draft.rowId)?.item : undefined;
  const draftColumn = draft ? state.columns.find((column) => column.id === draft.columnId) : undefined;
  const liveDraftDescription = draftItem && draftColumn ? describe(draftItem, draftColumn) : null;
  // 同窗恢复只需用户值、旧值及 CAS；名单和可选目录重新取当前业务证据，绝不覆盖旧比较值。
  const editorDraft =
    draft && liveDraftDescription?.type === draft.description.type
      ? {
          ...draft,
          description: {
            ...draft.description,
            options: liveDraftDescription.options,
            reason: liveDraftDescription.reason,
          },
        }
      : draft;
  const editorVisible = draft && cellOwner(draft.rowId, draft.columnId) === draft.rowId && visibleRows.some((entry) => entry.item.id === draft.rowId) && columns.some((column) => column.id === draft.columnId);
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
    if (!scroll) return;
    const delta = amount * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroll.clientWidth : 1);
    if (side === 'timeline') scrollTimelineBy(delta);
    else scroll.scrollLeft += delta;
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
  function showContext(event: React.MouseEvent<HTMLElement>, target: { kind: 'cell'; rowId: string; columnId: string } | { kind: 'row'; rowId: string } | { kind: 'column'; columnId: string }) {
    event.preventDefault();
    event.stopPropagation();
    const anchor = event.currentTarget.querySelector<HTMLElement>('.unified-plan-cell-select, .unified-plan-sort') ?? event.currentTarget;
    anchor.focus({ preventScroll: true });
    if (target.kind === 'cell') setSelectedCell({ rowId: target.rowId, columnId: target.columnId });
    setContextFeedback('');
    setContextMenu({ ...target, token: ++contextGeneration.current, anchor, x: event.clientX, y: event.clientY });
  }
  const targetRow = contextMenu && 'rowId' in contextMenu ? visibleRows.find(({ item }) => item.id === contextMenu.rowId) : undefined;
  const targetColumn = contextMenu && 'columnId' in contextMenu ? columns.find((column) => column.id === contextMenu.columnId) : undefined;
  const targetDescription = targetRow && targetColumn ? describe(targetRow.item, targetColumn) : undefined;
  const targetEditable = Boolean(targetRow && targetColumn && targetDescription?.editable && commitCell && !draft && !workbenchDraftBlocked && !targetRow.item.busy && cellOwner(targetRow.item.id, targetColumn.id) === targetRow.item.id);
  const targetClearable = targetEditable && targetDescription?.value !== null && targetDescription?.clearable === true;
  const menuItems: PlanContextMenuItem[] = [];
  const tr = (a: string, b: string) => (zh ? a : b);
  const contextBlocked = Boolean(draft) || Boolean(workbenchDraftBlocked);
  const lockedReason = contextBlocked ? tr('请先保存或取消当前草稿', 'Finish the pending draft first') : tr('当前字段不可编辑', 'This field is read-only');
  async function menuCopy(value: string, typed: CopiedPlanCell | null) {
    const generation = ++copyGeneration.current;
    setCopiedCell(null);
    const ok = await copyText(value).catch(() => false);
    if (generation === copyGeneration.current) {
      setContextNotice(ok ? tr('已复制单元格', 'Cell copied') : tr('复制失败', 'Copy failed'));
      if (ok) setCopiedCell(typed);
    }
    return ok;
  }
  if (contextMenu?.kind === 'cell' && targetRow && targetColumn && targetDescription && cellOwner(targetRow.item.id, targetColumn.id) === targetRow.item.id) {
    const { item } = targetRow,
      column = targetColumn,
      description = targetDescription;
    const scope = clipboardScope?.(item.id) ?? null;
    const eligible = Boolean(scope && !column.builtin && description.editable && canPastePlanValue(description, description.value));
    const typed: CopiedPlanCell | null =
      eligible && scope ? { rowId: item.id, columnId: column.id, type: description.type, value: Array.isArray(description.value) ? [...description.value] : description.value, multiple: Boolean(description.multiple), scope } : null;
    const copiedRow = copiedCell && visibleRows.find((row) => row.item.id === copiedCell.rowId);
    const copiedDescription = copiedRow && describe(copiedRow.item, column);
    const pasteAllowed = Boolean(
      targetEditable &&
      copiedCell &&
      copiedRow &&
      scope === copiedCell.scope &&
      clipboardScope?.(copiedRow.item.id) === scope &&
      copiedCell.rowId !== item.id &&
      !column.builtin &&
      copiedCell.columnId === column.id &&
      copiedCell.type === description.type &&
      copiedCell.multiple === Boolean(description.multiple) &&
      copiedDescription?.editable &&
      copiedDescription.type === description.type &&
      samePlanCellValue(copiedDescription.value, copiedCell.value) &&
      cellOwner(copiedRow.item.id, column.id) === copiedRow.item.id &&
      canPastePlanValue(description, copiedCell.value),
    );
    menuItems.push(
      { id: 'edit', label: tr('编辑单元格', 'Edit cell'), shortcut: 'F2', disabled: !targetEditable, reason: contextBlocked ? lockedReason : (description.reason ?? lockedReason), onSelect: () => startCell(item, column, description) },
      { id: 'copy', label: tr('复制内容', 'Copy value'), onSelect: () => menuCopy(description.value === null && !description.display ? '' : describePlanCellDisplay(description, zh), typed) },
      ...(copiedCell
        ? [
            {
              id: 'paste',
              label: tr('粘贴已复制的单元格', 'Paste copied cell'),
              disabled: !pasteAllowed,
              reason: tr('仅同列、同类型、仍可见且相同本机来源的自定义值可粘贴', 'Paste requires the same editable local custom field, visible source and compatible value'),
              onSelect: () => (pasteAllowed ? saveCell(undefined, { rowId: item.id, columnId: column.id, rowLabel: item.title, columnLabel: labelFor(column, zh), description, value: copiedCell.value }) : false),
            },
          ]
        : []),
      {
        id: 'clear',
        label: tr('清空本机值', 'Clear local value'),
        disabled: !targetClearable,
        reason: !targetEditable ? lockedReason : tr('仅可清空已支持的本机字段', 'Only supported local fields can be cleared'),
        onSelect: () => saveCell(undefined, { rowId: item.id, columnId: column.id, rowLabel: item.title, columnLabel: labelFor(column, zh), description, value: null, ...(description.type === 'number' ? { rawNumber: '' } : {}) }),
      },
    );
  }
  if (targetRow && contextMenu && (contextMenu.kind === 'row' || menuItems.length)) {
    const row = targetRow,
      item = row.item;
    menuItems.push({ id: 'details', label: tr('打开事项详情', 'Open item details'), separatorBefore: menuItems.length > 0, disabled: item.busy || Boolean(draft), reason: lockedReason, onSelect: () => item.onOpen(contextMenu.anchor) });
    if (row.expandable && onToggle)
      menuItems.push({ id: 'toggle', label: row.collapsed ? tr('展开子项', 'Expand children') : tr('折叠子项', 'Collapse children'), disabled: contextBlocked, reason: lockedReason, onSelect: () => onToggle(item.id) });
    const groupParent = staffing && (Object.entries(staffing.groups).find(([, ids]) => ids.includes(item.id))?.[0] ?? item.id);
    if (staffing?.onConfigureGroup && groupParent && (staffing.canConfigureGroup?.(groupParent) ?? true))
      menuItems.push({
        id: 'group',
        label: tr('配置需求与岗位', 'Configure group and roles'),
        disabled: contextBlocked,
        reason: lockedReason,
        onSelect: () => staffing.onConfigureGroup?.(groupParent),
      });
    if (onNewItem) menuItems.push({ id: 'new-item', label: tr('新建事项…', 'New item…'), disabled: contextBlocked, reason: lockedReason, onSelect: onNewItem });
    if (item.onDelete)
      menuItems.push({
        id: 'delete',
        label: tr('删除事项…', 'Delete item…'),
        danger: true,
        separatorBefore: true,
        disabled: contextBlocked || item.busy,
        reason: lockedReason,
        onSelect: async () => {
          setContextMenu(null);
          // 独立本机事项在工作台确认并按原台账 CAS；项目任务在此确认后重验当前行。
          if (item.id.startsWith('plan:')) {
            await item.onDelete?.();
            return;
          }
          if (
            !(await confirmRow({
              title: tr('删除项目事项？', 'Delete project item?'),
              description: tr(`确定删除“${item.title}”？此操作将删除该 Astra 项目事项，并遵守已有任务删除约束。`, `Delete “${item.title}” from the Astra project? Existing task deletion constraints still apply.`),
              acceptLabel: tr('删除事项', 'Delete item'),
              danger: true,
            }))
          )
            return;
          const latest = latestDeleteRows.current;
          const current = latest.rows.find(({ item: row }) => row.id === item.id)?.item;
          if (!current || current.busy || latest.draft || latest.workbenchDraftBlocked || current.onDelete !== item.onDelete) {
            setContextNotice(tr('事项已更新，未删除。请重新选择。', 'Item changed; no deletion was made. Select again.'));
            return;
          }
          await current.onDelete?.();
        },
      });
  }
  if (contextMenu?.kind === 'column' && targetColumn) {
    const column = targetColumn;
    menuItems.push(
      { id: 'asc', label: tr('升序排序', 'Sort ascending'), disabled: contextBlocked, reason: lockedReason, onSelect: () => save(setPlanSort(latest.current.state, { columnId: column.id, direction: 'asc' })) },
      { id: 'desc', label: tr('降序排序', 'Sort descending'), disabled: contextBlocked, reason: lockedReason, onSelect: () => save(setPlanSort(latest.current.state, { columnId: column.id, direction: 'desc' })) },
    );
    if (state.sort?.columnId === column.id) menuItems.push({ id: 'unsort', label: tr('取消排序', 'Clear sort'), disabled: contextBlocked, reason: lockedReason, onSelect: () => save(setPlanSort(latest.current.state, null)) });
    menuItems.push(
      { id: 'config', label: tr('配置字段', 'Configure field'), separatorBefore: true, disabled: contextBlocked, reason: lockedReason, onSelect: () => setShowConfig({ columnId: column.id }) },
      { id: 'new-field', label: tr('新增自定义字段…', 'New custom field…'), disabled: contextBlocked, reason: lockedReason, onSelect: () => setShowConfig({ creating: true }) },
      {
        id: 'hide',
        label: tr('隐藏字段', 'Hide field'),
        disabled: contextBlocked || column.id === 'title' || Boolean(staffing && column.id === 'role'),
        reason: contextBlocked ? lockedReason : tr('事项标题与人员排程的角色为必需字段', 'Item title and staffing role are required fields'),
        onSelect: () => save(updatePlanColumn(latest.current.state, column.id, { visible: false })),
      },
    );
  }
  if (staffing?.onToggleMergeField && targetColumn && targetColumn.id !== 'role' && contextMenu && (contextMenu.kind === 'column' || menuItems.length)) {
    const id = targetColumn.id,
      merge = !staffing.mergedColumns.includes(id);
    menuItems.push({
      id: 'merge-field',
      label: merge ? tr('按需求合并此列', 'Merge column by requirement') : tr('取消同组合并此列', 'Unmerge grouped column'),
      separatorBefore: true,
      disabled: contextBlocked,
      reason: lockedReason,
      onSelect: () => {
        const message = staffing.onToggleMergeField?.(id, merge);
        setContextFeedback(message ?? '');
        return !message;
      },
    });
  }
  useLayoutEffect(() => {
    if (contextMenu && (!menuItems.length || !contextMenu.anchor.isConnected)) setContextMenu(null);
  }, [contextMenu, menuItems.length]);
  function renderCell({ item, nested, expandable, collapsed }: UnifiedPlanRow, column: UnifiedPlanColumn, position?: CSSProperties, span = 1, childDetail = false) {
    const label = [item.code, item.title].filter(Boolean).join(' · ');
    const open = (event: React.MouseEvent<HTMLElement>) => item.onOpen(event.currentTarget);
    const links = [...(item.sourceUrl ? [{ label: zh ? '打开原单' : 'Open original', url: item.sourceUrl }] : []), ...(item.externalLinks ?? [])].filter(
      (link, index, array) => isSafeLink(link.url) && array.findIndex((other) => other.url === link.url) === index,
    );

    const description = describe(item, column);
    const text = describePlanCellDisplay(description, zh);
    const chosen = selectedCell?.rowId === item.id && selectedCell.columnId === column.id;
    const editing = draft?.rowId === item.id && draft.columnId === column.id;
    const duplicateChildLabel = childDetail && column.id === 'role' && item.role === item.title;
    const cell = (
      <button
        type="button"
        ref={(node) => {
          const key = cellKey(item.id, column.id);
          if (node) cellNodes.current.set(key, node);
          else cellNodes.current.delete(key);
        }}
        className="unified-plan-cell-button unified-plan-cell-select"
        data-readonly={!description.editable || undefined}
        tabIndex={chosen || (!selectedVisible && visibleRows[0]?.item.id === item.id && columns[0]?.id === column.id) ? 0 : -1}
        aria-label={label + ' · ' + labelFor(column, zh) + ': ' + text}
        title={description.reason ?? text}
        onFocus={() => setSelectedCell({ rowId: item.id, columnId: column.id })}
        onClick={() => setSelectedCell({ rowId: item.id, columnId: column.id })}
        onDoubleClick={() => startCell(item, column, description)}
        onContextMenu={(event) =>
          showContext(event, {
            kind: 'cell',
            rowId: item.id,
            columnId: column.id,
          })
        }
        onKeyDown={(event) => cellKeyDown(event, item, column, description)}
      >
        {column.id === 'kind' ? <TaskPlanTypeTag kind={item.kind} language={language} /> : text}
      </button>
    );
    return (
      <div
        className="unified-plan-cell"
        role="gridcell"
        onContextMenu={(event) => showContext(event, { kind: 'cell', rowId: item.id, columnId: column.id })}
        key={column.id}
        aria-rowspan={span > 1 ? span : undefined}
        style={position}
        data-merged={span > 1 || undefined}
        aria-selected={chosen}
        aria-readonly={!description.editable}
        data-cell-selected={chosen || undefined}
        data-cell-editing={editing || undefined}
      >
        {childDetail ? (
          <button
            type="button"
            className="unified-plan-staff-child"
            data-icon-only={duplicateChildLabel || undefined}
            disabled={item.busy}
            onClick={open}
            onContextMenu={(event) => showContext(event, { kind: 'row', rowId: item.id })}
            title={item.title}
            aria-label={(zh ? '打开子事项详情 ' : 'Open child details ') + label}
          >
            {duplicateChildLabel ? '↗' : item.title + ' ↗'}
          </button>
        ) : null}
        {column.id === 'title' ? (
          <div className="unified-plan-title" data-nested={nested || undefined}>
            {expandable && onToggle ? (
              <button type="button" className="unified-plan-expand" aria-expanded={!collapsed} aria-label={(collapsed ? (zh ? '展开 ' : 'Expand ') : zh ? '折叠 ' : 'Collapse ') + label} onClick={() => onToggle(item.id)}>
                {collapsed ? '▸' : '▾'}
              </button>
            ) : null}
            {cell}
            <button
              type="button"
              className="unified-plan-open-detail"
              disabled={item.busy}
              onClick={open}
              onContextMenu={(event) => showContext(event, { kind: 'row', rowId: item.id })}
              aria-label={(zh ? '打开事项详情 ' : 'Open item details ') + label}
              title={zh ? '打开事项详情' : 'Open item details'}
            >
              ↗
            </button>
          </div>
        ) : column.id === 'source' && item.sourceUrl && isSafeLink(item.sourceUrl) && onOpenLink ? (
          <div className="unified-plan-source-cell">
            {cell}
            <button type="button" className="unified-plan-link" title={zh ? '打开原单' : 'Open original'} aria-label={(zh ? '打开原单 ' : 'Open original ') + label} onClick={() => onOpenLink(item.sourceUrl!)}>
              ↗
            </button>
          </div>
        ) : column.id === 'links' && links.length && onOpenLink ? (
          <div className="unified-plan-links">
            {cell}
            {links.map((link) => (
              <button key={link.url} type="button" className="unified-plan-link" title={link.label} onClick={() => onOpenLink(link.url)}>
                {link.label}
              </button>
            ))}
          </div>
        ) : (
          cell
        )}
      </div>
    );
  }
  const style = {
    '--unified-left': split + 'px',
    '--unified-scrollbar': scrollbarWidth + 'px',
    '--unified-table-width': tableWidth + 'px',
    '--unified-timeline-width': timelineWidth + 'px',
    '--unified-day-width': dayWidth + 'px',
    '--unified-table-offset': tableOffset + 'px',
    '--unified-timeline-offset': timelineOffset + 'px',
    '--unified-grid': gridTemplate,
  } as CSSProperties;
  return (
    <section
      className="unified-plan-board"
      data-split-dragging={splitPreview !== null || undefined}
      ref={board}
      style={style}
      data-staffing={Boolean(staffing) || undefined}
      data-timeline-width={Math.round(viewportTimelineWidth)}
      data-timeline-anchor={start + (timelineOffset + viewportTimelineWidth / 2) / dayWidth}
      data-timeline-first={days[Math.floor(timelineOffset / dayWidth)]?.date}
      data-timeline-last={days[Math.min(days.length - 1, Math.ceil((timelineOffset + viewportTimelineWidth) / dayWidth) - 1)]?.date}
      aria-label={zh ? '统一计划工作台' : 'Unified planning board'}
    >
      <div className="unified-plan-tools">
        {staffing?.toolbar}
        <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={zh ? '搜索事项或字段' : 'Search items or fields'} aria-label={zh ? '搜索事项或字段' : 'Search items or fields'} />
        <span role="status">
          {visibleRows.length}/{rows.length} {zh ? '项' : 'items'}
          {loading ? (zh ? ' · 正在刷新…' : ' · Refreshing…') : ''}
          {failed ? (zh ? ' · 来源读取失败' : ' · Source unavailable') : ''}
          {contextNotice ? ' · ' + contextNotice : ''}
        </span>
        {!staffing && ganttUndo ? (
          <Button size="compact" className="unified-plan-gantt-undo" disabled={Boolean(draft) || Boolean(workbenchDraftBlocked) || ganttPendingRow !== null} onClick={() => void undoGantt()}>
            {zh ? '撤销排期' : 'Undo schedule'}
          </Button>
        ) : null}
        {!staffing && ganttError ? (
          <small className="unified-plan-gantt-undo-error" role="alert">
            {ganttError}
          </small>
        ) : null}
        <Button size="compact" onClick={() => setShowFilters(true)} aria-label={zh ? '字段筛选' : 'Field filters'}>
          <FunnelSimpleIcon size={15} aria-hidden="true" />
          {zh ? '字段筛选' : 'Field filters'}
          {state.filters.length ? ' (' + state.filters.length + ')' : ''}
        </Button>
        {state.filters.length ? (
          <Button size="compact" onClick={() => save(setPlanFilters(latest.current.state, []))}>
            {zh ? '清除筛选' : 'Clear filters'}
          </Button>
        ) : null}
        <Button size="compact" onClick={() => setShowConfig({})}>
          <SlidersHorizontalIcon size={15} aria-hidden="true" />
          {zh ? '字段与布局' : 'Fields & layout'}
        </Button>
        {!draft && selectedVisible && selectedItem && selectedColumn && selectedDescription?.editable && commitCell ? (
          <Button size="compact" disabled={selectedItem.busy} onClick={() => startCell(selectedItem, selectedColumn, selectedDescription)}>
            <PencilSimpleIcon size={15} aria-hidden="true" />
            {zh ? '编辑单元格' : 'Edit cell'}
          </Button>
        ) : null}
        {draft ? (
          <div className="unified-plan-draft-status" ref={draftStatus} role="status">
            <small>
              {zh ? '未提交单格：' : 'Pending cell: '}
              {draft.rowLabel} · {draft.columnLabel}
              {!editorVisible ? (zh ? '（已被筛选隐藏）' : ' (filtered out)') : ''}
            </small>
            <Button size="compact" disabled={draft.pending} onClick={cancelCell}>
              {zh ? '取消编辑' : 'Cancel edit'}
            </Button>
          </div>
        ) : null}
        {saveFailed ? <span role="alert">{zh ? '布局未保存，请重新核对。' : 'Layout not saved. Please review and try again.'}</span> : null}
      </div>
      <div className="unified-plan-head unified-plan-pair" data-staffing={Boolean(staffing) || undefined}>
        <div className="unified-plan-clip" onWheel={(event) => horizontalWheel(event, 'table')} onFocus={(event) => revealFocus(event, 'table')}>
          <div className="unified-plan-columns unified-plan-table-track" role="row">
            {columns.map((column) => {
              const direction = state.sort?.columnId === column.id ? state.sort.direction : undefined;
              const width = widthFor(column);
              return (
                <div
                  role="columnheader"
                  aria-sort={direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : 'none'}
                  className="unified-plan-column-head"
                  onContextMenu={(event) => showContext(event, { kind: 'column', columnId: column.id })}
                  key={column.id}
                >
                  <button
                    type="button"
                    className="unified-plan-sort"
                    onContextMenu={(event) =>
                      showContext(event, {
                        kind: 'column',
                        columnId: column.id,
                      })
                    }
                    onKeyDown={(event) => {
                      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                        event.preventDefault();
                        const anchor = event.currentTarget,
                          rect = anchor.getBoundingClientRect();
                        setContextFeedback('');
                        setContextMenu({
                          token: ++contextGeneration.current,
                          kind: 'column',
                          columnId: column.id,
                          anchor,
                          x: rect.left + 12,
                          y: rect.bottom,
                        });
                      }
                    }}
                    onClick={() => sort(column)}
                    title={labelFor(column, zh)}
                  >
                    {labelFor(column, zh)}
                    {direction ? (direction === 'asc' ? ' ↑' : ' ↓') : ''}
                  </button>
                  <button
                    type="button"
                    className="unified-plan-column-config"
                    aria-label={(zh ? '配置字段：' : 'Configure field: ') + labelFor(column, zh)}
                    title={zh ? '配置字段' : 'Configure field'}
                    onClick={() => setShowConfig({ columnId: column.id })}
                  >
                    ⋯
                  </button>
                  <span
                    role="separator"
                    tabIndex={0}
                    aria-orientation="vertical"
                    aria-label={(zh ? '调整列宽：' : 'Resize column: ') + labelFor(column, zh)}
                    aria-valuemin={columnMin}
                    aria-valuemax={columnMax}
                    aria-valuenow={width}
                    className="unified-plan-column-resize astra-pane-divider"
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
          className="unified-plan-divider astra-pane-divider"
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
          {staffing ? (
            <div className="unified-plan-staff-weeks unified-plan-timeline-track" aria-hidden="true">
              {days.map((day, index) => {
                if (index !== 0 && day.weekday !== 1) return null;
                const length = Math.min(days.length - index, (8 - day.weekday) % 7 || 7);
                const last = days[index + length - 1];
                const weekStart = index * dayWidth,
                  weekEnd = (index + length) * dayWidth;
                const visibleStart = Math.max(weekStart, timelineOffset),
                  visibleEnd = Math.min(weekEnd, timelineOffset + viewportTimelineWidth);
                const visibleWidth = Math.max(0, visibleEnd - visibleStart);
                const fullLabel = `${day.date} – ${last.date}`;
                const shortLabel = `${day.date.slice(5).replace('-', '/')} – ${last.date.slice(5).replace('-', '/')}`;
                const compact = visibleWidth < 80;
                // 在真实可见的周区间中居中标签，而不是在裁掉的整周宽度中居中。
                return (
                  <span key={day.date} style={{ gridColumn: `${index + 1} / span ${length}` }} data-week-start={day.date} data-week-end={last.date} data-week-visible={visibleWidth > 0 || undefined} title={fullLabel}>
                    {visibleWidth > 0 ? (
                      <span
                        className="unified-plan-staff-week-label"
                        data-week-clipped={visibleWidth < weekEnd - weekStart || undefined}
                        style={{
                          left: visibleStart - weekStart,
                          width: visibleWidth,
                        }}
                      >
                        {compact ? (visibleWidth >= 34 ? day.date.slice(5).replace('-', '/') : '') : shortLabel}
                      </span>
                    ) : null}
                  </span>
                );
              })}
            </div>
          ) : null}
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
        {staffing
          ? staffingGroups.map((group) => {
              const parent = group[0].item.id;
              const merged = groupMerges.get(parent) ?? new Set<string>();
              return (
                <div key={parent} className="unified-plan-staff-group unified-plan-pair" data-group-id={parent}>
                  <div className="unified-plan-clip" onWheel={(event) => horizontalWheel(event, 'table')} onFocus={(event) => revealFocus(event, 'table')}>
                    <div
                      className="unified-plan-columns unified-plan-table-track unified-plan-staff-grid"
                      style={{
                        gridTemplateRows: `repeat(${group.length}, var(--unified-row-height))`,
                      }}
                    >
                      {group.map((row, rowIndex) => (
                        <div role="row" key={row.item.id} className="unified-plan-staff-row" data-row-id={row.item.id} data-selected={row.item.id === selectedId || undefined}>
                          {columns.map((column, colIndex) => {
                            const span = merged.has(column.id) ? group.length : 1;
                            if (span > 1 && rowIndex > 0) return null;
                            return renderCell(
                              row,
                              column,
                              {
                                gridColumn: colIndex + 1,
                                gridRow: `${rowIndex + 1} / span ${span}`,
                              },
                              span,
                              rowIndex > 0 && childDetailColumns.get(parent) === column.id,
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  </div>
                  <div
                    className="unified-plan-row-divider unified-plan-row-grip astra-pane-divider"
                    data-pane-orientation="vertical"
                    aria-disabled={actualSplitMax < splitMin || undefined}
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
                    {group.map(({ item }) => (
                      <div key={item.id} data-timeline-row-id={item.id} className="unified-plan-staff-time-row" data-selected={item.id === selectedId || undefined}>
                        <div className="unified-plan-time-row unified-plan-timeline-track">
                          {todayDay !== null && todayDay >= start && todayDay < start + count ? <i className="unified-plan-today-line" style={{ left: (todayDay - start) * dayWidth }} aria-hidden="true" /> : null}
                          {staffing.renderTimelineRow({
                            item,
                            days,
                            start,
                            dayWidth,
                            offset: timelineOffset,
                            viewportWidth: viewportTimelineWidth,
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })
          : visibleRows.map(({ item, nested, expandable, collapsed }) => {
              return (
                <div className="unified-plan-row unified-plan-pair" key={item.id} data-row-id={item.id} data-selected={item.id === selectedId || undefined}>
                  <div className="unified-plan-clip" onWheel={(event) => horizontalWheel(event, 'table')} onFocus={(event) => revealFocus(event, 'table')}>
                    <div className="unified-plan-columns unified-plan-table-track" role="row">
                      {columns.map((column) => renderCell({ item, nested, expandable, collapsed }, column))}
                    </div>
                  </div>
                  <div
                    className="unified-plan-row-divider unified-plan-row-grip astra-pane-divider"
                    data-pane-orientation="vertical"
                    aria-disabled={actualSplitMax < splitMin || undefined}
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
                    <PlanGanttTrack
                      item={item}
                      language={language}
                      snapshot={describeGantt?.(item) ?? null}
                      disabled={Boolean(draft) || Boolean(workbenchDraftBlocked) || ganttPendingRow !== null}
                      start={start}
                      count={count}
                      dayWidth={dayWidth}
                      offset={timelineOffset}
                      width={viewportTimelineWidth}
                      todayDay={todayDay}
                      onScroll={scrollTimelineBy}
                      onNavigateDate={onNavigateDate}
                      onCommit={commitGantt ? changeGantt : undefined}
                      canUndo={ganttUndo?.rowId === item.id}
                      onUndo={undoGantt}
                    />
                  </div>
                </div>
              );
            })}
      </div>
      <div className="unified-plan-scrollbars unified-plan-pair">
        <div className="unified-plan-horizontal-scroll" ref={tableScroll} role="region" tabIndex={0} aria-label={zh ? '表格横向滚动' : 'Scroll table horizontally'} onScroll={(event) => setTableOffset(event.currentTarget.scrollLeft)}>
          <div style={{ width: tableWidth }} />
        </div>
        <div className="unified-plan-row-divider" aria-hidden="true" />
        <div
          className="unified-plan-horizontal-scroll"
          ref={timelineScroll}
          role="region"
          tabIndex={0}
          aria-label={zh ? '甘特图横向滚动' : 'Scroll timeline horizontally'}
          onScroll={(event) => onTimelineScroll(event.currentTarget.scrollLeft)}
        >
          <div style={{ width: timelineWidth }} />
        </div>
      </div>
      {editorDraft ? (
        <UnifiedPlanCellEditor
          draft={editorDraft}
          zh={zh}
          anchor={editorVisible ? (cellNodes.current.get(cellKey(editorDraft.rowId, editorDraft.columnId)) ?? draftStatus.current) : draftStatus.current}
          onChange={(patch) => setDraft((value) => (value ? { ...value, ...patch } : null))}
          onCommit={(direction) => void saveCell(direction)}
          onCancel={cancelCell}
        />
      ) : null}
      {showFilters ? <PlanFieldFilters state={state} zh={zh} onApply={save} optionsFor={optionsFor} onClose={() => setShowFilters(false)} /> : null}
      {contextMenu && menuItems.length ? (
        <PlanContextMenu
          key={contextMenu.token}
          x={contextMenu.x}
          y={contextMenu.y}
          anchor={contextMenu.anchor}
          items={menuItems}
          feedback={contextFeedback || undefined}
          label={zh ? '计划操作' : 'Plan actions'}
          onClose={() => setContextMenu(null)}
        />
      ) : null}
      {showConfig ? <PlanColumnConfigDialog language={language} state={state} initialColumnId={showConfig.columnId} initialCreating={showConfig.creating} onApply={save} onClose={() => setShowConfig(null)} /> : null}
      {rowConfirmation}
    </section>
  );
}
