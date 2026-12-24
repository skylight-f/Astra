import { useEffect, useRef, useState } from 'react';
import type { NativeConversationAppClient } from '../features/workspace/workspaceSupport.js';
import type { CopilotAccountCatalog, CopilotLoginStep } from '../features/codex/codexApiClient.js';
import { codexCapabilitiesChangedEvent } from '../features/codex/codexApiClient.js';
import { openExternalHttpsUrlInMain } from '../appShellBridge.js';
import { Button } from '../ui/Button.js';
import { ModelProviderIdentity } from './ModelProviderIdentity.js';
import { ModelProviderBadge } from '../modelProviderAppearance.js';
import { copyText } from '../ui/clipboard.js';
import { useModelProviderSummary, type ModelProviderSummary } from './modelProviderSummary.js';

/** 模型供应商页内的 GitHub Copilot 账号和设备码登录入口。 */
export function CopilotAccountSettings(props: {
  client: NativeConversationAppClient | null;
  language: 'zh-CN' | 'en-US';
  onChooseModel?: () => Promise<void>;
  choosingModel?: boolean;
  onSummaryChange?: (summary: ModelProviderSummary) => void;
}): React.JSX.Element {
  /** UI 文案随应用语言切换。 */
  const zh = props.language === 'zh-CN';
  /** 目录状态只取当前 SDK 账号的服务端快照。 */
  const [catalog, setCatalog] = useState<CopilotAccountCatalog | null>(null);
  /** 账号读取单独记录加载状态，失败后不能继续显示加载中。 */
  const [accountLoading, setAccountLoading] = useState(Boolean(props.client));
  /** 登录状态绑定服务端不透明 flow 身份。 */
  const [loginId, setLoginId] = useState<string | null>(null);
  /** 登录步骤显示设备码、验证地址和完成结果。 */
  const [step, setStep] = useState<CopilotLoginStep | null>(null);
  /** 用户输入仅用于 SDK 显式要求额外信息的步骤。 */
  const [loginInput, setLoginInput] = useState('');
  /** 复制成功反馈只对应本次设备验证码。 */
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  /** 并发按钮操作共用忙碌状态。 */
  const [busy, setBusy] = useState(false);
  /** 错误只显示当前账号操作的失败原因。 */
  const [error, setError] = useState<string | null>(null);
  /** 卸载时取消尚未完成的授权轮询。 */
  const loginGeneration = useRef(0);
  const pendingLoginRef = useRef<string | null>(null);
  pendingLoginRef.current = loginId && step?.kind !== 'completed' ? loginId : null;

  /** 首次打开设置页时主动读取账户与模型，避免把未知状态显示为未登录。 */
  useEffect(() => {
    if (!props.client) return;
    let active = true;
    setAccountLoading(true);
    setBusy(true);
    void props.client
      .refreshCopilotAccount()
      .then((value) => {
        if (active) setCatalog(value);
      })
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (active) {
          setAccountLoading(false);
          setBusy(false);
        }
      });
    return () => {
      active = false;
    };
  }, [props.client]);

  /** 服务端推进授权期间只轮询同一 flow 的最新结果。 */
  useEffect(() => {
    if (!props.client || !loginId || step?.kind !== 'awaiting') return;
    let active = true;
    const client = props.client;
    let timer: number;
    const poll = async () => {
      try {
        const { step: next } = await client.loadCopilotLoginStep(loginId);
        if (!active) return;
        if (next.kind !== 'awaiting') {
          setStep(next);
          return;
        }
      } catch (cause) {
        if (!active) return;
        setError(cause instanceof Error ? cause.message : String(cause));
      }
      timer = window.setTimeout(poll, 1200);
    };
    timer = window.setTimeout(poll, 1200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [props.client, loginId, step?.kind]);

  /** 轮询结束后独立读取账号，刷新完成前保留本次登录身份。 */
  useEffect(() => {
    if (!props.client || !loginId || !step) return;
    if (step.kind === 'error') {
      setError(step.message ?? (zh ? 'Copilot 登录失败。' : 'Copilot sign-in failed.'));
      setLoginId(null);
      return;
    }
    if (step.kind !== 'completed') return;
    let active = true;
    setError(null);
    void props.client
      .refreshCopilotAccount()
      .then((value) => {
        if (!active) return;
        setCatalog(value);
        if (!value.account?.authenticated) setError(zh ? 'GitHub 授权结束，但 Copilot 尚未登录。' : 'GitHub authorization ended without signing in to Copilot.');
        window.dispatchEvent(new Event(codexCapabilitiesChangedEvent));
      })
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (active) setLoginId(null);
      });
    return () => {
      active = false;
    };
  }, [props.client, loginId, step, zh]);

  /** 退出供应商页时释放未完成的设备码登录。 */
  useEffect(
    () => () => {
      loginGeneration.current += 1;
      if (pendingLoginRef.current) void props.client?.cancelCopilotLogin(pendingLoginRef.current).catch(() => undefined);
    },
    [props.client],
  );

  /** 请求 SDK 开始一次新的 GitHub 授权。 */
  async function beginLogin(): Promise<void> {
    if (!props.client) return;
    setBusy(true);
    setError(null);
    const generation = loginGeneration.current;
    setCopiedCode(null);
    setLoginInput('');
    try {
      const result = await props.client.startCopilotLogin();
      if (generation !== loginGeneration.current) {
        await props.client.cancelCopilotLogin(result.loginId).catch(() => undefined);
        return;
      }
      setLoginId(result.loginId);
      setStep(result.step);
      await openVerificationPage(result.step);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  /** 自动和手动打开共用 SDK 地址，仅为 GitHub 设备授权页附带当前验证码。 */
  async function openVerificationPage(loginStep = step): Promise<void> {
    /** 设备授权地址优先于 SDK 的通用打开链接。 */
    const verificationUri = loginStep?.verificationUri ?? loginStep?.url;
    if (!verificationUri) return;
    setError(null);
    try {
      /** 标准 URL 编码保留 SDK 原有参数，验证码只附加到 GitHub 设备授权页。 */
      const url = new URL(verificationUri);
      if (loginStep?.userCode && url.hostname === 'github.com' && url.pathname === '/login/device') url.searchParams.set('user_code', loginStep.userCode);
      /** Main 进程独立复验 HTTPS 地址后返回系统浏览器的打开结果。 */
      const result = await openExternalHttpsUrlInMain({ astra: window.astra, url: url.href });
      if (result.opened) return;
    } catch {
      // 打开失败后保留验证码与手动入口，用户可以重试本次授权。
    }
    setError(zh ? '无法打开 GitHub 授权页面。' : 'Could not open the GitHub verification page.');
  }

  /** 复用原生及浏览器剪贴板能力，只有写入成功才显示已复制。 */
  async function copyUserCode(): Promise<void> {
    if (!step?.userCode) return;
    setError(null);
    try {
      if (!(await copyText(step.userCode))) throw new Error(zh ? '无法复制验证码。' : 'Could not copy the verification code.');
      setCopiedCode(step.userCode);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  /** 授权页面打开后推进原 flow，等待 SDK 返回完成状态。 */
  async function advanceLogin(): Promise<void> {
    if (!props.client || !loginId) return;
    setError(null);
    try {
      const result = await props.client.advanceCopilotLogin(loginId, step?.kind === 'input-required' ? loginInput : undefined);
      setStep(result.step);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  /** 退出只影响当前 Copilot 账号，不更改 Codex 和自定义模型连接。 */
  async function logout(): Promise<void> {
    if (!props.client) return;
    setBusy(true);
    setError(null);
    try {
      setCatalog(await props.client.logoutCopilotAccount());
      window.dispatchEvent(new Event(codexCapabilitiesChangedEvent));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  /** 用户取消时结束当前 SDK 授权 flow，并恢复登录入口。 */
  async function cancelLogin(): Promise<void> {
    if (!props.client || !loginId) return;
    setBusy(true);
    setError(null);
    const client = props.client;
    const generation = loginGeneration.current;
    try {
      await client.cancelCopilotLogin(loginId);
      if (generation !== loginGeneration.current) return;
      setLoginId(null);
      setStep(null);
      setLoginInput('');
      // 取消本地授权流程不意味着 GitHub 账号一定未登录；重新读取实际状态。
      try {
        const next = await client.refreshCopilotAccount();
        if (generation === loginGeneration.current) {
          setCatalog(next);
          window.dispatchEvent(new Event(codexCapabilitiesChangedEvent));
        }
      } catch {
        if (generation === loginGeneration.current) {
          setCatalog(null);
          setError(zh ? '已取消本次登录，但暂未核对账号状态。请重新打开 Copilot 设置。' : 'Sign-in was cancelled, but account status could not be checked. Reopen Copilot settings.');
        }
      }
    } catch {
      if (generation === loginGeneration.current) {
        setStep({ kind: 'needs-interaction', status: 'cancel-unconfirmed' });
        setError(zh ? '尚未确认取消登录。请重试取消；仍失败时请退出并重新打开 Astra，再检查账号状态。' : 'Cancellation is not confirmed. Retry cancelling; if it still fails, quit and reopen Astra, then check your account.');
      }
    } finally {
      if (generation === loginGeneration.current) setBusy(false);
    }
  }

  /** 当前登录可用模型由账号目录决定，禁用项不展示为可运行。 */
  const availableModels = catalog?.models.filter((model) => model.policy?.state !== 'disabled' && model.policy?.state !== 'unconfigured') ?? [];
  /** 只把官方账户快照中标记为权威预算的数量展示为剩余额度。 */
  const accountQuotas = catalog?.quotas.filter((quota) => quota.observationKind === 'account_snapshot' && quota.acquisitionStatus === 'succeeded' && quota.quantityKind === 'authoritative_budget') ?? [];
  const connected = Boolean(catalog?.account?.authenticated);
  const credentialBlocked = Boolean(loginId && step?.status === 'needs-plaintext-consent');
  const cancelUnconfirmed = Boolean(loginId && step?.status === 'cancel-unconfirmed');
  const blocked = credentialBlocked || cancelUnconfirmed;
  const pending = !blocked && (accountLoading || Boolean(loginId) || (Boolean(props.client) && !catalog && !error));
  useModelProviderSummary(props.onSummaryChange, {
    connected,
    pending,
    models: connected ? availableModels.length : 0,
    attention: credentialBlocked
      ? zh
        ? '安全存储不可用'
        : 'Secure storage unavailable'
      : cancelUnconfirmed || error
        ? zh
          ? 'Copilot 状态异常'
          : 'Copilot status unavailable'
        : catalog && !connected && !pending
          ? zh
            ? 'Copilot 未登录'
            : 'Copilot not signed in'
          : null,
  });
  return (
    <section className="settings-product-section model-setup-account" data-provider="copilot" aria-label={zh ? 'GitHub Copilot 订阅' : 'GitHub Copilot subscription'}>
      <ModelProviderIdentity provider="copilot" name="GitHub Copilot" connected={catalog?.account?.authenticated} busy={accountLoading || Boolean(loginId && !blocked)}>
        {credentialBlocked
          ? zh
            ? '登录受阻 · 安全存储不可用'
            : 'Sign-in blocked · Secure storage unavailable'
          : cancelUnconfirmed
            ? zh
              ? '取消未确认'
              : 'Cancellation unconfirmed'
            : loginId
              ? step?.kind === 'completed'
                ? zh
                  ? '正在刷新账号…'
                  : 'Refreshing account…'
                : zh
                  ? '正在登录…'
                  : 'Signing in…'
              : catalog?.account?.authenticated
                ? zh
                  ? `已登录 · ${catalog.account.login ?? 'GitHub'}`
                  : `Signed in · ${catalog.account.login ?? 'GitHub'}`
                : catalog
                  ? zh
                    ? '未登录'
                    : 'Not signed in'
                  : !props.client
                    ? zh
                      ? '账号状态尚未检查'
                      : 'Account status not checked'
                    : accountLoading
                      ? zh
                        ? '正在读取账号状态…'
                        : 'Loading account status…'
                      : zh
                        ? '暂时无法读取账号状态'
                        : 'Account status is temporarily unavailable'}
      </ModelProviderIdentity>
      <div className="model-setup-actions">
        {catalog?.account?.authenticated ? (
          <Button variant="secondary" disabled={busy} onClick={() => logout()}>
            {zh ? '退出登录' : 'Sign out'}
          </Button>
        ) : (
          <Button variant="secondary" aria-label={zh ? '登录 GitHub Copilot' : 'Sign in to GitHub Copilot'} busy={busy && !accountLoading} disabled={busy || !props.client || Boolean(loginId)} onClick={() => beginLogin()}>
            {props.onChooseModel ? (zh ? '登录 GitHub Copilot' : 'Sign in to GitHub Copilot') : zh ? '登录' : 'Sign in'}
          </Button>
        )}
        {catalog?.account?.authenticated && props.onChooseModel ? (
          <Button variant="secondary" disabled={busy} busy={props.choosingModel} onClick={props.onChooseModel}>
            {zh ? '选择模型' : 'Choose a model'}
          </Button>
        ) : null}
        {loginId && step?.kind !== 'completed' ? (
          <Button variant="secondary" disabled={busy} onClick={() => cancelLogin()}>
            {zh ? '取消登录' : 'Cancel sign-in'}
          </Button>
        ) : null}
      </div>
      {step?.kind === 'device-code' || step?.kind === 'open-url' || step?.kind === 'awaiting' || step?.kind === 'input-required' || step?.kind === 'needs-interaction' ? (
        <div className="codex-update-row" role={blocked ? 'alert' : 'status'} style={{ flexWrap: 'wrap' }}>
          {step.userCode ? (
            <>
              <strong data-astra-selectable="text">{step.userCode}</strong>
              <Button variant="secondary" size="compact" onClick={() => copyUserCode()}>
                {copiedCode === step.userCode ? (zh ? '已复制' : 'Copied') : zh ? '复制验证码' : 'Copy code'}
              </Button>
            </>
          ) : null}
          {step.verificationUri || step.url ? (
            <Button variant="secondary" onClick={() => openVerificationPage()}>
              {zh ? '打开 GitHub 授权页' : 'Open GitHub verification'}
            </Button>
          ) : null}
          {credentialBlocked ? (
            <span>
              {zh
                ? '当前 Copilot SDK 未提供可用的安全凭据存储，并请求将令牌明文保存。Astra 不允许明文保存，请取消本次登录。'
                : 'The current Copilot SDK has no available secure credential storage and requested plaintext token storage. Astra does not allow this. Cancel this sign-in.'}
            </span>
          ) : cancelUnconfirmed ? (
            <span>{zh ? '无法确认本次授权已取消，请重试取消，不要开始新的登录。' : 'Cancellation could not be confirmed. Retry cancelling rather than starting a new sign-in.'}</span>
          ) : step.accounts ? (
            <select aria-label={zh ? '选择账号' : 'Choose account'} value={loginInput} onChange={(event) => setLoginInput(event.target.value)}>
              <option value="">{zh ? '选择账号' : 'Choose account'}</option>
              {step.accounts.map((account) => (
                <option key={account.selectionId} value={account.selectionId}>
                  {account.login} ({account.host})
                </option>
              ))}
            </select>
          ) : step.kind === 'input-required' ? (
            <input aria-label={step.prompt ?? (zh ? '登录信息' : 'Sign-in input')} value={loginInput} onChange={(event) => setLoginInput(event.target.value)} />
          ) : null}
          {blocked ? null : step.kind !== 'awaiting' ? (
            <Button variant="primary" disabled={Boolean(step.accounts && !loginInput)} onClick={() => advanceLogin()}>
              {zh ? '已完成授权' : 'Continue sign-in'}
            </Button>
          ) : (
            <span>{zh ? '正在等待 GitHub 授权…' : 'Waiting for GitHub authorization…'}</span>
          )}
        </div>
      ) : null}
      {catalog?.account?.authenticated && !props.onChooseModel ? (
        <section className="codex-available-models">
          <strong>
            {zh ? '当前可用模型' : 'Available models'} · {availableModels.length}
          </strong>
          <ul>
            {availableModels.map((model) => (
              <li key={model.id}>
                <span className="model-provider-labelled">
                  <ModelProviderBadge sourceId="copilot" />
                  {model.name || model.id}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {catalog?.account?.authenticated && !props.onChooseModel && accountQuotas.length > 0 ? (
        <section className="codex-available-models" aria-label={zh ? 'Copilot 官方额度' : 'Official Copilot quota'}>
          <strong>{zh ? '官方额度' : 'Official quota'}</strong>
          <ul>
            {accountQuotas.map((quota) => (
              <li key={`${quota.service ?? ''}:${quota.quotaId}`}>
                {quota.service ?? quota.quotaId}：{quota.entitledQuantity === -1 ? (zh ? '不限量' : 'Unlimited') : quota.availableQuantity === null ? '—' : `${quota.availableQuantity} / ${quota.entitledQuantity ?? '—'} ${quota.unit}`}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}
