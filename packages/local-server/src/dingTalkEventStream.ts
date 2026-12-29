import { findDingTalkCli } from './dingTalkCalendarSource.js';
import { acquireDwsCreationLock, dwsFailure, type DingTalkEventBus, type DwsEventStatus, type DwsFailure } from './dingTalkEventBus.js';
import { DwsConsumer, subscriptionPlan } from './dingTalkEventConsumer.js';
import { persistentNetworkProxyEnvironment } from './networkProxyRuntime.js';

type StreamState = 'connecting' | 'subscribed' | 'connected' | 'reconnecting' | 'unavailable';

interface StreamOptions {
  bus: DingTalkEventBus;
  profile: string;
  keys: string[];
  args?: string[];
  active(): boolean;
  prepare?(cli: string, signal: AbortSignal): Promise<boolean>;
  receive(line: string): void;
  changed(state: StreamState): void;
  resume(): void;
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
  private attempts = 0;
  private failures = 0;
  private missing = new Set<DwsConsumer>();
  private lastBus?: { pid: number; reconnectCount: number; peers: number[]; dropped: number };
  private disconnectedSince = 0;
  private state: StreamState = 'connecting';

  constructor(private readonly options: StreamOptions) {
    this.unsubscribe = options.bus.onResume((reauthorized) => {
      if (this.suspended && !reauthorized) return;
      this.checkNow(reauthorized);
      if (this.active()) options.resume();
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
    if (this.suspended) {
      this.suspended = false;
      this.attempts = 0;
      this.update('connecting');
    }
    if (this.checking) this.requested = true;
    else this.schedule(0);
  }

  private retry(failure: DwsFailure = {}, creating = false) {
    if (this.abort.signal.aborted || this.suspended) return;
    if (failure.retryAt) this.retryAt = Math.max(this.retryAt, failure.retryAt);
    // 创建订阅遵守 DWS 的 0/2/1 预算。读状态的网络故障和已就绪后的断流不消耗创建预算。
    const limit = failure.retryable === true ? 2 : 1;
    if (creating) this.attempts++;
    if (failure.blocked || (creating && (failure.retryable === false || this.attempts > limit))) {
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
      if (!cli) return this.retry({ blocked: true });
      const status = await this.options.bus.status(this.options.profile);
      if (!this.active()) return;
      if (status.transport === 'reconnecting' || status.transport === 'disconnected') {
        // 旧版留下的总线可能仍在使用已经关闭的回环入口。不要向它添加新消费者。
        // 长时间无法恢复时只撤回本方消费者，让空闲总线自行退出，保留其它应用的进程。
        this.disconnectedSince ||= Date.now();
        if (Date.now() - this.disconnectedSince > 90_000 && this.consumers.length) await this.release();
        return this.retry();
      }
      this.disconnectedSince = 0;
      const pending = this.options.keys.filter((key) => !this.consumers.some((consumer) => consumer.keys.includes(key)));
      if (pending.length) await this.connect(cli, status, pending);
      else await this.verify(status);
    } catch (error) {
      if (!this.abort.signal.aborted) this.retry(dwsFailure((error as { stderr?: string })?.stderr));
    } finally {
      if (!this.active() && !this.abort.signal.aborted) {
        await this.release();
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
    const stale = this.consumers.filter((consumer) => !consumer.matches(status));
    if (stale.length) {
      // 两次必须是同一个接收进程缺失，不能把单聊和群聊 @ 的短暂异常累计在一起。
      this.update('reconnecting');
      const confirmed = stale.filter((consumer) => this.missing.has(consumer));
      this.missing = new Set(stale);
      if (!confirmed.length) return this.schedule(3_000);
      await this.release(confirmed);
      return this.retry();
    }
    this.missing.clear();
    const previous = this.lastBus;
    const peers = this.consumers.flatMap((consumer) => consumer.peers(status));
    const dropped = this.consumers.reduce((total, consumer) => total + consumer.dropped(status), 0);
    this.lastBus = { pid: status.busPid, reconnectCount: status.reconnectCount, peers, dropped };
    // 外部持有方退出又重新订阅时，ID 可能完全没变，不能仅靠当前 active 列表判断期间未掉线。
    const interrupted = previous && (previous.pid !== status.busPid || previous.reconnectCount !== status.reconnectCount || previous.peers.some((pid) => !peers.includes(pid)));
    if (this.state !== 'reconnecting' && (interrupted || dropped > (previous?.dropped ?? 0))) this.options.resume();
    this.failures = 0;
    this.attempts = 0;
    if (status.transport === 'connected' || status.transport === 'idle') this.update('connected');
    else this.update('subscribed');
    this.schedule(this.options.bus.healthDelay());
  }

  private async connect(cli: string, status: DwsEventStatus, keys: string[]) {
    const { profile, args, bus, prepare } = this.options;
    if (prepare && !(await prepare(cli, this.abort.signal))) return this.retry({ blocked: true });
    if (!this.active()) return;
    const env = await persistentNetworkProxyEnvironment(ticketEndpoint);
    if (!this.active()) return;
    let plan = subscriptionPlan(status, keys);
    let unlock: (() => void) | null = null;
    const starting: DwsConsumer[] = [];
    try {
      if (plan.some((part) => !part.id)) {
        unlock = acquireDwsCreationLock();
        if (!unlock) return this.schedule(1_500);
        const current = await bus.read(profile);
        if (!this.active()) return;
        if (current.transport === 'disconnected' || current.transport === 'reconnecting') return this.retry();
        plan = subscriptionPlan(current, keys);
      }
      for (const subscription of plan) {
        const consumer: DwsConsumer = new DwsConsumer({
          cli,
          profile,
          env,
          subscription,
          args: args ?? [],
          receive: (line) => {
            if (this.active() && this.consumers.includes(consumer)) this.options.receive(line);
          },
          transport: (state) => {
            if (!this.consumers.includes(consumer)) return;
            if ((state === 'disconnected' || state === 'reconnecting') && this.state !== 'reconnecting') {
              this.update('reconnecting');
              if (!this.checking) this.schedule(3_000);
            } else if (state === 'connected' && this.state !== 'connected') this.checkNow();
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
      const failures = results.filter((result): result is DwsFailure => result !== null);
      if (failures.length) {
        await this.release(starting.filter((_, i) => results[i] !== null));
        this.retry(
          {
            blocked: failures.some((failure) => failure.blocked || failure.retryable === false),
            retryable: failures.every((failure) => failure.retryable) ? true : undefined,
            retryAt: Math.max(...failures.map((failure) => failure.retryAt ?? 0)),
          },
          true,
        );
        return;
      }
      if (this.state !== 'reconnecting') this.update('subscribed');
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
