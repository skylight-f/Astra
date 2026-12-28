import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isWindowsPlatform } from '../platform.js';
import './windowsTitleBar.css';

type WindowTitleBarMenuItem = {
  index: number;
  label: string;
  kind: 'app' | 'menu';
  enabled: boolean;
};

/** 应用标识使用透明底星形图标，与 VS Code 标题栏左侧图标保持同一视觉重量。 */
const titleBarAppIconUrl = new URL('../../../assets/startup-mark.png', import.meta.url).href;

/** 启动页与工作台共用最近一次原生菜单，交接首帧无需再等一次 IPC 才能点击。 */
let currentMenu: WindowTitleBarMenuItem[] = [];

/** 只有 Electron 桌面宿主在 Windows 上使用自定义标题栏。 */
export function hasDesktopWindowsTitleBar(): boolean {
  return typeof window !== 'undefined' && isWindowsPlatform() && window.astra?.desktopWindowChrome === true && typeof window.astra.getWindowTitleBarMenuModel === 'function';
}

/** Windows 标题栏菜单：左侧应用图标和文字菜单，右侧窗口按钮由原生覆盖层绘制。 */
export function WindowsTitleBar(props: { appearance: 'light' | 'dark' | 'system'; language: 'zh-CN' | 'en-US'; startup?: boolean }) {
  const [items, setItems] = useState(currentMenu);
  const bridge = window.astra;
  const menus = useRef<HTMLElement>(null);

  // 原生菜单随语言和字体变化，按实际宽度给同一行的导航按钮留位。
  useLayoutEffect(() => {
    const nav = menus.current;
    if (!nav || props.startup) return;
    const root = nav.ownerDocument.documentElement;
    const measure = () => root.style.setProperty('--astra-windows-menu-width', nav.offsetWidth + 'px');
    const observer = new ResizeObserver(measure);
    observer.observe(nav);
    measure();
    return () => {
      observer.disconnect();
      root.style.removeProperty('--astra-windows-menu-width');
    };
  }, [props.startup]);

  useEffect(() => {
    if (!bridge?.getWindowTitleBarMenuModel) return;
    let active = true;
    let receivedUpdate = false;
    const apply = (model: WindowTitleBarMenuItem[]) => {
      if (!active || !Array.isArray(model)) return;
      currentMenu = model;
      setItems(model);
    };
    // 设置就绪时会重建菜单，不能被启动阶段较早发出的查询覆盖。
    const unsubscribe = bridge.onWindowTitleBarMenuModelChanged?.((model) => {
      receivedUpdate = true;
      apply(model);
    });
    void bridge
      .getWindowTitleBarMenuModel()
      .then((model) => {
        if (!receivedUpdate) apply(model);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  if (!bridge?.showWindowTitleBarMenu) return null;

  function openMenu(index: number, button: HTMLButtonElement): void {
    const rect = button.getBoundingClientRect();
    void bridge?.showWindowTitleBarMenu?.({ index, x: Math.round(rect.left), y: Math.round(rect.bottom) }).catch(() => undefined);
  }

  return (
    <header className={`astra-windows-titlebar theme-${props.appearance}`} data-astra-windows-titlebar="true">
      <nav ref={menus} className="astra-windows-titlebar-menus" aria-label={props.language === 'zh-CN' ? '应用程序菜单' : 'Application menu'}>
        {items.map((item) =>
          item.kind === 'app' ? (
            <button key={item.index} type="button" className="astra-windows-titlebar-app" aria-label={item.label} title={item.label} disabled={!item.enabled} onClick={(event) => openMenu(item.index, event.currentTarget)}>
              <img src={titleBarAppIconUrl} alt="" draggable={false} />
            </button>
          ) : (
            <button key={item.index} type="button" className="astra-windows-titlebar-menu" disabled={!item.enabled} onClick={(event) => openMenu(item.index, event.currentTarget)}>
              {item.label}
            </button>
          ),
        )}
      </nav>
    </header>
  );
}
