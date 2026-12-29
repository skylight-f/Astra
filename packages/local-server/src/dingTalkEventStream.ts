import { findDingTalkCli } from './dingTalkCalendarSource.js';
import { acquireDwsCreationLock, dwsFailure, type DingTalkEventBus, type DwsEventStatus, type DwsFailure } from './dingTalkEventBus.js';
import { DwsConsumer, subscriptionPlan, type DwsSubscription } from './dingTalkEventConsumer.js';
import { persistentNetworkProxyEnvironment } from './networkProxyRuntime.js';

type StreamState = 'connecting' | 'subscribed' | 'connected' | 'reconnecting' | 'waiting_subscription' | 'waiting_bus' | 'unavailable';

interface StreamOptions {
  bus: DingTalkEventBus;
  profile: string;
  keys: string[];
  args?: string[];
  active(): boolean;
  prepare?(cli: string, signal: AbortSignal): Promise<boolean>;
  receive(line: string, keys: readonly string[]): void;
  changed(state: StreamState): void;
  resume(reauthorized?: boolean): void;
}

const retryDelays = [3_000, 8_000, 15_000, 30_000, 60_000];
const ticketEndpoint = new URL('https://mcp.dingtalk.com/');

/** 一个逻辑订阅只允许一轮检查或建联。旧实例退出后，未完成的异步操作不得再启动消费进程。 */
export class DingTalkEventStream {
  private readonly abort = new AbortController();
  private readonly unsubscribe: () => void;
  private consumers: DwsConsumer[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private checking = false;
  private requested = false;
  private suspended = false;
  private retryAt = 0;
  private readonly startAfter = new Map<string, number>();
  private creationPaused = false;
  private readonly rejectedIds = new Map<string, string>();
  private attempts = 0;
  private failures = 0;
  private missing = new Map<string, DwsConsumer>();
  private lastBus?: { pid: number; reconnectCount: number; peers: string[]; dropped: number };
  private disconnected?: { pid: number; since: number };
  private state: StreamState = 'connecting';

  constructor(private readonly options: StreamOptions) {
    this.unsubscribe = options.bus.onResume((reauthorized) => {
      if (this.suspended && !reauthorized) return;
      this.checkNow(reauthorized);
      if (this.active()) options.resume(reauthorized);
    });
    this.schedule(0);
  }

  private active() {
    return !this.abort.signal.aborted && this.options.active();
  }

  private update(state: StreamState) {
    if (this.state === state || this.abort.signal.aborted) return;
    this.state = state;
    this.options.changed(state);
  }

  private schedule(delay: number) {
    clearTimeout(this.timer);
    if (this.abort.signal.aborted || this.suspended) return;
    const wait = Math.max(delay, this.retryAt - Date.now());
    this.timer = setTimeout(() => void this.check(), Math.min(wait, 2_147_483_647));
    this.timer.unref();
  }

  checkNow(explicit = false) {
    if (this.abort.signal.aborted || (this.suspended && !explicit)) return;
    if (explicit && (this.suspended || this.creationPaused || this.rejectedIds.size)) {
      this.suspended = false;
      if (this.creationPaused) this.attempts = 0;
      this.creationPaused = false;
      this.rejectedIds.clear();
      this.update('connecting');
    }
    if (this.checking) this.requested = true;
    else this.schedule(0);
  }

  private retry(failure: DwsFailure = {}) {
    if (this.abort.signal.aborted || this.suspended) return;
    if (failure.retryAt) this.retryAt = Math.max(this.retryAt, failure.retryAt);
    if (failure.blocked) {
      this.suspended = true;
      clearTimeout(this.timer);
      void this.release();
      this.update('unavailable');
      return;
    }
    this.update('reconnecting');
    // 本次只读状态请求明确拒绝重试时，保留现有消费者，等待下一轮例行检查。
    if (failure.retryable === false) return this.schedule(this.options.bus.healthDelay());
    this.schedule(retryDelays[Math.min(this.failures++, retryDelays.length - 1)]);
  }

  /** 创建受限时仍查询订阅。已在服务端存在的订阅只需本地接入，不能共用创建次数。 */
  private startFailed(consumer: DwsConsumer, failure: DwsFailure) {
    if (failure.retryAt) {
      for (const key of consumer.keys) this.startAfter.set(key, Math.max(this.startAfter.get(key) ?? 0, failure.retryAt));
    }
    const stop = failure.blocked || failure.retryable === false;
    if (consumer.subscriptionId) {
      if (stop) this.rejectedIds.set(consumer.keys[0], consumer.subscriptionId);
    } else {
      // DWS 的创建限制针对整次多事件操作。明确可重试时额外两次，未知时额外一次。
      this.attempts++;
      this.creationPaused = Boolean(stop) || this.attempts > (failure.retryable === true ? 2 : 1);
    }
  }

  private plan(status: DwsEventStatus, keys: string[]): DwsSubscription[] {
    const now = Date.now();
    return subscriptionPlan(status, keys).filter((part) => {
      if (part.keys.some((key) => (this.startAfter.get(key) ?? 0) > now)) return false;
      return part.id ? this.rejectedIds.get(part.keys[0]) !== part.id : !this.creationPaused;
    });
  }

  private waitForSubscription() {
    this.update('waiting_subscription');
    const now = Date.now();
    const waits = [...this.startAfter.values()].filter((time) => time > now).map((time) => time - now);
    this.schedule(Math.min(this.options.bus.healthDelay(), ...waits));
  }

  private async check() {
    if (this.abort.signal.aborted || this.checking || this.suspended) return;
    if (this.retryAt > Date.now()) return this.schedule(0);
    this.checking = true;
    try {
      if (!this.active()) return;
      await this.closing;
      if (!this.active()) return;
      const exited = this.consumers.filter((consumer) => consumer.exited);
      if (exited.length) {
        await this.release(exited);
        return this.retry();
      }
      const cli = findDingTalkCli();
      if (!cli) return this.retry();
      const status = await this.options.bus.status(this.options.profile);
      if (!this.active()) return;
      if (status.transport === 'reconnecting' || status.transport === 'disconnected') {
        // 旧版留下的总线可能仍在使用已经关闭的回环入口。不要向它添加新消费者。
        // 长时间无法恢复时只撤回本方消费者，让空闲总线自行退出，保留其它应用的进程。
        if (this.disconnected?.pid !== status.busPid) this.disconnected = { pid: status.busPid, since: Date.now() };
        if (Date.now() - this.disconnected.since < 90_000) return this.retry();
        this.update('waiting_bus');
        const detachable = this.consumers.filter((consumer) => consumer.canWithdraw(status));
        if (detachable.length) await this.release(detachable);
        return this.schedule(15_000);
      }
      this.disconnected = undefined;
      if (this.consumers.length && !(await this.verify(status))) return;
      if (!this.active()) return;
      const pending = this.options.keys.filter((key) => !this.consumers.some((consumer) => consumer.keys.includes(key)));
      if (pending.length) await this.connect(cli, status, pending);
      else this.confirm(status);
    } catch (error) {
      if (!this.abort.signal.aborted) this.retry(dwsFailure((error as { stderr?: string })?.stderr));
    } finally {
      if (!this.active() && !this.abort.signal.aborted) {
        // 交接或存储暂停时禁止写入。配置关闭时由 close 统一撤回，避免短暂冻结导致共享订阅被取消。
        this.retry();
      }
      this.checking = false;
      if (this.requested) {
        this.requested = false;
        this.checkNow();
      }
    }
  }

  private async verify(status: DwsEventStatus) {
    const missing = new Map<string, DwsConsumer>();
    const empty: DwsConsumer[] = [];
    for (const consumer of this.consumers) {
      const absent = consumer.missingKeys(status);
      for (const key of absent) missing.set(key, consumer);
      // 必须是同一进程的同一事件连续两次缺失，不能累计两种事件的瞬时异常。
      const confirmed = absent.filter((key) => this.missing.get(key) === consumer);
      if (!confirmed.length) continue;
      consumer.relinquish(confirmed);
      if (!consumer.keys.length) empty.push(consumer);
    }
    this.missing = missing;
    if (!missing.size) return true;
    this.update('reconnecting');
    if (empty.length) await this.release(empty);
    this.schedule(3_000);
    return false;
  }

  private confirm(status: DwsEventStatus) {
    const previous = this.lastBus;
    const peers = this.consumers.flatMap((consumer) => consumer.peers(status));
    const dropped = this.consumers.reduce((total, consumer) => total + consumer.dropped(status), 0);
    this.lastBus = { pid: status.busPid, reconnectCount: status.reconnectCount, peers, dropped };
    // 外部持有方退出又重新订阅时，ID 可能完全没变，不能仅靠当前 active 列表判断期间未掉线。
    const interrupted = previous && (previous.pid !== status.busPid || previous.reconnectCount !== status.reconnectCount || previous.peers.some((peer) => !peers.includes(peer)));
    if (this.state !== 'reconnecting' && (interrupted || dropped > (previous?.dropped ?? 0))) this.options.resume();
    this.failures = 0;
    this.attempts = 0;
    this.creationPaused = false;
    this.rejectedIds.clear();
    this.startAfter.clear();
    if (status.transport === 'connected' || status.transport === 'idle') this.update('connected');
    else this.update('subscribed');
    this.schedule(this.options.bus.healthDelay());
  }

  private async connect(cli: string, status: DwsEventStatus, keys: string[]) {
    const { profile, args, bus, prepare } = this.options;
    let plan = this.plan(status, keys);
    if (!plan.length) return this.waitForSubscription();
    if (prepare && !(await prepare(cli, this.abort.signal))) return this.retry();
    if (!this.active()) return;
    const env = await persistentNetworkProxyEnvironment(ticketEndpoint);
    if (!this.active()) return;
    let unlock: (() => void) | null = null;
    const starting: DwsConsumer[] = [];
    try {
      if (plan.some((part) => !part.id)) {
        unlock = acquireDwsCreationLock();
        if (!unlock) {
          this.update('waiting_subscription');
          return this.schedule(1_500);
        }
        const current = await bus.read(profile);
        if (!this.active()) return;
        if (current.transport === 'disconnected' || current.transport === 'reconnecting') return this.retry();
        plan = this.plan(current, keys);
        if (!plan.length) return this.waitForSubscription();
      }
      for (const subscription of plan) {
        const consumer: DwsConsumer = new DwsConsumer({
          cli,
          profile,
          env,
          subscription,
          args: args ?? [],
          receive: (line) => {
            if (this.active() && this.consumers.includes(consumer)) this.options.receive(line, consumer.keys);
          },
          transport: (state) => {
            if (!this.consumers.includes(consumer)) return;
            if ((state === 'disconnected' || state === 'reconnecting') && this.state !== 'reconnecting') {
              this.update('reconnecting');
              if (!this.checking) this.schedule(3_000);
            } else if (state === 'connected' && this.state !== 'connected' && !this.checking) this.checkNow();
          },
          ended: () => {
            if (!this.consumers.includes(consumer)) return;
            this.update('reconnecting');
            this.checkNow();
          },
        });
        this.consumers.push(consumer);
        starting.push(consumer);
      }
      const results = await Promise.all(starting.map((consumer) => consumer.ready));
      if (!this.active()) return;
      const failed = starting.filter((_, i) => results[i] !== null);
      if (failed.length) {
        results.forEach((failure, i) => {
          if (failure) this.startFailed(starting[i], failure);
        });
        await this.release(failed);
        if (results.some((failure) => failure?.authorizationRequired)) return this.retry({ blocked: true });
        return this.retry();
      }
      if (plan.flatMap((part) => part.keys).length < keys.length) return this.waitForSubscription();
      if (this.state === 'connecting') this.update('subscribed');
      this.schedule(1_000);
    } catch (error) {
      await this.release(starting);
      throw error;
    } finally {
      unlock?.();
    }
  }

  private closing = Promise.resolve();

  private release(previous: DwsConsumer[] = this.consumers): Promise<void> {
    this.missing.clear();
    this.consumers = this.consumers.filter((consumer) => !previous.includes(consumer));
    if (previous.length) this.closing = Promise.all([this.closing, ...previous.map((consumer) => consumer.close())]).then(() => undefined);
    return this.closing;
  }

  close(): Promise<void> {
    this.abort.abort();
    this.unsubscribe();
    clearTimeout(this.timer);
    return this.release();
  }
}
