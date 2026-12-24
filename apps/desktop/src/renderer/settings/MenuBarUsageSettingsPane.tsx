import { useEffect, useRef, useState } from 'react';
import { defaultMenuBarUsagePreferences, normalizeMenuBarUsagePreferences, type MenuBarUsagePreferences, type UsageProviderSummary } from '@astra/shared';
import type { AppShellSettings, DashboardClient } from '../apiClient.js';
import { NativeControlRow, NativeSettingsPane } from '../features/workspace/workspaceSupport.js';
import { AstraSelect } from '../AstraSelect.js';
import { Button } from '../ui/Button.js';
import { SettingsSaveStatus } from './useSettingsAutosave.js';

type Client = Pick<DashboardClient, 'loadUsageOverview' | 'settings'>;
type BooleanPreference = 'showSummary' | 'showTodayTokens' | 'showQuota' | 'showBalance' | 'showSource' | 'showReset' | 'showAccountDetails' | 'allowAccountSwitch' | 'showCheckIn';

/** 只写本页面所属的偏好，确定保存成功后由 Main 重新读取 Core 并刷新托盘。 */
export function MenuBarUsageSettingsPane({ value, client, onChange }: { value: AppShellSettings; client: Client | null; onChange: (update: (current: AppShellSettings) => AppShellSettings) => unknown }) {
  const zh = value.appLanguage === 'zh-CN';
  const t = (z: string, e: string) => (zh ? z : e);
  const [preferences, setPreferences] = useState(() => normalizeMenuBarUsagePreferences(value.menuBarUsagePreferences));
  const [providers, setProviders] = useState<UsageProviderSummary[]>([]);
  const [ready, setReady] = useState(false);
  const [loadingProviders, setLoadingProviders] = useState(true);
  const [directoryError, setDirectoryError] = useState(false);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState<Partial<MenuBarUsagePreferences> | null>(null);
  const [reload, setReload] = useState(0);
  const active = useRef(false);

  useEffect(() => {
    let alive = true;
    setReady(false);
    setLoadingProviders(true);
    setDirectoryError(false);
    setMessage('');
    if (!client) {
      setLoadingProviders(false);
      setMessage(t('本机设置服务暂不可用。', 'Local settings service is unavailable.'));
      return;
    }
    void client.settings.loadAppShellSettings().then(
      (saved) => {
        if (!alive) return;
        setPreferences(normalizeMenuBarUsagePreferences(saved.menuBarUsagePreferences));
        setReady(true);
      },
      () => {
        if (alive) setMessage(t('无法读取已保存的状态栏设置，请重试。', 'Could not read saved menu bar settings. Retry.'));
      },
    );
    // 不强制刷新官方用量、不加载或切换账户；只读取已有用量提供的目录。
    void client.loadUsageOverview().then(
      (snapshot) => {
        if (!alive) return;
        setProviders(snapshot.providers.filter((provider) => !provider.deleted));
        setLoadingProviders(false);
      },
      () => {
        if (alive) {
          setDirectoryError(true);
          setLoadingProviders(false);
        }
      },
    );
    return () => {
      alive = false;
    };
  }, [client, reload, zh]);

  async function save(patch: Partial<MenuBarUsagePreferences>): Promise<void> {
    if (!ready || !client || active.current) return;
    active.current = true;
    setStatus('saving');
    setMessage('');
    setPending(patch);
    try {
      const saved = await client.settings.saveAppShellSettings({ menuBarUsagePreferences: patch });
      const next = normalizeMenuBarUsagePreferences(saved.menuBarUsagePreferences);
      setPreferences(next);
      onChange((current) => ({ ...current, menuBarUsagePreferences: next }));
      setPending(null);
      try {
        if (window.astra?.notifyMenuBarUsagePreferencesChanged) await window.astra.notifyMenuBarUsagePreferencesChanged();
        setStatus('saved');
      } catch {
        setStatus('failed');
        setMessage(t('已保存，但尚未确认浮窗刷新。可重试同步，或重新打开应用。', 'Saved, but the popover refresh was not confirmed. Retry sync or reopen the app.'));
      }
    } catch {
      setStatus('failed');
      setMessage(t('保存未确认，保留原显示设置。可以重试。', 'Save was not confirmed. The previous display settings remain; retry.'));
    } finally {
      active.current = false;
    }
  }

  async function retry(): Promise<void> {
    if (pending) return save(pending);
    if (!ready) {
      setReload((revision) => revision + 1);
      return;
    }
    if (!window.astra?.notifyMenuBarUsagePreferencesChanged || active.current) return;
    active.current = true;
    setStatus('saving');
    try {
      await window.astra.notifyMenuBarUsagePreferencesChanged();
      setStatus('saved');
      setMessage('');
    } catch {
      setStatus('failed');
      setMessage(t('尚未确认浮窗刷新，请重试。', 'Popover refresh was not confirmed. Retry.'));
    } finally {
      active.current = false;
    }
  }

  const catalog = new Map(providers.map((provider) => [provider.providerId, { label: provider.providerId === 'codebuddy' || provider.sourceId === 'codebuddy' ? 'WorkBuddy' : provider.name, known: true }]));
  // 这两个供应商允许仅有账号时展示卡片，不能依赖已有 Token 账本才提供可见性开关。
  if (!catalog.has('codex')) catalog.set('codex', { label: 'Codex', known: false });
  if (!catalog.has('codebuddy')) catalog.set('codebuddy', { label: 'WorkBuddy', known: false });
  for (const id of preferences.hiddenProviderIds) if (!catalog.has(id)) catalog.set(id, { label: id, known: false });
  const disabled = !ready || status === 'saving';
  const toggle = (title: string, checked: boolean, onToggle: (enabled: boolean) => void, description?: string, unavailable = false) => (
    <NativeControlRow title={title} description={description}>
      <label className="settings-switch-state">
        <input className="native-switch-input" type="checkbox" aria-label={title} checked={checked} disabled={disabled || unavailable} onChange={(event) => onToggle(event.currentTarget.checked)} />
        <span className="native-switch-track" aria-hidden="true" />
      </label>
    </NativeControlRow>
  );
  const metric = (key: BooleanPreference, title: string, description?: string, unavailable = false) => toggle(title, preferences[key], (enabled) => void save({ [key]: enabled }), description, unavailable);
  const choice = (title: string, current: string, options: { value: string; label: string; disabled?: boolean }[], update: (selected: string) => void, description?: string) => (
    <NativeControlRow title={title} description={description}>
      <AstraSelect size="regular" ariaLabel={title} value={current} options={options} disabled={disabled} onChange={update} />
    </NativeControlRow>
  );
  const trayProviders = [
    { value: 'follow-popup', label: t('沿用浮窗选择', 'Follow popover selection') },
    { value: 'auto', label: t('自动', 'Automatic') },
    ...[...catalog].map(([id, entry]) => ({ value: id, label: entry.label, disabled: preferences.hiddenProviderIds.includes(id) })),
  ];
  if (!trayProviders.some((option) => option.value === preferences.trayProvider)) trayProviders.push({ value: preferences.trayProvider, label: preferences.trayProvider + t('（暂不可用）', ' (Unavailable)'), disabled: true });

  return (
    <section className="settings-product-pane menu-bar-settings-pane" aria-label={t('状态栏', 'Menu bar')}>
      <header className="settings-page-heading">
        <span>
          <h2 className="settings-page-title">{t('状态栏', 'Menu bar')}</h2>
          <p>{t('配置状态栏与用量浮窗。不会更改模型登录、实际用量统计或用量详情。', 'Configure the menu bar and usage popover without changing sign-ins or usage records.')}</p>
        </span>
        <div className="settings-heading-actions">
          <SettingsSaveStatus status={status} language={value.appLanguage} />
          {status === 'failed' || !ready ? (
            <Button size="compact" onClick={() => void retry()}>
              {t('重试', 'Retry')}
            </Button>
          ) : null}
          <Button size="compact" disabled={disabled} onClick={() => void save({ ...defaultMenuBarUsagePreferences, hiddenProviderIds: [] })}>
            {t('恢复默认', 'Restore defaults')}
          </Button>
        </div>
      </header>
      {message ? <p role="status">{message}</p> : null}
      <section className="settings-product-section">
        <h3>{t('展示供应商', 'Visible providers')}</h3>
        <NativeSettingsPane label={t('展示供应商', 'Visible providers')}>
          {[...catalog].map(([id, item]) => (
            <div key={id}>
              {toggle(
                item.label,
                !preferences.hiddenProviderIds.includes(id),
                (enabled) => void save({ hiddenProviderIds: enabled ? preferences.hiddenProviderIds.filter((old) => old !== id) : [...preferences.hiddenProviderIds, id] }),
                item.known ? undefined : t('尚无当前用量，保存展示偏好。', 'No current usage; keep the display preference.'),
              )}
            </div>
          ))}
        </NativeSettingsPane>
        <p>
          {loadingProviders
            ? t('正在读取供应商目录…', 'Loading providers…')
            : directoryError
              ? t('供应商目录暂不可用，已有设置保留。', 'Provider directory is unavailable; saved preferences are retained.')
              : t('新供应商默认显示。关闭只隐藏状态栏内容；供应商卡片依旧保持原顺序。', 'New providers are visible by default. Hiding affects the menu bar only and preserves card order.')}
        </p>
      </section>
      <section className="settings-product-section">
        <h3>{t('浮窗内容', 'Popover content')}</h3>
        <NativeSettingsPane label={t('浮窗内容', 'Popover content')}>
          {metric('showSummary', t('供应商汇总', 'Provider summary'))}
          {metric('showTodayTokens', t('今日 Token', 'Tokens today'))}
          {metric('showQuota', t('官方额度', 'Official quotas'))}
          {metric('showBalance', t('余额及积分', 'Balances and credits'))}
          {metric('showSource', t('套餐与数据来源', 'Plan and data source'))}
          {metric('showReset', t('额度重置时间', 'Quota reset time'), undefined, !preferences.showQuota)}
          {metric('showAccountDetails', t('账号用量详情', 'Account usage details'), t('Codex 与 WorkBuddy 的账号专属用量，供应商汇总始终独立。', 'Account-scoped Codex and WorkBuddy usage; provider totals remain separate.'))}
          {metric('allowAccountSwitch', t('快捷切换查看账号', 'Quick account view switching'), t('只切换显示对象，不改变正在使用的模型登录。', 'View only; model sign-ins are unchanged.'), !preferences.showAccountDetails)}
          {metric('showCheckIn', t('WorkBuddy 签到按钮', 'WorkBuddy check-in button'), t('关闭不改变已有签到和自动签到设置。', 'Hiding does not change check-in or auto check-in settings.'), !preferences.showAccountDetails)}
        </NativeSettingsPane>
      </section>
      <section className="settings-product-section">
        <h3>{t('原生状态栏与刷新', 'Native menu bar and refresh')}</h3>
        <NativeSettingsPane label={t('原生状态栏与刷新', 'Native menu bar and refresh')}>
          {choice(
            t('状态栏指标（macOS）', 'Menu bar indicator (macOS)'),
            preferences.trayMode,
            [
              { value: 'classic', label: t('经典（原样式）', 'Classic (original)') },
              { value: 'quota', label: t('官方额度圆环', 'Official quota rings') },
              { value: 'tokens', label: t('今日本机 Token', 'Local tokens today') },
              { value: 'icon', label: t('仅图标', 'Icon only') },
            ],
            (trayMode) => void save({ trayMode: trayMode as MenuBarUsagePreferences['trayMode'] }),
          )}
          {choice(
            t('托盘显示供应商', 'Tray provider'),
            preferences.trayProvider,
            trayProviders,
            (trayProvider) => void save({ trayProvider }),
            t('不可用或已隐藏时回到可见供应商；仅图标模式不显示用量。', 'Unavailable or hidden providers fall back to visible providers; icon-only shows no metrics.'),
          )}
          {choice(
            t('后台刷新间隔（macOS）', 'Background refresh interval (macOS)'),
            String(preferences.refreshSeconds),
            [30, 60, 120, 300].map((s) => ({ value: String(s), label: s < 60 ? t(s + ' 秒', s + ' seconds') : t(s / 60 + ' 分钟', s / 60 + ' minutes') })),
            (seconds) => void save({ refreshSeconds: Number(seconds) as MenuBarUsagePreferences['refreshSeconds'] }),
            t('窗口显示和手动刷新仍可触发读取。', 'Opening the popover and manual refresh still trigger reads.'),
          )}
          {choice(
            t('浮窗最大高度', 'Maximum popover height'),
            preferences.popupHeight,
            [
              { value: 'auto', label: t('自适应（原样式）', 'Adaptive (original)') },
              { value: '630', label: t('630 pt · 紧凑', '630 pt · Compact') },
              { value: '900', label: t('900 pt · 宽松', '900 pt · Tall') },
            ],
            (height) => void save({ popupHeight: height as MenuBarUsagePreferences['popupHeight'] }),
            t('始终受屏幕可用空间限制；超过高度的内容可以滚动。', 'Always constrained by available screen space; overflow remains scrollable.'),
          )}
        </NativeSettingsPane>
      </section>
    </section>
  );
}
