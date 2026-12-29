import { codeHostItemUrl, validCodeHostPath, type CodeHostDetail, type CodeHostFilter, type CodeHostItem, type CodeHostKind, type CodeHostPage, type CodeHostRepository, type CodeHostSite } from '@astra/shared';

type Connection = CodeHostSite & { token?: string; cacheId?: string };
type Payload = Record<string, unknown>;
const pageSize = 30;
const maxBytes = 6 * 1024 * 1024;
const maxCacheBytes = 12 * 1024 * 1024;

export function hostError(code: string, message: string, statusCode = 400) {
  return Object.assign(new Error(message), { code: `ASTRA_CODE_HOST_${code}`, statusCode });
}

function invalidResponse(): never {
  throw hostError('INVALID_RESPONSE', '代码托管平台返回的数据不完整，请检查实例地址和访问权限。', 502);
}

function object(value: unknown): Payload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalidResponse();
  return value as Payload;
}

function positive(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) invalidResponse();
  return value;
}

function string(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

/** 不转发上游响应正文、重定向位置或带凭据的请求头。 */
function httpFailure(response: Response): never {
  if (response.status === 401) throw hostError('AUTH', '令牌无效或已过期，请在第三方接入中更新。', 403);
  if (response.status === 429 || (response.status === 403 && (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after')))) {
    const delay = Number(response.headers.get('retry-after')) || Number(response.headers.get('x-ratelimit-reset')) - Date.now() / 1000;
    const retry = delay > 0 && delay <= 86400 ? `约 ${Math.ceil(delay / 60)} 分钟后` : '稍后';
    throw hostError('RATE_LIMIT', `已达到平台访问频率限制，请${retry}刷新。`, 429);
  }
  if (response.status === 403) throw hostError('FORBIDDEN', '当前账号没有读取权限，请检查仓库授权和令牌范围。', 403);
  if (response.status === 404) throw hostError('NOT_FOUND', '仓库或事项不存在，或当前账号没有访问权限。', 404);
  if (response.status >= 300 && response.status < 400) throw hostError('REDIRECT', '平台要求跳转，请核对实例地址或重新绑定迁移后的仓库。', 409);
  throw hostError('HTTP', `代码托管平台请求失败（HTTP ${response.status}）。`, 502);
}

async function readBody(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) invalidResponse();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > maxBytes) {
      await reader.cancel();
      throw hostError('TOO_LARGE', '平台响应过大，请在原站查看。', 502);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function repository(site: CodeHostSite, raw: unknown): CodeHostRepository {
  const row = object(raw);
  const path = site.provider === 'github' ? row.full_name : row.path_with_namespace;
  if (typeof path !== 'string' || !validCodeHostPath(site.provider, path)) invalidResponse();
  const visibility = row.visibility;
  return {
    id: String(positive(row.id)),
    path,
    defaultBranch: string(row.default_branch, 256),
    visibility: visibility === 'public' || visibility === 'private' || visibility === 'internal' ? visibility : row.private === true ? 'private' : 'unknown',
  };
}

function item(site: CodeHostSite, repo: CodeHostRepository, kind: CodeHostKind, row: Payload): CodeHostItem {
  const github = site.provider === 'github';
  const number = positive(github ? row.number : row.iid);
  const title = string(row.title, 2048);
  if (!title || (github && kind === 'issue' && 'pull_request' in row)) invalidResponse();
  if (!github && row.project_id !== undefined && String(row.project_id) !== repo.id) invalidResponse();
  const expected = codeHostItemUrl(site, repo.path, kind, number);
  const sourceUrl = github ? row.html_url : row.web_url;
  const workItem = !github && kind === 'issue' ? `${site.baseUrl}/${repo.path}/-/work_items/${number}` : undefined;
  const url = workItem && sourceUrl === workItem ? workItem : expected;
  if (typeof sourceUrl === 'string' && sourceUrl.toLowerCase() !== url.toLowerCase()) throw hostError('REPOSITORY_CHANGED', '事项地址与所选仓库不符，请检查仓库是否已迁移。', 409);
  const author = (github ? row.user : row.author) as Payload | null;
  const labels = Array.isArray(row.labels)
    ? row.labels
        .slice(0, 100)
        .map((label) => string(typeof label === 'object' && label ? (label as Payload).name : label, 128))
        .filter(Boolean)
    : [];
  const merged = kind === 'review' && (row.state === 'merged' || !!row.merged_at || row.merged === true);
  if (!merged && row.state !== 'open' && row.state !== 'opened' && row.state !== 'closed' && row.state !== 'locked') invalidResponse();
  return {
    kind,
    number,
    title,
    author: string(github ? author?.login : author?.username, 256),
    state: merged ? 'merged' : row.state === 'closed' || row.state === 'locked' ? 'closed' : 'open',
    draft: row.draft === true || row.work_in_progress === true,
    updatedAt: string(row.updated_at, 64),
    labels,
    url,
    ...(kind === 'review'
      ? {
          sourceBranch: string(github ? (row.head as Payload | null)?.ref : row.source_branch, 256),
          targetBranch: string(github ? (row.base as Payload | null)?.ref : row.target_branch, 256),
        }
      : {}),
  };
}

function repoApiPath(site: CodeHostSite, repo: CodeHostRepository): string {
  return site.provider === 'github' ? `/repos/${repo.path}` : `/projects/${repo.id}`;
}

function itemApiPath(site: CodeHostSite, repo: CodeHostRepository, kind: CodeHostKind): string {
  const segment = kind === 'issue' ? 'issues' : site.provider === 'github' ? 'pulls' : 'merge_requests';
  return `${repoApiPath(site, repo)}/${segment}`;
}

type CachedPage = { key: string; body: string; etag: string; hasNext: boolean; bytes: number; expiresAt: number };

/** 所有请求只读。每次刷新均向原站重新鉴权，只有原站确认 304 时才复用账号隔离的内存副本。 */
export class CodeHostApi {
  private pages: readonly CachedPage[] = [];
  private generation = 0;

  clearCache() {
    this.generation++;
    this.pages = [];
  }

  private async get(site: Connection, path: string, params?: Record<string, string>): Promise<{ data: unknown; hasNext: boolean }> {
    const github = site.provider === 'github';
    const base = github ? 'https://api.github.com' : `${site.baseUrl}/api/v4`;
    const url = new URL(base + path);
    if (params) url.search = new URLSearchParams(params).toString();
    const key = site.cacheId ? `${site.cacheId}:${url.href}` : '';
    const generation = this.generation;
    const previous = key ? this.pages.find((page) => page.key === key && page.expiresAt > Date.now()) : undefined;
    const headers: Record<string, string> = { Accept: github ? 'application/vnd.github+json' : 'application/json', 'User-Agent': 'Astra-Desktop' };
    if (site.token) headers[github ? 'Authorization' : 'PRIVATE-TOKEN'] = github ? `Bearer ${site.token}` : site.token;
    if (previous) headers['If-None-Match'] = previous.etag;
    const signal = AbortSignal.timeout(15_000);
    try {
      const response = await fetch(url, { headers, signal, redirect: 'manual', credentials: 'omit' });
      if (response.status === 304 && previous) return { data: JSON.parse(previous.body), hasNext: previous.hasNext };
      if (!response.ok) {
        await response.body?.cancel();
        httpFailure(response);
      }
      const body = await readBody(response);
      if (site.token && body.includes(site.token)) invalidResponse();
      let data: unknown;
      try {
        data = JSON.parse(body);
      } catch {
        invalidResponse();
      }
      const hasNext = response.headers.has('x-next-page') ? !!response.headers.get('x-next-page') : /\brel="next"/u.test(response.headers.get('link') ?? '');
      const etag = response.headers.get('etag');
      if (key && generation === this.generation) {
        // 只保留仍可重新验证的响应，过期、禁止缓存或账号已切换的正文不再进入下一份快照。
        const now = Date.now();
        const pages: CachedPage[] = [];
        if (etag && !/\bno-store\b/iu.test(response.headers.get('cache-control') ?? '')) {
          pages.push({ key, body, etag, hasNext, bytes: Buffer.byteLength(body), expiresAt: now + 5 * 60_000 });
        }
        let bytes = pages[0]?.bytes ?? 0;
        for (const page of this.pages) {
          if (page.expiresAt <= now || page.key === key || bytes + page.bytes > maxCacheBytes) continue;
          pages.push(page);
          bytes += page.bytes;
          if (pages.length >= 64) break;
        }
        this.pages = pages;
      }
      return { data, hasNext };
    } catch (error) {
      if (signal.aborted) throw hostError('TIMEOUT', '代码托管平台请求超时，请稍后重试。', 504);
      if (error instanceof Error && 'code' in error && String(error.code).startsWith('ASTRA_CODE_HOST_')) throw error;
      throw hostError('NETWORK', '无法连接代码托管平台，请检查网络、代理和 HTTPS 证书。', 502);
    }
  }

  async user(site: Connection) {
    const row = object((await this.get(site, '/user')).data);
    const login = string(site.provider === 'github' ? row.login : row.username, 256);
    if (!login) invalidResponse();
    return { login, userId: String(positive(row.id)) };
  }

  async repositories(site: Connection, page: number): Promise<CodeHostPage<CodeHostRepository>> {
    const pagination = { page: String(page), per_page: String(pageSize) };
    const { data, hasNext } =
      site.provider === 'github'
        ? await this.get(site, '/user/repos', { ...pagination, sort: 'updated', direction: 'desc' })
        : await this.get(site, '/projects', { ...pagination, membership: 'true', simple: 'true', order_by: 'last_activity_at', sort: 'desc' });
    if (!Array.isArray(data)) invalidResponse();
    return { items: data.map((row) => repository(site, row)), hasNext };
  }

  async resolve(site: Connection, path: string): Promise<CodeHostRepository> {
    if (!validCodeHostPath(site.provider, path)) throw hostError('PATH', '请填写有效的组织和仓库路径。');
    const apiPath = site.provider === 'github' ? `/repos/${path}` : `/projects/${encodeURIComponent(path)}`;
    const repo = repository(site, (await this.get(site, apiPath)).data);
    if (repo.path.toLowerCase() !== path.toLowerCase()) invalidResponse();
    return repo;
  }

  async list(site: Connection, repo: CodeHostRepository, kind: CodeHostKind, state: CodeHostFilter, page: number): Promise<CodeHostPage<CodeHostItem>> {
    const pagination = { page: String(page), per_page: String(pageSize) };
    const github = site.provider === 'github';
    const params = github ? { ...pagination, sort: 'updated', direction: 'desc', state } : { ...pagination, order_by: 'updated_at', sort: 'desc', state: state === 'open' ? 'opened' : state };
    const { data, hasNext } = await this.get(site, itemApiPath(site, repo, kind), params);
    if (!Array.isArray(data)) invalidResponse();
    // GitHub Issues 混排 PR，分页必须依据原始响应头，过滤后的空页也可能仍有下一页。
    const rows = data.map(object).filter((row) => !github || kind !== 'issue' || !('pull_request' in row));
    return { items: rows.map((row) => item(site, repo, kind, row)), hasNext };
  }

  async detail(site: Connection, repo: CodeHostRepository, kind: CodeHostKind, number: number): Promise<CodeHostDetail> {
    const row = object((await this.get(site, `${itemApiPath(site, repo, kind)}/${number}`)).data);
    const result = item(site, repo, kind, row);
    const body = site.provider === 'github' ? row.body : row.description;
    if (result.number !== number || !(typeof body === 'string' || body === null)) invalidResponse();
    return { ...result, body: body ?? '' };
  }
}
