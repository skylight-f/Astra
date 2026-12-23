import type { DouyinCliAuthSnapshot, DouyinCliCapabilities, DouyinCliLoginState, DouyinCliResult, DouyinCliStatus, DouyinCliUpdateInfo } from '@astra/shared';
import { ArrowClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
import { CheckCircleIcon } from '@phosphor-icons/react/dist/csr/CheckCircle';
import { CloudArrowDownIcon } from '@phosphor-icons/react/dist/csr/CloudArrowDown';
import { CommandIcon } from '@phosphor-icons/react/dist/csr/Command';
import { CopySimpleIcon } from '@phosphor-icons/react/dist/csr/CopySimple';
import { QrCodeIcon } from '@phosphor-icons/react/dist/csr/QrCode';
import { SignOutIcon } from '@phosphor-icons/react/dist/csr/SignOut';
import { WarningCircleIcon } from '@phosphor-icons/react/dist/csr/WarningCircle';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ManagedCliProgress } from '../../settings/ManagedCliProgress.js';
import { Button } from '../../ui/Button.js';
import { WorkspaceHeaderTabs } from '../workspace/WorkspaceHeaderTabs.js';
import { copyText } from '../../ui/clipboard.js';
import type { DouyinApiClient } from './douyinApiClient.js';
import { DouyinContentPane, DouyinTranscriptPane } from './DouyinContentPane.js';
import './douyin.css';

type Tab = 'account' | 'videos' | 'favorites' | 'transcript' | 'cli';

/** 把秒、毫秒、微秒或 ISO 字符串统一为毫秒时间戳。 */
function normalizeTime(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value > 1e17 ? value / 1e6 : value > 1e14 ? value / 1e3 : value > 1e11 ? value : value * 1000;
    return ms > 946_684_800_000 && ms < 4_102_444_800_000 ? Math.round(ms) : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d+$/u.test(trimmed)) return normalizeTime(Number(trimmed));
    const parsed = Date.parse(trimmed.replace(' ', 'T'));
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function parseExpiresAt(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const numeric = Number(value);
  if (Number.isFinite(numeric) && /^\d+(\.\d+)?$/u.test(value.trim())) return normalizeTime(numeric > 1e15 && numeric < 2e15 ? numeric / 1000 : numeric);
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function errorText(result: DouyinCliResult): string {
  const error = result.error;
  const base = '请求未成功，请核对实际状态。';
  const suffix = typeof error?.code === 'string' && /^[A-Z0-9_-]{1,80}$/u.test(error.code) ? error.code : '';
  return suffix ? `${base}（${suffix}）` : base;
}

function messageOf(cause: unknown, fallback: string): string {
  void cause;
  return fallback;
}

function formatTime(ms: number | undefined, zh: boolean): string | undefined {
  if (ms === undefined) return undefined;
  try {
    return new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));
  } catch {
    return undefined;
  }
}

const scopeLabels: Record<string, [string, string]> = {
  user_info: ['账号资料', 'Profile'],
  'user.video.list.info': ['作品列表', 'Published works'],
  'user.video.engagement.records': ['作品文案相关授权', 'Transcript-related scope'],
};

function scopeText(scope: string, zh: boolean) {
  return scopeLabels[scope]?.[zh ? 0 : 1] ?? (/^[a-zA-Z0-9_.-]{1,80}$/u.test(scope) ? scope : zh ? '未知权限' : 'Unknown scope');
}
const commandReference: { command: string; zh: string; en: string }[] = [
  { command: 'auth login', zh: '设备扫码登录与授权', en: 'Device sign-in' },
  { command: 'auth status', zh: '查看登录状态', en: 'Show login status' },
  { command: 'auth logout', zh: '退出并清除本地登录态', en: 'Sign out locally' },
  { command: 'video list', zh: '查询自己的作品', en: 'List your published works' },
  { command: 'video text', zh: '获取作品文案', en: 'Fetch a work transcript' },
  { command: 'video parse', zh: '文案提取的同接口别名', en: 'Alias of transcript extraction' },
  { command: 'user favorites', zh: '查询收藏的作品', en: 'List favorited works' },
  { command: 'self update --check', zh: '检查 CLI 更新', en: 'Check CLI update' },
  { command: 'self update', zh: '更新 CLI', en: 'Update the CLI' },
  { command: 'help', zh: '查看帮助和版本', en: 'Show help and version' },
];

export function DouyinWorkspace({ client, language }: { client: DouyinApiClient | null; language: 'zh-CN' | 'en-US' }) {
  const zh = language === 'zh-CN';
  const [tab, setTab] = useState<Tab>('account');
  const [status, setStatus] = useState<DouyinCliStatus | null>(null);
  const [statusError, setStatusError] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [capabilities, setCapabilities] = useState<DouyinCliCapabilities | null>(null);
  const [capabilityError, setCapabilityError] = useState(false);
  const [cancelingLogin, setCancelingLogin] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<DouyinCliUpdateInfo | null>(null);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updating, setUpdating] = useState(false);

  const [auth, setAuth] = useState<DouyinCliAuthSnapshot | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [login, setLogin] = useState<DouyinCliLoginState>({ status: 'idle' });
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginChecking, setLoginChecking] = useState(false);
  const [loginCheckAfter, setLoginCheckAfter] = useState(0);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [accountEpoch, setAccountEpoch] = useState(0);
  const [transcriptSelection, setTranscriptSelection] = useState<{ value: string; sequence: number } | undefined>();
  const authRequest = useRef(0);
  const loginRequest = useRef(0);
  const loginFlight = useRef(false);
  const accountChanging = useRef(false);

  const loadAuth = useCallback(async () => {
    if (!client) return;
    const sequence = ++authRequest.current;
    setAuthLoading(true);
    setAccountEpoch((value) => value + 1);
    setTranscriptSelection(undefined);
    try {
      const next = await client.loadDouyinAuthStatus();
      if (sequence !== authRequest.current) return;
      setAuth(next);
    } catch {
      if (sequence === authRequest.current) setAuth({ ok: false, error: zh ? '无法读取抖音登录状态。' : 'Could not read login status.' });
    } finally {
      if (sequence === authRequest.current) setAuthLoading(false);
    }
  }, [client, zh]);

  const handleAccountChanged = useCallback(() => {
    if (accountChanging.current) return;
    accountChanging.current = true;
    setAuth(null);
    setTab('account');
    setActionError(zh ? '检测到抖音账号已变化，已清除上一个账号的作品、收藏和文案，请核对当前授权。' : 'The Douyin account changed. Previous works, favorites and transcripts were cleared. Check the current authorization.');
    void loadAuth().finally(() => {
      accountChanging.current = false;
    });
  }, [loadAuth, zh]);

  useEffect(
    () => () => {
      authRequest.current++;
      loginRequest.current++;
      loginFlight.current = false;
    },
    [client],
  );
  /** 启动时读取 CLI 状态；安装或连接失败时在页面上直接说明。 */
  useEffect(() => {
    if (!client) return;
    let active = true;
    void client
      .loadDouyinCliStatus()
      .then((value) => {
        if (active) setStatus(value);
      })
      .catch((cause) => {
        if (active) setStatusError(messageOf(cause, zh ? '无法读取抖音 CLI 状态。' : 'Could not read CLI status.'));
      });
    return () => {
      active = false;
    };
  }, [client, zh]);

  /** 安装期间持续读取真实进度，离开 installing 后停止。 */
  useEffect(() => {
    if (!client || status?.status !== 'installing') return;
    let active = true;
    let timer: number;
    const poll = async () => {
      try {
        const value = await client.loadDouyinCliStatus();
        if (!active) return;
        setStatus(value);
      } catch {
        /* 单次轮询失败保留当前进度，下一次继续读取真实状态。 */
      }
      if (active) timer = window.setTimeout(() => void poll(), 1200);
    };
    timer = window.setTimeout(() => void poll(), 1200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [client, status?.status]);

  /** CLI 就绪或退出登录后刷新账号摘要。 */
  useEffect(() => {
    if (status?.status !== 'ready') return;
    setUpdateInfo(null);
    void loadAuth();
  }, [status?.status, status?.version, loadAuth]);

  useEffect(() => {
    if (!client || status?.status !== 'ready') return;
    let active = true;
    setCapabilityError(false);
    setCapabilities(null);
    void client
      .loadDouyinCapabilities()
      .then((value) => {
        if (active) setCapabilities(value);
      })
      .catch(() => {
        if (active) setCapabilityError(true);
      });
    return () => {
      active = false;
    };
  }, [client, status?.status, status?.version]);
  /** 二维码等待期间每秒更新剩余时间。 */
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [login.status, auth?.status?.expiresAt]);

  const checkLogin = useCallback(async () => {
    if (!client || loginFlight.current || login.status !== 'pending' || Date.now() < loginCheckAfter) return;
    const expires = parseExpiresAt(login.expiresAt);
    if (expires !== undefined && Date.now() >= expires) return;
    const sequence = loginRequest.current;
    loginFlight.current = true;
    setLoginChecking(true);
    try {
      const next = await client.completeDouyinLogin();
      if (sequence !== loginRequest.current) return;
      setLogin(next);
      setLoginCheckAfter(next.status === 'pending' ? Date.now() + Math.max(1, next.retryAfterSeconds) * 1000 : 0);
      if (next.status === 'succeeded') {
        setActionError('');
        await loadAuth();
      }
    } catch (cause) {
      if (sequence === loginRequest.current) setLogin({ status: 'error', message: messageOf(cause, zh ? '检查登录状态失败。' : 'Could not check login status.') });
    } finally {
      if (sequence === loginRequest.current) {
        loginFlight.current = false;
        setLoginChecking(false);
      }
    }
  }, [client, loadAuth, zh, login, loginCheckAfter]);

  // 仅在用户明确点击「我已扫码」后检查登录。失效和等待时间只更新本地界面，不自动调用外部授权。
  async function install() {
    if (!client || actionBusy) return;
    if (!window.confirm(zh ? '确认从官方发行目录下载并安装抖音 CLI？' : 'Download and install the official Douyin CLI?')) return;
    setActionBusy(true);
    setStatusError('');
    setActionError('');
    try {
      setStatus(await client.installDouyinCli());
    } catch (cause) {
      setActionError(messageOf(cause, zh ? '安装失败，请重试。' : 'Install failed. Try again.'));
    } finally {
      setActionBusy(false);
    }
  }

  async function cancelInstall() {
    if (!client || actionBusy) return;
    setActionBusy(true);
    try {
      setStatus(await client.cancelDouyinCliInstall());
    } catch (cause) {
      setActionError(messageOf(cause, zh ? '取消失败，请重试。' : 'Could not cancel.'));
    } finally {
      setActionBusy(false);
    }
  }

  async function checkUpdate(manual = false) {
    if (!client || updateChecking || loginBusy || loginChecking || login.status === 'pending' || cancelingLogin || loggingOut) return;
    setUpdateChecking(true);
    try {
      setUpdateInfo(await client.checkDouyinCliUpdate());
    } catch (cause) {
      if (manual) setUpdateInfo({ updateAvailable: false, error: messageOf(cause, zh ? '无法检查更新。' : 'Could not check updates.') });
    } finally {
      setUpdateChecking(false);
    }
  }

  async function updateCli() {
    if (!client || updating || loginBusy || loginChecking || login.status === 'pending' || cancelingLogin || loggingOut) return;
    if (!window.confirm(zh ? '确认更新当前抖音 CLI？' : 'Update the current Douyin CLI?')) return;
    setUpdating(true);
    setActionError('');
    try {
      const next = await client.updateDouyinCli();
      setStatus(next);
      if (next.message) setActionError(next.message);
      if (next.status !== 'installing') setUpdateInfo(null);
    } catch (cause) {
      setActionError(messageOf(cause, zh ? '更新失败，请重试。' : 'Update failed. Try again.'));
    } finally {
      setUpdating(false);
    }
  }

  /** force 用于重新扫码授权；已有有效登录态时 CLI 需显式请求新授权才会生成二维码。 */
  async function startLogin(force = false) {
    if (!client || loginFlight.current || loginBusy || loginChecking || loggingOut || cancelingLogin || authLoading) return;
    if (
      !window.confirm(
        zh ? '将在抖音官方设备授权流程中发起登录' + (force ? '，当前会话可能被替换。' : '。') + '确认继续？' : 'Start official Douyin device authorization' + (force ? ', which may replace the current session.' : '.') + ' Continue?',
      )
    )
      return;
    const sequence = ++loginRequest.current;
    authRequest.current++;
    setAuthLoading(false);
    setAccountEpoch((value) => value + 1);
    setTranscriptSelection(undefined);
    setLogin({ status: 'idle' });
    setLoginCheckAfter(0);
    setAuth(null);
    loginFlight.current = true;
    setLoginBusy(true);
    setActionError('');
    try {
      const next = await client.beginDouyinLogin(force);
      if (sequence !== loginRequest.current) return;
      setLogin(next);
      if (next.status !== 'pending') await loadAuth();
    } catch (cause) {
      if (sequence === loginRequest.current) {
        setLogin({ status: 'error', message: messageOf(cause, zh ? '无法发起扫码登录。' : 'Could not start sign-in.') });
        await loadAuth();
      }
    } finally {
      if (sequence === loginRequest.current) {
        loginFlight.current = false;
        setLoginBusy(false);
      }
    }
  }

  async function logout() {
    if (!client || loggingOut || loginFlight.current || login.status === 'pending' || cancelingLogin || authLoading) return;
    loginRequest.current++;
    authRequest.current++;
    setAuthLoading(false);
    setAccountEpoch((value) => value + 1);
    setTranscriptSelection(undefined);
    setLoggingOut(true);
    setLogin({ status: 'idle' });
    setAuth(null);
    setActionError('');
    try {
      const result = await client.logoutDouyin();
      if (!result.ok) setActionError(errorText(result));
      setConfirmLogout(false);
      await loadAuth();
    } catch {
      setActionError(zh ? '退出结果未确认，请刷新登录状态核对。' : 'Sign-out outcome unconfirmed. Refresh login status.');
      await loadAuth();
    } finally {
      setLoggingOut(false);
    }
  }

  async function cancelLogin() {
    if (!client || cancelingLogin) return;
    const sequence = ++loginRequest.current;
    loginFlight.current = false;
    setLoginChecking(false);
    setLoginBusy(false);
    setCancelingLogin(true);
    setLogin({ status: 'idle' });
    setLoginCheckAfter(0);
    setAuth(null);
    setAccountEpoch((value) => value + 1);
    setTranscriptSelection(undefined);
    try {
      await client.cancelDouyinLogin();
      if (sequence !== loginRequest.current) return;
      setActionError(zh ? '已停止本机授权等待；若手机已完成授权，登录仍可能生效。请核对状态。' : 'Local authorization waiting stopped. Authorization already confirmed on your phone may still take effect. Check status.');
    } catch {
      if (sequence === loginRequest.current) setActionError(zh ? '未确认取消结果，请核对登录状态。' : 'Cancellation unconfirmed. Check sign-in status.');
    } finally {
      if (sequence === loginRequest.current) {
        setCancelingLogin(false);
        await loadAuth();
      }
    }
  }
  if (!client) {
    return (
      <section className="douyin-workspace">
        <p className="douyin-muted" role="status">
          {zh ? '正在连接本机服务…' : 'Connecting to the local service…'}
        </p>
      </section>
    );
  }

  const installing = status?.status === 'installing';
  const validExpiry = parseExpiresAt(auth?.status?.expiresAt);
  const signedIn = auth?.ok === true && auth.status?.loggedIn === true && auth.status.tokenExpired !== true && auth.status.reauthorizationRequired !== true && (validExpiry === undefined || validExpiry > now);
  const accountReady = signedIn && !authLoading && !loginBusy && !loginChecking && login.status !== 'pending' && !loggingOut && !cancelingLogin && !updating;
  const missingScopes = auth?.status?.missingScopes ?? [];
  const canReadWorks = accountReady && !missingScopes.includes('user.video.list.info');
  const canReadText = accountReady && !missingScopes.includes('user.video.engagement.records');
  const selectTranscript = (value: string) => {
    setTranscriptSelection((current) => ({ value, sequence: (current?.sequence ?? 0) + 1 }));
    setTab('transcript');
  };
  const expires = parseExpiresAt(login.status === 'pending' ? login.expiresAt : undefined);
  const qrExpired = expires !== undefined && now >= expires;
  const installation = installing ? status.installation : undefined;
  const bytes = installation?.stage === 'downloading' && installation.receivedBytes !== undefined && installation.totalBytes !== undefined ? { received: installation.receivedBytes, total: installation.totalBytes } : undefined;

  return (
    <section className="douyin-workspace">
      {status?.status === 'ready' ? (
        <WorkspaceHeaderTabs<Tab>
          menu="douyin"
          label={zh ? '抖音管理分区' : 'Douyin sections'}
          value={tab}
          options={[
            { value: 'account', label: zh ? '账号与授权' : 'Account' },
            { value: 'videos', label: zh ? '我的作品' : 'My works' },
            { value: 'transcript', label: zh ? '文案提取' : 'Transcripts' },
            { value: 'favorites', label: zh ? '收藏' : 'Favorites' },
            { value: 'cli', label: zh ? '命令行工具' : 'CLI' },
          ]}
          onChange={setTab}
          actions={
            <span className="douyin-header-status" role="status" title={zh ? '官方抖音开放 CLI 已就绪' : 'Official Douyin Open CLI is ready'}>
              <CheckCircleIcon size={14} weight="fill" aria-hidden="true" />
              <span>
                {zh ? 'CLI 已就绪' : 'CLI ready'}
                {status.version ? ` · v${status.version}` : ''}
              </span>
            </span>
          }
        />
      ) : null}
      {statusError ? (
        <p className="douyin-error" role="alert">
          {statusError}
          <Button
            size="compact"
            onClick={async () => {
              setStatusError('');
              try {
                setStatus(await client.loadDouyinCliStatus());
              } catch {
                setStatusError(zh ? '无法读取抖音 CLI 状态。' : 'Could not read CLI status.');
              }
            }}
          >
            {zh ? '重新读取' : 'Retry'}
          </Button>
        </p>
      ) : null}

      {actionError ? (
        <p className="douyin-error" role="alert">
          {actionError}
        </p>
      ) : null}
      {!status && !statusError ? (
        <p className="douyin-muted" role="status">
          {zh ? '正在读取抖音 CLI 状态…' : 'Reading Douyin CLI status…'}
        </p>
      ) : null}

      {installing && installation ? (
        <div className="douyin-setup">
          <ManagedCliProgress program="抖音 CLI" zh={zh} stage={installation.stage} progress={bytes?.total ? bytes.received / bytes.total : null} bytes={bytes} />
          <Button variant="secondary" busy={actionBusy} onClick={() => void cancelInstall()}>
            {zh ? '取消安装' : 'Cancel install'}
          </Button>
        </div>
      ) : null}

      {status && status.status !== 'ready' && !installing ? (
        <div className="douyin-setup">
          <div className="douyin-setup-icon" aria-hidden="true">
            <CloudArrowDownIcon size={30} weight="duotone" />
          </div>
          <h2>{zh ? '安装抖音开放 CLI' : 'Install Douyin Open CLI'}</h2>
          <p>
            {zh
              ? '从抖音官方发行目录下载并校验 CLI 到 Astra 数据目录，不执行下载的安装脚本，也不修改系统 PATH。'
              : 'Downloads and verifies the CLI from the official release directory into Astra’s data directory. No downloaded install script runs and PATH is untouched.'}
          </p>
          {status.status === 'error' && status.message ? (
            <p className="douyin-error" role="alert">
              {status.message}
            </p>
          ) : null}
          <Button variant="primary" busy={actionBusy} onClick={() => void install()}>
            {status.status === 'error' ? (zh ? '重试安装' : 'Retry install') : zh ? '安装抖音 CLI' : 'Install Douyin CLI'}
          </Button>
        </div>
      ) : null}

      {status?.status === 'ready' ? (
        <>
          {tab === 'account' ? (
            <div className="douyin-panel">
              <section className="douyin-card">
                <div className="douyin-card-head">
                  <h2>{zh ? '账号授权' : 'Account authorization'}</h2>
                  <Button variant="secondary" size="compact" busy={authLoading} disabled={loginBusy || loginChecking || cancelingLogin || loggingOut || login.status === 'pending'} onClick={() => void loadAuth()}>
                    <ArrowClockwiseIcon size={15} aria-hidden="true" />
                    {zh ? '刷新状态' : 'Refresh'}
                  </Button>
                  {loginBusy || cancelingLogin ? (
                    <Button size="compact" busy={cancelingLogin} onClick={() => void cancelLogin()}>
                      {zh ? '停止本机等待' : 'Stop waiting locally'}
                    </Button>
                  ) : null}
                </div>

                <p className="douyin-muted">{zh ? '通过官方抖音开放 CLI 管理账号授权、作品与收藏。' : 'Manage account authorization, works and favorites through the official Douyin Open CLI.'}</p>
                {auth === null ? (
                  <p className="douyin-muted" role="status">
                    {zh ? '正在读取登录状态…' : 'Reading login status…'}
                  </p>
                ) : !auth.ok ? (
                  <p className="douyin-error" role="alert">
                    {auth.error}
                  </p>
                ) : auth.status?.loggedIn ? (
                  <>
                    <dl className="douyin-defs">
                      <div>
                        <dt>{zh ? '状态' : 'Status'}</dt>
                        <dd className="douyin-ok">
                          <CheckCircleIcon size={15} weight="fill" aria-hidden="true" />
                          {signedIn ? (zh ? '登录有效' : 'Signed in') : zh ? '登录需要核对或续期' : 'Sign-in needs review or renewal'}
                        </dd>
                      </div>
                      {auth.status.accountLabel && (auth.status.accountLabel === '已授权账号' || /^.{4}…\S{4}$/u.test(auth.status.accountLabel)) ? (
                        <div>
                          <dt>{zh ? '当前账号' : 'Current account'}</dt>
                          <dd>{auth.status.accountLabel === '已授权账号' ? (zh ? '已授权账号' : 'Authorized account') : auth.status.accountLabel}</dd>
                        </div>
                      ) : null}
                      <div>
                        <dt>{zh ? '凭据状态' : 'Credential state'}</dt>
                        <dd>{auth.status.tokenExpired ? (zh ? '已过期' : 'Expired') : auth.status.credentialStatus === 'valid' ? (zh ? '有效' : 'Valid') : zh ? '以官方登录核对为准' : 'As reported by official login check'}</dd>
                      </div>
                      <div>
                        <dt>{zh ? '令牌有效期' : 'Token expires'}</dt>
                        <dd>{formatTime(parseExpiresAt(auth.status.expiresAt), zh) ?? (zh ? '以本机登录态为准' : 'Managed by the local session')}</dd>
                      </div>
                      <div>
                        <dt>{zh ? '授权范围' : 'Scopes'}</dt>
                        <dd>
                          {auth.status.missingScopes.length === 0 && ['verified', 'confirmed'].includes(auth.status.scopeVerification ?? '')
                            ? zh
                              ? '默认权限已全部覆盖'
                              : 'All default scopes covered'
                            : auth.status.missingScopes.length
                              ? `${zh ? '缺少' : 'Missing'}：${auth.status.missingScopes.map((scope) => scopeText(scope, zh)).join('、')}`
                              : zh
                                ? '权限验证结果未知'
                                : 'Scope verification unknown'}
                        </dd>
                      </div>
                      {auth.status.requiredScopes?.length ? (
                        <div>
                          <dt>{zh ? '所需权限' : 'Required scopes'}</dt>
                          <dd>{auth.status.requiredScopes.map((scope) => scopeText(scope, zh)).join(' · ')}</dd>
                        </div>
                      ) : null}
                      {auth.status.requestedScopes?.length ? (
                        <div>
                          <dt>{zh ? '已请求授权' : 'Requested scopes'}</dt>
                          <dd>{auth.status.requestedScopes.map((scope) => scopeText(scope, zh)).join(' · ')}</dd>
                        </div>
                      ) : null}
                    </dl>
                    {auth.status.reauthorizationRequired || auth.status.tokenExpired || !signedIn ? (
                      <p className="douyin-warn" role="status">
                        <WarningCircleIcon size={15} aria-hidden="true" />
                        {zh ? '登录态需要重新授权，请重新扫码登录。' : 'Reauthorization is required. Scan again to sign in.'}
                      </p>
                    ) : null}
                    <div className="douyin-actions">
                      {confirmLogout ? (
                        <>
                          <span>{zh ? '确认退出当前抖音登录态？' : 'Sign out of this Douyin session?'}</span>
                          <Button variant="danger" busy={loggingOut} onClick={() => void logout()}>
                            {zh ? '确认退出' : 'Sign out'}
                          </Button>
                          <Button variant="secondary" disabled={loggingOut} onClick={() => setConfirmLogout(false)}>
                            {zh ? '取消' : 'Cancel'}
                          </Button>
                        </>
                      ) : (
                        <>
                          <Button variant="secondary" onClick={() => void startLogin(true)} busy={loginBusy} disabled={loginChecking || login.status === 'pending' || loggingOut || cancelingLogin || authLoading}>
                            <QrCodeIcon size={15} aria-hidden="true" />
                            {zh ? '重新扫码登录' : 'Sign in again'}
                          </Button>
                          <Button variant="secondary" onClick={() => setConfirmLogout(true)} disabled={loginBusy || loginChecking || login.status === 'pending' || cancelingLogin || authLoading}>
                            <SignOutIcon size={15} aria-hidden="true" />
                            {zh ? '退出登录' : 'Sign out'}
                          </Button>
                        </>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <p className="douyin-muted">
                      {zh
                        ? '使用抖音 App 扫码授权后，Astra 可以读取你的作品列表、作品文案与收藏内容。登录态由本机抖音 CLI 保存。'
                        : 'Scan with the Douyin app to let Astra read your published works, transcripts and favorites. The CLI stores the session locally.'}
                    </p>
                    {auth.status?.missingScopes.length ? (
                      <p className="douyin-muted">
                        {zh ? '所需权限：' : 'Required scopes: '}
                        {auth.status.missingScopes.map((scope) => scopeText(scope, zh)).join(zh ? '、' : ', ')}
                      </p>
                    ) : null}
                    <div className="douyin-actions">
                      <Button variant="primary" busy={loginBusy} onClick={() => void startLogin(false)} disabled={loginChecking || login.status === 'pending' || cancelingLogin || authLoading}>
                        <QrCodeIcon size={15} aria-hidden="true" />
                        {zh ? '扫码登录' : 'Scan to sign in'}
                      </Button>
                    </div>
                  </>
                )}
              </section>

              {login.status === 'pending' ? (
                <section className="douyin-card douyin-login">
                  {login.qrDataUrl && !qrExpired ? (
                    <img className="douyin-qr" src={login.qrDataUrl} alt={zh ? '抖音登录二维码' : 'Douyin sign-in QR code'} width={220} height={220} />
                  ) : (
                    <div className="douyin-qr douyin-qr-fallback" aria-hidden="true">
                      <QrCodeIcon size={72} weight="duotone" />
                    </div>
                  )}
                  <div className="douyin-login-steps">
                    <h2>{zh ? '请用抖音「扫一扫」登录' : 'Scan with Douyin'}</h2>
                    <p className="douyin-muted">
                      {qrExpired
                        ? zh
                          ? '本次授权已过期，请重新获取后再在手机上确认。'
                          : 'This authorization expired. Request a new code before confirming on your phone.'
                        : login.qrDataUrl
                          ? zh
                            ? '使用抖音 App 扫描二维码并在手机确认授权，再点击「我已扫码，检查登录结果」。'
                            : 'Scan the QR code with Douyin, confirm on your phone, then click Check login result.'
                          : login.verificationUrl
                            ? zh
                              ? '本次未显示二维码，可复制官方设备授权链接，完成授权后手动检查登录结果。'
                              : 'No QR image was displayed. Copy the official device authorization link, complete authorization, then check the login result manually.'
                            : zh
                              ? '本次未获取可信二维码或授权链接。请重新获取，或通过本机抖音 CLI 执行 auth login 手动授权后刷新状态。'
                              : 'No trusted QR image or authorization link was returned. Request a new code, or run auth login in the local Douyin CLI and refresh status.'}
                    </p>
                    {(() => {
                      const expires = parseExpiresAt(login.expiresAt);
                      const remaining = expires === undefined ? undefined : Math.max(0, Math.ceil((expires - now) / 1000));
                      if (remaining !== undefined && remaining === 0) {
                        return (
                          <p className="douyin-error" role="alert">
                            {zh ? '二维码已过期，请重新获取。' : 'The QR code expired. Request a new one.'}
                          </p>
                        );
                      }
                      return remaining !== undefined ? (
                        <p className="douyin-muted">{zh ? `二维码有效，约剩 ${Math.floor(remaining / 60)} 分 ${remaining % 60} 秒。` : `QR code valid for about ${Math.floor(remaining / 60)}m ${remaining % 60}s.`}</p>
                      ) : null;
                    })()}
                    {login.verificationUrl && !qrExpired ? (
                      <div className="douyin-url-row">
                        <span className="douyin-muted">{zh ? '官方设备授权链接（仅复制，不显示令牌）' : 'Official device authorization link (copy only, no token displayed)'}</span>
                        <Button variant="secondary" size="compact" onClick={() => void copyText(login.verificationUrl ?? '')}>
                          <CopySimpleIcon size={14} aria-hidden="true" />
                          {zh ? '复制链接' : 'Copy link'}
                        </Button>
                      </div>
                    ) : null}
                    {!login.qrDataUrl && !login.verificationUrl ? (
                      <p className="douyin-warn" role="status">
                        <WarningCircleIcon size={15} aria-hidden="true" />
                        {zh ? '无法通过当前授权入口继续；也可在本机 CLI 手动登录后刷新账号状态。' : 'This authorization cannot continue. You can also sign in using the local CLI and refresh account status.'}
                      </p>
                    ) : null}
                    {now < loginCheckAfter && !qrExpired ? (
                      <p className="douyin-muted" role="status">
                        {zh ? `请等待 ${Math.ceil((loginCheckAfter - now) / 1000)} 秒再手动检查。` : `Wait ${Math.ceil((loginCheckAfter - now) / 1000)} seconds before checking again.`}
                      </p>
                    ) : null}
                    <div className="douyin-actions">
                      <Button variant="primary" busy={loginChecking} disabled={qrExpired || loginBusy || now < loginCheckAfter || (!login.qrDataUrl && !login.verificationUrl)} onClick={() => void checkLogin()}>
                        <CheckCircleIcon size={15} aria-hidden="true" />
                        {zh ? '我已扫码，检查登录结果' : 'Check login result'}
                      </Button>
                      <Button variant="secondary" busy={loginBusy} disabled={loginChecking || cancelingLogin} onClick={() => void startLogin(true)}>
                        {zh ? '重新获取二维码' : 'New QR code'}
                      </Button>
                      <Button variant="secondary" busy={cancelingLogin} onClick={() => void cancelLogin()}>
                        {zh ? '停止本机等待' : 'Stop waiting locally'}
                      </Button>
                    </div>
                  </div>
                </section>
              ) : null}

              {login.status === 'error' ? (
                <p className="douyin-error" role="alert">
                  {login.message}
                  <span className="douyin-muted"> {zh ? '可通过本机抖音 CLI 手动登录后刷新状态。' : 'You can sign in manually using the local Douyin CLI, then refresh status.'}</span>
                </p>
              ) : null}

              {login.status === 'succeeded' ? (
                <p className="douyin-ok" role="status">
                  <CheckCircleIcon size={15} weight="fill" aria-hidden="true" />
                  {signedIn
                    ? zh
                      ? '登录已核验。'
                      : 'Sign-in verified.'
                    : authLoading
                      ? zh
                        ? '已收到授权回执，正在核对登录状态。'
                        : 'Authorization receipt received; verifying sign-in.'
                      : zh
                        ? '已收到授权回执，实际登录状态尚未确认，请刷新核对。'
                        : 'Authorization receipt received, but sign-in remains unconfirmed. Refresh to verify.'}
                </p>
              ) : null}
            </div>
          ) : null}

          <div key={'content-' + accountEpoch + ':' + (auth?.status?.accountKey ?? 'unknown')} className="douyin-content">
            <div hidden={tab !== 'videos'}>
              <DouyinContentPane kind="videos" client={client} zh={zh} allowed={canReadWorks} active={tab === 'videos'} onAccount={() => setTab('account')} onAccountChanged={handleAccountChanged} onTranscript={selectTranscript} />
            </div>
            <div hidden={tab !== 'favorites'}>
              <DouyinContentPane kind="favorites" client={client} zh={zh} allowed={accountReady} active={tab === 'favorites'} onAccount={() => setTab('account')} onAccountChanged={handleAccountChanged} onTranscript={selectTranscript} />
            </div>
            <div hidden={tab !== 'transcript'}>
              <DouyinTranscriptPane client={client} zh={zh} allowed={canReadText} selected={transcriptSelection} onAccount={() => setTab('account')} onAccountChanged={handleAccountChanged} />
            </div>
          </div>
          {tab === 'cli' ? (
            <div className="douyin-panel">
              <section className="douyin-card">
                <div className="douyin-card-head">
                  <h2>{zh ? '命令行工具' : 'Command line tool'}</h2>
                  <Button variant="secondary" size="compact" busy={updateChecking} disabled={loginBusy || loginChecking || login.status === 'pending' || cancelingLogin || loggingOut} onClick={() => void checkUpdate(true)}>
                    <ArrowClockwiseIcon size={15} aria-hidden="true" />
                    {zh ? '检查更新' : 'Check updates'}
                  </Button>
                </div>
                <dl className="douyin-defs">
                  <div>
                    <dt>{zh ? '版本' : 'Version'}</dt>
                    <dd>{status.version ? `v${status.version}` : zh ? '未知' : 'Unknown'}</dd>
                  </div>
                  <div>
                    <dt>{zh ? '安装来源' : 'Source'}</dt>
                    <dd>{status.managed ? (zh ? 'Astra 受管安装' : 'Managed by Astra') : zh ? '本机已安装' : 'Installed locally'}</dd>
                  </div>
                  {updateInfo?.latestVersion ? (
                    <div>
                      <dt>{zh ? '最新版本' : 'Latest'}</dt>
                      <dd>
                        v{updateInfo.latestVersion}
                        {updateInfo.updateAvailable ? (zh ? '（有可用更新）' : ' (update available)') : zh ? '（已是最新）' : ' (up to date)'}
                      </dd>
                    </div>
                  ) : null}
                </dl>
                {updateInfo?.error ? <p className="douyin-muted">{updateInfo.error}</p> : null}
                {updateInfo?.updateAvailable ? (
                  <div className="douyin-actions">
                    <Button variant="primary" busy={updating} disabled={loginBusy || loginChecking || login.status === 'pending' || cancelingLogin || loggingOut} onClick={() => void updateCli()}>
                      {status.managed ? (zh ? '下载并更新' : 'Download and update') : zh ? '更新到最新版' : 'Update'}
                    </Button>
                  </div>
                ) : null}
              </section>
              <section className="douyin-card">
                <p className="douyin-muted">
                  {zh
                    ? '当前官方 CLI 仅支持已授权信息读取、文案提取、设备登录/退出和自身更新。不支持发布、删除、评论、私信、搜索或下载。'
                    : 'The official CLI supports authorized reads, transcript extraction, device sign-in/out and self-update. It does not support publishing, deleting, comments, direct messages, search or downloads.'}
                </p>
                <div className="douyin-card-head">
                  <h2>{zh ? '官方能力参考' : 'Official capability reference'}</h2>
                </div>
                <p className="douyin-muted" role="status">
                  {capabilities?.availability === 'verified'
                    ? zh
                      ? '本机 CLI 版本与已核实参考一致（1.0.12）。实际权限和接口响应仍以账号为准。'
                      : 'Installed CLI matches the verified reference (1.0.12). Actual permissions and responses depend on the account.'
                    : capabilityError
                      ? zh
                        ? '无法核对本机能力，以下仅为 1.0.12 参考。'
                        : 'Could not verify installed capabilities; the list is reference 1.0.12 only.'
                      : zh
                        ? '以下为 1.0.12 已核实参考；当前安装版本能力未确认。'
                        : 'The list is verified reference 1.0.12; installed capabilities are unconfirmed.'}
                </p>
                <ul className="douyin-command-list">
                  {commandReference
                    .filter((entry) => !capabilities || capabilities.commands.some((command) => command.command === entry.command))
                    .map((entry) => (
                      <li key={entry.command}>
                        <code>
                          <CommandIcon size={13} aria-hidden="true" />
                          douyin-open-cli {entry.command}
                        </code>
                        <span>{zh ? entry.zh : entry.en}</span>
                      </li>
                    ))}
                </ul>
              </section>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
