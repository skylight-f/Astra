import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '../../ui/Button.js';
import { CornersOutIcon } from '@phosphor-icons/react/dist/csr/CornersOut';
import { CornersInIcon } from '@phosphor-icons/react/dist/csr/CornersIn';
import { XIcon as X } from '@phosphor-icons/react/dist/csr/X';

/** 底部面板状态持久化存储键前缀。 */
const PANEL_STORAGE_KEY_PREFIX = 'astra.terminal-panel-state.';
const defaultPanelHeightShare = 30;
const minimumPanelHeightShare = 25;
const maximumPanelHeightShare = 70;
/** 从本地存储读取底部面板状态。 */
function readPanelState(projectId: string): { heightShare: number } {
  try {
    const stored = window.localStorage.getItem(`${PANEL_STORAGE_KEY_PREFIX}${projectId}`);
    if (!stored) return { heightShare: defaultPanelHeightShare };
    const parsed = JSON.parse(stored);
    return {
      heightShare: typeof parsed.heightShare === 'number' ? Math.min(maximumPanelHeightShare, Math.max(minimumPanelHeightShare, parsed.heightShare)) : defaultPanelHeightShare,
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
  const resizeStart = useRef<{ pointer: number; y: number; share: number; height: number } | null>(null);
  const { active, zh } = props;
  const open = !!active;
  const [heightShare, setHeightShare] = useState(() => readPanelState(props.projectId).heightShare);
  useEffect(() => {
    savePanelState(props.projectId, { heightShare });
  }, [props.projectId, heightShare]);
  /** 从起点按差值拖动，按下透明热区任意位置都不会让分界跳动。 */
  function resize(pointer: number, clientY: number): void {
    const start = resizeStart.current;
    if (start?.pointer !== pointer) return;
    setHeightShare(Math.min(maximumPanelHeightShare, Math.max(minimumPanelHeightShare, start.share - ((clientY - start.y) / start.height) * 100)));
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
    if (!shell || !open) return;
    // 两行按剩余空间分配，顶部栏和项目标签不计入拖动高度。
    const share = maximized ? 100 : heightShare;
    shell.style.setProperty('--project-panel-rows', `minmax(0, ${100 - share}fr) minmax(0, ${share}fr)`);
    return () => {
      shell.style.removeProperty('--project-panel-rows');
    };
  }, [open, maximized, heightShare]);

  const closeLabel = zh ? '收起底部面板' : 'Hide panel';
  const resizeLabel = zh ? '调整底部面板高度' : 'Resize panel';
  return (
    <div className="project-panel-dock" ref={dock}>
      <div
        hidden={!open || maximized}
        className="project-panel-resizer astra-pane-divider"
        role="separator"
        aria-label={resizeLabel}
        aria-orientation="horizontal"
        aria-valuemin={minimumPanelHeightShare}
        aria-valuemax={maximumPanelHeightShare}
        aria-valuenow={Math.round(heightShare)}
        tabIndex={0}
        onDoubleClick={() => setHeightShare(defaultPanelHeightShare)}
        onPointerDown={(event) => {
          const bounds = dock.current?.getBoundingClientRect();
          if (event.button !== 0 || !bounds?.height) return;
          event.preventDefault();
          event.currentTarget.focus();
          resizeStart.current = { pointer: event.pointerId, y: event.clientY, share: heightShare, height: bounds.height };
          event.currentTarget.setPointerCapture(event.pointerId);
          event.currentTarget.dataset.dragging = 'true';
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) resize(event.pointerId, event.clientY);
        }}
        onLostPointerCapture={(event) => {
          resizeStart.current = null;
          delete event.currentTarget.dataset.dragging;
        }}
        onPointerUp={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        }}
        onPointerCancel={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        }}
        onKeyDown={(event) => {
          if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
          event.preventDefault();
          setHeightShare((current) => Math.min(maximumPanelHeightShare, Math.max(minimumPanelHeightShare, current + (event.key === 'ArrowUp' ? 2 : -2))));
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
