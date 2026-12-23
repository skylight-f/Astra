/** 自动化新建表单可由对话模型直接生成的排程类型；事件触发由业务动作单独配置。 */
export type AutomationDraftTriggerKind = 'manual' | 'once' | 'interval' | 'daily' | 'weekly' | 'rrule';

/** 自动化草稿的排程参数，仅包含对应触发方式需要的字段。 */
export interface AutomationDraftTriggerConfig {
  /** 一次性执行的绝对时刻，使用带时区的 ISO 字符串。 */
  at?: string;
  everyMinutes?: number;
  localTime?: string;
  weekdays?: number[];
  rrule?: string;
}

/** 生成结果只覆盖名称、指令和运行安排，动作与项目仍由用户在表单中确认。 */
export interface AutomationDraftSuggestion {
  name: string;
  description: string;
  prompt: string;
  triggerKind: AutomationDraftTriggerKind;
  triggerConfig: AutomationDraftTriggerConfig;
  timezone: string;
}

/** 新建自动化对话框提交给对话模型的自然语言需求。 */
export interface AutomationDraftGenerationInput {
  description: string;
  language: 'zh-CN' | 'en';
  timezone: string;
}

/** 生成结果携带实际使用的模型展示名，便于用户核对来源。 */
export interface AutomationDraftGenerationResult {
  draft: AutomationDraftSuggestion;
  model: string;
}
