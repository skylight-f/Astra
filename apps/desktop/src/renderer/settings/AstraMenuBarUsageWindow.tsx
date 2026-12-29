import { distributionAppName } from '../tooling/distribution.js';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRightIcon } from '@phosphor-icons/react/dist/csr/ArrowRight';
import { CaretDownIcon } from '@phosphor-icons/react/dist/csr/CaretDown';
import type { CodexOfficialRateWindow, UsageOverviewSnapshot, UsageProviderSummary } from '@astra/shared';
import type { WorkBuddyAccountItem, WorkBuddyAccountSnapshot } from '@astra/ai-runtime';
import { hasPositiveCodexCredits, formatCodexCredits, normalizeMenuBarUsagePreferences, isMenuBarProviderVisible, resolveMenuBarTrayProvider, type MenuBarUsagePreferences } from '@astra/shared';
import type { AppShellSettings, DashboardClient } from '../apiClient.js';
import { VisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import { menuBarRateLimitWindows, renderClassicTray } from './menuBarClassicTray.js';
import { ModelProviderBadge } from '../modelProviderAppearance.js';
import { codexUsageProfiles, profileUsageMetrics, verifiedProfileUsage } from './codexProfileUsage.js';
import type { CodexAccountProfiles, CodexProfileUsage } from '../features/codex/codexApiClient.js';
import './AstraMenuBarUsageWindow.css';

type Language = AppShellSettings['appLanguage'];
type Appearance = AppShellSettings['appearance'];
type UsageClient = Pick<DashboardClient, 'loadUsageOverview' | 'loadWorkBuddyAccount' | 'checkInWorkBuddy' | 'loadCodexAccountProfiles' | 'loadCodexProfileUsage' | 'subscribeEvents'> & Partial<Pick<DashboardClient, 'settings'>>;

// 两端共用界面。原生浮窗由系统提供玻璃背景，隐藏时仍需绘制菜单栏额度。
const parameters = new URLSearchParams(window.location.search);
const nativePopover = parameters.get('nativePopover') === '1';
const applicationName = parameters.get('applicationName')?.trim() || distributionAppName;

const snapshotStorageKey = 'astra.menu-bar-usage.snapshot';
const selectionStorageKey = 'astra.menu-bar-usage.selection';

const copy = {
  'zh-CN': {
    remainingCredits: '剩余点数',
    balance: '余额',
    allProviders: '全部供应商',
    allSummary: '供应商汇总',
    todayTotal: '今日 Token 小计',
    quotaReady: '额度可用',
    quotaUnavailable: '额度不可用',
    quotaNoWindow: '暂无额度窗口',
    localOnly: '仅本机',
    localRecords: '本机统计',
    officialLocal: '官方额度 + 本机统计',
    staleOfficialLocal: '过期额度 + 本机统计',
    partialOfficialLocal: '部分旧额度 + 本机统计',
    partialStale: '部分旧额度',
    balanceLocal: '账户余额 + 本机统计',
    reset: '重置',
    providers: '状态栏显示供应商',
    automaticProvider: '托盘：自动',
    accountUsage: '查看账号用量',
    noAccounts: '暂无可查看的账号',
    desktopAccount: '桌面端',
    accountViewHint: '只切换查看，不改登录',
    manageAccounts: '管理登录账号',
    manageAccountsTitle: '在运行时设置管理登录账号',
    currentConnectionQuota: '官方额度属于当前连接，不随查看账号切换。',
    providerTotal: '（供应商汇总）',
    navigationFailed: '暂时无法打开用量详情，请重试。',
    loading: '正在读取用量',
    noProviders: '还没有可统计的用量',
    noProvidersDetail: '使用 AI 后，这里会显示各个服务的用量。',
    quota: '配额剩余',
    noQuota: '暂无官方配额数据',
    signedOut: '未登录',
    todayShort: `今日 ${applicationName} Token`,
    todayCompact: '今日 Token',
    fullStatistics: '查看用量详情',
    showAstra: `显示 ${applicationName}`,
    retry: '重新读取',
    stale: '上次成功结果',
    failed: '暂时无法更新用量',
    codexOnlyCompatibility: '当前后台版本只能显示 Codex 用量；后台更新后将显示其他服务。',
    subscription: '订阅账户',
    api: 'API 供应源',
    deleted: '配置已移除，历史用量保留',
    workBuddyCredits: 'WorkBuddy 积分余额',
    availableCredits: '可用积分',
    workBuddySignedOut: '登录 WorkBuddy 后显示积分与签到。',
    workBuddyNotInstalled: '未检测到 WorkBuddy 桌面端。',
    workBuddyUnavailable: '暂时无法读取 WorkBuddy 积分。',
    workBuddyCheckedIn: '今日已签到',
    workBuddyNotCheckedIn: '今日未签到',
    checkingIn: '签到中',
    checkIn: '签到',
  },
  'en-US': {
    remainingCredits: 'Credits remaining',
    balance: 'Balance',
    allProviders: 'All providers',
    allSummary: 'Provider summary',
    todayTotal: 'Today subtotal',
    quotaReady: 'Quota live',
    quotaUnavailable: 'Quota unavailable',
    quotaNoWindow: 'No quota windows',
    localOnly: 'Local only',
    localRecords: 'Local records',
    officialLocal: 'Official quota + local records',
    staleOfficialLocal: 'Stale quota + local records',
    partialOfficialLocal: 'Mixed quota + local records',
    partialStale: 'Some stale',
    balanceLocal: 'Account balance + local records',
    reset: 'Resets',
    providers: 'Tray provider',
    automaticProvider: 'Tray: Auto',
    accountUsage: 'Account usage',
    noAccounts: 'No accounts to view',
    desktopAccount: 'Desktop',
    accountViewHint: 'View only; sign-in unchanged',
    manageAccounts: 'Manage sign-in',
    manageAccountsTitle: 'Manage sign-in accounts in Runtime settings',
    currentConnectionQuota: 'Official quota is for the current connection and does not change when viewing other accounts.',
    providerTotal: ' (provider total)',
    navigationFailed: 'Could not open usage details. Please retry.',
    loading: 'Loading usage',
    noProviders: 'No usage recorded yet',
    noProvidersDetail: 'Usage for each AI service appears here after you use it.',
    quota: 'Quota remaining',
    noQuota: 'No official quota data',
    signedOut: 'Signed out',
    todayShort: `${applicationName} today`,
    todayCompact: 'Tokens today',
    fullStatistics: 'Usage details',
    showAstra: `Show ${applicationName}`,
    retry: 'Reload',
    stale: 'Last successful result',
    failed: 'Usage cannot be updated',
    codexOnlyCompatibility: 'The current background service can only show Codex usage. Other services will appear after it is updated.',
    subscription: 'Subscription',
    api: 'API provider',
    deleted: 'Configuration removed; usage history retained',
    workBuddyCredits: 'WorkBuddy credit balance',
    availableCredits: 'Available credits',
    workBuddySignedOut: 'Sign in to WorkBuddy to see credits and check-in.',
    workBuddyNotInstalled: 'WorkBuddy desktop app not found.',
    workBuddyUnavailable: 'WorkBuddy credits are temporarily unavailable.',
    workBuddyCheckedIn: 'Checked in today',
    workBuddyNotCheckedIn: 'Not checked in today',
    checkingIn: 'Checking in',
    checkIn: 'Check in',
  },
} as const;

export function MenuBarUsageWindow(props: { client: UsageClient; language: Language; appearance: Appearance; preferences?: MenuBarUsagePreferences }) {
  const [surfaceSettings, setSurfaceSettings] = useState<{ language: Language; appearance: Appearance }>({ language: props.language, appearance: props.appearance });
  const [preferences, setPreferences] = useState(() => normalizeMenuBarUsagePreferences(props.preferences));
  const codexVisible = isMenuBarProviderVisible(preferences, 'codex');
  const preferencesRevision = useRef(0);
  const text = copy[surfaceSettings.language];
  const [snapshot, setSnapshot] = useState<UsageOverviewSnapshot | null>(() => readStoredSnapshot());
  const [selection, setSelection] = useState(() => readStoredSelection());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const requestRef = useRef<Promise<void> | null>(null);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [workBuddy, setWorkBuddy] = useState<WorkBuddyAccountSnapshot | null>(null);
  const [workBuddyLoading, setWorkBuddyLoading] = useState(false);
  const [workBuddyError, setWorkBuddyError] = useState<string | null>(null);
  const [workBuddyCheckingInId, setWorkBuddyCheckingInId] = useState<string | null>(null);
  const [viewedWorkBuddyAccountId, setViewedWorkBuddyAccountId] = useState<string | null>(null);
  const [codexAccounts, setCodexAccounts] = useState<CodexAccountProfiles | null>(null);
  const [viewedCodexAccount, setViewedCodexAccount] = useState<string | null>(null);
  const [codexProfileUsage, setCodexProfileUsage] = useState<CodexProfileUsage | null>(null);
  const [codexProfileError, setCodexProfileError] = useState(false);
  const codexRevision = useRef(0);
  const [navigationError, setNavigationError] = useState<unknown>(null);
  const workBuddyRevision = useRef(0);
  const rootRef = useRef<HTMLElement>(null);
  const reportedWindowHeight = useRef(0);

  useEffect(() => window.astra?.onMenuBarUsageSettingsChanged?.(setSurfaceSettings), []);
  useEffect(
    () =>
      window.astra?.onMenuBarUsagePreferencesChanged?.((next) => {
        preferencesRevision.current++;
        setPreferences(normalizeMenuBarUsagePreferences(next));
      }),
    [],
  );
  useEffect(() => {
    document.title = surfaceSettings.language === 'zh-CN' ? `${applicationName} 用量` : `${applicationName} Usage`;
  }, [surfaceSettings.language]);
  /** 积分与用量分别请求；WorkBuddy 读取失败不阻断本机 Token 统计。 */
  const loadWorkBuddy = useCallback(async () => {
    const revision = ++workBuddyRevision.current;
    setWorkBuddyLoading(true);
    try {
      const next = await props.client.loadWorkBuddyAccount();
      if (revision !== workBuddyRevision.current) return;
      setWorkBuddy(next);
      setWorkBuddyError(null);
    } catch (cause) {
      if (revision !== workBuddyRevision.current) return;
      setWorkBuddyError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (revision === workBuddyRevision.current) setWorkBuddyLoading(false);
    }
  }, [props.client]);

  const loadCodexAccounts = useCallback(async () => {
    const at = ++codexRevision.current;
    try {
      const result = await props.client.loadCodexAccountProfiles({ includeUsername: codexVisible && preferences.showAccountDetails });
      if (codexRevision.current === at) {
        setCodexAccounts(result);
        setCodexProfileError(false);
      }
    } catch {
      if (codexRevision.current === at) {
        setCodexAccounts(null);
        setCodexProfileError(true);
      }
    }
  }, [props.client, codexVisible, preferences.showAccountDetails]);

  const load = useCallback(
    (refresh?: 'if-stale' | 'force') => {
      if (requestRef.current) return requestRef.current;
      const request = (async () => {
        setLoading(true);
        void loadWorkBuddy();
        void loadCodexAccounts();
        try {
          const next = await props.client.loadUsageOverview(refresh);
          if (!Array.isArray(next.providers)) throw new Error('用量概览缺少供应商列表，请重试。');
          setSnapshot(next);
          setHasLoaded(true);
          storeSnapshot(next);
          setError(null);
        } catch (cause) {
          setError(cause);
        } finally {
          requestRef.current = null;
          setLoading(false);
        }
      })();
      requestRef.current = request;
      return request;
    },
    [loadWorkBuddy, loadCodexAccounts, props.client],
  );

  useEffect(() => {
    // 托盘窗口隐藏时只记录变化，原生菜单栏的额度图标则需要持续更新。
    const canRefresh = () => nativePopover || (document.visibilityState === 'visible' && (!window.astra || document.hasFocus()));
    let disposed = false;
    let dirty = false;
    let refresh: 'if-stale' | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (disposed || timer || !dirty || !canRefresh()) return;
      timer = setTimeout(
        () => {
          timer = undefined;
          if (disposed || !canRefresh()) return;
          if (requestRef.current) {
            void requestRef.current.finally(schedule);
            return;
          }
          dirty = false;
          const requestedRefresh = refresh;
          refresh = undefined;
          void load(requestedRefresh).finally(schedule);
        },
        refresh ? 0 : 150,
      );
    };
    const unsubscribe = props.client.subscribeEvents(
      (event) => {
        // 通知只读快照，避免刷新再次发出用量通知。
        if (event.type !== 'usage.changed' && event.type !== 'codex.usage.changed') return;
        dirty = true;
        schedule();
      },
      () => undefined,
    );
    const refreshWhenShown = () => {
      if (!canRefresh()) return;
      const revision = ++preferencesRevision.current;
      void props.client.settings
        ?.loadAppShellSettings()
        .then((settings) => {
          if (!disposed && revision === preferencesRevision.current) setPreferences(normalizeMenuBarUsagePreferences(settings.menuBarUsagePreferences));
        })
        .catch(() => undefined);
      dirty = true;
      refresh = 'if-stale';
      schedule();
    };
    refreshWhenShown();
    const refreshTimer = nativePopover ? window.setInterval(refreshWhenShown, preferences.refreshSeconds * 1_000) : undefined;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('.menu-bar-usage-provider-select:open, .menu-bar-usage-workbuddy-switch-control select:open')) return;
      event.preventDefault();
      void window.astra?.hideMenuBarUsage?.();
    };
    window.addEventListener('focus', refreshWhenShown);
    document.addEventListener('visibilitychange', refreshWhenShown);
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      disposed = true;
      clearTimeout(timer);
      window.clearInterval(refreshTimer);
      unsubscribe();
      window.removeEventListener('focus', refreshWhenShown);
      document.removeEventListener('visibilitychange', refreshWhenShown);
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [load, props.client, preferences.refreshSeconds]);

  useEffect(() => {
    if (!snapshot || selection === 'all' || snapshot.providers.some((provider) => !provider.deleted && provider.providerId === selection)) return;
    setSelection('all');
    storeSelection('all');
  }, [selection, snapshot]);

  const select = (providerId: string) => {
    setSelection(providerId);
    storeSelection(providerId);
  };

  /** 状态栏按账号提供今日签到快捷动作，自动签到开关仍留在设置页。 */
  async function checkInWorkBuddy(accountId: string): Promise<void> {
    if (workBuddyCheckingInId !== null) return;
    setWorkBuddyCheckingInId(accountId);
    const revision = ++workBuddyRevision.current;
    setWorkBuddyLoading(false);
    setWorkBuddyError(null);
    try {
      const response = await props.client.checkInWorkBuddy(accountId);
      if (revision === workBuddyRevision.current) setWorkBuddy(response.snapshot);
      const result = response.results.find((item) => item.accountId === accountId)?.result;
      if (result?.outcome === 'failed' || result?.outcome === 'unavailable') setWorkBuddyError(result.message);
    } catch (cause) {
      setWorkBuddyError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setWorkBuddyCheckingInId(null);
    }
  }

  /** 点击卡片直接在主窗口打开对应供应商；不更改托盘偏好或模型账号。 */
  async function openUsage(providerId?: string): Promise<void> {
    setNavigationError(null);
    try {
      const result = providerId ? await window.astra?.openMenuBarUsageSettings?.('usage', providerId) : await window.astra?.openMenuBarUsageSettings?.('usage');
      if (!result?.opened) throw new Error(text.navigationFailed);
    } catch (cause) {
      setNavigationError(cause);
    }
  }
  async function openDisplaySettings(): Promise<void> {
    setNavigationError(null);
    try {
      const result = await window.astra?.openMenuBarUsageSettings?.('menu-bar');
      if (!result?.opened) throw new Error(text.navigationFailed);
    } catch (cause) {
      setNavigationError(cause);
    }
  }
  async function openAccountSettings(): Promise<void> {
    setNavigationError(null);
    try {
      const result = await window.astra?.openMenuBarUsageSettings?.('runtime');
      if (!result?.opened) throw new Error(text.navigationFailed);
    } catch (cause) {
      setNavigationError(cause);
    }
  }

  /** 列表与标签共用后台返回的供应商顺序。 */
  const availableProviders = (snapshot?.providers ?? []).filter((provider) => !provider.deleted);
  const providers = availableProviders.filter((provider) => isMenuBarProviderVisible(preferences, provider.providerId) && (!isCodeBuddyProvider(provider) || isMenuBarProviderVisible(preferences, 'codebuddy')));
  const selectedProvider = providers.find((provider) => provider.providerId === selection) ?? null;
  const trayProvider = resolveMenuBarTrayProvider(preferences, providers, selection);
  const workBuddyVisible = isMenuBarProviderVisible(preferences, 'codebuddy') && (!availableProviders.some(isCodeBuddyProvider) || providers.some(isCodeBuddyProvider));
  useEffect(() => {
    if (!nativePopover || !window.astra?.updateMenuBarUsageTray) return;
    let cancelled = false;
    void renderClassicTray(
      trayProvider,
      !hasLoaded || Boolean(error) || Boolean(snapshot && localDayKey(new Date(snapshot.updatedAt)) !== localDayKey(new Date())),
      surfaceSettings.language,
      trayProvider || !preferences.hiddenProviderIds.length ? preferences.trayMode : 'icon',
    )
      .then((image) => {
        if (!cancelled) return window.astra?.updateMenuBarUsageTray(image);
      })
      .catch((cause: unknown) => console.warn('状态栏额度更新失败', cause));
    return () => {
      cancelled = true;
    };
  }, [trayProvider, hasLoaded, error, snapshot, surfaceSettings.language, preferences.trayMode, preferences.hiddenProviderIds.length]);
  // 顶部时间表示本次用量读取完成时间，供应源数据的新鲜度仍由卡片单独提示。
  const updatedAt = snapshot?.updatedAt;
  const snapshotStale = Boolean(error) || !hasLoaded || Boolean(snapshot && localDayKey(new Date(snapshot.updatedAt)) !== localDayKey(new Date()));
  const stale = Boolean(providers.some((provider) => provider.stale) || (snapshot && snapshotStale));
  const freshness = updatedAt ? formatUpdatedAt(updatedAt, surfaceSettings.language, stale ? text.stale : '') : loading ? text.loading : error ? text.failed : text.loading;
  // 只改变展示对象，账号数据只能来自对应账号自身的快照。
  const viewedWorkBuddyAccount = findViewedWorkBuddyAccount(workBuddy, preferences.allowAccountSwitch ? viewedWorkBuddyAccountId : null);
  const codexProfiles = codexUsageProfiles(codexAccounts?.profiles ?? []);
  const codexProfile = codexProfiles.find((entry) => preferences.allowAccountSwitch && entry.id === viewedCodexAccount) ?? codexProfiles.find((entry) => entry.id === codexAccounts?.activeProfileId) ?? null;
  const codexProfileId = codexProfile?.id;
  const codexScope = codexProfile?.accountScopeId;
  useEffect(() => {
    setCodexProfileUsage(null);
    if (!codexVisible || !preferences.showAccountDetails || !codexProfileId || !codexScope) return;
    let alive = true;
    void props.client.loadCodexProfileUsage(codexProfileId).then(
      (usage) => {
        if (alive) setCodexProfileUsage(usage);
      },
      () => {
        if (alive) setCodexProfileUsage(null);
      },
    );
    return () => {
      alive = false;
    };
  }, [props.client, codexProfileId, codexScope, codexAccounts, codexVisible, preferences.showAccountDetails]);
  const accountUsage = verifiedProfileUsage(codexProfile, codexProfileUsage);
  const codexCard =
    !codexVisible || !preferences.showAccountDetails ? null : codexProfile ? (
      <section className="menu-bar-usage-workbuddy-list" aria-label={surfaceSettings.language === 'zh-CN' ? '查看 Codex 账号用量' : 'View Codex account usage'}>
        <div className="menu-bar-usage-workbuddy-summary">
          {preferences.allowAccountSwitch && codexProfiles.length > 1 ? (
            <label className="menu-bar-usage-workbuddy-switch">
              <span>{text.accountUsage}</span>
              <span className="menu-bar-usage-workbuddy-switch-control">
                <select
                  aria-label={surfaceSettings.language === 'zh-CN' ? '查看 Codex 账号' : 'View Codex account'}
                  title={codexProfile.displayName}
                  value={codexProfile.id}
                  onChange={(event) => setViewedCodexAccount(event.currentTarget.value)}
                >
                  {codexProfiles.map((profile) => (
                    <option key={profile.id} value={profile.id}>
                      {profile.displayName}
                    </option>
                  ))}
                </select>
                <CaretDownIcon aria-hidden="true" />
              </span>
            </label>
          ) : (
            <div className="menu-bar-usage-workbuddy-single">
              <span>{text.accountUsage}</span>
              <strong>{codexProfile.displayName}</strong>
            </div>
          )}
          {accountUsage ? (
            <CodexMenuBarAccountMetrics usage={accountUsage} language={surfaceSettings.language} preferences={preferences} />
          ) : (
            <small className="menu-bar-usage-workbuddy-note">{surfaceSettings.language === 'zh-CN' ? '暂无此账号已确认的官方用量' : 'No verified official account usage'}</small>
          )}
        </div>
        <div className="menu-bar-usage-workbuddy-view-actions">
          <small className="menu-bar-usage-workbuddy-note">{text.accountViewHint}</small>
          <button type="button" className="menu-bar-usage-workbuddy-manage" onClick={() => void openAccountSettings()}>
            {text.manageAccounts} <ArrowRightIcon aria-hidden="true" />
          </button>
        </div>
      </section>
    ) : codexProfileError ? (
      <small className="menu-bar-usage-workbuddy-note">{surfaceSettings.language === 'zh-CN' ? '账号目录暂不可用' : 'Account directory unavailable'}</small>
    ) : null;
  const workBuddyCard =
    !workBuddyVisible || !preferences.showAccountDetails ? null : (
      <WorkBuddyMenuBarCredits
        preferences={preferences}
        snapshot={workBuddy}
        account={viewedWorkBuddyAccount}
        loading={workBuddyLoading}
        error={workBuddyError}
        checkingInId={workBuddyCheckingInId}
        language={surfaceSettings.language}
        onCheckIn={(accountId) => void checkInWorkBuddy(accountId)}
        onSelect={setViewedWorkBuddyAccountId}
        onManage={() => void openAccountSettings()}
      />
    );

  /** 浮窗按卡片和明细内容自适应高度，超出屏幕可用区域时由内容区滚动。 */
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || !window.astra?.setMenuBarUsageHeight) return;
    let frame: number | undefined;
    const scheduleMeasurement = () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        const measured = measureMenuBarUsageHeight(root);
        const height = preferences.popupHeight === 'auto' ? measured : Math.min(measured, Number(preferences.popupHeight));
        if (!height || height === reportedWindowHeight.current) return;
        reportedWindowHeight.current = height;
        void window.astra?.setMenuBarUsageHeight(height).catch((cause: unknown) => {
          if (reportedWindowHeight.current === height) reportedWindowHeight.current = 0;
          console.warn('状态栏浮窗高度更新失败', cause);
        });
      });
    };
    // 观察实际内容和固定区域，而不是只观察受窗口尺寸限制的滚动容器。
    const observer = new ResizeObserver(scheduleMeasurement);
    const surface = root.querySelector('.menu-bar-usage-surface');
    const content = root.querySelector('.menu-bar-usage-content');
    for (const child of Array.from(surface?.children ?? [])) {
      if (child !== content) observer.observe(child);
    }
    for (const child of Array.from(content?.children ?? [])) observer.observe(child);
    scheduleMeasurement();
    return () => {
      observer.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  });

  return (
    <main
      ref={rootRef}
      className="menu-bar-usage-root"
      data-appearance={surfaceSettings.appearance}
      data-native-popover={nativePopover}
      lang={surfaceSettings.language}
      aria-label={surfaceSettings.language === 'zh-CN' ? `${applicationName} 菜单栏用量浮窗` : `${applicationName} menu bar usage`}
    >
      <section className="menu-bar-usage-surface">
        <header className="menu-bar-usage-toolbar">
          <span className="menu-bar-usage-identity">
            <span className="menu-bar-usage-mark" aria-hidden="true" />
            <strong>{applicationName}</strong>
          </span>
          <div className="menu-bar-usage-provider-picker">
            <select
              className="menu-bar-usage-provider-select"
              aria-label={text.providers}
              value={(preferences.trayProvider === 'follow-popup' ? selectedProvider : preferences.trayProvider === 'auto' ? null : providers.find((provider) => provider.providerId === preferences.trayProvider))?.providerId ?? 'all'}
              disabled={providers.length === 0 || preferences.trayProvider !== 'follow-popup'}
              onChange={(event) => select(event.currentTarget.value)}
            >
              <option value="all">{text.automaticProvider}</option>
              {providers.map((provider) => (
                <option key={provider.providerId} value={provider.providerId}>
                  {providerDisplayName(provider)}
                </option>
              ))}
            </select>
            <CaretDownIcon aria-hidden="true" />
          </div>
          <span className="menu-bar-usage-refresh-status">
            <small className="menu-bar-usage-freshness" data-stale={stale && !loading ? 'true' : 'false'} aria-live="polite">
              {freshness}
            </small>
            <button className="menu-bar-usage-refresh" type="button" aria-label={loading ? text.loading : text.retry} title={loading ? text.loading : text.retry} aria-busy={loading} disabled={loading} onClick={() => void load('force')}>
              <RefreshIcon />
            </button>
          </span>
        </header>

        <div className="menu-bar-usage-status-stack">
          {navigationError ? (
            <div className="menu-bar-usage-notice" role="alert">
              <VisibleApplicationError error={navigationError} language={surfaceSettings.language === 'zh-CN' ? 'zh-CN' : 'en'} />
            </div>
          ) : null}
          {snapshot?.providerCoverage === 'codex-only-compatibility' ? (
            <div className="menu-bar-usage-notice" data-tone="warning" role="status">
              <span>{text.codexOnlyCompatibility}</span>
            </div>
          ) : null}
        </div>

        <div className="menu-bar-usage-content">
          {!snapshot && error ? <UsageLoadFailure error={error} language={surfaceSettings.language} loading={loading} onRetry={() => load('force')} /> : null}
          {snapshot || workBuddy?.accounts.length || codexProfile ? (
            <AllProviders
              providers={providers}
              snapshotUpdatedAt={snapshot?.updatedAt}
              snapshotStale={snapshotStale}
              workBuddyPanel={workBuddyCard}
              codexPanel={codexCard}
              preferences={preferences}
              hiddenSurfaces={availableProviders.length > providers.length || (Boolean(codexProfile) && !codexVisible) || (Boolean(workBuddy?.accounts.length) && !workBuddyVisible)}
              hasCodexAccounts={codexVisible && Boolean(codexProfile)}
              hasWorkBuddyAccounts={workBuddyVisible && Boolean(workBuddy?.accounts.length)}
              language={surfaceSettings.language}
              onOpen={(providerId) => void openUsage(providerId)}
            />
          ) : !error ? (
            <UsageSkeleton label={text.loading} />
          ) : null}
        </div>

        <footer className="menu-bar-usage-actions">
          <button type="button" onClick={() => void openDisplaySettings()} aria-label={surfaceSettings.language === 'zh-CN' ? '状态栏设置' : 'Menu bar settings'}>
            {surfaceSettings.language === 'zh-CN' ? '设置' : 'Settings'}
          </button>
          <button type="button" onClick={() => void window.astra?.showMainWindowFromMenuBarUsage?.()}>
            {text.showAstra}
          </button>
          <button className="menu-bar-usage-primary-action" type="button" onClick={() => void openUsage()}>
            {text.fullStatistics}
            <ArrowRightIcon aria-hidden="true" />
          </button>
        </footer>
      </section>
    </main>
  );
}

function UsageLoadFailure(props: { error: unknown; language: Language; loading: boolean; onRetry: () => Promise<void> }) {
  const text = copy[props.language];
  return (
    <div className="menu-bar-usage-load-failure" role="alert">
      <VisibleApplicationError error={props.error} language={props.language === 'zh-CN' ? 'zh-CN' : 'en'} />
      <button type="button" onClick={() => void props.onRetry()} disabled={props.loading}>
        {props.loading ? text.loading : text.retry}
      </button>
    </div>
  );
}

/** 大卡片保留所有用量信息：供应商、套餐、官方额度、余额和本机今日用量。 */
function AllProviders(props: {
  providers: UsageProviderSummary[];
  preferences: MenuBarUsagePreferences;
  hiddenSurfaces: boolean;
  snapshotUpdatedAt?: string;
  snapshotStale: boolean;
  workBuddyPanel: ReactNode;
  hasWorkBuddyAccounts: boolean;
  codexPanel: ReactNode;
  hasCodexAccounts: boolean;
  language: Language;
  onOpen: (providerId?: string) => void;
}) {
  const text = copy[props.language];
  if (props.providers.length === 0 && !props.hasWorkBuddyAccounts && !props.hasCodexAccounts) {
    return (
      <div className="menu-bar-usage-empty">
        <strong>{props.hiddenSurfaces ? (props.language === 'zh-CN' ? '没有启用的供应商' : 'No visible providers') : text.noProviders}</strong>
        <span>{props.hiddenSurfaces ? (props.language === 'zh-CN' ? '在状态栏设置中启用供应商。完整用量不受影响。' : 'Enable providers in Menu bar settings. Full usage is unchanged.') : text.noProvidersDetail}</span>
      </div>
    );
  }
  const now = new Date();
  const todayKey = localDayKey(now);
  const readAt = props.snapshotUpdatedAt ? new Date(props.snapshotUpdatedAt) : null;
  const currentDay = Boolean(readAt && Number.isFinite(readAt.getTime()) && localDayKey(readAt) === todayKey);
  const snapshotStale = props.snapshotStale || !currentDay;
  const nowSeconds = now.getTime() / 1_000;
  const accountProviderId = props.providers.find((provider) => provider.providerId === 'codebuddy')?.providerId ?? props.providers.find(isCodeBuddyProvider)?.providerId;
  return (
    <section className="menu-bar-usage-provider-list" aria-label={text.allProviders}>
      {props.preferences.showSummary && props.providers.length >= 2 ? (
        <AllProvidersSummary
          providers={props.providers}
          todayKey={todayKey}
          currentDay={currentDay}
          snapshotStale={snapshotStale}
          nowSeconds={nowSeconds}
          language={props.language}
          preferences={props.preferences}
          onOpen={() => props.onOpen()}
        />
      ) : null}
      {props.providers.map((provider) => {
        const fullName = providerDisplayName(provider);
        const quotaWindows = displayQuotaWindows(provider);
        const providerDetail = provider.deleted
          ? text.deleted
          : isCodeBuddyProvider(provider)
            ? provider.planType || (provider.kind === 'subscription' ? text.subscription : text.api)
            : provider.kind === 'subscription'
              ? [provider.planType || text.subscription, quotaWindows.length && provider.providerId !== 'codex' ? (props.language === 'zh-CN' ? `${quotaWindows.length} 项官方额度` : `${quotaWindows.length} quota windows`) : null]
                  .filter(Boolean)
                  .join(' · ')
              : text.api;
        const hasWorkBuddyPanel = provider.providerId === accountProviderId;
        const hasCodexPanel = provider.providerId === 'codex' && props.hasCodexAccounts;
        const hasAccountPanel = hasWorkBuddyPanel || hasCodexPanel;
        const balanceText = props.preferences.showBalance ? providerBalanceText(provider, props.language) : null;
        const liveWindows = quotaWindows.filter((window) => isLiveQuotaWindow(provider, window, nowSeconds, snapshotStale));
        const hasStaleQuota = snapshotStale || provider.stale || liveWindows.length < quotaWindows.length;
        const partialStale = hasStaleQuota && liveWindows.length > 0;
        const today = readProviderToday(provider, todayKey, currentDay);
        const status = hasStaleQuota
          ? { label: [partialStale ? text.partialStale : text.stale, provider.officialState === 'signed_out' ? text.signedOut : null].filter(Boolean).join(' · '), tone: 'stale' }
          : provider.officialState === 'signed_out'
            ? { label: text.signedOut, tone: 'warning' }
            : provider.officialState === 'unavailable'
              ? { label: text.quotaUnavailable, tone: 'warning' }
              : quotaWindows.length
                ? { label: text.quotaReady, tone: 'available' }
                : provider.officialState === 'available'
                  ? { label: text.quotaNoWindow, tone: 'neutral' }
                  : { label: text.localOnly, tone: 'neutral' };
        const source = quotaWindows.length
          ? partialStale
            ? text.partialOfficialLocal
            : hasStaleQuota
              ? text.staleOfficialLocal
              : text.officialLocal
          : balanceText
            ? text.balanceLocal
            : status.label === text.localOnly
              ? null
              : text.localRecords;
        const quotaDescription = provider.officialState === 'signed_out' ? text.signedOut : provider.officialState === 'unavailable' ? text.quotaUnavailable : provider.officialState === 'available' ? text.quotaNoWindow : text.noQuota;
        const sourceLabel = props.preferences.showSource ? [source, providerDetail].filter(Boolean).join(' · ') : '';
        const visibleWindows = props.preferences.showQuota ? quotaWindows : [];
        const showMeasures = props.preferences.showTodayTokens || props.preferences.showQuota || Boolean(balanceText);
        const sourceInQuotaColumn = props.preferences.showQuota && visibleWindows.length === 0 && !balanceText;
        return (
          <div className="menu-bar-usage-provider-group" key={provider.providerId} data-account-panel={hasAccountPanel}>
            <button className="menu-bar-usage-provider-open" data-status={status.tone} data-has-quota={visibleWindows.length > 0} type="button" onClick={() => props.onOpen(provider.providerId)}>
              <span className="menu-bar-usage-provider-heading">
                <span className="menu-bar-usage-provider-title model-provider-labelled">
                  <ModelProviderBadge sourceId={provider.sourceId} sourceName={fullName} />
                  <strong className="menu-bar-usage-provider-name">{fullName}</strong>
                </span>
                <span className="menu-bar-usage-provider-status" data-tone={status.tone}>
                  {status.label}
                </span>
                <Chevron />
              </span>
              {showMeasures ? (
                <span className="menu-bar-usage-provider-measures" data-hide-tokens={!props.preferences.showTodayTokens} data-hide-metrics={!props.preferences.showQuota && !balanceText}>
                  {props.preferences.showQuota || balanceText ? (
                    <span className="menu-bar-usage-provider-metrics" aria-label={hasAccountPanel ? text.currentConnectionQuota : undefined}>
                      {visibleWindows.length ? (
                        visibleWindows.map((window, index) => {
                          const percent = window.remainingPercent;
                          const live = isLiveQuotaWindow(provider, window, nowSeconds, snapshotStale);
                          const label = windowRemainingLabel(window, provider, props.language);
                          const compactLabel = windowRemainingLabel(window, provider, props.language, true);
                          const reset = props.preferences.showReset ? formatQuotaReset(window.resetsAt, props.language) : null;
                          return (
                            <span className="menu-bar-usage-provider-metric" data-live={live} key={`${window.limitId ?? 'default'}-${window.kind}-${index}`}>
                              <small>{compactLabel}</small>
                              <strong>{formatPercent(percent / 100, props.language)}</strong>
                              <span className="menu-bar-usage-progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
                                <i style={{ inlineSize: `${percent}%` }} />
                              </span>
                              {reset || !live ? (
                                <small className="menu-bar-usage-provider-reset" aria-label={`${!live ? text.stale : ''} ${reset ? `${text.reset} ${reset}` : ''}`}>
                                  {[reset, !live ? (props.language === 'zh-CN' ? '旧' : 'Stale') : null].filter(Boolean).join(' · ')}
                                </small>
                              ) : null}
                            </span>
                          );
                        })
                      ) : balanceText ? (
                        <span className="menu-bar-usage-provider-balance">
                          <small>{balanceText.label}</small>
                          <strong>{balanceText.value}</strong>
                        </span>
                      ) : (
                        <span className="menu-bar-usage-provider-quota-empty">
                          <span>{quotaDescription}</span>
                          {sourceLabel ? <small className="menu-bar-usage-provider-source">{sourceLabel}</small> : null}
                        </span>
                      )}
                    </span>
                  ) : null}
                  {props.preferences.showTodayTokens ? (
                    <span className="menu-bar-usage-provider-totals">
                      <span className="menu-bar-usage-provider-value">
                        <small aria-label={`${text.todayShort}${hasAccountPanel ? text.providerTotal : ''}`}>{text.todayCompact}</small>
                        <strong>{formatIncompleteTokens(today.value, today.complete, props.language)}</strong>
                        {hasAccountPanel ? <small className="menu-bar-usage-provider-reset">{text.providerTotal}</small> : null}
                      </span>
                    </span>
                  ) : null}
                </span>
              ) : null}
              {sourceInQuotaColumn || (!sourceLabel && !(visibleWindows.length > 0 && balanceText)) ? null : (
                <span className="menu-bar-usage-provider-source-line">
                  {sourceLabel ? (
                    <small className="menu-bar-usage-provider-source">
                      {hasCodexPanel ? (props.language === 'zh-CN' ? '当前连接 · ' : 'Current connection · ') : ''}
                      {sourceLabel}
                    </small>
                  ) : null}
                  {visibleWindows.length > 0 && balanceText ? (
                    <span className="menu-bar-usage-provider-balance menu-bar-usage-provider-balance-inline">
                      <small>{balanceText.label}</small>
                      <strong>{balanceText.value}</strong>
                    </span>
                  ) : null}
                </span>
              )}
            </button>
            {hasWorkBuddyPanel ? props.workBuddyPanel : null}
            {provider.providerId === 'codex' ? props.codexPanel : null}
          </div>
        );
      })}
      {!props.providers.some((provider) => provider.providerId === 'codex') && props.hasCodexAccounts ? (
        <div className="menu-bar-usage-provider-group" data-account-panel="true">
          <button className="menu-bar-usage-account-usage-link" type="button" onClick={() => props.onOpen('codex')}>
            Codex <Chevron />
          </button>
          {props.codexPanel}
        </div>
      ) : null}
      {!accountProviderId && props.hasWorkBuddyAccounts ? (
        <div className="menu-bar-usage-provider-group" data-account-panel="true">
          <button className="menu-bar-usage-account-usage-link" type="button" onClick={() => props.onOpen('codebuddy')}>
            {props.preferences.showBalance && props.preferences.showAccountDetails ? text.workBuddyCredits : 'WorkBuddy'} <Chevron />
          </button>
          {props.workBuddyPanel}
        </div>
      ) : null}
    </section>
  );
}

/** 后端按互斥供应商本机账本分组；这里只合计当前展示的供应商，不混入官方余额或账号历史。 */
function AllProvidersSummary(props: { providers: UsageProviderSummary[]; todayKey: string; currentDay: boolean; snapshotStale: boolean; nowSeconds: number; language: Language; preferences: MenuBarUsagePreferences; onOpen: () => void }) {
  const text = copy[props.language];
  const totals = props.providers.map((provider) => readProviderToday(provider, props.todayKey, props.currentDay));
  const known = totals.flatMap((total) => (total.value === null ? [] : [total.value]));
  const sum = known.reduce((value, total) => value + total, 0);
  const complete = totals.every((total) => total.complete);
  const liveWindows = props.providers.map((provider) => displayQuotaWindows(provider).filter((window) => isLiveQuotaWindow(provider, window, props.nowSeconds, props.snapshotStale)));
  const liveCount = liveWindows.filter((windows) => windows.length > 0).length;
  const remaining = liveWindows.flat().map((window) => window.remainingPercent);
  const lowest = remaining.length ? formatPercent(Math.min(...remaining) / 100, props.language) : null;
  const coverage =
    props.language === 'zh-CN' ? `${liveCount}/${props.providers.length} 家时间额度可用${lowest ? ` · 最低剩余 ${lowest}` : ''}` : `${liveCount}/${props.providers.length} with live windows${lowest ? ` · Lowest ${lowest}` : ''}`;
  return (
    <button className="menu-bar-usage-all-summary" type="button" onClick={props.onOpen}>
      <span className="menu-bar-usage-all-mark" aria-hidden="true">
        Σ
      </span>
      <span className="menu-bar-usage-all-label">
        <strong>{text.allSummary}</strong>
        {props.preferences.showQuota ? <small>{coverage}</small> : null}
      </span>
      {props.preferences.showTodayTokens ? (
        <span className="menu-bar-usage-provider-value">
          <small>{text.todayTotal}</small>
          <strong>{known.length ? formatIncompleteTokens(sum, complete, props.language) : '—'}</strong>
        </span>
      ) : null}
      <Chevron />
    </button>
  );
}

/** 选中的查看对象必须仍在当前快照中；缺省选择当前模型账号。 */
function findViewedWorkBuddyAccount(snapshot: WorkBuddyAccountSnapshot | null, selectedId: string | null): WorkBuddyAccountItem | null {
  const accounts = snapshot?.accounts ?? [];
  return accounts.find((account) => account.id === selectedId) ?? accounts.find((account) => account.source === 'codebuddy' && account.active) ?? accounts.find((account) => account.status === 'ready') ?? accounts[0] ?? null;
}

/** 单独展示所选登录档已确认的官方快照，不替换供应商总账或托盘的当前连接。 */
function CodexMenuBarAccountMetrics({ usage, language, preferences }: { usage: CodexProfileUsage; language: Language; preferences: MenuBarUsagePreferences }) {
  const zh = language === 'zh-CN';
  const { windows, credits, todayTokens } = profileUsageMetrics(usage);
  return (
    <div className="menu-bar-usage-codex-metrics">
      <div>
        {preferences.showQuota &&
          windows.map((window, index) => (
            <span key={index}>
              {windows.some((other) => other.limitId !== window.limitId) ? (window.limitName ?? window.limitId) + ' · ' : ''}
              {window.windowDurationMins === 300 ? '5h' : window.windowDurationMins === 10080 ? '7d' : window.windowDurationMins ? `${window.windowDurationMins}m` : zh ? '配额' : 'Limit'}{' '}
              <strong>{formatPercent(window.remainingPercent / 100, language)}</strong>
              {window.resetsAt && window.resetsAt <= Date.now() / 1000 ? (zh ? ' 旧' : ' stale') : ''}
            </span>
          ))}
        {preferences.showBalance &&
          (credits?.unlimited === true ? (
            <span>{zh ? '点数不限' : 'Unlimited credits'}</span>
          ) : credits?.balance != null ? (
            <span>
              {zh ? '点数' : 'Credits'} <strong>{credits.balance}</strong>
            </span>
          ) : null)}
        {preferences.showTodayTokens ? (
          <span>
            {zh ? '官方今日' : 'Official today'} <strong>{todayTokens === null ? '—' : formatTokens(todayTokens, language)}</strong>
          </span>
        ) : null}
      </div>
      <small>
        {zh ? '官方快照' : 'Official snapshot'} · {formatUpdatedAt(usage.updatedAt, language, Date.now() - Date.parse(usage.updatedAt) > 10 * 60_000 ? copy[language].stale : '')}
      </small>
    </div>
  );
}

/** 账号选择仅决定展示哪份积分/签到快照；签到是独立的显式按钮动作。 */
function WorkBuddyMenuBarCredits(props: {
  preferences: MenuBarUsagePreferences;
  snapshot: WorkBuddyAccountSnapshot | null;
  account: WorkBuddyAccountItem | null;
  loading: boolean;
  error: string | null;
  checkingInId: string | null;
  language: Language;
  onCheckIn: (accountId: string) => void;
  onSelect: (accountId: string) => void;
  onManage: () => void;
}) {
  const { language, account } = props;
  const text = copy[language];
  const zh = language === 'zh-CN';
  const accounts = props.snapshot?.accounts ?? [];
  const notice = props.error ?? (props.loading && accounts.length === 0 ? text.loading : props.snapshot ? workBuddySnapshotMessage(props.snapshot, language) : text.loading);
  const accountLabel = (entry: WorkBuddyAccountItem) => [entry.name, entry.source === 'workbuddy' ? text.desktopAccount : null].filter(Boolean).join(' · ');
  const ready = account?.status === 'ready' ? account : null;
  const checkIn = ready?.checkIn;
  const creditGroups = ready?.credits?.groups ?? [];
  const capacity = creditGroups.reduce((sum, group) => sum + Math.max(0, group.total), 0);
  const remaining = creditGroups.reduce((sum, group) => sum + Math.max(0, group.remain), 0);
  const remainingPercent = capacity > 0 ? Math.max(0, Math.min(100, (remaining / capacity) * 100)) : null;
  return (
    <section className="menu-bar-usage-workbuddy-list" aria-label={text.accountUsage}>
      {account ? (
        <>
          <div className="menu-bar-usage-workbuddy-summary">
            {props.preferences.allowAccountSwitch && accounts.length > 1 ? (
              <label className="menu-bar-usage-workbuddy-switch">
                <span>{text.accountUsage}</span>
                <span className="menu-bar-usage-workbuddy-switch-control">
                  <select aria-label={text.accountUsage} value={account.id} onChange={(event) => props.onSelect(event.currentTarget.value)}>
                    {accounts.map((entry) => (
                      <option key={entry.id} value={entry.id} aria-label={accountLabel(entry)}>
                        {accountLabel(entry)}
                      </option>
                    ))}
                  </select>
                  <CaretDownIcon aria-hidden="true" />
                </span>
              </label>
            ) : (
              <div className="menu-bar-usage-workbuddy-single">
                <span>{text.accountUsage}</span>
                <strong aria-label={accountLabel(account)}>{accountLabel(account)}</strong>
              </div>
            )}
            {props.preferences.showBalance ? (
              ready?.credits && Number.isFinite(ready.credits.total) ? (
                <div className="menu-bar-usage-workbuddy-credit">
                  <span>
                    {text.availableCredits} <strong>{formatCreditValue(ready.credits.total, language)}</strong>
                  </span>
                  {ready.credits.planName ? <small>{ready.credits.planName}</small> : null}
                  {remainingPercent !== null ? (
                    <span className="menu-bar-usage-progress" role="progressbar" aria-label={`${ready.name} ${text.availableCredits}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(remainingPercent)}>
                      <i style={{ inlineSize: `${remainingPercent}%` }} />
                    </span>
                  ) : null}
                </div>
              ) : (
                <small className="menu-bar-usage-workbuddy-note">{account.message ?? (account.status === 'signed_out' ? text.signedOut : text.workBuddyUnavailable)}</small>
              )
            ) : null}
          </div>
          {checkIn ? (
            <div className="menu-bar-usage-workbuddy-checkin">
              <small>
                {checkIn.todayCheckedIn ? text.workBuddyCheckedIn : text.workBuddyNotCheckedIn}
                {checkIn.todayCheckedIn && checkIn.todayCredit > 0 ? ` +${formatCreditValue(checkIn.todayCredit, language)}` : ''}
                {checkIn.streakDays > 0 ? (zh ? ` · 连续 ${checkIn.streakDays} 天` : ` · ${checkIn.streakDays} days`) : ''}
                {zh ? ` · 自动签到${checkIn.active ? (props.snapshot?.autoCheckin ? '已开启' : '未开启') : '不可用'}` : ` · Auto check-in ${props.snapshot?.autoCheckin && checkIn.active ? 'on' : 'off'}`}
              </small>
              {props.preferences.showCheckIn && !checkIn.todayCheckedIn && checkIn.active ? (
                <button type="button" className="menu-bar-usage-workbuddy-action" disabled={props.checkingInId !== null} aria-busy={props.checkingInId === account.id || undefined} onClick={() => props.onCheckIn(account.id)}>
                  {props.checkingInId === account.id ? text.checkingIn : `${text.checkIn}${checkIn.dailyCredit > 0 ? ` +${formatCreditValue(checkIn.dailyCredit, language)}` : ''}`}
                </button>
              ) : null}
            </div>
          ) : null}
          <div className="menu-bar-usage-workbuddy-view-actions">
            <small className="menu-bar-usage-workbuddy-note">{text.accountViewHint}</small>
            <button className="menu-bar-usage-workbuddy-manage" type="button" aria-label={text.manageAccountsTitle} onClick={props.onManage}>
              {text.manageAccounts} <ArrowRightIcon aria-hidden="true" />
            </button>
          </div>
        </>
      ) : (
        <div className="menu-bar-usage-workbuddy-view-actions">
          <small className="menu-bar-usage-workbuddy-note">{notice}</small>
          <button className="menu-bar-usage-workbuddy-manage" type="button" aria-label={text.manageAccountsTitle} onClick={props.onManage}>
            {text.manageAccounts} <ArrowRightIcon aria-hidden="true" />
          </button>
        </div>
      )}
      {props.error ? (
        <small className="menu-bar-usage-workbuddy-error" role="alert">
          {props.error}
        </small>
      ) : null}
      {props.loading && account ? <small className="menu-bar-usage-workbuddy-note">{text.loading}</small> : null}
    </section>
  );
}

function workBuddySnapshotMessage(snapshot: WorkBuddyAccountSnapshot, language: Language): string {
  const text = copy[language];
  if (snapshot.status === 'ready') return snapshot.accounts.map((account) => account.name).join(' · ') || text.noAccounts;
  if (snapshot.status === 'signed_out') return snapshot.message || text.workBuddySignedOut;
  if (snapshot.status === 'error') return snapshot.message || text.workBuddyUnavailable;
  if (snapshot.reason === 'workbuddy_not_installed') return text.workBuddyNotInstalled;
  return snapshot.message || text.workBuddyUnavailable;
}

function formatCreditValue(value: number, language: Language): string {
  return new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(Number.isFinite(value) ? Math.max(0, value) : 0);
}

function isCodeBuddyProvider(provider: UsageProviderSummary): boolean {
  return provider.providerId === 'codebuddy' || provider.sourceId === 'codebuddy';
}

function UsageSkeleton(props: { label: string }) {
  return (
    <div className="menu-bar-usage-skeleton" role="status" aria-label={props.label}>
      <span />
      <span />
      <span />
    </div>
  );
}

function Chevron() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="m6 3.5 4.5 4.5L6 12.5" />
    </svg>
  );
}

/** 双箭头留出清晰开口，小尺寸下仍可辨识刷新方向。 */
function RefreshIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M13.5 2v4h-4M2.5 14v-4h4M3.1 5.5a5.2 5.2 0 0 1 8.6-1.7L13.5 6M2.5 10l1.8 2.2a5.2 5.2 0 0 0 8.6-1.7" />
    </svg>
  );
}

function providerDisplayName(provider: UsageProviderSummary): string {
  if (!provider.deleted && isCodeBuddyProvider(provider)) return 'WorkBuddy';
  return provider.deleted ? provider.sourceId.trim() || provider.providerId : provider.name;
}

/** 当前账户余额只取账户快照中的可信数值；没有权威余额的连接不在列表里占位。 */
function providerBalanceText(provider: UsageProviderSummary, language: Language): { label: string; value: string } | null {
  const text = copy[language];
  if (provider.deleted) return null;
  // WorkBuddy 余额由同卡内独立账号区域展示。
  if (isCodeBuddyProvider(provider)) return null;
  if (provider.providerId === 'codex' && hasPositiveCodexCredits(provider.officialCreditBalance)) {
    return { label: text.remainingCredits, value: formatCodexCredits(provider.officialCreditBalance, language) };
  }
  const balanceUsd = provider.kiloAccount?.balanceUsd;
  if (balanceUsd !== null && balanceUsd !== undefined && Number.isFinite(balanceUsd)) {
    return { label: text.balance, value: new Intl.NumberFormat(language, { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(balanceUsd) };
  }
  return null;
}

/** 已选供应商的同名额度池省去重复名称，独立额度池仍保留名称。 */
function windowRemainingLabel(window: CodexOfficialRateWindow, provider: UsageProviderSummary, language: Language, compact = false): string {
  const name = window.limitName || window.limitId;
  const showName = name && ![provider.name, provider.providerId].some((value) => value.toLowerCase() === name.toLowerCase());
  const minutes = window.windowDurationMins;
  if (showName && compact && typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0) {
    const shortPeriod = minutes >= 1_440 ? `${minutes / 1_440}d` : minutes >= 60 ? `${minutes / 60}h` : `${minutes}m`;
    return `${name} · ${shortPeriod}`;
  }
  const period = !minutes
    ? window.kind === 'primary'
      ? language === 'zh-CN'
        ? '主要窗口'
        : 'Primary window'
      : language === 'zh-CN'
        ? '次要窗口'
        : 'Secondary window'
    : minutes >= 1_440
      ? language === 'zh-CN'
        ? `${minutes / 1_440} 日`
        : `${minutes / 1_440}d`
      : language === 'zh-CN'
        ? `${minutes / 60} 小时`
        : `${minutes / 60}h`;
  return `${showName ? `${name} · ` : ''}${period}${language === 'zh-CN' ? '剩余' : ' left'}`;
}

/** 后端今日账本按本地自然日切分；日期缺报与整轮写失败都表示已知下限。 */
function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function readProviderToday(provider: UsageProviderSummary, todayKey: string, currentDay: boolean): { value: number | null; complete: boolean } {
  if (!currentDay) return { value: null, complete: false };
  const total = provider.overviewRanges?.today;
  const value = total?.local.totalTokens;
  const known = typeof value === 'number' && Number.isFinite(value) && value >= 0;
  const complete = known && total?.complete === true && !provider.incompleteLocalDates?.includes(todayKey);
  return { value: known ? value : null, complete };
}

/** 仅显示范围合法的官方百分比；旧快照可能有可读数值，但不视为实时。 */
function displayQuotaWindows(provider: UsageProviderSummary): CodexOfficialRateWindow[] {
  if (provider.officialState !== 'available' && !(provider.stale && provider.officialState === 'unavailable')) return [];
  return menuBarRateLimitWindows(provider).filter((window) => Number.isFinite(window.remainingPercent) && window.remainingPercent >= 0 && window.remainingPercent <= 100);
}

function isLiveQuotaWindow(provider: UsageProviderSummary, window: CodexOfficialRateWindow, nowSeconds: number, snapshotStale: boolean): boolean {
  const reset = window.resetsAt;
  // 没有已知的重置时间，不推断窗口已过期，也不伪造日期。
  return (
    provider.officialState === 'available' &&
    !snapshotStale &&
    !provider.stale &&
    Number.isFinite(window.remainingPercent) &&
    window.remainingPercent >= 0 &&
    window.remainingPercent <= 100 &&
    !(typeof reset === 'number' && Number.isFinite(reset) && reset > 0 && reset <= nowSeconds)
  );
}

function formatQuotaReset(seconds: number | null, language: Language): string | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return null;
  const date = new Date(seconds * 1_000);
  if (!Number.isFinite(date.getTime())) return null;
  const today = new Date();
  const sameDay = date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate();
  return new Intl.DateTimeFormat(language, { ...(sameDay ? {} : { month: 'short', day: 'numeric' }), hour: '2-digit', minute: '2-digit' }).format(date);
}

function formatTokens(value: number, language: Language): string {
  return new Intl.NumberFormat(language, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
}

function formatIncompleteTokens(value: number | null, complete: boolean | undefined, language: Language): string {
  if (value === null || !Number.isFinite(value) || value < 0 || (value === 0 && complete !== true)) return '—';
  if (complete === true) return formatTokens(value, language);
  // 下限不能四舍五入向上；旧 Intl 不支持 roundingMode 时使用精确整数。
  const options = { notation: 'compact', maximumFractionDigits: 1, roundingMode: 'floor' } as const;
  const formatter = new Intl.NumberFormat(language, options);
  const lower = 'roundingMode' in formatter.resolvedOptions() ? formatter.format(value) : new Intl.NumberFormat(language, { maximumFractionDigits: 0 }).format(Math.floor(value));
  return `≥${lower}`;
}

function formatPercent(value: number | null, language: Language, unavailable = ''): string {
  return value === null ? unavailable : new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 1 }).format(Math.max(0, value));
}

/** 正常状态仅显示时间；读取失败时保留过期数据说明。 */
function formatUpdatedAt(value: string, language: Language, prefix: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return prefix || '—';
  const sameDay = localDayKey(date) === localDayKey(new Date());
  return `${prefix ? `${prefix} ` : ''}${new Intl.DateTimeFormat(language, { ...(sameDay ? {} : { month: 'short', day: 'numeric' }), hour: '2-digit', minute: '2-digit' }).format(date)}`;
}

/** 按实际内容高度计算浮窗尺寸；窗口变高后内容区仍可滚动兜底。 */
function measureMenuBarUsageHeight(root: HTMLElement): number {
  const surface = root.querySelector<HTMLElement>('.menu-bar-usage-surface');
  const content = root.querySelector<HTMLElement>('.menu-bar-usage-content');
  if (!surface || !content) return 0;
  const rootStyle = getComputedStyle(root);
  const paddingBlock = (parseFloat(rootStyle.paddingTop) || 0) + (parseFloat(rootStyle.paddingBottom) || 0);
  let chromeHeight = 0;
  for (const child of Array.from(surface.children)) {
    if (!(child instanceof HTMLElement) || child === content) continue;
    const rect = child.getBoundingClientRect();
    if (rect.height <= 0) continue;
    const style = getComputedStyle(child);
    chromeHeight += rect.height + (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0);
  }
  const contentStyle = getComputedStyle(content);
  const contentTop = content.getBoundingClientRect().top;
  let contentBottom = contentTop;
  for (const child of Array.from(content.children)) {
    if (!(child instanceof HTMLElement)) continue;
    const rect = child.getBoundingClientRect();
    if (rect.height <= 0) continue;
    const style = getComputedStyle(child);
    contentBottom = Math.max(contentBottom, rect.bottom + content.scrollTop + (parseFloat(style.marginBottom) || 0));
  }
  const contentHeight = Math.max(0, contentBottom - contentTop) + (parseFloat(contentStyle.paddingTop) || 0) + (parseFloat(contentStyle.paddingBottom) || 0);
  return Math.min(4096, Math.max(1, Math.ceil(paddingBlock + chromeHeight + contentHeight)));
}

function readStoredSnapshot(): UsageOverviewSnapshot | null {
  try {
    const value = JSON.parse(localStorage.getItem(snapshotStorageKey) ?? 'null') as UsageOverviewSnapshot | null;
    /** 缓存可能来自旧版结构；缺少当前渲染必需字段时等待实时读取，不能让菜单栏整页崩溃。 */
    const compatible = value?.providers.every((provider) => Array.isArray(provider.rateLimitWindows) && Boolean(provider.overviewRanges?.today?.local));
    return value && Array.isArray(value.providers) && compatible && typeof value.updatedAt === 'string' ? value : null;
  } catch {
    return null;
  }
}

function storeSnapshot(value: UsageOverviewSnapshot): void {
  try {
    localStorage.setItem(snapshotStorageKey, JSON.stringify(value));
  } catch {
    // 本地快照写入失败不影响当前窗口继续显示实时结果。
  }
}

function readStoredSelection(): string {
  try {
    return localStorage.getItem(selectionStorageKey)?.trim() || 'all';
  } catch {
    return 'all';
  }
}

function storeSelection(value: string): void {
  try {
    localStorage.setItem(selectionStorageKey, value);
  } catch {
    // 选择偏好不可写时，仅保留当前窗口内状态。
  }
}
