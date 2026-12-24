import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { taskScheduleDate, taskScheduleDay } from '@astra/shared';
import { Button } from '../ui/Button.js';
import { FormDialog } from '../ui/FormDialog.js';
import { PlanDateField, PlanSelect, usePlanConfirm } from './PlanOperationControls.js';
import { PlanContextMenu } from './PlanContextMenu.js';
import type { PlanDay } from './taskPlanModel.js';
import type { PlanStaffingPerson, PlanStaffingState } from './planStaffingModel.js';
import type { UnifiedPlanColumn } from './unifiedPlanModel.js';
import './planStaffing.css';

export type PlanStaffingRowChoice = { id: string; title: string; role?: string; project?: string };
type Assignment = Readonly<Record<string, readonly string[]>>;
/** 右键操作携带打开菜单时的目标与来源名单；提交方再次检查并使用原有排期 CAS。 */
export type PlanStaffingQuickCommit = {
  date: string;
  expected: readonly string[];
  personIds: readonly string[];
  source?: { date: string; expected: readonly string[] };
};
type DayMenu = {
  date: string;
  expected: readonly string[];
  priorDate: string;
  priorIds: readonly string[];
  x: number;
  y: number;
  anchor: HTMLButtonElement;
  commit: (input: PlanStaffingQuickCommit) => string | null;
};
const emptyIds: readonly string[] = [];
const personColors = ['blue', 'purple', 'teal', 'amber', 'rose', 'indigo'] as const;
function sameIds(left: readonly string[] = emptyIds, right: readonly string[] = emptyIds) {
  return left.length === right.length && left.every((id) => right.includes(id));
}
function colorFor(id: string | undefined) {
  if (!id) return undefined;
  const sum = Array.from(id).reduce((result, character) => (result * 31 + character.charCodeAt(0)) >>> 0, 0);
  return personColors[sum % personColors.length];
}
function interval(start: string, end: string) {
  const first = taskScheduleDay(start);
  const last = taskScheduleDay(end);
  if (first === null || last === null || last < first || last - first >= 366) return null;
  return Array.from({ length: last - first + 1 }, (_, index) => taskScheduleDate(first + index));
}

/** 与现有分段时间轴共用日期索引，只实例化视口附近的可操作日格。 */
export function PlanStaffingDayCells({
  rowTitle,
  days,
  dayWidth,
  offset,
  viewportWidth,
  assignments,
  people,
  disabled,
  zh,
  onDay,
  clipboard,
  quickDisabled = false,
  onCopyDay,
  onCommitDay,
}: {
  rowTitle: string;
  days: readonly PlanDay[];
  dayWidth: number;
  offset: number;
  viewportWidth: number;
  assignments: Assignment | undefined;
  people: ReadonlyMap<string, PlanStaffingPerson>;
  disabled?: boolean;
  zh: boolean;
  onDay(date: string): void;
  clipboard?: readonly string[] | null;
  quickDisabled?: boolean;
  onCopyDay?(ids: readonly string[]): void;
  onCommitDay?(input: PlanStaffingQuickCommit): string | null;
}) {
  const [menu, setMenu] = useState<DayMenu | null>(null);
  const [error, setError] = useState('');
  const { confirm, confirmation } = usePlanConfirm(zh);
  const latest = useRef({ assignments, disabled, quickDisabled, onCommitDay });
  latest.current = { assignments, disabled, quickDisabled, onCommitDay };
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const pending = useRef(false);
  const [confirmationDate, setConfirmationDate] = useState<string | null>(null);
  const t = (a: string, b: string) => (zh ? a : b);
  function openMenu(date: string, anchor: HTMLButtonElement, x: number, y: number) {
    const day = taskScheduleDay(date);
    if (disabled || pending.current || !onCommitDay || day === null) return;
    const priorDate = taskScheduleDate(day - 1);
    anchor.focus({ preventScroll: true });
    setError('');
    setMenu({
      date,
      expected: [...(assignments?.[date] ?? [])],
      priorDate,
      priorIds: [...(assignments?.[priorDate] ?? [])],
      x,
      y,
      anchor,
      commit: onCommitDay,
    });
  }
  function closeMenu() {
    setMenu(null);
    setError('');
  }
  const quickDisabledReason = t('请先保存或取消当前单元格，并核对当前数据来源。', 'Save or cancel the current cell and verify the current source first.');
  async function commitDay(ids: readonly string[], source?: PlanStaffingQuickCommit['source']): Promise<boolean> {
    if (!menu || !onCommitDay || disabled || pending.current) return false;
    if (quickDisabled) {
      setError(quickDisabledReason);
      return false;
    }
    if (sameIds(menu.expected, ids)) return true;
    const target = { date: menu.date, expected: [...menu.expected], personIds: [...ids], ...(source ? { source } : {}) };
    pending.current = true;
    try {
      if (menu.expected.length) {
        // 先关闭菜单再打开公共确认，避免两个焦点捕获层互相抢焦点。
        setConfirmationDate(menu.date);
        setMenu(null);
        const accepted = await confirm({
          title: ids.length ? t('替换已有人员安排', 'Replace existing staffing') : t('清空当天人员安排', 'Clear daily staffing'),
          description: ids.length ? t(`确认替换 ${menu.date} 的已有人员安排？`, `Replace existing staffing on ${menu.date}?`) : t(`确认清空 ${menu.date} 的人员安排？`, `Clear staffing on ${menu.date}?`),
          acceptLabel: ids.length ? t('确认替换', 'Replace') : t('确认清空', 'Clear'),
          danger: !ids.length,
        });
        if (!accepted || !alive.current) return true;
      }
      const current = latest.current;
      if (
        !current.onCommitDay ||
        current.onCommitDay !== menu.commit ||
        current.disabled ||
        current.quickDisabled ||
        !sameIds(target.expected, current.assignments?.[target.date]) ||
        (source && !sameIds(source.expected, current.assignments?.[source.date]))
      ) {
        setError(t('安排已变更，请重新核对后操作。', 'Staffing changed. Reopen and verify first.'));
        return false;
      }
      const feedback = menu.commit(target);
      setError(feedback ?? '');
      return !feedback;
    } finally {
      pending.current = false;
      if (alive.current) setConfirmationDate(null);
    }
  }

  const first = Math.max(0, Math.floor(offset / dayWidth) - 2);
  const last = Math.min(days.length, Math.ceil((offset + viewportWidth) / dayWidth) + 2);
  return (
    <div className="plan-staffing-day-layer">
      {days.slice(first, last).map((day, localIndex) => {
        const index = first + localIndex;
        const ids = assignments?.[day.date] ?? emptyIds;
        const prior = days[index - 1];
        const next = days[index + 1];
        const joinsPrevious = Boolean(ids.length && prior && sameIds(ids, assignments?.[prior.date]));
        const joinsNext = Boolean(ids.length && next && sameIds(ids, assignments?.[next.date]));
        const names = ids.map((id) => people.get(id)?.name ?? (zh ? '名单未找到' : 'Unknown person'));
        const label = `${rowTitle} · ${day.date} · ${names.join('、') || (zh ? '安排人员' : 'Assign people')}${day.rest ? (zh ? ' · 休息日' : ' · Rest day') : ''}`;
        return (
          <button
            type="button"
            key={day.date}
            className="plan-staffing-day-cell"
            title={label}
            aria-label={label}
            aria-haspopup={onCommitDay ? 'menu' : undefined}
            aria-expanded={onCommitDay ? menu?.date === day.date : undefined}
            data-selected={menu?.date === day.date || confirmationDate === day.date || undefined}
            disabled={disabled}
            data-date={day.date}
            data-rest={day.rest || undefined}
            data-assigned={ids.length > 0 || undefined}
            data-color={colorFor(ids[0])}
            data-join-before={joinsPrevious || undefined}
            data-join-after={joinsNext || undefined}
            style={{ '--staffing-day-left': index * dayWidth + 'px', '--staffing-day-width': dayWidth + 'px' } as CSSProperties}
            onClick={() => {
              if (!pending.current) onDay(day.date);
            }}
            onContextMenu={(event) => {
              if (!onCommitDay || disabled) return;
              event.preventDefault();
              event.stopPropagation();
              openMenu(day.date, event.currentTarget, event.clientX, event.clientY);
            }}
            onKeyDown={(event) => {
              if (!onCommitDay || disabled || !(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) return;
              event.preventDefault();
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              openMenu(day.date, event.currentTarget, rect.left + 8, rect.bottom);
            }}
          >
            {names.join('、') || <span aria-hidden="true">+</span>}
          </button>
        );
      })}
      {menu && !disabled && onCommitDay ? (
        <PlanContextMenu
          x={menu.x}
          y={menu.y}
          anchor={menu.anchor}
          label={t('人员排程操作', 'Staffing actions') + ' · ' + menu.date}
          feedback={error || undefined}
          onClose={closeMenu}
          items={[
            {
              id: 'staffing-schedule',
              label: t('安排当天或日期区间…', 'Assign day or date range…'),
              disabled: quickDisabled,
              reason: quickDisabled ? quickDisabledReason : undefined,
              onSelect: () => {
                if (quickDisabled) return false;
                onDay(menu.date);
              },
            },
            {
              id: 'staffing-copy',
              label: t('复制当天名单', 'Copy this day’s roster'),
              separatorBefore: true,
              disabled: !menu.expected.length || !onCopyDay,
              reason: !menu.expected.length ? t('当天没有人员安排', 'No staffing on this day') : undefined,
              onSelect: () => {
                if (!sameIds(menu.expected, assignments?.[menu.date])) {
                  setError(t('当天名单已变更，请关闭菜单后重新选择。', 'Staffing changed. Reopen the menu.'));
                  return false;
                }
                if (!onCopyDay) return false;
                onCopyDay([...menu.expected]);
                return true;
              },
            },
            {
              id: 'staffing-paste',
              label: t('粘贴人员名单', 'Paste roster'),
              disabled: quickDisabled || !clipboard?.length || clipboard.some((id) => !people.has(id)) || sameIds(clipboard, menu.expected),
              reason: quickDisabled ? quickDisabledReason : !clipboard?.length ? t('请先复制人员名单', 'Copy a roster first') : undefined,
              onSelect: () => (clipboard?.length ? commitDay(clipboard) : false),
            },
            {
              id: 'staffing-previous',
              label: t('沿用前一日名单', 'Use previous day’s roster'),
              disabled: quickDisabled || !menu.priorIds.length || sameIds(menu.priorIds, menu.expected),
              reason: quickDisabled ? quickDisabledReason : !menu.priorIds.length ? t('前一日没有人员安排', 'No staffing on the previous day') : undefined,
              onSelect: () => (menu.priorIds.length ? commitDay(menu.priorIds, { date: menu.priorDate, expected: menu.priorIds }) : false),
            },
            {
              id: 'staffing-clear',
              label: t('清空当天人员', 'Clear this day’s staffing'),
              separatorBefore: true,
              danger: true,
              disabled: quickDisabled || !menu.expected.length,
              reason: quickDisabled ? quickDisabledReason : undefined,
              onSelect: () => (menu.expected.length ? commitDay([]) : false),
            },
          ]}
        />
      ) : null}
      {error && !menu ? (
        <div className="plan-staffing-quick-feedback" role="alert" style={{ left: offset + 6, maxWidth: Math.max(0, viewportWidth - 12) }}>
          {error}
        </div>
      ) : null}
      {confirmation}
    </div>
  );
}

export function PlanStaffingAssignmentDialog({
  zh,
  rowTitle,
  date,
  people,
  original,
  onClose,
  onSave,
}: {
  zh: boolean;
  rowTitle: string;
  date: string;
  people: readonly PlanStaffingPerson[];
  original: Assignment;
  onClose(): void;
  onSave(start: string, end: string, people: readonly string[]): string | null;
}) {
  const [start, setStart] = useState(date);
  const [end, setEnd] = useState(date);
  const [selected, setSelected] = useState<string[]>(() => [...(original[date] ?? [])]);
  const [clear, setClear] = useState(false);
  const { confirm, confirmation } = usePlanConfirm(zh);
  const pending = useRef(false);
  const latest = useRef({ original, onSave, rowTitle, date });
  latest.current = { original, onSave, rowTitle, date };
  const [error, setError] = useState('');
  const days = interval(start, end);
  const replacements = days?.filter((day) => (original[day]?.length ?? 0) > 0 && !sameIds(original[day], clear ? [] : selected)).length ?? 0;

  const t = (a: string, b: string) => (zh ? a : b);
  return (
    <>
      <FormDialog
        className="plan-staffing-dialog plan-staffing-assignment-dialog"
        title={t('按日安排人员', 'Assign people by date')}
        description={`${rowTitle} · ${t('仅保存计划名单，不登记实际工时，也不修改原单。', 'Updates staffing only, not logged hours or source records.')}`}
        zh={zh}
        busy={false}
        submitLabel={clear ? t('清空排期', 'Clear staffing') : t('保存排期', 'Save staffing')}
        submitDisabled={!days || (!clear && !selected.length)}
        onClose={onClose}
        onSubmit={async (event) => {
          event.preventDefault();
          if (!days || (!clear && !selected.length) || pending.current) return;
          pending.current = true;
          const nextIds = clear ? [] : [...selected];
          const expected = days.map((day) => [day, [...(original[day] ?? [])]] as const);
          try {
            if (
              replacements > 0 &&
              !(await confirm({
                title: clear ? t('清空日期区间人员安排', 'Clear staffing in date range') : t('替换日期区间人员安排', 'Replace staffing in date range'),
                description: t(`${start} 至 ${end} · 将更改 ${replacements} 天已有名单。`, `${start} through ${end} · changes ${replacements} existing day rosters.`),
                acceptLabel: clear ? t('确认清空', 'Clear') : t('确认替换', 'Replace'),
                danger: clear,
              }))
            )
              return;
            if (latest.current.onSave !== onSave || latest.current.rowTitle !== rowTitle || latest.current.date !== date || expected.some(([day, ids]) => !sameIds(ids, latest.current.original[day]))) {
              setError(t('人员安排已变化，请重新打开核对。', 'Staffing changed. Reopen and verify it.'));
              return;
            }
            const feedback = onSave(start, end, nextIds);
            if (feedback) setError(feedback);
            else onClose();
          } finally {
            pending.current = false;
          }
        }}
      >
        <div className="plan-staffing-date-pair">
          <label>
            {t('开始日期', 'Start date')}
            <PlanDateField
              zh={zh}
              label={t('开始日期', 'Start date')}
              value={start}
              onChange={(value) => {
                setStart(value);
                setError('');
              }}
            />
          </label>
          <label>
            {t('结束日期', 'End date')}
            <PlanDateField
              zh={zh}
              label={t('结束日期', 'End date')}
              value={end}
              min={start}
              onChange={(value) => {
                setEnd(value);
                setError('');
              }}
            />
          </label>
        </div>
        {!days ? (
          <p role="alert">{t('请输入有效的日期区间，每次最多安排 366 天。', 'Enter a valid date range of up to 366 days.')}</p>
        ) : (
          <small>{t(`共 ${days.length} 天 · 包含区间内休息日`, `${days.length} days · includes rest days in the range`)}</small>
        )}
        <section className="plan-staffing-settings-block" aria-label={t('本地人员', 'Local people')}>
          <strong>{t('本地人员', 'Local people')}</strong>
          {people.length ? (
            <div className="plan-staffing-check-grid">
              {people.map(({ id, name }) => (
                <label key={id}>
                  <input
                    type="checkbox"
                    checked={selected.includes(id)}
                    disabled={clear}
                    onChange={(event) => {
                      setSelected((current) => (event.target.checked ? [...current, id] : current.filter((entry) => entry !== id)));
                      setError('');
                    }}
                  />
                  {name}
                </label>
              ))}
            </div>
          ) : (
            <small>{t('先在「排期设置」添加本地人员。', 'Add people in Staffing settings first.')}</small>
          )}
          <label className="plan-staffing-check">
            <input
              type="checkbox"
              checked={clear}
              onChange={(event) => {
                setClear(event.target.checked);
              }}
            />
            {t('清空所选日期的人员安排', 'Clear assigned people in the selected dates')}
          </label>
        </section>
        {replacements > 0 ? (
          <p className="plan-staffing-notice" role="status">
            {t(`保存前需确认替换 ${replacements} 天的已有名单。`, `Confirm changes to ${replacements} existing daily rosters before saving.`)}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="plan-staffing-error">
            {error}
          </p>
        ) : null}
      </FormDialog>
      {confirmation}
    </>
  );
}

export function PlanStaffingSettingsDialog({
  zh,
  rows,
  columns,
  state,
  initialParent,
  onClose,
  onSaveGroup,
  onMergeFields,
  onAddPeople,
}: {
  zh: boolean;
  rows: readonly PlanStaffingRowChoice[];
  columns: readonly UnifiedPlanColumn[];
  state: PlanStaffingState;
  initialParent?: string;
  onClose(): void;
  onSaveGroup(parentId: string, childIds: readonly string[], newRoles: readonly string[]): string | null;
  onMergeFields(ids: readonly string[]): string | null;
  onAddPeople(names: readonly string[]): string | null;
}) {
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const initial = initialParent && rowById.has(initialParent) ? initialParent : (Object.keys(state.groups).find((id) => rowById.has(id)) ?? '');
  const [tab, setTab] = useState<'groups' | 'fields' | 'people'>('groups');
  const [parent, setParent] = useState(initial);
  const [children, setChildren] = useState<string[]>(() => [...(state.groups[initial] ?? [])]);
  const [roles, setRoles] = useState('');
  const [candidate, setCandidate] = useState('');
  const [mergedFields, setMergedFields] = useState<string[]>(() => [...state.mergedColumns]);
  const [people, setPeople] = useState('');
  const [error, setError] = useState('');
  const { confirm, confirmation } = usePlanConfirm(zh);
  const confirming = useRef(false);
  async function discard(description: string) {
    if (confirming.current) return false;
    confirming.current = true;
    try {
      return await confirm({ title: t('放弃未保存设置？', 'Discard unsaved settings?'), description, acceptLabel: t('放弃修改', 'Discard'), danger: true });
    } finally {
      confirming.current = false;
    }
  }
  const t = (a: string, b: string) => (zh ? a : b);
  const multiline = (text: string) =>
    text
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter(Boolean);
  const cellColumns = columns.filter((column) => column.id !== 'role');
  const groupedChildren = new Set(Object.values(state.groups).flat());
  const childLocked = new Set(
    Object.entries(state.groups)
      .filter(([id]) => id !== parent)
      .flatMap(([, ids]) => ids),
  );
  const grouped = parent && (state.groups[parent]?.length ?? 0) > 0;
  const savedChildren = state.groups[parent] ?? [];
  const childrenChanged = savedChildren.length !== children.length || savedChildren.some((id, index) => id !== children[index]) || Boolean(roles.trim());
  const changed = tab === 'groups' ? childrenChanged : tab === 'fields' ? !sameIds(state.mergedColumns, mergedFields) : Boolean(people.trim());
  async function switchParent(id: string) {
    if (confirming.current || id === parent) return;
    if (childrenChanged && !(await discard(t('切换父事项将放弃当前尚未保存的岗位设置。继续？', 'Switching the parent discards the unsaved staffing setup. Continue?')))) return;
    setParent(id);
    setChildren([...(state.groups[id] ?? [])]);
    setRoles('');
    setCandidate('');
    setError('');
  }
  async function switchTab(target: typeof tab) {
    if (confirming.current || tab === target) return;
    if (changed) {
      if (!(await discard(t('离开此页将放弃尚未保存的设置。继续？', 'Leaving this tab discards its unsaved changes. Continue?')))) return;
      if (tab === 'groups') {
        setChildren([...(state.groups[parent] ?? [])]);
        setRoles('');
        setCandidate('');
      } else if (tab === 'fields') setMergedFields([...state.mergedColumns]);
      else setPeople('');
    }
    setTab(target);
    setError('');
  }
  return (
    <>
      <FormDialog
        className="plan-staffing-dialog"
        title={t('排期设置', 'Staffing settings')}
        description={t('关联同一需求下的岗位行，选择跨行显示的共同字段，并维护本机排期人员。', 'Group role rows under an item, configure shared fields, and manage the local roster.')}
        zh={zh}
        busy={false}
        submitLabel={t('保存', 'Save')}
        submitDisabled={!changed || (tab === 'groups' && !parent)}
        onClose={async () => {
          if (confirming.current) return;
          const dirty = childrenChanged || !sameIds(state.mergedColumns, mergedFields) || Boolean(people.trim());
          if (!dirty || (await discard(t('放弃未保存的排期设置？', 'Discard unsaved staffing settings?')))) onClose();
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (confirming.current || !changed || (tab === 'groups' && !parent)) return;
          const message = tab === 'groups' ? onSaveGroup(parent, children, multiline(roles)) : tab === 'fields' ? onMergeFields(mergedFields) : onAddPeople(multiline(people));
          if (message) setError(message);
          else onClose();
        }}
      >
        <nav className="plan-staffing-settings-tabs" aria-label={t('排期设置选项', 'Staffing settings options')}>
          {(['groups', 'fields', 'people'] as const).map((key) => (
            <Button key={key} size="compact" aria-pressed={tab === key} onClick={() => switchTab(key)}>
              {key === 'groups' ? t('需求与岗位', 'Items and roles') : key === 'fields' ? t('合并字段', 'Shared fields') : t('本地人员', 'Local people')}
            </Button>
          ))}
        </nav>
        {tab === 'groups' ? (
          <div className="plan-staffing-settings-content">
            <label>
              {t('父事项', 'Parent item')}
              <PlanSelect
                zh={zh}
                label={t('父事项', 'Parent item')}
                value={parent}
                onChange={(id) => void switchParent(id)}
                options={[
                  { value: '', label: t('选择已有需求或计划事项', 'Select a requirement or plan item') },
                  ...rows.filter((row) => !groupedChildren.has(row.id)).map((row) => ({ value: row.id, label: [row.title, row.project].filter(Boolean).join(' · ') })),
                ]}
              />
            </label>
            {parent ? (
              <>
                <div className="plan-staffing-settings-block">
                  <strong>{t('已关联的岗位行', 'Linked role rows')}</strong>
                  {children.length ? (
                    <ul className="plan-staffing-children">
                      {children.map((id, index) => {
                        const row = rowById.get(id);
                        const swap = (delta: number) =>
                          setChildren((current) => {
                            const next = [...current];
                            [next[index], next[index + delta]] = [next[index + delta], next[index]];
                            return next;
                          });
                        return (
                          <li key={id}>
                            <span>{row ? [row.role, row.title].filter(Boolean).join(' · ') : t('当前视图不可见的岗位行', 'Role row not available in this view')}</span>
                            <Button size="compact" aria-label={t('上移岗位', 'Move role up')} disabled={index === 0} onClick={() => swap(-1)}>
                              ↑
                            </Button>
                            <Button size="compact" aria-label={t('下移岗位', 'Move role down')} disabled={index === children.length - 1} onClick={() => swap(1)}>
                              ↓
                            </Button>
                            {row ? (
                              <Button size="compact" aria-label={t('解除岗位关联', 'Unlink role')} onClick={() => setChildren((current) => current.filter((entry) => entry !== id))}>
                                {t('移除关联', 'Unlink')}
                              </Button>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <small>{t('还没有岗位行。可关联已有事项，也可在下方创建。', 'No role rows yet. Link existing items or create rows below.')}</small>
                  )}
                  <div className="plan-staffing-inline">
                    <PlanSelect
                      zh={zh}
                      label={t('选择已有事项', 'Choose an existing item')}
                      value={candidate}
                      onChange={setCandidate}
                      options={[
                        { value: '', label: t('选择已有事项', 'Choose an existing item') },
                        ...rows
                          .filter((row) => row.id !== parent && !children.includes(row.id) && !childLocked.has(row.id) && !state.groups[row.id])
                          .map((row) => ({ value: row.id, label: [row.title, row.project].filter(Boolean).join(' · ') })),
                      ]}
                    />
                    <Button
                      size="compact"
                      disabled={!candidate}
                      onClick={() => {
                        setChildren((current) => [...current, candidate]);
                        setCandidate('');
                      }}
                    >
                      {t('关联', 'Link')}
                    </Button>
                  </div>
                  {grouped ? <small>{t('移除关联仅取消分组显示，原事项和已有排期保留。', 'Unlinking preserves the underlying item and existing staffing.')}</small> : null}
                </div>
                <label>
                  {t('新建岗位（每行一个）', 'Create role rows (one per line)')}
                  <textarea rows={3} value={roles} placeholder={t('例如：后端、前端、测试，各写一行', 'For example, enter Backend, Frontend, and QA on separate lines')} onChange={(event) => setRoles(event.target.value)} />
                </label>
              </>
            ) : null}
          </div>
        ) : tab === 'fields' ? (
          <div className="plan-staffing-settings-content">
            <p>{t('所选父字段跨岗位显示；子行有不同的值时保留各自的单元格。「角色」始终单独显示。', 'Selected parent fields span role rows; differing child values remain separate. Role is always independent.')}</p>
            <div className="plan-staffing-check-grid">
              {cellColumns.map((column) => (
                <label key={column.id}>
                  <input type="checkbox" checked={mergedFields.includes(column.id)} onChange={(event) => setMergedFields((current) => (event.target.checked ? [...current, column.id] : current.filter((id) => id !== column.id)))} />
                  {zh ? column.label : column.labelEn || column.label}
                  {!column.visible ? <small> · {t('原表隐藏', 'Hidden in table')}</small> : null}
                </label>
              ))}
            </div>
          </div>
        ) : (
          <div className="plan-staffing-settings-content">
            <p>{t('这是本机计划名单，不连接企业通讯录。', 'This is a local planning roster, not the company directory.')}</p>
            {state.people.length ? (
              <ul className="plan-staffing-roster">
                {state.people.map((person) => (
                  <li key={person.id}>{person.name}</li>
                ))}
              </ul>
            ) : (
              <small>{t('暂无本地人员', 'No local people yet')}</small>
            )}
            <label>
              {t('添加人员（每行一个）', 'Add people (one per line)')}
              <textarea rows={5} value={people} placeholder={t('输入本地排期人员名称', 'Enter local roster names')} onChange={(event) => setPeople(event.target.value)} />
            </label>
          </div>
        )}
        {error ? (
          <p role="alert" className="plan-staffing-error">
            {error}
          </p>
        ) : null}
      </FormDialog>
      {confirmation}
    </>
  );
}
