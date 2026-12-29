import { connect, isIP } from 'node:net';
import { performance } from 'node:perf_hooks';
import { resolveNetworkNode, type NetworkNode, type NetworkRulesInput } from './policy.js';

export type Selection = { id: string; subscriptionId: string; node: NetworkNode };
export type VerifiedCandidate = { selection: Selection; proxy: Record<string, unknown>; latencyMs: number };
type Reading = { status: 'reachable' | 'timeout' | 'unreachable' | 'unverified'; latencyMs: number | null; checkedAt: number };
const freshnessMs = 5 * 60_000;
const probeTimeoutMs = 4_500;
const concurrency = 6;

// 只连接策略层已固定的公网 IP，绝不在连接时重新解析。计时不含 DNS，也不发协议数据或认证。
function timeHandshake(proxy: Record<string, unknown>, signal: AbortSignal): Promise<number> {
  const host = String(proxy.server);
  const port = Number(proxy.port);
  if (!isIP(host) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error();
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const socket = connect({ host, port, signal });
    socket.once('connect', () => {
      const latency = Math.max(1, Math.round(performance.now() - start));
      socket.destroy();
      resolve(latency);
    });
    socket.once('error', () => {
      socket.destroy();
      reject(new Error());
    });
  });
}

/** 结果只在当前 worker 内存保留。停止批次时，未完成的节点恢复此前读数。 */
export class NodeHealth {
  private readonly readings = new Map<string, Reading>();
  private readonly checking = new Map<string, AbortSignal>();
  private batch?: { controller: AbortController; total: number; completed: number };

  get progress() {
    return this.batch ? { total: this.batch.total, completed: this.batch.completed } : null;
  }
  publicReading(id: string): { status: Reading['status'] | 'checking' | 'unknown' | 'stale'; latencyMs?: number | null; checkedAt?: number } {
    const reading = this.readings.get(id);
    const signal = this.checking.get(id);
    if (signal && !signal.aborted) return { status: 'checking' };
    if (!reading) return { status: 'unknown' };
    return Date.now() - reading.checkedAt > freshnessMs ? { ...reading, status: 'stale' } : reading;
  }
  priority(id: string) {
    const reading = this.publicReading(id);
    return reading.status === 'reachable' ? reading.latencyMs! : reading.status === 'unknown' || reading.status === 'stale' ? 10_000 : 20_000;
  }
  cancel() {
    this.batch?.controller.abort();
    this.batch = undefined;
  }
  clear() {
    this.cancel();
    this.readings.clear();
  }

  async measure(selection: Selection, rules: NetworkRulesInput, signal: AbortSignal, pinned?: Record<string, unknown>): Promise<VerifiedCandidate | null> {
    if (signal.aborted) return null;
    const { id } = selection;
    const timeout = AbortSignal.timeout(probeTimeoutMs);
    const combined = AbortSignal.any([signal, timeout]);
    let proxy = pinned;
    this.checking.set(id, signal);
    try {
      proxy ??= await resolveNetworkNode(selection.node, rules, combined);
      const latencyMs = await timeHandshake(proxy, combined);
      if (signal.aborted) return null;
      // 手动批次可能与巡检重叠。只让最后发起的检查更新列表，巡检仍使用自己的结果。
      if (this.checking.get(id) === signal) this.readings.set(id, { status: 'reachable', checkedAt: Date.now(), latencyMs });
      return { selection, proxy, latencyMs };
    } catch {
      if (!signal.aborted && this.checking.get(id) === signal) this.readings.set(id, { status: timeout.aborted ? 'timeout' : proxy ? 'unreachable' : 'unverified', checkedAt: Date.now(), latencyMs: null });
      return null;
    } finally {
      if (this.checking.get(id) === signal) this.checking.delete(id);
    }
  }

  start(items: Selection[], rules: NetworkRulesInput, active?: { selection: Selection; proxy: Record<string, unknown> }) {
    const batch = { controller: new AbortController(), total: items.length, completed: 0 };
    this.batch = batch;
    void this.scan(items, rules, batch.controller.signal, active).finally(() => {
      if (this.batch === batch) this.batch = undefined;
    });
  }

  async scan(items: Selection[], rules: NetworkRulesInput, signal: AbortSignal, active?: { selection: Selection; proxy: Record<string, unknown> }) {
    let cursor = 0;
    const results: VerifiedCandidate[] = [];
    const next = async () => {
      while (!signal.aborted && cursor < items.length) {
        const item = items[cursor++]!;
        const result = await this.measure(item, rules, signal, active?.selection.id === item.id ? active.proxy : undefined);
        if (result) results.push(result);
        if (this.batch?.controller.signal === signal) this.batch.completed++;
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, next));
    return results.sort((a, b) => a.latencyMs - b.latencyMs);
  }
}
