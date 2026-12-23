import { useEffect, useState, type ReactNode } from 'react';
import { ArrowClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
import { ArrowLeftIcon } from '@phosphor-icons/react/dist/csr/ArrowLeft';
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { PuzzlePieceIcon } from '@phosphor-icons/react/dist/csr/PuzzlePiece';
import { Button } from '../toolPageHost.js';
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
  onBack(): void;
  renderSettings(item: PluginSettingsItem): ReactNode;
}) {
  const { zh, items, selectedId, loading } = props;
  const selected = items.find((entry) => entry.id === selectedId);
  return (
    <section className="plugin-settings-workspace" aria-labelledby="plugin-settings-title">
      <header className="plugin-settings-heading">
        <div>
          <h1 id="plugin-settings-title">{zh ? '插件设置' : 'Plugin settings'}</h1>
          <p>{zh ? '只配置已安装的插件。安装、更新和卸载请回扩展管理。' : 'Configure installed plugins here. Return to Extensions to install, update, or uninstall.'}</p>
        </div>
        <div className="plugin-settings-heading-actions">
          <Button size="compact" disabled={loading} onClick={props.refresh}>
            <ArrowClockwiseIcon aria-hidden="true" /> {zh ? '刷新列表' : 'Refresh list'}
          </Button>
          <Button size="compact" onClick={props.onBack}>
            <ArrowLeftIcon aria-hidden="true" /> {zh ? '返回扩展管理' : 'Back to Extensions'}
          </Button>
        </div>
      </header>
      {props.error ? (
        <p className="skills-inline-error" role="alert">
          {zh ? '部分插件状态无法核验。请刷新后再配置。' : 'Some plugin states could not be verified. Refresh before configuring them.'}
        </p>
      ) : null}
      {items.length ? (
        <div className="plugin-settings-layout">
          <nav className="plugin-settings-list" aria-label={zh ? '已安装插件' : 'Installed plugins'} aria-busy={loading}>
            <h2>{zh ? '已安装插件' : 'Installed plugins'}</h2>
            {items.map((item) => (
              <Button unstyled className="plugin-settings-item" key={item.id} aria-current={selected?.id === item.id ? 'true' : undefined} onClick={() => props.onSelect(item.id)}>
                <PuzzlePieceIcon aria-hidden="true" size={18} />
                <span className="plugin-settings-item-copy">
                  <strong>{item.label}</strong>
                  <small>{[item.metadata, item.status].filter(Boolean).join(' · ')}</small>
                </span>
                <CaretRightIcon aria-hidden="true" size={12} />
              </Button>
            ))}
          </nav>
          <section className="plugin-settings-content" aria-label={selected?.label ?? (zh ? '插件配置' : 'Plugin configuration')}>
            {selected ? (
              <>
                <header className="plugin-settings-current">
                  <div>
                    <h2>{selected.label}</h2>
                    {selected.description ? <p>{selected.description}</p> : null}
                  </div>
                  <strong className="plugin-settings-state" data-tone={selected.tone}>
                    {selected.status}
                  </strong>
                </header>
                {selected.configurable ? props.renderSettings(selected) : <p className="plugin-settings-notice">{zh ? '这个插件没有向 Astra 提供设置项。' : 'This plugin does not provide settings in Astra.'}</p>}
              </>
            ) : (
              <p className="plugin-settings-notice" role={selectedId ? 'status' : undefined}>
                {loading
                  ? zh
                    ? '正在查看安装状态…'
                    : 'Checking installation…'
                  : selectedId
                    ? zh
                      ? '未找到这个已安装插件。请从列表重新选择。'
                      : 'This installed plugin could not be found. Select one from the list.'
                    : zh
                      ? '从左侧选择要配置的插件。'
                      : 'Select a plugin to configure.'}
              </p>
            )}
          </section>
        </div>
      ) : (
        <p className="plugin-settings-notice" role="status">
          {loading
            ? zh
              ? '正在读取已安装插件…'
              : 'Loading installed plugins…'
            : props.error
              ? zh
                ? '暂时无法确认已安装插件。'
                : 'Installed plugins could not be verified.'
              : selectedId
                ? zh
                  ? '这个插件未安装或已移除。请返回扩展管理安装插件。'
                  : 'This plugin is not installed or has been removed. Install plugins from Extensions.'
                : zh
                  ? '尚未安装插件。请先在扩展管理里安装需要的插件。'
                  : 'No plugins installed. Install a plugin from Extensions first.'}
        </p>
      )}
    </section>
  );
}
