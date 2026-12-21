import type { CodexDynamicToolSpec } from '@astra/ai-runtime';
import type { BrowserAutomationToolCall, BrowserAutomationToolResult } from './browserAutomation.js';
import type { RobotCredentialService } from './robotCredentialService.js';

/** 本地机器人消息工具只按实例身份发送，不接受模型直接读取或提交 Webhook 凭据。 */
export interface RobotWebhookToolPort {
  invoke(input: BrowserAutomationToolCall): Promise<BrowserAutomationToolResult>;
}

/** 自动化执行和普通会话共用同一发送入口，凭据只由本地服务读取。 */
export function astraRobotDynamicTools(): CodexDynamicToolSpec[] {
  return [
    {
      type: 'namespace',
      name: 'astra_robot',
      description: '使用「设置 → 第三方接入」中保存的机器人实例发送 Webhook 消息；凭据由本机安全保存，不向模型暴露 Webhook 地址或签名密钥。',
      tools: [
        {
          type: 'function',
          name: 'list',
          description: '列出本机已保存的机器人实例 ID、名称、平台和凭据配置状态，不返回 Webhook 地址或签名密钥。',
          inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        },
        {
          type: 'function',
          name: 'send',
          description: '通过本机已保存的机器人实例发送一条真实 Webhook 文本消息，并按实例平台自动签名。自动化执行时可用于发送结果通知。发送是外部动作；失败或结果未知时先核对，不要未经核对自动重复发送。',
          inputSchema: {
            type: 'object',
            properties: {
              instance: { type: 'string', maxLength: 256, description: '机器人实例 ID 或名称；仅配置一个实例时可留空。' },
              message: { type: 'string', minLength: 1, maxLength: 20000, description: '要发送的消息正文。' },
              atAll: { type: 'boolean', description: '钉钉机器人是否 @所有成员，默认 false。' },
            },
            required: ['message'],
            additionalProperties: false,
          },
        },
      ],
    },
  ];
}

export function createRobotWebhookToolPort(credentials: RobotCredentialService): RobotWebhookToolPort {
  return {
    async invoke(input) {
      if (input.tool === 'list') {
        assertKeys(input.arguments, []);
        const items = await credentials.list();
        return jsonResult({
          items: items.map((item) => ({
            id: item.id,
            name: item.name,
            platform: item.platform,
            webhookOrigin: item.webhookOrigin,
            webhookConfigured: item.webhookConfigured,
            signingSecretConfigured: item.signingSecretConfigured,
          })),
        });
      }
      if (input.tool === 'send') {
        assertKeys(input.arguments, ['instance', 'message', 'atAll']);
        const instance = input.arguments.instance;
        if (instance !== undefined && (typeof instance !== 'string' || instance.length > 256)) throw toolError('ASTRA_ROBOT_ARGUMENT_INVALID', 'instance 必须是长度不超过 256 的字符串。');
        const message = input.arguments.message;
        if (typeof message !== 'string' || !message.trim() || message.length > 20_000) throw toolError('ASTRA_ROBOT_MESSAGE_INVALID', 'message 必须是 1 到 20000 个字符的文本。');
        const atAll = input.arguments.atAll;
        if (atAll !== undefined && typeof atAll !== 'boolean') throw toolError('ASTRA_ROBOT_ARGUMENT_INVALID', 'atAll 必须是布尔值。');
        const result = await credentials.sendMessage({ instance: typeof instance === 'string' ? instance : undefined, message, atAll: atAll === true });
        return jsonResult(result);
      }
      throw toolError('ASTRA_NATIVE_TOOL_UNSUPPORTED', '机器人工具不存在。');
    },
  };
}

function jsonResult(value: unknown): BrowserAutomationToolResult {
  return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(value) }] };
}

function assertKeys(value: Record<string, unknown>, allowed: readonly string[]): void {
  const unexpected = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unexpected.length > 0) throw toolError('ASTRA_ROBOT_ARGUMENT_INVALID', `参数包含未知字段：${unexpected.join(', ')}。`);
}

function toolError(code: string, message: string): Error {
  return Object.assign(new Error(`${code}: ${message}`), { code });
}
