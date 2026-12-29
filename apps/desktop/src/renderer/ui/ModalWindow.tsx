import { useLayoutEffect, useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import { CornersOutIcon } from '@phosphor-icons/react/dist/csr/CornersOut';
import { CornersInIcon } from '@phosphor-icons/react/dist/csr/CornersIn';
import './modalWindow.css';

const edges = ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'];
const interactive = 'button, input, textarea, select, a, [role="button"], [contenteditable="true"], [role="tab"]';
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** 复用业务标题栏，保持表单、滚动区域和焦点所在的 DOM 结构。 */
export function ModalWindow() {
  const frame = useRef<HTMLDivElement>(null);
  const [title, setTitle] = useState<HTMLElement | null>(null);
  const [expanded, setExpanded] = useState(false);

  useLayoutEffect(() => {
    const backdrop = frame.current?.parentElement;
    const panel = backdrop?.querySelector<HTMLElement>(':scope > .settings-reference-shell > [data-modal-surface], :scope > :first-child:not(.settings-reference-shell)');
    const view = panel?.ownerDocument.defaultView;
    if (!backdrop || !panel || !view) return;
    const header = panel.querySelector<HTMLElement>(':scope > header, .command-center-header, .file-preview-dialog-header, :scope > form > header, :scope > strong:first-child, :scope > span:first-child:has(> strong)');
    panel.dataset.windowPanel = '';
    const toggle = () => setExpanded((value) => !value);
    // 只将图标关闭键纳入窗口控件，文字操作保留自身宽度和布局。
    const close = header?.querySelector<HTMLButtonElement>('button[class*="close"], button[aria-label^="关闭"], button[aria-label^="Close"]');
    if (header) {
      header.dataset.windowTitle = '';
      const label = close?.textContent?.trim();
      if (close && (label === '×' || (!label && close.querySelector('svg')))) close.dataset.windowClose = '';
      setTitle(header);
    }

    const bounds = () => ({ width: backdrop.clientWidth - 16, height: backdrop.clientHeight - 16 });
    const place = (x: number, y: number, w: number, h: number) => {
      const limit = bounds();
      const width = Math.min(w, limit.width);
      const height = Math.min(h, limit.height);
      panel.dataset.positioned = '';
      Object.assign(panel.style, {
        left: clamp(x, 8, limit.width + 8 - width) + 'px',
        top: clamp(y, 8, limit.height + 8 - height) + 'px',
        width: width + 'px',
        height: height + 'px',
      });
    };
    const fit = () => {
      if (!panel.hasAttribute('data-positioned')) return;
      place(parseFloat(panel.style.left), parseFloat(panel.style.top), parseFloat(panel.style.width), parseFloat(panel.style.height));
    };
    const onTitle = (target: Element) => header?.contains(target) && !target.closest(interactive);
    const doubleClick = (event: MouseEvent) => {
      if (onTitle(event.target as Element)) toggle();
    };
    const abort = new AbortController();
    const options = { signal: abort.signal };
    let drag: ((event: PointerEvent) => void) | undefined;
    backdrop.addEventListener(
      'pointerdown',
      (event) => {
        const target = event.target as HTMLElement;
        const edge = target.parentElement === frame.current ? (target.dataset.edge ?? '') : '';
        if (!event.isPrimary || event.button !== 0 || backdrop.hasAttribute('data-expanded') || (!edge && !onTitle(target))) return;
        event.preventDefault();
        const handle = edge ? target : header!;
        handle.setPointerCapture(event.pointerId);
        const rect = panel.getBoundingClientRect();
        const origin = backdrop.getBoundingClientRect();
        const x = rect.left - origin.left;
        const y = rect.top - origin.top;
        const w = rect.width;
        const h = rect.height;
        const minW = Math.min(420, w);
        const minH = Math.min(240, h);
        drag = (next) => {
          if (next.pointerId !== event.pointerId) return;
          const dx = next.clientX - event.clientX;
          const dy = next.clientY - event.clientY;
          if (!edge) return place(x + dx, y + dy, w, h);
          const left = edge.includes('w') ? clamp(x + dx, 8, x + w - minW) : x;
          const top = edge.includes('n') ? clamp(y + dy, 8, y + h - minH) : y;
          const right = edge.includes('e') ? clamp(x + w + dx, x + minW, backdrop.clientWidth - 8) : x + w;
          const bottom = edge.includes('s') ? clamp(y + h + dy, y + minH, backdrop.clientHeight - 8) : y + h;
          place(left, top, right - left, bottom - top);
        };
      },
      options,
    );
    backdrop.addEventListener('pointermove', (event) => drag?.(event), options);
    backdrop.addEventListener(
      'lostpointercapture',
      () => {
        drag = undefined;
      },
      options,
    );
    backdrop.addEventListener('dblclick', doubleClick, options);
    view.addEventListener('resize', fit, options);
    return () => {
      abort.abort();
      close?.removeAttribute('data-window-close');
      header?.removeAttribute('data-window-title');
      panel.removeAttribute('data-window-panel');
    };
  }, []);

  useLayoutEffect(() => {
    frame.current?.parentElement?.toggleAttribute('data-expanded', expanded);
  }, [expanded]);

  const zh = !title?.ownerDocument.documentElement.lang.startsWith('en');
  const label = expanded ? (zh ? '还原' : 'Restore') : zh ? '最大化' : 'Maximize';
  return (
    <>
      {title &&
        createPortal(
          <button type="button" className="astra-window-expand" title={label} aria-label={label} onClick={() => setExpanded(!expanded)}>
            {expanded ? <CornersInIcon size={16} /> : <CornersOutIcon size={16} />}
          </button>,
          title,
        )}
      <div ref={frame} hidden={expanded} aria-hidden="true" className="astra-window-edges">
        {edges.map((edge) => (
          <i key={edge} data-edge={edge} style={{ cursor: edge + '-resize' }} />
        ))}
      </div>
    </>
  );
}
