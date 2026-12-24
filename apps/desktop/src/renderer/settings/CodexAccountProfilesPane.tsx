import { useEffect, useRef, useState } from 'react';
import { openExternalHttpsUrlInMain } from '../appShellBridge.js';
import { codexCapabilitiesChangedEvent, type CodexAccountProfile, type CodexAccountProfiles, type CodexApiClient, type CodexProfileUsage } from '../features/codex/codexApiClient.js';
import type { CodexChatGptLogin } from '../session/sessionTypes.js';
import { Button } from '../ui/Button.js';
import { AstraApiError } from '../transport/localApiTransport.js';
import { VisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import { profileUsageMetrics, verifiedProfileUsage } from './codexProfileUsage.js';
import './codexAccountProfiles.css';

export type CodexProfileClient = Pick<
  CodexApiClient,
  | 'loadCodexAccountProfiles'
  | 'createCodexAccountProfile'
  | 'renameCodexAccountProfile'
  | 'removeCodexAccountProfile'
  | 'activateCodexAccountProfile'
  | 'startCodexProfileLogin'
  | 'loadCodexProfileLoginStatus'
  | 'completeCodexProfileLogin'
  | 'cancelCodexProfileLogin'
  | 'logoutCodexAccountProfile'
  | 'loadCodexProfileUsage'
  | 'refreshCodexProfileUsage'
>;

type Login = { profileId: string; login: Pick<CodexChatGptLogin, 'generationId' | 'loginId'> };
type Edit = { id?: string; label: string };

function accountState(profile: CodexAccountProfile, zh: boolean) {
  switch (profile.status) {
    case 'ready':
      return zh ? '已授权' : 'Authorized';
    case 'signed_out':
      return zh ? '未登录' : 'Signed out';
    case 'signing_in':
      return zh ? '等待官方授权' : 'Awaiting authorization';
    case 'unavailable':
      return zh ? '暂不可用' : 'Unavailable';
    default:
      return zh ? '待验证' : 'Unverified';
  }
}

/** 登录档管理只处理明确操作；读取目录与用量不激活、不启动登录、不自动换账号。 */
export function CodexAccountProfilesPane({
  client,
  zh,
  disabled,
  onConnectionChanged,
  onInitialLogin,
  onAvailability,
}: {
  client: CodexProfileClient | null;
  zh: boolean;
  disabled: boolean;
  onConnectionChanged: () => void;
  onInitialLogin: () => void;
  onAvailability: (supported: boolean) => void;
}) {
  const [unsupported, setUnsupported] = useState(false);
  const [catalog, setCatalog] = useState<CodexAccountProfiles | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [login, setLogin] = useState<Login | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [view, setView] = useState<string | null>(null);
  const [usage, setUsage] = useState<CodexProfileUsage | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const lock = useRef(false);
  const revision = useRef(0);
  const loginRef = useRef<Login | null>(null);
  const mounted = useRef(true);
  const connectionChanged = useRef(onConnectionChanged);
  connectionChanged.current = onConnectionChanged;
  const availability = useRef(onAvailability);
  availability.current = onAvailability;
  const confirmedProfileSupport = useRef(false);

  useEffect(() => {
    mounted.current = true;
    if (!client) return;
    if (typeof client.loadCodexAccountProfiles !== 'function') {
      setUnsupported(true);
      availability.current(false);
      return;
    }
    const reload = () => {
      if (lock.current) return;
      const at = ++revision.current;
      void client.loadCodexAccountProfiles().then(
        (value) => {
          if (mounted.current && revision.current === at) {
            confirmedProfileSupport.current = true;
            setUnsupported(false);
            availability.current(true);
            setCatalog(value);
            setError(null);
          }
        },
        (cause: unknown) => {
          if (mounted.current && revision.current === at) {
            if (!confirmedProfileSupport.current && cause instanceof AstraApiError && [404, 501].includes(cause.status)) {
              setUnsupported(true);
              availability.current(false);
            } else setError(cause);
          }
        },
      );
    };
    reload();
    window.addEventListener(codexCapabilitiesChangedEvent, reload);
    return () => {
      mounted.current = false;
      revision.current++;
      window.removeEventListener(codexCapabilitiesChangedEvent, reload);
      // 关闭设置页仅停止本页轮询；Core 保留可恢复的精确授权请求，不自动取消或启动新授权。
      loginRef.current = null;
    };
  }, [client]);

  async function mutate(action: () => Promise<CodexAccountProfiles>, modelChanged = false) {
    if (lock.current || disabled) return;
    lock.current = true;
    revision.current++;
    setBusy(true);
    setError(null);
    try {
      const next = await action();
      if (!mounted.current) return;
      setCatalog(next);
      setEdit(null);
      if (modelChanged) {
        connectionChanged.current();
        window.dispatchEvent(new Event(codexCapabilitiesChangedEvent));
      }
    } catch (cause) {
      if (mounted.current) setError(cause);
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function begin(profile: CodexAccountProfile) {
    if (!client || lock.current || disabled || loginRef.current) return;
    lock.current = true;
    revision.current++;
    setBusy(true);
    setError(null);
    try {
      const result = await client.startCodexProfileLogin(profile.id);
      const pending = { profileId: profile.id, login: { generationId: result.generationId, loginId: result.loginId } };
      if (!mounted.current) return;
      loginRef.current = pending;
      setLogin(pending);
      const opened = await openExternalHttpsUrlInMain({ astra: window.astra, url: result.authUrl });
      if (!opened.opened) throw new Error(zh ? '无法打开官方授权浏览器，请取消后重试。' : 'Could not open the official authorization page. Cancel and retry.');
    } catch (cause) {
      if (mounted.current) setError(cause);
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  useEffect(() => {
    if (!login || !client) return;
    let alive = true;
    let timer: number | undefined;
    const poll = async () => {
      if (!alive || loginRef.current !== login) return;
      if (lock.current) {
        timer = window.setTimeout(() => void poll(), 1000);
        return;
      }
      try {
        let status = await client.loadCodexProfileLoginStatus(login.profileId, login.login);
        if (!alive || loginRef.current !== login) return;
        if (status.generationId !== login.login.generationId || status.loginId !== login.login.loginId) throw new Error(zh ? '登录回执身份不匹配。' : 'Login receipt identity mismatch.');
        if (status.status === 'pending') {
          if (status.error) setError(status.error);
          else timer = window.setTimeout(() => void poll(), 1200);
          return;
        }
        if (status.status === 'succeeded') {
          // 官方完成通知仅是证据，绑定登录档由真实持久命令完成。无回执时只核对目录，不另发写入。
          lock.current = true;
          setBusy(true);
          try {
            status = await client.completeCodexProfileLogin(login.profileId, login.login);
            if (status.generationId !== login.login.generationId || status.loginId !== login.login.loginId) throw new Error(zh ? '授权确认身份不匹配。' : 'Authorization confirmation identity mismatch.');
          } catch (cause) {
            if (alive && loginRef.current === login) {
              loginRef.current = null;
              setLogin(null);
              setError(cause);
              void client
                .loadCodexAccountProfiles()
                .then((value) => {
                  if (mounted.current) setCatalog(value);
                })
                .catch(() => undefined);
            }
            return;
          } finally {
            lock.current = false;
            if (mounted.current) setBusy(false);
          }
        }
        // 终态已被消费，目录读取失败也不重复提交已完成登录的轮询。
        let next: CodexAccountProfiles | null = null;
        try {
          next = await client.loadCodexAccountProfiles();
        } catch (cause) {
          if (alive && loginRef.current === login) setError(cause);
        }
        if (!alive || loginRef.current !== login) return;
        loginRef.current = null;
        setLogin(null);
        if (next) {
          setCatalog(next);
          if (status.status !== 'succeeded' || next.profiles.find((entry) => entry.id === login.profileId)?.status !== 'ready') {
            setError(status.error || (zh ? '授权未确认，请核对账号状态后重试。' : 'Authorization is not confirmed. Check account status and retry.'));
          } else setError(null);
          if (next.activeProfileId === login.profileId) connectionChanged.current();
          window.dispatchEvent(new Event(codexCapabilitiesChangedEvent));
        }
      } catch (cause) {
        if (!alive || loginRef.current !== login) return;
        setError(cause);
        if (cause instanceof AstraApiError && cause.status === 404) {
          loginRef.current = null;
          setLogin(null);
          void client
            .loadCodexAccountProfiles()
            .then((value) => {
              if (mounted.current) setCatalog(value);
            })
            .catch(() => undefined);
          return;
        }
        timer = window.setTimeout(() => void poll(), 2500);
      }
    };
    timer = window.setTimeout(() => void poll(), 1200);
    return () => {
      alive = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [client, login, zh]);

  async function cancel() {
    if (!client || lock.current || !login) return;
    lock.current = true;
    setBusy(true);
    try {
      const result = await client.cancelCodexProfileLogin(login.profileId, login.login);
      loginRef.current = null;
      setLogin(null);
      setCatalog(await client.loadCodexAccountProfiles());
      setError(result.cancelled ? null : zh ? '授权请求已失效，未发送官方取消。' : 'The authorization request expired; no official cancellation was sent.');
    } catch (cause) {
      setError(cause);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  const profiles = catalog?.profiles.filter((entry) => !entry.removedAt) ?? [];
  const viewed = profiles.find((profile) => profile.id === view) ?? null;
  const validUsage = verifiedProfileUsage(viewed, usage);
  const scope = viewed?.accountScopeId;
  useEffect(() => {
    setUsage(null);
    setUsageLoading(false);
    if (!client || !view || !scope) return;
    let alive = true;
    setUsageLoading(true);
    void client
      .loadCodexProfileUsage(view)
      .then(
        (value) => {
          if (alive) setUsage(value);
        },
        (cause: unknown) => {
          if (alive) setError(cause);
        },
      )
      .finally(() => {
        if (alive) setUsageLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [client, scope, view]);
  async function refreshUsage() {
    if (!client || !viewed || lock.current || disabled) return;
    lock.current = true;
    setUsageLoading(true);
    setError(null);
    try {
      const result = await client.refreshCodexProfileUsage(viewed.id);
      if (!mounted.current) return;
      setUsage(result);
      setCatalog(await client.loadCodexAccountProfiles());
    } catch (cause) {
      if (mounted.current) setError(cause);
    } finally {
      lock.current = false;
      if (mounted.current) setUsageLoading(false);
    }
  }

  const locked = disabled || busy || Boolean(login) || usageLoading;
  if (unsupported) return null;
  return (
    <section className="codex-profile-pane" aria-label={zh ? 'Codex 多账号' : 'Codex accounts'}>
      <div className="codex-profile-heading">
        <div>
          <strong>{zh ? '账号管理' : 'Accounts'}</strong>
          <small>
            {zh
              ? '各账号独立官方授权。仅手动选择新会话默认账号，不迁移已有会话、不自动轮换。'
              : 'Each account has separate official authorization. Choose the default for new conversations manually; existing conversations are not migrated.'}
          </small>
        </div>
        <Button size="compact" variant="secondary" disabled={!client || !catalog || locked} onClick={() => setEdit({ label: '' })}>
          {zh ? '添加账号' : 'Add account'}
        </Button>
      </div>
      {edit ? (
        <form
          className="codex-profile-edit"
          onSubmit={(event) => {
            event.preventDefault();
            if (client && edit.label.trim()) void mutate(() => (edit.id ? client.renameCodexAccountProfile(edit.id, edit.label.trim()) : client.createCodexAccountProfile(edit.label.trim())));
          }}
        >
          <input aria-label={zh ? '账号昵称' : 'Account nickname'} maxLength={60} value={edit.label} disabled={locked} onChange={(event) => setEdit({ ...edit, label: event.target.value })} autoFocus />
          <Button size="compact" type="submit" variant="primary" disabled={locked || !edit.label.trim()}>
            {edit.id ? (zh ? '保存' : 'Save') : zh ? '创建登录档' : 'Create profile'}
          </Button>
          <Button size="compact" variant="secondary" disabled={locked} onClick={() => setEdit(null)}>
            {zh ? '取消' : 'Cancel'}
          </Button>
        </form>
      ) : null}
      {!catalog && !error ? <small>{zh ? '正在读取账号目录…' : 'Loading accounts…'}</small> : null}
      <div className="codex-profile-list">
        {profiles.map((profile) => {
          const selected = catalog?.activeProfileId === profile.id;
          const ownLogin = login?.profileId === profile.id;
          return (
            <div key={profile.id} className="codex-profile-row" data-active={selected}>
              <div className="codex-profile-identity">
                <strong>{profile.label}</strong>
                <small>{[accountState(profile, zh), profile.planType, selected ? (zh ? '新会话默认账号' : 'Default for new conversations') : null].filter(Boolean).join(' · ')}</small>
              </div>
              <div className="codex-profile-actions">
                {ownLogin ? (
                  <Button size="compact" variant="secondary" disabled={busy} onClick={() => void cancel()}>
                    {zh ? '取消授权' : 'Cancel authorization'}
                  </Button>
                ) : (
                  <>
                    {profile.pendingLogin ? (
                      <Button
                        size="compact"
                        variant="secondary"
                        disabled={!client || locked}
                        onClick={() => {
                          if (!profile.pendingLogin || loginRef.current) return;
                          const pending = { profileId: profile.id, login: profile.pendingLogin };
                          loginRef.current = pending;
                          setLogin(pending);
                          setError(null);
                        }}
                      >
                        {zh ? '继续核对授权' : 'Resume authorization check'}
                      </Button>
                    ) : profile.status !== 'ready' && profile.status !== 'signing_in' ? (
                      <Button
                        size="compact"
                        variant="secondary"
                        disabled={!client || locked}
                        onClick={() => {
                          if (profile.isDefault && selected) onInitialLogin();
                          else void begin(profile);
                        }}
                      >
                        {zh ? '官方登录' : 'Sign in'}
                      </Button>
                    ) : null}
                    {!selected && profile.status === 'ready' ? (
                      <Button
                        size="compact"
                        disabled={!client || locked}
                        onClick={() => {
                          if (client && window.confirm(zh ? '将此账号设为新会话默认账号？已有会话仍保留原账号。' : 'Use this account for new conversations? Existing conversations retain their accounts.'))
                            void mutate(() => client.activateCodexAccountProfile(profile.id), true);
                        }}
                      >
                        {zh ? '设为默认' : 'Set default'}
                      </Button>
                    ) : null}
                    <Button size="compact" variant="secondary" disabled={!profile.accountScopeId || locked} onClick={() => setView(view === profile.id ? null : profile.id)}>
                      {zh ? '用量' : 'Usage'}
                    </Button>
                    <Button size="compact" variant="secondary" disabled={locked} onClick={() => setEdit({ id: profile.id, label: profile.label })}>
                      {zh ? '重命名' : 'Rename'}
                    </Button>
                    {profile.status === 'ready' ? (
                      <Button
                        size="compact"
                        variant="secondary"
                        disabled={!client || locked}
                        onClick={() => {
                          if (client && window.confirm(zh ? '退出此账号的官方授权？关联历史会话保留，需重新授权后才能继续。' : 'Sign out of this profile? History is retained; reauthorization is needed to continue.'))
                            void mutate(() => client.logoutCodexAccountProfile(profile.id), true);
                        }}
                      >
                        {zh ? '退出授权' : 'Sign out'}
                      </Button>
                    ) : null}
                    {!selected && !profile.isDefault && (profile.status === 'signed_out' || profile.status === 'unknown') ? (
                      <Button
                        size="compact"
                        variant="secondary"
                        disabled={!client || locked}
                        onClick={() => {
                          if (
                            client &&
                            window.confirm(zh ? '移除此账号档？系统会先核对是否已退出且无运行任务，不会删除历史会话。' : 'Remove this profile? The system checks sign-out and active tasks first; conversation history is retained.')
                          )
                            void mutate(() => client.removeCodexAccountProfile(profile.id));
                        }}
                      >
                        {zh ? '移除' : 'Remove'}
                      </Button>
                    ) : null}
                  </>
                )}
              </div>
              {ownLogin ? (
                <small className="codex-profile-row-note" role="status">
                  {zh ? '请在浏览器完成 ChatGPT 官方授权，确认后仍需手动设为默认。' : 'Complete official ChatGPT authorization in your browser, then select the default manually.'}
                </small>
              ) : null}
              {view === profile.id ? (
                <div className="codex-profile-row-note">
                  {validUsage ? (
                    <CodexProfileUsageSummary value={validUsage} zh={zh} />
                  ) : (
                    <small>{usageLoading ? (zh ? '正在读取额度…' : 'Loading usage…') : zh ? '没有此账号的已确认官方用量。' : 'No verified usage for this account.'}</small>
                  )}
                  <Button size="compact" variant="secondary" disabled={!client || locked || profile.status !== 'ready'} onClick={() => void refreshUsage()}>
                    {zh ? '刷新此账号用量' : 'Refresh this account'}
                  </Button>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      {error ? (
        <div role="alert">
          <VisibleApplicationError error={error} language={zh ? 'zh-CN' : 'en'} />
        </div>
      ) : null}
      <Button size="compact" variant="secondary" disabled={!client || locked} onClick={() => client && void mutate(client.loadCodexAccountProfiles)}>
        {zh ? '刷新账号目录' : 'Refresh accounts'}
      </Button>
    </section>
  );
}

export function CodexProfileUsageSummary({ value, zh }: { value: CodexProfileUsage; zh: boolean }) {
  const { windows, credits, todayTokens } = profileUsageMetrics(value);
  const format = new Intl.NumberFormat(zh ? 'zh-CN' : 'en-US', { maximumFractionDigits: 1 });
  const old = Date.now() - Date.parse(value.updatedAt) > 10 * 60_000;
  return (
    <div className="codex-profile-usage">
      <small>
        {zh ? '官方快照' : 'Official snapshot'} · {new Date(value.updatedAt).toLocaleString(zh ? 'zh-CN' : 'en-US')}
        {old ? (zh ? ' · 旧数据' : ' · Stale') : ''}
      </small>
      <div className="codex-profile-usage-metrics">
        {windows.map((window, index) => (
          <span key={index}>
            {windows.some((other) => other.limitId !== window.limitId) ? (window.limitName ?? window.limitId) + ' · ' : ''}
            {window.windowDurationMins === 300 ? '5h' : window.windowDurationMins === 10080 ? '7d' : window.windowDurationMins ? `${window.windowDurationMins}m` : zh ? '时间额度' : 'Limit'} {format.format(window.remainingPercent)}%
            {window.resetsAt && window.resetsAt <= Date.now() / 1000 ? (zh ? '（旧）' : ' (stale)') : ''}
          </span>
        ))}
        {credits?.unlimited === true ? (
          <span>{zh ? '点数不限' : 'Unlimited credits'}</span>
        ) : credits?.balance != null ? (
          <span>
            {zh ? '点数' : 'Credits'} {credits.balance}
          </span>
        ) : null}
        <span>
          {zh ? '官方今日 Token' : 'Official today tokens'} {todayTokens === null ? '—' : format.format(todayTokens)}
        </span>
      </div>
    </div>
  );
}
