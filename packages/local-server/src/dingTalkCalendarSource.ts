import { execFile } from 'node:child_process';
import { accessSync, constants, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import {
  isScheduleMeetingUrl,
  type ScheduleMinutes,
  type ScheduleParticipant,
  type PersonalScheduleAccount,
  type PersonalScheduleEvent,
  type PersonalScheduleResponse,
  type PersonalScheduleResponseStatus,
  type PersonalScheduleSnapshot,
} from '@astra/shared';

export class DingTalkCalendarError extends Error {
  constructor(readonly code: NonNullable<PersonalScheduleSnapshot['error']>) {
    super(code);
  }
}

const exec = promisify(execFile);

/** Astra 受管安装的 DWS CLI 路径，由 local-server 启动时配置。 */
let managedCliPath: string | null = null;

export function configureManagedDingTalkCli(dataRoot: string): void {
  managedCliPath = join(dataRoot, 'dws', 'bin', process.platform === 'win32' ? 'dws.exe' : 'dws');
}

export function findDingTalkCli(): string | null {
  const names = process.platform === 'win32' ? ['dws.exe'] : ['dws'];
  const directories = [join(homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', ...(process.env.PATH ?? '').split(delimiter)];
  for (const directory of directories.filter(isAbsolute)) {
    for (const name of names) {
      const path = join(directory, name);
      try {
        accessSync(path, constants.X_OK);
        const resolved = realpathSync(path);
        const npmPackage = dirname(dirname(resolved));
        /** Finder 启动的桌面应用不一定能在 PATH 找到 npm 启动脚本使用的 Node。 */
        if (basename(resolved) === 'dws.js' && basename(npmPackage) === 'dingtalk-workspace-cli') {
          const native = join(npmPackage, 'vendor', name);
          accessSync(native, constants.X_OK);
          return native;
        }
        return path;
      } catch {
        continue;
      }
    }
  }
  /** 系统安装优先；Astra 受管安装只在找不到时可回退。 */
  if (managedCliPath) {
    try {
      accessSync(managedCliPath, constants.X_OK);
      return managedCliPath;
    } catch {
      return null;
    }
  }
  return null;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('钉钉响应格式无效');
  return value as Record<string, unknown>;
}

function string(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

async function readJson(cli: string, args: string[], signal?: AbortSignal): Promise<unknown> {
  const { stdout } = await exec(cli, [...args, '--format', 'json'], {
    signal,
    timeout: 30_000,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
    cwd: homedir(),
  });
  return JSON.parse(stdout) as unknown;
}

export async function readDingTalkAccounts(signal?: AbortSignal): Promise<PersonalScheduleAccount[]> {
  const cli = findDingTalkCli();
  if (!cli) throw new DingTalkCalendarError('cli_missing');
  try {
    const response = record(await readJson(cli, ['profile', 'list'], signal));
    if (response.success !== true || !Array.isArray(response.profiles)) throw new Error('钉钉账号列表无效');
    return response.profiles.flatMap((value) => {
      const profile = record(value);
      const id = string(profile.profile);
      if (!/^[^:\s]+:[^:\s]+$/.test(id)) return [];
      const label = [string(profile.userName), string(profile.corpName)].filter(Boolean).join(' · ');
      return [{ profile: id, label: label || id }];
    });
  } catch {
    throw new DingTalkCalendarError('profiles_unavailable');
  }
}

type SourceEvent = Omit<PersonalScheduleEvent, 'stage'> & { isMeeting: boolean; selfResponseStatus: PersonalScheduleResponseStatus | null };
type ScheduleRange = NonNullable<PersonalScheduleSnapshot['range']>;

function participants(values: unknown): ScheduleParticipant[] {
  if (!Array.isArray(values)) return [];
  return values.flatMap((value): ScheduleParticipant[] => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
    const person = record(value);
    const status = string(person.responseStatus).toLowerCase();
    const response = status === 'accepted' || status === 'declined' || status === 'tentative' ? status : status === 'needsaction' ? 'needsAction' : null;
    return [{ name: string(person.displayName), optional: person.optional === true, self: person.self === true, response }];
  });
}

/** 听记没有日程关联 ID，只返回标题相同且录音时间重叠的候选。 */
export async function searchScheduleMinutes(cli: string, profile: string, event: PersonalScheduleEvent, signal: AbortSignal): Promise<ScheduleMinutes> {
  // 允许提前开始、延后结束的录音，仍按实际时间交集筛选。
  const startWindow = new Date(Date.parse(event.start) - 3600000).toISOString();
  const endWindow = new Date(Date.parse(event.end) + 3600000).toISOString();
  const args = ['--profile', profile, 'minutes', '+search', '--scope', 'all', `--query=${event.title}`, '--start', startWindow, '--end', endWindow, '--page-all', '--page-limit', '3'];
  const response = record(await readJson(cli, args, signal));
  const data = record(response.data);
  if (response.ok !== true || !Array.isArray(data.minutes)) throw new Error('听记查询失败');
  const items = data.minutes.flatMap((value) => {
    const item = record(value);
    const url = string(item.url);
    const start = Number(item.startTime);
    if (string(item.title) !== event.title || !url.startsWith('https://shanji.dingtalk.com/')) return [];
    if (!(start < Date.parse(event.end) && Number(item.endTime) > Date.parse(event.start))) return [];
    return [{ title: event.title, url, start }];
  });
  return { items, complete: data.complete === true };
}

function eventTime(value: unknown): { value: string; allDay: boolean } {
  const fields = typeof value === 'string' ? { dateTime: value } : record(value);
  const time = string(fields.dateTime) || string(fields.date);
  if (/^\d{4}-\d{2}-\d{2}$/.test(time)) return { value: time, allDay: true };
  if (!/(?:Z|[+-]\d\d:\d\d)$/i.test(time) || !Number.isFinite(Date.parse(time))) throw new Error('日程时间无效');
  return { value: new Date(time).toISOString(), allDay: false };
}

function normalizeEvent(value: unknown): SourceEvent {
  const source = record(value);
  const sourceId = string(source.id) || string(source.eventId);
  const start = eventTime(source.start ?? source.startTime ?? source.startDateTime);
  const end = eventTime(source.end ?? source.endTime ?? source.endDateTime);
  if (!sourceId || start.value >= end.value || start.allDay !== end.allDay) throw new Error('日程身份或起止时间无效');
  const seriesId = string(source.seriesMasterId) || string(source.recurringEventId) || string(source.iCalUID) || string(source.iCalUid) || null;
  const rawStatus = string(source.status ?? source.eventStatus ?? source.event_status).toLowerCase();
  const location = typeof source.location === 'string' ? source.location : (source.location as { displayName?: unknown } | undefined)?.displayName;
  const onlineMeeting = source.onlineMeetingInfo as { conferenceId?: unknown; url?: unknown; extraInfo?: { roomCode?: unknown } } | null | undefined;
  const attendees = participants(source.attendees);
  const rooms = Array.isArray(source.meetingRooms) ? source.meetingRooms.map((room) => string(room?.roomName)).filter(Boolean) : [];
  // 钉钉会把组织者纳入参会列表，只有组织者的个人日程不算会议。
  const isMeeting = Boolean(string(onlineMeeting?.conferenceId) || string(onlineMeeting?.url) || (Array.isArray(source.meetingRooms) && source.meetingRooms.length > 0) || (Array.isArray(source.attendees) && source.attendees.length > 1));
  return {
    id: sourceId,
    sourceId,
    seriesId,
    title: (string(source.summary) || string(source.title)).slice(0, 1024),
    start: start.value,
    end: end.value,
    allDay: start.allDay || source.isAllDay === true,
    location: string(location).slice(0, 2048),
    sourceStatus: rawStatus === 'cancelled' || rawStatus === 'canceled' ? 'cancelled' : 'available',
    isMeeting,
    organizer: string((source.organizer as { displayName?: unknown } | null)?.displayName),
    attendees,
    rooms,
    meetingCode: string(onlineMeeting?.extraInfo?.roomCode),
    meetingUrl: isScheduleMeetingUrl(onlineMeeting?.url) ? onlineMeeting.url : undefined,
    selfResponseStatus: attendees.find((person) => person.self)?.response ?? null,
  };
}

export async function respondPrimaryDingTalkEvent(cli: string, profile: string, eventId: string, status: PersonalScheduleResponse, signal?: AbortSignal): Promise<void> {
  try {
    const response = record(await readJson(cli, ['--profile', profile, 'calendar', 'event', 'respond', '--id', eventId, '--status', status, '--calendar-id', 'primary', '--yes'], signal));
    if (response.success !== true) throw new Error('日程响应提交失败');
  } catch {
    throw new Error('日程响应提交失败');
  }
}

export async function readPrimaryDingTalkCalendar(cli: string, profile: string, range: ScheduleRange, signal: AbortSignal): Promise<SourceEvent[]> {
  try {
    const args = ['--profile', profile, 'calendar', 'event', 'list', '--calendar-id', 'primary', '--start', range.start, '--end', range.end, '--limit', '100'];
    const events = new Map<string, Map<string, SourceEvent>>();
    const cursors = new Set<string>();
    let cursor = '';
    for (let page = 0; page < 20; page += 1) {
      const response = record(await readJson(cli, [...args, ...(cursor ? ['--cursor', cursor] : [])], signal));
      if (response.success !== true) throw new Error('主日历查询失败');
      const result = record(response.result);
      if (!Array.isArray(result.events)) throw new Error('日程列表格式无效');
      for (const value of result.events) {
        const event = normalizeEvent(value);
        const instances = events.get(event.sourceId) ?? new Map<string, SourceEvent>();
        instances.set(JSON.stringify([event.start, event.end]), event);
        events.set(event.sourceId, instances);
      }
      cursor = string(result.nextCursor);
      if (result.hasMore !== Boolean(cursor) || cursors.has(cursor)) throw new Error('日程分页不完整');
      if (!cursor) {
        return Array.from(events.values()).flatMap((instances) => Array.from(instances.values(), (event) => (instances.size === 1 ? event : { ...event, id: JSON.stringify([event.sourceId, event.start]) })));
      }
      cursors.add(cursor);
    }
    throw new Error('超过日程分页上限');
  } catch {
    throw new DingTalkCalendarError('calendar_unavailable');
  }
}
