import { Button } from '../../ui/Button.js';
import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { MainNavTarget } from './workspaceSupport.js';

type Menu = Exclude<MainNavTarget, 'projects' | 'conversations'>;
type Header = {
  active: MainNavTarget;
  host: HTMLElement | null;
  setHost: (element: HTMLElement | null) => void;
  selections: Map<Menu, string>;
};

const HeaderContext = createContext<Header | null>(null);

export function WorkspaceHeaderProvider({ active, children }: { active: MainNavTarget; children: ReactNode }) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [selections] = useState(() => new Map<Menu, string>());
  return <HeaderContext.Provider value={{ active, host, setHost, selections }}>{children}</HeaderContext.Provider>;
}

/** 只记住当前窗口各菜单的选择，无需让后台页面持续订阅数据。 */
export function useWorkspaceTab<T extends string>(menu: Menu, initial: T, override?: T) {
  const selections = useContext(HeaderContext)?.selections;
  const state = useState<T>(() => override ?? (selections?.get(menu) as T | undefined) ?? initial);
  const [value] = state;
  useLayoutEffect(() => {
    selections?.set(menu, value);
  }, [menu, selections, value]);
  return state;
}

export function WorkspaceHeaderSlot({ title }: { title: string }) {
  const header = useContext(HeaderContext);
  return (
    <div ref={header?.setHost} className="workspace-header-slot">
      <span className="workspace-header-title">{title}</span>
    </div>
  );
}

/** 不带子页签的工作区仅向现有标题栏追加操作，保留原本的标题文字。 */
export function WorkspaceHeaderActions({ menu, children }: { menu: Menu; children: ReactNode }) {
  const header = useContext(HeaderContext);
  if (!header) return children;
  if (header.active !== menu || !header.host) return null;
  return createPortal(children, header.host);
}

/** 由各页面保留切换逻辑。独立显示时就地渲染，隐藏的页面不能占用其他菜单的顶栏。 */
export function WorkspaceHeaderTabs<T extends string>(props: {
  menu: Menu;
  label: string;
  value: T;
  options: readonly { value: T; label: string; icon?: ReactNode; badge?: number }[];
  inline?: boolean;
  actions?: ReactNode;
  onChange: (value: T) => void;
}) {
  const header = useContext(HeaderContext);
  if (header && (header.active !== props.menu || (!props.inline && !header.host))) return null;
  const tabs = (
    <>
      <nav className="project-workspace-project-slots" aria-label={props.label}>
        {props.options.map(({ value, label, icon, badge }) => (
          <span key={value} className={`project-workspace-project-slot${props.value === value ? ' is-active' : ''}`}>
            <Button unstyled type="button" className="project-workspace-project-slot-primary" aria-pressed={props.value === value} onClick={() => props.onChange(value)}>
              {icon}
              {label}
              {badge ? <span className="workspace-tab-count">{badge}</span> : null}
            </Button>
          </span>
        ))}
      </nav>
      {props.actions}
    </>
  );
  return !props.inline && header?.host ? createPortal(tabs, header.host) : tabs;
}
