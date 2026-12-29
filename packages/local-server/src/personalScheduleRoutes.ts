import { personalScheduleResponses, personalScheduleStages, type PersonalScheduleAccount, type PersonalScheduleEvent, type PersonalScheduleResponse, type PersonalScheduleSnapshot, type PersonalScheduleStage } from '@astra/shared';
import type { SettingRepository } from '@astra/storage';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { DingTalkCalendarError, findDingTalkCli, readDingTalkAccounts, readPrimaryDingTalkCalendar, respondPrimaryDingTalkEvent, searchScheduleMinutes } from './dingTalkCalendarSource.js';
import type { DingTalkEventBus } from './dingTalkEventBus.js';
import { DingTalkEventStream } from './dingTalkEventStream.js';

interface CachedScheduleEvent extends PersonalScheduleEvent {
  isMeeting?: boolean;
  stageManuallySet?: true;
}

interface CachedSchedule {
  range: PersonalScheduleSnapshot['range'];
  events: CachedScheduleEvent[];
  syncedAt: string | null;
}

const connectionKey = 'personal-schedule.dingtalk.account';
const emptySchedule: CachedSchedule = { range: null, events: [], syncedAt: null };

function calendarRange() {
  const now = new Date();
  const month = now.getMonth();
  return {
    start: new Date(now.getFullYear(), month - 1, 1).toISOString(),
    end: new Date(now.getFullYear(), month + 4, 1).toISOString(),
  };
}

function overlapsRange(event: PersonalScheduleEvent, range: ReturnType<typeof calendarRange>): boolean {
  const start = Date.parse(event.allDay && event.start.length === 10 ? `${event.start}T00:00:00` : event.start);
  const end = Date.parse(event.allDay && event.end.length === 10 ? `${event.end}T00:00:00` : event.end);
  return start < Date.parse(range.end) && end > Date.parse(range.start);
}

function visibleEvent(event: CachedScheduleEvent, now: number): PersonalScheduleEvent {
  const visible: PersonalScheduleEvent = {
    id: event.id,
    sourceId: event.sourceId,
    seriesId: event.seriesId,
    title: event.title,
    start: event.start,
    end: event.end,
    allDay: event.allDay,
    location: event.location,
    organizer: event.organizer,
    attendees: event.attendees,
    rooms: event.rooms,
    meetingCode: event.meetingCode,
    meetingUrl: event.meetingUrl,
    sourceStatus: event.sourceStatus,
    stage: event.stage,
    isMeeting: event.isMeeting,
    selfResponseStatus: event.selfResponseStatus ?? null,
  };
  // 旧缓存已经能区分手动设置的非默认状态，新写入也记录显式选择的「待跟进」。
  if (event.stageManuallySet || event.stage !== 'todo' || event.sourceStatus !== 'available' || !event.isMeeting) return visible;
  const endsAt = Date.parse(event.end.length === 10 ? `${event.end}T00:00:00` : event.end);
  return endsAt <= now ? { ...visible, stage: 'done' } : visible;
}

function mergeSchedule(previous: CachedSchedule, incoming: Awaited<ReturnType<typeof readPrimaryDingTalkCalendar>>, range: ReturnType<typeof calendarRange>, cancellations: ReadonlySet<string>): CachedSchedule {
  const oldEvents = new Map(previous.events.map((event) => [event.id, event]));
  const oldOccurrences = new Map(previous.events.map((event) => [JSON.stringify([event.sourceId, event.start]), event]));
  const sourceEvents = incoming.map((event): CachedScheduleEvent => {
    const matchingTime = oldOccurrences.get(JSON.stringify([event.sourceId, event.start]));
    const previousOccurrence = matchingTime ?? (event.id === event.sourceId ? oldEvents.get(event.id) : undefined);
    if (previousOccurrence) oldEvents.delete(previousOccurrence.id);
    return {
      ...event,
      id: event.id === event.sourceId && matchingTime ? matchingTime.id : event.id,
      stage: previousOccurrence?.stage ?? 'todo',
      stageManuallySet: previousOccurrence?.stageManuallySet,
      selfResponseStatus: event.selfResponseStatus ?? previousOccurrence?.selfResponseStatus ?? null,
    };
  });
  for (const event of oldEvents.values()) {
    if (!overlapsRange(event, range)) continue;
    const cancelled = event.sourceStatus === 'cancelled' || cancellations.has(event.sourceId) || (event.seriesId !== null && cancellations.has(event.seriesId));
    sourceEvents.push({ ...event, sourceStatus: cancelled ? 'cancelled' : 'missing' });
  }
  sourceEvents.sort((left, right) => left.start.localeCompare(right.start) || left.id.localeCompare(right.id));
  return { events: sourceEvents, range, syncedAt: new Date().toISOString() };
}

export function registerPersonalScheduleRoutes(options: { server: FastifyInstance; eventBus: DingTalkEventBus; settings: SettingRepository; enabled: boolean; canSync: () => boolean; save: () => Promise<void> }): void {
  const { server, settings, enabled, canSync, save } = options;
  const cacheKey = (profile: string) => `personal-schedule.dingtalk.cache.${profile}`;
  let account = enabled ? (settings.getJson<PersonalScheduleAccount>(connectionKey) ?? null) : null;
  let cache = account ? (settings.getJson<CachedSchedule>(cacheKey(account.profile)) ?? emptySchedule) : emptySchedule;
  let error: PersonalScheduleSnapshot['error'] = null;
  let stream: DingTalkEventStream | null = null;
  let stoppingStream: Promise<void> | null = null;
  let connected = false;
  let inFlight: Promise<void> | null = null;
  let abort = new AbortController();
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  let pendingCacheWrite = Promise.resolve();
  const cancellations = new Set<string>();
  const snapshot = (): PersonalScheduleSnapshot => {
    const now = Date.now();
    return { account, ...cache, events: cache.events.filter((event) => event.selfResponseStatus !== 'declined').map((event) => visibleEvent(event, now)), connected, syncing: inFlight !== null, error };
  };

  function writeCache(profile: string, update: (previous: CachedSchedule) => CachedSchedule): Promise<void> {
    // 同步与手动更新共享同一提交顺序，等待时按最新缓存合并。
    const write = pendingCacheWrite.then(async () => {
      if (account?.profile !== profile) return;
      const next = update(cache);
      if (next === cache) return;
      settings.setJson(cacheKey(profile), next);
      await save();
      if (account?.profile === profile) cache = next;
    });
    pendingCacheWrite = write.catch(() => undefined);
    return write;
  }

  function sync(): Promise<void> {
    if (inFlight) return inFlight;
    if (!account || closed || !canSync()) return Promise.resolve();
    const cli = findDingTalkCli();
    if (!cli) {
      error = 'cli_missing';
      return Promise.resolve();
    }
    const selected = account;
    const signal = abort.signal;
    const range = calendarRange();
    const observedCancellations = Array.from(cancellations);
    const operation = readPrimaryDingTalkCalendar(cli, selected.profile, range, signal)
      .then(async (events) => {
        if (signal.aborted || !canSync()) return;
        await writeCache(selected.profile, (previous) => (signal.aborted || !canSync() ? previous : mergeSchedule(previous, events, range, new Set(observedCancellations))));
        if (signal.aborted) return;
        for (const id of observedCancellations) cancellations.delete(id);
        error = connected ? null : 'stream_unavailable';
      })
      .catch(() => {
        if (!signal.aborted) error = 'calendar_unavailable';
      })
      .finally(() => {
        if (inFlight === operation) inFlight = null;
      });
    inFlight = operation;
    return operation;
  }

  function reconcileSoon(): void {
    if (refreshTimer || closed) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      if (inFlight) {
        reconcileSoon();
        return;
      }
      void sync();
    }, 1500);
    refreshTimer.unref();
  }

  function startStream(): void {
    if (!account || stoppingStream || closed || !canSync()) return;
    if (stream) {
      stream.checkNow(true);
      return;
    }
    const profile = account.profile;
    stream = new DingTalkEventStream({
      bus: options.eventBus,
      profile,
      keys: ['user_calendar_event_changed'],
      args: ['--calendar-ids', 'primary', '--change-types', 'eventCreated,eventUpdated,eventCancelled'],
      active: () => !closed && account?.profile === profile && canSync(),
      resume: reconcileSoon,
      changed(state) {
        const wasConnected = connected;
        connected = state === 'connected' || state === 'subscribed';
        if (connected && !wasConnected) {
          if (error === 'stream_unavailable' || error === 'cli_missing') error = null;
          reconcileSoon();
        } else if (!connected && state !== 'connecting') {
          error = findDingTalkCli() ? 'stream_unavailable' : 'cli_missing';
        }
      },
      receive(line) {
        try {
          const message = JSON.parse(line) as { calendar_event_id?: unknown; change_type?: unknown };
          if (typeof message.calendar_event_id !== 'string') return;
          if (message.change_type === 'eventCancelled') cancellations.add(message.calendar_event_id);
          reconcileSoon();
        } catch {
          // JSON 之外的 CLI 输出不参与日程状态计算。
        }
      },
    });
  }

  function stopSource(): Promise<void> {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = null;
    abort.abort();
    abort = new AbortController();
    inFlight = null;
    cancellations.clear();
    connected = false;
    if (stream) {
      stoppingStream = stream.close().finally(() => {
        stoppingStream = null;
      });
      stream = null;
    }
    return stoppingStream ?? Promise.resolve();
  }

  function unavailable(reply: FastifyReply) {
    return reply.code(403).send({ code: 'ASTRA_SCHEDULE_UNAVAILABLE', message: '此运行环境不可连接钉钉日历。' });
  }

  server.get('/api/personal-schedule', async () => snapshot());
  server.get('/api/personal-schedule/accounts', async (_, reply) => {
    if (!enabled) return unavailable(reply);
    try {
      return { accounts: await readDingTalkAccounts(abort.signal), error: null };
    } catch (failure) {
      return { accounts: [], error: failure instanceof DingTalkCalendarError ? failure.code : 'profiles_unavailable' };
    }
  });
  server.put<{ Body: { profile: string | null } }>('/api/personal-schedule/connection', async (request, reply) => {
    if (!enabled) return unavailable(reply);
    const profile = request.body?.profile;
    if (profile !== null && typeof profile !== 'string') return reply.code(400).send({ code: 'ASTRA_SCHEDULE_PROFILE_INVALID', message: '请选择钉钉账号。' });
    let selected = null;
    if (profile !== null) {
      selected = (await readDingTalkAccounts().catch(() => [])).find((item) => item.profile === profile) ?? null;
      if (!selected) return reply.code(409).send({ code: 'ASTRA_SCHEDULE_PROFILE_UNAVAILABLE', message: '未找到此钉钉账号，请重新读取已授权账号。' });
    }
    if (account?.profile === selected?.profile) return snapshot();
    settings.setJson(connectionKey, selected);
    await save();
    const withdrawn = stopSource();
    account = selected;
    cache = selected ? (settings.getJson<CachedSchedule>(cacheKey(selected.profile)) ?? emptySchedule) : emptySchedule;
    error = null;
    await withdrawn;
    if (account) {
      void sync();
      startStream();
    }
    return snapshot();
  });
  server.post<{ Body: { profile: string; id: string } }>('/api/personal-schedule/minutes', async (request, reply) => {
    if (!enabled) return unavailable(reply);
    const input = request.body;
    const event = cache.events.find(({ id }) => id === input?.id);
    if (!account || account.profile !== input?.profile || !event?.title || event.sourceStatus !== 'available' || event.allDay) return reply.code(409).send({ code: 'ASTRA_SCHEDULE_EVENT_UNAVAILABLE' });
    const cli = findDingTalkCli();
    if (!cli) return unavailable(reply);
    const signal = abort.signal;
    try {
      const result = await searchScheduleMinutes(cli, account.profile, event, signal);
      if (signal.aborted) return unavailable(reply);
      return result;
    } catch {
      return reply.code(502).send({ code: 'ASTRA_SCHEDULE_MINUTES_UNAVAILABLE' });
    }
  });
  server.post('/api/personal-schedule/refresh', async (_, reply) => {
    if (!enabled) return unavailable(reply);
    startStream();
    await sync();
    return snapshot();
  });
  server.put<{ Body: { profile: string; id: string; stage: PersonalScheduleStage } }>('/api/personal-schedule/event-stage', async (request, reply) => {
    if (!enabled) return unavailable(reply);
    const input = request.body;
    if (!account || !input || input.profile !== account.profile || !personalScheduleStages.includes(input.stage)) {
      return reply.code(409).send({ code: 'ASTRA_SCHEDULE_STAGE_INVALID', message: '日程来源或看板状态已变更，请刷新后重试。' });
    }
    const signal = abort.signal;
    let available = false;
    await writeCache(input.profile, (previous) => {
      if (signal.aborted) return previous;
      const event = previous.events.find(({ id }) => id === input.id);
      if (event?.sourceStatus !== 'available') return previous;
      available = true;
      if (event.stage === input.stage && event.stageManuallySet) return previous;
      return { ...previous, events: previous.events.map((entry) => (entry === event ? { ...entry, stage: input.stage, stageManuallySet: true } : entry)) };
    });
    if (!available) return reply.code(409).send({ code: 'ASTRA_SCHEDULE_EVENT_UNAVAILABLE', message: '此日程当前无法更新。' });
    return snapshot();
  });
  server.put<{ Body: { profile: string; id: string; response: PersonalScheduleResponse } }>('/api/personal-schedule/event-response', async (request, reply) => {
    if (!enabled) return unavailable(reply);
    const input = request.body;
    if (!account || !input || input.profile !== account.profile || !personalScheduleResponses.includes(input.response)) {
      return reply.code(409).send({ code: 'ASTRA_SCHEDULE_RESPONSE_INVALID', message: '日程来源或响应状态已变更，请刷新后重试。' });
    }
    const event = cache.events.find(({ id }) => id === input.id);
    if (event?.sourceStatus !== 'available') return reply.code(409).send({ code: 'ASTRA_SCHEDULE_EVENT_UNAVAILABLE', message: '此日程当前无法更新。' });
    const cli = findDingTalkCli();
    if (!cli) return reply.code(409).send({ code: 'ASTRA_SCHEDULE_EVENT_UNAVAILABLE', message: '未找到钉钉 DWS CLI。' });
    const signal = abort.signal;
    try {
      await respondPrimaryDingTalkEvent(cli, account.profile, event.sourceId, input.response, signal);
    } catch {
      return reply.code(502).send({ code: 'ASTRA_SCHEDULE_RESPONSE_FAILED', message: '无法向钉钉提交日程响应，请重试。' });
    }
    await writeCache(input.profile, (previous) => {
      if (signal.aborted) return previous;
      const current = previous.events.find(({ id }) => id === input.id);
      if (current?.sourceStatus !== 'available') return previous;
      return { ...previous, events: previous.events.map((entry) => (entry === current ? { ...entry, selfResponseStatus: input.response } : entry)) };
    });
    return snapshot();
  });

  if (enabled) {
    server.addHook('onReady', async () => {
      void sync();
      startStream();
    });
  }
  server.addHook('preClose', async () => {
    closed = true;
    const pending = inFlight;
    await Promise.all([pending, pendingCacheWrite, stopSource()]);
  });
}
