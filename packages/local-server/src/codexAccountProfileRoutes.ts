import type { FastifyInstance, FastifyReply } from 'fastify';
import { codexAccountUsername } from '@astra/ai-runtime';
import type { CodexAccountSnapshot, CodexAccountRateLimitsSnapshot, CodexAccountUsageSnapshot, CodexChatGptLogin, CodexChatGptLoginStatus, CodexRuntimeActivationInput, CodexCapabilitiesSnapshot } from '@astra/ai-runtime';
import { CodexAccountProfileRegistry, CodexAccountProfileError, normalizeProfileLabel, validProfileId } from './codexAccountProfiles.js';
import { CodexPublicCommandApplicationService, codexPublicCommandHttpError, codexPublicCommandTypes, type CodexPublicCommandType } from './codexPublicCommandApplication.js';

export interface CodexAccountProfileRuntime {
  inspectProfile(profileId: string, options?: { refresh?: boolean }): Promise<CodexAccountSnapshot | null>;
  activateProfile(profileId: string, input: CodexRuntimeActivationInput): Promise<CodexCapabilitiesSnapshot>;
  checkProfileAccount(profileId: string, input: CodexRuntimeActivationInput): Promise<CodexAccountSnapshot>;
  closeUnboundProfile(profileId: string): Promise<void>;
  beginProfileLogin(profileId: string, input: CodexRuntimeActivationInput, beforeLogin: () => void): Promise<CodexChatGptLogin>;
  pollProfileLogin(profileId: string, input: LoginIdentity): Promise<CodexChatGptLoginStatus>;
  cancelProfileLogin(profileId: string, input: LoginIdentity): Promise<void>;
  logoutProfile(profileId: string, input?: CodexRuntimeActivationInput): Promise<void>;
  isProfileInUse(profileId: string): boolean;
  profileIdForGeneration(generationId: string): string | null;
  refreshProfileUsage(profileId: string, input?: CodexRuntimeActivationInput): Promise<{ account: CodexAccountSnapshot; limits: CodexAccountRateLimitsSnapshot | null; usage: CodexAccountUsageSnapshot | null }>;
}
interface LoginIdentity {
  generationId: string;
  loginId: string;
}
interface ProfileUsageSnapshot {
  profileId: string;
  accountScopeId: string;
  updatedAt: string;
  limits: CodexAccountRateLimitsSnapshot | null;
  usage: CodexAccountUsageSnapshot | null;
}
const base = '/api/codex/account-profiles';
const scopeId = (id?: string) => (id === undefined ? 'codex-account-profiles' : `codex-account-profile:${id}`);
const fail = (message: string, statusCode = 409) => new CodexAccountProfileError('ASTRA_CODEX_PROFILE_OPERATION_REJECTED', message, statusCode);
const runtimeFailure = () => new CodexAccountProfileError('ASTRA_CODEX_PROFILE_RUNTIME_UNAVAILABLE', 'Codex 账号操作未能完成，请核对当前账号状态后再试。', 503);
const verifiedIdentity = (account: CodexAccountSnapshot): boolean => (account as CodexAccountSnapshot & { identityVerified?: boolean }).identityVerified === true;
const parseId = (value: unknown): string => {
  if (!validProfileId(value)) throw fail('账号标识无效。', 400);
  return value;
};
function exact(input: Record<string, unknown>, keys: string[]): void {
  if (Object.keys(input).length !== keys.length || keys.some((key) => !Object.hasOwn(input, key))) throw fail('账号操作参数无效。', 400);
}
function loginIdentity(input: Record<string, unknown>): LoginIdentity {
  exact(input, ['generationId', 'loginId']);
  const { generationId, loginId } = input;
  if (typeof generationId !== 'string' || typeof loginId !== 'string' || !/^[a-zA-Z0-9:_-]{1,256}$/u.test(generationId) || !/^[a-zA-Z0-9:_-]{1,256}$/u.test(loginId)) throw fail('登录请求标识无效。', 400);
  return { generationId, loginId };
}

/** 仅接受受本机服务认证及既有 durable command ledger 管理的显式账号操作。 */
export function registerCodexAccountProfileRoutes(options: {
  server: FastifyInstance;
  application: CodexPublicCommandApplicationService;
  registry: CodexAccountProfileRegistry;
  runtime: CodexAccountProfileRuntime;
  activationInput(): CodexRuntimeActivationInput;
  readOnly: boolean;
  onActivated?(profileId: string): void;
  onLoggedOut?(profileId: string): void;
  now(): Date;
}): void {
  const { server, application, registry, runtime } = options;
  const usageCache = new Map<string, ProfileUsageSnapshot>();
  const pendingLogins = new Map<string, CodexChatGptLogin & { startedAt: number }>();
  const finishedLogins = new Map<string, CodexChatGptLoginStatus>();
  const completedLogins = new Map<string, CodexChatGptLoginStatus>();
  const mutations = new Set<string>();
  let registryBusy = false;
  const sameLogin = (left: LoginIdentity | undefined, right: LoginIdentity): boolean => left?.generationId === right.generationId && left.loginId === right.loginId;
  const generationAvailable = (id: string, login: LoginIdentity): boolean => runtime.profileIdForGeneration(login.generationId) === id;
  function expireMissingGeneration(id: string): void {
    const pending = pendingLogins.get(id);
    const evidence = finishedLogins.get(id);
    const login = pending ?? (evidence?.status === 'succeeded' && !sameLogin(completedLogins.get(id), evidence) ? evidence : undefined);
    if (!login || generationAvailable(id, login)) return;
    // 仅清理内存中已不属于此档的运行代次，不冒充官方已取消，也不改凭据。
    pendingLogins.delete(id);
    finishedLogins.set(id, { generationId: login.generationId, loginId: login.loginId, status: 'failed', error: '官方授权运行实例已退出，请重新登录。' });
  }
  function openLogin(id: string): LoginIdentity | undefined {
    expireMissingGeneration(id);
    const pending = pendingLogins.get(id);
    const evidence = finishedLogins.get(id);
    return pending ?? (evidence?.status === 'succeeded' && !sameLogin(completedLogins.get(id), evidence) ? evidence : undefined);
  }

  function sendError(reply: FastifyReply, error: unknown): unknown {
    const known = codexPublicCommandHttpError(error);
    if (known) return reply.code(known.statusCode).send(known.payload);
    if (error instanceof CodexAccountProfileError) return reply.code(error.statusCode).send({ error: error.code, message: error.message });
    const safe = runtimeFailure();
    return reply.code(safe.statusCode).send({ error: safe.code, message: safe.message });
  }
  function assertUsable(id: string): void {
    registry.requireProfile(id);
    if (!registry.resolveProfile(id)) throw fail('账号配置的独立目录不可用，请检查本机配置。', 503);
  }
  async function safeRuntime<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof CodexAccountProfileError) throw error;
      const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
      if (code === 'ASTRA_CODEX_PROFILE_BUSY') throw fail('账号仍有运行中的任务，请等待结束后操作。');
      if (code === 'ASTRA_CODEX_PROFILE_ACCOUNT_CHANGED') throw fail('账号身份已变化，请重新核对登录后再发送。');
      if (code === 'ASTRA_CODEX_PROFILE_UNSUPPORTED') throw fail('当前 Codex 环境不支持该账号操作。');
      // 不将官方底层错误（可能携带路径、授权 URL 或凭据）写进回执。
      throw runtimeFailure();
    }
  }
  async function list(includeUsername = false) {
    const profiles = await Promise.all(
      registry
        .list()
        .filter((p) => p.removedAt === null)
        .map(async ({ expectedAccountScopeId, logoutRequired, ...profile }) => {
          // 所有显式授权都先置待退出标记；成功退出或尚未授权的独立档才可显示未登录。
          let account: CodexAccountSnapshot | null = null;
          let status: 'ready' | 'signed_out' | 'unavailable' | 'unknown' | 'signing_in' = 'unknown';
          try {
            if (!options.readOnly) {
              if (!registry.resolveProfile(profile.id)) status = 'unavailable';
              else if (openLogin(profile.id)) status = 'signing_in';
              else {
                account = await runtime.inspectProfile(profile.id);
                if (account) status = account.signedIn ? 'ready' : 'signed_out';
                else if (!profile.isDefault && !logoutRequired) status = 'signed_out';
              }
            }
          } catch {
            status = 'unavailable';
          }
          const scopeMatches = account?.signedIn && (profile.isDefault || (verifiedIdentity(account) && expectedAccountScopeId !== null && expectedAccountScopeId === account.accountScopeId));
          if (status === 'ready' && !scopeMatches) status = 'unavailable';
          const username = scopeMatches && includeUsername ? account?.[codexAccountUsername] : undefined;
          const login = !options.readOnly ? openLogin(profile.id) : undefined;
          return {
            ...profile,
            status,
            draft: !profile.isDefault && !expectedAccountScopeId,
            needsLogout: logoutRequired,
            ...(username ? { username } : scopeMatches && account?.maskedEmail ? { maskedEmail: account.maskedEmail } : {}),
            ...(scopeMatches && account?.workspaceName ? { workspaceName: account.workspaceName } : {}),
            planType: scopeMatches ? (account?.planType ?? null) : null,
            accountScopeId: scopeMatches ? (account?.accountScopeId ?? null) : null,
            ...(login ? { pendingLogin: { generationId: login.generationId, loginId: login.loginId } } : {}),
          };
        }),
    );
    return { activeProfileId: registry.getActiveProfileId(), profiles };
  }
  // 只清理从未绑定过身份的草稿。未知结果保留供用户核验，不主动注销任何账号。
  async function discardDraft(id: string): Promise<boolean> {
    const p = registry.requireProfile(id);
    if (p.isDefault || p.expectedAccountScopeId || registry.getActiveProfileId() === id || openLogin(id) || runtime.isProfileInUse(id)) return false;
    if (p.logoutRequired) {
      const account = await runtime.inspectProfile(id, { refresh: true });
      if (!account || account.signedIn) return false;
    }
    await safeRuntime(() => runtime.closeUnboundProfile(id));
    if (p.logoutRequired) registry.markLoggedOut(id);
    registry.remove(id);
    usageCache.delete(id);
    return true;
  }
  const guarded = async <T>(id: string | undefined, work: () => Promise<T>): Promise<T> => {
    if (registryBusy || (id !== undefined && mutations.has(id))) throw fail('此账号配置正在操作，请等待当前操作完成。');
    // 串行化配置变更，包括跨账号的激活动作。运行本身由 runtime 独立管理。
    registryBusy = true;
    if (id !== undefined) mutations.add(id);
    try {
      return await work();
    } finally {
      registryBusy = false;
      if (id !== undefined) mutations.delete(id);
    }
  };
  async function mutate<T>(reply: FastifyReply, body: unknown, id: string | undefined, commandType: CodexPublicCommandType, keys: string[], invoke: (input: Record<string, unknown>) => Promise<T>): Promise<unknown> {
    try {
      if (options.readOnly) throw fail('只读验证不能修改账号配置。', 503);
      const parsed = application.parse<Record<string, unknown>>({ value: body, commandType, scopeKind: 'provider_account', scopeId: scopeId(id) });
      exact(parsed.input, keys);
      // 先确认参数，不为非法命令保留外部写入回执。
      if (keys.includes('label')) normalizeProfileLabel(parsed.input.label);
      if (keys.includes('loginId')) loginIdentity(parsed.input);
      return await application.executeExternal({
        parsed,
        destinationId: 'codex:account-profiles',
        resourceId: scopeId(id),
        invoke: () => guarded(id, () => invoke(parsed.input)),
        ...(commandType === codexPublicCommandTypes.accountProfileLoginStart && id !== undefined
          ? {
              persistResult: (result: T) => {
                const login = result as CodexChatGptLogin;
                return { generationId: login.generationId, loginId: login.loginId };
              },
              restoreResult: (stored: unknown): T => {
                const identity = loginIdentity(stored as Record<string, unknown>);
                expireMissingGeneration(id);
                const pending = pendingLogins.get(id);
                if (!pending || pending.generationId !== identity.generationId || pending.loginId !== identity.loginId || options.now().getTime() - pending.startedAt > 600_000) {
                  throw fail('旧登录已结束或授权链接已过期，请重新发起登录。');
                }
                return { ...identity, authUrl: pending.authUrl } as T;
              },
            }
          : {}),

        isExplicitRejection: (error) => error instanceof CodexAccountProfileError && error.statusCode < 500,
      });
    } catch (error) {
      return sendError(reply, error);
    }
  }

  server.get<{ Querystring: { includeUsername?: string } }>('/api/codex/account-profiles', async (request, reply) => {
    try {
      // 仅按需读取用户名，账号操作的持久化回执保持原有脱敏格式。
      reply.header('Cache-Control', 'no-store');
      return await list(request.query.includeUsername === 'true');
    } catch (error) {
      return sendError(reply, error);
    }
  });
  server.post(base, (request, reply) =>
    mutate(reply, request.body, undefined, codexPublicCommandTypes.accountProfileCreate, ['label'], async (input) => {
      const created = registry.create(input.label);
      return { ...(await list()), createdProfileId: created.id };
    }),
  );
  server.patch<{ Params: { id: string } }>(base + '/:id', async (request, reply) => {
    try {
      const id = parseId(request.params.id);
      return mutate(reply, request.body, id, codexPublicCommandTypes.accountProfileRename, ['label'], async (input) => {
        registry.rename(id, input.label);
        return list();
      });
    } catch (error) {
      return sendError(reply, error);
    }
  });
  server.delete<{ Params: { id: string } }>(base + '/:id', async (request, reply) => {
    try {
      const id = parseId(request.params.id);
      return mutate(reply, request.body, id, codexPublicCommandTypes.accountProfileRemove, [], async () => {
        const profile = registry.requireProfile(id);
        if (profile.isDefault || registry.getActiveProfileId() === id || openLogin(id) || runtime.isProfileInUse(id)) throw fail('内置、当前使用、登录中或运行中的账号不能移除。');
        if (!profile.expectedAccountScopeId && (await discardDraft(id))) return list();
        const account = await safeRuntime(() => runtime.inspectProfile(id));
        if (account?.signedIn || profile.logoutRequired) throw fail('移除前需明确退出此账号，不能假定未知账号已退出。');
        registry.remove(id);
        finishedLogins.delete(id);
        completedLogins.delete(id);
        usageCache.delete(id);
        return list();
      });
    } catch (error) {
      return sendError(reply, error);
    }
  });
  const post = (path: string, type: CodexPublicCommandType, keys: string[], invoke: (id: string, input: Record<string, unknown>) => Promise<unknown>) => {
    server.post<{ Params: { id: string } }>(base + '/:id/' + path, async (request, reply) => {
      try {
        const id = parseId(request.params.id);
        return mutate(reply, request.body, id, type, keys, async (input) => {
          assertUsable(id);
          return invoke(id, input);
        });
      } catch (error) {
        return sendError(reply, error);
      }
    });
  };
  post('check', codexPublicCommandTypes.accountProfileCheck, [], async (id) => {
    const p = registry.requireProfile(id);
    if (openLogin(id)) throw fail('请先完成或取消授权。');
    const account = await safeRuntime(() => runtime.checkProfileAccount(id, options.activationInput()));
    if (!p.isDefault && !account.signedIn && p.logoutRequired) registry.markLoggedOut(id);
    return list();
  });
  post('activate', codexPublicCommandTypes.accountProfileActivate, [], async (id) => {
    const p = registry.requireProfile(id);
    if (openLogin(id)) throw fail('请等待登录完成。');
    await safeRuntime(() => runtime.activateProfile(id, options.activationInput()));
    const account = await safeRuntime(() => runtime.inspectProfile(id, { refresh: true }));
    if (!account?.signedIn || (!p.isDefault && (!verifiedIdentity(account) || p.expectedAccountScopeId === null || p.expectedAccountScopeId !== account.accountScopeId))) throw fail('当前配置未登录已绑定的 Codex 账号，不能激活。');
    // 上一次核验后可能有新的会话入场；激活落盘前同步复查，不跨 await。
    if (registry.list().some((profile) => profile.removedAt === null && runtime.isProfileInUse(profile.id))) throw fail('有 Codex 会话仍在运行或账号仍在核验，请结束后再切换。');
    registry.activate(id);
    options.onActivated?.(id);
    return list();
  });
  post('login/start', codexPublicCommandTypes.accountProfileLoginStart, [], async (id) => {
    const previousLogin = openLogin(id);
    if (previousLogin || runtime.isProfileInUse(id)) throw fail('账号存在运行中的任务或登录，请完成或取消原授权后再试。');
    let login: CodexChatGptLogin;
    try {
      login = await safeRuntime(() => runtime.beginProfileLogin(id, options.activationInput(), () => registry.markLoginStarted(id)));
    } catch (error) {
      await discardDraft(id).catch(() => false);
      throw error;
    }
    finishedLogins.delete(id);
    completedLogins.delete(id);
    pendingLogins.set(id, { ...login, startedAt: options.now().getTime() });
    usageCache.delete(id);
    return login;
  });
  /** 查询只观察官方登录回执；成功也不写绑定。 */
  const poll = async (id: string, identity: LoginIdentity): Promise<CodexChatGptLoginStatus> => {
    assertUsable(id);
    expireMissingGeneration(id);
    const prior = finishedLogins.get(id);
    if (prior && sameLogin(prior, identity)) return prior;
    const pending = pendingLogins.get(id);
    if (!pending || !sameLogin(pending, identity)) throw fail('登录请求非此账号的当前请求。', 404);
    const status = await safeRuntime(() => runtime.pollProfileLogin(id, identity));
    if (!sameLogin(status, identity)) throw runtimeFailure();
    const expired = options.now().getTime() - pending.startedAt > 600_000;
    const result: CodexChatGptLoginStatus = {
      ...identity,
      status: status.status,
      error: status.status === 'failed' ? 'Codex 登录未完成，请检查授权状态后重试。' : status.status === 'pending' && expired ? '授权链接已过期，请取消此授权后重新登录。' : null,
    };
    if (status.status !== 'pending') {
      pendingLogins.delete(id);
      finishedLogins.set(id, result);
    }
    return result;
  };
  server.get<{ Params: { id: string }; Querystring: Record<string, unknown> }>('/api/codex/account-profiles/:id/login/status', async (request, reply) => {
    try {
      if (options.readOnly) throw fail('只读验证不能查询登录流程。', 503);
      const id = parseId(request.params.id);
      return await guarded(id, () => poll(id, loginIdentity(request.query)));
    } catch (error) {
      return sendError(reply, error);
    }
  });
  post('login/complete', codexPublicCommandTypes.accountProfileLoginComplete, ['generationId', 'loginId'], async (id, input) => {
    const identity = loginIdentity(input);
    expireMissingGeneration(id);
    const completed = completedLogins.get(id);
    if (completed && sameLogin(completed, identity)) return completed;
    const evidence = finishedLogins.get(id);
    if (!evidence || !sameLogin(evidence, identity) || evidence.status !== 'succeeded' || !generationAvailable(id, identity)) throw fail('没有此账号已完成的官方登录回执，请查看授权状态。', 409);
    // 在明确完成命令里重新核对同一代次的身份；不可认领新代次登录结果。
    const account = await safeRuntime(() => runtime.inspectProfile(id, { refresh: true }));
    if (!account?.signedIn || account.accountType !== 'chatgpt' || account.generationId !== identity.generationId || !generationAvailable(id, identity) || (id !== registry.defaultProfileId && !verifiedIdentity(account))) {
      const failed: CodexChatGptLoginStatus = { ...identity, status: 'failed', error: '登录完成后未能核验同一 ChatGPT 身份，请退出后重试。' };
      finishedLogins.set(id, failed);
      completedLogins.set(id, failed);
      return failed;
    }
    try {
      const profile = registry.requireProfile(id);
      if (!profile.isDefault && !profile.expectedAccountScopeId) {
        // 原始账号的用量标识仍按旧算法生成，去重只比较同一用户与工作区的稳定身份。
        const original = await safeRuntime(() => runtime.checkProfileAccount(registry.defaultProfileId, options.activationInput()));
        if (original.signedIn && original.accountType === 'chatgpt') {
          if (!original.verifiedAccountScopeId) throw fail('暂时无法核验原账号，请稍后继续核对授权。');
          if (original.verifiedAccountScopeId === account.verifiedAccountScopeId) throw new CodexAccountProfileError('ASTRA_CODEX_PROFILE_DUPLICATE', '此 ChatGPT 账号和工作区已添加，请使用已有账号。');
        }
        const current = await safeRuntime(() => runtime.inspectProfile(id, { refresh: true }));
        if (!current?.signedIn || !verifiedIdentity(current) || current.accountScopeId !== account.accountScopeId || current.generationId !== identity.generationId || !generationAvailable(id, identity))
          throw fail('授权身份已变化，请重新核对。');
      }
      registry.recordAccountScope(id, account.accountScopeId);
    } catch (error) {
      if (!(error instanceof CodexAccountProfileError) || !['ASTRA_CODEX_PROFILE_IDENTITY_CHANGED', 'ASTRA_CODEX_PROFILE_DUPLICATE'].includes(error.code)) throw error;
      const failed: CodexChatGptLoginStatus = { ...identity, status: 'failed', error: error.message };
      finishedLogins.set(id, failed);
      completedLogins.set(id, failed);
      return failed;
    }
    const result: CodexChatGptLoginStatus = { ...identity, status: 'succeeded', error: null };
    completedLogins.set(id, result);
    return result;
  });
  post('login/cancel', codexPublicCommandTypes.accountProfileLoginCancel, ['generationId', 'loginId'], async (id, input) => {
    const identity = loginIdentity(input);
    const previous = pendingLogins.get(id);
    expireMissingGeneration(id);
    const pending = pendingLogins.get(id);
    if (!pending && previous && sameLogin(previous, identity) && !generationAvailable(id, identity)) return { cancelled: false, expired: true };
    if (!pending || !sameLogin(pending, identity)) throw fail('登录请求非此账号的当前请求。', 404);
    await safeRuntime(() => runtime.cancelProfileLogin(id, identity));
    pendingLogins.delete(id);
    finishedLogins.set(id, { ...identity, status: 'failed', error: '已取消本次授权。' });
    await discardDraft(id).catch(() => false);
    return { cancelled: true };
  });
  post('logout', codexPublicCommandTypes.accountProfileLogout, [], async (id) => {
    expireMissingGeneration(id);
    if (pendingLogins.has(id) || runtime.isProfileInUse(id)) throw fail('账号存在运行中的任务或登录，不能退出。');
    await safeRuntime(() => runtime.logoutProfile(id, options.activationInput()));
    registry.markLoggedOut(id);
    options.onLoggedOut?.(id);
    await discardDraft(id).catch(() => false);
    finishedLogins.delete(id);
    completedLogins.delete(id);
    usageCache.delete(id);
    return list();
  });
  post('usage/refresh', codexPublicCommandTypes.accountProfileUsageRefresh, [], async (id) => {
    const profile = registry.requireProfile(id);
    const result = await safeRuntime(() => runtime.refreshProfileUsage(id, options.activationInput()));
    if (
      !result.account.signedIn ||
      (!profile.isDefault && (!verifiedIdentity(result.account) || profile.expectedAccountScopeId !== result.account.accountScopeId)) ||
      (result.limits && result.account.generationId !== result.limits.generationId) ||
      (result.usage && result.account.generationId !== result.usage.generationId)
    ) {
      usageCache.delete(id);
      throw fail('当前额度数据与目标账号不一致。');
    }
    const snapshot: ProfileUsageSnapshot = { profileId: id, accountScopeId: result.account.accountScopeId, updatedAt: options.now().toISOString(), limits: result.limits, usage: result.usage };
    usageCache.set(id, snapshot);
    return snapshot;
  });
  server.get<{ Params: { id: string } }>('/api/codex/account-profiles/:id/usage', async (request, reply) => {
    try {
      const id = parseId(request.params.id);
      const profile = registry.requireProfile(id);
      if (options.readOnly) return null;
      const snapshot = usageCache.get(id);
      if (!snapshot) return null;
      const account = await safeRuntime(() => runtime.inspectProfile(id));
      if (
        !account?.signedIn ||
        (!profile.isDefault && (!verifiedIdentity(account) || profile.expectedAccountScopeId !== account.accountScopeId)) ||
        account.accountScopeId !== snapshot.accountScopeId ||
        account.generationId !== (snapshot.limits?.generationId ?? snapshot.usage?.generationId)
      )
        return null;
      return snapshot;
    } catch (error) {
      return sendError(reply, error);
    }
  });
}
