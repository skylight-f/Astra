/** 顺序用于尚未拖动排序的侧边功能菜单，底部固定操作不参与配置。 */
export const builtinSidebarMenuIds = ['sessions', 'messages', 'plan', 'schedule', 'knowledge', 'file-manager', 'douyin', 'remote'] as const;
export type BuiltinSidebarMenuId = (typeof builtinSidebarMenuIds)[number];
export type SidebarMenuId = BuiltinSidebarMenuId | `plugin:${string}`;
export const defaultSidebarMenuIds: readonly SidebarMenuId[] = ['sessions', 'schedule'];

/** 空数组表示全部取消。保留暂未注册的插件偏好，入口是否可用由宿主注册表决定。 */
export function normalizeSidebarMenuIds(value: unknown): SidebarMenuId[] {
  if (!Array.isArray(value)) return [...defaultSidebarMenuIds];
  const ids = value.filter((id): id is SidebarMenuId => typeof id === 'string' && (builtinSidebarMenuIds.some((item) => item === id) || /^plugin:\S{1,120}$/u.test(id)));
  return [...new Set(ids)];
}

/** 宿主只将签名包已获授权的工作区映射到本地页面，清单不能指定 URL 或命令。 */
const navigationIcons = { 'project.git': 'git-branch', 'project.source': 'code' } as const;
export type ProjectNavigationContribution = {
  id: string;
  surface: keyof typeof navigationIcons;
  /** 右侧工具面板与左侧整页入口互斥。 */
  placement: 'right' | 'left';
  title: string;
  icon: (typeof navigationIcons)[keyof typeof navigationIcons];
};

/** 安装和离线恢复均在校验包身份、权限和签名后调用。未声明的旧插件保留原有入口。 */
export function readProjectNavigation(id: string, surface: ProjectNavigationContribution['surface'], value: unknown): ProjectNavigationContribution | undefined {
  if (value === undefined) return undefined;
  const item = value as { title?: unknown; icon?: unknown; placement?: unknown } | null;
  if (!Object.hasOwn(navigationIcons, surface) || typeof item?.title !== 'string' || !item.title.trim() || item.title.length > 32 || item.icon !== navigationIcons[surface]) throw new Error('插件导航声明无效。');
  const placement = item.placement === undefined ? 'right' : item.placement;
  if (placement !== 'right' && placement !== 'left') throw new Error('插件导航位置无效。');
  return { id, surface, placement, title: item.title.trim(), icon: navigationIcons[surface] };
}
