import { useState, type ReactNode, type CSSProperties } from 'react';
import { Button, Input, Empty, Switch } from '@skylight-f/tl-design';
import { CalendarBlankIcon } from '@phosphor-icons/react/dist/csr/CalendarBlank';
import { UsersIcon } from '@phosphor-icons/react/dist/csr/Users';
import { FlagIcon } from '@phosphor-icons/react/dist/csr/Flag';
import { taskScheduleDate, taskScheduleDay } from '@astra/shared';
import { queryChineseHoliday } from '../features/schedule/chineseHolidays.js';
import { planDays, planPeriod, type PlanItem } from './taskPlanModel.js';
import { ScheduleBar, type PlanTimelineItem } from './TaskPlanTimeline.js';
import './team-plan.css';

export type TeamRow = PlanTimelineItem & { tags?: string[]; priority?: string; conversations?: number };
const fields = { owner: ['负责人', 'Owner'], role: ['岗位', 'Role'], hours: ['每日工时', 'Hours/day'], release: ['计划上线', 'Release'], risk: ['风险说明', 'Risk note'] } as const;
type Field = keyof typeof fields;
const keys = Object.keys(fields) as Field[];
const prefix = (key: Field) => '排期·' + fields[key][0] + '=';
function metadata(tags: string[] = []) {
  const get = (key: Field) => tags.find((tag) => tag.startsWith(prefix(key)))?.slice(prefix(key).length) ?? '';
  return { owner: get('owner'), role: get('role'), hours: get('hours'), release: get('release'), risk: get('risk') };
}

export function TeamFields({ item, zh, busy, onSave }: { item: PlanItem; zh: boolean; busy: boolean; onSave(tags: string[]): Promise<boolean> }) {
  const tags = item.task.tags ?? [];
  const [values, setValues] = useState(() => metadata(tags));
  const active = keys.filter((key) => (item.kind === 'requirement' ? key !== 'hours' && key !== 'role' : key !== 'release'));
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
            value={values[key]}
            placeholder={key === 'role' ? (zh ? '后端、前端、测试、验收…' : 'Role') : undefined}
            onChange={(e) => setValues({ ...values, [key]: e.target.value })}
          />
        </label>
      ))}
      <Button htmlType="submit" disabled={busy || !active.some((key) => values[key] !== metadata(tags)[key])}>
        {zh ? '保存排期信息' : 'Save plan details'}
      </Button>
    </form>
  );
}

function describe(row: TeamRow, zh: boolean) {
  const info = metadata(row.tags);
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
function dayInfo(day: ReturnType<typeof planDays>[number]) {
  const mark = queryChineseHoliday(new Date(day.date + 'T12:00:00'));
  return { ...day, mark: mark.text, rest: mark.kind === 'rest' || mark.kind === 'festival' || (day.weekend && mark.kind !== 'work') };
}
const modes = [
  ['需求排期总表', '需求排期', 'Requirements', CalendarBlankIcon],
  ['人员排期', '人员负荷', 'Workload', UsersIcon],
  ['上线计划', '上线跟进', 'Releases', FlagIcon],
] as const;
function caption(row: Entry) {
  return [row.code, row.title].filter(Boolean).join(' ');
}
function dayLabel(date: string) {
  return date.slice(5).replace('-', '/');
}
interface Props {
  toolbar: ReactNode;
  hasProjects: boolean;
  rows: TeamRow[];
  today: string;
  zh: boolean;
  selectedId: string | null;
  query: string;
  onQuery(q: string): void;
  filters: boolean;
  onFilters(): void;
}
export function TeamPlan({ toolbar, hasProjects, rows, today, zh, selectedId, query, onQuery, filters, onFilters }: Props) {
  const [mode, setMode] = useState(0);
  const [riskOnly, setRiskOnly] = useState(false);
  const [closed, setClosed] = useState(new Set<string>());
  const [anchor, setAnchor] = useState(today);
  const first = planPeriod(anchor, 'week').first;
  const days = planDays(first, 14).map(dayInfo);
  const last = first + days.length - 1;
  const start = days[0].date,
    end = days[days.length - 1].date;
  const entries = rows.map((row) => describe(row, zh));
  const groups = groupsFor(entries, today, zh);
  const people = new Map<string, Entry[]>();
  const unassigned = zh ? '待分配' : 'Unassigned';
  const loads = new Map<string, number[]>();
  const conflicts = new Set<string>();
  for (const { lanes } of groups)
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
        description={!hasProjects && !rows.length ? (zh ? '请先创建项目，再新建排期或导入禅道需求' : 'Create a project to start planning') : zh ? (rows.length ? '没有匹配的排期' : '暂无事项，可新建需求或从禅道导入') : 'No matching plans'}
      />
    </div>
  ) : null;
  function title(row: Entry) {
    return (
      <button className="team-title" onClick={(e) => row.onOpen(e.currentTarget)} title={caption(row)}>
        <strong>
          {row.priority && <b data-priority={row.priority}>{row.priority.toUpperCase()}</b>}
          {caption(row)}
        </strong>
        <small>{[row.project?.name, row.conversations ? (zh ? row.conversations + ' 个会话' : row.conversations + ' chats') : null, row.sourceUrl ? '↗ ZenTao' : null].filter(Boolean).join(' · ')}</small>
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
    const shown = folded ? [head] : lanes;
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
              <button key={l.id} className="team-role" title={caption(l)} onClick={(e) => l.onOpen(e.currentTarget)}>
                {l.role}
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
              <button key={l.id} className="team-role" onClick={(e) => l.onOpen(e.currentTarget)}>
                {l.role}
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
    <section className="team-plan">
      <div className="team-top">
        <h2>{modes[mode][zh ? 0 : 2]}</h2>
        <div className="team-modes">
          {modes.map(([, cn, en, Icon], i) => (
            <button key={en} aria-pressed={mode === i} onClick={() => setMode(i)}>
              <Icon size={16} />
              {zh ? cn : en}
            </button>
          ))}
        </div>
      </div>
      <div className="team-controls">
        {mode !== 2 && (
          <>
            <div className="team-step">
              <button aria-label={zh ? '上周' : 'Previous week'} onClick={() => setAnchor(taskScheduleDate(first - 7))}>
                ‹
              </button>
              <span>
                {start.replaceAll('-', '/')} – {start.slice(0, 4) === end.slice(0, 4) ? dayLabel(end) : end.replaceAll('-', '/')}
              </span>
              <button aria-label={zh ? '下周' : 'Next week'} onClick={() => setAnchor(taskScheduleDate(first + 7))}>
                ›
              </button>
            </div>
            <Button onClick={() => setAnchor(today)}>{zh ? '今天' : 'Today'}</Button>
          </>
        )}
        <Input style={{ width: 195, marginInlineStart: 'auto' }} allowClear placeholder={zh ? '搜索需求、人员或岗位' : 'Search team or item'} value={query} onChange={(e) => onQuery(e.target.value)} />
        <Button type={filters ? 'primary' : 'default'} onClick={onFilters}>
          {zh ? '筛选' : 'Filters'}
        </Button>
        <label>
          {zh ? '仅看风险' : 'Risks only'} <Switch checked={riskOnly} onChange={setRiskOnly} />
        </label>
      </div>
      {toolbar}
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
                <div key={d.date} data-rest={d.rest || undefined} data-today={d.date === today || undefined} />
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
                  <span key={d.date} data-rest={d.rest || undefined} data-today={d.date === today || undefined}>
                    {dayLabel(d.date)}
                    <small>{zh && d.mark ? d.mark : new Date(d.date + 'T12:00:00').toLocaleDateString(zh ? 'zh-CN' : 'en-US', { weekday: 'short' })}</small>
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
              ? '进度按已完成事项 / 总事项计算'
              : 'Progress shows completed / total items'}
      </footer>
    </section>
  );
}
