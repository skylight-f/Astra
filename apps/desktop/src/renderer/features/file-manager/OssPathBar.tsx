import { useEffect, useRef, useState } from 'react';
import { ArrowUpIcon } from '@phosphor-icons/react/dist/csr/ArrowUp';
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { CopySimpleIcon } from '@phosphor-icons/react/dist/csr/CopySimple';
import { PencilSimpleIcon } from '@phosphor-icons/react/dist/csr/PencilSimple';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';
import type { FileManagerLocation, FileManagerSource } from '@astra/shared';
import { Button } from '../../ui/Button.js';
import { ossAddress } from './fileBrowse.js';

type PathEntry = { location: FileManagerLocation; label: string };
type Props = {
  source: FileManagerSource;
  location: FileManagerLocation;
  disabled: boolean;
  zh: boolean;
  onOpen(target: PathEntry): void;
};

// 只生成授权根以内的真实祖先。保留连续斜线、空格和百分号，避免 URL 解析改变原始对象键。
function ancestors(source: FileManagerSource, { container, path }: FileManagerLocation): PathEntry[] {
  const root = { container: source.bucket ?? '', path: source.prefix ?? '' };
  const result = [{ location: root, label: source.bucket ? source.bucket + (root.path ? '/' + root.path : '') : source.name }];
  if (!container || !path.startsWith(root.path) || (root.container && root.container !== container)) return result;
  if (!root.container) result.push({ location: { container, path: '' }, label: container });
  for (let offset = root.path.length; offset < path.length;) {
    const slash = path.indexOf('/', offset);
    if (slash < 0) break;
    result.push({ location: { container, path: path.slice(0, slash + 1) }, label: path.slice(offset, slash) || '/' });
    offset = slash + 1;
  }
  return result;
}

function folderAt(address: string, source: FileManagerSource): PathEntry | null {
  if (address === 'oss://' && !source.bucket) return { location: { container: '', path: '' }, label: source.name };
  const parts = /^oss:\/\/([a-z0-9][a-z0-9-]{1,61}[a-z0-9])(?:\/(.*))?$/u.exec(address);
  if (!parts || (source.bucket && parts[1] !== source.bucket)) return null;
  const container = parts[1];
  const path = parts[2] && !parts[2].endsWith('/') ? parts[2] + '/' : (parts[2] ?? '');
  if (!path.startsWith(source.prefix ?? '') || /\p{Cc}/u.test(path) || new TextEncoder().encode(path).length > 1023) return null;
  return { location: { container, path }, label: path.split('/').at(-2) || container };
}

export function OssPathBar({ source, location, disabled, zh, onOpen }: Props) {
  const address = ossAddress(location);
  const trail = ancestors(source, location);
  const parent = trail.at(-2);
  const [draft, setDraft] = useState<string | null>(null);
  const [feedback, setFeedback] = useState('');
  const bar = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const editing = draft !== null;
  const target = editing ? folderAt(draft, source) : null;
  useEffect(() => {
    if (editing) input.current?.select();
    else if (bar.current) bar.current.scrollLeft = bar.current.scrollWidth;
  }, [address, editing]);
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(''), 2000);
    return () => window.clearTimeout(timer);
  }, [feedback]);
  const up = zh ? '返回上一级' : 'Parent folder';
  const edit = zh ? '输入 OSS 目录地址' : 'Enter OSS folder address';
  const copy = zh ? '复制 OSS 路径' : 'Copy OSS path';
  return (
    <div className="oss-path-bar">
      {parent && (
        <Button unstyled className="file-manager-icon" aria-label={up} title={up} disabled={disabled} onClick={() => onOpen(parent)}>
          <ArrowUpIcon size={16} />
        </Button>
      )}
      {editing ? (
        <form
          className="oss-address-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!target || disabled) return;
            setDraft(null);
            onOpen(target);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              setDraft(null);
            }
          }}
        >
          <input ref={input} aria-label={edit} spellCheck={false} aria-invalid={!target} value={draft} onChange={(event) => setDraft(event.target.value)} />
          <Button size="compact" type="submit" disabled={!target || disabled}>
            {zh ? '前往' : 'Go'}
          </Button>
          <Button type="button" unstyled className="file-manager-icon" aria-label={zh ? '取消输入' : 'Cancel'} onClick={() => setDraft(null)}>
            <XIcon size={15} />
          </Button>
          {!target && <small role="alert">{zh ? '请填写授权范围内的 oss://bucket/目录/' : 'Use an authorized oss://bucket/folder/ path.'}</small>}
        </form>
      ) : (
        <>
          <nav ref={bar} className="oss-path-trail" aria-label={zh ? 'OSS 目录路径' : 'OSS folder path'}>
            {trail.map((item, i) => (
              <span key={ossAddress(item.location)}>
                {i > 0 && <CaretRightIcon aria-hidden="true" size={12} />}
                <button type="button" title={ossAddress(item.location)} aria-current={i === trail.length - 1 ? 'location' : undefined} disabled={disabled || i === trail.length - 1} onClick={() => onOpen(item)}>
                  {item.label}
                </button>
              </span>
            ))}
          </nav>
          <Button unstyled className="file-manager-icon" aria-label={edit} title={edit} disabled={disabled} onClick={() => setDraft(address)}>
            <PencilSimpleIcon size={15} />
          </Button>
          {location.container && (
            <Button
              unstyled
              className="file-manager-icon"
              title={copy}
              aria-label={copy}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(address);
                  setFeedback(zh ? '已复制' : 'Copied');
                } catch {
                  setDraft(address);
                  setFeedback(zh ? '请手动复制' : 'Copy manually');
                }
              }}
            >
              <CopySimpleIcon size={15} />
            </Button>
          )}
        </>
      )}
      {feedback && <small role="status">{feedback}</small>}
    </div>
  );
}
