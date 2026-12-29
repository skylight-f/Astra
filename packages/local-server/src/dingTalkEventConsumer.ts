import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import { dwsFailure, type DwsEventStatus, type DwsFailure } from './dingTalkEventBus.js';

export interface DwsSubscription {
  keys: string[];
  id?: string;
}

/** --subscribe-id 只附着已有订阅，结束时不取消订阅。缺失的多个事件仍按一次创建处理。 */
export function subscriptionPlan(status: DwsEventStatus, keys: string[]): DwsSubscription[] {
  const plan: DwsSubscription[] = [];
  const missing: string[] = [];
  for (const key of keys) {
    const ids = status.subscriptions.get(key) ?? [];
    // 同类订阅的范围不明确时只等待该事件，不妨碍其余事件恢复。
    if (ids.length > 1) continue;
    if (ids.length === 1) plan.push({ keys: [key], id: ids[0] });
    else missing.push(key);
  }
  if (missing.length) plan.push({ keys: missing });
  return plan;
}

interface ConsumerOptions {
  cli: string;
  profile: string;
  env: NodeJS.ProcessEnv;
  subscription: DwsSubscription;
  args: string[];
  receive(line: string): void;
  transport(state: string): void;
  ended(): void;
}

/** 每个消费进程只管理自己收到的事件和退出回执，不向共享总线发送信号。 */
export class DwsConsumer {
  private readonly child: ChildProcessWithoutNullStreams;
  readonly ready: Promise<DwsFailure | null>;
  private closing?: Promise<void>;
  exited = false;

  get keys() {
    return this.options.subscription.keys;
  }

  get subscriptionId() {
    return this.options.subscription.id;
  }

  /** 复用方可随时撤回。创建方退出会退订，不能连带取消仍被其他进程使用的订阅。 */
  canWithdraw(status: DwsEventStatus) {
    if (this.subscriptionId) return true;
    const rows = status.consumers;
    if (!rows || !this.child.pid) return false;
    const ids = new Set(rows.filter((row) => row.pid === this.child.pid).map((row) => row.id));
    return ids.size > 0 && rows.every((row) => row.pid && row.id && (row.pid === this.child.pid || !ids.has(row.id)));
  }

  dropped(status: DwsEventStatus): number {
    return status.consumers?.reduce((total, row) => (row.pid === this.child.pid ? total + row.dropped : total), 0) ?? 0;
  }

  /** 混用不同版本时可能同时有两个创建方。按进程和订阅配对，识别两轮检查间的退出。 */
  peers(status: DwsEventStatus): string[] {
    const rows = status.consumers ?? [];
    const ids = new Set(rows.filter((row) => row.pid === this.child.pid).map((row) => row.id));
    return rows.filter((row) => row.pid !== this.child.pid && ids.has(row.id)).map((row) => row.pid + '/' + row.id);
  }

  constructor(private readonly options: ConsumerOptions) {
    const { cli, profile, subscription, args, env } = options;
    const selection = subscription.id ? ['--subscribe-id', subscription.id] : [...subscription.keys, ...args];
    const child = spawn(cli, ['--profile', profile, 'event', 'consume', ...selection, '--flatten', '--format', 'ndjson'], { cwd: homedir(), windowsHide: true, stdio: 'pipe', env });
    this.child = child;
    child.stdin.on('error', () => {});
    const events = createInterface({ input: child.stdout });
    const diagnostics = createInterface({ input: child.stderr });
    const buffered: string[] = [];
    let ready = false;
    let stderr = '';
    this.ready = new Promise((resolve) => {
      const deadline = setTimeout(() => {
        resolve({});
        void this.close();
      }, 60_000);
      deadline.unref();
      events.on('line', (line) => {
        if (this.closing || !line.trim()) return;
        if (ready) options.receive(line);
        else if (buffered.length < 100) buffered.push(line);
        else {
          resolve({ blocked: true });
          void this.close();
        }
      });
      diagnostics.on('line', (line) => {
        if (this.closing) return;
        if (line.startsWith('[event] transport ')) {
          try {
            const payload = JSON.parse(line.slice('[event] transport '.length)) as { state?: string };
            if (payload.state) options.transport(payload.state);
          } catch {
            // 未识别的生命周期诊断交给下一轮状态查询核对。
          }
        } else if (line.startsWith('[event] ready ') && !ready) {
          clearTimeout(deadline);
          ready = true;
          resolve(null);
          for (const raw of buffered.splice(0)) options.receive(raw);
        } else if (!ready && !line.startsWith('[event] ')) {
          stderr = (stderr + line + '\n').slice(-16_384);
        }
      });
      child.once('error', () => resolve({}));
      child.once('close', () => {
        this.exited = true;
        clearTimeout(deadline);
        events.close();
        diagnostics.close();
        if (!ready) resolve(dwsFailure(stderr));
        else if (!this.closing) options.ended();
      });
    });
  }

  /** 同一消费进程的单聊和群聊 @ 可能只有一项失效，逐项验证远端和本地接收记录。 */
  missingKeys(status: DwsEventStatus) {
    const { keys, id } = this.options.subscription;
    if (this.exited) return keys;
    return keys.filter((key) => !status.consumers?.some((row) => row.pid === this.child.pid && row.events.includes(key) && (!id || row.id === id) && status.subscriptions.get(key)?.includes(row.id)));
  }

  /** 连续确认部分缺失后只交还缺失的事件，保留原进程中仍然健康的订阅。 */
  relinquish(keys: string[]) {
    this.options.subscription.keys = this.keys.filter((key) => !keys.includes(key));
  }

  close(): Promise<void> {
    if (this.exited) return Promise.resolve();
    this.closing ??= new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(signalTimer);
        clearTimeout(deadline);
        this.child.removeListener('close', finish);
        resolve();
      };
      const signalTimer = setTimeout(() => this.child.kill('SIGTERM'), 1_500);
      const deadline = setTimeout(finish, 10_000);
      this.child.once('close', finish);
      this.child.stdin.end();
    });
    return this.closing;
  }
}
