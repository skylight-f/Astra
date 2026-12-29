import { useEffect, useRef, useMemo, useState } from 'react';
import { GearSixIcon } from '@phosphor-icons/react/dist/csr/GearSix';
import { ArrowClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
import { DownloadSimpleIcon } from '@phosphor-icons/react/dist/csr/DownloadSimple';
import { UploadSimpleIcon } from '@phosphor-icons/react/dist/csr/UploadSimple';
import { FilesIcon } from '@phosphor-icons/react/dist/csr/Files';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';
import type { FileManagerRequest, FileManagerSource, FileManagerTransfer, FileManagerTransferItem } from '@astra/shared';
import { Button } from '../../ui/Button.js';
import { bytes, transferNeedsReview } from './fileBrowse.js';

export type TransferCommand = Extract<FileManagerRequest, { action: 'pause' | 'resume' | 'cancel' | 'oss-confirm-move-delete' | 'reveal-oss-download' | 'keep-move-originals' | 'clear-finished-jobs' | 'acknowledge-interrupted-job' }>;
interface Props {
  jobs: FileManagerTransfer[];
  sources: FileManagerSource[];
  busy: boolean;
  error: string;
  zh: boolean;
  onRun(commands: TransferCommand[]): Promise<number>;
  onRefresh(): Promise<void>;
  onSettings(): void;
  onClose(): void;
}
const statusNames: Record<FileManagerTransfer['status'], [string, string]> = {
  queued: ['排队中', 'Queued'],
  running: ['传输中', 'Running'],
  pausing: ['暂停中', 'Pausing'],
  paused: ['已暂停', 'Paused'],
  completed: ['已完成', 'Completed'],
  failed: ['失败', 'Failed'],
  cancelled: ['已取消', 'Cancelled'],
  interrupted: ['已中断', 'Interrupted'],
};

const directions = ['all', 'upload', 'download', 'copy'] as const;
const directionName = { all: ['全部', 'All'], upload: ['上传', 'Uploads'], download: ['下载', 'Downloads'], copy: ['复制', 'Copies'] };
const icons = { upload: UploadSimpleIcon, download: DownloadSimpleIcon, copy: FilesIcon };
const isActive = (job: FileManagerTransfer) => ['queued', 'running', 'pausing'].includes(job.status);
const pausable = (job: FileManagerTransfer) => job.resumable && (job.status === 'queued' || job.status === 'running');
const resumable = (job: FileManagerTransfer) => job.resumable && job.status === 'paused';
const finished = (job: FileManagerTransfer) => !job.moveReview && ['completed', 'failed', 'cancelled'].includes(job.status);
// 根据两次宿主回执的字节增量估算，排队、暂停、恢复都重新采样。
function TransferSpeed({ job, zh }: { job: FileManagerTransfer; zh: boolean }) {
  const previous = useRef<{ bytes: number; at: number } | null>(null);
  const [speed, setSpeed] = useState(0);
  useEffect(() => {
    const now = performance.now();
    const old = previous.current;
    if (old && now - old.at < 500) return;
    previous.current = { bytes: job.transferred, at: now };
    setSpeed(old && job.transferred > old.bytes ? ((job.transferred - old.bytes) * 1000) / (now - old.at) : 0);
  }, [job]);
  if (!speed) return null;
  const seconds = job.total && job.total > job.transferred ? Math.ceil((job.total - job.transferred) / speed) : 0;
  const time = seconds > 3600 ? Math.ceil(seconds / 3600) + (zh ? ' 小时' : ' h') : seconds >= 60 ? Math.ceil(seconds / 60) + (zh ? ' 分钟' : ' min') : seconds + (zh ? ' 秒' : ' s');
  return (
    <small>
      {bytes(speed)}/s{seconds ? ' · ' + (zh ? '约剩 ' : '~') + time : ''}
    </small>
  );
}
function TransferItems({ items, zh, reveal, disabled, query }: { items: FileManagerTransferItem[]; query: string; zh: boolean; reveal?: (id: string) => void; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const skipped = items.filter((item) => item.skipped).length;
  const complete = items.filter((item) => item.status === 'completed' && !item.skipped).length;
  const [page, setPage] = useState(0);
  const [errorsOnly, setErrorsOnly] = useState(false);
  const matches = useMemo(() => {
    if (!open) return [];
    const term = query.trim().toLocaleLowerCase();
    const subset = errorsOnly ? items.filter((item) => (item.error && !item.skipped) || item.sourceDeletion === 'unknown') : items;
    if (!term) return subset;
    const found = subset.filter((item) => [item.name, item.location.path, item.location.container, item.error].some((text) => text?.toLocaleLowerCase().includes(term)));
    return found.length ? found : subset;
  }, [items, open, query, errorsOnly]);
  const last = Math.ceil(matches.length / 50) - 1;
  const current = Math.max(0, Math.min(page, last));
  const showErrors = items.some((item) => (item.error && !item.skipped) || item.sourceDeletion === 'unknown');
  return (
    <details className="file-manager-job-items" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        {zh ? '明细' : 'Details'} · {complete}/{items.length} {zh ? '项完成' : 'completed'}
        {skipped ? (zh ? ' · 跳过 ' + skipped + ' 项' : ' · ' + skipped + ' skipped') : ''}
      </summary>
      {open && (showErrors || items.length > 50) && (
        <div className="file-manager-transfer-actions">
          {showErrors && (
            <Button
              size="compact"
              aria-pressed={errorsOnly}
              onClick={() => {
                setErrorsOnly((value) => !value);
                setPage(0);
              }}
            >
              {errorsOnly ? (zh ? '显示全部' : 'Show all') : zh ? '只看异常' : 'Errors only'}
            </Button>
          )}
          <span>
            {matches.length} {zh ? '项' : 'items'}
          </span>
          {last > 0 && (
            <>
              <Button size="compact" disabled={current === 0} onClick={() => setPage(current - 1)}>
                {zh ? '上一页' : 'Previous'}
              </Button>
              <span>
                {current + 1}/{last + 1}
              </span>
              <Button size="compact" disabled={current === last} onClick={() => setPage(current + 1)}>
                {zh ? '下一页' : 'Next'}
              </Button>
            </>
          )}
        </div>
      )}
      {open &&
        matches.slice(current * 50, current * 50 + 50).map((item) => (
          <div key={item.id}>
            <span>
              {item.name} · {item.skipped ? (zh ? '已跳过' : 'Skipped') : statusNames[item.status][zh ? 0 : 1]} · {bytes(item.transferred)} / {bytes(item.total)}
              {item.sourceDeletion &&
                ' · ' +
                  {
                    pending: zh ? '源待确认删除' : 'Source awaiting deletion',
                    deleting: zh ? '源删除待核对' : 'Source deletion pending',
                    deleted: zh ? '源删除已确认' : 'Source deletion confirmed',
                    unknown: zh ? '源删除结果未知' : 'Source deletion unknown',
                  }[item.sourceDeletion]}
              {item.error && !item.skipped && <small className="file-manager-error">{item.error}</small>}
            </span>
            {reveal && item.status === 'completed' && !item.skipped && (
              <Button size="compact" disabled={disabled} onClick={() => reveal(item.id)}>
                {zh ? '定位' : 'Show in folder'}
              </Button>
            )}
          </div>
        ))}
    </details>
  );
}
export function FileManagerTransfers({ jobs, sources, busy, error, zh, onRun, onRefresh, onSettings, onClose }: Props) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const [direction, setDirection] = useState<(typeof directions)[number]>('all');
  const [status, setStatus] = useState('all');
  const [query, setQuery] = useState('');
  const [message, setMessage] = useState('');
  const [expanded, setExpanded] = useState(false);
  const sourceNames = useMemo(() => new Map(sources.map((source) => [source.id, source.name])), [sources]);
  const visible = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    const includes = (text?: string) => text?.toLocaleLowerCase().includes(term);
    return jobs.filter((job) => {
      if (direction !== 'all' && job.direction !== direction) return false;
      if (status !== 'all' && !(status === 'active' ? isActive(job) : status === 'review' ? transferNeedsReview(job) : job.status === status)) return false;
      return (
        !term ||
        includes(job.title) ||
        includes(job.error) ||
        includes(sourceNames.get(job.sourceId)) ||
        (job.destinationSourceId && includes(sourceNames.get(job.destinationSourceId))) ||
        job.items?.some((item) => includes(item.name) || includes(item.location.path) || includes(item.location.container) || includes(item.error))
      );
    });
  }, [jobs, direction, status, query, sourceNames]);
  const active = jobs.some(isActive);
  const blocked = busy || !!error;
  const toClear = visible.filter(finished);
  const reset = () => {
    setStatus('all');
    setDirection('all');
    setQuery('');
    setMessage('');
  };
  async function run(commands: TransferCommand[]) {
    if (blocked || !commands.length) return;
    setMessage('');
    const failures = await onRun(commands);
    if (failures)
      setMessage(
        commands[0]!.action === 'reveal-oss-download'
          ? t('未能定位下载文件。请检查文件是否被移动或更改。', 'Could not locate the download. The file may have moved or changed.')
          : t(failures + ' 项操作未确认，请刷新队列后核对。不会自动重试。', failures + ' actions unconfirmed. Refresh and check before retrying.'),
      );
    else if (commands.length > 1) setMessage(t('已提交 ' + commands.length + ' 项操作，可在队列中查看进度。', 'Submitted ' + commands.length + ' actions. Check progress in the queue.'));
  }
  function change(kind: 'pause' | 'resume' | 'cancel', rows: FileManagerTransfer[]) {
    if (kind === 'resume' && !window.confirm(t('确认继续所选的 ' + rows.length + ' 个断点传输？将重新核对来源和目标。', 'Resume ' + rows.length + ' transfers after rechecking the sources and destinations?'))) return;
    if (kind === 'cancel' && !window.confirm(t('取消此传输？未完成的分片和临时文件将尝试清理，已完成的文件会保留。', 'Cancel this transfer and clean up unfinished parts? Completed files are kept.'))) return;
    void run(rows.map(({ id: jobId }) => (kind === 'resume' ? { action: 'resume', jobId, confirmed: true } : { action: kind, jobId })));
  }
  function clear() {
    if (
      !toClear.length ||
      active ||
      !window.confirm(t('清理当前结果中 ' + toClear.length + ' 条已结束记录？文件、移动待确认项和中断记录会保留。', 'Clear ' + toClear.length + ' finished records in these results? Files, pending moves and interrupted jobs are kept.'))
    )
      return;
    void run([{ action: 'clear-finished-jobs', jobIds: toClear.map((job) => job.id), confirmed: true }]);
  }
  function deleteOriginals(job: FileManagerTransfer) {
    if (
      !window.confirm(
        t(
          '删除这批已核验副本的原对象？开启版本控制时将添加删除标记，暂停时可能覆盖 null 版本，未开启或状态未知时可能永久删除。核对与删除之间仍可能有并发写入。',
          'Delete original objects? Enabled versioning adds delete markers. Suspended versioning can replace null versions. Otherwise deletion may be permanent. Concurrent writes are possible.',
        ),
      )
    )
      return;
    if (window.confirm(t('目标仅核验了文件内容。原 ACL、标签、元数据和存储类型没有复制，是否仍要删除原对象？', 'Only contents were verified. Original ACLs, tags, metadata and storage classes were not copied. Still delete originals?')))
      void run([{ action: 'oss-confirm-move-delete', jobId: job.id, confirmed: true, acceptNonAtomic: true, acceptAttributeLoss: true }]);
  }
  async function copyErrors(job: FileManagerTransfer) {
    const lines = job.items?.filter((item) => item.error && !item.skipped).map((item) => item.name + ' · ' + item.error) ?? [];
    try {
      await navigator.clipboard.writeText([job.title, job.error, ...lines].filter(Boolean).join('\n'));
      setMessage(t('已复制错误信息。', 'Error details copied.'));
    } catch {
      setMessage(t('无法复制，请手动选择错误信息。', 'Select the error details to copy them manually.'));
    }
  }
  const pausing = visible.filter(pausable),
    continuing = visible.filter(resumable);
  return (
    <section className="file-manager-transfers" aria-label={t('传输队列', 'Transfer queue')} data-expanded={expanded}>
      <header>
        <div className="file-manager-transfer-actions" role="group" aria-label={t('传输方向', 'Direction')}>
          {directions.map((key) => (
            <Button
              key={key}
              unstyled
              className="file-manager-transfer-tab"
              aria-pressed={direction === key}
              onClick={() => {
                setDirection(key);
                setMessage('');
              }}
            >
              {directionName[key][zh ? 0 : 1]} <span>{key === 'all' ? jobs.length : jobs.filter((job) => job.direction === key).length}</span>
            </Button>
          ))}
        </div>
        <div className="file-manager-transfer-actions">
          <input type="search" aria-label={t('搜索传输', 'Search transfers')} placeholder={t('搜索文件名、来源或错误', 'Search name, source or error')} value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
          <select aria-label={t('传输状态', 'Transfer status')} value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="all">{t('全部状态', 'All statuses')}</option>
            <option value="active">{t('进行中', 'Active')}</option>
            <option value="review">{t('需处理', 'Needs attention')}</option>
            {(['paused', 'completed', 'failed', 'cancelled', 'interrupted'] as const).map((key) => (
              <option key={key} value={key}>
                {statusNames[key][zh ? 0 : 1]}
              </option>
            ))}
          </select>
          <Button unstyled className="file-manager-icon" title={t('OSS 传输设置', 'OSS transfer settings')} aria-label={t('OSS 传输设置', 'OSS transfer settings')} disabled={busy} onClick={onSettings}>
            <GearSixIcon size={16} />
          </Button>
          <Button
            unstyled
            className="file-manager-icon"
            title={t('刷新传输队列', 'Refresh transfers')}
            aria-label={t('刷新传输队列', 'Refresh transfers')}
            disabled={busy}
            onClick={() => {
              setMessage('');
              void onRefresh();
            }}
          >
            <ArrowClockwiseIcon size={15} />
          </Button>
          <Button size="compact" aria-pressed={expanded} onClick={() => setExpanded((v) => !v)}>
            {expanded ? t('收起', 'Collapse') : t('展开', 'Expand')}
          </Button>
          <Button unstyled className="file-manager-icon" aria-label={t('关闭传输队列', 'Close transfers')} onClick={onClose}>
            <XIcon size={15} />
          </Button>
        </div>
      </header>
      {jobs.length > 0 && (
        <div className="file-manager-transfer-actions file-manager-transfer-summary">
          <span>
            {t('当前结果', 'Current results')} {visible.length}/{jobs.length}
          </span>
          <Button size="compact" disabled={blocked || !pausing.length} onClick={() => change('pause', pausing)}>
            {t('全部暂停', 'Pause all')} · {pausing.length}
          </Button>
          <Button size="compact" disabled={blocked || !continuing.length} onClick={() => change('resume', continuing)}>
            {t('全部继续', 'Resume all')} · {continuing.length}
          </Button>
          <Button size="compact" disabled={blocked || active || !toClear.length} title={active ? t('请等待当前传输结束', 'Wait for active transfers to finish') : undefined} onClick={clear}>
            {t('清理已结束', 'Clear finished')} · {toClear.length}
          </Button>
          {(query || direction !== 'all' || status !== 'all') && (
            <Button size="compact" onClick={reset}>
              {t('重置筛选', 'Reset filters')}
            </Button>
          )}
        </div>
      )}
      {(message || error) && (
        <p role={error ? 'alert' : 'status'} className={error ? 'file-manager-error' : 'file-manager-muted'}>
          {error || message}
        </p>
      )}
      <div className="file-manager-transfer-list">
        {visible.map((job) => {
          const Icon = icons[job.direction];
          const ids = [job.sourceId, job.destinationSourceId].filter((x): x is string => !!x);
          const files = job.items?.filter((item) => item.status === 'completed' && !item.skipped) ?? [];
          const canReveal = job.direction === 'download' && job.resumable && files.length > 0;
          const reveal = (itemId: string) => void run([{ action: 'reveal-oss-download', jobId: job.id, itemId }]);
          const hasErrors = job.error || job.items?.some((item) => item.error && !item.skipped);
          const skipped = job.items?.some((item) => item.skipped);
          const progress = job.total ? Math.min(100, Math.floor((job.transferred / job.total) * 100)) : null;
          return (
            <div className="file-manager-job" key={job.id} data-status={job.status}>
              <Icon size={18} aria-label={directionName[job.direction][zh ? 0 : 1]} />
              <div className="file-manager-job-summary">
                <strong title={job.title}>{job.title}</strong>
                <small>
                  {ids.map((id) => sourceNames.get(id) ?? t('已移除来源', 'Removed source')).join(' → ')} · {new Date(job.createdAt).toLocaleString()}
                </small>
                {job.moveReview && <small>{t('副本已核验，原件等待确认。', 'Copies verified. Confirm how to handle the originals.')}</small>}
                {job.items?.length ? <TransferItems zh={zh} query={query} items={job.items} reveal={canReveal ? reveal : undefined} disabled={blocked} /> : null}
                {job.error && <small className="file-manager-error">{job.error}</small>}
                {job.status === 'interrupted' && <small>{t('外部结果可能未知，请先核对来源和目标。', 'The external result is unknown. Check the source and destination first.')}</small>}
              </div>
              <div className="file-manager-job-progress">
                <span>
                  {job.moveReview ? t('待确认', 'Review') : skipped && job.status === 'completed' ? t('已结束，含跳过项', 'Finished with skips') : statusNames[job.status][zh ? 0 : 1]}
                  {progress !== null && isActive(job) ? ' · ' + progress + '%' : ''}
                </span>
                {isActive(job) || job.status === 'paused' ? <progress aria-label={job.title} max="100" value={progress ?? undefined} /> : null}
                <small>
                  {bytes(job.transferred)}
                  {job.total !== null ? ' / ' + bytes(job.total) : ''}
                </small>
                {job.status === 'running' && !skipped && <TransferSpeed job={job} zh={zh} />}
              </div>
              <div className="file-manager-transfer-actions">
                {job.moveReview && job.status === 'completed' && (
                  <>
                    <Button
                      size="compact"
                      disabled={blocked || active}
                      onClick={() => {
                        if (window.confirm(t('确认保留原件和副本，并清除此条移动记录？之后不能再从队列发起删除。', 'Keep the originals and copies and clear this move record? Source deletion will no longer be available here.')))
                          void run([{ action: 'keep-move-originals', jobId: job.id, confirmed: true }]);
                      }}
                    >
                      {t('保留两份', 'Keep both')}
                    </Button>
                    <Button size="compact" disabled={blocked || active} onClick={() => deleteOriginals(job)}>
                      {t('确认删除源对象', 'Confirm source deletion')}
                    </Button>
                  </>
                )}
                {pausable(job) && (
                  <Button size="compact" disabled={blocked} onClick={() => change('pause', [job])}>
                    {t('暂停', 'Pause')}
                  </Button>
                )}
                {resumable(job) && (
                  <Button size="compact" disabled={blocked} onClick={() => change('resume', [job])}>
                    {t('继续', 'Resume')}
                  </Button>
                )}
                {(isActive(job) || job.status === 'paused') && (
                  <Button size="compact" disabled={blocked} onClick={() => change('cancel', [job])}>
                    {t('取消', 'Cancel')}
                  </Button>
                )}
                {canReveal && (
                  <Button size="compact" disabled={blocked} title={files[0]?.name} onClick={() => reveal(files[0]!.id)}>
                    {t('显示所在文件夹', 'Show in folder')}
                  </Button>
                )}
                {hasErrors && (
                  <Button size="compact" onClick={() => void copyErrors(job)}>
                    {t('复制错误', 'Copy errors')}
                  </Button>
                )}
                {job.status === 'interrupted' && (
                  <Button
                    size="compact"
                    disabled={blocked || active}
                    onClick={() => {
                      if (window.confirm(t('确认已核对来源和目标？仅移除此条记录，不会删除文件。', 'Have you checked the source and destination? Only the record is removed.')))
                        void run([{ action: 'acknowledge-interrupted-job', jobId: job.id, confirmed: true }]);
                    }}
                  >
                    {t('已核对，清理记录', 'Checked, clear record')}
                  </Button>
                )}
              </div>
            </div>
          );
        })}
        {!visible.length && <p className="file-manager-muted">{jobs.length ? t('没有符合条件的传输', 'No matching transfers') : t('暂无传输任务', 'No transfers')}</p>}
      </div>
    </section>
  );
}
