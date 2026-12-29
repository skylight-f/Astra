import { useEffect, useRef } from 'react';
import { builtinSidebarMenuIds, normalizeSidebarMenuIds, type BuiltinSidebarMenuId, type ProjectNavigationContribution, type SidebarMenuId } from '@astra/shared';
import { BooksIcon } from '@phosphor-icons/react/dist/csr/Books';
import { CalendarDotsIcon } from '@phosphor-icons/react/dist/csr/CalendarDots';
import { FolderOpenIcon } from '@phosphor-icons/react/dist/csr/FolderOpen';
import { GitForkIcon } from '@phosphor-icons/react/dist/csr/GitFork';
import { KanbanIcon } from '@phosphor-icons/react/dist/csr/Kanban';
import { TiktokLogoIcon } from '@phosphor-icons/react/dist/csr/TiktokLogo';
import { TrayIcon } from '@phosphor-icons/react/dist/csr/Tray';
import { WorkspaceIcon } from '../../ui/WorkspaceIcon.js';
import type { AppShellSettings } from '../settings/settingsContracts.js';

export function sidebarMenuLabels(zh: boolean) {
  return {
    sessions: zh ? '会话' : 'Conversations',
    messages: zh ? '消息助理' : 'Message assistant',
    plan: zh ? '计划' : 'Plan',
    schedule: zh ? '日程' : 'Schedule',
    knowledge: zh ? '知识库' : 'Knowledge base',
    'file-manager': zh ? '文件管理' : 'File manager',
    douyin: zh ? '抖音' : 'Douyin',
    remote: zh ? '远程仓库' : 'Remote repositories',
  } satisfies Record<BuiltinSidebarMenuId, string>;
}

const icons = {
  sessions: <WorkspaceIcon name="chat" size={20} weight="duotone" />,
  messages: <TrayIcon size={20} weight="duotone" />,
  plan: <KanbanIcon size={20} weight="duotone" />,
  schedule: <CalendarDotsIcon size={20} weight="duotone" />,
  knowledge: <BooksIcon size={20} weight="duotone" />,
  'file-manager': <FolderOpenIcon size={20} weight="duotone" />,
  douyin: <TiktokLogoIcon size={20} weight="duotone" />,
  remote: <GitForkIcon size={20} weight="duotone" />,
};

/** 设置与侧栏共用已注册的左侧入口。所选项目只影响入口能否展示，不改变可配置项。 */
export function sidebarMenuItems(zh: boolean, navigation: ProjectNavigationContribution[] = []) {
  const labels = sidebarMenuLabels(zh);
  return [
    ...builtinSidebarMenuIds.map((id) => ({ id, label: labels[id], icon: icons[id] })),
    ...navigation
      .filter((item) => item.placement === 'left')
      .map((item) => ({
        id: `plugin:${item.id}` as const,
        label: !zh && item.title === '源码' ? 'Source' : item.title,
        icon: <WorkspaceIcon name={item.icon === 'git-branch' ? 'branch' : 'source'} size={20} weight="duotone" />,
        surface: item.surface,
      })),
  ];
}

export type SidebarMenuItem = ReturnType<typeof sidebarMenuItems>[number];

/** 本窗口由设置页即时更新，其他工作窗口只接收保存成功的选择。 */
export function useSidebarMenuSync(update: (change: (current: AppShellSettings) => AppShellSettings) => void) {
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    const subscription = new BroadcastChannel('astra-sidebar-menu');
    channel.current = subscription;
    subscription.onmessage = ({ data }) => {
      if (!Array.isArray(data)) return;
      const sidebarMenuIds = normalizeSidebarMenuIds(data);
      update((current) => {
        const ids = current.sidebarMenuIds;
        return ids && ids.length === sidebarMenuIds.length && ids.every((id, index) => id === sidebarMenuIds[index]) ? current : { ...current, sidebarMenuIds };
      });
    };
    return () => {
      subscription.close();
      channel.current = null;
    };
  }, [update]);
  return (ids: SidebarMenuId[]) => channel.current?.postMessage(ids);
}
