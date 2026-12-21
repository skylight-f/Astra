import { useEffect, useId, useState, type ComponentType, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { Button } from '../../ui/Button.js';
import type { UsageLanguage } from './usageFormat.js';

export type UsageDashboardTab = {
  id: string;
  label: string;
  icon: ComponentType<{ size?: number | string; weight?: 'thin' | 'light' | 'regular' | 'bold' | 'fill' | 'duotone'; 'aria-hidden'?: boolean | 'true' }>;
  summary: string;
  content: ReactNode;
};

/** 单供应商与全部视图共用的 AgentDesk 仪表盘页签容器。 */
export function UsageDashboardTabs(props: { tabs: UsageDashboardTab[]; language: UsageLanguage; defaultTab?: string; headerExtra?: ReactNode }) {
  const zh = props.language === 'zh-CN';
  const [activeTab, setActiveTab] = useState(props.defaultTab ?? 'trend');
  const tabGroupId = useId();
  const tabId = (id: string) => `${tabGroupId}-${id}-tab`;
  const panelId = (id: string) => `${tabGroupId}-${id}-panel`;
  const active = props.tabs.find((tab) => tab.id === activeTab) ?? props.tabs[0];

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (props.tabs.some((tab) => tab.id === detail)) setActiveTab(detail);
    };
    window.addEventListener('astra:usage-tab', handler);
    return () => window.removeEventListener('astra:usage-tab', handler);
  }, [props.tabs]);

  return (
    <section className="astra-usage-all-dashboard">
      <header className="astra-usage-all-tabs-header astra-usage-dashboard-tabs-header">
        <nav className="astra-usage-tab-list" role="tablist" aria-label={zh ? '用量视图' : 'Usage views'} onKeyDown={handleKeyDown}>
          {props.tabs.map((tab) => {
            const Icon = tab.icon;
            return (
              <Button
                unstyled
                className="astra-usage-tab-button"
                id={tabId(tab.id)}
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active?.id === tab.id}
                aria-controls={panelId(tab.id)}
                tabIndex={active?.id === tab.id ? 0 : -1}
                onClick={() => setActiveTab(tab.id)}
              >
                <Icon size={15} weight="regular" aria-hidden="true" />
                {tab.label}
              </Button>
            );
          })}
        </nav>
        <span className="astra-usage-all-tabs-summary">
          {props.headerExtra}
          <small>{active?.summary ?? ''}</small>
        </span>
      </header>
      {props.tabs.map((tab) => (
        <section key={tab.id} id={panelId(tab.id)} className="astra-usage-tab-panel" role="tabpanel" aria-labelledby={tabId(tab.id)} tabIndex={0} hidden={active?.id !== tab.id}>
          {tab.content}
        </section>
      ))}
    </section>
  );
}

function handleKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not([hidden])'));
  const currentIndex = tabs.indexOf(document.activeElement as HTMLButtonElement);
  if (currentIndex < 0 || tabs.length === 0) return;
  event.preventDefault();
  const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : event.key === 'ArrowRight' ? (currentIndex + 1) % tabs.length : (currentIndex - 1 + tabs.length) % tabs.length;
  tabs[nextIndex]?.focus();
  tabs[nextIndex]?.click();
}
