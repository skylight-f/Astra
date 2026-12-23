import { useState, type ReactNode, type CSSProperties } from 'react';
import { Button, Input, Empty, Switch } from '@skylight-f/tl-design';
import { CalendarBlankIcon } from '@phosphor-icons/react/dist/csr/CalendarBlank';
import { UsersIcon } from '@phosphor-icons/react/dist/csr/Users';
import { FlagIcon } from '@phosphor-icons/react/dist/csr/Flag';
import { taskScheduleDate, taskScheduleDay } from '@astra/shared';
import { PlanDayLabel } from './PlanDayLabel.js';
import { planDays, planPeriod, type PlanItem } from './taskPlanModel.js';
import type { LocalPlan } from './personalScheduleModel.js';
import { ScheduleBar, type PlanTimelineItem } from './TaskPlanTimeline.js';
import './team-plan.css';

export type TeamRow = PlanTimelineItem & { tags?: string[]; priority?: string; conversations?: number; localPlanning?: LocalPlan };
const fields = { owner: ['负责人', 'Owner'], role: ['岗位', 'Role'], hours: ['每日工时', 'Hours/day'], release: ['计划上线', 'Release'], risk: ['风险说明', 'Risk note'] } as const;
type Field = keyof typeof fields;
const keys = Object.keys(fields) as Field[];
const prefix = (key: Field) => '排期·' + fields[key][0] + '=';
function metadata(tags: string[] = []) {
  const get = (key: Field) => tags.find((tag) => tag.startsWith(prefix(key)))?.slice(prefix(key).length) ?? '';
  return { owner: get('owner'), role: get('role'), hours: get('hours'), release: get('release'), risk: get('risk') };
}

export function teamPlanningMetadata(tags?: string[]) {
  const values = metadata(tags);
  const hours = Number(values.hours);
  return { owner: values.owner || undefined, role: values.role || undefined, hours: values.hours && Number.isFinite(hours) && hours > 0 ? hours : undefined, release: values.release || undefined, risk: values.risk || undefined };
}

export function TeamFields({ item, zh, busy, onSave }: { item: PlanItem; zh: boolean; busy: boolean; onSave(tags: string[]): Promise<boolean> }) {
  const tags = item.task.tags ?? [];
  const [values, setValues] = useState(() => metadata(tags));
  const active = keys.filter((key) => (item.kind === 'requirement' ? key !== 'hours' && key !== 'role' : key !== 'release'));
  const dirty = active.some((key) => values[key] !== metadata(tags)[key]);
  return (
    <form
      className="team-fields"
      onSubmit={(event) => {
        event.preventDefault();
        const other = tags.filter((tag) => !active.some((key) => tag.startsWith(prefix(key))));
        void onSave([...other, ...active.filter((key) => values[key].trim()).map((key) => prefix(key) + values[key].trim())]);
      }}
    >
      {active.map((key) => (
        <label key={key}>
          {key === 'owner' && item.kind === 'requirement' ? (zh ? '产品负责人' : 'Product owner') : fields[key][zh ? 0 : 1]}
          <input
            type={key === 'release' ? 'date' : key === 'hours' ? 'number' : 'text'}
            min={key === 'hours' ? 0.25 : undefined}
            max={key === 'hours' ? 24 : undefined}
            step={key === 'hours' ? 0.25 : undefined}
            maxLength={key === 'risk' ? 160 : 32}
            disabled={busy}
            value={values[key]}
            placeholder={key === 'role' ? (zh ? '后端、前端、测试、验收…' : 'Role') : undefined}
            onChange={(e) => setValues({ ...values, [key]: e.target.value })}
          />
        </label>
      ))}
      <div className="team-fields-actions">
        <Button htmlType="button" disabled={busy || !dirty} onClick={() => setValues(metadata(tags))}>
          {zh ? '还原' : 'Reset'}
        </Button>
        <Button htmlType="submit" type="primary" disabled={busy || !dirty}>
          {busy ? (zh ? '保存中…' : 'Saving…') : zh ? '保存排期信息' : 'Save plan details'}
        </Button>
      </div>
    </form>
  );
}

function describe(row: TeamRow, zh: boolean) {
  const tags = metadata(row.tags);
  const overlay = row.localPlanning;
  const info = { owner: overlay?.owner ?? tags.owner, role: overlay?.role ?? tags.role, hours: overlay?.hours !== undefined ? String(overlay.hours) : tags.hours, release: overlay?.release ?? tags.release, risk: overlay?.risk ?? tags.risk };
  const role = info.role || (row.kind === 'requirement' ? (zh ? '需求' : 'Story') : row.kind === 'defect' ? 'Bug' : zh ? '任务' : 'Task');
  return { ...row, ...info, role };
}
type Entry = ReturnType<typeof describe>;
type Group = { head: Entry; lanes: Entry[]; risk: string };
function groupsFor(entries: Entry[], today: string, zh: boolean) {
  const roots = new Map<string, Group>();
  for (const head of entries) if (head.kind === 'requirement') roots.set(head.id, { head, lanes: [], risk: '' });
  for (const row of entries) {
    if (row.kind === 'requirement') continue;
    const parent = row.parentId && roots.get(row.parentId);
    if (parent) parent.lanes.push(row);
    else roots.set(row.id, { head: row, lanes: [row], risk: '' });
  }
  for (const group of roots.values()) {
    const { head, lanes } = group;
    if (!lanes.length) lanes.push(head);
    if (head.complete) continue;
    const open = lanes.filter((l) => !l.complete);
    group.risk =
      head.risk ||
      open.find((l) => l.risk)?.risk ||
      (head.release && head.release < today
        ? zh
          ? '上线逾期'
          : 'Release overdue'
        : open.some((l) => l.schedule && l.schedule.endDate < today)
          ? zh
            ? '排期逾期'
            : 'Overdue'
          : head.release && open.some((l) => l.schedule && l.schedule.endDate > head.release)
            ? zh
              ? '超出上线日'
              : 'After release'
            : head.release && lanes.some((l) => /测试|test/iu.test(l.role)) && !lanes.some((l) => /验收|acceptance/iu.test(l.role) && (l.complete || l.schedule))
              ? zh
                ? '验收待排'
                : 'Acceptance pending'
              : open.some((l) => !l.schedule)
                ? zh
                  ? '日期待排'
                  : 'Unscheduled'
                : '');
  }
  return [...roots.values()];
}
const modes = [
  ['需求排期', 'Requirements', CalendarBlankIcon],
  ['人员负荷', 'Workload', UsersIcon],
  ['上线跟进', 'Releases', FlagIcon],
] as const;
function caption(row: Entry) {
  return [row.code, row.title].filter(Boolean).join(' ');
}
function dayLabel(date: string) {
  return date.slice(5).replace('-', '/');
}
export function TeamPlanModes({ zh, mode, setMode }: { zh: boolean; mode: number; setMode: (mode: number) => void }) {
  return (
    <div className="team-modes" role="group" aria-label={zh ? '团队排期视图' : 'Team schedule views'}>
      {modes.map(([cn, en, Icon], i) => (
        <button key={en} aria-pressed={mode === i} onClick={() => setMode(i)}>
          <Icon size={16} />
          {zh ? cn : en}
        </button>
      ))}
    </div>
  );
}

interface Props {
  mode: number;
  toolbar: ReactNode;
  hasProjects: boolean;
  rows: TeamRow[];
  capacityRows?: TeamRow[];
  today: string;
  zh: boolean;
  selectedId: string | null;
  query: string;
  onQuery(q: string): void;
  filters: boolean;
  onFilters(): void;
  /** 可由计划工作区保存跨页状态。 */
  anchor?: string;
  onAnchorChange?(value: string): void;
  riskOnly?: boolean;
  onRiskOnlyChange?(value: boolean): void;
  loading?: boolean;
  failed?: boolean;
}
export function TeamPlan({
  mode,
  toolbar,
  hasProjects,
  rows,
  capacityRows,
  today,
  zh,
  selectedId,
  query,
  onQuery,
  filters,
  onFilters,
  anchor: savedAnchor,
  onAnchorChange,
  riskOnly: savedRiskOnly,
  onRiskOnlyChange,
  loading,
  failed,
}: Props) {
  const [localRiskOnly, setLocalRiskOnly] = useState(false);
  const [closed, setClosed] = useState(new Set<string>());
  const [localAnchor, setLocalAnchor] = useState(today);
  const anchor = savedAnchor ?? localAnchor;
  const setAnchor = onAnchorChange ?? setLocalAnchor;
  const riskOnly = savedRiskOnly ?? localRiskOnly;
  const setRiskOnly = onRiskOnlyChange ?? setLocalRiskOnly;
  const first = planPeriod(anchor, 'week').first;
  const days = planDays(first, 14);
  const last = first + days.length - 1;
  const start = days[0].date,
    end = days[days.length - 1].date;
  const entries = rows.map((row) => describe(row, zh));
  const groups = groupsFor(entries, today, zh);
  const people = new Map<string, Entry[]>();
  const unassigned = zh ? '待分配' : 'Unassigned';
  const loads = new Map<string, number[]>();
  const conflicts = new Set<string>();
  for (const { lanes } of capacityRows
    ? groupsFor(
        capacityRows.map((row) => describe(row, zh)),
        today,
        zh,
      )
    : groups)
    for (const item of lanes) {
      const name = item.kind === 'requirement' ? unassigned : item.owner || unassigned;
      if (!people.has(name)) people.set(name, []);
      people.get(name)!.push(item);
      if (item.kind === 'requirement' || !item.owner || !item.schedule || !(Number(item.hours) > 0) || item.complete) continue;
      const { startDate, endDate } = item.schedule;
      const totals = loads.get(name) ?? days.map(() => 0);
      days.forEach(({ date, rest }, i) => {
        if (!rest && date >= startDate && date <= endDate) totals[i] += Number(item.hours);
      });
      loads.set(name, totals);
    }
  for (const [name, totals] of loads)
    if (totals.some((h) => h > 8)) {
      for (const item of people.get(name) ?? [])
        if (!item.complete && Number(item.hours) > 0 && totals.some((h, i) => h > 8 && item.schedule && item.schedule.startDate <= days[i].date && item.schedule.endDate >= days[i].date)) conflicts.add(item.id);
    }
  const visibleRowIds = new Set(rows.map((row) => row.id));
  const hiddenHours = (capacityRows ?? [])
    .filter((row) => !visibleRowIds.has(row.id))
    .map((row) => describe(row, zh))
    .reduce((sum, row) => {
      if (row.kind === 'requirement' || !row.owner || row.complete || !row.schedule || !(Number(row.hours) > 0)) return sum;
      return sum + days.filter((day) => !day.rest && row.schedule!.startDate <= day.date && row.schedule!.endDate >= day.date).length * Number(row.hours);
    }, 0);
  const term = query.trim().toLowerCase();
  const visible = groups.filter((group) => {
    const { head, lanes } = group;
    if (lanes.some((l) => conflicts.has(l.id))) group.risk = [group.risk, zh ? '负荷超限' : 'Over capacity'].filter(Boolean).join(' · ');
    return (!riskOnly || group.risk) && (!term || [head, ...lanes].some((l) => [caption(l), l.project?.name, l.owner, l.role, l.risk].some((word) => word?.toLowerCase().includes(term))));
  });
  const ids = new Set(visible.flatMap((g) => g.lanes.map((l) => l.id)));
  const releases = new Map<string, Group[]>();
  for (const group of visible) {
    const date = group.head.release;
    if (!releases.has(date)) releases.set(date, []);
    releases.get(date)!.push(group);
  }
  const empty = !visible.length ? (
    <div className="team-empty">
      <Empty
        description={
          loading
            ? zh
              ? '正在读取排期…'
              : 'Loading plans…'
            : failed
              ? zh
                ? '部分排期读取失败，请重试'
                : 'Some plans could not be loaded'
              : !hasProjects && !rows.length
                ? zh
                  ? '请先创建项目，再新建排期或导入禅道需求'
                  : 'Create a project to start planning'
                : rows.length
                  ? zh
                    ? '没有匹配的排期'
                    : 'No matching plans'
                  : zh
                    ? '此范围暂无事项，可新建需求或从禅道导入'
                    : 'No items in this scope. Create a requirement or import from ZenTao'
        }
      />
      {!!rows.length && !loading && !failed && (term || riskOnly) ? (
        <Button
          onClick={() => {
            onQuery('');
            setRiskOnly(false);
          }}
        >
          {zh ? '清除搜索及风险筛选' : 'Clear search and risk filter'}
        </Button>
      ) : null}
    </div>
  ) : null;
  function title(row: Entry) {
    return (
      <button className="team-title" onClick={(e) => row.onOpen(e.currentTarget)} title={caption(row)}>
        <strong>
          {row.priority && <b data-priority={row.priority}>{row.priority.toUpperCase()}</b>}
          {caption(row)}
        </strong>
        <small>
          {[row.project?.name, row.conversations ? (zh ? row.conversations + ' 个会话' : row.conversations + ' chats') : null, row.planning ? (zh ? '禅道 · 编辑计划' : 'ZenTao · Edit plan') : zh ? '编辑排期' : 'Edit schedule']
            .filter(Boolean)
            .join(' · ')}
        </small>
      </button>
    );
  }
  function track(item: Entry, label: string, release?: string) {
    const dates = item.schedule;
    const offset = release ? taskScheduleDay(release) : null;
    return (
      <div className="team-track" data-role={item.role} data-conflict={conflicts.has(item.id) || undefined}>
        {dates && dates.endDate >= start && dates.startDate <= end ? (
          <ScheduleBar item={item} schedule={dates} language={zh ? 'zh-CN' : 'en-US'} firstDay={first} lastDay={last} selected={selectedId === item.id} label={label} />
        ) : (
          <button className="team-missing" onClick={(e) => (dates ? setAnchor(dates.startDate) : item.onOpen(e.currentTarget))}>
            {dates ? (dates.endDate < start ? '← ' : '') + dayLabel(dates.startDate) + ' – ' + dayLabel(dates.endDate) + (dates.startDate > end ? ' →' : '') : zh ? '待排期' : 'Unscheduled'} · {label}
          </button>
        )}
        {offset !== null && offset >= first && offset <= last && (
          <span className="team-diamond" title={release} style={{ gridColumn: offset - first + 1 }}>
            ◆
          </span>
        )}
      </div>
    );
  }
  function groupRow({ head, lanes, risk }: Group) {
    const folded = closed.has(head.id);
    // 折叠后显示子事项排期的总范围，不将整组拖动误当成修改某个子任务。
    const summaries = [head, ...lanes].flatMap((item) => (item.schedule ? [item.schedule] : []));
    const summary =
      summaries.length > 0
        ? {
            startDate: summaries.reduce((date, range) => (range.startDate < date ? range.startDate : date), summaries[0]!.startDate),
            endDate: summaries.reduce((date, range) => (range.endDate > date ? range.endDate : date), summaries[0]!.endDate),
          }
        : null;
    const shown = folded ? [{ ...head, schedule: summary, onSave: undefined }] : lanes;
    return (
      <div className="team-row" key={head.id} data-selected={selectedId === head.id || lanes.some((l) => l.id === selectedId) || undefined}>
        <div className="team-side">
          <div className="team-name">
            {lanes[0] !== head && (
              <button
                aria-label={caption(head)}
                aria-expanded={!folded}
                onClick={() => {
                  const next = new Set(closed);
                  if (!next.delete(head.id)) next.add(head.id);
                  setClosed(next);
                }}
              >
                {folded ? '›' : '⌄'}
              </button>
            )}
            <div>
              {title(head)}
              {risk && (
                <small className="team-risk" title={risk}>
                  {risk}
                </small>
              )}
            </div>
          </div>
          <span>{head.kind === 'requirement' ? head.owner || '—' : '—'}</span>
          <span title={head.release}>{head.release ? dayLabel(head.release) : '—'}</span>
          <div>
            {shown.map((l) => (
              <button key={l.id} className="team-role" title={(zh ? '编辑计划 · ' : 'Edit plan · ') + caption(l)} onClick={(e) => l.onOpen(e.currentTarget)}>
                {l.role}
                {l.planning ? (zh ? ' · 编辑计划' : ' · Edit plan') : ''}
              </button>
            ))}
          </div>
        </div>
        <div>
          {shown.map((l, i) => (
            <div key={l.id}>{track(l, folded ? (zh ? lanes.length + ' 项' : lanes.length + ' items') : l.owner || l.status, i === 0 ? head.release : undefined)}</div>
          ))}
        </div>
      </div>
    );
  }
  function personRow([name, all]: [string, Entry[]]) {
    const lanes = all.filter((l) => ids.has(l.id));
    if (!lanes.length) return null;
    const totals = loads.get(name) ?? [];
    const over = totals.filter((h) => h > 8).length;
    const busy = days.filter((d) => !d.rest && all.some((l) => !l.complete && l.schedule && l.schedule.startDate <= d.date && l.schedule.endDate >= d.date)).length;
    return (
      <div className="team-row" key={name} data-selected={lanes.some((l) => l.id === selectedId) || undefined}>
        <div className="team-side">
          <div className="team-person">
            <strong>{name}</strong>
            <small>{[...new Set(lanes.map((l) => l.role))].join(' / ')}</small>
          </div>
          <span>{name === unassigned ? '—' : busy + ' / ' + days.filter((d) => !d.rest).length}</span>
          <span className={over ? 'team-risk' : ''}>{over ? (zh ? over + ' 天超限' : over + ' over') : totals.some(Boolean) ? totals.reduce((a, b) => a + b, 0) + ' h' : '—'}</span>
          <div>
            {lanes.map((l) => (
              <button key={l.id} className="team-role" title={(zh ? '编辑计划 · ' : 'Edit plan · ') + caption(l)} onClick={(e) => l.onOpen(e.currentTarget)}>
                {l.role}
                {l.planning ? (zh ? ' · 编辑计划' : ' · Edit plan') : ''}
              </button>
            ))}
          </div>
        </div>
        <div>
          {lanes.map((l) => (
            <div key={l.id}>{track(l, caption(l))}</div>
          ))}
        </div>
      </div>
    );
  }
  return (
    <section className="team-plan" aria-label={modes[mode][zh ? 0 : 1]}>
      <div className="team-controls">
        <div className="team-step">
          <button aria-label={zh ? '上周' : 'Previous week'} onClick={() => setAnchor(taskScheduleDate(first - 7))}>
            ‹
          </button>
          <span>
            {mode === 2 && (zh ? '风险周期 ' : 'Risk period ')}
            {start.replaceAll('-', '/')} – {start.slice(0, 4) === end.slice(0, 4) ? dayLabel(end) : end.replaceAll('-', '/')}
          </span>
          <button aria-label={zh ? '下周' : 'Next week'} onClick={() => setAnchor(taskScheduleDate(first + 7))}>
            ›
          </button>
        </div>
        <Button onClick={() => setAnchor(today)}>{zh ? '今天' : 'Today'}</Button>
        <label className="team-date-jump">
          <span>{zh ? '跳转' : 'Jump to'}</span>
          <input
            type="date"
            aria-label={zh ? '定位团队排期日期' : 'Jump to team schedule date'}
            value={anchor}
            onChange={(event) => {
              if (taskScheduleDay(event.target.value) !== null) setAnchor(event.target.value);
            }}
          />
        </label>
        <Input style={{ width: 195, marginInlineStart: 'auto' }} allowClear placeholder={zh ? '搜索需求、人员或岗位' : 'Search team or item'} value={query} onChange={(e) => onQuery(e.target.value)} />
        <Button type={filters ? 'primary' : 'default'} onClick={onFilters}>
          {zh ? '筛选' : 'Filters'}
        </Button>
        <label>
          {zh ? '仅看风险' : 'Risks only'} <Switch checked={riskOnly} onChange={setRiskOnly} />
        </label>
      </div>
      {toolbar}
      {hiddenHours > 0 ? (
        <small role="status" className="team-ignored-load-note">
          {zh ? '已忽略事项的计划负荷仍计入：' : 'Ignored item workload remains counted: '}
          {Number(hiddenHours.toFixed(2))} h
        </small>
      ) : null}
      <div className="team-scroll" key={mode}>
        {mode === 2 ? (
          <div className="team-release">
            <div className="team-release-line team-head">
              <span>{zh ? '需求与项目' : 'Requirement'}</span>
              <span>{zh ? '产品负责人' : 'Owner'}</span>
              <span>{zh ? '进度' : 'Progress'}</span>
              <span>{zh ? '交付跟进' : 'Delivery'}</span>
            </div>
            {empty}
            {[...releases]
              .sort(([a], [b]) => (a || '~').localeCompare(b || '~'))
              .map(([date, list]) => (
                <section key={date}>
                  <h3>
                    {date || (zh ? '上线日待定' : 'Unscheduled release')} · {list.length}
                  </h3>
                  {list.map(({ head, lanes, risk }) => (
                    <div className="team-release-line" key={head.id} data-selected={selectedId === head.id || lanes.some((l) => l.id === selectedId) || undefined}>
                      {title(head)}
                      <span>{head.kind === 'requirement' ? head.owner || '—' : '—'}</span>
                      <span>
                        {lanes.filter((l) => l.complete).length} / {lanes.length}
                      </span>
                      <button className={risk ? 'team-risk' : ''} onClick={(e) => head.onOpen(e.currentTarget)}>
                        {risk || head.status} ›
                      </button>
                    </div>
                  ))}
                </section>
              ))}
          </div>
        ) : (
          <div className="team-sheet" style={{ '--count': days.length } as CSSProperties}>
            <div className="team-columns">
              {days.map((d) => (
                <div className="plan-calendar-column" key={d.date} data-rest={d.rest || undefined} data-today={d.date === today || undefined} />
              ))}
            </div>
            <div className="team-row team-head">
              <div className="team-side">
                {(mode === 0 ? (zh ? ['需求与项目', '产品负责人', '计划上线', '岗位'] : ['Requirement', 'Owner', 'Release', 'Role']) : zh ? ['人员', '占用天数', '已排工时', '岗位'] : ['Member', 'Days', 'Hours', 'Role']).map((v) => (
                  <span key={v}>{v}</span>
                ))}
              </div>
              <div className="team-days">
                {days.map((d) => (
                  <span className="plan-calendar-head" key={d.date} data-rest={d.rest || undefined} data-today={d.date === today || undefined}>
                    <PlanDayLabel day={d} zh={zh} />
                  </span>
                ))}
              </div>
            </div>
            {empty}
            {mode === 0 ? visible.map(groupRow) : [...people].map(personRow)}
          </div>
        )}
      </div>
      <footer>
        {mode === 0
          ? zh
            ? '◆ 计划上线　 后端 · 前端 · 测试 · 验收　　点击岗位编辑排期，拖动时间条调整日期'
            : '◆ Release · Select a role to edit dates or drag a local bar'
          : mode === 1
            ? zh
              ? '按可见项目范围统计未完成工作 · 每工作日超过 8 h 标记超限 · 未填工时不计入小时数'
              : 'Open work · Over 8 h per working day flagged · Missing hours excluded'
            : zh
              ? '进度按已完成事项 / 总事项计算；负荷超限按上方风险周期判断'
              : 'Progress shows completed / total items; workload risk follows the selected risk period'}
      </footer>
    </section>
  );
}
