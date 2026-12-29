/** 代码托管账号仅用于读取远端数据，与 Git 推送凭据、模型账号相互独立。 */
export type CodeHostProvider = 'github' | 'gitlab';
export type CodeHostKind = 'issue' | 'review';
export type CodeHostFilter = 'open' | 'closed' | 'merged' | 'all';

export interface CodeHostSite {
  provider: CodeHostProvider;
  baseUrl: string;
}

export interface CodeHostAccount extends CodeHostSite {
  id: string;
  label: string;
  login: string;
  userId: string;
}

export interface SaveCodeHostAccount extends CodeHostSite {
  label: string;
  token: string;
}

export interface CodeHostRepository {
  id: string;
  path: string;
  defaultBranch: string;
  visibility: 'private' | 'internal' | 'public' | 'unknown';
}

/** 预览没有绑定 ID，仅在用户确认后才保存到项目。 */
export interface CodeHostTarget extends CodeHostSite {
  id?: string;
  projectId: string;
  accountId: string;
  repository: CodeHostRepository;
}

export interface CodeHostBinding extends CodeHostTarget {
  id: string;
}

export interface CodeHostBindInput {
  accountId: string;
  path: string;
  repositoryId: string;
}

export interface CodeHostItem {
  kind: CodeHostKind;
  number: number;
  title: string;
  author: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  updatedAt: string;
  labels: string[];
  url: string;
  sourceBranch?: string;
  targetBranch?: string;
  taskId?: string;
}

export interface CodeHostDetail extends CodeHostItem {
  body: string;
}

export interface CodeHostPage<T> {
  items: T[];
  hasNext: boolean;
}

/** 来源不依赖本地账号和绑定的生命周期，仓库改名、换账号后仍依据远端 ID 查重。 */
export interface CodeHostIssueSource extends CodeHostSite {
  repositoryId: string;
  path: string;
  number: number;
}

export const codeHostOrigins = { github: 'https://github.com', gitlab: 'https://gitlab.com' } as const;
export const codeHostNames = { github: 'GitHub', gitlab: 'GitLab' } as const;

/** 只在用户明确选择公共仓库时使用匿名访问，不在凭据失效时降级。 */
export const publicCodeHosts: readonly CodeHostAccount[] = (['github', 'gitlab'] as const).map((provider) => ({
  id: `public_${provider}`,
  provider,
  baseUrl: codeHostOrigins[provider],
  label: codeHostNames[provider],
  login: '',
  userId: '',
}));

function validPath(value: string): boolean {
  return value.length <= 1024 && value.split('/').every((part) => /^[\w.-]+$/u.test(part) && part !== '.' && part !== '..');
}

/** GitHub 固定官方站点。GitLab 支持带端口、子目录的 HTTPS 实例，不接受 API 地址和凭据。 */
export function codeHostBaseUrl(provider: CodeHostProvider, value: string): string | null {
  if (typeof value !== 'string' || !/^https:\/\/[^/?#]+(?:\/[\w./-]*)?$/iu.test(value) || /[\s\\@%]/u.test(value) || value.length > 1024) return null;
  try {
    const parsed = new URL(value);
    const path = value.slice(value.indexOf('/', 8) < 0 ? value.length : value.indexOf('/', 8)).replace(/\/+$/u, '');
    if (path && (!validPath(path.slice(1)) || /\/api\/v4$/iu.test(path))) return null;
    const base = parsed.origin + path;
    if (provider === 'github') return base === codeHostOrigins.github ? base : null;
    return provider === 'gitlab' ? base : null;
  } catch {
    return null;
  }
}

export function validCodeHostPath(provider: CodeHostProvider, path: string): boolean {
  if (typeof path !== 'string' || !validPath(path)) return false;
  const count = path.split('/').length;
  return provider === 'github' ? count === 2 : count >= 2;
}

/** 只提取仓库路径。远端里的主机、端口、用户和密码永远不能覆盖账号的 API 地址。 */
export function codeHostRepositoryPath(site: CodeHostSite, input: string): string | null {
  let path = input.trim();
  if (!path || path.length > 2048 || /[\s\\?#%]/u.test(path) || /(?:^|\/)\.{1,2}(?:\/|$)/u.test(path)) return null;
  try {
    const scp = /^(?:[^@/:\s]+@)?([\w.-]+):([^/].*)$/u.exec(path);
    if (scp || path.includes('://')) {
      const remote = new URL(scp ? `ssh://${scp[1]}/${scp[2]}` : path);
      const base = new URL(site.baseUrl);
      const ssh = remote.protocol === 'ssh:';
      if (!['https:', 'http:', 'ssh:'].includes(remote.protocol) || remote.hostname !== base.hostname || (!ssh && remote.port !== base.port)) return null;
      path = remote.pathname.slice(1);
      const prefix = base.pathname.slice(1);
      if (prefix && path.startsWith(`${prefix}/`)) path = path.slice(prefix.length + 1);
      else if (prefix && !ssh) return null;
    }
    path = path.replace(/\/+$/u, '').replace(/\.git$/iu, '');
    return validCodeHostPath(site.provider, path) ? path : null;
  } catch {
    return null;
  }
}

export function codeHostItemUrl(site: CodeHostSite, path: string, kind: CodeHostKind, number: number): string {
  const segment = site.provider === 'github' ? (kind === 'issue' ? 'issues' : 'pull') : kind === 'issue' ? '-/issues' : '-/merge_requests';
  return `${site.baseUrl}/${path}/${segment}/${number}`;
}

export function parseCodeHostIssueSource(value: unknown): CodeHostIssueSource | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { provider, baseUrl, repositoryId, path, number } = value as CodeHostIssueSource;
  if ((provider !== 'github' && provider !== 'gitlab') || !baseUrl || codeHostBaseUrl(provider, baseUrl) !== baseUrl) return null;
  if (typeof repositoryId !== 'string' || !/^[1-9]\d{0,19}$/u.test(repositoryId) || !validCodeHostPath(provider, path) || !Number.isSafeInteger(number) || number < 1) return null;
  return { provider, baseUrl, repositoryId, path, number };
}
