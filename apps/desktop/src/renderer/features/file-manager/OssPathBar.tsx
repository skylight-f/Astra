import { useEffect, useRef, useState, useId, type Ref } from 'react';
import { ArrowUpIcon } from '@phosphor-icons/react/dist/csr/ArrowUp';
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { CopySimpleIcon } from '@phosphor-icons/react/dist/csr/CopySimple';
import { PencilSimpleIcon } from '@phosphor-icons/react/dist/csr/PencilSimple';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';
import type { FileManagerLocation, FileManagerSource } from '@astra/shared';
import { Button } from '../../ui/Button.js';
import { ossAddress, ossAncestors, ossFolderAt, type OssPathEntry } from './fileBrowse.js';
type Props = {
  source: FileManagerSource;
  location: FileManagerLocation;
  disabled: boolean;
  zh: boolean;
  onOpen(target: OssPathEntry): void;
  editRef?: Ref<HTMLButtonElement>;
  onEditingChange?: (editing: boolean) => void;
  suggestions?: string[];
};

export function OssPathBar({ source, location, disabled, zh, onOpen, editRef, suggestions, onEditingChange }: Props) {
  const suggestionId = useId();
  const address = ossAddress(location);
  const trail = ossAncestors(source, location);
  const parent = trail.at(-2);
  const [draft, setDraft] = useState<string | null>(null);
  const [feedback, setFeedback] = useState('');
  const bar = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const editing = draft !== null;
  const target = editing ? ossFolderAt(draft, source) : null;
  useEffect(() => {
    onEditingChange?.(editing);
  }, [editing, onEditingChange]);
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
  function go() {
    if (!target || disabled) return;
    setDraft(null);
    onOpen(target);
  }
  return (
    <div className="oss-path-bar">
      {parent && (
        <Button type="button" unstyled className="file-manager-icon" aria-label={up} title={up} disabled={disabled} onClick={() => onOpen(parent)}>
          <ArrowUpIcon size={16} />
        </Button>
      )}
      {editing ? (
        <div
          className="oss-address-form"
          onKeyDown={(event) => {
            if (event.key === 'Enter' && event.target === input.current) {
              event.preventDefault();
              if (!event.nativeEvent.isComposing) go();
            }
            if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.stopPropagation();
              setDraft(null);
            }
          }}
        >
          <input ref={input} list={suggestionId} autoComplete="off" aria-label={edit} spellCheck={false} aria-invalid={!target} value={draft} onChange={(event) => setDraft(event.target.value)} />
          <datalist id={suggestionId}>
            {suggestions?.map((path) => (
              <option key={path} value={path} />
            ))}
          </datalist>
          <Button size="compact" type="button" onClick={go} disabled={!target || disabled}>
            {zh ? '前往' : 'Go'}
          </Button>
          <Button type="button" unstyled className="file-manager-icon" aria-label={zh ? '取消输入' : 'Cancel'} onClick={() => setDraft(null)}>
            <XIcon size={15} />
          </Button>
          {!target && <small role="alert">{zh ? '请填写授权范围内的 oss://bucket/目录/' : 'Use an authorized oss://bucket/folder/ path.'}</small>}
        </div>
      ) : (
        <>
          <nav ref={bar} className="oss-path-trail" aria-label={zh ? 'OSS 目录路径' : 'OSS folder path'}>
            {trail.map((item, i) => (
              <span key={ossAddress(item.location)}>
                {i > 0 && <CaretRightIcon aria-hidden="true" size={12} />}
                <button type="button" title={ossAddress(item.location)} aria-current={i === trail.length - 1 ? 'location' : undefined} disabled={disabled} onClick={() => (i === trail.length - 1 ? setDraft(address) : onOpen(item))}>
                  {item.label}
                </button>
              </span>
            ))}
          </nav>
          <Button ref={editRef} type="button" unstyled className="file-manager-icon" aria-label={edit} title={edit + ' · ' + (/Mac/i.test(navigator.platform) ? '⌘L' : 'Ctrl+L')} disabled={disabled} onClick={() => setDraft(address)}>
            <PencilSimpleIcon size={15} />
          </Button>
          {location.container && (
            <Button
              type="button"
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
