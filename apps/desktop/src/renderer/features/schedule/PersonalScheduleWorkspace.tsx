import { WorkspaceHeaderTabs, useWorkspaceTab } from '../../features/workspace/WorkspaceHeaderTabs.js';
import { useOpenWorkspaceWebLink } from '../workspace/WorkspaceBrowser.js';
import { ClockIcon } from '@phosphor-icons/react/dist/csr/Clock';
import { UserIcon } from '@phosphor-icons/react/dist/csr/User';
import { CaretDownIcon } from '@phosphor-icons/react/dist/csr/CaretDown';
import { CheckCircleIcon } from '@phosphor-icons/react/dist/csr/CheckCircle';
import { MinusCircleIcon } from '@phosphor-icons/react/dist/csr/MinusCircle';
import { QuestionIcon } from '@phosphor-icons/react/dist/csr/Question';
import { DotsThreeCircleIcon } from '@phosphor-icons/react/dist/csr/DotsThreeCircle';
import { VideoCameraIcon } from '@phosphor-icons/react/dist/csr/VideoCamera';
import { CopyIcon } from '@phosphor-icons/react/dist/csr/Copy';
import { MonitorIcon } from '@phosphor-icons/react/dist/csr/Monitor';
import { MapPinIcon } from '@phosphor-icons/react/dist/csr/MapPin';
import { MicrophoneIcon } from '@phosphor-icons/react/dist/csr/Microphone';
import { ArrowClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
import { CalendarBlankIcon } from '@phosphor-icons/react/dist/csr/CalendarBlank';
import { CaretLeftIcon } from '@phosphor-icons/react/dist/csr/CaretLeft';
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { ColumnsIcon } from '@phosphor-icons/react/dist/csr/Columns';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';
import {
  personalScheduleStages,
  temporaryWorkspaceId,
  type ScheduleMinutes,
  type PersonalScheduleAccount,
  type PersonalScheduleEvent,
  type PersonalScheduleResponse,
  type PersonalScheduleResponseStatus,
  type PersonalScheduleSnapshot,
  type PersonalScheduleStage,
  type TaskManagementStatusRoles,
} from '@astra/shared';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { buildPlanItems, formatPlanRange } from '../../task/taskPlanModel.js';
import { resolveTaskManagementStatus } from '../../task/taskWorkspaceModel.js';
import { usePlanTasks } from '../../task/usePlanTasks.js';
import { Button } from '../../ui/Button.js';
import { DwsCliSetup } from '../../settings/DwsCliSetup.js';
import { DwsCliAuth } from '../../settings/DwsCliAuth.js';
import { ConfirmPopconfirm } from '../../ui/ConfirmPopconfirm.js';
import { FormDialog } from '../../ui/FormDialog.js';
import { PopoverSurface } from '../../ui/MotionPresence.js';
import type { TaskRecord } from '../tasks/taskContracts.js';
import type { PersonalScheduleApiClient } from './personalScheduleApiClient.js';
import { queryChineseHoliday } from './chineseHolidays.js';
import './personalSchedule.css';

type ScheduleView = 'board' | 'calendar';
type ScheduleSelection = { kind: 'event'; eventId: string; day?: string } | { kind: 'plan'; taskId: string; day: string };
type ScheduleBoardColumn = PersonalScheduleStage | 'cancelled' | 'missing';

const lunarDateFormat = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { month: 'long', day: 'numeric', timeZone: 'UTC' });
const lunarDays = [
  '初一',
  '初二',
  '初三',
  '初四',
  '初五',
  '初六',
  '初七',
  '初八',
  '初九',
  '初十',
  '十一',
  '十二',
  '十三',
  '十四',
  '十五',
  '十六',
  '十七',
  '十八',
  '十九',
  '二十',
  '廿一',
  '廿二',
  '廿三',
  '廿四',
  '廿五',
  '廿六',
  '廿七',
  '廿八',
  '廿九',
  '三十',
];

function lunarDayLabel(date: Date): string | undefined {
  // 将格子的公历日期按 UTC 传入，避免本地时区改变农历标注。
  const parts = lunarDateFormat.formatToParts(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = Number(parts.find(({ type }) => type === 'day')?.value);
  if (day !== 1) return lunarDays[day - 1];
  const month = parts.find(({ type }) => type === 'month')?.value;
  return month?.replace('十一月', '冬月');
}

function monthStart(date: Date, offset = 0): Date {
  return new Date(date.getFullYear(), date.getMonth() + offset, 1);
}

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function eventDay(value: string): string {
  return value.length === 10 ? value : dayKey(new Date(value));
}

function eventsInRange(events: PersonalScheduleEvent[], from: Date, until: Date): PersonalScheduleEvent[] {
  const first = dayKey(from);
  const next = dayKey(until);
  return events.filter((event) => {
    const localEnd = event.end.length === 10 ? null : new Date(event.end);
    const endsAtMidnight = !localEnd || (localEnd.getHours() === 0 && localEnd.getMinutes() === 0 && localEnd.getSeconds() === 0 && localEnd.getMilliseconds() === 0);
    const endDay = eventDay(event.end);
    return eventDay(event.start) < next && (endDay > first || (endDay === first && !endsAtMidnight));
  });
}

function clockFormat(language: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(language, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}

function shortDateFormat(language: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric' });
}

function eventTime(event: PersonalScheduleEvent, language: string): string {
  if (event.allDay) return language === 'zh-CN' ? '全天' : 'All day';
  return clockFormat(language).format(new Date(event.start));
}

function MeetingDetails({ event, profile, client, zh, labels }: { event: PersonalScheduleEvent; profile?: string; client: PersonalScheduleApiClient | null; zh: boolean; labels: Record<PersonalScheduleResponseStatus, string> }) {
  const openWebLink = useOpenWorkspaceWebLink();
  const [minutes, setMinutes] = useState<ScheduleMinutes | 'loading' | 'error' | null>(null);
  const [feedback, setFeedback] = useState('');
  const people = event.attendees ?? [];
  // 日历列表不带人员 ID，只有姓名唯一时才标记名单中的组织人。
  const hosts = people.filter((person) => event.organizer && person.name === event.organizer);
  const host = hosts.length === 1 ? hosts[0] : undefined;
  const ordered = host ? [host, ...people.filter((person) => person !== host)] : people;
  const status = (person: (typeof people)[number]) => (person.self ? (event.selfResponseStatus ?? person.response) : person.response);
  const accepted = people.filter((person) => status(person) === 'accepted').length;
  const available = event.sourceStatus === 'available';
  const code = event.meetingCode;
  const url = event.meetingUrl;
  const failed = zh ? '打开失败，请检查钉钉客户端或浏览器' : 'Could not open DingTalk or browser';
  async function search() {
    if (!client || !profile) return;
    setMinutes('loading');
    try {
      setMinutes(await client.searchScheduleMinutes(profile, event.id));
    } catch {
      setMinutes('error');
    }
  }
  return (
    <div className="schedule-meeting">
      {event.organizer && !people.length && (
        <div className="schedule-info">
          <UserIcon />
          {zh ? '组织人' : 'Organizer'} · {event.organizer}
        </div>
      )}
      {people.length > 0 && (
        <details>
          <summary>
            <span className="schedule-info">
              <UserIcon />
              <span>
                {event.organizer && <strong>{event.organizer} </strong>}
                {host ? (zh ? `邀请 ${people.length} 人` : `invited ${people.length}`) : zh ? `参会人 ${people.length} 人` : `${people.length} attendees`}
                {zh ? `，${accepted} 人已接受` : ` · ${accepted} accepted`}
              </span>
              <small>{zh ? '查看全部' : 'View all'}</small>
              <CaretDownIcon />
            </span>
            <span className="schedule-people-preview">
              {ordered.slice(0, 5).map((person, index) => {
                const response = status(person);
                return (
                  <span key={index} title={[person.name, response && labels[response]].filter(Boolean).join(' · ')}>
                    <b data-response={response}>
                      {person === host && <span className="schedule-host-badge">{zh ? '组织人' : 'Host'}</span>}
                      {Array.from(person.name)[0] || '?'}
                      {response === 'accepted' && <CheckCircleIcon weight="fill" />}
                      {response === 'tentative' && <QuestionIcon weight="fill" />}
                      {response === 'declined' && <MinusCircleIcon weight="fill" />}
                    </b>
                    <span>{person.name || '?'}</span>
                    {person !== host && person.optional && <small>{zh ? '可选' : 'Optional'}</small>}
                  </span>
                );
              })}
              {people.length > 5 && (
                <span>
                  <b>+{people.length - 5}</b>
                </span>
              )}
            </span>
          </summary>
          <ul>
            {ordered.map((person, index) => {
              const response = status(person);
              return (
                <li key={index}>
                  <b aria-hidden="true">{Array.from(person.name)[0] || '?'}</b>
                  <strong>
                    {person.name || (zh ? '未提供姓名' : 'Unnamed')}
                    {person.self && (zh ? '（我）' : ' (me)')}
                  </strong>
                  <span>{person === host ? (zh ? '组织人' : 'Organizer') : person.optional ? (zh ? '可选' : 'Optional') : ''}</span>
                  <span data-response={response}>{response ? labels[response] : zh ? '未知' : 'Unknown'}</span>
                </li>
              );
            })}
          </ul>
        </details>
      )}
      {event.isMeeting && available && profile && client && !event.allDay && event.title && (
        <>
          <div className="schedule-info">
            <MicrophoneIcon />
            <span>{zh ? 'AI 听记' : 'AI minutes'}</span>
            <Button unstyled disabled={minutes === 'loading'} onClick={search}>
              {minutes === 'loading' ? (zh ? '查询中…' : 'Searching…') : zh ? '查找相关听记' : 'Find minutes'}
              <CaretRightIcon />
            </Button>
          </div>
          {minutes === 'error' && <span role="alert">{zh ? '听记查询失败，请重试' : 'Search failed. Try again.'}</span>}
          {minutes && typeof minutes === 'object' && (
            <>
              <span>
                {minutes.items.length ? (zh ? '同名且时间重叠的候选听记' : 'Matching title and time') : zh ? '未找到同名且时间重叠的听记' : 'No matching title and time'}
                {!minutes.complete && (zh ? '（仅部分结果）' : ' (partial results)')}
              </span>
              {minutes.items.map((item) => (
                <Button
                  key={item.url}
                  size="compact"
                  onClick={async () => {
                    const opened = await openWebLink(item.url).catch(() => false);
                    setFeedback(opened ? '' : failed);
                  }}
                >
                  {new Date(item.start).toLocaleTimeString()} · {item.title}
                </Button>
              ))}
            </>
          )}
        </>
      )}
      {event.location && (
        <div className="schedule-info">
          <MapPinIcon />
          <span>{event.location}</span>
        </div>
      )}
      {!!event.rooms?.length && (
        <div className="schedule-info">
          <MonitorIcon aria-label={zh ? '会议室' : 'Rooms'} />
          <span>{event.rooms.join('、')}</span>
        </div>
      )}
      {(code || url) && (
        <div>
          <div className="schedule-info">
            <VideoCameraIcon />
            <span>{zh ? '钉钉视频会议' : 'DingTalk meeting'}</span>
            {available && url && (
              <Button
                unstyled
                className="schedule-join"
                onClick={async () => {
                  const opened = await window.astra?.joinScheduleMeeting?.(url).catch(() => false);
                  setFeedback(opened ? '' : failed);
                }}
              >
                {zh ? '加入会议' : 'Join'}
                <CaretRightIcon />
              </Button>
            )}
          </div>
          {code && (
            <div className="schedule-code">
              {zh ? '会议号' : 'Meeting ID'} {code}
              <Button
                unstyled
                aria-label={zh ? '复制会议号' : 'Copy meeting ID'}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(code.replace(/\s/gu, ''));
                    setFeedback(zh ? '会议号已复制' : 'Meeting code copied');
                  } catch {
                    setFeedback(zh ? '复制失败' : 'Copy failed');
                  }
                }}
              >
                <CopyIcon />
              </Button>
            </div>
          )}
        </div>
      )}
      {feedback && <span role="status">{feedback}</span>}
    </div>
  );
}

/** 详情统一展示本地化日期与时间范围，避免斜杠格式或原始 ISO 日期混入。 */
function eventRangeLabel(event: PersonalScheduleEvent, language: string): string {
  if (event.allDay) return `${shortDateFormat(language).format(new Date(`${eventDay(event.start)}T00:00:00`))} · ${language === 'zh-CN' ? '全天' : 'All day'}`;
  const start = new Date(event.start);
  const end = new Date(event.end);
  const startDate = shortDateFormat(language).format(start);
  const endDate = shortDateFormat(language).format(end);
  const startTime = clockFormat(language).format(start);
  const endTime = clockFormat(language).format(end);
  const format = new Intl.DateTimeFormat(language, { weekday: 'short', timeZoneName: 'shortOffset' });
  const part = (date: Date, type: string) => format.formatToParts(date).find((entry) => entry.type === type)?.value;
  const zone = part(start, 'timeZoneName');
  const endZone = part(end, 'timeZoneName');
  if (startDate === endDate && zone === endZone) return `${startDate} ${part(start, 'weekday')} ${startTime}–${endTime} (${zone})`;
  return `${startDate} ${startTime} (${zone}) – ${endDate} ${endTime} (${endZone})`;
}

function errorLabel(error: PersonalScheduleSnapshot['error'], zh: boolean): string {
  switch (error) {
    case 'cli_missing':
      return zh ? '未找到钉钉 DWS CLI。请先安装 DWS CLI。' : 'DingTalk DWS CLI is missing. Install it first.';
    case 'profiles_unavailable':
      return zh ? '无法读取钉钉账号。请检查 DWS 登录后重试。' : 'DingTalk accounts could not be loaded. Check your DWS sign-in and try again.';
    case 'calendar_unavailable':
      return zh ? '主日历同步失败。请检查钉钉授权或网络。' : 'The primary calendar could not sync. Check DingTalk access and your connection.';
    case 'stream_unavailable':
      return zh ? '自动同步已断开。请点「立即同步」重连。' : 'Automatic sync is disconnected. Select Sync now to reconnect.';
    default:
      return '';
  }
}

export function PersonalScheduleWorkspace(props: {
  client: PersonalScheduleApiClient | null;
  language: 'zh-CN' | 'en-US';
  projects: readonly { id: string; name: string }[];
  statusRoles: TaskManagementStatusRoles;
  knownTasks: readonly TaskRecord[];
  loadProjectTasks?: (projectId: string) => Promise<TaskRecord[]>;
  onOpenPlan(task: TaskRecord): void;
  onCreateTask(event: PersonalScheduleEvent): void;
  onCreateScheduleTask?: () => void;
}) {
  const { client, language } = props;
  const zh = language === 'zh-CN';
  const [view, setView] = useWorkspaceTab<ScheduleView>('schedule', 'calendar');
  const [month, setMonth] = useState(() => monthStart(new Date()));
  const [snapshot, setSnapshot] = useState<PersonalScheduleSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [selection, setSelection] = useState<ScheduleSelection | null>(null);
  const detailId = useId();
  const moreId = useId();
  const responseId = useId();
  const detailAnchor = `--schedule-event-${detailId.replace(/[^\w-]/gu, '')}`;
  const detailPopover = useRef<HTMLDivElement>(null);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [accounts, setAccounts] = useState<PersonalScheduleAccount[]>([]);
  const [selectedProfile, setSelectedProfile] = useState('');
  const [sourceError, setSourceError] = useState<PersonalScheduleSnapshot['error']>(null);
  const [showAuth, setShowAuth] = useState(false);
  const [autoAuth, setAutoAuth] = useState(false);
  const [showPlans, setShowPlans] = useState(true);
  const [showInactive, setShowInactive] = useState(true);
  const requestVersion = useRef(0);
  const busyRef = useRef(false);
  const labelTitle = zh ? '日程' : 'Schedule';
  const connectionLabel = zh ? '连接钉钉' : 'Connect DingTalk';
  const labels: Record<PersonalScheduleStage, string> = zh ? { todo: '待跟进', doing: '跟进中', done: '已完成' } : { todo: 'To follow up', doing: 'In progress', done: 'Done' };
  const cancelledLabel = zh ? '钉钉已取消' : 'Cancelled in DingTalk';
  const missingLabel = zh ? '未出现在最新日历中' : 'Absent from the latest calendar';
  const columnLabels: Record<ScheduleBoardColumn, string> = {
    ...labels,
    cancelled: zh ? '已取消' : 'Cancelled',
    missing: zh ? '已移出日历' : 'Removed from calendar',
  };
  const responseLabels: Record<PersonalScheduleResponseStatus, string> = zh
    ? { needsAction: '待回应', accepted: '已接受', tentative: '已暂定', declined: '已拒绝' }
    : { needsAction: 'Awaiting response', accepted: 'Accepted', tentative: 'Tentative', declined: 'Declined' };
  const today = new Date();
  const todayKey = dayKey(today);
  const monthLabel = new Intl.DateTimeFormat(language, { year: 'numeric', month: 'long' }).format(month);
  const leadingDays = (month.getDay() + 6) % 7;
  const lastDay = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const gridDays = Math.ceil((leadingDays + lastDay) / 7) * 7;
  const gridStart = new Date(month.getFullYear(), month.getMonth(), 1 - leadingDays);
  const gridEnd = new Date(month.getFullYear(), month.getMonth(), 1 - leadingDays + gridDays);
  const visibleEvents = eventsInRange(snapshot?.events ?? [], view === 'calendar' ? gridStart : month, view === 'calendar' ? gridEnd : monthStart(month, 1)).filter((event) => showInactive || event.sourceStatus === 'available');
  const selected = selection?.kind === 'event' ? visibleEvents.find((event) => event.id === selection.eventId) : undefined;
  const eventTitle = (event: PersonalScheduleEvent) => event.title || (zh ? '无标题日程' : 'Untitled event');
  const dateFormat = shortDateFormat(language);
  const eventStatus = (event: PersonalScheduleEvent) => (event.sourceStatus === 'cancelled' ? cancelledLabel : missingLabel);
  const firstDisplayMonth = snapshot?.range ? monthStart(new Date(snapshot.range.start)) : monthStart(today);
  const endDisplayMonth = snapshot?.range ? monthStart(new Date(snapshot.range.end)) : monthStart(today, 1);
  const syncRangeLabel = snapshot?.range
    ? `${new Intl.DateTimeFormat(language, { year: 'numeric', month: 'long' }).format(firstDisplayMonth)} – ${new Intl.DateTimeFormat(language, { year: 'numeric', month: 'long' }).format(monthStart(endDisplayMonth, -1))}`
    : '';
  const projectNames = useMemo(() => new Map(props.projects.filter((project) => project.id !== temporaryWorkspaceId).map((project) => [project.id, project.name])), [props.projects]);
  const planProjectIds = view === 'calendar' && showPlans ? Array.from(projectNames.keys()).sort().join('\n') : '';
  const planTasks = usePlanTasks(planProjectIds, props.loadProjectTasks, props.knownTasks);
  const { completedStatusId, cancelledStatusId } = props.statusRoles;
  const scheduledPlans = useMemo(
    () =>
      buildPlanItems(planTasks.tasks).flatMap(({ task, schedule }) => {
        if (!schedule) return [];
        const status = resolveTaskManagementStatus(task);
        const state = status === cancelledStatusId ? 'cancelled' : status === completedStatusId ? 'done' : undefined;
        return [{ task, schedule, state }];
      }),
    [planTasks.tasks, completedStatusId, cancelledStatusId],
  );
  const selectedPlan = selection?.kind === 'plan' && showPlans ? scheduledPlans.find(({ task }) => task.id === selection.taskId) : undefined;
  const planLabel = zh ? '计划排期' : 'Planned work';
  const detailTitle = selectedPlan ? (zh ? '计划详情' : 'Plan details') : zh ? '日程详情' : 'Event details';
  const outsideDingTalkRange = Boolean(snapshot?.range && (month < firstDisplayMonth || month >= endDisplayMonth));
  // 已连接且账号未变时无需重新同步，连接异常时保留原账号的重试入口。
  const sameProfile = snapshot?.account?.profile === selectedProfile;
  const canConnect = Boolean(client && selectedProfile && !(sameProfile && (snapshot?.connected || snapshot?.syncing)));
  const connectionState = snapshot?.syncing ? 'syncing' : snapshot?.connected ? 'connected' : snapshot?.error ? 'error' : 'idle';
  const connectionText = snapshot?.syncing
    ? zh
      ? '同步中…'
      : 'Syncing…'
    : snapshot?.connected
      ? zh
        ? '自动同步已连接'
        : 'Automatic sync connected'
      : snapshot?.error
        ? zh
          ? '自动同步异常'
          : 'Automatic sync error'
        : zh
          ? '自动同步等待中'
          : 'Waiting for automatic sync';

  useEffect(() => {
    if (!selected && !selectedPlan && detailPopover.current?.matches(':popover-open')) detailPopover.current.hidePopover();
  }, [selected, selectedPlan]);

  useEffect(() => {
    if (!client) return;
    let active = true;
    const load = async () => {
      if (busyRef.current) return;
      const version = requestVersion.current;
      try {
        const current = await client.loadPersonalSchedule();
        if (active && requestVersion.current === version) {
          setSnapshot(current);
          setFailure('');
        }
      } catch {
        if (active && requestVersion.current === version) setFailure((previous) => previous || (zh ? '无法读取日程工作区。' : 'Could not load the schedule.'));
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 8000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [client, zh]);

  async function run(action: () => Promise<void>): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = true;
    requestVersion.current += 1;
    setBusy(true);
    setFailure('');
    try {
      await action();
    } catch {
      setFailure(zh ? '操作失败，请重试。' : 'The operation failed. Please try again.');
    } finally {
      setBusy(false);
      busyRef.current = false;
    }
  }

  function closeDetail(): void {
    if (detailPopover.current?.matches(':popover-open')) detailPopover.current.hidePopover();
    setSelection(null);
  }

  function respond(event: PersonalScheduleEvent, response: PersonalScheduleResponse): void {
    const profile = snapshot?.account?.profile;
    if (!client || !profile) return;
    void run(async () => setSnapshot(await client.respondPersonalScheduleEvent(profile, event.id, response)));
  }

  function loadAccounts(autoStartAuth = false): void {
    if (!client) return;
    setAutoAuth(autoStartAuth);
    void run(async () => {
      const result = await client.loadPersonalScheduleAccounts();
      setAccounts(result.accounts);
      setSourceError(result.error);
      setShowAuth(result.error === 'profiles_unavailable' || (result.error === null && result.accounts.length === 0));
      setSelectedProfile(result.accounts.find(({ profile }) => profile === snapshot?.account?.profile)?.profile ?? (result.accounts.length === 1 ? result.accounts[0].profile : ''));
      if (result.error === null && snapshot?.error === 'cli_missing') setSnapshot(await client.refreshPersonalSchedule());
    });
  }

  function closeSourceDialog(): void {
    setSourceOpen(false);
    setShowAuth(false);
    setSourceError(null);
    setAutoAuth(false);
  }

  function selectMonth(next: Date): void {
    closeDetail();
    setMonth(next);
  }

  function selectView(next: ScheduleView): void {
    if (next === view) return;
    closeDetail();
    setView(next);
  }

  function eventButton(event: PersonalScheduleEvent, day?: string): ReactNode {
    const date = new Date(`${eventDay(event.start)}T00:00:00`);
    const time = eventTime(event, language);
    const compact = day !== undefined;
    const state = event.sourceStatus === 'available' ? event.stage : event.sourceStatus;
    const statusLabel = event.sourceStatus === 'available' ? labels[event.stage] : eventStatus(event);
    const isSelected = selection?.kind === 'event' && selection.eventId === event.id && selection.day === day;
    return (
      <Button
        key={event.id}
        unstyled
        type="button"
        className={compact ? 'personal-schedule-calendar-event' : 'personal-schedule-card'}
        data-event-status={event.sourceStatus}
        data-all-day={compact && event.allDay ? true : undefined}
        data-calendar-state={compact ? state : undefined}
        aria-pressed={isSelected}
        aria-label={compact ? `${time} · ${eventTitle(event)} · ${statusLabel}` : undefined}
        aria-haspopup="dialog"
        popoverTarget={detailId}
        popoverTargetAction="show"
        style={isSelected ? { anchorName: detailAnchor } : undefined}
        onClick={() => setSelection({ kind: 'event', eventId: event.id, day })}
        title={compact ? `${eventTitle(event)} · ${statusLabel}` : eventTitle(event)}
      >
        {compact ? (
          <>
            <span className="personal-schedule-event-time">{time}</span>
            <strong>{eventTitle(event)}</strong>
          </>
        ) : (
          <>
            <strong>{eventTitle(event)}</strong>
            <span>
              {dateFormat.format(date)} · {time}
            </span>
            {event.sourceStatus === 'available' ? null : <span className="personal-schedule-event-status">{eventStatus(event)}</span>}
          </>
        )}
      </Button>
    );
  }

  const weekNames = Array.from({ length: 7 }, (_, index) => new Intl.DateTimeFormat(language, { weekday: 'short' }).format(new Date(2026, 0, 5 + index)));
  const boardColumns: readonly ScheduleBoardColumn[] = [...personalScheduleStages, 'cancelled', 'missing'];
  const visibleColumns = boardColumns.filter((column) => showInactive || (column !== 'cancelled' && column !== 'missing'));

  const currentResponse = selected?.selfResponseStatus;
  const hasResponded = currentResponse === 'accepted' || currentResponse === 'tentative';
  const responseActions = selected?.isMeeting && selected.sourceStatus === 'available' && (
    <>
      {(['declined', 'tentative', 'accepted'] as const).map((response) => {
        if (response === currentResponse) return null;
        const Icon = response === 'accepted' ? CheckCircleIcon : response === 'declined' ? MinusCircleIcon : QuestionIcon;
        const label = response === 'accepted' ? (zh ? '接受' : 'Accept') : response === 'declined' ? (zh ? '拒绝' : 'Decline') : zh ? '暂定' : 'Tentative';
        return (
          <Button key={response} unstyled disabled={busy} popoverTarget={hasResponded ? responseId : undefined} popoverTargetAction={hasResponded ? 'hide' : undefined} onClick={() => respond(selected, response)}>
            <Icon data-response={response} />
            {label}
          </Button>
        );
      })}
    </>
  );

  const detailContent = selected ? (
    <>
      <div className="schedule-detail-body" key={selected.id}>
        <div className="schedule-info">
          <ClockIcon />
          <strong>{eventRangeLabel(selected, language)}</strong>
        </div>
        <MeetingDetails key={JSON.stringify([snapshot?.account?.profile, selected.id, selected.start, selected.title])} event={selected} profile={snapshot?.account?.profile} client={client} zh={zh} labels={responseLabels} />
        {selected.sourceStatus !== 'available' && <p>{eventStatus(selected)}</p>}
      </div>
      {selected.sourceStatus === 'available' && (
        <footer className="schedule-footer">
          <Button unstyled className="schedule-more" popoverTarget={moreId} aria-haspopup="dialog">
            <DotsThreeCircleIcon />
            {zh ? '更多' : 'More'}
          </Button>
          <PopoverSurface id={moreId} popover="auto" role="dialog" aria-label={zh ? '更多操作' : 'More actions'} className="schedule-more-panel">
            <label>
              <span>{zh ? '看板状态' : 'Board status'}</span>
              <select
                disabled={busy}
                value={selected.stage}
                onChange={(event) => {
                  const stage = event.currentTarget.value as PersonalScheduleStage;
                  const profile = snapshot?.account?.profile;
                  if (client && profile) void run(async () => setSnapshot(await client.updatePersonalScheduleStage(profile, selected.id, stage)));
                }}
              >
                {personalScheduleStages.map((stage) => (
                  <option key={stage} value={stage}>
                    {labels[stage]}
                  </option>
                ))}
              </select>
            </label>
            <Button
              disabled={projectNames.size === 0}
              title={projectNames.size === 0 ? (zh ? '请先创建代码项目后再转为任务' : 'Create a code project before turning this into a task') : undefined}
              onClick={() => {
                closeDetail();
                props.onCreateTask(selected);
              }}
            >
              {zh ? '转为任务' : 'Create task'}
            </Button>
            {projectNames.size === 0 ? <p className="personal-schedule-hint">{zh ? '当前没有可用的代码项目，暂时无法转为任务。' : 'No code project is available, so a task cannot be created yet.'}</p> : null}
          </PopoverSurface>
          {selected.isMeeting && hasResponded ? (
            <>
              <Button unstyled className="schedule-current-response" data-status={currentResponse} popoverTarget={responseId} aria-haspopup="dialog" disabled={busy}>
                {currentResponse === 'accepted' ? <CheckCircleIcon data-response="accepted" /> : <QuestionIcon data-response="tentative" />}
                {responseLabels[currentResponse]}
                <CaretDownIcon />
              </Button>
              <PopoverSurface id={responseId} popover="auto" role="dialog" aria-label={zh ? '修改日程状态' : 'Change response'} className="schedule-response-panel">
                <span>{zh ? '修改日程状态为' : 'Change response to'}</span>
                {responseActions}
              </PopoverSurface>
            </>
          ) : (
            responseActions
          )}
        </footer>
      )}
    </>
  ) : selectedPlan ? (
    <>
      <h2>{selectedPlan.task.title}</h2>
      <p>{[projectNames.get(selectedPlan.task.projectId), formatPlanRange(selectedPlan.schedule, language)].filter(Boolean).join(' · ')}</p>
      <Button
        onClick={() => {
          closeDetail();
          props.onOpenPlan(selectedPlan.task);
        }}
      >
        {zh ? '打开事项' : 'Open item'}
      </Button>
    </>
  ) : null;

  const autoDoneHint = zh ? '已结束的会议会自动归入已完成，可手动调整状态' : 'Meetings move to Done automatically after they end; you can change the status';
  return (
    <section className="personal-schedule" aria-label={labelTitle}>
      <header className="personal-schedule-heading">
        <h1>{labelTitle}</h1>
        {snapshot?.account ? (
          <div className="personal-schedule-source">
            <span className="personal-schedule-source-name">
              {zh ? '钉钉 · 我的日历' : 'DingTalk · My Calendar'} · {snapshot.account.label}
            </span>
            <span className="personal-schedule-connection" data-state={connectionState} role="status">
              {connectionText}
            </span>
            {snapshot.syncedAt ? (
              <span className="personal-schedule-last-sync">
                {zh ? '上次同步' : 'Last synced'} {dateFormat.format(new Date(snapshot.syncedAt))} {clockFormat(language).format(new Date(snapshot.syncedAt))}
              </span>
            ) : null}
          </div>
        ) : null}
        <div className="personal-schedule-actions">
          {snapshot?.account ? (
            <Button disabled={busy || snapshot.syncing} onClick={() => client && void run(async () => setSnapshot(await client.refreshPersonalSchedule()))}>
              <ArrowClockwiseIcon size={15} aria-hidden="true" />
              {zh ? '立即同步' : 'Sync now'}
            </Button>
          ) : null}
          <Button
            variant={snapshot?.account ? undefined : 'primary'}
            disabled={!client || busy}
            onClick={() => {
              setSourceOpen(true);
              loadAccounts();
            }}
          >
            {snapshot?.account ? (zh ? '同步设置' : 'Sync settings') : connectionLabel}
          </Button>
          {props.onCreateScheduleTask ? (
            <Button variant={snapshot?.account ? 'primary' : undefined} onClick={props.onCreateScheduleTask}>
              <PlusIcon size={15} aria-hidden="true" />
              {zh ? '新建任务' : 'New task'}
            </Button>
          ) : null}
        </div>
      </header>
      <div className="personal-schedule-toolbar">
        <div className="personal-schedule-period" role="group" aria-label={zh ? '月份导航' : 'Month navigation'}>
          <Button aria-label={zh ? '上个月' : 'Previous month'} onClick={() => selectMonth(monthStart(month, -1))}>
            <CaretLeftIcon size={15} aria-hidden="true" />
          </Button>
          <span>{monthLabel}</span>
          <Button aria-label={zh ? '下个月' : 'Next month'} onClick={() => selectMonth(monthStart(month, 1))}>
            <CaretRightIcon size={15} aria-hidden="true" />
          </Button>
          <Button onClick={() => selectMonth(monthStart(today))}>{zh ? '今天' : 'Today'}</Button>
        </div>
        <WorkspaceHeaderTabs<ScheduleView>
          menu="schedule"
          label={zh ? '日程视图' : 'Schedule views'}
          value={view}
          onChange={selectView}
          options={[
            { value: 'board', label: zh ? '看板' : 'Board', icon: <ColumnsIcon size={14} aria-hidden="true" /> },
            { value: 'calendar', label: zh ? '日历' : 'Calendar', icon: <CalendarBlankIcon size={14} aria-hidden="true" /> },
          ]}
        />
      </div>
      {!sourceOpen && snapshot?.error === 'cli_missing' && client ? (
        <div className="personal-schedule-error">
          <DwsCliSetup client={client} zh={zh} onReady={() => loadAccounts(true)} />
        </div>
      ) : !sourceOpen && (failure || snapshot?.error) ? (
        <div className="personal-schedule-error" role="alert">
          {failure || errorLabel(snapshot?.error ?? null, zh)}
        </div>
      ) : null}
      {!sourceOpen && showAuth && client ? (
        <div className="personal-schedule-error">
          <DwsCliAuth client={client} zh={zh} autoStart={autoAuth} onAuthorized={() => loadAccounts()} />
        </div>
      ) : null}
      {!snapshot?.account ? (
        <div className="personal-schedule-source" role="status">
          {!client ? (zh ? '本地服务不可用' : 'The local service is unavailable') : snapshot ? (zh ? '连接钉钉后可显示「我的日历」。' : 'Connect DingTalk to show My Calendar.') : zh ? '正在读取日程…' : 'Loading schedule…'}
        </div>
      ) : null}
      {outsideDingTalkRange ? (
        <div className="personal-schedule-source" role="status">
          {zh ? `该月超出钉钉日历已同步的范围${syncRangeLabel ? `（已同步 ${syncRangeLabel}）` : ''}。` : `This month is outside the synced DingTalk date range${syncRangeLabel ? ` (${syncRangeLabel})` : ''}.`}
        </div>
      ) : null}
      <div className="personal-schedule-source personal-schedule-legend-row">
        <div className="personal-schedule-legend" aria-label={zh ? '图例与筛选' : 'Legend and filters'}>
          <span className="personal-schedule-legend-item" data-kind="todo">
            {labels.todo}
          </span>
          <span className="personal-schedule-legend-item" data-kind="doing">
            {labels.doing}
          </span>
          <span className="personal-schedule-legend-item" data-kind="done" title={autoDoneHint}>
            {labels.done}
          </span>
          {view === 'calendar' ? (
            <Button
              unstyled
              type="button"
              className="personal-schedule-legend-item personal-schedule-legend-toggle"
              data-kind="plan"
              aria-pressed={showPlans}
              title={zh ? '显示或隐藏计划排期' : 'Show or hide planned work'}
              onClick={() => setShowPlans((value) => !value)}
            >
              {planLabel}
            </Button>
          ) : null}
          <Button
            unstyled
            type="button"
            className="personal-schedule-legend-item personal-schedule-legend-toggle"
            data-kind="inactive"
            aria-pressed={showInactive}
            title={zh ? '显示或隐藏已取消和缺失的日程' : 'Show or hide cancelled and missing events'}
            onClick={() => setShowInactive((value) => !value)}
          >
            {zh ? '已取消 / 缺失' : 'Cancelled / missing'}
          </Button>
        </div>
        {view === 'board' ? <span className="personal-schedule-view-note">{zh ? '看板仅显示钉钉日程；计划排期请在日历中查看。' : 'Board shows DingTalk events only. View planned work in Calendar.'}</span> : null}
        {view === 'calendar' && showPlans && planTasks.loading ? <span role="status">{zh ? '正在读取计划排期…' : 'Loading planned work…'}</span> : null}
        {view === 'calendar' && showPlans && planTasks.failed ? (
          <span role="status">
            {zh ? `有 ${planTasks.failed} 个项目的排期读取失败` : `Could not load planned work for ${planTasks.failed} projects`}
            <Button size="compact" onClick={planTasks.reload}>
              {zh ? '重试' : 'Retry'}
            </Button>
          </span>
        ) : null}
      </div>
      <div className="personal-schedule-content">
        {view === 'board' ? (
          <div className="personal-schedule-board">
            {visibleColumns.map((column) => {
              const events = visibleEvents.filter((event) => (event.sourceStatus === 'available' ? event.stage : event.sourceStatus) === column);
              return (
                <section key={column} className="personal-schedule-lane" data-stage={column} data-empty={events.length === 0 || undefined} aria-label={columnLabels[column]}>
                  <h2 title={column === 'done' ? autoDoneHint : undefined}>
                    {columnLabels[column]} <span>{events.length}</span>
                  </h2>
                  <div className="personal-schedule-lane-cards">{events.length ? events.map((event) => eventButton(event)) : <p>{zh ? '暂无日程' : 'No events'}</p>}</div>
                </section>
              );
            })}
          </div>
        ) : (
          <div className="personal-schedule-calendar-scroll">
            <div className="personal-schedule-calendar" aria-label={monthLabel}>
              {weekNames.map((day) => (
                <div key={day} className="personal-schedule-weekday">
                  {day}
                </div>
              ))}
              {Array.from({ length: gridDays }, (_, index) => {
                const date = new Date(month.getFullYear(), month.getMonth(), index + 1 - leadingDays);
                const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
                const key = dayKey(date);
                const dayEvents = eventsInRange(visibleEvents, date, next);
                const mark = zh ? queryChineseHoliday(date) : undefined;
                const holiday = mark && mark.kind !== 'none' ? mark : undefined;
                const secondaryText = holiday ? holiday.text : zh ? lunarDayLabel(date) : undefined;
                return (
                  <div key={key} className="personal-schedule-day" data-outside={date.getMonth() !== month.getMonth() || undefined} data-past={key < todayKey || undefined}>
                    <div className="personal-schedule-day-label">
                      <time dateTime={key} aria-current={key === todayKey ? 'date' : undefined}>
                        {date.getDate()}
                      </time>
                      {secondaryText ? (
                        <span data-holiday-kind={holiday?.kind} title={holiday?.kind === 'rest' ? '法定放假' : holiday?.kind === 'work' ? '调休上班' : undefined}>
                          {secondaryText}
                        </span>
                      ) : null}
                    </div>
                    {showPlans &&
                      scheduledPlans
                        .filter(({ schedule }) => schedule.startDate <= key && key <= schedule.endDate)
                        .map(({ task, schedule, state }) => {
                          const statusLabel = state === 'cancelled' ? (zh ? '已取消' : 'Cancelled') : state === 'done' ? labels.done : undefined;
                          const detail = [planLabel, task.title, projectNames.get(task.projectId), formatPlanRange(schedule, language), statusLabel].filter(Boolean).join(' · ');
                          const isSelected = selection?.kind === 'plan' && selection.taskId === task.id && selection.day === key;
                          return (
                            <Button
                              key={`plan:${task.id}`}
                              unstyled
                              className="personal-schedule-calendar-event personal-schedule-plan-event"
                              data-calendar-state={state}
                              title={detail}
                              aria-label={detail}
                              aria-pressed={isSelected}
                              aria-haspopup="dialog"
                              popoverTarget={detailId}
                              popoverTargetAction="show"
                              style={isSelected ? { anchorName: detailAnchor } : undefined}
                              onClick={() => setSelection({ kind: 'plan', taskId: task.id, day: key })}
                            >
                              <strong>{task.title}</strong>
                            </Button>
                          );
                        })}
                    {dayEvents.map((event) => eventButton(event, key))}
                  </div>
                );
              })}
            </div>
          </div>
        )}
        <PopoverSurface
          ref={detailPopover}
          id={detailId}
          popover="auto"
          role="dialog"
          className="personal-schedule-detail"
          data-event={selected ? true : undefined}
          aria-label={detailTitle}
          style={{ positionAnchor: detailAnchor }}
          onToggle={(event) => {
            if (!event.currentTarget.matches(':popover-open')) setSelection(null);
          }}
        >
          <header>
            {selected ? (
              <div>
                <h2 title={eventTitle(selected)}>{eventTitle(selected)}</h2>
                <span>
                  {zh ? '我的日历' : 'My calendar'}
                  {selected.isMeeting && selected.sourceStatus === 'available' && ` · ${responseLabels[selected.selfResponseStatus ?? 'needsAction']}`}
                </span>
              </div>
            ) : (
              <span>{detailTitle}</span>
            )}
            <Button unstyled={Boolean(selected)} size="compact" aria-label={zh ? '关闭详情' : 'Close details'} popoverTarget={detailId} popoverTargetAction="hide">
              <XIcon size={selected ? 19 : 15} aria-hidden="true" />
            </Button>
          </header>
          {detailContent}
        </PopoverSurface>
      </div>
      {sourceOpen ? (
        <FormDialog
          zh={zh}
          className="personal-schedule-sync-dialog"
          title={snapshot?.account ? (zh ? '同步设置' : 'Sync settings') : connectionLabel}
          description={zh ? '选择已授权的钉钉账号。Astra 只读取该账号的「我的日历」，可随时更换或断开。' : 'Choose an authorized DingTalk account. Astra reads My Calendar for that account and you can switch or disconnect at any time.'}
          busy={busy}
          submitLabel={snapshot?.account ? (sameProfile && !snapshot.connected && !snapshot.syncing ? (zh ? '重新连接' : 'Reconnect') : zh ? '保存更改' : 'Save changes') : zh ? '启用同步' : 'Enable sync'}
          submitDisabled={!canConnect}
          onClose={closeSourceDialog}
          onSubmit={(event) => {
            event.preventDefault();
            if (!client || !canConnect) return;
            void run(async () => {
              setSnapshot(await client.connectPersonalSchedule(selectedProfile));
              closeDetail();
              closeSourceDialog();
            });
          }}
        >
          {sourceError === 'cli_missing' && client ? (
            <DwsCliSetup client={client} zh={zh} onReady={() => loadAccounts(true)} />
          ) : sourceError ? (
            <p role="alert">{failure || errorLabel(sourceError, zh)}</p>
          ) : failure ? (
            <p role="alert">{failure}</p>
          ) : null}
          {showAuth && client ? (
            <>
              <p>{zh ? '还没有已授权账号，请先完成钉钉授权。' : 'No authorized account yet. Complete DingTalk authorization first.'}</p>
              <DwsCliAuth client={client} zh={zh} autoStart={autoAuth} onAuthorized={() => loadAccounts()} />
            </>
          ) : null}
          {accounts.length ? (
            <label>
              <span>{zh ? '钉钉账号' : 'DingTalk account'}</span>
              <select value={selectedProfile} onChange={(event) => setSelectedProfile(event.currentTarget.value)} required>
                <option value="" disabled>
                  {zh ? '请选择' : 'Select an account'}
                </option>
                {accounts.map((account) => (
                  <option key={account.profile} value={account.profile}>
                    {account.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <div className="personal-schedule-dialog-actions">
            <Button disabled={busy} busy={busy} busyLabel={zh ? '读取中…' : 'Loading…'} onClick={() => loadAccounts()}>
              {zh ? '重新读取账号' : 'Reload accounts'}
            </Button>
          </div>
          {snapshot?.account && client ? (
            <div className="personal-schedule-danger-zone">
              <div>
                <strong>{zh ? '断开同步' : 'Disconnect sync'}</strong>
                <p>{zh ? '断开后不再读取该账号的钉钉日历，本机缓存会保留，可随时重新连接。' : 'Stops reading this DingTalk calendar. Local cache is kept and you can reconnect at any time.'}</p>
              </div>
              <ConfirmPopconfirm
                title={zh ? '断开钉钉日历同步？' : 'Disconnect DingTalk calendar sync?'}
                description={zh ? '断开后将停止同步「我的日历」，已转任务和本机记录不受影响。' : 'Syncing My Calendar will stop. Tasks and local records are not affected.'}
                okText={zh ? '断开同步' : 'Disconnect'}
                cancelText={zh ? '取消' : 'Cancel'}
                disabled={busy}
                onConfirm={() =>
                  void run(async () => {
                    setSnapshot(await client.connectPersonalSchedule(null));
                    closeDetail();
                    closeSourceDialog();
                  })
                }
              >
                <Button variant="danger" disabled={busy}>
                  {zh ? '断开同步' : 'Disconnect sync'}
                </Button>
              </ConfirmPopconfirm>
            </div>
          ) : null}
        </FormDialog>
      ) : null}
    </section>
  );
}
