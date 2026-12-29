import { useEffect, useState } from 'react';
import { DatabaseIcon } from '@phosphor-icons/react/dist/csr/Database';
import { FolderIcon } from '@phosphor-icons/react/dist/csr/Folder';
import type { FileManagerEntry, FileManagerFavorite, FileManagerLocation, FileManagerRequest, FileManagerResponse, FileManagerSource } from '@astra/shared';
import { FormDialog } from '../../ui/FormDialog.js';
import { Button } from '../../ui/Button.js';
import { OssPathBar } from './OssPathBar.js';
import { BrowseFailure, browseFailureText, ossAddress, readListing } from './fileBrowse.js';

export type OssDestination = { source: FileManagerSource; location: FileManagerLocation; region?: string };
type Props = {
  zh: boolean;
  initial: OssDestination;
  sources: FileManagerSource[];
  favorites: FileManagerFavorite[];
  request: (input: FileManagerRequest) => Promise<FileManagerResponse>;
  onChoose: (target: OssDestination) => void;
  onCancel: () => void;
};
type Page = { folders: FileManagerEntry[]; next?: string; region?: string; writable: boolean };

export function OssDestinationPicker({ zh, initial, sources, favorites, request, onChoose, onCancel }: Props) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const [{ source, location, cursor }, setVisit] = useState<OssDestination & { cursor?: string }>(initial);
  const [editing, setEditing] = useState(false);
  const [page, setPage] = useState<Page | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');
  const options = sources.filter((s) => s.kind === 'oss' && s.browseScope && !s.requiresSecureReauthorization);
  const bookmarks = favorites.filter((ref) => ref.sourceId === source.id && ref.browseScope === source.browseScope && ref.location.container);
  const open = (next: FileManagerLocation, connection = source, more?: string) => {
    if (!more) {
      setPage(null);
      setFilter('');
    }
    setError('');
    setLoading(true);
    setVisit({ source: connection, location: { ...next }, cursor: more });
  };
  useEffect(() => {
    let disposed = false;
    const read = async () => {
      try {
        if (disposed) return;
        const result = await readListing(request, { sourceId: source.id, browseScope: source.browseScope, location }, { cursor });
        if (disposed) return;
        const folders = result.entries.filter((e) => e.kind === 'bucket' || e.kind === 'directory');
        setPage((old) => {
          const merged = new Map((cursor ? old?.folders : [])?.map((e) => [ossAddress(e.location), e]));
          for (const e of folders) merged.set(ossAddress(e.location), e);
          return {
            folders: [...merged.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })),
            region: result.region,
            next: result.nextCursor && result.nextCursor !== cursor ? result.nextCursor : undefined,
            writable: result.canUpload,
          };
        });
      } catch (reason) {
        if (!disposed) setError(browseFailureText(reason instanceof BrowseFailure ? reason.code : 'unknown', zh, location.container ? 'ListObjects' : 'ListBuckets'));
      } finally {
        if (!disposed) setLoading(false);
      }
    };
    queueMicrotask(() => void read());
    return () => {
      disposed = true;
    };
  }, [request, source, location, cursor, zh]);
  const visible = page?.folders.filter((e) => e.name.toLocaleLowerCase().includes(filter.toLocaleLowerCase()));
  const root = { container: source.bucket ?? '', path: source.prefix ?? '' };
  const currentSource = options.some((s) => s.id === source.id && s.browseScope === source.browseScope);
  const canChoose = currentSource && !editing && !!page?.writable && !!location.container && !loading && !error;
  return (
    <FormDialog
      zh={zh}
      className="oss-management-dialog"
      title={t('选择目标目录', 'Choose a destination')}
      busy={false}
      onClose={onCancel}
      submitLabel={t('选此目录', 'Choose folder')}
      submitDisabled={!canChoose}
      onSubmit={(event) => {
        event.preventDefault();
        if (canChoose) onChoose({ source, location, region: page?.region });
      }}
    >
      <section className="oss-picker" aria-label={t('选择目标目录', 'Choose a destination')}>
        <div className="oss-controls">
          <select
            aria-label={t('目标连接', 'Destination connection')}
            value={source.id}
            disabled={loading}
            onChange={(e) => {
              const next = options.find((s) => s.id === e.target.value);
              if (next) open({ container: next.bucket ?? '', path: next.prefix ?? '' }, next);
            }}
          >
            {options.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} · {s.bucket ?? s.detail}
              </option>
            ))}
          </select>
          {bookmarks.length > 0 && (
            <select
              aria-label={t('从收藏选择', 'Choose a bookmark')}
              value=""
              disabled={loading}
              onChange={(e) => {
                const mark = bookmarks.find((ref) => ossAddress(ref.location) === e.target.value);
                if (mark) open(mark.location);
              }}
            >
              <option value="">{t('收藏夹', 'Favorites')}</option>
              {bookmarks.map(({ location: loc }) => (
                <option key={ossAddress(loc)} value={ossAddress(loc)}>
                  {ossAddress(loc)}
                </option>
              ))}
            </select>
          )}
        </div>
        {!currentSource && (
          <div role="alert" className="file-manager-error">
            {t('目标连接已变更，请重新选择。', 'The connection changed. Choose a destination again.')}
          </div>
        )}
        <OssPathBar
          key={JSON.stringify([source.id, source.browseScope, location])}
          onEditingChange={setEditing}
          zh={zh}
          source={source}
          location={location}
          disabled={loading}
          onOpen={(target) => open(target.location)}
          suggestions={bookmarks.map((f) => ossAddress(f.location))}
        />
        {page && (
          <input
            type="search"
            aria-label={t('筛选已加载的目录', 'Filter loaded folders')}
            placeholder={location.container ? t('筛选已加载的目录', 'Filter loaded folders') : t('筛选已加载的 Bucket', 'Filter loaded buckets')}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault();
            }}
          />
        )}
        <div className="oss-picker-list" aria-busy={loading} key={source.id + ossAddress(location)}>
          {visible?.map((e) => (
            <button key={ossAddress(e.location)} type="button" disabled={loading} title={ossAddress(e.location)} onClick={() => open(e.location)}>
              {e.kind === 'bucket' ? <DatabaseIcon size={17} /> : <FolderIcon size={17} />}
              <span>{e.name}</span>
              <small>{e.region}</small>
            </button>
          ))}
          {!loading && visible?.length === 0 && (
            <small>
              {filter
                ? t('已加载项中没有匹配项', 'No matches on loaded pages')
                : page?.next
                  ? t('当前页没有目录，可继续加载', 'No folders on this page. Load more to continue.')
                  : location.container
                    ? t('没有子目录', 'No subfolders')
                    : t('没有可用的 Bucket', 'No buckets available')}
            </small>
          )}
          {loading && <small role="status">{t('正在读取…', 'Loading…')}</small>}
          {page?.next && !error && (
            <Button size="compact" disabled={loading} onClick={() => open(location, source, page.next)}>
              {t('加载更多', 'Load more')}
            </Button>
          )}
          {error && (
            <div role="alert" className="file-manager-error">
              {error}
              <div className="oss-controls">
                <Button size="compact" onClick={() => open(location, source, cursor)}>
                  {t('重试', 'Retry')}
                </Button>
                <Button size="compact" onClick={() => open(root)}>
                  {t('返回根目录', 'Go to root')}
                </Button>
              </div>
            </div>
          )}
        </div>
        <div className="oss-picker-choice">
          <span title={ossAddress(location)}>{location.container ? ossAddress(location) : t('请选择 Bucket', 'Choose a bucket')}</span>
        </div>
        {location.container && page && !page.writable && <small>{t('当前连接不能写入这个目录。', 'This connection cannot write to this folder.')}</small>}
      </section>
    </FormDialog>
  );
}
