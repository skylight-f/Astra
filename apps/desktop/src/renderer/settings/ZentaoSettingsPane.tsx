import { SettingsSaveStatus } from './useSettingsAutosave.js';
import { useEffect, useRef, useState } from 'react';
import { EyeIcon } from '@phosphor-icons/react/dist/csr/Eye';
import { EyeSlashIcon } from '@phosphor-icons/react/dist/csr/EyeSlash';
import type { SaveZentaoInstanceRequest, ZentaoInstanceRecord, ZentaoInstanceVerifyResult } from '@astra/shared';
import type { DashboardClient } from '../apiClient.js';
import { ThirdPartyInstanceSection, useInstanceEditor } from './ThirdPartyInstanceSection.js';
import { Button } from '../ui/Button.js';
import { ConfirmPopconfirm } from '../ui/ConfirmPopconfirm.js';
import { formatVisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import { JenkinsInstancesSection, type JenkinsClient } from './JenkinsInstancesSection.js';
import { CodeHostingAccounts } from './CodeHostingAccounts.js';
import { RobotInstancesSection, type RobotClient } from './RobotInstancesSection.js';

interface ZentaoInstanceDraft {
  id: string | null;
  baseUrl: string;
  account: string;
  password: string;
}

/** 实例编辑器只使用集成接口；密码读取必须由查看按钮触发。 */
type ZentaoClient = Pick<DashboardClient, 'loadZentaoInstances' | 'createZentaoInstance' | 'updateZentaoInstance' | 'deleteZentaoInstance' | 'clearZentaoInstancePassword' | 'verifyZentaoInstance' | 'revealZentaoInstancePassword'>;

export function ZentaoSettingsPane(props: { language: 'zh-CN' | 'en-US'; client: (ZentaoClient & JenkinsClient & RobotClient & Pick<DashboardClient, 'codeHosting'>) | null }) {
  const zh = props.language === 'zh-CN';
  const [instances, setInstances] = useState<ZentaoInstanceRecord[]>([]);
  const editor = useInstanceEditor(emptyDraft, hidePassword);
  const { draft, setDraft, status, setStatus, busy, creating, draftDirty, saveState, setSaveState, setMessage } = editor;
  const savingRef = useRef(false);
  /** 保存过的密码与替换草稿分开，查看不会导致密码再次写入。 */
  const [revealedPassword, setRevealedPassword] = useState<string | null>(null);
  /** 页面默认遮挡密码，切换实例和保存后恢复遮挡。 */
  const [passwordVisible, setPasswordVisible] = useState(false);
  /** 页面离开或切换实例后丢弃迟到的密码响应。 */
  const passwordRequest = useRef(0);

  useEffect(() => {
    let active = true;
    if (!props.client) {
      setStatus('idle');
      return () => {
        active = false;
      };
    }
    void props.client
      .loadZentaoInstances()
      .then((items) => {
        if (!active) return;
        setInstances(items);
        setStatus('idle');
      })
      .catch((error: unknown) => {
        if (!active) return;
        setMessage(formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en'));
        setStatus('idle');
      });
    return () => {
      active = false;
      passwordRequest.current += 1;
    };
  }, [props.client]);

  const current = draft.id ? (instances.find((instance) => instance.id === draft.id) ?? null) : null;
  const canSave = Boolean(draft.baseUrl.trim());

  /** 展开编辑器时只填入公开账号，密码保持空草稿。 */
  function selectInstance(instance: ZentaoInstanceRecord): void {
    editor.edit({ id: instance.id, baseUrl: instance.host + instance.basePath, account: instance.account, password: '' });
  }

  function hidePassword(): void {
    passwordRequest.current += 1;
    setRevealedPassword(null);
    setPasswordVisible(false);
  }

  /** 主动查看才读取已保存密码，密码不进入消息或错误详情。 */
  async function togglePassword(): Promise<void> {
    if (passwordVisible) {
      hidePassword();
      return;
    }
    if (draft.password || !current?.passwordConfigured) {
      setPasswordVisible(true);
      return;
    }
    if (!props.client || !draft.id || busy) return;
    /** 绑定本次请求与当前编辑器。 */
    const request = ++passwordRequest.current;
    setStatus('revealing');
    try {
      /** 返回值仅保留在当前组件状态。 */
      const result = await props.client.revealZentaoInstancePassword(draft.id);
      if (request !== passwordRequest.current) return;
      setRevealedPassword(result.password);
      setPasswordVisible(true);
      if (result.password === null) setMessage(zh ? '当前实例未保存密码。' : 'No password is saved for this instance.');
    } catch (error) {
      if (request === passwordRequest.current) setMessage(formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en'));
    } finally {
      if (request === passwordRequest.current) setStatus('idle');
    }
  }

  async function reloadInstances(preferredId?: string): Promise<void> {
    if (!props.client) return;
    const items = await props.client.loadZentaoInstances();
    setInstances(items);
    const selected = items.find((instance) => instance.id === preferredId);
    if (selected) selectInstance(selected);
  }

  function buildSaveInput(): SaveZentaoInstanceRequest {
    return {
      baseUrl: draft.baseUrl,
      account: draft.account,
      ...(draft.password.trim() ? { password: draft.password } : {}),
    };
  }

  async function save(): Promise<void> {
    if (!props.client || busy || savingRef.current || !canSave || (!creating && !draftDirty)) return;
    const wasNew = creating;
    savingRef.current = true;
    setSaveState('saving');
    setStatus('saving');
    setMessage(null);
    try {
      const input = buildSaveInput();
      const saved = draft.id ? await props.client.updateZentaoInstance(draft.id, input) : await props.client.createZentaoInstance(input);
      await reloadInstances(saved.id);
      setSaveState('saved');
      const authenticated = saved.authenticationStatus === 'authenticated';
      setMessage(
        wasNew
          ? authenticated
            ? zh
              ? '已创建实例并登录成功。'
              : 'Instance created and signed in.'
            : zh
              ? '已创建实例，但登录验证未通过，请检查账号和密码。'
              : 'Instance created, but sign-in verification failed. Check the account and password.'
          : authenticated
            ? zh
              ? '已保存修改，登录验证通过。'
              : 'Changes saved and sign-in verified.'
            : zh
              ? '已保存修改，但登录验证未通过，请检查账号和密码。'
              : 'Changes saved, but sign-in verification failed. Check the account and password.',
      );
    } catch (error) {
      setSaveState('failed');
      setMessage(formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en'));
    } finally {
      savingRef.current = false;
      setStatus('idle');
    }
  }

  async function verify(id: string): Promise<void> {
    if (!props.client || busy || draftDirty) return;
    setStatus('checking');
    setMessage(null);
    try {
      const result: ZentaoInstanceVerifyResult = await props.client.verifyZentaoInstance(id);
      // 密码存在不代表已登录；网络故障不撤销之前已确认的身份。
      setInstances((items) => items.map((item) => (item.id === id ? { ...item, authenticationStatus: result.ok ? 'authenticated' : result.code === 'network_failed' ? item.authenticationStatus : 'unauthenticated' } : item)));
      setMessage(
        result.ok
          ? zh
            ? '已通过禅道登录验证。'
            : 'ZenTao sign-in verified.'
          : formatVisibleApplicationError({ ...result, cause: result.cause ?? { code: `ASTRA_ZENTAO_${result.code.toUpperCase()}`, message: result.message } }, zh ? 'zh-CN' : 'en'),
      );
    } catch (error) {
      setMessage(formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en'));
    } finally {
      setStatus('idle');
    }
  }

  async function clearPassword(): Promise<void> {
    if (!props.client || !draft.id || busy) return;
    setStatus('saving');
    try {
      await props.client.clearZentaoInstancePassword(draft.id);
      await reloadInstances(draft.id);
      setMessage(zh ? '密码已从钥匙串清除，解析将回退为浏览器登录。' : 'Password cleared from Keychain. Parsing will fall back to browser sign-in.');
    } catch (error) {
      setMessage(formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en'));
    } finally {
      setStatus('idle');
    }
  }

  async function removeInstance(): Promise<void> {
    if (!props.client || !draft.id || busy) return;
    setStatus('deleting');
    try {
      await props.client.deleteZentaoInstance(draft.id);
      const items = await props.client.loadZentaoInstances();
      setInstances(items);
      editor.close();
      setMessage(zh ? '禅道实例已删除。' : 'ZenTao instance deleted.');
    } catch (error) {
      setMessage(formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en'));
    } finally {
      setStatus('idle');
    }
  }

  return (
    <section className="settings-product-pane zentao-settings-pane third-party-settings-pane" aria-label={zh ? '第三方接入' : 'Third-party integrations'}>
      <header className="settings-page-heading">
        <span>
          <h2 className="settings-page-title">{zh ? '第三方接入' : 'Third-party integrations'}</h2>
        </span>
        <SettingsSaveStatus status={saveState} language={props.language} />
      </header>
      {props.client ? <CodeHostingAccounts client={props.client.codeHosting} zh={zh} /> : null}
      <ThirdPartyInstanceSection
        zh={zh}
        title={zh ? '禅道实例' : 'ZenTao instances'}
        emptyText={zh ? '还没有禅道实例。新建后可关联需求和任务。' : 'Add a ZenTao instance to link stories and tasks.'}
        checkLabel={zh ? '验证登录' : 'Verify sign-in'}
        rows={instances.map((instance) => ({
          id: instance.id,
          name: instance.host + instance.basePath,
          detail: instance.account || (zh ? '未配置账号' : 'No account'),
          configured: instance.authenticationStatus === 'authenticated',
          status: instance.authenticationStatus === 'authenticated' ? (zh ? '已登录' : 'Signed in') : instance.passwordConfigured ? (zh ? '未登录 · 密码已保存' : 'Signed out · password saved') : zh ? '未登录' : 'Signed out',
          onEdit: () => selectInstance(instance),
          onCheck: () => verify(instance.id),
        }))}
        editor={editor}
        canSave={canSave}
        onSave={save}
        manageActions={
          <>
            {current?.passwordConfigured ? (
              <Button variant="secondary" size="compact" onClick={() => clearPassword()} disabled={busy}>
                {zh ? '清除密码' : 'Clear password'}
              </Button>
            ) : null}
            <ConfirmPopconfirm
              title={zh ? '删除禅道实例？' : 'Delete ZenTao instance?'}
              description={zh ? '删除后会失去该实例配置，任务解析将回退为浏览器登录或手动填写。' : 'Deleting removes this instance configuration; task parsing falls back to browser sign-in or manual entry.'}
              okText={zh ? '删除' : 'Delete'}
              cancelText={zh ? '取消' : 'Cancel'}
              disabled={busy}
              onConfirm={() => void removeInstance()}
            >
              <Button variant="danger" size="compact" disabled={busy}>
                {zh ? '删除实例' : 'Delete instance'}
              </Button>
            </ConfirmPopconfirm>
          </>
        }
      >
        <div className="model-connection-field-grid third-party-connection-fields">
          <label className="model-connection-wide-field">
            <span>{zh ? '实例地址' : 'Instance URL'}</span>
            <input
              value={draft.baseUrl}
              placeholder="https://zentao.example.com/zentao/"
              onChange={(event) => {
                const baseUrl = event.currentTarget.value;
                setDraft((value) => ({ ...value, baseUrl }));
              }}
            />
          </label>
          <label>
            <span>{zh ? '账号' : 'Account'}</span>
            <input
              autoComplete="off"
              value={draft.account}
              onChange={(event) => {
                const account = event.currentTarget.value;
                setDraft((value) => ({ ...value, account }));
              }}
            />
          </label>
          <label>
            <span>{current?.passwordConfigured ? (zh ? '替换密码' : 'Replace password') : zh ? '密码' : 'Password'}</span>
            <span className="settings-secret-control">
              <input
                type={passwordVisible ? 'text' : 'password'}
                autoComplete="off"
                value={passwordVisible ? (revealedPassword ?? draft.password) : draft.password}
                placeholder={current?.passwordConfigured ? '••••••••' : undefined}
                disabled={!draft.account.trim()}
                onChange={(event) => {
                  const password = event.currentTarget.value;
                  setRevealedPassword(null);
                  setDraft((value) => ({ ...value, password }));
                }}
              />
              <Button
                data-icon-tooltip={passwordVisible ? (zh ? '隐藏密码' : 'Hide password') : zh ? '查看密码' : 'Show password'}
                size="compact"
                aria-label={passwordVisible ? (zh ? '隐藏密码' : 'Hide password') : zh ? '查看密码' : 'Show password'}
                aria-pressed={passwordVisible}
                disabled={!draft.account.trim() || busy}
                busy={status === 'revealing'}
                onClick={() => togglePassword()}
              >
                {passwordVisible ? <EyeSlashIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
              </Button>
            </span>
            {current?.passwordConfigured ? <small>{zh ? '已存入钥匙串，留空保留当前密码。' : 'Saved in Keychain. Leave blank to keep the current password.'}</small> : null}
          </label>
        </div>
      </ThirdPartyInstanceSection>
      <JenkinsInstancesSection language={props.language} client={props.client} />
      <RobotInstancesSection language={props.language} client={props.client} />
    </section>
  );
}

function emptyDraft(): ZentaoInstanceDraft {
  return { id: null, baseUrl: '', account: '', password: '' };
}
