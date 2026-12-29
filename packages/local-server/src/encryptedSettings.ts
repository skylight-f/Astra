import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scrypt } from 'node:crypto';
import { modelConnectionSecretAccount, normalizeStoredModelConnections } from '@astra/ai-runtime';
import { isEncryptedSettingsFile, jenkinsSecretAccount, parseRobotWebhookUrl, robotSigningSecretAccount, robotWebhookSecretAccount, zentaoSecretAccount, type EncryptedSettingsFile } from '@astra/shared';
import type { SettingRepository } from '@astra/storage';
import type { ImportLocalSettingsBody, LocalSettingsExportSnapshot } from './localServerSettingsNormalization.js';
import { modelConnectionsSettingKey, pricingSecretAccount } from './modelConnectionService.js';
import type { exportConfiguration, planConfigurationImport } from './portableConfiguration.js';
import type { SecretStore } from './securityCore.js';

type Configuration = ReturnType<typeof exportConfiguration>;
type Additions = ReturnType<typeof planConfigurationImport>['additions'];
type Credentials = Record<string, string>;

function deriveKey(password: unknown, salt: Buffer) {
  if (typeof password !== 'string' || password.trim().length < 8 || password.length > 1024) throw new Error('密码长度应为 8 至 1024 个字符。');
  return new Promise<Buffer>((resolve, reject) => scrypt(password, salt, 32, { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 }, (error, key) => (error ? reject(error) : resolve(key))));
}

function accounts(items: Additions) {
  return [
    ...items.connections.map((item) => modelConnectionSecretAccount(item.id)),
    ...items.jenkins.map((item) => jenkinsSecretAccount(item.id)),
    ...items.zentao.map((item) => zentaoSecretAccount(item.id)),
    ...items.robots.flatMap((item) => (item.platform === 'wecom' ? [robotWebhookSecretAccount(item.id)] : [robotWebhookSecretAccount(item.id), robotSigningSecretAccount(item.id)])),
  ];
}

export async function encryptSettings(snapshot: LocalSettingsExportSnapshot, configuration: Configuration, settings: SettingRepository, store: SecretStore, password: unknown): Promise<EncryptedSettingsFile> {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const models = normalizeStoredModelConnections(settings.getJson(modelConnectionsSettingKey));
  const key = await deriveKey(password, salt);
  try {
    const credentials: Credentials = {};
    for (const account of accounts(configuration)) {
      const secret = await store.getSecret(account);
      if (secret) credentials[account] = secret;
    }
    for (const model of models) {
      if (!model.pricingCredentialId) continue;
      const token = await store.getSecret(pricingSecretAccount(model.pricingCredentialId));
      if (token) credentials[pricingSecretAccount(model.id)] = token;
    }
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify({ settings: { ...snapshot.settings, configuration }, credentials }), 'utf8'), cipher.final()]);
    const file = { app: 'Astra', schemaVersion: 2, salt: salt.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') } as const;
    if (!isEncryptedSettingsFile(file) || JSON.stringify(file).length > 32 * 1024 * 1024) throw new Error('配置文件过大。');
    return file;
  } finally {
    key.fill(0);
  }
}

function decode(value: string) {
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) throw new Error('文件编码无效。');
  return bytes;
}

/** 认证成功后才解析正文，按可迁移字段白名单保留目标机器的程序、脚本和项目设置。 */
export async function decryptSettings(file: unknown, password: unknown) {
  if (!isEncryptedSettingsFile(file)) throw new Error('文件格式无效。');
  const salt = decode(file.salt),
    iv = decode(file.iv),
    tag = decode(file.tag);
  if (salt.length !== 16 || iv.length !== 12 || tag.length !== 16) throw new Error('文件格式无效。');
  const key = await deriveKey(password, salt);
  try {
    const cipher = createDecipheriv('aes-256-gcm', key, iv);
    cipher.setAuthTag(tag);
    const plain = Buffer.concat([cipher.update(decode(file.ciphertext)), cipher.final()]);
    const { settings, credentials } = JSON.parse(plain.toString('utf8')) as { settings: LocalSettingsExportSnapshot['settings']; credentials: Credentials };
    if (!settings.configuration || !credentials || Array.isArray(credentials) || typeof credentials !== 'object') throw new Error('配置不完整。');
    const {
      appLanguage,
      appearance,
      accentColor,
      sidebarMenuIds,
      taskBranchPrefix,
      automationModels,
      inputSuggestions,
      followUpBehavior,
      desktopNotificationsEnabled,
      multiWindowEnabled,
      backgroundModeEnabled,
      defaultModel,
      taskTableColumns,
      taskTableEnumSortOrders,
      taskManagementStatusTemplate,
      taskStatusFilter,
      taskViewMode,
      taskPageView,
      menuBarUsagePreferences,
    } = settings.appShell;
    const { adapterModels, defaultAdapterId, executionTimeoutSeconds, logRetentionDays } = settings.runtime;
    const input: ImportLocalSettingsBody = {
      schemaVersion: 1,
      settings: {
        configuration: settings.configuration,
        appShell: {
          appLanguage,
          appearance,
          accentColor,
          sidebarMenuIds,
          taskBranchPrefix,
          automationModels,
          inputSuggestions,
          followUpBehavior,
          desktopNotificationsEnabled,
          multiWindowEnabled,
          backgroundModeEnabled,
          defaultModel,
          taskTableColumns,
          taskTableEnumSortOrders,
          taskManagementStatusTemplate,
          taskStatusFilter,
          taskViewMode,
          taskPageView,
          menuBarUsagePreferences,
        },
        runtime: { adapterModels, defaultAdapterId, executionTimeoutSeconds, logRetentionDays },
      },
    };
    return { input, credentials };
  } finally {
    key.fill(0);
  }
}

/** 只为新增记录派生本机凭据键，拒绝覆盖残留凭据；数据库提交失败时补偿本次写入。 */
export function planCredentialImport(items: Additions, credentials: Credentials, store: SecretStore) {
  const pending = new Map<string, string>();
  for (const account of accounts(items)) {
    const value = credentials[account];
    if (value !== undefined) pending.set(account, value);
  }
  for (const robot of items.robots) {
    const webhook = pending.get(robotWebhookSecretAccount(robot.id));
    if (webhook !== undefined && parseRobotWebhookUrl(webhook)?.origin !== robot.webhookOrigin) throw new Error('机器人地址无效。');
  }
  for (const model of items.connections) {
    const token = credentials[pricingSecretAccount(model.id)];
    if (token !== undefined) {
      if (!model.pricingUrl?.startsWith('https://')) throw new Error('价格来源无效。');
      model.pricingCredentialId = randomUUID();
      pending.set(pricingSecretAccount(model.pricingCredentialId), token);
    }
  }
  for (const value of pending.values()) if (typeof value !== 'string' || !value || value.includes('\0') || value.length > 65536) throw new Error('凭据格式无效。');
  const written: string[] = [];
  return {
    count: pending.size,
    async write() {
      try {
        for (const [account, value] of pending) {
          if (await store.getSecret(account)) throw new Error('凭据已存在。');
          await store.setSecret(account, value);
          written.push(account);
        }
      } catch {
        throw new Error('无法保存凭据，请检查本机凭据库权限或已有配置。');
      }
    },
    async rollback() {
      const results = await Promise.allSettled(
        written.map(async (account) => {
          if ((await store.getSecret(account)) === pending.get(account)) await store.deleteSecret(account);
        }),
      );
      return results.every((result) => result.status === 'fulfilled');
    },
  };
}
