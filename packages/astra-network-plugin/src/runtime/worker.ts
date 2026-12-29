import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fetchNetworkSubscription, parseNetworkSubscriptionWithStats, prepareNetworkRules, resolveNetworkNode, validateNetworkNodes, explainNetworkRule, sameNetworkNodeConfiguration, type NetworkNode } from './policy.js';
import { probeNetworkConnection } from './probe.js';
import { NodeHealth, type Selection } from './nodeHealth.js';
import { NetworkFailover, validHealthTarget, type FailoverSettings } from './failover.js';
import { createNetworkCoreLeaseChannel } from './coreLease.js';
import { NetworkSubscriptionError, subscriptionWireMessage } from './subscriptionErrors.js';
import { NetworkRuntimeError, readNetworkCoreOptions, startNetworkCore, stopPendingNetworkCores, type NetworkCoreOptions, type RunningNetworkCore, type ProxyScope } from './supervisor.js';

type Phase = 'idle' | 'ready' | 'starting' | 'running' | 'stopping' | 'error';
type Rules = { publicDomains: string; enterpriseDomains: string; enterpriseCidrs: string };
type Request = { id: number; action: string; input?: unknown };
type Subscription = { id: string; label: string; url: string | null; nodes: NetworkNode[]; imported: number; skipped: number; duplicates: number; lastRefreshedAt: string | null };
type Profile = { version: 1; subscriptions: Subscription[]; selectedNodeId: string | null; rules: Rules; listenPort: number; scope: ProxyScope; failover: FailoverSettings };
type ActiveConfiguration = { selection: Selection; preferred: Selection; rules: Rules; port: number; scope: ProxyScope; proxy: Record<string, unknown>; compiled: string[] };
interface PrivateParent {
  on(type: 'message', listener: (event: { data: unknown }) => void): void;
  postMessage(value: unknown): void;
}

const parent = (process as NodeJS.Process & { parentPort?: PrivateParent }).parentPort;
if (!parent) throw new Error('网络插件只允许在专用后台进程运行。');
const channel = parent;
const coreLeases = createNetworkCoreLeaseChannel(channel);
const methods = new Set([
  'getState',
  'initializeProfile',
  'loadSubscription',
  'refreshSubscription',
  'renameSubscription',
  'deleteSubscription',
  'loadExample',
  'setRules',
  'setPort',
  'selectNode',
  'probeNodes',
  'cancelProbes',
  'setFailover',
  'setScope',
  'apply',
  'explainRule',
  'testConnection',
  'start',
  'stop',
  'diagnose',
  'shutdown',
]);
const subscriptionDemoUrl = 'https://subscription.astra-demo.invalid/example.yaml';
const invalidSubscriptionDemoUrl = 'https://subscription.astra-demo.invalid/invalid.yaml';
const subscriptionDemoYaml = `proxies:
  - { name: "演示节点 A（仅导入）", type: http, server: proxy-a.example.com, port: 8080 }
  - { name: "演示节点 B（仅导入）", type: socks5, server: proxy-b.example.com, port: 1080 }
  - { name: "应被排除的本地节点", type: http, server: 127.0.0.1, port: 8080 }`;
const emptyRules = (): Rules => ({ publicDomains: '', enterpriseDomains: '', enterpriseCidrs: '' });
const disabledFailover = (): FailoverSettings => ({ enabled: false, target: '' });
const emptyProfile = (): Profile => ({ version: 1, subscriptions: [], selectedNodeId: null, rules: emptyRules(), listenPort: 17890, scope: options?.demo ? 'manual' : 'astra', failover: disabledFailover() });
const demoNode = (): NetworkNode => ({ id: 'demo-loopback', name: '本机合成示例（非真实代理）', type: 'http', config: { name: 'ASTRA_DEMO', type: 'http', server: '127.0.0.1', port: 9 } });
let options: NetworkCoreOptions | undefined;
let startupError: string | undefined;
try {
  options = readNetworkCoreOptions(process.argv);
} catch {
  startupError = '网络核心启动参数无效，无法启用。';
}
let profile = emptyProfile();
let initialized = false;
let phase: Phase = startupError ? 'error' : 'idle';
let errorMessage = startupError;
let active: RunningNetworkCore | undefined;
let applied: ActiveConfiguration | undefined;
let currentOperation: AbortController | undefined;
let tail: Promise<void> = Promise.resolve();
let stopEpoch = 0;
let closing = false;
const pendingIds = new Set<number>();
const subscriptionErrors = new Map<string, string>();
let saveSequence = 0;
const pendingSaves = new Map<number, (ok: boolean) => void>();
const health = new NodeHealth();
const failover = new NetworkFailover(health);
let monitorTimer: ReturnType<typeof setTimeout> | undefined;
let monitoring: AbortController | undefined;

function fields(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!required.length && !optional.length && value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new NetworkRuntimeError('网络插件输入无效。');
  const input = value as Record<string, unknown>;
  if (!required.every((key) => Object.hasOwn(input, key)) || Object.keys(input).some((k) => !required.includes(k) && !optional.includes(k))) throw new NetworkRuntimeError('网络插件不接受额外的配置字段。');
  return input;
}
function label(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 80 || Array.from(value).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) throw new NetworkRuntimeError('请输入 1–80 个字符的订阅名称。');
  return value.trim();
}
function url(value: unknown): string {
  if (typeof value !== 'string' || !value.length || value.length > 4096 || value !== value.trim()) throw new NetworkRuntimeError(subscriptionWireMessage('ADDRESS'));
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || value.includes('#') || (parsed.port && parsed.port !== '443')) throw Error();
  } catch {
    throw new NetworkRuntimeError(subscriptionWireMessage('ADDRESS'));
  }
  if (options?.demo && value !== subscriptionDemoUrl && value !== invalidSubscriptionDemoUrl) throw new NetworkRuntimeError('隔离演示只接受固定示例地址，不访问真实订阅。');
  return value;
}
function port(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1024 || value > 65535) throw new NetworkRuntimeError('本机监听端口必须为 1024–65535 的整数。');
  return value;
}
function scope(value: unknown): ProxyScope {
  if (value !== 'manual' && value !== 'astra' && value !== 'system') throw new NetworkRuntimeError('请选择有效的使用范围。');
  if (options?.demo && value !== 'manual') throw new NetworkRuntimeError('隔离演示不更改网络出口。');
  return value;
}
function failoverOptions(value: unknown, rules: Rules): FailoverSettings {
  const { enabled, target } = fields(value, ['enabled', 'target']);
  if (typeof enabled !== 'boolean' || typeof target !== 'string' || !validHealthTarget(target, rules)) throw new NetworkRuntimeError('请选择已明确放行的公网检查域名。');
  if (options?.demo && enabled) throw new NetworkRuntimeError('隔离演示不支持故障转移。');
  return { enabled, target };
}
function normalizeRules(value: unknown): Rules {
  const input = fields(value, ['publicDomains', 'enterpriseDomains', 'enterpriseCidrs']);
  if (typeof input.publicDomains !== 'string' || typeof input.enterpriseDomains !== 'string' || typeof input.enterpriseCidrs !== 'string') throw new NetworkRuntimeError('网络规则格式无效。');
  try {
    const prepared = prepareNetworkRules({ publicDomains: input.publicDomains, enterpriseDomains: input.enterpriseDomains, enterpriseCidrs: input.enterpriseCidrs });
    return { publicDomains: prepared.publicDomains.join('\n'), enterpriseDomains: prepared.enterpriseDomains.join('\n'), enterpriseCidrs: prepared.enterpriseCidrs.join('\n') };
  } catch {
    throw new NetworkRuntimeError('网络规则无效，请核对公网域名、企业域名和网段格式。');
  }
}
function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 100000) throw new NetworkRuntimeError('订阅记录无效。');
  return value;
}
function selections(p: Profile = profile): Selection[] {
  return p.subscriptions.flatMap((sub) => sub.nodes.map((node) => ({ id: sub.id === 'demo' ? 'demo-loopback' : sub.id + ':' + node.id, subscriptionId: sub.id, node })));
}
function selected(p: Profile = profile): Selection | undefined {
  return selections(p).find((item) => item.id === p.selectedNodeId);
}
function validTimestamp(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) throw new NetworkRuntimeError('订阅记录无效。');
  return value;
}
function validateProfile(value: unknown): Profile {
  if (value === undefined || value === null) return emptyProfile();
  const input = fields(value, ['version', 'subscriptions', 'selectedNodeId', 'rules', 'listenPort'], ['scope', 'failover']);
  if (input.version !== 1 || !Array.isArray(input.subscriptions) || input.subscriptions.length > 20) throw new NetworkRuntimeError('网络插件配置版本或订阅数量无效。');
  const ids = new Set<string>();
  const urls = new Set<string>();
  const subscriptions: Subscription[] = input.subscriptions.map((raw) => {
    const entry = fields(raw, ['id', 'label', 'url', 'nodes', 'imported', 'skipped', 'duplicates', 'lastRefreshedAt']);
    const id = entry.id;
    if (typeof id !== 'string' || !(/^[a-f0-9]{24}$/u.test(id) || id === 'demo') || ids.has(id)) throw new NetworkRuntimeError('订阅标识无效。');
    ids.add(id);
    let nodes: NetworkNode[], privateUrl: string | null;
    if (id === 'demo') {
      if (!options?.demo || entry.url !== null || JSON.stringify(entry.nodes) !== JSON.stringify([demoNode()])) throw new NetworkRuntimeError('生产配置不允许合成示例。');
      nodes = [demoNode()];
      privateUrl = null;
    } else {
      privateUrl = url(entry.url);
      if (urls.has(privateUrl)) throw new NetworkRuntimeError('订阅记录重复。');
      urls.add(privateUrl);
      nodes = validateNetworkNodes(entry.nodes);
    }
    const imported = count(entry.imported);
    if (!nodes.length || nodes.length !== imported) throw new NetworkRuntimeError('订阅节点记录无效。');
    return { id, label: label(entry.label), url: privateUrl, nodes, imported, skipped: count(entry.skipped), duplicates: count(entry.duplicates), lastRefreshedAt: validTimestamp(entry.lastRefreshedAt) };
  });
  if (subscriptions.reduce((sum, s) => sum + s.nodes.length, 0) > 2048) throw new NetworkRuntimeError('订阅节点总数超过上限。');
  const rules = normalizeRules(input.rules);
  // 升级不主动接管既有用户的网络出口。
  const next: Profile = {
    version: 1,
    subscriptions,
    selectedNodeId: typeof input.selectedNodeId === 'string' ? input.selectedNodeId : null,
    rules,
    listenPort: port(input.listenPort),
    scope: input.scope === undefined ? 'manual' : scope(input.scope),
    failover: input.failover === undefined ? disabledFailover() : failoverOptions(input.failover, rules),
  };
  if (input.selectedNodeId !== null && (!next.selectedNodeId || !selected(next))) throw new NetworkRuntimeError('保存的节点选择无效。');
  if (JSON.stringify(next).length > 4_000_000) throw new NetworkRuntimeError('订阅配置大小超过上限。');
  return next;
}
function publicNode(item: Selection) {
  return { id: item.id, name: item.node.name, type: item.node.type, subscriptionId: item.subscriptionId };
}
function isRunning() {
  return Boolean(active && !active.stopped && applied && phase === 'running');
}
function pendingConfiguration() {
  const desired = selected();
  return Boolean(
    isRunning() &&
    (!desired ||
      !applied ||
      desired.id !== applied.preferred.id ||
      !sameNetworkNodeConfiguration(desired.node, applied.preferred.node) ||
      !selections().some((item) => item.id === applied!.selection.id && sameNetworkNodeConfiguration(item.node, applied!.selection.node)) ||
      profile.scope !== applied.scope ||
      JSON.stringify(profile.rules) !== JSON.stringify(applied.rules) ||
      profile.listenPort !== applied.port),
  );
}
function snapshot() {
  const running = isRunning();
  const pending = pendingConfiguration();
  return {
    phase,
    nodes: selections().map((item) => ({ ...publicNode(item), health: health.publicReading(item.id) })),
    probes: health.progress,
    failover: failover.snapshot(profile.failover, running, pending || saveUncertain),
    scope: profile.scope,
    activeScope: running ? applied!.scope : null,
    usingBackup: running && applied!.preferred.id !== applied!.selection.id,
    selectedNodeId: profile.selectedNodeId,
    rules: { ...profile.rules },
    port: running ? active!.port : null,
    listenPort: profile.listenPort,
    subscriptions: profile.subscriptions.map(({ id, label, imported, skipped, duplicates, lastRefreshedAt }) => ({
      id,
      label,
      imported,
      skipped,
      duplicates,
      lastRefreshedAt,
      ...(subscriptionErrors.has(id) ? { error: subscriptionErrors.get(id) } : {}),
    })),
    activeNodeId: running ? applied!.selection.id : null,
    activeNode: running ? publicNode(applied!.selection) : null,
    activeRules: running ? { ...applied!.rules } : null,
    configurationPending: pending,
    ...(errorMessage ? { error: errorMessage } : {}),
  };
}
/** 错误只允许固定文案，订阅地址、节点凭据、核心输出和本机文件路径均不返回。 */
function report(error: unknown, fallback: string) {
  return error instanceof NetworkRuntimeError ? error.message : fallback;
}
function markError(message: string) {
  phase = 'error';
  errorMessage = message;
}
function settleStopped() {
  phase = startupError ? 'error' : selections().length ? 'ready' : 'idle';
  errorMessage = startupError;
}
function settleProfile() {
  if (isRunning()) errorMessage = undefined;
  else if (!active || active.stopped) settleStopped();
}
function preserveSelection(next: Profile): Profile {
  const previous = selected();
  if (!previous) {
    // 仅初次导入选择首个节点；删除/刷新丢失选择后，要求重新人工选择。
    next.selectedNodeId = profile.subscriptions.length === 0 ? (selections(next)[0]?.id ?? null) : null;
    return next;
  }
  const equivalent = selections(next).find((candidate) => candidate.subscriptionId === previous.subscriptionId && sameNetworkNodeConfiguration(candidate.node, previous.node));
  next.selectedNodeId = equivalent?.id ?? null;
  return next;
}
/** 宿主以系统密保确认耐久写入才更新当前配置。超时不伪报成功，拒绝继续写入以免覆盖不确定提交。 */
let saveUncertain = false;
async function persist(next: Profile): Promise<void> {
  if (saveUncertain) throw new NetworkRuntimeError('配置保存结果不确定，请重新打开网络插件后核对。');
  const safe = validateProfile(next);
  const id = ++saveSequence;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const ok = await new Promise<boolean>((resolve, reject) => {
      pendingSaves.set(id, resolve);
      timer = setTimeout(() => {
        saveUncertain = true;
        reject(new NetworkRuntimeError('配置保存未获确认，请重新打开插件后核对。'));
      }, 8000);
      channel.postMessage({ type: 'profile-save', id, value: safe });
    });
    if (!ok) throw new NetworkRuntimeError('无法安全保存网络配置，原配置未变更。');
    const routesChanged =
      JSON.stringify(profile.rules) !== JSON.stringify(safe.rules) || next.subscriptions.length !== profile.subscriptions.length || next.subscriptions.some((sub, index) => sub.nodes !== profile.subscriptions[index]?.nodes);
    if (routesChanged) health.clear();
    if (
      routesChanged ||
      safe.selectedNodeId !== profile.selectedNodeId ||
      safe.scope !== profile.scope ||
      safe.listenPort !== profile.listenPort ||
      safe.failover.enabled !== profile.failover.enabled ||
      safe.failover.target !== profile.failover.target
    )
      failover.reset();
    profile = safe;
    settleProfile();
  } finally {
    if (timer) clearTimeout(timer);
    pendingSaves.delete(id);
  }
}
async function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort: (() => void) | undefined;
  try {
    const cancelled = new Promise<never>((_resolve, reject) => {
      abort = () => reject(new NetworkRuntimeError('网络操作已取消。'));
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    });
    return await Promise.race([work, cancelled]);
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
  }
}
async function stop() {
  health.cancel();
  failover.reset();
  phase = 'stopping';
  errorMessage = undefined;
  try {
    try {
      await coreLeases.release();
    } finally {
      await active?.stop();
      await stopPendingNetworkCores();
    }
    active = undefined;
    applied = undefined;
    settleStopped();
  } catch (error) {
    markError(report(error, '无法确认本机代理已停止，请重试。'));
    throw new NetworkRuntimeError(errorMessage!);
  }
}
async function diagnose() {
  const current = active;
  if (!isRunning() || !current) return { ok: false, message: '当前没有已确认运行的本机 HTTP/SOCKS 代理。' };
  try {
    if (!(await current.health(AbortSignal.timeout(4500)))) throw new NetworkRuntimeError('本机代理健康检查失败。');
    if (active !== current || !isRunning()) return { ok: false, message: '网络代理状态已变化，请重新诊断。' };
    return { ok: true, message: current.authorization ? '本机代理端口与认证正常，未携带凭据的请求已被拒绝。' : '已确认本进程仅在本机回环监听，HTTP、SOCKS5 协议和私有控制面正常。' };
  } catch {
    if (active === current) {
      try {
        await stop();
        markError('本机代理健康检查未完成，已停止代理。');
      } catch {
        markError('本机代理健康检查未完成，且无法确认停止结果。');
      }
    }
    return { ok: false, message: errorMessage ?? '本机代理健康检查未完成。' };
  }
}
async function importSubscription(value: string, signal: AbortSignal) {
  const text = options?.demo ? (value === subscriptionDemoUrl ? subscriptionDemoYaml : 'proxies: [') : await fetchNetworkSubscription(value, signal, profile.rules);
  signal.throwIfAborted();
  const stats = parseNetworkSubscriptionWithStats(text);
  if (!stats.nodes.length) throw new NetworkSubscriptionError(stats.skipped ? 'UNSUPPORTED' : 'EMPTY');
  return { ...stats, lastRefreshedAt: new Date().toISOString() };
}
async function preparedDesired(signal: AbortSignal): Promise<ActiveConfiguration> {
  const selection = selected();
  if (!selection) throw new NetworkRuntimeError('请先读取订阅并选择有效节点。');
  if (options?.demo && selection.subscriptionId !== 'demo') throw new NetworkRuntimeError('订阅演示节点只用于导入；本机演示请先选择合成示例。');
  if (profile.scope !== 'manual' && !profile.rules.publicDomains) throw new NetworkRuntimeError('请先保存允许代理的公网域名。');
  const proxy = options?.demo ? selection.node.config : await resolveNetworkNode(selection.node, profile.rules, signal);
  signal.throwIfAborted();
  return { selection, preferred: selection, rules: { ...profile.rules }, port: profile.listenPort, scope: profile.scope, proxy, compiled: prepareNetworkRules(profile.rules).rules };
}
let coreEpoch = 0;
type SwitchOptions = { verifyTarget?: string; requestId?: number };
async function launch(config: ActiveConfiguration, signal: AbortSignal, { verifyTarget, requestId }: SwitchOptions = {}) {
  const generation = ++coreEpoch;
  const core = await startNetworkCore(options!, coreLeases.launch, config.proxy, config.compiled, config.port, config.scope, signal, () => {
    if (coreEpoch === generation && phase === 'running') {
      markError('网络核心已退出，代理不可用。');
      monitoring?.abort();
      health.cancel();
      applied = undefined;
    }
  });
  if (core.stopped || signal.aborted) throw new NetworkRuntimeError('网络代理尚未启动或已取消。');
  if (verifyTarget) await probeNetworkConnection(core.port, verifyTarget, signal, core.authorization);
  signal.throwIfAborted();
  await abortable(core.activate(requestId), signal);
  if (core.stopped || signal.aborted) throw new NetworkRuntimeError('网络代理尚未启动或已取消。');
  active = core;
  applied = config;
  phase = 'running';
}
async function apply(signal: AbortSignal, requestId: number) {
  if (saveUncertain) throw new NetworkRuntimeError('配置保存结果不确定，请重新打开网络插件后核对。');
  if (active && !active.stopped && !isRunning()) throw new NetworkRuntimeError('旧代理停止状态未确认，请先尝试停止。');
  const wasRunning = isRunning();
  if (wasRunning && !pendingConfiguration() && applied!.preferred.id === applied!.selection.id) return snapshot();
  if (wasRunning && profile.listenPort !== active!.port) throw new NetworkRuntimeError('监听端口已变更，请停止代理后重新启动。');
  // 先完成规则与节点 DNS 校验；失败时仍保持原核心运行。
  const previous = wasRunning ? applied : undefined;
  let desired: ActiveConfiguration;
  try {
    desired = await preparedDesired(signal);
  } catch (error) {
    if (wasRunning) {
      errorMessage = report(error, '新节点校验失败，原代理保持运行。');
    }
    throw new NetworkRuntimeError(errorMessage ?? report(error, '节点校验失败，无法启动代理。'));
  }
  await replaceCore(desired, previous, signal, { requestId });
  failover.reset();
  return snapshot();
}
async function replaceCore(desired: ActiveConfiguration, previous: ActiveConfiguration | undefined, signal: AbortSignal, options: SwitchOptions) {
  health.cancel();
  phase = 'starting';
  errorMessage = undefined;
  try {
    // 不让旧使用范围中的请求在同一端口上带着旧凭据进入另一种监听方式。
    if (active) {
      if (previous && previous.scope !== desired.scope) await coreLeases.release();
      await active.stop();
      active = undefined;
    }
    applied = undefined;
    await stopPendingNetworkCores();
    signal.throwIfAborted();
    await launch(desired, signal, options);
  } catch (error) {
    // 先确认失败的新核心已停止，才允许尝试同端口恢复旧配置。
    try {
      await stopPendingNetworkCores();
      active = undefined;
      applied = undefined;
    } catch {
      await coreLeases.release().catch(() => undefined);
      markError('无法确认代理核心已停止，请重试停止。');
      throw new NetworkRuntimeError(errorMessage!);
    }
    if (signal.aborted) {
      await coreLeases.release();
      settleStopped();
      throw new NetworkRuntimeError('网络代理启动或切换已取消。');
    }
    if (previous) {
      try {
        await launch(previous, signal);
      } catch {
        await stopPendingNetworkCores().catch(() => undefined);
        await coreLeases.release().catch(() => undefined);
        markError('无法恢复旧代理，请停止后重新启动。');
        throw new NetworkRuntimeError(errorMessage!);
      }
      errorMessage = options.verifyTarget !== undefined ? '备用节点校验失败，已恢复原代理。' : report(error, '新配置切换失败。') + '已恢复原代理。';
      throw new NetworkRuntimeError(errorMessage);
    }
    await coreLeases.release().catch(() => undefined);
    markError(report(error, '网络核心启动失败，已尝试清理临时配置。'));
    throw new NetworkRuntimeError(errorMessage!);
  }
}
function getSubscription(id: unknown): Subscription {
  const sub = profile.subscriptions.find((item) => item.id === id);
  if (!sub) throw new NetworkRuntimeError('请选择有效的订阅记录。');
  return sub;
}
/** 与用户命令共用串行队列。巡检阶段让出给用户，已进入同端口切换后只允许停止打断。 */
function scheduleMonitor() {
  clearTimeout(monitorTimer);
  if (closing || saveUncertain || options?.demo || !profile.failover.enabled || !isRunning() || pendingConfiguration() || pendingIds.size || monitoring) return;
  monitorTimer = setTimeout(() => {
    if (pendingIds.size || closing || !isRunning()) return;
    const controller = new AbortController();
    monitoring = controller;
    tail = tail.then(async () => {
      currentOperation = controller;
      const prior = applied;
      const core = active;
      try {
        if (!prior || !core || controller.signal.aborted || !isRunning() || pendingConfiguration()) return;
        await failover.check(core, prior, selections(), profile.failover.target, controller.signal, async ({ selection, proxy }) => {
          if (controller.signal.aborted || pendingIds.size || !isRunning() || active !== core || applied !== prior || pendingConfiguration()) throw new NetworkRuntimeError('故障转移已取消。');
          await replaceCore({ ...prior, selection, proxy }, prior, controller.signal, { verifyTarget: profile.failover.target });
        });
      } catch (error) {
        if (!controller.signal.aborted) errorMessage = report(error, '节点巡检未完成，稍后重试。');
      } finally {
        currentOperation = undefined;
        monitoring = undefined;
        scheduleMonitor();
      }
    });
  }, failover.nextDelay);
  monitorTimer.unref();
}
async function invoke(request: Request, signal: AbortSignal, epoch: number): Promise<unknown> {
  if (request.action === 'getState') return snapshot();
  if (request.action === 'initializeProfile') {
    if (initialized) throw new NetworkRuntimeError('网络配置已初始化。');
    if (!options) throw new NetworkRuntimeError(startupError ?? '网络核心不可用。');
    try {
      profile = validateProfile(request.input);
      initialized = true;
      settleStopped();
      return snapshot();
    } catch {
      markError('已保存的网络配置无法核验，请在宿主恢复或重置配置。');
      throw new NetworkRuntimeError(errorMessage!);
    }
  }
  if (request.action === 'diagnose') {
    fields(request.input, []);
    return diagnose();
  }
  if (request.action === 'stop' || request.action === 'shutdown') {
    fields(request.input, []);
    await stop();
    if (request.action === 'shutdown') {
      profile = emptyProfile();
      subscriptionErrors.clear();
      settleStopped();
    }
    return snapshot();
  }
  if (closing || epoch !== stopEpoch || signal.aborted) throw new NetworkRuntimeError('网络操作已取消。');
  if (!options) throw new NetworkRuntimeError(startupError ?? '网络核心不可用。');
  if (!initialized) throw new NetworkRuntimeError('网络配置尚未初始化。');
  switch (request.action) {
    case 'loadSubscription': {
      const input = fields(request.input, ['url'], ['label']);
      const privateUrl = url(input.url);
      if (profile.subscriptions.length >= 20) throw new NetworkRuntimeError('订阅数量已达上限。');
      if (profile.subscriptions.some((s) => s.url === privateUrl)) throw new NetworkRuntimeError('该订阅已存在，请使用刷新。');
      const name = input.label === undefined ? '订阅 ' + (profile.subscriptions.length + 1) : label(input.label);
      let stats;
      try {
        stats = await importSubscription(privateUrl, signal);
      } catch (error) {
        throw new NetworkRuntimeError(signal.aborted ? subscriptionWireMessage('CANCELLED') : error instanceof NetworkSubscriptionError ? subscriptionWireMessage(error.reason) : '订阅读取失败，原配置未变更。');
      }
      await persist(preserveSelection({ ...profile, subscriptions: [...profile.subscriptions, { id: randomBytes(12).toString('hex'), label: name, url: privateUrl, ...stats }] }));
      return snapshot();
    }
    case 'refreshSubscription': {
      const sub = getSubscription(fields(request.input, ['id']).id);
      if (!sub.url) throw new NetworkRuntimeError('合成示例不需要刷新。');
      let stats;
      try {
        stats = await importSubscription(sub.url, signal);
      } catch (error) {
        const message = signal.aborted ? subscriptionWireMessage('CANCELLED') : error instanceof NetworkSubscriptionError ? subscriptionWireMessage(error.reason) : '订阅刷新失败，旧节点已保留。';
        subscriptionErrors.set(sub.id, message);
        throw new NetworkRuntimeError(message);
      }
      await persist(preserveSelection({ ...profile, subscriptions: profile.subscriptions.map((s) => (s.id === sub.id ? { ...sub, ...stats } : s)) }));
      subscriptionErrors.delete(sub.id);
      return snapshot();
    }
    case 'renameSubscription': {
      const input = fields(request.input, ['id', 'label']),
        sub = getSubscription(input.id);
      await persist({ ...profile, subscriptions: profile.subscriptions.map((s) => (s.id === sub.id ? { ...s, label: label(input.label) } : s)) });
      return snapshot();
    }
    case 'deleteSubscription': {
      const sub = getSubscription(fields(request.input, ['id']).id);
      await persist(preserveSelection({ ...profile, subscriptions: profile.subscriptions.filter((s) => s.id !== sub.id) }));
      subscriptionErrors.delete(sub.id);
      return snapshot();
    }
    case 'loadExample': {
      fields(request.input, []);
      if (!options.demo) throw new NetworkRuntimeError('生产网络插件不支持示例节点。');
      const sub: Subscription = { id: 'demo', label: '本机合成示例', url: null, nodes: [demoNode()], imported: 1, skipped: 0, duplicates: 0, lastRefreshedAt: new Date().toISOString() };
      await persist({ ...profile, subscriptions: [...profile.subscriptions.filter((s) => s.id !== 'demo'), sub], selectedNodeId: 'demo-loopback' });
      return snapshot();
    }
    case 'setRules': {
      const rules = normalizeRules(request.input);
      await persist({ ...profile, rules, failover: validHealthTarget(profile.failover.target, rules) ? profile.failover : disabledFailover() });
      return snapshot();
    }
    case 'setScope':
      await persist({ ...profile, scope: scope(fields(request.input, ['scope']).scope) });
      return snapshot();
    case 'setFailover':
      await persist({ ...profile, failover: failoverOptions(request.input, profile.rules) });
      return snapshot();
    case 'probeNodes': {
      if (options.demo) throw new NetworkRuntimeError('隔离演示不访问外部节点。');
      const { ids } = fields(request.input, ['ids']);
      if (!Array.isArray(ids) || !ids.length || ids.length > 2048 || new Set(ids).size !== ids.length) throw new NetworkRuntimeError('请选择有效的检测节点。');
      if (health.progress) throw new NetworkRuntimeError('已有检测正在进行。');
      const current = new Map(selections().map((item) => [item.id, item]));
      const items = ids.map((id) => {
        const item = typeof id === 'string' && current.get(id);
        if (!item) throw new NetworkRuntimeError('请选择当前订阅中的有效节点。');
        return item;
      });
      const pinned =
        isRunning() && applied && JSON.stringify(applied.rules) === JSON.stringify(profile.rules) && items.some((item) => item.id === applied!.selection.id && sameNetworkNodeConfiguration(item.node, applied!.selection.node))
          ? applied
          : undefined;
      health.start(items, profile.rules, pinned);
      return snapshot();
    }
    case 'cancelProbes':
      fields(request.input, []);
      health.cancel();
      return snapshot();
    case 'setPort':
      await persist({ ...profile, listenPort: port(fields(request.input, ['port']).port) });
      return snapshot();
    case 'selectNode': {
      const { id } = fields(request.input, ['id']);
      if (typeof id !== 'string' || !selections().some((item) => item.id === id)) throw new NetworkRuntimeError('请选择当前订阅中的有效节点。');
      await persist({ ...profile, selectedNodeId: id });
      return snapshot();
    }
    case 'explainRule': {
      const { target } = fields(request.input, ['target']);
      if (typeof target !== 'string' || target.length > 2048) throw new NetworkRuntimeError('请填入有效域名、IP 或网址。');
      try {
        return explainNetworkRule(profile.rules, target);
      } catch {
        throw new NetworkRuntimeError('无法解释此目标，请检查域名或地址。');
      }
    }
    case 'testConnection': {
      const { target } = fields(request.input, ['target']);
      if (options.demo) throw new NetworkRuntimeError('隔离演示不请求外部目标，请使用本机诊断。');
      const core = active;
      const config = applied;
      if (!core || !config || !isRunning()) throw new NetworkRuntimeError('请先启动代理并应用配置。');
      if (typeof target !== 'string' || target.length > 253 || target !== target.trim()) throw new NetworkRuntimeError('请输入完整的公网域名。');
      const hostname = target.toLowerCase();
      let decision;
      try {
        decision = explainNetworkRule(config.rules, hostname);
      } catch {
        throw new NetworkRuntimeError('请输入完整的公网域名。');
      }
      if (decision.action !== 'ASTRA_PUBLIC' || decision.reason !== 'public_domain' || decision.hostname !== hostname) throw new NetworkRuntimeError('连接检查只允许已应用规则明确放行的公网域名。');
      // 检查实际核心拥有监听端口，不向抢占端口的其他本机程序发外部连接请求。
      if (!(await core.health(AbortSignal.any([signal, AbortSignal.timeout(4500)])))) throw new NetworkRuntimeError('无法确认本机代理健康状态，请重新诊断。');
      if (active !== core || applied !== config || !isRunning() || signal.aborted) throw new NetworkRuntimeError('代理状态已变化，连接检查已取消。');
      const result = await probeNetworkConnection(core.port, hostname, signal, core.authorization);
      if (active !== core || applied !== config || !isRunning() || signal.aborted) throw new NetworkRuntimeError('代理状态已变化，连接检查已取消。');
      return result;
    }
    case 'start':
    case 'apply': {
      const input = fields(request.input, ['scope']);
      if (scope(input.scope) !== profile.scope) throw new NetworkRuntimeError('使用范围已变更，请刷新状态。');
      return apply(signal, request.id);
    }
    default:
      throw new NetworkRuntimeError('不支持的网络插件操作。');
  }
}
function send(request: Request, ok: boolean, value: unknown) {
  channel.postMessage(ok ? { id: request.id, ok: true, value } : { id: request.id, ok: false, error: value });
}
channel.on('message', ({ data }) => {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return;
  const message = data as Record<string, unknown>;
  if (coreLeases.receive(message)) return;
  if (message.type === 'profile-save-result') {
    if (typeof message.id === 'number' && typeof message.ok === 'boolean') pendingSaves.get(message.id)?.(message.ok);
    return;
  }
  const request = data as Request;
  if (!Number.isSafeInteger(request.id) || request.id <= 0 || typeof request.action !== 'string') return;
  if (!methods.has(request.action)) {
    send(request, false, '不支持的网络插件操作。');
    return;
  }
  if (pendingIds.has(request.id)) return;
  if (request.action === 'getState') {
    send(request, true, snapshot());
    return;
  }
  if (request.action === 'stop' || request.action === 'shutdown') {
    try {
      fields(request.input, []);
    } catch (error) {
      send(request, false, report(error, '网络插件输入无效。'));
      return;
    }
    stopEpoch++;
    clearTimeout(monitorTimer);
    health.cancel();
    if (request.action === 'shutdown') closing = true;
    currentOperation?.abort();
  } else if (closing) {
    send(request, false, '网络插件正在关闭。');
    return;
  }
  if (phase !== 'starting') monitoring?.abort();
  clearTimeout(monitorTimer);
  const epoch = stopEpoch;
  pendingIds.add(request.id);
  tail = tail.then(async () => {
    const controller = new AbortController();
    currentOperation = controller;
    try {
      const value = await invoke(request, controller.signal, epoch);
      send(request, true, value);
      if (request.action === 'shutdown') void delay(100).then(() => process.exit(0));
    } catch (error) {
      send(request, false, report(error, '网络插件操作失败，请检查状态后重试。'));
    } finally {
      currentOperation = undefined;
      pendingIds.delete(request.id);
      scheduleMonitor();
    }
  });
});
/** 正常结束先停止子进程；宿主不确认退出就不得再次启动。 */
function terminate() {
  if (closing) return;
  closing = true;
  clearTimeout(monitorTimer);
  health.cancel();
  stopEpoch++;
  currentOperation?.abort();
  tail = tail
    .then(async () => {
      await stop();
      process.exit(0);
    })
    .catch(() => undefined);
}
process.once('SIGTERM', terminate);
process.once('SIGINT', terminate);
