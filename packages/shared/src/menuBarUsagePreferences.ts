/** 本机菜单栏显示偏好：不持有账户、令牌或供应商凭据。 */
export interface MenuBarUsagePreferences {
  hiddenProviderIds: string[];
  /** 保留存量浮窗的托盘选择，显式指定时覆盖该展示偏好。 */
  trayProvider: 'follow-popup' | 'auto' | string;
  trayMode: 'classic' | 'quota' | 'tokens' | 'icon';
  showSummary: boolean;
  showTodayTokens: boolean;
  showQuota: boolean;
  showBalance: boolean;
  showSource: boolean;
  showReset: boolean;
  showAccountDetails: boolean;
  allowAccountSwitch: boolean;
  showCheckIn: boolean;
  refreshSeconds: 30 | 60 | 120 | 300;
  popupHeight: 'auto' | '630' | '900';
}

export const defaultMenuBarUsagePreferences: Readonly<MenuBarUsagePreferences> = {
  hiddenProviderIds: [],
  trayProvider: 'follow-popup',
  trayMode: 'classic',
  showSummary: true,
  showTodayTokens: true,
  showQuota: true,
  showBalance: true,
  showSource: true,
  showReset: true,
  showAccountDetails: true,
  allowAccountSwitch: true,
  showCheckIn: true,
  refreshSeconds: 60,
  popupHeight: 'auto',
};

const providerId = (value: unknown): value is string => typeof value === 'string' && /^[\w:-]{1,250}$/u.test(value);
export function normalizeMenuBarUsagePreferences(value: unknown, fallback: MenuBarUsagePreferences = defaultMenuBarUsagePreferences): MenuBarUsagePreferences {
  const x = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const flag = (key: 'showSummary' | 'showTodayTokens' | 'showQuota' | 'showBalance' | 'showSource' | 'showReset' | 'showAccountDetails' | 'allowAccountSwitch' | 'showCheckIn') => (typeof x[key] === 'boolean' ? x[key] : fallback[key]);
  return {
    hiddenProviderIds: Array.isArray(x.hiddenProviderIds) ? [...new Set(x.hiddenProviderIds.filter(providerId))].slice(0, 500) : [...fallback.hiddenProviderIds],
    trayProvider: providerId(x.trayProvider) ? x.trayProvider : fallback.trayProvider,
    trayMode: x.trayMode === 'classic' || x.trayMode === 'quota' || x.trayMode === 'tokens' || x.trayMode === 'icon' ? x.trayMode : fallback.trayMode,
    showSummary: flag('showSummary'),
    showTodayTokens: flag('showTodayTokens'),
    showQuota: flag('showQuota'),
    showBalance: flag('showBalance'),
    showSource: flag('showSource'),
    showReset: flag('showReset'),
    showAccountDetails: flag('showAccountDetails'),
    allowAccountSwitch: flag('allowAccountSwitch'),
    showCheckIn: flag('showCheckIn'),
    refreshSeconds: x.refreshSeconds === 30 || x.refreshSeconds === 60 || x.refreshSeconds === 120 || x.refreshSeconds === 300 ? x.refreshSeconds : fallback.refreshSeconds,
    popupHeight: x.popupHeight === 'auto' || x.popupHeight === '630' || x.popupHeight === '900' ? x.popupHeight : fallback.popupHeight,
  };
}

export function isMenuBarProviderVisible(preferences: MenuBarUsagePreferences, id: string): boolean {
  return !preferences.hiddenProviderIds.includes(id);
}

/** 不回退到已隐藏或删除的连接；显式固定连接不可用时仅显示可见来源。 */
export function resolveMenuBarTrayProvider<T extends { providerId: string; deleted?: boolean }>(preferences: MenuBarUsagePreferences, providers: readonly T[], popupSelection: string): T | null {
  const selected = preferences.trayProvider === 'follow-popup' ? popupSelection : preferences.trayProvider;
  const visible = providers.filter((provider) => !provider.deleted && isMenuBarProviderVisible(preferences, provider.providerId));
  return visible.find((provider) => provider.providerId === selected) ?? visible.find((provider) => provider.providerId === 'codex') ?? visible[0] ?? null;
}
