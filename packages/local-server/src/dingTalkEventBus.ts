import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { findDingTalkCli } from './dingTalkCalendarSource.js';

const exec = promisify(execFile);

export interface DwsEventStatus {
  subscriptions: Map<string, string[]>;
  consumers: { pid: number; id: string; events: string[]; dropped: number }[] | null;
  transport: string;
  busPid: number;
  reconnectCount: number;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function pid(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 1 ? value : 0;
}

/** 只保留恢复策略需要的字段，避免把账号、命令行及原始诊断带入日志或界面。 */
export interface DwsFailure {
  retryable?: boolean;
  blocked?: boolean;
  authorizationRequired?: boolean;
  retryAt?: number;
}

export function dwsFailure(stderr: unknown): DwsFailure {
  const raw = text(stderr);
  const start = raw.indexOf('{');
  if (start < 0) return {};
  try {
    const response = record(JSON.parse(raw.slice(start, raw.lastIndexOf('}') + 1)));
    const error = record(response?.error) ?? response;
    const details = record(error?.details);
    const info = { ...details, ...error };
    const protectedAttempt = [info.reason, info.state, details?.reason].some((value) => ['in_flight', 'cooldown', 'terminal_hold'].includes(text(value)));
    const next = info.next_retry_at;
    const nextTime = typeof next === 'number' ? (next < 1e12 ? next * 1000 : next) : Date.parse(text(next));
    const delay = Number(info.retry_after_seconds);
    const retryAt = Math.max(Number.isFinite(nextTime) ? nextTime : 0, delay > 0 && Number.isFinite(delay) ? Date.now() + delay * 1000 : 0);
    return {
      retryable: typeof info.retryable === 'boolean' ? info.retryable : undefined,
      authorizationRequired: info.category === 'auth',
      blocked: info.category === 'auth' || (protectedAttempt ? !retryAt : info.category === 'validation'),
      retryAt: retryAt || undefined,
    };
  } catch {
    return {};
  }
}

/** 服务端订阅与本地 IPC 消费者必须属于同一身份。状态未知时绝不能推断订阅为空。 */
function parseEventStatus(stdout: string, profile: string): DwsEventStatus {
  const root = record(JSON.parse(stdout));
  const identity = record(root?.identity);
  if (!identity || text(identity.corp_id) + ':' + text(identity.user_id) !== profile || !Array.isArray(root?.subscriptions)) throw new Error('钉钉订阅状态不可用');
  const subscriptions = new Map<string, string[]>();
  for (const item of root.subscriptions) {
    const subscription = record(item);
    if (subscription?.status !== 'active' || subscription.source_id !== identity.source_id) continue;
    const key = text(subscription.event_key);
    const id = text(subscription.subscribe_id);
    if (!key || !id) throw new Error('钉钉订阅标识无效');
    subscriptions.set(key, [...(subscriptions.get(key) ?? []), id]);
  }
  const bus = record(root.bus);
  const entry = record(bus?.entry);
  const live = record(bus?.live);
  const source = record(live?.source_state);
  const liveBus = record(live?.bus);
  const busPid = pid(liveBus?.pid);
  if (entry?.state === 'running' && !busPid) throw new Error('钉钉本地消费者状态暂不可读');
  const consumers =
    entry?.state === 'running' && busPid && Array.isArray(live?.consumers)
      ? live.consumers.map((row) => {
          const item = record(row);
          return {
            pid: pid(item?.pid),
            id: text(item?.subscribe_id),
            events: Array.isArray(item?.event_types) ? item.event_types.map(text) : [],
            dropped: typeof item?.dropped === 'number' ? item.dropped : 0,
          };
        })
      : null;
  return {
    subscriptions,
    consumers,
    busPid,
    transport: source?.observed === false ? '' : text(source?.state),
    reconnectCount: typeof source?.reconnect_count === 'number' ? source.reconnect_count : 0,
  };
}

/**
 * 正式、开发、测试宿主共用同一套 DWS 身份。仅在缺少订阅时短暂互斥，锁内再次查询，
 * 防止两个宿主同时创建同一订阅，退出时各自执行退订。内核锁随进程退出释放，不保存账号。
 */
export function acquireDwsCreationLock(): (() => void) | null {
  const directory = join(homedir(), '.cache', 'astra');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lease = new DatabaseSync(join(directory, 'dws-subscriptions.sqlite'));
  try {
    lease.exec('PRAGMA busy_timeout = 0; BEGIN IMMEDIATE');
    return () => lease.close();
  } catch (error) {
    lease.close();
    if (record(error)?.errcode === 5) return null;
    throw error;
  }
}

/** 消息与日历共用同一轮只读检查。任何宿主均无权按启动时间清理共享总线。 */
export class DingTalkEventBus {
  private readonly pending = new Map<string, Promise<DwsEventStatus>>();
  private readonly listeners = new Set<(reauthorized: boolean) => void>();
  private nextCheck = 0;

  /** 把同一宿主的例行检查安排在同一时刻，使相同账号只发起一次状态查询。 */
  healthDelay() {
    const now = Date.now();
    if (this.nextCheck <= now + 500) this.nextCheck = now + 45_000;
    return this.nextCheck - now;
  }

  status(profile: string): Promise<DwsEventStatus> {
    const current = this.pending.get(profile);
    if (current) return current;
    const operation = this.read(profile).finally(() => this.pending.delete(profile));
    this.pending.set(profile, operation);
    return operation;
  }

  /** 持有创建锁后必须重新读取，不能复用加锁前已发出的请求。 */
  async read(profile: string): Promise<DwsEventStatus> {
    const cli = findDingTalkCli();
    if (!cli) throw new Error('未找到 DWS');
    const { stdout } = await exec(cli, ['--profile', profile, 'event', 'status', '--format', 'json'], {
      cwd: homedir(),
      timeout: 10_000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    });
    return parseEventStatus(stdout, profile);
  }

  onResume(listener: (reauthorized: boolean) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  resume(reauthorized = false) {
    for (const listener of this.listeners) listener(reauthorized);
  }
}
