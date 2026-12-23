import { useEffect, useState, type ReactNode } from 'react';
import { ArrowClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
import { PuzzlePieceIcon } from '@phosphor-icons/react/dist/csr/PuzzlePiece';
import { Button, SourceListRow, WorkspaceEmptyState } from '../toolPageHost.js';
import './pluginSettings.css';

const settingsHash = '#skills/plugin-settings';
type SettingsRoute = { pluginId?: string } | null;

function routeFromHash(hash: string): SettingsRoute {
  const [path, search] = hash.split('?', 2);
  if (path !== settingsHash) return null;
  const pluginId = new URLSearchParams(search).get('plugin');
  return pluginId && pluginId.length <= 256 ? { pluginId } : {};
}

/** 设置属于扩展工作区；地址里的 ID 仅用于选中已经安装的对象，绝不被送去安装或授权。 */
export function usePluginSettingsRoute() {
  const [view, setView] = useState<SettingsRoute>(() => routeFromHash(window.location.hash));
  useEffect(() => {
    const sync = () => setView(routeFromHash(window.location.hash));
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);
  function navigate(next: SettingsRoute) {
    const current = routeFromHash(window.location.hash);
    const hash = next ? `${settingsHash}${next.pluginId ? `?${new URLSearchParams({ plugin: next.pluginId })}` : ''}` : '#skills';
    if (hash !== window.location.hash) {
      if (!current && next) window.history.pushState(window.history.state, '', hash);
      else window.history.replaceState(window.history.state, '', hash);
    }
    setView(next);
  }
  return { view, navigate };
}

export type PluginSettingsItem = {
  id: string;
  label: string;
  description: string;
  metadata: string;
  status: string;
  tone: 'enabled' | 'disabled' | 'warning';
  configurable: boolean;
};

export function PluginSettingsWorkspace(props: {
  zh: boolean;
  items: readonly PluginSettingsItem[];
  selectedId?: string;
  loading: boolean;
  error?: boolean;
  refresh(): void;
  onSelect(id: string): void;
  onBrowseCatalog(): void;
  renderSettings(item: PluginSettingsItem): ReactNode;
}) {
  const { zh, items, selectedId, loading } = props;
  const selected = selectedId ? items.find((entry) => entry.id === selectedId) : loading ? undefined : (items.find((entry) => entry.configurable) ?? items[0]);
  // 仅无明确地址的首次进入自动选中，并固定到设置路由，刷新时不因顺序变化跳转。
  useEffect(() => {
    if (!selectedId && !loading && selected) props.onSelect(selected.id);
  }, [selectedId, loading, selected, props.onSelect]);
  return (
    <section className="plugin-settings-workspace" aria-label={zh ? '插件设置' : 'Plugin settings'}>
      <div className="plugin-settings-layout">
        <nav className="plugin-settings-list" aria-label={zh ? '已安装插件' : 'Installed plugins'} aria-busy={loading}>
          <header className="plugin-settings-list-header">
            <h2>
              {zh ? '已安装插件' : 'Installed plugins'} <small>{items.length}</small>
            </h2>
            <Button size="compact" className="plugin-settings-list-refresh" title={zh ? '刷新列表' : 'Refresh list'} aria-label={zh ? '刷新列表' : 'Refresh list'} disabled={loading} onClick={props.refresh}>
              <ArrowClockwiseIcon aria-hidden="true" size={15} />
            </Button>
          </header>
          <div className="plugin-settings-items">
            {items.map((item) => (
              <SourceListRow
                key={item.id}
                level="nested"
                surface="fill"
                selected={selected?.id === item.id}
                icon={<PuzzlePieceIcon aria-hidden="true" size={16} />}
                label={
                  <span className="plugin-settings-item-copy">
                    <strong>{item.label}</strong>
                    {item.metadata ? <small>{item.metadata}</small> : null}
                    <span className="plugin-settings-item-meta">
                      <span className="plugin-settings-state" data-tone={item.tone}>
                        {item.status}
                      </span>
                      {!item.configurable ? <small>{zh ? '无设置项' : 'No settings'}</small> : null}
                    </span>
                  </span>
                }
                buttonProps={{
                  type: 'button',
                  className: 'plugin-settings-item',
                  'aria-current': selected?.id === item.id ? 'true' : undefined,
                  title: item.label,
                  onClick: () => props.onSelect(item.id),
                }}
              />
            ))}
            {!items.length ? (
              <p className="plugin-settings-list-empty" role="status">
                {loading ? (zh ? '正在读取已安装插件…' : 'Loading installed plugins…') : zh ? '暂无已安装插件' : 'No plugins installed'}
              </p>
            ) : null}
          </div>
        </nav>
        <section className="plugin-settings-content" aria-label={selected?.label ?? (zh ? '插件配置' : 'Plugin configuration')}>
          {props.error ? (
            <p className="skills-inline-error" role="alert">
              {zh ? '部分插件状态无法核验。请刷新后再配置。' : 'Some plugin states could not be verified. Refresh before configuring them.'}
            </p>
          ) : null}
          {selected ? (
            <>
              <header className="plugin-settings-current">
                <h2 title={selected.description || selected.label}>{selected.label}</h2>
                <div className="plugin-settings-current-meta">
                  {selected.metadata ? <small>{selected.metadata}</small> : null}
                  <strong className="plugin-settings-state" data-tone={selected.tone}>
                    {selected.status}
                  </strong>
                </div>
              </header>
              <div className="plugin-settings-detail" key={selected.id}>
                {selected.configurable ? (
                  props.renderSettings(selected)
                ) : (
                  <div className="plugin-settings-empty" role="status">
                    <WorkspaceEmptyState image={WorkspaceEmptyState.PRESENTED_IMAGE_SIMPLE} description={zh ? '这个插件没有向 Astra 提供设置项。' : 'This plugin does not provide settings in Astra.'} />
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="plugin-settings-detail plugin-settings-empty-detail">
              <div className="plugin-settings-empty" role="status">
                <WorkspaceEmptyState
                  image={WorkspaceEmptyState.PRESENTED_IMAGE_SIMPLE}
                  description={
                    loading
                      ? zh
                        ? '正在查看安装状态…'
                        : 'Checking installation…'
                      : props.error && !items.length
                        ? zh
                          ? '暂时无法确认已安装插件，请刷新后重试。'
                          : 'Installed plugins could not be verified. Refresh and try again.'
                        : selectedId
                          ? zh
                            ? '未找到这个已安装插件，请从列表重新选择。'
                            : 'The installed plugin could not be found. Select another from the list.'
                          : items.length
                            ? zh
                              ? '从左侧选择要配置的插件。'
                              : 'Select a plugin to configure.'
                            : zh
                              ? '尚未安装插件。请先在扩展管理里安装需要的插件。'
                              : 'No plugins installed. Install a plugin from Extensions first.'
                  }
                >
                  {!loading && !props.error && !items.length ? (
                    <Button size="compact" variant="primary" onClick={props.onBrowseCatalog}>
                      {zh ? '前往插件目录' : 'Open plugin catalog'}
                    </Button>
                  ) : null}
                  {props.error && !loading && !items.length ? (
                    <Button size="compact" onClick={props.refresh}>
                      {zh ? '重新读取' : 'Retry'}
                    </Button>
                  ) : null}
                </WorkspaceEmptyState>
              </div>
            </div>
          )}
        </section>
      </div>
    </section>
  );
}
