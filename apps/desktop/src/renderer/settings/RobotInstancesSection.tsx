import { useEffect, useRef, useState } from 'react';
import { EyeIcon } from '@phosphor-icons/react/dist/csr/Eye';
import { EyeSlashIcon } from '@phosphor-icons/react/dist/csr/EyeSlash';
import { isRobotWebhookPlatform, robotWebhookPlatformLabel, robotWebhookPlatformSupportsSigning, robotWebhookPlatforms, type RobotInstanceRecord, type RobotWebhookPlatform, type SaveRobotInstanceRequest } from '@astra/shared';
import type { DashboardClient } from '../apiClient.js';
import { AstraSelect } from '../AstraSelect.js';
import { Button } from '../ui/Button.js';
import { ConfirmPopconfirm } from '../ui/ConfirmPopconfirm.js';
import { formatVisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import type { SettingsSaveState } from './useSettingsAutosave.js';

interface RobotInstanceDraft {
  id: string | null;
  name: string;
  platform: RobotWebhookPlatform;
  webhookUrl: string;
  signingSecret: string;
}

/** 机器人实例编辑器只使用集成接口；Webhook 与签名密钥读取必须由查看按钮触发。 */
export type RobotClient = Pick<
  DashboardClient,
  'loadRobotInstances' | 'createRobotInstance' | 'updateRobotInstance' | 'deleteRobotInstance' | 'clearRobotInstanceSigningSecret' | 'revealRobotInstanceWebhookUrl' | 'revealRobotInstanceSigningSecret' | 'testRobotInstance'
>;

/** 与禅道、Jenkins 实例共用「第三方接入」设置页的列表、编辑器与钥匙串凭据流程。 */
export function RobotInstancesSection(props: { language: 'zh-CN' | 'en-US'; client: RobotClient | null }) {
  const zh = props.language === 'zh-CN';
  const [instances, setInstances] = useState<RobotInstanceRecord[]>([]);
  const [draft, setDraft] = useState<RobotInstanceDraft>(() => emptyDraft());
  const [status, setStatus] = useState<'loading' | 'idle' | 'saving' | 'deleting' | 'testing' | 'revealing' | 'clearing'>('loading');
  const [message, setMessage] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SettingsSaveState>('idle');
  const savedDraft = useRef('');
  const savingRef = useRef(false);
  const [revealedWebhook, setRevealedWebhook] = useState<string | null>(null);
  const [webhookVisible, setWebhookVisible] = useState(false);
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);
  const [secretVisible, setSecretVisible] = useState(false);
  const webhookRequest = useRef(0);
  const secretRequest = useRef(0);

  useEffect(() => {
    let active = true;
    if (!props.client) {
      setStatus('idle');
      return () => {
        active = false;
      };
    }
    void props.client
      .loadRobotInstances()
      .then((items) => {
        if (!active) return;
        setInstances(items);
        if (items[0]) selectInstance(items[0]);
        setStatus('idle');
      })
      .catch((error: unknown) => {
        if (!active) return;
        setMessage(formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en'));
        setStatus('idle');
      });
    return () => {
      active = false;
      webhookRequest.current += 1;
      secretRequest.current += 1;
    };
  }, [props.client]);

  const busy = status !== 'idle';
  const current = draft.id ? (instances.find((instance) => instance.id === draft.id) ?? null) : null;
  const creating = draft.id === null;
  const signingSupported = robotWebhookPlatformSupportsSigning(draft.platform);
  const draftDirty = !creating && JSON.stringify(draft) !== savedDraft.current;
  const canSave = Boolean(draft.name.trim() && (draft.webhookUrl.trim() || '' || current?.webhookConfigured));

  function selectInstance(instance: RobotInstanceRecord): void {
    hideWebhook();
    hideSecret();
    const next: RobotInstanceDraft = { id: instance.id, name: instance.name, platform: instance.platform, webhookUrl: '', signingSecret: '' };
    savedDraft.current = JSON.stringify(next);
    setDraft(next);
    setSaveState('idle');
    setMessage(null);
  }

  function startNew(): void {
    hideWebhook();
    hideSecret();
    savedDraft.current = '';
    setDraft(emptyDraft());
    setSaveState('idle');
    setMessage(null);
  }

  function cancelNew(): void {
    const first = instances[0];
    if (first) selectInstance(first);
  }

  function hideWebhook(): void {
    webhookRequest.current += 1;
    setRevealedWebhook(null);
    setWebhookVisible(false);
  }

  function hideSecret(): void {
    secretRequest.current += 1;
    setRevealedSecret(null);
    setSecretVisible(false);
  }

  async function toggleWebhook(): Promise<void> {
    if (webhookVisible) {
      hideWebhook();
      return;
    }
    if (draft.webhookUrl || !current?.webhookConfigured) {
      setWebhookVisible(true);
      return;
    }
    if (!props.client || !draft.id || busy) return;
    const request = ++webhookRequest.current;
    setStatus('revealing');
    try {
      const result = await props.client.revealRobotInstanceWebhookUrl(draft.id);
      if (request !== webhookRequest.current) return;
      setRevealedWebhook(result.webhookUrl);
      setWebhookVisible(true);
      if (result.webhookUrl === null) setMessage(zh ? '当前实例未保存 Webhook 地址。' : 'No Webhook URL is saved for this instance.');
    } catch (error) {
      if (request === webhookRequest.current) setMessage(formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en'));
    } finally {
      if (request === webhookRequest.current) setStatus('idle');
    }
  }

  async function toggleSecret(): Promise<void> {
    if (secretVisible) {
      hideSecret();
      return;
    }
    if (draft.signingSecret || !current?.signingSecretConfigured) {
      setSecretVisible(true);
      return;
    }
    if (!props.client || !draft.id || busy) return;
    const request = ++secretRequest.current;
    setStatus('revealing');
    try {
      const result = await props.client.revealRobotInstanceSigningSecret(draft.id);
      if (request !== secretRequest.current) return;
      setRevealedSecret(result.signingSecret);
      setSecretVisible(true);
      if (result.signingSecret === null) setMessage(zh ? '当前实例未保存签名密钥。' : 'No signing secret is saved for this instance.');
    } catch (error) {
      if (request === secretRequest.current) setMessage(formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en'));
    } finally {
      if (request === secretRequest.current) setStatus('idle');
    }
  }

  async function reloadInstances(preferredId?: string): Promise<void> {
    if (!props.client) return;
    const items = await props.client.loadRobotInstances();
    setInstances(items);
    const selected = items.find((instance) => instance.id === preferredId);
    if (selected) selectInstance(selected);
  }

  function buildSaveInput(): SaveRobotInstanceRequest {
    return {
      name: draft.name,
      platform: draft.platform,
      ...(draft.webhookUrl.trim() ? { webhookUrl: draft.webhookUrl } : {}),
      ...(signingSupported && draft.signingSecret.trim() ? { signingSecret: draft.signingSecret } : {}),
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
      const saved = draft.id ? await props.client.updateRobotInstance(draft.id, input) : await props.client.createRobotInstance(input);
      await reloadInstances(saved.id);
      setSaveState('saved');
      setMessage(wasNew ? (zh ? '已创建机器人实例。' : 'Bot instance created.') : zh ? '已保存机器人实例修改。' : 'Bot instance changes saved.');
    } catch (error) {
      setSaveState('failed');
      setMessage(formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en'));
    } finally {
      savingRef.current = false;
      setStatus('idle');
    }
  }

  async function sendTest(): Promise<void> {
    if (!props.client || !draft.id || busy || draftDirty) return;
    setStatus('testing');
    setMessage(null);
    try {
      await props.client.testRobotInstance(draft.id);
      setMessage(zh ? '测试消息已发送到该机器人 Webhook。' : 'Test message sent to the bot Webhook.');
    } catch (error) {
      setMessage(formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en'));
    } finally {
      setStatus('idle');
    }
  }

  async function clearSigningSecret(): Promise<void> {
    if (!props.client || !draft.id || busy) return;
    setStatus('clearing');
    try {
      await props.client.clearRobotInstanceSigningSecret(draft.id);
      await reloadInstances(draft.id);
      setMessage(zh ? '签名密钥已从钥匙串清除，该机器人后续消息将不再签名。' : 'Signing secret cleared from Keychain; future messages will not be signed.');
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
      await props.client.deleteRobotInstance(draft.id);
      const items = await props.client.loadRobotInstances();
      setInstances(items);
      hideWebhook();
      hideSecret();
      if (items[0]) selectInstance(items[0]);
      else {
        savedDraft.current = '';
        setDraft(emptyDraft());
        setSaveState('idle');
      }
      setMessage(zh ? '机器人实例已删除。' : 'Bot instance deleted.');
    } catch (error) {
      setMessage(formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en'));
    } finally {
      setStatus('idle');
    }
  }

  return (
    <section className="third-party-instance-section" aria-label={zh ? '机器人实例' : 'Bot instances'}>
      <header className="settings-section-heading model-connections-heading">
        <span>
          <strong>{zh ? '机器人实例' : 'Bot instances'}</strong>
        </span>
        {status !== 'loading' && instances.length > 0 ? (
          <Button variant="secondary" size="compact" onClick={() => (creating ? cancelNew() : startNew())} disabled={busy}>
            {creating ? (zh ? '取消新建' : 'Cancel') : zh ? '新建机器人' : 'New bot'}
          </Button>
        ) : null}
      </header>
      <p className="third-party-instance-empty">
        {zh ? '在机器本地保存机器人 Webhook 与签名密钥；自动化执行时可通过 astra_robot 工具发送消息。' : 'Save the bot Webhook and signing secret locally on this machine so automations can send messages through the astra_robot tool.'}
      </p>

      <div className={instances.length === 0 ? 'model-connections-layout is-empty' : 'model-connections-layout'}>
        {instances.length === 0 ? null : (
          <nav className="model-connection-list" aria-label={zh ? '机器人实例列表' : 'Bot instance list'}>
            {instances.map((instance) => (
              <Button unstyled key={instance.id} type="button" className={draft.id === instance.id ? 'selected' : ''} aria-current={draft.id === instance.id ? 'true' : undefined} disabled={busy} onClick={() => selectInstance(instance)}>
                <span>
                  <strong>{instance.name}</strong>
                  <small>
                    {zh ? robotWebhookPlatformLabel(instance.platform) : instance.platform}
                    {instance.webhookOrigin ? ` · ${instance.webhookOrigin}` : ''}
                  </small>
                </span>
                <em data-configured={instance.webhookConfigured || undefined}>
                  {instance.webhookConfigured ? (instance.signingSecretConfigured ? (zh ? '已配置 · 已签名' : 'Configured · signed') : zh ? '已配置 · 未签名' : 'Configured · unsigned') : zh ? '未配置 Webhook' : 'Webhook missing'}
                </em>
              </Button>
            ))}
          </nav>
        )}

        <fieldset
          onInput={() => {
            setSaveState('idle');
            setMessage(null);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return;
            event.preventDefault();
            void save();
          }}
          disabled={busy}
          className="model-connection-editor"
          aria-label={zh ? '机器人实例编辑器' : 'Bot instance editor'}
        >
          {instances.length === 0 ? (
            <p className="third-party-instance-empty">
              {status === 'loading'
                ? zh
                  ? '正在读取机器人实例…'
                  : 'Loading bot instances…'
                : zh
                  ? '还没有机器人实例，填写名称、平台和 Webhook 地址创建第一个实例。'
                  : 'No bot instances yet. Fill in the name, platform, and Webhook URL to create one.'}
            </p>
          ) : null}
          <div className="model-connection-field-grid">
            <label>
              <span>{zh ? '实例名称' : 'Instance name'}</span>
              <input
                autoComplete="off"
                maxLength={120}
                value={draft.name}
                onChange={(event) => {
                  const name = event.currentTarget.value;
                  setDraft((value) => ({ ...value, name }));
                }}
              />
            </label>
            <label>
              <span>{zh ? '机器人平台' : 'Bot platform'}</span>
              <AstraSelect
                size="regular"
                ariaLabel={zh ? '机器人平台' : 'Bot platform'}
                value={draft.platform}
                options={robotWebhookPlatforms.map((platform) => ({ value: platform, label: zh ? robotWebhookPlatformLabel(platform) : platform }))}
                searchable={false}
                onChange={(value) => {
                  if (!isRobotWebhookPlatform(value)) return;
                  hideSecret();
                  setDraft((currentDraft) => ({ ...currentDraft, platform: value }));
                }}
              />
            </label>
            <label className="model-connection-wide-field">
              <span>{current?.webhookConfigured ? (zh ? '替换 Webhook 地址' : 'Replace Webhook URL') : zh ? 'Webhook 地址' : 'Webhook URL'}</span>
              <span className="settings-secret-control">
                <input
                  type={webhookVisible ? 'text' : 'password'}
                  autoComplete="off"
                  value={webhookVisible ? (revealedWebhook ?? draft.webhookUrl) : draft.webhookUrl}
                  placeholder={current?.webhookConfigured ? '••••••••' : 'https://oapi.dingtalk.com/robot/send?access_token=...'}
                  onChange={(event) => {
                    const webhookUrl = event.currentTarget.value;
                    setRevealedWebhook(null);
                    setDraft((value) => ({ ...value, webhookUrl }));
                  }}
                />
                <Button
                  data-icon-tooltip={webhookVisible ? (zh ? '隐藏 Webhook 地址' : 'Hide Webhook URL') : zh ? '查看 Webhook 地址' : 'Show Webhook URL'}
                  size="compact"
                  aria-label={webhookVisible ? (zh ? '隐藏 Webhook 地址' : 'Hide Webhook URL') : zh ? '查看 Webhook 地址' : 'Show Webhook URL'}
                  aria-pressed={webhookVisible}
                  disabled={busy}
                  busy={status === 'revealing'}
                  onClick={() => void toggleWebhook()}
                >
                  {webhookVisible ? <EyeSlashIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
                </Button>
              </span>
              {current?.webhookConfigured ? (
                <small>{zh ? '已保存在钥匙串；留空保留当前地址，输入新地址可替换。' : 'Saved in Keychain; leave blank to keep the current URL or enter a new one to replace it.'}</small>
              ) : (
                <small>{zh ? '从机器人设置中复制完整 Webhook 地址；地址和密钥只保存在本机钥匙串。' : 'Copy the complete Webhook URL from the bot settings; the URL and secret stay in the local Keychain.'}</small>
              )}
            </label>
            {signingSupported ? (
              <label>
                <span>{current?.signingSecretConfigured ? (zh ? '替换签名密钥' : 'Replace signing secret') : zh ? '签名密钥' : 'Signing secret'}</span>
                <span className="settings-secret-control">
                  <input
                    type={secretVisible ? 'text' : 'password'}
                    autoComplete="off"
                    value={secretVisible ? (revealedSecret ?? draft.signingSecret) : draft.signingSecret}
                    placeholder={current?.signingSecretConfigured ? '••••••••' : undefined}
                    onChange={(event) => {
                      const signingSecret = event.currentTarget.value;
                      setRevealedSecret(null);
                      setDraft((value) => ({ ...value, signingSecret }));
                    }}
                  />
                  <Button
                    data-icon-tooltip={secretVisible ? (zh ? '隐藏签名密钥' : 'Hide signing secret') : zh ? '查看签名密钥' : 'Show signing secret'}
                    size="compact"
                    aria-label={secretVisible ? (zh ? '隐藏签名密钥' : 'Hide signing secret') : zh ? '查看签名密钥' : 'Show signing secret'}
                    aria-pressed={secretVisible}
                    disabled={busy}
                    busy={status === 'revealing'}
                    onClick={() => void toggleSecret()}
                  >
                    {secretVisible ? <EyeSlashIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
                  </Button>
                </span>
                {current?.signingSecretConfigured ? (
                  <small>{zh ? '已保存在钥匙串；留空保留当前密钥，输入新密钥可替换。' : 'Saved in Keychain; leave blank to keep the current secret or enter a new one to replace it.'}</small>
                ) : (
                  <small>{zh ? '机器人开启「加签」时填写；留空则发送时不附加签名。' : 'Enter when signing is enabled on the bot; leave blank to send unsigned messages.'}</small>
                )}
              </label>
            ) : (
              <p className="third-party-instance-empty">{zh ? '企业微信机器人不需要签名密钥。' : 'WeCom bots do not use a signing secret.'}</p>
            )}
          </div>

          <footer className="model-connection-actions">
            {draftDirty ? (
              <span className="third-party-save-hint" data-state="dirty" role="status">
                {zh ? '有未保存修改' : 'Unsaved changes'}
              </span>
            ) : saveState === 'saved' ? (
              <span className="third-party-save-hint" data-state="saved" role="status">
                {zh ? '已保存' : 'Saved'}
              </span>
            ) : null}
            {creating ? (
              <Button variant="primary" size="compact" onClick={() => void save()} disabled={busy || !canSave}>
                {saveState === 'failed' ? (zh ? '重试创建' : 'Retry create') : zh ? '创建实例' : 'Create instance'}
              </Button>
            ) : (
              <Button variant="primary" size="compact" onClick={() => void save()} disabled={busy || !draftDirty || !canSave}>
                {saveState === 'failed' ? (zh ? '重试保存' : 'Retry save') : zh ? '保存修改' : 'Save changes'}
              </Button>
            )}
            {draft.id && current?.webhookConfigured ? (
              <ConfirmPopconfirm
                title={zh ? '发送测试消息？' : 'Send a test message?'}
                description={zh ? '将向该机器人 Webhook 真实发送一条测试消息。' : 'A real test message will be sent to this bot Webhook.'}
                okText={zh ? '发送' : 'Send'}
                cancelText={zh ? '取消' : 'Cancel'}
                disabled={busy || draftDirty}
                onConfirm={() => void sendTest()}
              >
                <Button variant="secondary" size="compact" disabled={busy || draftDirty} busy={status === 'testing'}>
                  {zh ? '发送测试消息' : 'Send test message'}
                </Button>
              </ConfirmPopconfirm>
            ) : null}
            {draft.id && current?.signingSecretConfigured ? (
              <Button variant="secondary" size="compact" onClick={() => void clearSigningSecret()} disabled={busy}>
                {zh ? '清除签名密钥' : 'Clear signing secret'}
              </Button>
            ) : null}
            {draft.id ? (
              <ConfirmPopconfirm
                title={zh ? '删除机器人实例？' : 'Delete bot instance?'}
                description={zh ? '删除后会移除该实例配置和保存的 Webhook 地址、签名密钥，自动化执行将无法再使用它。' : 'Deleting removes this instance configuration, Webhook URL, and signing secret; automations can no longer use it.'}
                okText={zh ? '删除' : 'Delete'}
                cancelText={zh ? '取消' : 'Cancel'}
                disabled={busy}
                onConfirm={() => void removeInstance()}
              >
                <Button variant="secondary" size="compact" disabled={busy}>
                  {zh ? '删除实例' : 'Delete instance'}
                </Button>
              </ConfirmPopconfirm>
            ) : null}
          </footer>

          {message ? (
            <p className="model-connection-message" role="status">
              {message}
            </p>
          ) : null}
        </fieldset>
      </div>
    </section>
  );
}

function emptyDraft(): RobotInstanceDraft {
  return { id: null, name: '', platform: 'dingtalk', webhookUrl: '', signingSecret: '' };
}
