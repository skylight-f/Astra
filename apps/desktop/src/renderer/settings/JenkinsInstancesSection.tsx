import { useEffect, useRef, useState } from 'react';
import { EyeIcon } from '@phosphor-icons/react/dist/csr/Eye';
import { EyeSlashIcon } from '@phosphor-icons/react/dist/csr/EyeSlash';
import type { JenkinsInstanceRecord, JenkinsInstanceVerifyResult, SaveJenkinsInstanceRequest } from '@astra/shared';
import type { DashboardClient } from '../apiClient.js';
import { ThirdPartyInstanceSection, useInstanceEditor } from './ThirdPartyInstanceSection.js';
import { Button } from '../ui/Button.js';
import { ConfirmPopconfirm } from '../ui/ConfirmPopconfirm.js';
import { formatVisibleApplicationError } from '../ui/ApplicationErrorDialog.js';

interface JenkinsInstanceDraft {
  id: string | null;
  baseUrl: string;
  account: string;
  token: string;
}

/** Jenkins 实例编辑器只使用集成接口；API Token 读取必须由查看按钮触发。 */
export type JenkinsClient = Pick<DashboardClient, 'loadJenkinsInstances' | 'createJenkinsInstance' | 'updateJenkinsInstance' | 'deleteJenkinsInstance' | 'clearJenkinsInstanceToken' | 'verifyJenkinsInstance' | 'revealJenkinsInstanceToken'>;

/** 与禅道实例共用「第三方接入」设置页的列表、编辑器和钥匙串凭据流程。 */
export function JenkinsInstancesSection(props: { language: 'zh-CN' | 'en-US'; client: JenkinsClient | null }) {
  const zh = props.language === 'zh-CN';
  const [instances, setInstances] = useState<JenkinsInstanceRecord[]>([]);
  const editor = useInstanceEditor(emptyDraft, hideToken);
  const { draft, setDraft, status, setStatus, busy, creating, draftDirty, setSaveState, setMessage } = editor;
  const savingRef = useRef(false);
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [tokenVisible, setTokenVisible] = useState(false);
  const tokenRequest = useRef(0);

  useEffect(() => {
    let active = true;
    if (!props.client) {
      setStatus('idle');
      return () => {
        active = false;
      };
    }
    void props.client
      .loadJenkinsInstances()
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
      tokenRequest.current += 1;
    };
  }, [props.client]);

  const current = draft.id ? (instances.find((instance) => instance.id === draft.id) ?? null) : null;
  const canSave = Boolean(draft.baseUrl.trim() && draft.account.trim() && (draft.token.trim() || current?.tokenConfigured));

  function selectInstance(instance: JenkinsInstanceRecord): void {
    editor.edit({ id: instance.id, baseUrl: instance.baseUrl, account: instance.account, token: '' });
  }

  function hideToken(): void {
    tokenRequest.current += 1;
    setRevealedToken(null);
    setTokenVisible(false);
  }

  async function toggleToken(): Promise<void> {
    if (tokenVisible) {
      hideToken();
      return;
    }
    if (draft.token || !current?.tokenConfigured) {
      setTokenVisible(true);
      return;
    }
    if (!props.client || !draft.id || busy) return;
    const request = ++tokenRequest.current;
    setStatus('revealing');
    try {
      const result = await props.client.revealJenkinsInstanceToken(draft.id);
      if (request !== tokenRequest.current) return;
      setRevealedToken(result.token);
      setTokenVisible(true);
      if (result.token === null) setMessage(zh ? '当前实例未保存 API Token。' : 'No API token is saved for this instance.');
    } catch (error) {
      if (request === tokenRequest.current) setMessage(formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en'));
    } finally {
      if (request === tokenRequest.current) setStatus('idle');
    }
  }

  async function reloadInstances(preferredId?: string): Promise<void> {
    if (!props.client) return;
    const items = await props.client.loadJenkinsInstances();
    setInstances(items);
    const selected = items.find((instance) => instance.id === preferredId);
    if (selected) selectInstance(selected);
  }

  function buildSaveInput(): SaveJenkinsInstanceRequest {
    return {
      baseUrl: draft.baseUrl,
      account: draft.account,
      ...(draft.token.trim() ? { token: draft.token } : {}),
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
      const saved = draft.id ? await props.client.updateJenkinsInstance(draft.id, input) : await props.client.createJenkinsInstance(input);
      await reloadInstances(saved.id);
      setSaveState('saved');
      const connected = saved.authenticationStatus === 'authenticated';
      setMessage(
        wasNew
          ? connected
            ? zh
              ? '已创建实例并连接成功。'
              : 'Instance created and connected.'
            : zh
              ? '已创建实例，但连接验证未通过，请检查地址与凭据。'
              : 'Instance created, but connection verification failed. Check the URL and credentials.'
          : connected
            ? zh
              ? '已保存修改，连接验证通过。'
              : 'Changes saved and connection verified.'
            : zh
              ? '已保存修改，但连接验证未通过，请检查地址与凭据。'
              : 'Changes saved, but connection verification failed. Check the URL and credentials.',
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
      const result: JenkinsInstanceVerifyResult = await props.client.verifyJenkinsInstance(id);
      setInstances((items) => items.map((item) => (item.id === id ? { ...item, authenticationStatus: result.ok ? 'authenticated' : result.code === 'network_failed' ? item.authenticationStatus : 'unauthenticated' } : item)));
      setMessage(
        result.ok
          ? zh
            ? '已通过 Jenkins 连接验证。'
            : 'Jenkins connection verified.'
          : formatVisibleApplicationError({ ...result, cause: result.cause ?? { code: `ASTRA_JENKINS_${result.code.toUpperCase()}`, message: result.message } }, zh ? 'zh-CN' : 'en'),
      );
    } catch (error) {
      setMessage(formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en'));
    } finally {
      setStatus('idle');
    }
  }

  async function clearToken(): Promise<void> {
    if (!props.client || !draft.id || busy) return;
    setStatus('saving');
    try {
      await props.client.clearJenkinsInstanceToken(draft.id);
      await reloadInstances(draft.id);
      setMessage(zh ? 'API Token 已从钥匙串清除，相关 Jenkins 命令将无法执行。' : 'API token cleared from Keychain; Jenkins commands cannot run without it.');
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
      await props.client.deleteJenkinsInstance(draft.id);
      const items = await props.client.loadJenkinsInstances();
      setInstances(items);
      editor.close();
      setMessage(zh ? 'Jenkins 实例已删除。' : 'Jenkins instance deleted.');
    } catch (error) {
      setMessage(formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en'));
    } finally {
      setStatus('idle');
    }
  }

  return (
    <ThirdPartyInstanceSection
      zh={zh}
      title={zh ? 'Jenkins 实例' : 'Jenkins instances'}
      emptyText={zh ? '还没有 Jenkins 实例。新建后可在命令中心使用。' : 'Add a Jenkins instance to use it in the command center.'}
      checkLabel={zh ? '验证连接' : 'Verify connection'}
      rows={instances.map((instance) => ({
        id: instance.id,
        name: instance.baseUrl,
        detail: instance.account || (zh ? '未配置用户名' : 'No username'),
        configured: instance.authenticationStatus === 'authenticated',
        status: instance.authenticationStatus === 'authenticated' ? (zh ? '已连接' : 'Connected') : instance.tokenConfigured ? (zh ? '未连接 · Token 已保存' : 'Disconnected · token saved') : zh ? '未配置凭据' : 'Not configured',
        onEdit: () => selectInstance(instance),
        onCheck: () => verify(instance.id),
      }))}
      editor={editor}
      canSave={canSave}
      onSave={save}
      manageActions={
        <>
          {current?.tokenConfigured ? (
            <Button variant="secondary" size="compact" onClick={() => void clearToken()} disabled={busy}>
              {zh ? '清除 Token' : 'Clear token'}
            </Button>
          ) : null}
          <ConfirmPopconfirm
            title={zh ? '删除 Jenkins 实例？' : 'Delete Jenkins instance?'}
            description={zh ? '删除后会移除该实例配置和保存的 API Token，相关 Jenkins 命令将无法再使用它。' : 'Deleting removes this instance configuration and saved API token; Jenkins commands can no longer use it.'}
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
            placeholder="http://jenkins.example.com:8080"
            onChange={(event) => {
              const baseUrl = event.currentTarget.value;
              setDraft((value) => ({ ...value, baseUrl }));
            }}
          />
        </label>
        <label>
          <span>{zh ? '用户名' : 'Username'}</span>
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
          <span>{current?.tokenConfigured ? (zh ? '替换 API Token' : 'Replace API token') : zh ? 'API Token' : 'API token'}</span>
          <span className="settings-secret-control">
            <input
              type={tokenVisible ? 'text' : 'password'}
              autoComplete="off"
              value={tokenVisible ? (revealedToken ?? draft.token) : draft.token}
              placeholder={current?.tokenConfigured ? '••••••••' : undefined}
              disabled={!draft.account.trim()}
              onChange={(event) => {
                const token = event.currentTarget.value;
                setRevealedToken(null);
                setDraft((value) => ({ ...value, token }));
              }}
            />
            <Button
              data-icon-tooltip={tokenVisible ? (zh ? '隐藏 API Token' : 'Hide API token') : zh ? '查看 API Token' : 'Show API token'}
              size="compact"
              aria-label={tokenVisible ? (zh ? '隐藏 API Token' : 'Hide API token') : zh ? '查看 API Token' : 'Show API token'}
              aria-pressed={tokenVisible}
              disabled={!draft.account.trim() || busy}
              busy={status === 'revealing'}
              onClick={() => void toggleToken()}
            >
              {tokenVisible ? <EyeSlashIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
            </Button>
          </span>
          {current?.tokenConfigured ? (
            <small>{zh ? '已保存在钥匙串；留空保留当前 Token，输入新 Token 可替换。' : 'Saved in Keychain. Leave blank to keep the current token.'}</small>
          ) : (
            <small>{zh ? '可在 Jenkins 个人设置中生成 API Token。' : 'Generate an API token in Jenkins user settings.'}</small>
          )}
        </label>
      </div>
    </ThirdPartyInstanceSection>
  );
}

function emptyDraft(): JenkinsInstanceDraft {
  return { id: null, baseUrl: '', account: '', token: '' };
}
