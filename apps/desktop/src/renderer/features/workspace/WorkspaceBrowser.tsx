import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { GlobeSimpleIcon } from '@phosphor-icons/react/dist/csr/GlobeSimple';
import { preferredWebOpenTarget, type AstraBrowserPreparedSubmission } from '@astra/shared';
import { normalizeRendererExternalHttpsUrl } from '../../appShellBridge.js';
import { BrowserWorkspace } from '../../session/BrowserWorkspace.js';
import { Button } from '../../ui/Button.js';
import { platformShortcutLabel } from '../../platform.js';
import './workspaceBrowser.css';

type Stage = (submission: AstraBrowserPreparedSubmission) => void | Promise<void>;
type Owner = { id: string; stage?: Stage };
type BrowserState = {
  id: string | null;
  standalone: string;
  bind: (owner: Owner) => () => void;
  show: (id: string) => void;
  hide: () => void;
  owner: Owner | null;
  toggle: () => void;
};
const Context = createContext<BrowserState | null>(null);

/** 显示状态属于窗口，批注只交给与网页身份匹配且仍挂载的输入框。 */
export function WorkspaceBrowserProvider({ children }: { children: ReactNode }) {
  const [id, setId] = useState<string | null>(null);
  const [owner, setOwner] = useState<Owner | null>(null);
  const [standalone] = useState(() => 'browser-draft-' + crypto.randomUUID());
  const last = useRef(standalone);
  const bind = useCallback((next: Owner) => {
    setOwner(next);
    if (last.current !== next.id) {
      last.current = next.id;
      setId((current) => (current ? next.id : null));
    }
    return () => setOwner((current) => (current === next ? null : current));
  }, []);
  const show = useCallback((next: string) => {
    last.current = next;
    setId(next);
  }, []);
  const hide = useCallback(() => setId(null), []);
  const toggle = useCallback(() => setId((current) => (current ? null : last.current)), []);
  const value = useMemo(() => ({ id, standalone, owner, bind, show, hide, toggle }), [id, standalone, owner, bind, show, hide, toggle]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useWorkspaceBrowser(id: string | undefined, stage?: Stage) {
  const browser = useContext(Context);
  const bind = browser?.bind;
  const handler = useRef(stage);
  handler.current = stage;
  const enabled = !!stage;
  useLayoutEffect(() => {
    if (!id || !bind) return;
    return bind({ id, stage: enabled ? (submission) => handler.current?.(submission) : undefined });
  }, [bind, id, enabled]);
  return id ? browser : null;
}

/** 工作区普通链接沿用 HTTPS 校验。没有活动会话时使用本窗口的独立标签。 */
export function useOpenWorkspaceWebLink() {
  const browser = useContext(Context);
  const conversationId = browser?.id ?? browser?.owner?.id ?? browser?.standalone;
  const show = browser?.show;
  return useCallback(
    async (value: string): Promise<boolean> => {
      const url = normalizeRendererExternalHttpsUrl(value);
      const bridge = window.astra;
      if (!url || !bridge) return false;
      const settings = await bridge.getBrowserSettings();
      if (preferredWebOpenTarget(new URL(url), settings) === 'system_default') return (await bridge.openExternalHttpsUrl(url)).opened;
      if (!settings.enabled || !show || !conversationId) return false;
      await bridge.openBrowserTab({ conversationId, url });
      show(conversationId);
      return true;
    },
    [conversationId, show],
  );
}

export function WorkspaceBrowserButton({ zh }: { zh: boolean }) {
  const browser = useContext(Context);
  const toggle = browser?.toggle;
  useEffect(() => {
    if (!toggle) return;
    function shortcut(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.altKey ||
        !(event.metaKey || event.ctrlKey) ||
        !event.shiftKey ||
        event.key.toLowerCase() !== 'b' ||
        document.querySelector('[aria-modal="true"]:not([aria-hidden="true"])')
      )
        return;
      event.preventDefault();
      toggle?.();
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [toggle]);
  if (!browser) return null;
  return (
    <Button
      unstyled
      type="button"
      className="workspace-browser-button"
      aria-label={zh ? '内置浏览器' : 'Built-in browser'}
      aria-pressed={!!browser.id}
      aria-keyshortcuts="Meta+Shift+B Control+Shift+B"
      data-icon-tooltip={platformShortcutLabel(zh ? '内置浏览器（⌘⇧B）' : 'Built-in browser (⌘⇧B)')}
      onClick={browser.toggle}
    >
      <GlobeSimpleIcon size={18} weight="duotone" />
    </Button>
  );
}

const widthKey = 'astra.workspace.browser-width';
const defaultWidth = 40;
function clamp(value: number) {
  return Math.min(65, Math.max(25, value));
}

export function WorkspaceBrowserPanel({ language }: { language: 'zh-CN' | 'en-US' }) {
  const browser = useContext(Context);
  const id = browser?.id;
  const ref = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [width, setWidth] = useState(() => {
    try {
      return clamp(Number(localStorage.getItem(widthKey)) || defaultWidth);
    } catch {
      return defaultWidth;
    }
  });
  const [small, setSmall] = useState(() => window.innerWidth < 980);
  useEffect(() => {
    const onResize = () => setSmall(window.innerWidth < 980);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  useLayoutEffect(() => {
    const shell = ref.current?.parentElement;
    if (!shell || !id) return;
    shell.style.setProperty('--browser-panel-width', width + 'vw');
    return () => {
      shell.style.removeProperty('--browser-panel-width');
    };
  }, [width, id]);
  useEffect(() => {
    if (!id) {
      setExpanded(false);
      return;
    }
    try {
      localStorage.setItem(widthKey, String(width));
    } catch {
      /* 仅在当前窗口保留。 */
    }
  }, [id, width]);
  useLayoutEffect(() => {
    if (id) return () => window.astra?.notifySessionContextActivity?.({ active: false, kind: 'none' });
  }, [id]);
  if (!browser || !id) return null;
  const full = expanded || small;
  const stage = browser.owner?.id === id ? browser.owner.stage : undefined;
  const focus = () => window.astra?.notifySessionContextActivity?.({ active: true, kind: 'browser', ownerConversationId: id });
  return (
    <aside ref={ref} className="workspace-browser-panel session-codex-parity-v1" data-expanded={full} aria-label={language === 'zh-CN' ? '浏览器面板' : 'Browser panel'} onFocusCapture={focus} onPointerDownCapture={focus}>
      {!full && (
        <div
          className="workspace-browser-resizer astra-pane-divider"
          role="separator"
          aria-label={language === 'zh-CN' ? '调整浏览器宽度' : 'Resize browser'}
          aria-orientation="vertical"
          aria-valuemin={25}
          aria-valuemax={65}
          aria-valuenow={Math.round(width)}
          tabIndex={0}
          onDoubleClick={() => setWidth(defaultWidth)}
          onPointerDown={(e) => {
            if (e.button === 0) {
              e.preventDefault();
              e.currentTarget.setPointerCapture(e.pointerId);
              e.currentTarget.dataset.dragging = 'true';
            }
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) setWidth(clamp(((window.innerWidth - e.clientX) * 100) / window.innerWidth));
          }}
          onLostPointerCapture={(e) => {
            delete e.currentTarget.dataset.dragging;
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault();
              setWidth(clamp(width + (e.key === 'ArrowLeft' ? 2 : -2)));
            }
          }}
        />
      )}
      <BrowserWorkspace
        key={id}
        conversationId={id}
        language={language}
        expanded={full}
        canSplit={!small}
        disabled={!stage}
        onClose={browser.hide}
        onToggleExpanded={() => setExpanded(!expanded)}
        onResetSize={() => {
          setWidth(defaultWidth);
          setExpanded(false);
        }}
        onStageComments={async (submission) => {
          if (stage) {
            await stage(submission);
            browser.hide();
          }
        }}
      />
    </aside>
  );
}
