import { hash, randomUUID } from 'node:crypto';
import {
  codeHostBaseUrl,
  codeHostIssueDraft,
  codeHostItemUrl,
  parseThirdPartyTaskUrl,
  isManagedWorkspaceId,
  publicCodeHosts,
  validCodeHostPath,
  type CodeHostAccount,
  type CodeHostBinding,
  type CodeHostBindInput,
  type CodeHostFilter,
  type CodeHostItem,
  type CodeHostKind,
  type CodeHostTarget,
  type SaveCodeHostAccount,
  type ThirdPartyTaskExtract,
} from '@astra/shared';
import type { ProjectRepository, SettingRepository, TaskRepository } from '@astra/storage';
import type { SecretStore } from './securityCore.js';
import { CodeHostApi, hostError } from './codeHostApi.js';

const accountsKey = 'codeHosting.accounts';
const bindingsKey = 'codeHosting.bindings';
const validAccountId = /^code_host_[\da-f-]{32,36}$/iu;

function secretKey(account: CodeHostAccount) {
  // 凭据必须同时匹配原始实例、平台和用户，修改配置不能把已有令牌转交给其他站点。
  const target = hash('sha256', JSON.stringify([account.provider, account.baseUrl, account.userId]));
  return `code_host.${account.id}.${target}`;
}

export class CodeHostingService {
  private readonly api = new CodeHostApi();
  private readonly revisions = new Map<string, number>();
  private readonly editing = new Set<string>();

  constructor(
    private readonly ports: {
      secretStore: SecretStore;
      settings: Pick<SettingRepository, 'getJson' | 'setJson'>;
      projects: Pick<ProjectRepository, 'getById'>;
      tasks: Pick<TaskRepository, 'codeHostIssueTaskIds'>;
    },
  ) {}

  accounts(): CodeHostAccount[] {
    const records = this.ports.settings.getJson<CodeHostAccount[]>(accountsKey) ?? [];
    return records.map(({ id, provider, baseUrl, label, login, userId }) => {
      if (!validAccountId.test(id) || !baseUrl || codeHostBaseUrl(provider, baseUrl) !== baseUrl || !/^[1-9]\d*$/u.test(userId)) throw hostError('ACCOUNT_INVALID', '托管账号配置无效，请检查实例地址。');
      return { id, provider, baseUrl, label, login, userId };
    });
  }

  account(id: string): CodeHostAccount {
    const account = this.accounts().find((row) => row.id === id);
    if (!account) throw hostError('ACCOUNT_NOT_FOUND', '托管账号不存在，请刷新后重试。', 404);
    return account;
  }

  private site(id: string) {
    return publicCodeHosts.find((site) => site.id === id) ?? this.account(id);
  }

  async changeAccount<T>(id: string, change: () => Promise<T>) {
    if (!validAccountId.test(id)) throw hostError('ACCOUNT_INVALID', '托管账号标识无效。');
    if (this.editing.has(id)) throw hostError('ACCOUNT_BUSY', '账号正在更新，请稍后再试。', 409);
    this.editing.add(id);
    try {
      return await change();
    } finally {
      this.editing.delete(id);
    }
  }

  async prepareAccount(id: string, input: SaveCodeHostAccount, create: boolean) {
    const { provider } = input;
    const baseUrl = codeHostBaseUrl(provider, input.baseUrl);
    if (!baseUrl) throw hostError('SITE', '请输入有效的 HTTPS 站点地址，不要包含账号、密码、查询参数或 API 路径。');
    if (typeof input.label !== 'string' || input.label.length > 100 || /\p{Cc}/u.test(input.label)) throw hostError('LABEL', '账号名称最多 100 个字符。');
    const token = typeof input.token === 'string' ? input.token.trim() : '';
    if (!/^[!-~]{8,4096}$/u.test(token) || input.label.includes(token)) throw hostError('TOKEN', '请填写有效的访问令牌，勿将令牌填入账号名称。');
    if (create && this.accounts().some((row) => row.id === id)) throw hostError('EXISTS', '该账号已经存在。', 409);
    const existing = create ? undefined : this.account(id);
    if (existing && (existing.provider !== provider || existing.baseUrl !== baseUrl)) throw hostError('SITE_CHANGED', '更换平台或实例请添加新账号。');
    const user = await this.api.user({ provider, baseUrl, token });
    if (existing && existing.userId !== user.userId) throw hostError('USER_CHANGED', '新令牌属于其他用户，请添加新账号。', 409);
    return { id, provider, baseUrl, ...user, label: input.label.trim() || user.login };
  }

  async setToken(account: CodeHostAccount, token: string) {
    await this.ports.secretStore.setSecret(secretKey(account), token.trim());
    return account;
  }

  async deleteToken(account: CodeHostAccount) {
    await this.ports.secretStore.deleteSecret(secretKey(account));
    return { id: account.id };
  }

  /** 和命令回执、审计一起提交，数据库只存账号元数据及绑定。 */
  commitAccount(id: string, account?: CodeHostAccount) {
    this.revisions.set(id, (this.revisions.get(id) ?? 0) + 1);
    this.api.clearCache();
    const remaining = this.accounts().filter((row) => row.id !== id);
    this.ports.settings.setJson(accountsKey, account ? [...remaining, account] : remaining);
    if (!account)
      this.ports.settings.setJson(
        bindingsKey,
        this.allBindings().filter((row) => row.accountId !== id),
      );
  }

  private async read<T>(id: string, run: (connection: CodeHostAccount & { token?: string; cacheId: string }) => Promise<T>) {
    const site = this.site(id);
    const revision = this.revisions.get(id) ?? 0;
    const check = () => {
      if (this.editing.has(id) || (this.revisions.get(id) ?? 0) !== revision) throw hostError('ACCOUNT_CHANGED', '托管账号已变更，请刷新后重试。', 409);
    };
    check();
    const token = site.userId ? await this.ports.secretStore.getSecret(secretKey(site)) : undefined;
    if (site.userId && !token) throw hostError('TOKEN_MISSING', '未找到访问令牌，请在第三方接入中更新。', 403);
    check();
    const result = await run({ ...site, token, cacheId: `${id}:${revision}` });
    check();
    return result;
  }

  verify(id: string) {
    this.account(id);
    return this.read(id, async (site) => {
      const user = await this.api.user(site);
      if (site.userId !== user.userId) throw hostError('USER_CHANGED', '当前令牌与已保存的账号不匹配。', 409);
      return user;
    });
  }

  repositories(id: string, page: number) {
    this.account(id);
    return this.read(id, (site) => this.api.repositories(site, page));
  }

  resolve(id: string, path: string) {
    return this.read(id, (site) => this.api.resolve(site, path));
  }

  private allBindings(): CodeHostBinding[] {
    return this.ports.settings.getJson<CodeHostBinding[]>(bindingsKey) ?? [];
  }

  bindings(projectId: string) {
    if (isManagedWorkspaceId(projectId) || !this.ports.projects.getById(projectId)) throw hostError('PROJECT_NOT_FOUND', '目标项目不存在。', 404);
    return this.allBindings().filter((row) => row.projectId === projectId);
  }

  private binding(projectId: string, id: string) {
    const binding = this.bindings(projectId).find((row) => row.id === id);
    if (!binding) throw hostError('BINDING_NOT_FOUND', '仓库已解除绑定，请刷新。', 404);
    const site = this.site(binding.accountId);
    if (binding.provider !== site.provider || binding.baseUrl !== site.baseUrl || !validCodeHostPath(site.provider, binding.repository.path) || !/^[1-9]\d*$/u.test(binding.repository.id))
      throw hostError('BINDING_INVALID', '仓库信息已变更，请重新绑定。', 409);
    return binding;
  }

  private async resolveTarget(projectId: string, input: CodeHostBindInput | string): Promise<CodeHostTarget> {
    if (typeof input === 'string') return this.binding(projectId, input);
    this.bindings(projectId);
    const { accountId, path, repositoryId } = input;
    const { provider, baseUrl } = this.site(accountId);
    const repository = await this.resolve(accountId, path);
    if (repository.id !== repositoryId) throw hostError('REPOSITORY_CHANGED', '仓库身份已变更，请重新选择。', 409);
    return { projectId, accountId, provider, baseUrl, repository };
  }

  async prepareBinding(projectId: string, input: CodeHostBindInput) {
    return { ...(await this.resolveTarget(projectId, input)), id: randomUUID() };
  }

  bind(binding: CodeHostBinding) {
    this.site(binding.accountId);
    if (this.bindings(binding.projectId).some((item) => item.provider === binding.provider && item.baseUrl === binding.baseUrl && item.repository.id === binding.repository.id))
      throw hostError('ALREADY_BOUND', '该仓库已经绑定到当前项目，请先解除原绑定再更换账号。', 409);
    this.ports.settings.setJson(bindingsKey, [...this.allBindings(), binding]);
    return binding;
  }

  unbind(projectId: string, id: string) {
    if (!this.bindings(projectId).some((item) => item.id === id)) throw hostError('BINDING_NOT_FOUND', '该仓库未绑定到当前项目。', 404);
    this.ports.settings.setJson(
      bindingsKey,
      this.allBindings().filter((row) => row.projectId !== projectId || row.id !== id),
    );
    return { id };
  }

  private async readItems<T extends CodeHostItem>(binding: CodeHostTarget, load: (site: CodeHostAccount & { token?: string; cacheId: string }) => Promise<{ items: T[]; hasNext: boolean }>) {
    const { repository, projectId, accountId } = binding;
    const result = await this.read(accountId, async (site) => {
      // GitHub REST 根据路径读取事项，必须防止改名后同名仓库取代原仓库。
      if (binding.id && site.provider === 'github' && (await this.api.resolve(site, repository.path)).id !== repository.id) throw hostError('REPOSITORY_CHANGED', '仓库身份已变更，请重新绑定。', 409);
      return load(site);
    });
    if (binding.id) this.binding(projectId, binding.id);
    const issues = result.items.filter((row) => row.kind === 'issue');
    if (issues.length) {
      const ids = this.ports.tasks.codeHostIssueTaskIds(
        projectId,
        { ...binding, repositoryId: repository.id },
        issues.map((row) => row.number),
      );
      for (const issue of issues) issue.taskId = ids.get(issue.number);
    }
    return result;
  }

  async items(projectId: string, target: CodeHostBindInput | string, kind: CodeHostKind, state: CodeHostFilter, page: number) {
    const binding = await this.resolveTarget(projectId, target);
    if (state === 'merged' && (binding.provider !== 'gitlab' || kind !== 'review')) throw hostError('STATE', '仅 GitLab 合并请求支持单独筛选已合并状态。');
    return this.readItems(binding, (site) => this.api.list(site, binding.repository, kind, state, page));
  }

  async detail(projectId: string, target: CodeHostBindInput | string, kind: CodeHostKind, number: number) {
    const binding = await this.resolveTarget(projectId, target);
    const result = await this.readItems(binding, async (site) => ({ items: [await this.api.detail(site, binding.repository, kind, number)], hasNext: false }));
    return result.items[0];
  }

  /** 链接读取优先走当前项目绑定。未绑定的 GitHub 仍交给原有浏览器登录流程。 */
  async issueFromLink(projectId: string | undefined, url: string): Promise<ThirdPartyTaskExtract | null> {
    const link = parseThirdPartyTaskUrl(url);
    if (!link || (link.provider !== 'github' && link.provider !== 'gitlab')) throw hostError('INVALID_ISSUE', '请提供 Issue 详情地址。');
    const number = positiveIssueNumber(link.objectId);
    const bindings = projectId && !isManagedWorkspaceId(projectId) ? this.bindings(projectId) : [];
    const binding = bindings.find((row) => {
      if (row.provider !== link.provider) return false;
      const expected = codeHostItemUrl(row, row.repository.path, 'issue', number);
      return row.provider === 'github' ? expected.toLowerCase() === link.url.toLowerCase() : expected === link.url;
    });
    if (binding) {
      const item = await this.detail(binding.projectId, binding.id, 'issue', number);
      return codeHostIssueDraft(binding, binding.repository, item);
    }
    if (link.provider !== 'gitlab') return null;
    const site = publicCodeHosts.find((row) => row.provider === 'gitlab' && row.baseUrl === new URL(link.url).origin);
    if (!site) return { kind: 'failed', sourceUrl: link.url, reason: 'code_host_binding' };
    const repo = await this.resolve(site.id, link.path);
    const item = await this.api.detail(site, repo, 'issue', number);
    return codeHostIssueDraft(site, repo, item);
  }
}

function positiveIssueNumber(value: string) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) throw hostError('NUMBER', 'Issue 编号无效。');
  return number;
}
