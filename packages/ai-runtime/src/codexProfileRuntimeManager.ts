import type {
  CodexAccountRateLimitsSnapshot,
  CodexAccountSnapshot,
  CodexAccountUsageSnapshot,
  CodexAppServerEvent,
  CodexAppServerManager,
  CodexCapabilitiesSnapshot,
  CodexChatGptLogin,
  CodexChatGptLoginStatus,
  CodexRuntimeActivationInput,
  CodexRpcRetryProgress,
  ExternalAgentImportEvent,
} from './codexAppServerManager.js';

export interface CodexManagedProfile {
  id: string;
  home: string;
  expectedAccountScopeId: string | null;
}
export interface CodexThreadOwner {
  profileId: string;
  accountScopeId: string;
}
export interface CodexRuntimeProfileRegistry {
  defaultProfileId: string;
  getActiveProfileId(): string;
  /** 即使附加档尚未启动，也不得把新会话放入共享历史。 */
  hasAdditionalProfiles?(): boolean;
  resolveProfile(id: string): CodexManagedProfile | null;
  lookupThreadOwner(threadId: string): CodexThreadOwner | null;
  rememberThreadOwner(threadId: string, owner: CodexThreadOwner): void | Promise<void>;
}
export interface CodexProfileRuntimeOperations {
  inspectProfile(profileId: string, options?: { refresh?: boolean }): Promise<CodexAccountSnapshot | null>;
  checkProfileAccount(profileId: string, input: CodexRuntimeActivationInput): Promise<CodexAccountSnapshot>;
  closeUnboundProfile(profileId: string): Promise<void>;
  activateProfile(profileId: string, input: CodexRuntimeActivationInput): Promise<CodexCapabilitiesSnapshot>;
  ensureProfileThreadStartReady(profileId: string, input?: CodexRuntimeActivationInput, expectedAccountScopeId?: string): Promise<string>;
  readyGenerationForProfile(profileId: string): string | null;
  beginProfileLogin(profileId: string, input: CodexRuntimeActivationInput, beforeLogin: () => void): Promise<CodexChatGptLogin>;
  pollProfileLogin(profileId: string, input: { generationId: string; loginId: string }): Promise<CodexChatGptLoginStatus>;
  cancelProfileLogin(profileId: string, input: { generationId: string; loginId: string }): Promise<void>;
  logoutProfile(profileId: string, input?: CodexRuntimeActivationInput): Promise<void>;
  isProfileInUse(profileId: string): boolean;
  readProfileRateLimits(profileId: string): Promise<CodexAccountRateLimitsSnapshot>;
  readProfileUsage(profileId: string): Promise<CodexAccountUsageSnapshot>;
  refreshProfileUsage(profileId: string, input?: CodexRuntimeActivationInput): Promise<{ account: CodexAccountSnapshot; limits: CodexAccountRateLimitsSnapshot | null; usage: CodexAccountUsageSnapshot | null }>;
  resolveThreadAccountScopeId(threadId: string): string | null;
  profileIdForGeneration(generationId: string): string | null;
  closeAdditionalProfiles(): Promise<void>;
}
type ProfileEntry = {
  profileId: string;
  home: string;
  manager: CodexAppServerManager;
  operations: number;
  authOperation: boolean;
  login: CodexChatGptLogin | null;
  lastLoginStatus: CodexChatGptLoginStatus | null;
  unsubscribe: Array<() => void>;
};

const invalid = (code: string, message: string): Error => Object.assign(new Error(message), { code });
const unavailable = () => invalid('ASTRA_CODEX_PROFILE_UNAVAILABLE', 'Codex 登录档不可用，请选择或恢复原登录档。');
const wrongAccount = () => invalid('ASTRA_CODEX_PROFILE_ACCOUNT_CHANGED', 'Codex 登录档的官方账号无法核验或已更换；不能继续原会话。');
const busy = () => invalid('ASTRA_CODEX_PROFILE_BUSY', 'Codex 存在运行中的工作或登录操作，请先结束后再修改账号。');
const unsupported = () => invalid('ASTRA_CODEX_PROFILE_UNSUPPORTED', '独立 Codex 登录档暂不支持此宿主级操作。');

/** 每个登录档持有原有世代管理器；只由持久线程归属和精确世代决定路由。 */
export function createCodexProfileRuntimeManager(registry: CodexRuntimeProfileRegistry, factory: (profile: CodexManagedProfile, isolated: boolean) => CodexAppServerManager, legacyManager?: CodexAppServerManager): CodexAppServerManager {
  const entries = new Map<string, ProfileEntry>();
  const owners = new Map<string, CodexThreadOwner>();
  const verifiedCapabilities = new Map<string, CodexCapabilitiesSnapshot>();
  const uncertainOwners = new Set<string>();
  // 官方附加档返回的未核验子线程绝不能退回旧默认；只在确切的创建回执或父子证明后解除。
  const unverifiedExtraThreads = new Map<string, string>();
  const listeners = new Set<(event: CodexAppServerEvent) => void | Promise<void>>();
  const retryListeners = new Set<(event: CodexRpcRetryProgress) => void>();
  const importListeners = new Set<(event: ExternalAgentImportEvent) => void>();
  let activation: CodexRuntimeActivationInput | null = null;
  let history: Parameters<NonNullable<CodexAppServerManager['configureOfficialHistory']>>[0] | undefined;
  let switching = false;
  let closing = false;
  let closePromise: Promise<void> | null = null;

  function profile(id: string): CodexManagedProfile {
    const resolved = registry.resolveProfile(id);
    if (!resolved || resolved.id !== id) throw unavailable();
    return resolved;
  }
  function owner(threadId: string): CodexThreadOwner | null {
    if (uncertainOwners.has(threadId)) throw unavailable();
    const durable = registry.lookupThreadOwner(threadId);
    const cached = owners.get(threadId);
    if (cached && (!durable || durable.profileId !== cached.profileId || durable.accountScopeId !== cached.accountScopeId)) throw unavailable();
    if (!durable && unverifiedExtraThreads.has(threadId)) throw unavailable();
    return durable ?? null;
  }
  function holdUnverifiedChild(id: string, profileId: string): void {
    if (id && !registry.lookupThreadOwner(id) && !unverifiedExtraThreads.has(id)) unverifiedExtraThreads.set(id, profileId);
  }
  function childExposable(id: string, profileId: string, accountScopeId: string | undefined): boolean {
    const binding = registry.lookupThreadOwner(id);
    if (!binding) holdUnverifiedChild(id, profileId);
    return Boolean(accountScopeId && binding?.profileId === profileId && binding.accountScopeId === accountScopeId && !uncertainOwners.has(id));
  }
  function sanitizeChildEvent(event: CodexAppServerEvent, profileId: string, scope: string | undefined): CodexAppServerEvent | null {
    if (!event.params || typeof event.params !== 'object' || Array.isArray(event.params)) return event;
    const filterItem = (item: unknown): unknown | null => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
      const value = item as Record<string, unknown>;
      const next = { ...value };
      if (typeof value.agentThreadId === 'string' && !childExposable(value.agentThreadId, profileId, scope)) return null;
      if (Array.isArray(value.receiverThreadIds)) next.receiverThreadIds = value.receiverThreadIds.filter((id): id is string => typeof id === 'string' && childExposable(id, profileId, scope));
      if (value.agentsStates && typeof value.agentsStates === 'object' && !Array.isArray(value.agentsStates)) {
        next.agentsStates = Object.fromEntries(Object.entries(value.agentsStates).filter(([id]) => childExposable(id, profileId, scope)));
      }
      return next;
    };
    const original = event.params as Record<string, unknown>;
    const checked = filterItem(original);
    if (checked === null) return null;
    const params = checked as Record<string, unknown>;
    if (params.item) {
      const item = filterItem(params.item);
      if (item === null) return null;
      params.item = item;
    }
    if (params.turn && typeof params.turn === 'object') {
      const turn = params.turn as Record<string, unknown>;
      if (Array.isArray(turn.items)) params.turn = { ...turn, items: turn.items.map(filterItem).filter((item) => item !== null) };
    }
    return { ...event, params };
  }
  function entry(id: string, create = true): ProfileEntry {
    if (closing) throw unavailable();
    const resolved = profile(id);
    const existing = entries.get(id);
    if (existing) {
      if (existing.home !== resolved.home) throw unavailable();
      return existing;
    }
    if (!create) throw unavailable();
    if ([...entries.values()].some((e) => e.home === resolved.home)) throw unavailable();
    const manager = id === registry.defaultProfileId && legacyManager ? legacyManager : factory(resolved, id !== registry.defaultProfileId);
    const next: ProfileEntry = { profileId: id, home: resolved.home, manager, operations: 0, authOperation: false, login: null, lastLoginStatus: null, unsubscribe: [] };
    entries.set(id, next);
    if (id === registry.defaultProfileId && history) manager.configureOfficialHistory?.(history);
    next.unsubscribe.push(
      manager.subscribe((event) => {
        if (id !== registry.defaultProfileId && (event.method === 'account/updated' || event.method === 'account/login/completed')) verifiedCapabilities.delete(id);
        const params = event.params && typeof event.params === 'object' ? (event.params as Record<string, unknown>) : {};
        const threadId = typeof params.threadId === 'string' ? params.threadId : typeof (params.thread as { id?: unknown } | undefined)?.id === 'string' ? (params.thread as { id: string }).id : null;
        let binding: CodexThreadOwner | null = null;
        if (threadId) {
          try {
            binding = owner(threadId);
            if (!binding && id !== registry.defaultProfileId) {
              holdUnverifiedChild(threadId, id);
              return;
            }
            if (binding && binding.profileId !== id) return;
          } catch {
            return;
          }
        }
        const exposed = id === registry.defaultProfileId ? event : sanitizeChildEvent(event, id, binding?.accountScopeId);
        if (!exposed) return;
        return Promise.allSettled([...listeners].map((listener) => Promise.resolve().then(() => listener(exposed)))).then(() => undefined);
      }),
      manager.subscribeRpcRetries((event) => {
        for (const listener of retryListeners) listener(event);
      }),
      manager.subscribeExternalAgentImport((event) => {
        for (const listener of importListeners) listener(event);
      }),
    );
    return next;
  }
  const activeId = () => registry.getActiveProfileId();
  const multiProfile = () => Boolean(registry.hasAdditionalProfiles?.() || activeId() !== registry.defaultProfileId);
  const activeEntry = () => entry(activeId());
  const generationEntry = (generationId: string) => [...entries.values()].find((e) => e.manager.hasGeneration(generationId));
  function liveLogin(e: ProfileEntry): CodexChatGptLogin | null {
    if (e.login && !e.manager.hasGeneration(e.login.generationId)) {
      e.lastLoginStatus = { generationId: e.login.generationId, loginId: e.login.loginId, status: 'failed', error: '官方登录实例已退出，请重新登录。' };
      e.login = null;
    }
    return e.login;
  }
  const activeWork = (e: ProfileEntry) =>
    e.operations > 0 || e.authOperation || Boolean(liveLogin(e)) || e.manager.listRuntimeGenerations().some((g) => g.state === 'starting' || g.state === 'restarting' || g.activeThreadCount > 0 || g.pendingRequestCount > 0);
  const isProfileInUse = (id: string) => {
    const e = entries.get(id);
    return Boolean(e && activeWork(e));
  };
  function activationFor(e: ProfileEntry, input?: CodexRuntimeActivationInput): CodexRuntimeActivationInput {
    const selected = input ?? activation;
    if (!selected) throw unavailable();
    if (e.profileId === registry.defaultProfileId) return selected;
    // 独立登录档不得使用共享 daemon 或外部配置目录。
    return { commandPath: selected.commandPath, ...(selected.requireFreshModels ? { requireFreshModels: true } : {}) };
  }
  function rememberActivation(input: CodexRuntimeActivationInput): void {
    // 某条历史线程仅提供当前已确认的二进制与配置路径，不代表用户关闭了原有远程接管。
    activation = { ...input, ...(input.remoteControl === undefined && activation?.remoteControl !== undefined ? { remoteControl: activation.remoteControl } : {}) };
  }
  async function ready(e: ProfileEntry, input?: CodexRuntimeActivationInput): Promise<CodexCapabilitiesSnapshot> {
    // 桌面注入的旧管理器可能已经就绪，但 Core 尚未重新提供启动参数。已有连接可安全沿用；
    // 未就绪时不从路径或环境猜测参数，不隐式启动另一个账号。
    if (!input && !activation) {
      const state = e.manager.getState();
      if (state.type === 'ready') return state.capabilities;
      throw unavailable();
    }
    const result = await e.manager.ensureReady(activationFor(e, input));
    return result;
  }
  async function freshAccount(e: ProfileEntry): Promise<CodexAccountSnapshot> {
    const scope = await e.manager.readAccount({ preferCached: false, allowCachedOnTransportFailure: false, refreshToken: false });
    return scope;
  }
  async function verify(e: ProfileEntry, expected?: string): Promise<CodexAccountSnapshot> {
    const scope = await freshAccount(e);
    const configured = profile(e.profileId).expectedAccountScopeId;
    const required = configured ?? (e.profileId === registry.defaultProfileId ? expected : undefined);
    const verifiedScope = scope.verifiedAccountScopeId;
    if (!scope.signedIn || scope.accountType !== 'chatgpt' || scope.identityVerified !== true || !required || verifiedScope !== required || (expected && verifiedScope !== expected)) throw wrongAccount();
    return scope;
  }
  /** 独立档能力只在已绑定身份与同代次再次核验后才可发布给模型选择器。 */
  async function verifiedModels(e: ProfileEntry, capability: CodexCapabilitiesSnapshot): Promise<CodexCapabilitiesSnapshot> {
    if (e.profileId === registry.defaultProfileId) return capability;
    verifiedCapabilities.delete(e.profileId);
    const account = await verify(e);
    if (account.generationId !== capability.generationId || !e.manager.hasGeneration(capability.generationId)) throw wrongAccount();
    verifiedCapabilities.set(e.profileId, capability);
    return capability;
  }
  async function verifyDefaultNewThread(e: ProfileEntry): Promise<CodexAccountSnapshot> {
    const account = await freshAccount(e);
    if (!account.signedIn || account.accountType !== 'chatgpt' || account.identityVerified !== true || !account.verifiedAccountScopeId) throw wrongAccount();
    return account;
  }
  async function operation<T>(e: ProfileEntry, perform: () => Promise<T>, allowAuth = false): Promise<T> {
    if (switching || closing || (!allowAuth && (e.authOperation || liveLogin(e)))) throw busy();
    e.operations += 1;
    try {
      return await perform();
    } finally {
      e.operations -= 1;
    }
  }
  const legacyUnbound = (e: ProfileEntry, expected?: string) => e.profileId === registry.defaultProfileId && !expected && !profile(e.profileId).expectedAccountScopeId;
  async function scoped<T>(e: ProfileEntry, perform: () => Promise<T>, expected?: string): Promise<T> {
    return operation(e, async () => {
      await ready(e);
      if (!legacyUnbound(e, expected)) await verify(e, expected);
      return perform();
    });
  }
  async function thread<T>(threadId: string, perform: (manager: CodexAppServerManager) => Promise<T>, mode: 'write' | 'read' | 'interrupt' = 'write', expectedScope?: string): Promise<T> {
    const binding = owner(threadId);
    if (expectedScope && (binding ? binding.accountScopeId !== expectedScope : multiProfile())) throw wrongAccount();
    const id = binding?.profileId ?? registry.defaultProfileId;
    if (!binding && history?.ownsThread(threadId) && mode === 'write' && multiProfile()) throw wrongAccount();
    const e = entry(id);
    if (mode === 'interrupt') return perform(e.manager);
    if (!binding && mode === 'read') {
      // 旧共享历史仍可在原始默认目录查看；不能把它派发给当前新账号。
      return operation(e, async () => {
        await ready(e);
        return perform(e.manager);
      });
    }
    return operation(e, async () => {
      await ready(e);
      if (expectedScope && !binding) {
        // 单账号官方历史沿用既有目录，核验身份但不补写旧线程归属。
        await verify(e, expectedScope);
      } else if (!legacyUnbound(e, binding?.accountScopeId)) {
        const account = await verify(e, binding?.accountScopeId);
        if (!binding) await bind(threadId, e, account.accountScopeId);
      }
      return perform(e.manager);
    });
  }
  async function bind(threadId: string, e: ProfileEntry, accountScopeId: string): Promise<void> {
    const identity = { profileId: e.profileId, accountScopeId };
    try {
      if (uncertainOwners.has(threadId)) throw unavailable();
      const provisional = unverifiedExtraThreads.get(threadId);
      if (provisional && provisional !== e.profileId) throw wrongAccount();
      const previous = registry.lookupThreadOwner(threadId);
      const cached = owners.get(threadId);
      if (cached && (!previous || previous.profileId !== cached.profileId || previous.accountScopeId !== cached.accountScopeId)) throw unavailable();
      if (previous && (previous.profileId !== identity.profileId || previous.accountScopeId !== identity.accountScopeId)) throw wrongAccount();
      await registry.rememberThreadOwner(threadId, identity);
      const saved = registry.lookupThreadOwner(threadId);
      if (!saved || saved.profileId !== identity.profileId || saved.accountScopeId !== identity.accountScopeId) throw unavailable();
      owners.set(threadId, identity);
      unverifiedExtraThreads.delete(threadId);
    } catch (error) {
      // Provider 已建立原生线程但绑定未确认时，即使内存后续收到通知也不得改走另一账号。
      uncertainOwners.add(threadId);
      throw error;
    }
  }

  async function login(profileId: string, input: CodexRuntimeActivationInput, beforeLogin?: () => void): Promise<CodexChatGptLogin> {
    const e = entry(profileId);
    if (activeWork(e) || switching) throw busy();
    e.authOperation = true;
    verifiedCapabilities.delete(e.profileId);
    try {
      await ready(e, input);
      beforeLogin?.();
      const receipt = await e.manager.startChatGptLogin();
      e.lastLoginStatus = null;
      e.login = receipt;
      return receipt;
    } finally {
      e.authOperation = false;
    }
  }
  async function poll(profileId: string, input: { generationId: string; loginId: string }): Promise<CodexChatGptLoginStatus> {
    const e = entry(profileId, false);
    liveLogin(e);
    if (e.lastLoginStatus?.loginId === input.loginId && e.lastLoginStatus.generationId === input.generationId) return e.lastLoginStatus;
    if (!e.login || e.login.loginId !== input.loginId || e.login.generationId !== input.generationId || !e.manager.hasGeneration(input.generationId)) throw unavailable();
    const status = await e.manager.readChatGptLoginStatus(input);
    if (status.status !== 'pending') {
      e.lastLoginStatus = status;
      e.login = null;
    }
    return status;
  }
  async function cancel(profileId: string, input: { generationId: string; loginId: string }): Promise<void> {
    const e = entry(profileId, false);
    if (!e.login || e.login.loginId !== input.loginId || e.login.generationId !== input.generationId || !e.manager.hasGeneration(input.generationId)) throw unavailable();
    e.authOperation = true;
    verifiedCapabilities.delete(e.profileId);
    try {
      await e.manager.cancelChatGptLogin({ loginId: input.loginId });
      e.lastLoginStatus = { ...input, status: 'failed', error: '用户取消登录。' };
      e.login = null;
    } finally {
      e.authOperation = false;
    }
  }
  async function logout(profileId: string, input?: CodexRuntimeActivationInput): Promise<void> {
    const e = entry(profileId);
    if (activeWork(e) || switching) throw busy();
    e.authOperation = true;
    verifiedCapabilities.delete(e.profileId);
    try {
      if (input) rememberActivation(input);
      await ready(e, input);
      await e.manager.logoutAccount();
    } finally {
      e.authOperation = false;
      e.manager.invalidateAccountState();
    }
  }
  async function quota<T>(id: string, fetch: (manager: CodexAppServerManager) => Promise<T>): Promise<T> {
    const e = entry(id);
    return operation(e, async () => {
      await ready(e);
      const account = legacyUnbound(e) ? await freshAccount(e) : await verify(e);
      if (!account.signedIn) throw wrongAccount();
      const result = await fetch(e.manager);
      const confirmed = legacyUnbound(e) ? await freshAccount(e) : await verify(e, account.accountScopeId);
      if (confirmed.accountScopeId !== account.accountScopeId) throw wrongAccount();
      if (confirmed.generationId !== account.generationId) throw wrongAccount();
      return result;
    });
  }
  function defaultForHostOperation(): ProfileEntry {
    if (activeId() !== registry.defaultProfileId) throw unsupported();
    return activeEntry();
  }
  const api: CodexAppServerManager & CodexProfileRuntimeOperations = {
    configureOfficialHistory(value) {
      history = value;
      entries.get(registry.defaultProfileId)?.manager.configureOfficialHistory?.(value);
    },
    async ensureOfficialThreadReady(threadId) {
      if (owner(threadId) || !history?.ownsThread(threadId)) return null;
      const e = entry(registry.defaultProfileId);
      await ready(e);
      return e.manager.ensureOfficialThreadReady?.(threadId) ?? null;
    },
    async withOfficialThreadLease(threadId, perform) {
      if (owner(threadId) || !history?.ownsThread(threadId)) return perform();
      if (multiProfile()) throw wrongAccount();
      const e = entry(registry.defaultProfileId);
      return e.manager.withOfficialThreadLease?.(threadId, perform) ?? perform();
    },
    async ensureOfficialThreadStartReady(input) {
      if (!history || activeId() !== registry.defaultProfileId || multiProfile()) return null;
      return activeEntry().manager.ensureOfficialThreadStartReady?.(input) ?? null;
    },
    async inspectProfile(id, options = {}) {
      const e = entries.get(id);
      if (!e) return null;
      try {
        return options.refresh ? await freshAccount(e) : await e.manager.readAccount({ cachedOnly: true });
      } catch {
        return null;
      }
    },
    async checkProfileAccount(id, input) {
      const e = entry(id);
      return operation(e, async () => {
        // 仅用户显式核验时可唤起休眠账号，不替换已有运行实例或切换默认账号。
        if (e.manager.getState().type !== 'ready') await ready(e, input);
        return freshAccount(e);
      });
    },
    async closeUnboundProfile(id) {
      if (id === registry.defaultProfileId || id === activeId() || profile(id).expectedAccountScopeId) throw wrongAccount();
      const e = entries.get(id);
      if (!e) return;
      if (activeWork(e)) throw busy();
      e.authOperation = true;
      try {
        await e.manager.close();
        for (const unsubscribe of e.unsubscribe) unsubscribe();
        verifiedCapabilities.delete(id);
        entries.delete(id);
      } finally {
        e.authOperation = false;
      }
    },
    readyGenerationForProfile(id) {
      const state = entries.get(id)?.manager.getState();
      return state?.type === 'ready' ? state.generationId : null;
    },
    async ensureProfileThreadStartReady(id, input, expectedScope) {
      const e = entry(id);
      return operation(e, async () => {
        if (input) rememberActivation(input);
        const capability = await ready(e);
        if (e.profileId !== registry.defaultProfileId) {
          if (expectedScope && profile(id).expectedAccountScopeId !== expectedScope) throw wrongAccount();
          await verifiedModels(e, capability);
        } else if (expectedScope || multiProfile()) {
          const account = await verifyDefaultNewThread(e);
          if (account.generationId !== capability.generationId || (expectedScope && account.verifiedAccountScopeId !== expectedScope)) throw wrongAccount();
        }
        return capability.generationId;
      });
    },
    async activateProfile(id, input) {
      if (switching || [...entries.values()].some(activeWork)) throw busy();
      switching = true;
      try {
        const e = entry(id);
        const capability = await ready(e, input);
        await verifiedModels(e, capability);
        rememberActivation(input);
        return capability;
      } finally {
        switching = false;
      }
    },
    beginProfileLogin: login,
    pollProfileLogin: poll,
    cancelProfileLogin: cancel,
    logoutProfile: logout,
    isProfileInUse,
    readProfileRateLimits: (id) => quota(id, (manager) => manager.readAccountRateLimits()),
    readProfileUsage: (id) => quota(id, (manager) => manager.readAccountUsage()),
    async refreshProfileUsage(id, input) {
      const e = entry(id);
      return operation(e, async () => {
        // 只有显式刷新入口允许启动该登录档；列表/缓存观察从不启动。
        if (input) rememberActivation(input);
        await ready(e, input);
        const account = legacyUnbound(e) ? await freshAccount(e) : await verify(e);
        if (!account.signedIn) throw wrongAccount();
        const [limitsResult, usageResult] = await Promise.allSettled([e.manager.readAccountRateLimits(), e.manager.readAccountUsage()]);
        const limits = limitsResult.status === 'fulfilled' ? limitsResult.value : null;
        const usage = usageResult.status === 'fulfilled' ? usageResult.value : null;
        const after = legacyUnbound(e) ? await freshAccount(e) : await verify(e, account.accountScopeId);
        if (after.accountScopeId !== account.accountScopeId || after.generationId !== account.generationId || (limits && limits.generationId !== account.generationId) || (usage && usage.generationId !== account.generationId))
          throw wrongAccount();
        return { account, limits, usage };
      });
    },
    resolveThreadAccountScopeId(threadId) {
      try {
        return owner(threadId)?.accountScopeId ?? null;
      } catch {
        return null;
      }
    },
    profileIdForGeneration(generationId) {
      return generationEntry(generationId)?.profileId ?? null;
    },
    async ensureReady(input) {
      rememberActivation(input);
      const e = activeEntry();
      return operation(e, async () => verifiedModels(e, await ready(e, input)));
    },
    async activateFreshGeneration(input) {
      const e = activeEntry();
      if ([...entries.values()].some(activeWork)) throw busy();
      rememberActivation(input);
      return operation(e, async () => verifiedModels(e, await (e.manager.activateFreshGeneration?.(activationFor(e, input)) ?? ready(e, input))));
    },
    refreshModels(generationId) {
      const e = generationId ? generationEntry(generationId) : activeEntry();
      if (!e) return Promise.reject(unavailable());
      if (e.profileId === registry.defaultProfileId) return e.manager.refreshModels(generationId);
      return operation(e, async () => {
        verifiedCapabilities.delete(e.profileId);
        const before = await verify(e);
        const result = await e.manager.refreshModels(generationId);
        if (result.generationId !== before.generationId) throw wrongAccount();
        return verifiedModels(e, result);
      });
    },
    async readAccount(input) {
      const id = activeId();
      if (id === registry.defaultProfileId) return activeEntry().manager.readAccount(input);
      const e = entries.get(id);
      if (!e) throw unavailable();
      // 被动目录只能观察缓存，显式读取禁止用传输故障前的旧登录快照冒充本次身份。
      const snapshot = await e.manager.readAccount(input?.cachedOnly ? input : { ...input, preferCached: false, allowCachedOnTransportFailure: false });
      const expected = profile(id).expectedAccountScopeId;
      if (snapshot.signedIn && (!expected || snapshot.identityVerified !== true || snapshot.accountType !== 'chatgpt' || snapshot.accountScopeId !== expected)) throw wrongAccount();
      return snapshot;
    },
    readAccountRateLimits() {
      const e = activeEntry();
      return legacyUnbound(e) ? e.manager.readAccountRateLimits() : api.readProfileRateLimits(e.profileId);
    },
    readAccountUsage() {
      const e = activeEntry();
      return legacyUnbound(e) ? e.manager.readAccountUsage() : api.readProfileUsage(e.profileId);
    },
    startChatGptLogin() {
      if (activeId() !== registry.defaultProfileId) return Promise.reject(unsupported());
      if (!activation) return Promise.reject(unavailable());
      return login(activeId(), activation);
    },
    readChatGptLoginStatus(input) {
      const e = generationEntry(input.generationId);
      if (!e || e.profileId !== registry.defaultProfileId) return Promise.reject(unavailable());
      if (e.profileId === registry.defaultProfileId && !e.login && !e.lastLoginStatus) return e.manager.readChatGptLoginStatus(input);
      return poll(e.profileId, input);
    },
    cancelChatGptLogin(input) {
      if (activeId() !== registry.defaultProfileId) return Promise.reject(unsupported());
      const e = entries.get(registry.defaultProfileId);
      if (!e?.login) return entries.get(registry.defaultProfileId)?.manager.cancelChatGptLogin(input) ?? Promise.reject(unavailable());
      if (e.login.loginId !== input.loginId) return Promise.reject(unavailable());
      return cancel(e.profileId, e.login);
    },
    logoutAccount() {
      if (activeId() !== registry.defaultProfileId) return Promise.reject(unsupported());
      return logout(activeId());
    },
    invalidateAccountState() {
      entries.get(activeId())?.manager.invalidateAccountState();
    },
    startThread(input) {
      const e = entry(input.profileId ?? activeId());
      return operation(e, async () => {
        await ready(e);
        if (history && e.profileId === registry.defaultProfileId) e.manager.setOfficialHistoryNewThreadEnabled?.(!multiProfile());
        if (legacyUnbound(e)) {
          // 既有单账号能力保持原样；共享官方历史不以受管登录档账号推测身份。
          const strict = multiProfile();
          const before = strict ? await verifyDefaultNewThread(e) : await freshAccount(e).catch(() => null);
          if (input.expectedAccountScopeId && before?.verifiedAccountScopeId !== input.expectedAccountScopeId) throw wrongAccount();
          if (multiProfile() && (!before?.signedIn || before.accountType !== 'chatgpt' || before.identityVerified !== true || !before.verifiedAccountScopeId)) throw wrongAccount();
          const result = await e.manager.startThread(input);
          const generation = e.manager.generationForThread(result.id);
          if ((strict || multiProfile()) && (!before?.signedIn || before.accountType !== 'chatgpt' || before.identityVerified !== true || !before.verifiedAccountScopeId || generation !== before.generationId)) {
            uncertainOwners.add(result.id);
            throw wrongAccount();
          }
          if (before?.signedIn && before.verifiedAccountScopeId && generation === before.generationId) {
            const after = await freshAccount(e).catch(() => null);
            if (after?.verifiedAccountScopeId === before.verifiedAccountScopeId && after.generationId === generation && (!multiProfile() || (after.signedIn && after.accountType === 'chatgpt' && after.identityVerified === true)))
              await bind(result.id, e, before.verifiedAccountScopeId);
            else {
              uncertainOwners.add(result.id);
              throw wrongAccount();
            }
          }
          return result;
        }
        const account = await verify(e, input.expectedAccountScopeId);
        const result = await e.manager.startThread(input);
        const after = await verify(e, account.accountScopeId).catch((error) => {
          uncertainOwners.add(result.id);
          throw error;
        });
        if (after.generationId !== account.generationId) {
          uncertainOwners.add(result.id);
          throw wrongAccount();
        }
        await bind(result.id, e, account.accountScopeId);
        return result;
      });
    },
    resumeThread(input) {
      return thread(input.threadId, (manager) => manager.resumeThread(input));
    },
    archiveThread: (input) => thread(input.threadId, (manager) => manager.archiveThread(input)),
    unarchiveThread: (input) => thread(input.threadId, (manager) => manager.unarchiveThread(input)),
    deleteThread: (input) => thread(input.threadId, (manager) => manager.deleteThread?.(input) ?? Promise.reject(unsupported())),
    readThread: (input) => thread(input.threadId, (manager) => manager.readThread(input), 'read'),
    sampleThread: (input) => thread(input.threadId, (manager) => manager.sampleThread?.(input) ?? Promise.reject(unsupported())),
    listThreads(input) {
      const parent = input.ancestorThreadId ?? input.parentThreadId;
      if (parent) {
        const binding = owner(parent);
        if (!binding || binding.profileId === registry.defaultProfileId) return thread(parent, (manager) => manager.listThreads(input), 'read');
        const e = entry(binding.profileId, false);
        if (e.manager.getState().type !== 'ready') return Promise.reject(unavailable());
        return operation(e, async () => {
          const before = await verify(e, binding.accountScopeId);
          const page = await e.manager.listThreads(input);
          const after = await verify(e, binding.accountScopeId);
          if (after.generationId !== before.generationId) throw wrongAccount();
          // 原生子线程的列表不是 Astra 创建回执；未有耐久归属或明确直接父子关系就不展示。
          // 未核验的返回身份仅在运行时隔离，绝不在 GET 查询中写入新归属或转回默认账号。
          const data = page.data.filter((record) => {
            if (record.id === parent) return false;
            const exposable = childExposable(record.id, e.profileId, binding.accountScopeId);
            return exposable && record.parentThreadId === parent;
          });
          return { ...page, data };
        });
      }
      const id = activeId();
      if (id === registry.defaultProfileId) {
        const e = activeEntry();
        return scoped(e, () => e.manager.listThreads(input));
      }
      const e = entry(id, false);
      if (e.manager.getState().type !== 'ready') return Promise.reject(unavailable());
      return operation(e, async () => {
        const account = await verify(e);
        const page = await e.manager.listThreads(input);
        const after = await verify(e, account.accountScopeId);
        if (after.generationId !== account.generationId) throw wrongAccount();
        return { ...page, data: page.data.filter((record) => childExposable(record.id, e.profileId, account.accountScopeId)) };
      });
    },
    readThreadGoal: (input) => thread(input.threadId, (manager) => manager.readThreadGoal(input), 'read'),
    setThreadGoal: (input) => thread(input.threadId, (manager) => manager.setThreadGoal(input)),
    clearThreadGoal: (input) => thread(input.threadId, (manager) => manager.clearThreadGoal(input)),
    listThreadTurns: (input) => thread(input.threadId, (manager) => manager.listThreadTurns(input), 'read'),
    listThreadItems: (input) => thread(input.threadId, (manager) => manager.listThreadItems(input), 'read'),
    listSkills: (input) => activeEntry().manager.listSkills(input),
    compactThread: (input) => thread(input.threadId, (manager) => manager.compactThread(input)),
    setThreadCollaborationMode: (input) => thread(input.threadId, (manager) => manager.setThreadCollaborationMode(input)),
    startTurn: (input) => thread(input.threadId, (manager) => manager.startTurn(input), 'write', input.expectedAccountScopeId),
    steerTurn: (input) => thread(input.threadId, (manager) => manager.steerTurn(input), 'write', input.expectedAccountScopeId),
    interruptTurn: (input) => thread(input.threadId, (manager) => manager.interruptTurn(input), 'interrupt'),
    async respondToServerRequest(input) {
      const e = generationEntry(input.generationId);
      if (!e) throw unavailable();
      await scoped(e, () => e.manager.respondToServerRequest(input));
    },
    readRemoteControlStatus: () => entry(registry.defaultProfileId).manager.readRemoteControlStatus(),
    enableRemoteControl: (input) => defaultForHostOperation().manager.enableRemoteControl(input),
    disableRemoteControl: (input) => defaultForHostOperation().manager.disableRemoteControl(input),
    startRemoteControlPairing: (input) => defaultForHostOperation().manager.startRemoteControlPairing(input),
    readRemoteControlPairingStatus: (input) => defaultForHostOperation().manager.readRemoteControlPairingStatus(input),
    listRemoteControlClients: (input) => defaultForHostOperation().manager.listRemoteControlClients(input),
    revokeRemoteControlClient: (input) => defaultForHostOperation().manager.revokeRemoteControlClient(input),
    detectExternalAgentConfig: (input) => defaultForHostOperation().manager.detectExternalAgentConfig(input),
    startExternalAgentImport: (input) => defaultForHostOperation().manager.startExternalAgentImport(input),
    readExternalAgentImportHistories: () => defaultForHostOperation().manager.readExternalAgentImportHistories(),
    subscribeExternalAgentImport(listener) {
      importListeners.add(listener);
      return () => importListeners.delete(listener);
    },
    subscribeRpcRetries(listener) {
      retryListeners.add(listener);
      return () => retryListeners.delete(listener);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState() {
      const id = activeId();
      const state = entries.get(id)?.manager.getState();
      if (!state) return { type: 'idle' };
      if (id === registry.defaultProfileId || state.type !== 'ready') return state;
      const capability = verifiedCapabilities.get(id);
      return capability?.generationId === state.generationId ? { ...state, capabilities: capability } : { type: 'idle' };
    },
    hasGeneration: (id) => Boolean(generationEntry(id)),
    capabilitiesForGeneration: (id) => {
      const e = generationEntry(id);
      if (!e) return null;
      if (e.profileId === registry.defaultProfileId) return e.manager.capabilitiesForGeneration(id);
      const capability = verifiedCapabilities.get(e.profileId);
      return capability?.generationId === id ? capability : null;
    },
    generationForThread(threadId) {
      try {
        const id = owner(threadId)?.profileId ?? registry.defaultProfileId;
        return entries.get(id)?.manager.generationForThread(threadId) ?? null;
      } catch {
        return null;
      }
    },
    listRuntimeGenerations() {
      return [...entries.values()].flatMap((e) => e.manager.listRuntimeGenerations().map((snapshot) => ({ ...snapshot, active: snapshot.active && e.profileId === activeId() })));
    },
    async runExclusiveMaintenance(perform) {
      if (entries.size > 1 || [...entries.values()].some(activeWork)) throw busy();
      const e = activeEntry();
      if (!e.manager.runExclusiveMaintenance) throw unsupported();
      return e.manager.runExclusiveMaintenance(perform);
    },
    async prepareForShutdown() {
      closing = true;
      await Promise.all([...entries.values()].filter((e) => e.manager !== legacyManager).map((e) => e.manager.prepareForShutdown()));
    },
    closeAdditionalProfiles() {
      return api.close();
    },
    close() {
      if (closePromise) return closePromise;
      closing = true;
      closePromise = Promise.all([...entries.values()].filter((e) => e.manager !== legacyManager).map((e) => e.manager.close())).then(() => {
        for (const e of entries.values()) for (const unsubscribe of e.unsubscribe) unsubscribe();
        entries.clear();
        listeners.clear();
        retryListeners.clear();
        importListeners.clear();
      });
      return closePromise;
    },
  };
  // 注入的旧管理器可能已在桌面宿主中就绪；先订阅其事件，但不启动或读取任何凭据。
  if (legacyManager) entry(registry.defaultProfileId);
  return api;
}
