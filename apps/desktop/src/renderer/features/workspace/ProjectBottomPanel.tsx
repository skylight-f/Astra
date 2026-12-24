import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '../../ui/Button.js';
import { CornersOutIcon } from '@phosphor-icons/react/dist/csr/CornersOut';
import { CornersInIcon } from '@phosphor-icons/react/dist/csr/CornersIn';
import { XIcon as X } from '@phosphor-icons/react/dist/csr/X';
import { clampPanelHeightShare, createPanelResizeDrag, defaultPanelHeightShare, maximumPanelHeightShare, minimumPanelHeightShare, projectPanelRows } from './projectBottomPanelResize.js';

/** 底部面板状态持久化存储键前缀。 */
const PANEL_STORAGE_KEY_PREFIX = 'astra.terminal-panel-state.';
/** 从本地存储读取底部面板状态。 */
function readPanelState(projectId: string): { heightShare: number } {
  try {
    const stored = window.localStorage.getItem(`${PANEL_STORAGE_KEY_PREFIX}${projectId}`);
    if (!stored) return { heightShare: defaultPanelHeightShare };
    const parsed = JSON.parse(stored);
    return {
      heightShare: typeof parsed.heightShare === 'number' ? clampPanelHeightShare(parsed.heightShare) : defaultPanelHeightShare,
    };
  } catch {
    return { heightShare: defaultPanelHeightShare };
  }
}

/** 将底部面板状态保存到本地存储。 */
function savePanelState(projectId: string, state: { heightShare: number }): void {
  try {
    window.localStorage.setItem(`${PANEL_STORAGE_KEY_PREFIX}${projectId}`, JSON.stringify(state));
  } catch {
    // 忽略存储失败
  }
}

type Tool = 'git' | 'terminal';

export function ProjectBottomPanel(props: {
  projectId: string;
  active: Tool | null;
  zh: boolean;
  gitAvailable: boolean;
  terminalAvailable: boolean;
  children: ReactNode;
  terminalHost: (node: HTMLDivElement | null) => void;
  onSelect: (tool: Tool) => void;
  onClose: () => void;
}) {
  const dock = useRef<HTMLDivElement>(null);
  const resizer = useRef<HTMLDivElement>(null);
  const resizeStart = useRef<ReturnType<typeof createPanelResizeDrag> | null>(null);
  const { active, zh } = props;
  const open = !!active;
  const [heightShare, setHeightShare] = useState(() => readPanelState(props.projectId).heightShare);
  const committedShare = useRef(heightShare);

  /** 只在手势结束或键盘操作时更新 React 与同步本地存储。 */
  function commitShare(value: number): void {
    const next = clampPanelHeightShare(value);
    if (committedShare.current === next) return;
    committedShare.current = next;
    setHeightShare(next);
    savePanelState(props.projectId, { heightShare: next });
  }

  /** 拖动预览直接调整根布局，避免每个指针事件触发 React 和同步写盘。 */
  function previewShare(shell: HTMLElement, handle: HTMLElement, share: number): void {
    const rows = projectPanelRows(share);
    if (shell.style.getPropertyValue('--project-panel-rows') !== rows) shell.style.setProperty('--project-panel-rows', rows);
    handle.setAttribute('aria-valuenow', String(Math.round(share)));
  }

  function stopResize(cancel: boolean, clientY?: number): void {
    const drag = resizeStart.current;
    if (!drag) return;
    resizeStart.current = null;
    if (cancel) drag.cancel();
    else commitShare(drag.finish(clientY ?? Number.NaN));
    const handle = resizer.current;
    if (handle) {
      delete handle.dataset.dragging;
      if (handle.hasPointerCapture(drag.pointer)) handle.releasePointerCapture(drag.pointer);
    }
  }

  // 仅由打开面板的工具决定初始尺寸，切换标签沿用当前尺寸。
  const [maximized, setMaximized] = useState(active === 'git');
  const wasOpen = useRef(open);
  useLayoutEffect(() => {
    if (open && !wasOpen.current) setMaximized(active === 'git');
    wasOpen.current = open;
  }, [open, active]);
  const maximizeLabel = maximized ? (zh ? '还原面板' : 'Restore panel') : zh ? '最大化面板' : 'Maximize panel';
  useLayoutEffect(() => {
    const shell = dock.current?.parentElement;
    if (!shell) return;
    if (!open || maximized) stopResize(true);
    if (!open) {
      shell.style.removeProperty('--project-panel-rows');
      return;
    }
    if (!resizeStart.current) {
      const rows = projectPanelRows(maximized ? 100 : heightShare);
      if (shell.style.getPropertyValue('--project-panel-rows') !== rows) shell.style.setProperty('--project-panel-rows', rows);
    }
  }, [open, maximized, heightShare]);

  useLayoutEffect(() => {
    const shell = dock.current?.parentElement;
    return () => {
      resizeStart.current?.dispose();
      resizeStart.current = null;
      shell?.style.removeProperty('--project-panel-rows');
    };
  }, [props.projectId]);

  useEffect(() => {
    const cancel = () => stopResize(true);
    window.addEventListener('blur', cancel);
    return () => window.removeEventListener('blur', cancel);
  }, []);

  const closeLabel = zh ? '收起底部面板' : 'Hide panel';
  const resizeLabel = zh ? '调整底部面板高度' : 'Resize panel';
  return (
    <div className="project-panel-dock" ref={dock}>
      <div
        ref={resizer}
        hidden={!open || maximized}
        className="project-panel-resizer astra-pane-divider"
        role="separator"
        aria-label={resizeLabel}
        aria-orientation="horizontal"
        aria-valuemin={minimumPanelHeightShare}
        aria-valuemax={maximumPanelHeightShare}
        aria-valuenow={Math.round(heightShare)}
        tabIndex={0}
        onDoubleClick={() => {
          stopResize(true);
          commitShare(defaultPanelHeightShare);
        }}
        onPointerDown={(event) => {
          const bounds = dock.current?.getBoundingClientRect();
          const shell = dock.current?.parentElement;
          const handle = event.currentTarget;
          if (event.button !== 0 || !open || maximized || !bounds?.height || !shell || resizeStart.current) return;
          event.preventDefault();
          handle.focus({ preventScroll: true });
          handle.setPointerCapture(event.pointerId);
          resizeStart.current = createPanelResizeDrag({
            pointer: event.pointerId,
            startY: event.clientY,
            startShare: committedShare.current,
            height: bounds.height,
            requestFrame: (callback) => window.requestAnimationFrame(callback),
            cancelFrame: (frame) => window.cancelAnimationFrame(frame),
            preview: (share) => previewShare(shell, handle, share),
          });
          handle.dataset.dragging = 'true';
        }}
        onPointerMove={(event) => {
          const drag = resizeStart.current;
          if (drag?.pointer === event.pointerId && event.currentTarget.hasPointerCapture(event.pointerId)) drag.move(event.clientY);
        }}
        onLostPointerCapture={(event) => {
          if (resizeStart.current?.pointer === event.pointerId) stopResize(true);
        }}
        onPointerUp={(event) => {
          if (resizeStart.current?.pointer === event.pointerId) stopResize(false, event.clientY);
        }}
        onPointerCancel={(event) => {
          if (resizeStart.current?.pointer === event.pointerId) stopResize(true);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && resizeStart.current) {
            event.preventDefault();
            event.stopPropagation();
            stopResize(true);
            return;
          }
          if (resizeStart.current || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
          event.preventDefault();
          commitShare(committedShare.current + (event.key === 'ArrowUp' ? 2 : -2));
        }}
      />
      <section className="project-bottom-panel" data-open={open} data-maximized={maximized} aria-label={zh ? '项目工具' : 'Project tools'} hidden={!open} inert={!open}>
        <header className="project-tools-header">
          {props.gitAvailable && (
            <Button unstyled type="button" aria-pressed={active === 'git'} aria-controls="project-tool-panel" onClick={() => props.onSelect('git')}>
              Git
            </Button>
          )}
          {props.terminalAvailable && (
            <Button unstyled type="button" aria-pressed={active === 'terminal'} aria-controls="project-terminal-panel" onClick={() => props.onSelect('terminal')}>
              {zh ? '终端' : 'Terminal'}
            </Button>
          )}
          <div className="project-panel-actions">
            <Button unstyled type="button" aria-label={maximizeLabel} data-icon-tooltip={maximizeLabel} onClick={() => setMaximized(!maximized)}>
              {maximized ? <CornersInIcon /> : <CornersOutIcon />}
            </Button>
            <Button unstyled type="button" aria-label={closeLabel} data-icon-tooltip={closeLabel} onClick={props.onClose}>
              <X />
            </Button>
          </div>
        </header>
        {props.children}
        <div id="project-terminal-panel" ref={props.terminalHost} hidden={active !== 'terminal'} inert={active !== 'terminal'} />
      </section>
    </div>
  );
}
