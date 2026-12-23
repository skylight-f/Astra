import { distributionAppName } from '../tooling/distribution.js';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRightIcon } from '@phosphor-icons/react/dist/csr/ArrowRight';
import { CaretDownIcon } from '@phosphor-icons/react/dist/csr/CaretDown';
import type { CodexOfficialRateWindow, UsageOverviewSnapshot, UsageProviderSummary } from '@astra/shared';
import type { WorkBuddyAccountItem, WorkBuddyAccountSnapshot } from '@astra/ai-runtime';
import { hasPositiveCodexCredits, formatCodexCredits } from '@astra/shared';
import type { AppShellSettings, DashboardClient } from '../apiClient.js';
import { VisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import { menuBarRateLimitWindows, renderClassicTray } from './menuBarClassicTray.js';
import { ModelProviderBadge } from '../modelProviderAppearance.js';
import './AstraMenuBarUsageWindow.css';

type Language = AppShellSettings['appLanguage'];
type Appearance = AppShellSettings['appearance'];
type UsageClient = Pick<DashboardClient, 'loadUsageOverview' | 'loadWorkBuddyAccount' | 'checkInWorkBuddy' | 'subscribeEvents'>;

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
    providers: '状态栏显示供应商',
    automaticProvider: '托盘：自动',
    accountUsage: '查看账号用量',
    noAccounts: '暂无可查看的账号',
    activeAccount: '当前模型账号',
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
    providers: 'Tray provider',
    automaticProvider: 'Tray: Auto',
    accountUsage: 'Account usage',
    noAccounts: 'No accounts to view',
    activeAccount: 'Active model account',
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

export function MenuBarUsageWindow(props: { client: UsageClient; language: Language; appearance: Appearance }) {
  const [surfaceSettings, setSurfaceSettings] = useState<{ language: Language; appearance: Appearance }>({ language: props.language, appearance: props.appearance });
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
  const [navigationError, setNavigationError] = useState<unknown>(null);
  const workBuddyRevision = useRef(0);
  const rootRef = useRef<HTMLElement>(null);
  const reportedWindowHeight = useRef(0);

  useEffect(() => window.astra?.onMenuBarUsageSettingsChanged?.(setSurfaceSettings), []);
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

  const load = useCallback(
    (refresh?: 'if-stale' | 'force') => {
      if (requestRef.current) return requestRef.current;
      const request = (async () => {
        setLoading(true);
        void loadWorkBuddy();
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
    [loadWorkBuddy, props.client],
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
      dirty = true;
      refresh = 'if-stale';
      schedule();
    };
    refreshWhenShown();
    const refreshTimer = nativePopover ? window.setInterval(refreshWhenShown, 60_000) : undefined;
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
  }, [load, props.client]);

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
  const providers = (snapshot?.providers ?? []).filter((provider) => !provider.deleted);
  const selectedProvider = providers.find((provider) => provider.providerId === selection) ?? null;
  const trayProvider = selectedProvider ?? snapshot?.providers.find((provider) => provider.providerId === 'codex') ?? snapshot?.providers[0] ?? null;
  useEffect(() => {
    if (!nativePopover || !window.astra?.updateMenuBarUsageTray) return;
    let cancelled = false;
    void renderClassicTray(trayProvider, !hasLoaded || Boolean(error), surfaceSettings.language)
      .then((image) => {
        if (!cancelled) return window.astra?.updateMenuBarUsageTray(image);
      })
      .catch((cause: unknown) => console.warn('状态栏额度更新失败', cause));
    return () => {
      cancelled = true;
    };
  }, [trayProvider, hasLoaded, error, surfaceSettings.language]);
  // 顶部时间表示本次用量读取完成时间，供应源数据的新鲜度仍由卡片单独提示。
  const updatedAt = snapshot?.updatedAt;
  const stale = Boolean(providers.some((provider) => provider.stale) || error);
  const freshness = updatedAt ? formatUpdatedAt(updatedAt, surfaceSettings.language, stale ? text.stale : '') : loading ? text.loading : error ? text.failed : text.loading;
  // 只改变展示对象，账号数据只能来自对应账号自身的快照。
  const viewedWorkBuddyAccount = findViewedWorkBuddyAccount(workBuddy, viewedWorkBuddyAccountId);
  const workBuddyCard = (
    <WorkBuddyMenuBarCredits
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
        const height = measureMenuBarUsageHeight(root);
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
            <strong title={applicationName}>{applicationName}</strong>
          </span>
          <div className="menu-bar-usage-provider-picker">
            <select
              className="menu-bar-usage-provider-select"
              aria-label={text.providers}
              title={`${text.providers}：${selectedProvider ? providerDisplayName(selectedProvider) : text.automaticProvider}`}
              value={selectedProvider?.providerId ?? 'all'}
              disabled={providers.length === 0}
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
            <small className="menu-bar-usage-freshness" data-stale={stale && !loading ? 'true' : 'false'} aria-live="polite" title={freshness}>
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
          {snapshot || workBuddy?.accounts.length ? (
            <AllProviders providers={providers} workBuddyPanel={workBuddyCard} hasWorkBuddyAccounts={Boolean(workBuddy?.accounts.length)} language={surfaceSettings.language} onOpen={(providerId) => void openUsage(providerId)} />
          ) : !error ? (
            <UsageSkeleton label={text.loading} />
          ) : null}
        </div>

        <footer className="menu-bar-usage-actions">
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
function AllProviders(props: { providers: UsageProviderSummary[]; workBuddyPanel: ReactNode; hasWorkBuddyAccounts: boolean; language: Language; onOpen: (providerId: string) => void }) {
  const text = copy[props.language];
  if (props.providers.length === 0 && !props.hasWorkBuddyAccounts) {
    return (
      <div className="menu-bar-usage-empty">
        <strong>{text.noProviders}</strong>
        <span>{text.noProvidersDetail}</span>
      </div>
    );
  }
  const accountProviderId = props.providers.find((provider) => provider.providerId === 'codebuddy')?.providerId ?? props.providers.find(isCodeBuddyProvider)?.providerId;
  return (
    <section className="menu-bar-usage-provider-list" aria-label={text.allProviders}>
      {props.providers.map((provider) => {
        const fullName = providerDisplayName(provider);
        const windows = menuBarRateLimitWindows(provider);
        const providerDetail = provider.deleted
          ? text.deleted
          : isCodeBuddyProvider(provider)
            ? provider.planType || (provider.kind === 'subscription' ? text.subscription : text.api)
            : provider.kind === 'subscription'
              ? [provider.planType || text.subscription, windows.length && provider.providerId !== 'codex' ? (props.language === 'zh-CN' ? `${windows.length} 项官方额度` : `${windows.length} quota windows`) : null]
                  .filter(Boolean)
                  .join(' · ')
              : text.api;
        const hasAccountPanel = provider.providerId === accountProviderId;
        const balanceText = providerBalanceText(provider, props.language);
        const quotaWindows = provider.officialState === 'available' ? windows.filter((window) => Number.isFinite(window.remainingPercent)) : [];
        const status = [
          provider.stale ? text.stale : null,
          provider.officialState === 'signed_out' ? text.signedOut : provider.officialState && provider.officialState !== 'available' && provider.officialState !== 'unsupported' ? text.noQuota : null,
        ]
          .filter(Boolean)
          .join(' · ');
        return (
          <div className="menu-bar-usage-provider-group" key={provider.providerId} data-account-panel={hasAccountPanel}>
            <button className="menu-bar-usage-provider-open" data-has-quota={quotaWindows.length > 0} type="button" title={fullName} onClick={() => props.onOpen(provider.providerId)}>
              <span className="menu-bar-usage-provider-heading">
                <span className="menu-bar-usage-provider-heading-main">
                  <span className="menu-bar-usage-provider-title model-provider-labelled">
                    <ModelProviderBadge sourceId={provider.sourceId} sourceName={fullName} />
                    <span className="menu-bar-usage-provider-identity">
                      <strong className="menu-bar-usage-provider-name">{fullName}</strong>
                      {providerDetail ? <small className="menu-bar-usage-provider-plan">{providerDetail}</small> : null}
                    </span>
                  </span>
                  <span className="menu-bar-usage-provider-totals">
                    <span className="menu-bar-usage-provider-value">
                      <small title={`${text.todayShort}${hasAccountPanel ? text.providerTotal : ''}`}>
                        {text.todayCompact}
                        {hasAccountPanel ? text.providerTotal : null}
                      </small>
                      <strong>{formatIncompleteTokens(provider.overviewRanges.today.local.totalTokens, provider.overviewRanges.today.complete, props.language)}</strong>
                    </span>
                    {balanceText ? (
                      <span className="menu-bar-usage-provider-balance">
                        <small>{balanceText.label}</small>
                        <strong>{balanceText.value}</strong>
                      </span>
                    ) : null}
                  </span>
                </span>
                <Chevron />
              </span>
              {status ? <small className="menu-bar-usage-provider-status">{status}</small> : null}
              {quotaWindows.length ? (
                <span className="menu-bar-usage-provider-metrics" title={hasAccountPanel ? text.currentConnectionQuota : undefined}>
                  {quotaWindows.map((window, index) => {
                    const percent = Math.max(0, Math.min(100, window.remainingPercent));
                    const label = windowRemainingLabel(window, provider, props.language);
                    return (
                      <span className="menu-bar-usage-provider-metric" key={`${window.limitId ?? 'default'}-${window.kind}-${index}`}>
                        <small>{label}</small>
                        <strong>{formatPercent(percent / 100, props.language)}</strong>
                        <span className="menu-bar-usage-progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
                          <i style={{ inlineSize: `${percent}%` }} />
                        </span>
                      </span>
                    );
                  })}
                </span>
              ) : null}
            </button>
            {hasAccountPanel ? props.workBuddyPanel : null}
          </div>
        );
      })}
      {!accountProviderId && props.hasWorkBuddyAccounts ? (
        <div className="menu-bar-usage-provider-group" data-account-panel="true">
          <button className="menu-bar-usage-account-usage-link" type="button" onClick={() => props.onOpen('codebuddy')}>
            {text.workBuddyCredits} <Chevron />
          </button>
          {props.workBuddyPanel}
        </div>
      ) : null}
    </section>
  );
}

/** 选中的查看对象必须仍在当前快照中；缺省选择当前模型账号。 */
function findViewedWorkBuddyAccount(snapshot: WorkBuddyAccountSnapshot | null, selectedId: string | null): WorkBuddyAccountItem | null {
  const accounts = snapshot?.accounts ?? [];
  return accounts.find((account) => account.id === selectedId) ?? accounts.find((account) => account.source === 'codebuddy' && account.active) ?? accounts.find((account) => account.status === 'ready') ?? accounts[0] ?? null;
}

/** 账号选择仅决定展示哪份积分/签到快照；签到是独立的显式按钮动作。 */
function WorkBuddyMenuBarCredits(props: {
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
  const accountLabel = (entry: WorkBuddyAccountItem) => [entry.name, entry.source === 'codebuddy' && entry.active ? text.activeAccount : entry.source === 'workbuddy' ? text.desktopAccount : null].filter(Boolean).join(' · ');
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
            {accounts.length > 1 ? (
              <label className="menu-bar-usage-workbuddy-switch">
                <span>{text.accountUsage}</span>
                <span className="menu-bar-usage-workbuddy-switch-control">
                  <select aria-label={text.accountUsage} title={accountLabel(account)} value={account.id} onChange={(event) => props.onSelect(event.currentTarget.value)}>
                    {accounts.map((entry) => (
                      <option key={entry.id} value={entry.id}>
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
                <strong>{accountLabel(account)}</strong>
              </div>
            )}
            {ready?.credits && Number.isFinite(ready.credits.total) ? (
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
            )}
          </div>
          {checkIn ? (
            <div className="menu-bar-usage-workbuddy-checkin">
              <small>
                {checkIn.todayCheckedIn ? text.workBuddyCheckedIn : text.workBuddyNotCheckedIn}
                {checkIn.todayCheckedIn && checkIn.todayCredit > 0 ? ` +${formatCreditValue(checkIn.todayCredit, language)}` : ''}
                {checkIn.streakDays > 0 ? (zh ? ` · 连续 ${checkIn.streakDays} 天` : ` · ${checkIn.streakDays} days`) : ''}
                {zh ? ` · 自动签到${checkIn.active ? (props.snapshot?.autoCheckin ? '已开启' : '未开启') : '不可用'}` : ` · Auto check-in ${props.snapshot?.autoCheckin && checkIn.active ? 'on' : 'off'}`}
              </small>
              {!checkIn.todayCheckedIn && checkIn.active ? (
                <button type="button" className="menu-bar-usage-workbuddy-action" disabled={props.checkingInId !== null} aria-busy={props.checkingInId === account.id || undefined} onClick={() => props.onCheckIn(account.id)}>
                  {props.checkingInId === account.id ? text.checkingIn : `${text.checkIn}${checkIn.dailyCredit > 0 ? ` +${formatCreditValue(checkIn.dailyCredit, language)}` : ''}`}
                </button>
              ) : null}
            </div>
          ) : null}
          <div className="menu-bar-usage-workbuddy-view-actions">
            <small className="menu-bar-usage-workbuddy-note">{text.accountViewHint}</small>
            <button className="menu-bar-usage-workbuddy-manage" type="button" title={text.manageAccountsTitle} onClick={props.onManage}>
              {text.manageAccounts} <ArrowRightIcon aria-hidden="true" />
            </button>
          </div>
        </>
      ) : (
        <div className="menu-bar-usage-workbuddy-view-actions">
          <small className="menu-bar-usage-workbuddy-note">{notice}</small>
          <button className="menu-bar-usage-workbuddy-manage" type="button" title={text.manageAccountsTitle} onClick={props.onManage}>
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
function windowRemainingLabel(window: CodexOfficialRateWindow, provider: UsageProviderSummary, language: Language): string {
  const name = window.limitName || window.limitId;
  const showName = name && ![provider.name, provider.providerId].some((value) => value.toLowerCase() === name.toLowerCase());
  const minutes = window.windowDurationMins;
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
        ? `${minutes / 1_440} 日额度`
        : `${minutes / 1_440}-day quota`
      : language === 'zh-CN'
        ? `${minutes / 60} 小时额度`
        : `${minutes / 60}-hour quota`;
  return `${showName ? `${name} · ` : ''}${period}${language === 'zh-CN' ? '剩余' : ' remaining'}`;
}

function formatTokens(value: number, language: Language): string {
  return new Intl.NumberFormat(language, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
}

function formatIncompleteTokens(value: number, complete: boolean | undefined, language: Language): string {
  const formatted = formatTokens(value, language);
  return complete === true ? formatted : `≥${formatted}`;
}

function formatPercent(value: number | null, language: Language, unavailable = ''): string {
  return value === null ? unavailable : new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 1 }).format(Math.max(0, value));
}

/** 正常状态仅显示时间；读取失败时保留过期数据说明。 */
function formatUpdatedAt(value: string, language: Language, prefix: string): string {
  return `${prefix ? `${prefix} ` : ''}${new Intl.DateTimeFormat(language, { hour: '2-digit', minute: '2-digit' }).format(new Date(value))}`;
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
