import type { CodeHostAccount, CodeHostBinding, CodeHostBindInput, CodeHostDetail, CodeHostFilter, CodeHostItem, CodeHostKind, CodeHostPage, CodeHostRepository, SaveCodeHostAccount, ThirdPartyTaskExtract } from '@astra/shared';
import { parseThirdPartyTaskUrl, type CodeHostTarget } from '@astra/shared';
import { AstraApiError, jsonRequest, type LocalApiTransport } from '../../transport/localApiTransport.js';
import { buildIntegrationCommandRequest, integrationClientCommandTypes as types } from './integrationCommandClient.js';

const accounts = '/api/code-hosting/accounts';
const account = (id: string) => `${accounts}/${encodeURIComponent(id)}`;
const repositories = (projectId: string) => `/api/code-hosting/projects/${encodeURIComponent(projectId)}/repositories`;
const binding = (projectId: string, id: string) => `${repositories(projectId)}/${encodeURIComponent(id)}`;
function itemsUrl(target: CodeHostTarget, suffix = '') {
  const params = new URLSearchParams(target.id ? { bindingId: target.id } : { accountId: target.accountId, path: target.repository.path, repositoryId: target.repository.id });
  return `/api/code-hosting/projects/${encodeURIComponent(target.projectId)}/items${suffix}?${params}`;
}

export type CodeHostingClient = ReturnType<typeof createCodeHostingClient>;

/** 只提交已清洗的详情地址。未绑定的 GitHub 交给原有主进程解析器。 */
export async function readCodeHostIssue(client: CodeHostingClient | undefined, projectId: string, url: string): Promise<ThirdPartyTaskExtract | null> {
  const link = parseThirdPartyTaskUrl(url);
  if (!client || (link?.provider !== 'github' && link?.provider !== 'gitlab')) return null;
  try {
    return await client.issueFromLink(projectId, link.url);
  } catch (error) {
    const code = error instanceof AstraApiError ? error.error : '';
    const reason = code === 'ASTRA_CODE_HOST_RATE_LIMIT' ? 'rate_limited' : code === 'ASTRA_CODE_HOST_TIMEOUT' ? 'timeout' : 'code_host_access';
    return { kind: 'failed', reason, sourceUrl: link.url };
  }
}

export function createCodeHostingClient(transport: LocalApiTransport) {
  async function command<T>(
    method: 'POST' | 'PUT' | 'DELETE',
    path: string,
    commandType: Parameters<typeof buildIntegrationCommandRequest>[0]['commandType'],
    value: object,
    scopeId?: string,
    scopeKind: 'project' | 'integration_account' = 'integration_account',
  ) {
    const body = await buildIntegrationCommandRequest({ commandType, scopeKind, scopeId: (identity) => scopeId ?? identity, operationPrefix: 'code_host', value });
    return transport.request<T>(path, jsonRequest(method, body));
  }

  return {
    issueFromLink: async (projectId: string, url: string) => (await transport.request<{ draft: ThirdPartyTaskExtract | null }>(`/api/code-hosting/issue?${new URLSearchParams({ projectId, url })}`)).draft,
    accounts: (signal?: AbortSignal) => transport.request<CodeHostAccount[]>(accounts, { signal }),
    saveAccount: (input: SaveCodeHostAccount, id?: string) => (id ? command<CodeHostAccount>('PUT', account(id), types.codeHostAccountUpdate, input, id) : command<CodeHostAccount>('POST', accounts, types.codeHostAccountCreate, input)),
    deleteAccount: (id: string) => command<{ id: string }>('DELETE', account(id), types.codeHostAccountDelete, {}, id),
    verify: (id: string) => command<{ login: string; userId: string }>('POST', `${account(id)}/verify`, types.codeHostAccountVerify, {}, id),
    repositories: (id: string, page: number, signal?: AbortSignal) => transport.request<CodeHostPage<CodeHostRepository>>(`${account(id)}/repositories?page=${page}`, { signal }),
    resolve: (id: string, path: string, signal?: AbortSignal) => transport.request<CodeHostRepository>(`${account(id)}/repository?path=${encodeURIComponent(path)}`, { signal }),
    bindings: (projectId: string, signal?: AbortSignal) => transport.request<CodeHostBinding[]>(repositories(projectId), { signal }),
    bind: (projectId: string, input: CodeHostBindInput) => command<CodeHostBinding>('POST', repositories(projectId), types.codeHostRepositoryBind, input, projectId, 'project'),
    unbind: (projectId: string, id: string) => command<{ id: string }>('DELETE', binding(projectId, id), types.codeHostRepositoryUnbind, { bindingId: id }, projectId, 'project'),
    items: (target: CodeHostTarget, kind: CodeHostKind, state: CodeHostFilter, page: number, signal?: AbortSignal) => transport.request<CodeHostPage<CodeHostItem>>(`${itemsUrl(target)}&kind=${kind}&state=${state}&page=${page}`, { signal }),
    detail: (target: CodeHostTarget, kind: CodeHostKind, number: number, signal?: AbortSignal) => transport.request<CodeHostDetail>(itemsUrl(target, `/${kind}/${number}`), { signal }),
  };
}
