import { NodeHealth, type Selection, type VerifiedCandidate } from './nodeHealth.js';
import { explainNetworkRule, type NetworkRulesInput } from './policy.js';
import { probeNetworkConnection } from './probe.js';
import type { RunningNetworkCore } from './supervisor.js';

export type FailoverSettings = { enabled: boolean; target: string };
type ActiveNode = { selection: Selection; rules: NetworkRulesInput; proxy: Record<string, unknown> };
type Result = 'waiting' | 'checking' | 'healthy' | 'failed' | 'localError' | 'searching' | 'noCandidate' | 'switching' | 'rollback';
const intervalMs = 30_000;
const threshold = 3;
const cooldownMs = 120_000;

export function validHealthTarget(target: string, rules: NetworkRulesInput) {
  if (!target) return true;
  if (target.length > 253 || !rules.publicDomains.split('\n').some((domain) => domain.replace(/^\./u, '') === target)) return false;
  try {
    const decision = explainNetworkRule(rules, target);
    return decision.hostname === target && decision.reason === 'public_domain' && decision.action === 'ASTRA_PUBLIC';
  } catch {
    return false;
  }
}

/** 只有后台巡检才累计连续失败。列表手动检测和 HTTPS 单次检查都不会自行切换。 */
export class NetworkFailover {
  private failures = 0;
  private failure: 'tcp' | 'https' | null = null;
  private checkedAt: number | null = null;
  private retryAt = 0;
  private status: Result = 'waiting';
  private lastSwitch: { from: string; to: string; at: number } | null = null;
  private readonly excludedUntil = new Map<string, number>();

  constructor(private readonly health: NodeHealth) {}

  reset() {
    this.failures = 0;
    this.failure = null;
    this.checkedAt = null;
    this.retryAt = 0;
    this.status = 'waiting';
    this.lastSwitch = null;
    this.excludedUntil.clear();
  }
  get nextDelay() {
    return Math.min(intervalMs, Math.max(1000, (this.checkedAt ?? 0) + intervalMs - Date.now()));
  }
  snapshot(settings: FailoverSettings, running: boolean, paused: boolean) {
    const status = !settings.enabled ? 'off' : paused ? 'paused' : !running && this.status !== 'switching' ? 'waiting' : this.status;
    return { ...settings, status, checkedAt: this.checkedAt, failures: this.failures, failure: this.failure, threshold, intervalMs, retryAt: this.retryAt, lastSwitch: this.lastSwitch };
  }

  async check(core: RunningNetworkCore, active: ActiveNode, selections: Selection[], target: string, signal: AbortSignal, switchTo: (candidate: VerifiedCandidate) => Promise<void>) {
    const previous = this.status;
    let failure: 'tcp' | 'https' = 'tcp';
    const reachable = async () => {
      // 实际在用的是已固定的地址。DNS 轮询到另一个 IP 不能证明当前核心的出口正常。
      failure = 'tcp';
      if (!(await this.health.measure(active.selection, active.rules, signal, active.proxy))) return false;
      if (!target) return true;
      failure = 'https';
      return probeNetworkConnection(core.port, target, signal, core.authorization).then(
        () => true,
        () => false,
      );
    };
    const healthy = () => {
      this.checkedAt = Date.now();
      this.failures = 0;
      this.failure = null;
      this.status = 'healthy';
    };
    this.status = 'checking';
    try {
      const local = await core.health(AbortSignal.any([signal, AbortSignal.timeout(4500)]));
      if (signal.aborted || core.stopped) return;
      if (!local) {
        this.failure = null;
        this.status = 'localError';
        this.checkedAt = Date.now();
        this.failures = 0;
        return;
      }
      const ok = await reachable();
      if (signal.aborted || core.stopped) return;
      if (ok) return healthy();
      this.status = 'failed';
      this.failure = failure;
      // 唤醒或长时间中断后重新计数，避免用过期的失败记录触发切换。
      if (this.checkedAt && Date.now() - this.checkedAt > intervalMs * 3) this.failures = 0;
      this.checkedAt = Date.now();
      this.failures = Math.min(threshold, this.failures + 1);
      if (this.failures < threshold || this.checkedAt < this.retryAt) return;

      this.health.cancel();
      this.status = 'searching';
      const eligible = selections.filter((item) => item.subscriptionId === active.selection.subscriptionId && item.id !== active.selection.id && (this.excludedUntil.get(item.id) ?? 0) < Date.now());
      eligible.sort((a, b) => this.health.priority(a.id) - this.health.priority(b.id));
      // 大订阅有总时限，未测过的节点下轮优先于失败的节点。只使用本轮实测得到的固定地址。
      const [candidate] = await this.health.scan(eligible, active.rules, AbortSignal.any([signal, AbortSignal.timeout(12_000)]));
      if (signal.aborted || core.stopped) return;
      if (!candidate) {
        this.status = 'noCandidate';
        this.retryAt = Date.now() + cooldownMs;
        return;
      }
      if (await reachable()) return healthy();
      if (signal.aborted || core.stopped) return;
      this.failure = failure;
      this.status = 'switching';
      try {
        await switchTo(candidate);
        this.lastSwitch = { from: active.selection.id, to: candidate.selection.id, at: Date.now() };
        this.excludedUntil.set(active.selection.id, Date.now() + cooldownMs);
        healthy();
      } catch {
        this.excludedUntil.set(candidate.selection.id, Date.now() + 300_000);
        this.status = 'rollback';
      }
      this.retryAt = Date.now() + cooldownMs;
    } finally {
      if (signal.aborted && ['checking', 'searching'].includes(this.status)) this.status = previous;
      if (this.status === 'searching' || this.status === 'checking') this.status = 'failed';
    }
  }
}
