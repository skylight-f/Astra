import type { AstraBrowserHistoryEntry } from '@astra/shared';

const maxEntries = 500;
const retentionMs = 90 * 24 * 60 * 60 * 1000;
const unsafeCharacter = (character: string, maximum = 31): boolean => character.charCodeAt(0) <= maximum || character.charCodeAt(0) === 127;

/** 历史仅保存安全形态的顶层网页地址。任何查询、片段、凭据及认证路径均不入历史。 */
export function browserHistoryUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048 || Array.from(value).some((character) => unsafeCharacter(character, 32))) return null;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    const path = decodeURIComponent(url.pathname);
    if (
      Array.from(path).some((character) => unsafeCharacter(character)) ||
      /%[0-9a-f]{2}/iu.test(path) ||
      /(?:^|[/._-])(?:auth|oauth2?|sso|saml|signin|sign-in|login|logout|callback|token|secret|password|reset-password|verify|invite|session|apikey|api-key)(?:$|[/._-])/iu.test(path) ||
      /[A-Za-z0-9_-]{40,}/u.test(path)
    )
      return null;
    if (/^(?:auth|login|sso|accounts|oauth)\./iu.test(url.hostname)) return null;
    return url.href;
  } catch {
    return null;
  }
}

function titleOf(value: unknown, url: string): string {
  if (typeof value !== 'string') return url;
  const text = Array.from(value)
    .map((character) => (unsafeCharacter(character) ? ' ' : character))
    .join('')
    .trim()
    .slice(0, 200);
  return !text || (/^https?:/iu.test(text) && !browserHistoryUrl(text)) || /(?:bearer\s+|(?:token|password|code|secret|authorization|api.key)\s*[:=]|[A-Za-z0-9_-]{40,})/iu.test(text) ? url : text;
}

type ScopedHistoryEntry = AstraBrowserHistoryEntry & { conversationId: string };
const validScope = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 256 && !Array.from(value).some((character) => unsafeCharacter(character, 32));

export class BrowserHistory {
  private entries: ScopedHistoryEntry[] = [];
  constructor(private now: () => string) {}

  restore(value: unknown): void {
    this.entries = [];
    if (!Array.isArray(value)) return;
    for (const item of value.slice(0, maxEntries)) {
      if (!item || typeof item !== 'object') continue;
      const url = browserHistoryUrl(item.url);
      if (!url || !validScope(item.conversationId) || typeof item.visitedAt !== 'string' || !Number.isFinite(Date.parse(item.visitedAt)) || this.entries.some((entry) => entry.conversationId === item.conversationId && entry.url === url))
        continue;
      this.entries.push({ conversationId: item.conversationId, url, title: titleOf(item.title, url), visitedAt: item.visitedAt });
    }
    this.prune();
  }

  private prune(): void {
    const now = Date.parse(this.now());
    this.entries = this.entries
      .filter((entry) => Date.parse(entry.visitedAt) >= now - retentionMs && Date.parse(entry.visitedAt) <= now + 60_000)
      .sort((a, b) => Date.parse(b.visitedAt) - Date.parse(a.visitedAt))
      .slice(0, maxEntries);
  }

  visit(conversationId: string, value: unknown): string | null {
    const url = browserHistoryUrl(value);
    if (!url || !validScope(conversationId)) return null;
    const matches = (entry: ScopedHistoryEntry) => entry.conversationId === conversationId && entry.url === url;
    const updated = { conversationId, url, title: this.entries.find(matches)?.title ?? url, visitedAt: this.now() };
    this.entries = [updated, ...this.entries.filter((entry) => !matches(entry))];
    this.prune();
    return url;
  }

  updateTitle(conversationId: string, url: string, title: unknown): void {
    const entry = this.entries.find((entry) => entry.conversationId === conversationId && entry.url === url);
    if (entry) entry.title = titleOf(title, url);
  }

  list(conversationId: string, query: unknown = '', limit = 10): AstraBrowserHistoryEntry[] {
    this.prune();
    const text = typeof query === 'string' ? query.slice(0, 2048).trim().toLocaleLowerCase() : '';
    return this.entries
      .filter((entry) => entry.conversationId === conversationId && (!text || (entry.title + ' ' + entry.url).toLocaleLowerCase().includes(text)))
      .slice(0, limit)
      .map(({ url, title, visitedAt }) => ({ url, title, visitedAt }));
  }

  snapshot(): ScopedHistoryEntry[] {
    this.prune();
    return this.entries.map((entry) => ({ ...entry }));
  }
  delete(conversationId: string, url: unknown): void {
    this.entries = this.entries.filter((entry) => entry.conversationId !== conversationId || entry.url !== url);
  }
  clear(conversationId?: string): void {
    this.entries = conversationId === undefined ? [] : this.entries.filter((entry) => entry.conversationId !== conversationId);
  }
}
