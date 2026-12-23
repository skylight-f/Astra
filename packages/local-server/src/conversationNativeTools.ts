import type { CodexDynamicToolSpec } from '@astra/ai-runtime';
import type { BrowserAutomationToolCall, BrowserAutomationToolResult } from './browserAutomation.js';
import { coordinatorError } from './codexNativeConversationPolicy.js';

/** 会话原生工具只保留自动化规则入口，自动化能力就绪后由工作服务执行。 */
export class ConversationNativeTools {
  automations?: Pick<import('./automationSessions.js').AutomationSessions, 'invoke'>;

  async invoke(input: BrowserAutomationToolCall): Promise<BrowserAutomationToolResult> {
    if (input.tool.startsWith('automation_') && this.automations) return this.automations.invoke(input);
    throw coordinatorError('ASTRA_NATIVE_TOOL_UNSUPPORTED', '会话原生工具不存在。');
  }
}

/** Codex 与 Pi 共用工具契约，Pi 名称由原生工具注册表统一映射。 */
export function conversationNativeDynamicTools(): CodexDynamicToolSpec[] {
  return [
    {
      type: 'namespace',
      name: 'astra_conversation',
      description: '在 Astra 会话中创建定时自动化、查看和修改当前自动化规则。',
      tools: [
        { type: 'function', name: 'automation_inspect', description: '查询本会话绑定的自动化规则、修订、下次执行时间及最近运行。更新规则前调用。', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
        ...(['automation_create', 'automation_update'] as const).map((name) => ({
          type: 'function' as const,
          name,
          description:
            name === 'automation_create'
              ? '仅当用户明确要求在 Astra 创建定时或重复任务时调用。为当前项目创建独立自动化会话，使用完全访问权限。不要在定时执行中调用。'
              : '按用户要求更新本会话绑定的规则，只传变化字段和 inspect 返回的 expectedRevision。修改只影响后续触发。不要在定时执行中调用。',
          inputSchema: {
            type: 'object',
            additionalProperties: false,
            required: name === 'automation_create' ? ['name', 'prompt', 'triggerKind'] : ['expectedRevision'],
            properties: {
              ...(name === 'automation_update' ? { expectedRevision: { type: 'integer' }, status: { type: 'string', enum: ['active', 'paused'] } } : {}),
              name: { type: 'string' },
              prompt: { type: 'string', description: '每次执行的完整指令，不包含凭据。' },
              triggerKind: { type: 'string', enum: ['once', 'interval', 'daily', 'weekly', 'rrule', 'manual'] },
              timezone: { type: 'string', description: 'IANA 时区，例如 Asia/Shanghai' },
              localTime: { type: 'string', description: '当地时间 HH:mm' },
              weekdays: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 }, description: '每周执行日，周日为 0。' },
              at: { type: 'string', description: '一次性执行的 ISO 时间，含时区' },
              everyMinutes: { type: 'integer', minimum: 1 },
              rrule: { type: 'string' },
            },
          },
        })),
      ],
    },
  ];
}
