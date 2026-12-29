import { useEffect, useRef, useState } from 'react';
import { EyeIcon } from '@phosphor-icons/react/dist/csr/Eye';
import { EyeSlashIcon } from '@phosphor-icons/react/dist/csr/EyeSlash';
import { isRobotWebhookPlatform, robotWebhookPlatformLabel, robotWebhookPlatformSupportsSigning, robotWebhookPlatforms, type RobotInstanceRecord, type RobotWebhookPlatform, type SaveRobotInstanceRequest } from '@astra/shared';
import type { DashboardClient } from '../apiClient.js';
import { AstraSelect } from '../AstraSelect.js';
import { ThirdPartyInstanceSection, useInstanceEditor } from './ThirdPartyInstanceSection.js';
import { Button } from '../ui/Button.js';
import { ConfirmPopconfirm } from '../ui/ConfirmPopconfirm.js';
import { formatVisibleApplicationError } from '../ui/ApplicationErrorDialog.js';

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
  const editor = useInstanceEditor(emptyDraft, () => {
    hideWebhook();
    hideSecret();
  });
  const { draft, setDraft, status, setStatus, busy, creating, draftDirty, setSaveState, setMessage } = editor;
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

  const current = draft.id ? (instances.find((instance) => instance.id === draft.id) ?? null) : null;
  const signingSupported = robotWebhookPlatformSupportsSigning(draft.platform);
  const canSave = Boolean(draft.name.trim() && (draft.webhookUrl.trim() || current?.webhookConfigured));

  function selectInstance(instance: RobotInstanceRecord): void {
    editor.edit({ id: instance.id, name: instance.name, platform: instance.platform, webhookUrl: '', signingSecret: '' });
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

  async function sendTest(id: string): Promise<void> {
    if (!props.client || busy || draftDirty) return;
    setStatus('checking');
    setMessage(null);
    try {
      await props.client.testRobotInstance(id);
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
      editor.close();
      setMessage(zh ? '机器人实例已删除。' : 'Bot instance deleted.');
    } catch (error) {
      setMessage(formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en'));
    } finally {
      setStatus('idle');
    }
  }

  return (
    <ThirdPartyInstanceSection
      zh={zh}
      title={zh ? '机器人实例' : 'Bot instances'}
      newLabel={zh ? '新建机器人' : 'New bot'}
      description={zh ? 'Webhook 与签名密钥保存在本机钥匙串，自动化可通过 astra_robot 发送消息。' : 'The Webhook and signing secret stay in your local Keychain. Automations can send messages with astra_robot.'}
      checkConfirmation={{
        title: zh ? '发送测试消息？' : 'Send a test message?',
        description: zh ? '将向该机器人 Webhook 真实发送一条测试消息。' : 'A real test message will be sent to this bot Webhook.',
        okText: zh ? '发送' : 'Send',
      }}
      emptyText={zh ? '还没有机器人实例。' : 'No bot instances yet.'}
      checkLabel={zh ? '发送测试消息' : 'Send test message'}
      rows={instances.map((instance) => ({
        id: instance.id,
        name: instance.name,
        detail: [zh ? robotWebhookPlatformLabel(instance.platform) : instance.platform, instance.webhookOrigin].filter(Boolean).join(' · '),
        configured: instance.webhookConfigured,
        status: instance.webhookConfigured ? (instance.signingSecretConfigured ? (zh ? '已配置 · 已签名' : 'Configured · signed') : zh ? '已配置 · 未签名' : 'Configured · unsigned') : zh ? '未配置 Webhook' : 'Webhook missing',
        onEdit: () => selectInstance(instance),
        onCheck: instance.webhookConfigured ? () => sendTest(instance.id) : undefined,
      }))}
      editor={editor}
      canSave={canSave}
      onSave={save}
      manageActions={
        <>
          {current?.signingSecretConfigured ? (
            <Button variant="secondary" size="compact" onClick={() => void clearSigningSecret()} disabled={busy}>
              {zh ? '清除签名密钥' : 'Clear signing secret'}
            </Button>
          ) : null}
          <ConfirmPopconfirm
            title={zh ? '删除机器人实例？' : 'Delete bot instance?'}
            description={zh ? '删除后会移除该实例配置和保存的 Webhook 地址、签名密钥，自动化执行将无法再使用它。' : 'Deleting removes this instance configuration, Webhook URL, and signing secret; automations can no longer use it.'}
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
              editor.resetFeedback();
              setDraft((currentDraft) => ({ ...currentDraft, platform: value }));
            }}
          />
        </label>
        <label className={signingSupported ? undefined : 'model-connection-wide-field'}>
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
            <small>{zh ? '已存入钥匙串，留空保留当前地址。' : 'Saved in Keychain. Leave blank to keep the current URL.'}</small>
          ) : (
            <small>{zh ? '从机器人设置中复制完整的 Webhook 地址。' : 'Copy the full Webhook URL from the bot settings.'}</small>
          )}
          {!signingSupported ? <small>{zh ? '企业微信机器人不需要签名密钥。' : 'WeCom bots do not use a signing secret.'}</small> : null}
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
              <small>{zh ? '已存入钥匙串，留空保留当前密钥。' : 'Saved in Keychain. Leave blank to keep the current secret.'}</small>
            ) : (
              <small>{zh ? '开启「加签」时填写，留空将不附加签名。' : 'Leave blank to send unsigned messages.'}</small>
            )}
          </label>
        ) : null}
      </div>
    </ThirdPartyInstanceSection>
  );
}

function emptyDraft(): RobotInstanceDraft {
  return { id: null, name: '', platform: 'dingtalk', webhookUrl: '', signingSecret: '' };
}
