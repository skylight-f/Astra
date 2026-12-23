import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
import { ImageSquareIcon } from '@phosphor-icons/react/dist/csr/ImageSquare';
import { CopySimpleIcon } from '@phosphor-icons/react/dist/csr/CopySimple';
import { AstraSelect } from '../../AstraSelect.js';
import { Button } from '../../ui/Button.js';
import { copyText } from '../../ui/clipboard.js';
import { AstraApiError } from '../../transport/localApiTransport.js';
import type { DouyinCliResult } from '@astra/shared';
import type { DouyinApiClient, DouyinVideoRange } from './douyinApiClient.js';

type Kind = 'videos' | 'favorites';
type StatKey = 'play_count' | 'digg_count' | 'comment_count' | 'share_count';
const statKeys: StatKey[] = ['play_count', 'digg_count', 'comment_count', 'share_count'];
const statLabels: Record<StatKey, [string, string]> = { play_count: ['播放', 'Plays'], digg_count: ['点赞', 'Likes'], comment_count: ['评论', 'Comments'], share_count: ['分享', 'Shares'] };
type Item = { key: string; id?: string; title?: string; time?: number; coverRef?: string; stats?: Partial<Record<StatKey, string>> };
type Range = { from: string; to: string; count: string };
type Page = { items: Item[]; cursor?: string; hasMore: boolean; known: boolean };
const records = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined);
function pick(source: Record<string, unknown> | undefined, keys: string[]) {
  for (const key of keys) {
    const value = source?.[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}
function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
function timestamp(value: unknown): number | undefined {
  if (typeof value === 'string' && !/^\d+$/u.test(value)) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : undefined;
  }
  const n = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(n)) return undefined;
  const ms = n > 1e17 ? n / 1e6 : n > 1e14 ? n / 1e3 : n > 1e11 ? n : n * 1000;
  return ms > 946684800000 && ms < 4102444800000 ? Math.round(ms) : undefined;
}
function idOf(value: unknown) {
  return typeof value === 'string' && /^[1-9]\d{0,31}$/u.test(value) ? value : typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : undefined;
}
function countOf(value: unknown): string | undefined {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? String(value) : undefined;
  if (typeof value === 'string' && /^\d{1,20}$/u.test(value)) return BigInt(value).toString();
  return undefined;
}
function statValues(source: Record<string, unknown>, base: Record<string, unknown>, info?: Record<string, unknown>): Item['stats'] {
  // 旧版官方列表只确证 statistics 中这些统计语义，不将任意数字字段解释为互动量。
  const actual = records(pick(base, ['statistics', 'Statistics'])) ?? records(pick(info, ['statistics', 'Statistics'])) ?? records(pick(source, ['statistics', 'Statistics']));
  if (!actual) return undefined;
  const stats: Partial<Record<StatKey, string>> = {};
  for (const key of statKeys) {
    const value = countOf(actual[key]);
    if (value !== undefined) stats[key] = value;
  }
  return Object.keys(stats).length ? stats : undefined;
}
function parseItem(value: unknown, index: number): Item | null {
  const source = records(value);
  if (!source) return null;
  const info = records(pick(source, ['ItemInfo', 'item_info', 'AwemeInfo', 'aweme_info']));
  const base = records(pick(info, ['BaseInfo', 'base_info'])) ?? source;
  const id = idOf(pick(base, ['Id', 'item_id', 'itemId', 'aweme_id', 'awemeId', 'video_id', 'videoId', 'id']) ?? pick(source, ['item_id', 'aweme_id', 'video_id', 'id']));
  const title = str(pick(base, ['ItemTitle', 'item_title', 'Title', 'title', 'Desc', 'desc', 'description', 'caption', 'Caption', 'video_title']) ?? pick(source, ['title', 'desc', 'caption', 'video_title']));
  const time = timestamp(
    pick(base, ['CreateTime', 'create_time', 'publish_time', 'createTime', 'publishTime', 'release_time', 'create_time_ms', 'publish_time_ms']) ?? pick(source, ['create_time', 'publish_time', 'createTime', 'publishTime']),
  );
  if (!id && !title) return null;
  const coverRef = typeof source.coverRef === 'string' && /^[a-f0-9]{32}$/u.test(source.coverRef) ? source.coverRef : undefined;
  return { key: id ? 'id:' + id : 'missing:' + index + ':' + (title ?? ''), id, title, time, coverRef, stats: statValues(source, base, info) };
}
function cursorOf(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  return typeof value === 'string' && /^\d{1,20}$/u.test(value) && /[1-9]/u.test(value) ? value : undefined;
}
function parsePage(value: unknown, depth = 0): Page {
  if (Array.isArray(value)) return { items: value.map(parseItem).filter((item): item is Item => item !== null), known: true, hasMore: false };
  const source = records(value);
  if (!source || depth > 5) return { items: [], known: false, hasMore: false };
  const raw = pick(source, ['AwemeList', 'aweme_list', 'Items', 'item_list', 'list', 'items', 'videos', 'video_list', 'publish_list', 'collect_list', 'data_list', 'results', 'records']);
  const cursor = cursorOf(pick(source, ['Cursor', 'cursor', 'next_cursor', 'nextCursor']));
  const more = pick(source, ['HasMore', 'has_more', 'hasMore']);
  if (Array.isArray(raw)) return { items: raw.map(parseItem).filter((item): item is Item => item !== null), cursor, hasMore: more === true || more === 1, known: true };
  for (const key of ['data', 'Data', 'result']) {
    if (source[key] === undefined) continue;
    const nested = parsePage(source[key], depth + 1);
    if (nested.known) return { ...nested, cursor: cursor ?? nested.cursor, hasMore: more === undefined ? nested.hasMore : more === true || more === 1 };
  }
  return { items: [], known: false, hasMore: false };
}
function mergeItems(current: Item[], next: Item[], offset: number) {
  const seen = new Set(current.map((item) => item.key));
  const merged = [...current];
  for (const item of next) {
    const candidate = item.id ? item : { ...item, key: 'page:' + offset + ':' + item.key };
    if (!seen.has(candidate.key)) {
      seen.add(candidate.key);
      merged.push(candidate);
    }
  }
  return merged;
}
function rangeParams(range: Range, kind: Kind): DouyinVideoRange | null {
  const count = Number(range.count);
  if (!Number.isInteger(count) || count < 1 || count > 30) return null;
  const date = (input: string, end: boolean): string | undefined => {
    if (!input) return undefined;
    const time = new Date(input + 'T00:00:00');
    if (!Number.isFinite(time.getTime()) || time.getTime() < 0) return undefined;
    if (end) time.setDate(time.getDate() + 1);
    // 官方 max-time 为排他上界：结束日期对应次日当地零点，保留各自时间戳精度。
    return (BigInt(time.getTime()) * (kind === 'favorites' ? 1000n : 1n)).toString();
  };
  const minTime = date(range.from, false),
    maxTime = date(range.to, true);
  if ((range.from && !minTime) || (range.to && !maxTime) || (minTime !== undefined && maxTime !== undefined && BigInt(minTime) >= BigInt(maxTime))) return null;
  return { count, minTime, maxTime };
}
function safeError(result: DouyinCliResult, zh: boolean) {
  // 后端仅允许安全错误码；不把 CLI 原始响应或链接、日志原文带进界面。
  const code = result.error?.code;
  const safe = typeof code === 'string' && /^[A-Z0-9_-]{1,80}$/u.test(code) ? code : '';
  return (zh ? '请求未成功，请核对授权、输入或网络后重试。' : 'Request failed. Check authorization, input or connectivity and retry.') + (safe ? ' (' + safe + ')' : '');
}
function timeLabel(value: number | undefined, zh: boolean) {
  return value === undefined ? undefined : new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(value);
}
type CoverLoader = (ref: string, signal: AbortSignal) => Promise<string | null>;
function safeCoverData(value: unknown): string | null {
  // 不接受外部 URL、SVG、HTML 或任意 data 类型。宿主另做尺寸/文件签名和下载限制。
  return typeof value === 'string' && value.length <= 4 * 1024 * 1024 && /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/u.test(value) ? value : null;
}
/** 可见封面查询限制同时三条，排队取消时不再向 Core 请求。 */
function accountChanged(error: unknown) {
  return error instanceof AstraApiError && error.status === 409 && error.error === 'ASTRA_DOUYIN_ACCOUNT_CHANGED';
}
function coverLoader(client: DouyinApiClient, onAccountChanged: () => void): CoverLoader {
  let active = 0;
  let invalidated = false;
  const queue: Array<() => void> = [];
  function drain() {
    while (active < 3 && queue.length) {
      const job = queue.shift();
      job?.();
    }
  }
  return (ref, signal) =>
    new Promise<string | null>((resolve) => {
      const abortQueued = () => {
        const index = queue.indexOf(job);
        if (index >= 0) {
          queue.splice(index, 1);
          resolve(null);
        }
      };
      const job = () => {
        signal.removeEventListener('abort', abortQueued);
        if (signal.aborted || invalidated) {
          resolve(null);
          return;
        }
        active++;
        void client
          .loadDouyinCover(ref, signal)
          .then((result) => resolve(result.ok ? safeCoverData(result.dataUrl) : null))
          .catch((cause: unknown) => {
            if (!signal.aborted && !invalidated && accountChanged(cause)) {
              invalidated = true;
              onAccountChanged();
            }
            resolve(null);
          })
          .finally(() => {
            active--;
            drain();
          });
      };
      if (signal.aborted || invalidated) {
        resolve(null);
        return;
      }
      signal.addEventListener('abort', abortQueued, { once: true });
      queue.push(job);
      drain();
    });
}
function DouyinCover({ coverRef, load, enabled, zh }: { coverRef?: string; load: CoverLoader; enabled: boolean; zh: boolean }) {
  const holder = useRef<HTMLDivElement>(null);
  const [result, setResult] = useState<{ ref: string; state: 'loading' | 'failed' | 'ready'; data?: string } | null>(null);
  const current = result?.ref === coverRef ? result : null;
  useEffect(() => {
    if (!coverRef || !enabled || current?.state === 'ready' || current?.state === 'failed' || !holder.current) return;
    const controller = new AbortController();
    let observer: IntersectionObserver | undefined;
    let started = false;
    const start = () => {
      if (started || controller.signal.aborted) return;
      started = true;
      observer?.disconnect();
      setResult({ ref: coverRef, state: 'loading' });
      void load(coverRef, controller.signal).then((data) => {
        if (controller.signal.aborted) return;
        setResult(data ? { ref: coverRef, state: 'ready', data } : { ref: coverRef, state: 'failed' });
      });
    };
    if (typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting && entry.intersectionRatio > 0)) start();
        },
        { threshold: 0.01 },
      );
      observer.observe(holder.current);
    }
    return () => {
      observer?.disconnect();
      controller.abort();
    };
    // 结果属于 ref；不因 loading 状态引起请求重复。ref/账户变化和条件失效会取消。
  }, [coverRef, load, enabled]);
  const label = !coverRef ? (zh ? '未返回封面' : 'Cover unavailable') : current?.state === 'failed' ? (zh ? '封面加载失败' : 'Cover failed') : zh ? '封面待加载' : 'Cover pending';
  return (
    <div className="douyin-cover" ref={holder} aria-label={current?.state === 'ready' ? (zh ? '作品封面' : 'Work cover') : label}>
      {current?.state === 'ready' && current.data ? (
        <img src={current.data} alt={zh ? '作品封面' : 'Work cover'} referrerPolicy="no-referrer" draggable={false} onError={() => setResult({ ref: coverRef!, state: 'failed' })} />
      ) : (
        <div className="douyin-cover-placeholder">
          <ImageSquareIcon size={22} weight="regular" aria-hidden="true" />
          <span>{label}</span>
        </div>
      )}
    </div>
  );
}
function statsText(value: string, zh: boolean) {
  return new Intl.NumberFormat(zh ? 'zh-CN' : 'en-US').format(BigInt(value));
}
const emptyRange: Range = { from: '', to: '', count: '20' };
export function DouyinContentPane({
  kind,
  client,
  zh,
  allowed,
  active,
  onAccount,
  onAccountChanged,
  onTranscript,
}: {
  kind: Kind;
  client: DouyinApiClient;
  zh: boolean;
  allowed: boolean;
  active: boolean;
  onAccount(): void;
  onAccountChanged(): void;
  onTranscript(value: string): void;
}) {
  const loadCover = useMemo(() => coverLoader(client, onAccountChanged), [client, onAccountChanged]);
  const [range, setRange] = useState<Range>(emptyRange);
  const [items, setItems] = useState<Item[]>([]);
  const [committed, setCommitted] = useState<DouyinVideoRange | null>(null);
  const [cursor, setCursor] = useState<string | undefined>();
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const generation = useRef(0);
  const pending = useRef(false);
  const live = useRef(allowed);
  live.current = allowed;
  const encountered = useRef(new Set<string>());
  const pageIndex = useRef(0);
  const valid = rangeParams(range, kind);
  const changed = Boolean(committed && JSON.stringify(valid) !== JSON.stringify(committed));
  useEffect(
    () => () => {
      generation.current++;
      pending.current = false;
    },
    [client],
  );
  useEffect(() => {
    if (!allowed) {
      generation.current++;
      pending.current = false;
      setLoading(false);
      setCommitted(null);
      setItems([]);
      setCursor(undefined);
      setHasMore(false);
      setError('');
      setNotice('');
    }
  }, [allowed]);
  function clear() {
    generation.current++;
    pending.current = false;
    setRange(emptyRange);
    setItems([]);
    setCommitted(null);
    setCursor(undefined);
    setHasMore(false);
    setError('');
    setNotice('');
    setLoading(false);
    encountered.current.clear();
  }
  function edit(patch: Partial<Range>) {
    generation.current++;
    pending.current = false;
    setLoading(false);
    setRange((value) => ({ ...value, ...patch }));
    setError('');
    setNotice('');
  }
  async function load(append: boolean) {
    if (!allowed || pending.current || !valid || (append && (!hasMore || !committed || !cursor || changed))) return;
    const sequence = ++generation.current;
    pending.current = true;
    setLoading(true);
    setError('');
    setNotice('');
    const params: DouyinVideoRange = append && committed ? { ...committed, maxTime: cursor } : valid;
    const same = () => sequence === generation.current && live.current;
    try {
      const result = await (kind === 'videos' ? client.loadDouyinVideos(params) : client.loadDouyinFavorites(params));
      if (!same()) return;
      if (!result.ok) {
        setError(safeError(result, zh));
        return;
      }
      const page = parsePage(result.data);
      if (!page.known) {
        setError(zh ? '服务返回了无法识别的列表格式，未覆盖已读取结果。' : 'The service returned an unrecognized list format. Existing results are preserved.');
        return;
      }
      if (!append) {
        setCommitted(valid);
        encountered.current.clear();
        pageIndex.current = 0;
      }
      const index = pageIndex.current++;
      setItems((current) => mergeItems(append ? current : [], page.items, index));
      const next = page.cursor;
      const upper = params.maxTime !== undefined ? BigInt(params.maxTime) : undefined;
      const lower = params.minTime !== undefined ? BigInt(params.minTime) : undefined;
      const realNext = Boolean(page.hasMore && next && !encountered.current.has(next) && (upper === undefined || BigInt(next) < upper) && (lower === undefined || BigInt(next) > lower));
      if (realNext && next) encountered.current.add(next);
      setCursor(realNext ? next : undefined);
      setHasMore(realNext);
      if (page.hasMore && !realNext) setNotice(zh ? '服务提示还有记录，但未返回可继续的真实游标，已停止分页。' : 'The service reports more records but provided no usable forward cursor. Pagination stopped.');
    } catch (cause) {
      if (same() && accountChanged(cause)) {
        clear();
        onAccountChanged();
      } else if (same()) setError(zh ? '读取失败。之前已读取的结果将保留，请重试。' : 'Read failed. Existing results are retained; retry manually.');
    } finally {
      if (same()) {
        pending.current = false;
        setLoading(false);
      }
    }
  }
  return (
    <div className="douyin-panel">
      <div className="douyin-toolbar douyin-range-toolbar">
        <div className="douyin-range-fields">
          <label>
            <span>{zh ? '开始日期' : 'From'}</span>
            <input
              type="date"
              aria-label={kind === 'videos' ? (zh ? '作品开始日期' : 'Works start date') : zh ? '收藏开始日期' : 'Favorites start date'}
              value={range.from}
              max={range.to || undefined}
              onChange={(event) => edit({ from: event.target.value })}
            />
          </label>
          <label>
            <span>{zh ? '结束日期' : 'To'}</span>
            <input
              type="date"
              aria-label={kind === 'videos' ? (zh ? '作品结束日期' : 'Works end date') : zh ? '收藏结束日期' : 'Favorites end date'}
              value={range.to}
              min={range.from || undefined}
              onChange={(event) => edit({ to: event.target.value })}
            />
          </label>
          <label>
            <span>{zh ? '每页条数' : 'Items per page'}</span>
            <AstraSelect
              size="compact"
              ariaLabel={kind === 'videos' ? (zh ? '每页作品数量' : 'Works per page') : zh ? '每页收藏数量' : 'Favorites per page'}
              value={range.count}
              options={Array.from({ length: 30 }, (_, index) => ({ value: String(index + 1), label: String(index + 1) }))}
              onChange={(count) => edit({ count })}
            />
          </label>
        </div>
        <div className="douyin-actions">
          <Button size="compact" variant="primary" disabled={!allowed || !valid} busy={loading} onClick={() => void load(false)}>
            <ArrowClockwiseIcon size={14} aria-hidden="true" />
            {zh ? '查询' : 'Query'}
          </Button>
          <Button size="compact" onClick={clear}>
            {zh ? '清除条件与结果' : 'Clear filters and results'}
          </Button>
        </div>
      </div>
      {!allowed ? (
        <p className="douyin-muted">
          {zh ? '请核对账号状态与相关授权，授权有效后才能读取。' : 'Check account status and permissions before reading.'}{' '}
          <button className="douyin-link" type="button" onClick={onAccount}>
            {zh ? '账号与授权' : 'Account and authorization'}
          </button>
        </p>
      ) : null}
      {allowed && !valid ? (
        <p className="douyin-error" role="alert">
          {zh ? '日期范围无效，请检查开始和结束日期。' : 'Invalid date range.'}
        </p>
      ) : null}
      {allowed && error ? (
        <p role="alert" className="douyin-error">
          {error}
        </p>
      ) : null}
      {allowed && changed ? <p className="douyin-warn">{zh ? '查询条件已改变，下方仍为上次读取结果；点击查询更新。' : 'Filters changed. Results below are from the last successful query. Query again to update.'}</p> : null}
      {allowed && notice ? (
        <p role="status" className="douyin-warn">
          {notice}
        </p>
      ) : null}
      {allowed && loading ? (
        <p role="status" className="douyin-muted">
          {zh ? '正在读取…' : 'Reading…'}
        </p>
      ) : null}
      {allowed && committed ? (
        <p className="douyin-muted" role="status">
          {zh ? '已读取' : 'Loaded'} {items.length} {zh ? '条' : 'items'}
          {kind === 'favorites' ? (zh ? ' · 仅显示接口实际返回的收藏作品信息' : ' · Information returned by the favorites endpoint') : zh ? ' · 账号自己的作品' : ' · Your own works'}
        </p>
      ) : null}
      {allowed && items.length ? (
        <ul className="douyin-list">
          {items.map((item) => (
            <li className="douyin-row douyin-media-row" key={item.key}>
              <DouyinCover coverRef={item.coverRef} load={loadCover} enabled={allowed && active && !changed} zh={zh} />
              <div className="douyin-row-main">
                <span className="douyin-row-title">{item.title ?? (zh ? '未返回标题' : 'Title unavailable')}</span>
                <span className="douyin-row-meta">
                  {item.id ?? (zh ? '未返回有效作品 ID' : 'No valid work ID')}
                  {item.time !== undefined ? ' · ' + timeLabel(item.time, zh) : ''}
                </span>
                {item.stats ? (
                  <div className="douyin-row-stats">
                    {statKeys
                      .filter((key) => item.stats?.[key] !== undefined)
                      .map((key) => (
                        <span key={key}>
                          {statLabels[key][zh ? 0 : 1]} <strong>{statsText(item.stats![key]!, zh)}</strong>
                        </span>
                      ))}
                  </div>
                ) : null}
              </div>
              <Button size="compact" disabled={!item.id} onClick={() => onTranscript(item.id!)}>
                {zh ? '提取文案' : 'Extract transcript'}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {allowed && !loading && !items.length && !error ? (
        <p className="douyin-empty">{committed ? (zh ? '该条件下未返回记录。' : 'No records returned for these filters.') : zh ? '点击查询读取作品，不会自动拉取。' : 'Click Query to read works. Nothing is fetched automatically.'}</p>
      ) : null}
      {allowed && hasMore && !changed ? (
        <div className="douyin-more">
          <Button busy={loading} onClick={() => void load(true)}>
            {zh ? '加载更多' : 'Load more'}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
function normalizedInput(raw: string): string | null {
  const input = raw.trim();
  if (/^[1-9]\d{0,31}$/u.test(input)) return input;
  if (input.length > 2048 || /\s/u.test(input)) return null;
  try {
    const url = new URL(input);
    if (url.protocol !== 'https:' || !['www.douyin.com', 'douyin.com'].includes(url.hostname) || url.port || url.username || url.password) return null;
    const match = /^\/(?:video|note)\/([1-9]\d{0,31})\/?$/u.exec(url.pathname);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}
function transcriptText(value: unknown, depth = 0): string | undefined {
  const source = records(value);
  if (!source || depth > 4) return undefined;
  const direct = str(pick(source, ['high_quality_text', 'HighQualityText', 'transcript']));
  if (direct) return direct;
  for (const key of ['data', 'result', 'video', 'item']) {
    const nested = transcriptText(source[key], depth + 1);
    if (nested) return nested;
  }
  return undefined;
}
export function DouyinTranscriptPane({
  client,
  zh,
  allowed,
  selected,
  onAccount,
  onAccountChanged,
}: {
  client: DouyinApiClient;
  zh: boolean;
  allowed: boolean;
  selected?: { value: string; sequence: number };
  onAccount(): void;
  onAccountChanged(): void;
}) {
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const generation = useRef(0),
    pending = useRef(false);
  const live = useRef(allowed);
  live.current = allowed;
  function change(value: string) {
    generation.current++;
    pending.current = false;
    setInput(value);
    setLoading(false);
    setText('');
    setError('');
    setCopied('');
  }
  useEffect(() => {
    if (selected) change(selected.value);
  }, [selected]);
  useEffect(() => {
    if (!allowed) {
      generation.current++;
      pending.current = false;
      setLoading(false);
      setText('');
      setError('');
      setCopied('');
    }
  }, [allowed]);
  useEffect(
    () => () => {
      generation.current++;
      pending.current = false;
    },
    [client],
  );
  const normalized = normalizedInput(input);
  async function extract() {
    if (!normalized || !allowed || pending.current) return;
    const sequence = ++generation.current;
    pending.current = true;
    setLoading(true);
    setError('');
    setCopied('');
    try {
      const result = await client.loadDouyinVideoText(normalized);
      if (sequence !== generation.current || !live.current) return;
      if (!result.ok) {
        setError(safeError(result, zh));
        return;
      }
      const value = transcriptText(result.data);
      if (value) setText(value);
      else {
        setText('');
        setError(zh ? '接口未返回可用文案。' : 'No transcript was returned.');
      }
    } catch (cause) {
      if (sequence === generation.current && live.current && accountChanged(cause)) {
        change('');
        onAccountChanged();
      } else if (sequence === generation.current && live.current) setError(zh ? '文案提取失败，请核对授权后重试。' : 'Transcript extraction failed. Check authorization and retry.');
    } finally {
      if (sequence === generation.current) {
        pending.current = false;
        setLoading(false);
      }
    }
  }
  return (
    <div className="douyin-panel">
      <section className="douyin-card douyin-transcript-input">
        <div className="douyin-card-head">
          <h2>{zh ? '提取作品文案' : 'Extract work transcript'}</h2>
        </div>
        <p className="douyin-muted">
          {zh
            ? '支持数字作品 ID、douyin.com / www.douyin.com 的 /video 或 /note 完整 HTTPS 链接。仅提取官方接口返回的文案，不下载作品。短链接和整段分享文字无法安全解析，请使用完整链接或作品 ID。'
            : 'Supports numeric work IDs and full HTTPS douyin.com or www.douyin.com /video or /note links. Extracts the transcript returned by the official endpoint; no download. Shortlinks and entire share messages cannot be resolved safely.'}
        </p>
        <label className="douyin-transcript-label">
          <span>{zh ? '作品 ID 或完整链接' : 'Work ID or full URL'}</span>
          <input
            aria-label={zh ? '作品 ID 或完整链接' : 'Work ID or full URL'}
            value={input}
            maxLength={2048}
            onChange={(event) => change(event.target.value)}
            placeholder={zh ? '输入数字 ID 或抖音完整链接' : 'Numeric ID or full Douyin URL'}
          />
        </label>
        {input.trim() && !normalized ? (
          <p role="alert" className="douyin-error">
            {zh ? '请输入有效数字 ID 或官方完整作品链接，不支持短链接。' : 'Enter a valid numeric ID or full official work URL, not a shortlink.'}
          </p>
        ) : null}
        {!allowed ? (
          <p className="douyin-muted">
            {zh ? '请先核对文案提取授权。' : 'Check transcript authorization first.'}{' '}
            <button type="button" className="douyin-link" onClick={onAccount}>
              {zh ? '账号与授权' : 'Account and authorization'}
            </button>
          </p>
        ) : null}
        <div className="douyin-actions">
          <Button variant="primary" disabled={!allowed || !normalized} busy={loading} onClick={() => void extract()}>
            {text ? (zh ? '重新提取' : 'Extract again') : zh ? '提取文案' : 'Extract transcript'}
          </Button>
          <Button onClick={() => change('')}>{zh ? '清除输入与结果' : 'Clear input and result'}</Button>
        </div>
        {loading ? (
          <p role="status" className="douyin-muted">
            {zh ? '正在提取文案…' : 'Extracting transcript…'}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="douyin-error">
            {error}
          </p>
        ) : null}
      </section>
      {allowed && text ? (
        <section className="douyin-card douyin-transcript">
          <div className="douyin-card-head">
            <h2>{zh ? '文案结果' : 'Transcript result'}</h2>
            <Button
              size="compact"
              onClick={async () => {
                setCopied((await copyText(text)) ? (zh ? '已复制' : 'Copied') : zh ? '复制失败' : 'Copy failed');
              }}
            >
              <CopySimpleIcon size={14} aria-hidden="true" />
              {zh ? '复制文案' : 'Copy transcript'}
            </Button>
          </div>
          <pre className="douyin-transcript-text">{text}</pre>
          {copied ? (
            <p role="status" className="douyin-muted">
              {copied}
            </p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
