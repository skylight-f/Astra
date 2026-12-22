import { createHmac, randomUUID } from 'node:crypto';
import {
  isRobotWebhookPlatform,
  parseRobotWebhookUrl,
  robotSigningSecretAccount,
  robotWebhookSecretAccount,
  type RobotInstanceRecord,
  type RobotMessageSendResult,
  type RobotWebhookPlatform,
  type SaveRobotInstanceRequest,
} from '@astra/shared';
import type { SettingRepository } from '@astra/storage';
import type { SecretStore } from './securityCore.js';

/** 实例元数据持久化键，不保存 Webhook 地址或签名密钥。 */
export const robotInstancesSettingKey = 'robots.instances';
const robotNameMaxLength = 120;
const robotWebhookUrlMaxLength = 4_096;
const robotSigningSecretMaxLength = 4_096;
const robotRequestTimeoutMs = 15_000;

export interface RobotCommandConnection {
  instanceId: string;
  name: string;
  platform: RobotWebhookPlatform;
  webhookUrl: string;
  signingSecret: string;
}

export interface RobotSendInput {
  /** 机器人实例 ID 或名称；仅配置一个实例时可留空。 */
  instance?: string;
  message: string;
  atAll?: boolean;
}

export interface RobotCredentialService {
  list(): Promise<RobotInstanceRecord[]>;
  get(id: string): Promise<RobotInstanceRecord | undefined>;
  create(input: SaveRobotInstanceRequest): Promise<RobotInstanceRecord>;
  createWithId(id: string, input: SaveRobotInstanceRequest): Promise<RobotInstanceRecord>;
  update(id: string, input: SaveRobotInstanceRequest): Promise<RobotInstanceRecord>;
  remove(id: string): Promise<void>;
  clearSigningSecret(id: string): Promise<RobotInstanceRecord>;
  /** 仅供用户主动查看；列表始终只返回凭据存在状态。 */
  revealWebhookUrl(id: string): Promise<string | null>;
  revealSigningSecret(id: string): Promise<string | null>;
  /** 设置页显式触发的测试发送。 */
  testSend(id: string): Promise<RobotMessageSendResult>;
  /** 供自动化执行工具按实例发送真实 Webhook 消息。 */
  sendMessage(input: RobotSendInput): Promise<RobotMessageSendResult>;
  resolveConnection(selector?: string): Promise<RobotCommandConnection>;
}

/** 机器人实例元数据进 SQLite settings，Webhook 地址与签名密钥只进 SecretStore。 */
export function createRobotCredentialService(options: { settings: SettingRepository; secretStore: SecretStore; save: () => Promise<void>; now?: () => string; fetch?: typeof fetch }): RobotCredentialService {
  const now = options.now ?? (() => new Date().toISOString());
  const fetcher = options.fetch ?? fetch;

  function readStored(): RobotInstanceRecord[] {
    return normalizeStoredRobotInstances(options.settings.getJson<unknown>(robotInstancesSettingKey));
  }

  async function hydrate(records = readStored()): Promise<RobotInstanceRecord[]> {
    return Promise.all(
      records.map(async (record) => ({
        ...record,
        webhookConfigured: Boolean(await options.secretStore.getSecret(robotWebhookSecretAccount(record.id))),
        signingSecretConfigured: record.platform === 'wecom' ? false : Boolean(await options.secretStore.getSecret(robotSigningSecretAccount(record.id))),
      })),
    );
  }

  async function write(records: readonly RobotInstanceRecord[]): Promise<void> {
    options.settings.setJson(
      robotInstancesSettingKey,
      records.map((record) => ({
        id: record.id,
        name: record.name,
        platform: record.platform,
        webhookOrigin: record.webhookOrigin,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      })),
    );
    await options.save();
  }

  async function requireInstance(id: string): Promise<RobotInstanceRecord> {
    const record = readStored().find((candidate) => candidate.id === id);
    if (!record) throw serviceError('ASTRA_ROBOT_INSTANCE_NOT_FOUND', '机器人实例不存在。', 404);
    return (await hydrate([record]))[0]!;
  }

  async function saveInstance(id: string, input: SaveRobotInstanceRequest, existing?: RobotInstanceRecord): Promise<RobotInstanceRecord> {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name) throw serviceError('ASTRA_ROBOT_NAME_REQUIRED', '请填写机器人实例名称。', 400);
    if (name.length > robotNameMaxLength) throw serviceError('ASTRA_ROBOT_NAME_TOO_LONG', `机器人实例名称不能超过 ${robotNameMaxLength} 个字符。`, 400);
    if (!isRobotWebhookPlatform(input.platform)) throw serviceError('ASTRA_ROBOT_PLATFORM_INVALID', '机器人平台不支持。', 400);
    const platform = input.platform;
    const records = readStored();
    const duplicate = records.find((candidate) => candidate.id !== id && candidate.name.toLocaleLowerCase() === name.toLocaleLowerCase());
    if (duplicate) throw serviceError('ASTRA_ROBOT_NAME_CONFLICT', `机器人实例名称「${name}」已存在。`, 409);

    const rawUrl = typeof input.webhookUrl === 'string' ? input.webhookUrl.trim() : '';
    if (rawUrl.length > robotWebhookUrlMaxLength) throw serviceError('ASTRA_ROBOT_WEBHOOK_URL_TOO_LONG', `Webhook 地址不能超过 ${robotWebhookUrlMaxLength} 个字符。`, 400);
    const parsedUrl = rawUrl ? parseRobotWebhookUrl(rawUrl) : null;
    if (rawUrl && !parsedUrl) throw serviceError('ASTRA_ROBOT_WEBHOOK_URL_INVALID', 'Webhook 地址必须是有效的 http/https 地址，且不能包含账号信息或片段。', 400);
    if (!rawUrl && !existing?.webhookConfigured) throw serviceError('ASTRA_ROBOT_WEBHOOK_URL_REQUIRED', '请填写机器人 Webhook 地址。', 400);

    const rawSecret = platform !== 'wecom' && typeof input.signingSecret === 'string' && input.signingSecret.trim() ? input.signingSecret.trim() : undefined;
    if (rawSecret && rawSecret.length > robotSigningSecretMaxLength) throw serviceError('ASTRA_ROBOT_SIGNING_SECRET_TOO_LONG', `签名密钥不能超过 ${robotSigningSecretMaxLength} 个字符。`, 400);

    const timestamp = now();
    const record: RobotInstanceRecord = {
      id,
      name,
      platform,
      webhookOrigin: parsedUrl?.origin ?? existing?.webhookOrigin ?? '',
      webhookConfigured: Boolean(parsedUrl || existing?.webhookConfigured),
      signingSecretConfigured: platform === 'wecom' ? false : Boolean(rawSecret || existing?.signingSecretConfigured),
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: timestamp,
    };
    const index = records.findIndex((candidate) => candidate.id === id);
    if (index >= 0) records[index] = record;
    else records.push(record);

    if (parsedUrl) await options.secretStore.setSecret(robotWebhookSecretAccount(id), parsedUrl.url);
    if (platform === 'wecom') await options.secretStore.deleteSecret(robotSigningSecretAccount(id));
    else if (rawSecret) await options.secretStore.setSecret(robotSigningSecretAccount(id), rawSecret);
    await write(records);
    return requireInstance(id);
  }

  async function resolveConnection(selector?: string): Promise<RobotCommandConnection> {
    const records = readStored();
    if (records.length === 0) throw serviceError('ASTRA_ROBOT_INSTANCE_MISSING', '尚未配置机器人实例，请先在 设置 → 第三方接入 中保存机器人实例。', 400);
    const requested = selector?.trim() ?? '';
    let record: RobotInstanceRecord | undefined;
    if (!requested) {
      if (records.length > 1) {
        throw serviceError('ASTRA_ROBOT_INSTANCE_REQUIRED', `已配置多个机器人实例，请填写 instance：${records.map((item) => item.name).join('、')}。`, 400);
      }
      record = records[0]!;
    } else {
      const lower = requested.toLocaleLowerCase();
      record = records.find((item) => item.id === requested) ?? records.find((item) => item.name.toLocaleLowerCase() === lower);
      if (!record) throw serviceError('ASTRA_ROBOT_INSTANCE_NOT_FOUND', `未找到机器人实例「${requested}」，请检查 设置 → 第三方接入 中的配置。`, 404);
    }
    const webhookUrl = await options.secretStore.getSecret(robotWebhookSecretAccount(record.id));
    if (!webhookUrl) throw serviceError('ASTRA_ROBOT_WEBHOOK_MISSING', `机器人实例「${record.name}」尚未保存 Webhook 地址，请先在 设置 → 第三方接入 中配置。`, 400);
    const signingSecret = record.platform === 'wecom' ? '' : ((await options.secretStore.getSecret(robotSigningSecretAccount(record.id))) ?? '');
    return { instanceId: record.id, name: record.name, platform: record.platform, webhookUrl, signingSecret };
  }

  async function postMessage(connection: RobotCommandConnection, message: string, atAll: boolean): Promise<void> {
    const timestampMs = Date.parse(now());
    const timestamp = Number.isFinite(timestampMs) ? timestampMs : Date.now();
    let targetUrl = connection.webhookUrl;
    let payload: Record<string, unknown>;
    if (connection.platform === 'dingtalk') {
      if (connection.signingSecret) {
        const sign = createHmac('sha256', connection.signingSecret).update(`${timestamp}\n${connection.signingSecret}`).digest('base64');
        const url = new URL(targetUrl);
        url.searchParams.set('timestamp', String(timestamp));
        url.searchParams.set('sign', sign);
        targetUrl = url.toString();
      }
      payload = { msgtype: 'text', text: { content: message }, ...(atAll ? { at: { isAtAll: true } } : {}) };
    } else if (connection.platform === 'feishu') {
      const timestampSec = Math.floor(timestamp / 1000);
      payload = {
        msg_type: 'text',
        content: { text: message },
        ...(connection.signingSecret
          ? {
              timestamp: String(timestampSec),
              sign: createHmac('sha256', `${timestampSec}\n${connection.signingSecret}`).update('').digest('base64'),
            }
          : {}),
      };
    } else {
      payload = { msgtype: 'text', text: { content: message } };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), robotRequestTimeoutMs);
    const redact = (value: string) =>
      value
        .replaceAll(connection.webhookUrl, '***')
        .replaceAll(connection.signingSecret || '\u0000', '***')
        .replace(/(access_token|key|sign|timestamp)=[^&\s"']+/giu, '$1=***');
    try {
      const response = await fetcher(targetUrl, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const rawText = await response.text();
      const body = parseJsonObject(rawText);
      const errorCode = body ? readVendorCode(body) : null;
      const vendorMessage = body ? readVendorMessage(body) : '';
      if (!response.ok) {
        throw serviceError('ASTRA_ROBOT_WEBHOOK_HTTP_FAILED', redact(`机器人 Webhook 返回 HTTP ${response.status}${vendorMessage ? `：${vendorMessage}` : '。'}`), 502);
      }
      if (errorCode === null) throw serviceError('ASTRA_ROBOT_WEBHOOK_RESULT_UNKNOWN', '机器人未返回可识别的发送结果，请先核对群消息，避免重复发送。', 502);
      if (errorCode !== 0) {
        throw serviceError('ASTRA_ROBOT_WEBHOOK_REJECTED', redact(`机器人 Webhook 拒绝了消息${vendorMessage ? `：${vendorMessage}` : `（错误码 ${errorCode}）`}。`), 502);
      }
    } catch (error) {
      if (isServiceError(error)) throw error;
      const messageText = error instanceof Error && error.name === 'AbortError' ? '机器人 Webhook 请求超时，请检查网络后重试。' : '无法连接机器人 Webhook，请检查地址与网络。';
      throw serviceError(error instanceof Error && error.name === 'AbortError' ? 'ASTRA_ROBOT_WEBHOOK_TIMEOUT' : 'ASTRA_ROBOT_WEBHOOK_CONNECT_FAILED', messageText, 502);
    } finally {
      clearTimeout(timer);
    }
  }

  async function sendMessage(input: RobotSendInput): Promise<RobotMessageSendResult> {
    const message = typeof input.message === 'string' ? input.message.trim() : '';
    if (!message) throw serviceError('ASTRA_ROBOT_MESSAGE_REQUIRED', '消息内容不能为空。', 400);
    if (message.length > 20_000) throw serviceError('ASTRA_ROBOT_MESSAGE_TOO_LONG', '消息内容不能超过 20000 个字符。', 400);
    const connection = await resolveConnection(input.instance);
    await postMessage(connection, message, input.atAll === true);
    return { instanceId: connection.instanceId, name: connection.name, platform: connection.platform, sentAt: now() };
  }

  return {
    async list() {
      return hydrate();
    },
    async get(id) {
      const record = readStored().find((candidate) => candidate.id === id);
      return record ? (await hydrate([record]))[0] : undefined;
    },
    async create(input) {
      return saveInstance(`robot_instance_${randomUUID().replace(/-/gu, '')}`, input);
    },
    async createWithId(id, input) {
      if (!/^robot_instance_[a-zA-Z0-9_-]{8,200}$/u.test(id)) throw serviceError('ASTRA_ROBOT_INSTANCE_ID_INVALID', '机器人实例身份无效。', 400);
      if (readStored().some((candidate) => candidate.id === id)) throw serviceError('ASTRA_ROBOT_INSTANCE_ALREADY_EXISTS', '机器人实例已存在。', 409);
      return saveInstance(id, input);
    },
    async update(id, input) {
      const existing = await requireInstance(id);
      return saveInstance(id, input, existing);
    },
    async remove(id) {
      await requireInstance(id);
      await options.secretStore.deleteSecret(robotWebhookSecretAccount(id));
      await options.secretStore.deleteSecret(robotSigningSecretAccount(id));
      await write(readStored().filter((candidate) => candidate.id !== id));
    },
    async clearSigningSecret(id) {
      await requireInstance(id);
      await options.secretStore.deleteSecret(robotSigningSecretAccount(id));
      const record = readStored().find((candidate) => candidate.id === id)!;
      const updated = { ...record, signingSecretConfigured: false, updatedAt: now() };
      await write(readStored().map((candidate) => (candidate.id === id ? updated : candidate)));
      return requireInstance(id);
    },
    async revealWebhookUrl(id) {
      await requireInstance(id);
      return (await options.secretStore.getSecret(robotWebhookSecretAccount(id))) ?? null;
    },
    async revealSigningSecret(id) {
      await requireInstance(id);
      return (await options.secretStore.getSecret(robotSigningSecretAccount(id))) ?? null;
    },
    async testSend(id) {
      await requireInstance(id);
      return sendMessage({ instance: id, message: '这是一条来自 Astra 的测试消息。' });
    },
    sendMessage,
    resolveConnection,
  };
}

export function normalizeStoredRobotInstances(value: unknown): RobotInstanceRecord[] {
  if (!Array.isArray(value)) return [];
  const instances: RobotInstanceRecord[] = [];
  for (const candidate of value) {
    if (!isRecord(candidate)) continue;
    const id = typeof candidate.id === 'string' && candidate.id ? candidate.id : '';
    const name = typeof candidate.name === 'string' ? candidate.name.trim() : '';
    const platform = candidate.platform;
    const createdAt = typeof candidate.createdAt === 'string' ? candidate.createdAt : '';
    const updatedAt = typeof candidate.updatedAt === 'string' ? candidate.updatedAt : '';
    const webhookOrigin = typeof candidate.webhookOrigin === 'string' ? candidate.webhookOrigin : '';
    if (!id || !name || !isRobotWebhookPlatform(platform)) continue;
    instances.push({ id, name, platform, webhookOrigin, webhookConfigured: false, signingSecretConfigured: false, createdAt, updatedAt });
  }
  return instances;
}

function readVendorCode(body: Record<string, unknown>): number | null {
  let result: number | null = null;
  for (const key of ['errcode', 'code', 'StatusCode']) {
    const raw = body[key];
    const value = typeof raw === 'string' && /^-?\d+$/u.test(raw.trim()) ? Number(raw) : raw;
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) continue;
    if (value !== 0) return value;
    result = 0;
  }
  return result;
}

function readVendorMessage(body: Record<string, unknown>): string {
  for (const key of ['errmsg', 'msg', 'StatusMessage', 'message']) {
    const value = body[key];
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 300);
  }
  return '';
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  if (!text.trim()) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function serviceError(code: string, message: string, statusCode: number): Error & { code: string; statusCode: number } {
  return Object.assign(new Error(message), { code, statusCode });
}

function isServiceError(error: unknown): boolean {
  return isRecord(error) && typeof error.code === 'string' && typeof error.statusCode === 'number';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
