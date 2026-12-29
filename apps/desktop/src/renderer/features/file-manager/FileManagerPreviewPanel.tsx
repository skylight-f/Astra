import { useState, useEffect, useRef, useMemo, type MouseEvent } from 'react';
import type { FileManagerEntry, FileManagerPreview } from '@astra/shared';
import { ArrowClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
import { ArrowLeftIcon } from '@phosphor-icons/react/dist/csr/ArrowLeft';
import { ArrowRightIcon } from '@phosphor-icons/react/dist/csr/ArrowRight';
import { ArrowsInIcon } from '@phosphor-icons/react/dist/csr/ArrowsIn';
import { ArrowsOutIcon } from '@phosphor-icons/react/dist/csr/ArrowsOut';
import { DotsThreeIcon } from '@phosphor-icons/react/dist/csr/DotsThree';
import { MinusIcon } from '@phosphor-icons/react/dist/csr/Minus';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';
import { Button } from '../../ui/Button.js';
import { FileManagerBinaryPreview, safeImageSource } from './FileManagerPreviewViews.js';
import { bytes, ossAddress, storageName } from './fileBrowse.js';
import type { OssMenuAction } from './OssContextMenu.js';

function ImageView({ src, name, zh }: { src: string; name: string; zh: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState({ w: 0, h: 0 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(([change]) => {
      if (change) setSize({ w: change.contentRect.width, h: change.contentRect.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const sideways = rotation % 180 !== 0;
  const scale = zoom * Math.min(1, size.w / ((sideways ? natural.h : natural.w) || 1), size.h / ((sideways ? natural.w : natural.h) || 1));
  const width = natural.w * scale,
    height = natural.h * scale;
  if (failed) return <p className="file-manager-muted">{zh ? '无法显示此图片。' : 'Cannot display this image.'}</p>;
  return (
    <section className="file-manager-image">
      <div className="file-manager-image-viewport" ref={box}>
        <div style={{ width: sideways ? height : width, height: sideways ? width : height }}>
          <img
            alt={name}
            src={src}
            referrerPolicy="no-referrer"
            draggable={false}
            style={{ width, height, transform: 'translate(-50%, -50%) rotate(' + rotation + 'deg)' }}
            onLoad={(event) => setNatural({ w: event.currentTarget.naturalWidth, h: event.currentTarget.naturalHeight })}
            onError={() => setFailed(true)}
          />
        </div>
      </div>
      <div className="file-manager-preview-tools">
        <Button unstyled className="file-manager-icon" aria-label={zh ? '缩小' : 'Zoom out'} disabled={zoom <= 0.25} onClick={() => setZoom((v) => v / 2)}>
          <MinusIcon size={16} />
        </Button>
        <Button
          size="compact"
          title={zh ? '恢复适应窗口' : 'Reset to fit'}
          onClick={() => {
            setZoom(1);
            setRotation(0);
          }}
        >
          {zoom === 1 ? (zh ? '适应窗口' : 'Fit') : zoom * 100 + '%'}
        </Button>
        <Button unstyled className="file-manager-icon" aria-label={zh ? '放大' : 'Zoom in'} disabled={zoom >= 8} onClick={() => setZoom((v) => v * 2)}>
          <PlusIcon size={16} />
        </Button>
        <Button unstyled className="file-manager-icon" aria-label={zh ? '顺时针旋转' : 'Rotate clockwise'} title={zh ? '顺时针旋转' : 'Rotate clockwise'} onClick={() => setRotation((v) => (v + 90) % 360)}>
          <ArrowClockwiseIcon size={16} />
        </Button>
      </div>
    </section>
  );
}

type Props = {
  zh: boolean;
  oss: boolean;
  blocked: boolean;
  allowShare: boolean;
  selected: FileManagerEntry;
  entries: FileManagerEntry[];
  preview: FileManagerPreview | null;
  loading: boolean;
  typeLabel: string;
  dateLabel: string;
  onClose: () => void;
  onView: (entry: FileManagerEntry) => void;
  onMenu: (event: MouseEvent<HTMLElement>) => void;
  onAction: (action: OssMenuAction, entries: FileManagerEntry[]) => void;
};
export function FileManagerPreviewPanel({ zh, oss, blocked, allowShare, selected, entries, preview, loading, typeLabel, dateLabel, onClose, onView, onMenu, onAction }: Props) {
  const t = (a: string, b: string) => (zh ? a : b);
  const [expanded, setExpanded] = useState(false);
  const aside = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const files = useMemo(() => entries.filter((e) => e.kind === 'file' && e.canRead), [entries]);
  const index = files.indexOf(selected);
  const image = useMemo(() => (preview?.kind === 'image' ? safeImageSource(preview, true) : null), [preview]);
  const name = t('文件属性和预览', 'Properties and preview');
  const close = t('关闭预览', 'Close preview');
  const toggle = expanded ? t('收起预览', 'Collapse preview') : t('展开预览', 'Expand preview');
  const previous = t('上一个文件', 'Previous file'),
    next = t('下一个文件', 'Next file');
  const more = t('更多操作', 'More actions');
  useEffect(() => {
    body.current?.scrollTo(0, 0);
    aside.current?.focus({ preventScroll: true });
  }, [selected]);
  function step(offset: number) {
    const item = files[index + offset];
    if (!blocked && index >= 0 && item) onView(item);
  }
  return (
    <aside
      aria-label={name}
      ref={aside}
      data-expanded={expanded}
      tabIndex={-1}
      className="file-manager-preview"
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          !event.currentTarget.contains(event.target as Node) ||
          (event.target as HTMLElement).closest('audio,video,input,textarea,select,[role="menu"]')
        )
          return;
        if (event.key === 'Escape') {
          if (expanded) setExpanded(false);
          else onClose();
        } else if (!event.repeat && index >= 0 && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) step(event.key === 'ArrowLeft' ? -1 : 1);
        else return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <header>
        <strong title={selected.name}>{selected.name}</strong>
        <Button unstyled className="file-manager-icon" aria-label={toggle} title={toggle} onClick={() => setExpanded(!expanded)}>
          {expanded ? <ArrowsInIcon size={16} /> : <ArrowsOutIcon size={16} />}
        </Button>
        <Button unstyled className="file-manager-icon" aria-label={close} title={close + ' · Esc'} onClick={onClose}>
          <XIcon size={16} />
        </Button>
      </header>
      {index >= 0 && (
        <div className="file-manager-preview-tools">
          <div className="file-manager-preview-steps">
            <Button unstyled className="file-manager-icon" disabled={blocked || index === 0} aria-label={previous} title={previous + ' · ←'} onClick={() => step(-1)}>
              <ArrowLeftIcon size={16} />
            </Button>
            <small aria-live="polite">
              {index + 1} / {files.length}
            </small>
            <Button unstyled className="file-manager-icon" disabled={blocked || index + 1 === files.length} aria-label={next} title={next + ' · →'} onClick={() => step(1)}>
              <ArrowRightIcon size={16} />
            </Button>
          </div>
          {oss && (
            <>
              <Button size="compact" disabled={blocked} onClick={() => onAction('download', [selected])}>
                {t('下载', 'Download')}
              </Button>
              {selected.identity && (
                <Button size="compact" disabled={blocked || !allowShare} onClick={() => onAction('share', [selected])}>
                  {t('获取地址', 'Get URL')}
                </Button>
              )}
              <Button unstyled className="file-manager-icon" disabled={blocked} aria-haspopup="menu" aria-label={more} title={more} onClick={onMenu}>
                <DotsThreeIcon weight="bold" size={18} />
              </Button>
            </>
          )}
        </div>
      )}
      <div ref={body} className="file-manager-preview-body">
        {loading ? (
          <p role="status">{t('正在读取预览…', 'Loading preview…')}</p>
        ) : preview?.kind === 'text' ? (
          <>
            <pre>{preview.text}</pre>
            {preview.truncated && <small>{t('仅显示部分文本。', 'Preview truncated.')}</small>}
          </>
        ) : image ? (
          <ImageView src={image} name={selected.name} zh={zh} />
        ) : preview?.kind === 'binary' ? (
          <FileManagerBinaryPreview preview={preview} zh={zh} />
        ) : preview ? (
          <p className="file-manager-muted">{preview.kind === 'unavailable' ? preview.reason : t('该格式无法安全预览。', 'This format cannot be previewed safely.')}</p>
        ) : selected.kind === 'file' && selected.canRead ? (
          <Button size="compact" disabled={blocked} onClick={() => onView(selected)}>
            {t('读取预览', 'Load preview')}
          </Button>
        ) : (
          <p className="file-manager-muted">{t('此项不能预览。', 'This item cannot be previewed.')}</p>
        )}
        <dl>
          <dt>{t('类型', 'Type')}</dt>
          <dd>{typeLabel}</dd>
          <dt>{t('大小', 'Size')}</dt>
          <dd>{bytes(selected.size)}</dd>
          <dt>{t('修改时间', 'Modified')}</dt>
          <dd>{dateLabel}</dd>
          {oss && selected.storageClass && (
            <>
              <dt>{t('存储类型', 'Storage class')}</dt>
              <dd>{storageName(selected.storageClass, zh)}</dd>
            </>
          )}
          <dt>{t('路径', 'Path')}</dt>
          <dd>{oss ? ossAddress(selected.location) : selected.location.path}</dd>
        </dl>
        {oss && (
          <div className="file-manager-preview-tools">
            <Button size="compact" disabled={blocked} onClick={() => onAction('copy-path', [selected])}>
              {t('复制 OSS 路径', 'Copy OSS path')}
            </Button>
            {selected.kind === 'file' && selected.identity && (
              <Button size="compact" disabled={blocked} onClick={() => onAction('manage', [selected])}>
                {t('对象属性', 'Properties')}
              </Button>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
