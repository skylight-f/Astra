import { ChannelTag, channelLabel, type WorkbenchCatalog, type WorkbenchChannel } from './OfficialWorkbenches.js';
import { useState } from 'react';
import { officialNetworkEntry, type OfficialNetworkCatalog, type OfficialNetworkState } from './OfficialNetworkExtension.js';
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { GitBranchIcon } from '@phosphor-icons/react/dist/csr/GitBranch';
import { GlobeIcon } from '@phosphor-icons/react/dist/csr/Globe';
import { FileCodeIcon } from '@phosphor-icons/react/dist/csr/FileCode';
import { PuzzlePieceIcon } from '@phosphor-icons/react/dist/csr/PuzzlePiece';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import { GearIcon } from '@phosphor-icons/react/dist/csr/Gear';
import { Button, officialWorkbench, useOfficialWorkbench, type PluginDescriptor, type PluginMarketplaceCatalog } from '../toolPageHost.js';

type Group = 'plugins' | 'marketplaces';
export type ExtensionItem = {
  id: string;
  name: string;
  description: string;
  info: string;
  workbench?: 'git' | 'source';
  officialNetwork?: true;
  channel?: WorkbenchChannel;
  pluginId?: string;
  catalogId?: string;
  entryName?: string;
};

export function useExtensionGroups(zh: boolean, plugins: PluginDescriptor[], marketplaces: PluginMarketplaceCatalog[], official: WorkbenchCatalog, network?: OfficialNetworkState, networkCatalog?: OfficialNetworkCatalog) {
  const installed = useOfficialWorkbench();
  const groups: Record<Group, ExtensionItem[]> = { plugins: [], marketplaces: [] };
  if (officialWorkbench) {
    for (const workbench of ['git', 'source'] as const) {
      const source = workbench === 'source';
      const state = source ? installed.source : installed;
      const item = {
        id: 'official:' + workbench,
        workbench,
        name: source ? (zh ? 'Astra 源码' : 'Astra Source') : 'Astra Git',
        description: source ? (zh ? '浏览、搜索和编辑项目文件' : 'Browse, search and edit files') : zh ? '管理分支、提交与代码评审' : 'Branches, commits and code review',
      };
      const present = state?.version || state?.broken;
      if (present) groups.plugins.push({ ...item, channel: state?.channel, info: state.broken ? (zh ? '校验失败' : 'Invalid package') : [state.version, state.entry ? (zh ? '已启用' : 'Enabled') : zh ? '已停用' : 'Disabled'].join(' · ') });
      groups.marketplaces.push({ ...item, channel: official[workbench]?.release?.channel, info: [zh ? '官方' : 'Official', official[workbench]?.release?.version].filter(Boolean).join(' · ') });
    }
  }
  if (network?.supported) {
    const item = {
      id: 'official:network',
      officialNetwork: true as const,
      name: zh ? 'Astra 网络管理' : 'Astra Network Management',
      description: zh ? '本机 HTTP/SOCKS 代理、订阅和分流' : 'Local HTTP/SOCKS proxy, subscriptions and routing',
      channel: 'preview' as const,
    };
    groups.marketplaces.push({ ...item, info: [zh ? '官方' : 'Official', networkCatalog?.release?.version ?? (networkCatalog?.checking ? (zh ? '正在核验…' : 'Verifying…') : zh ? '待核验' : 'Pending verification')].join(' · ') });
    if (network.version || network.broken)
      groups.plugins.push({
        ...item,
        info: network.broken ? (zh ? '校验失败' : 'Invalid package') : [network.version, officialNetworkEntry(network) ? (zh ? '已启用' : 'Enabled') : zh ? '已停用' : 'Disabled'].filter(Boolean).join(' · '),
      });
  }
  for (const { plugin, revision } of plugins)
    groups.plugins.push({
      id: 'plugin:' + plugin.id,
      pluginId: plugin.id,
      name: plugin.displayName,
      description: plugin.description || plugin.name,
      info: [revision.version, plugin.scope === 'personal' ? (zh ? '个人' : 'Personal') : zh ? '项目' : 'Project', plugin.enabled ? (zh ? '已启用' : 'Enabled') : zh ? '已停用' : 'Disabled'].filter(Boolean).join(' · '),
    });
  for (const catalog of marketplaces)
    for (const entry of catalog.entries)
      groups.marketplaces.push({
        id: JSON.stringify([catalog.marketplace.id, entry.name]),
        catalogId: catalog.marketplace.id,
        entryName: entry.name,
        name: entry.name,
        description: entry.description || catalog.displayName,
        info: [catalog.displayName, entry.version].filter(Boolean).join(' · '),
      });
  return groups;
}

export function ExtensionSidebar({
  zh,
  groups,
  active,
  settings,
  busy,
  select,
}: {
  zh: boolean;
  groups: Record<Group, ExtensionItem[]>;
  active?: ExtensionItem;
  settings(): void;
  busy: boolean;
  select(group: Group, item: ExtensionItem): void;
}) {
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState({ plugins: false, marketplaces: false });
  const term = query.trim().toLowerCase();
  const settingsLabel = zh ? '插件市场设置' : 'Marketplace settings';
  return (
    <aside className="extension-browser" aria-label={zh ? '插件浏览器' : 'Plugin browser'}>
      <header>
        <strong>{zh ? '插件' : 'Plugins'}</strong>
        <Button unstyled aria-label={settingsLabel} title={settingsLabel} disabled={busy} aria-haspopup="dialog" onClick={settings}>
          <GearIcon size={16} />
        </Button>
      </header>
      <label>
        <MagnifyingGlassIcon size={15} />
        <input type="search" aria-label={zh ? '搜索插件' : 'Search plugins'} placeholder={zh ? '搜索已安装和市场插件' : 'Search installed and marketplace'} value={query} onChange={(e) => setQuery(e.currentTarget.value)} />
      </label>
      {(['plugins', 'marketplaces'] as const).map((group) => {
        const items = groups[group].filter((item) => [item.name, item.description, item.info, item.workbench, item.channel && channelLabel(item.channel, zh)].join(' ').toLowerCase().includes(term));
        const open = !collapsed[group];
        return (
          <section key={group}>
            <Button unstyled className="extension-group" aria-expanded={open} onClick={() => setCollapsed({ ...collapsed, [group]: open })}>
              <CaretRightIcon size={13} weight="bold" />
              {group === 'plugins' ? (zh ? '已安装' : 'Installed') : zh ? '插件市场' : 'Marketplace'}
              <span>{items.length}</span>
            </Button>
            {open && (
              <div className="extension-results">
                {items.length === 0 && <p>{term ? (zh ? '没有匹配的插件' : 'No matching plugins') : zh ? '暂无插件' : 'No plugins'}</p>}
                {items.map((item) => {
                  const Icon = item.officialNetwork ? GlobeIcon : item.workbench === 'git' ? GitBranchIcon : item.workbench === 'source' ? FileCodeIcon : PuzzlePieceIcon;
                  return (
                    <Button unstyled key={item.id} aria-current={active === item ? 'true' : undefined} title={[item.name, item.description, item.info].join('\n')} onClick={() => select(group, item)}>
                      <Icon size={28} weight="duotone" />
                      <span>
                        <strong>
                          {item.name}
                          {item.channel && <ChannelTag channel={item.channel} zh={zh} />}
                        </strong>
                        <small>{item.description}</small>
                        <small>{item.info}</small>
                      </span>
                    </Button>
                  );
                })}
              </div>
            )}
          </section>
        );
      })}
    </aside>
  );
}
