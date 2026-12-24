import { validProcessing } from '@astra/shared';
import { ProcessingSteps, ContentSource } from './ProcessingSteps.js';
import { automationNeedsModel } from '@astra/shared';
import type { Libraries } from './ProcessingSteps.js';
import { useLayoutEffect, useRef, useState } from 'react';
import type { MessageProcessingStep, MessageAutoReplyRule, MessageRuleAction, MessageTableRecordAction, MessageTableRuleAction } from '@astra/shared';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { EnvelopeSimpleIcon } from '@phosphor-icons/react/dist/csr/EnvelopeSimple';
import { FunnelSimpleIcon } from '@phosphor-icons/react/dist/csr/FunnelSimple';
import { SparkleIcon } from '@phosphor-icons/react/dist/csr/Sparkle';
import { WarningCircleIcon } from '@phosphor-icons/react/dist/csr/WarningCircle';
import { CheckCircleIcon } from '@phosphor-icons/react/dist/csr/CheckCircle';
import { ChatCircleIcon } from '@phosphor-icons/react/dist/csr/ChatCircle';
import { TableIcon } from '@phosphor-icons/react/dist/csr/Table';
import { DatabaseIcon } from '@phosphor-icons/react/dist/csr/Database';
import type { ReactNode } from 'react';
import { Button } from '../../ui/Button.js';
import { FormDialog } from '../../ui/FormDialog.js';
import './automationRuleFlow.css';
import { TableRecordConfig } from './TableRecordConfig.js';
import type { MessageAssistantApiClient } from './messageAssistantApiClient.js';

type TableClient = Pick<MessageAssistantApiClient, 'searchMessageAutoReplyBases' | 'loadMessageAutoReplyTables' | 'previewExtraction'> | null;
type RuleField = 'keywords' | 'intent' | 'time' | 'cooldown';
type FlowNode = { kind: 'trigger' | 'match' | 'processing' | 'actions' | 'result' } | { kind: 'step'; index: number } | { kind: 'action'; id: string };

function sameFlowNode(left: FlowNode, right: FlowNode) {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'step' && right.kind === 'step') return left.index === right.index;
  if (left.kind === 'action' && right.kind === 'action') return left.id === right.id;
  return true;
}
function flowNodeKey(node: FlowNode) {
  return node.kind === 'step' ? 'step:' + node.index : node.kind === 'action' ? 'action:' + node.id : node.kind;
}
function flowStepLabel(step: MessageProcessingStep, zh: boolean) {
  const labels = zh ? { transform: 'AI 整理内容', extract: 'AI 提取字段', knowledge: '查询知识库', reply: 'AI 生成回复' } : { transform: 'AI transform', extract: 'AI extraction', knowledge: 'Search library', reply: 'Generate reply' };
  return labels[step.type];
}
function FlowNodeButton({
  node,
  selected,
  label,
  description,
  number,
  category,
  badge,
  invalid,
  icon,
  onSelect,
}: {
  node: FlowNode;
  selected: FlowNode;
  label: string;
  description: string;
  number: string;
  category: 'required' | 'optional' | 'action' | 'terminal';
  badge: string;
  invalid?: boolean;
  icon: ReactNode;
  onSelect(node: FlowNode): void;
}) {
  return (
    <button
      type="button"
      className="ma-flow-node"
      data-kind={node.kind}
      data-flow-key={flowNodeKey(node)}
      data-category={category}
      data-selected={sameFlowNode(node, selected) || undefined}
      data-invalid={invalid || undefined}
      aria-pressed={sameFlowNode(node, selected)}
      onClick={() => onSelect(node)}
    >
      <span className="ma-flow-node-number" aria-hidden="true">
        {number}
      </span>
      <span className="ma-flow-node-index" aria-hidden="true">
        {icon}
      </span>
      <span className="ma-flow-node-copy">
        <span className="ma-flow-node-title">
          <strong>{label}</strong>
          <small className="ma-flow-node-badge">{badge}</small>
        </span>
        <small className="ma-flow-node-description">{description}</small>
      </span>
      <span className="ma-flow-node-arrow" aria-hidden="true">
        ›
      </span>
    </button>
  );
}

/** 插入动作位于连接线上；未添加的可选处理不会成为空白节点。 */
function FlowLink({ children }: { children?: ReactNode }) {
  return (
    <div className="ma-flow-link" data-insert={children !== undefined || undefined}>
      {children}
    </div>
  );
}

function cleanedKeywords(rule: MessageAutoReplyRule) {
  return rule.keywords.map((keyword) => keyword.trim()).filter(Boolean);
}

/** 与共享校验保持一致：拒绝嵌套量词等容易拖慢匹配的表达式，并限制模式长度。 */
function validRegex(pattern: string) {
  if (!pattern.trim() || pattern.length > 200) return false;
  if (/\([^()]*[+*{][^()]*\)\s*[+*{]/.test(pattern)) return false;
  try {
    new RegExp(pattern, 'iu');
    return true;
  } catch {
    return false;
  }
}

function keywordError(rule: MessageAutoReplyRule, zh: boolean) {
  if (rule.match === 'ai' || rule.match === 'any') return '';
  const keywords = cleanedKeywords(rule);
  if (!keywords.length) return zh ? '至少填写一个关键词' : 'Enter at least one keyword';
  if (keywords.length > 50) return zh ? '最多填写 50 个关键词' : 'Use at most 50 keywords';
  if (keywords.some((keyword) => keyword.length > 200)) return zh ? '单个关键词不能超过 200 字' : 'Each keyword must be under 200 characters';
  if (rule.match === 'regex' && keywords.some((keyword) => !validRegex(keyword))) {
    return zh ? '正则表达式需有效、不超过 200 字且不含嵌套量词' : 'Use valid regex under 200 characters without nested quantifiers';
  }
  return '';
}

function intentError(rule: MessageAutoReplyRule, zh: boolean) {
  if (rule.match !== 'ai') return '';
  const intent = (rule.intent ?? '').trim();
  if (!intent) return zh ? '请填写意图描述' : 'Describe the intent';
  if (intent.length > 1000) return zh ? '意图描述不能超过 1000 字' : 'Intent description must be under 1000 characters';
  return '';
}

const clockTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export type CooldownUnit = 's' | 'm' | 'h';
export const cooldownUnitFactor: Record<CooldownUnit, number> = { s: 1, m: 60, h: 3600 };

export function cooldownUnitOptions(zh: boolean) {
  return [
    { value: 's' as const, label: zh ? '秒' : 'seconds' },
    { value: 'm' as const, label: zh ? '分钟' : 'minutes' },
    { value: 'h' as const, label: zh ? '小时' : 'hours' },
  ];
}

export function displayCooldown(seconds: number, unit?: CooldownUnit) {
  const selected: CooldownUnit = unit ?? (seconds > 0 && seconds % 3600 === 0 ? 'h' : seconds >= 60 && seconds % 60 === 0 ? 'm' : 's');
  const amount = Math.round((seconds / cooldownUnitFactor[selected]) * 100) / 100;
  return { amount: String(amount), unit: selected };
}

export function cooldownSummaryText(seconds: number, zh: boolean) {
  if (seconds > 0 && seconds % 3600 === 0) return zh ? `${seconds / 3600} 小时` : `${seconds / 3600}h`;
  if (seconds >= 60 && seconds % 60 === 0) return zh ? `${seconds / 60} 分钟` : `${seconds / 60}m`;
  return zh ? `${seconds} 秒` : `${seconds}s`;
}

function timeError(rule: MessageAutoReplyRule, zh: boolean) {
  if (rule.timeFrom === undefined && rule.timeTo === undefined) return '';
  if (!clockTime.test(rule.timeFrom ?? '') || !clockTime.test(rule.timeTo ?? '')) return zh ? '请填写完整的生效时段' : 'Enter both start and end times';
  if (rule.timeFrom === rule.timeTo) return zh ? '开始时间和结束时间不能相同' : 'Start and end times must differ';
  return '';
}

function cooldownError(rule: MessageAutoReplyRule, zh: boolean) {
  if (rule.cooldownSeconds === undefined) return '';
  if (!Number.isSafeInteger(rule.cooldownSeconds) || rule.cooldownSeconds < 0 || rule.cooldownSeconds > 86400) {
    return zh ? '冷却时间需在 0–86400 秒（24 小时）范围内' : 'Cooldown must be between 0 and 86400 seconds (24 hours)';
  }
  return '';
}

function tableError(rule: MessageAutoReplyRule, action: MessageTableRuleAction, zh: boolean) {
  if (!action.baseId || !action.tableId) return zh ? '请选择目标钉钉表格和数据表' : 'Choose a target DingTalk table';
  if (action.fields.length === 0) return zh ? '至少配置一个写入字段' : 'Configure at least one field';
  if (action.fields.some((field) => field.source === 'ai') && rule.match !== 'ai') return zh ? '使用 AI 提取字段时，匹配方式需选择「AI 分析意图」' : 'AI-extracted fields require AI intent analysis';
  if (action.fields.some((field) => field.source === 'ai' && !field.instruction?.trim())) return zh ? 'AI 提取字段需填写提取说明' : 'Describe how to extract each AI field';
  if (action.fields.some((field) => field.source === 'fixed' && !field.value?.trim())) return zh ? '固定值字段需填写内容' : 'Enter a value for each fixed field';
  return '';
}

export function automationRuleErrors(rule: MessageAutoReplyRule, zh: boolean) {
  const keyword = rule.match === 'ai' ? '' : keywordError(rule, zh);
  const intent = intentError(rule, zh);
  const time = timeError(rule, zh);
  const cooldown = cooldownError(rule, zh);
  const actions = (rule.actions ?? []).map((action) => ({
    id: action.id,
    error: action.type === 'reply' ? (action.reply.trim() ? '' : zh ? '请填写回复内容' : 'Enter a reply') : tableError(rule, action, zh),
  }));
  const actionsMissing = actions.length > 30 ? (zh ? '最多添加 30 个执行动作' : 'Use at most 30 actions') : actions.length === 0 ? (zh ? '请至少添加一个执行动作' : 'Add at least one action') : '';
  return { keyword, intent, time, cooldown, actions, actionsMissing, invalid: Boolean(!validProcessing(rule) || keyword || intent || time || cooldown || actionsMissing || actions.some((action) => action.error)) };
}

function cloneRule(rule: MessageAutoReplyRule): MessageAutoReplyRule {
  return {
    ...rule,
    keywords: [...rule.keywords],
    ...(rule.contacts === undefined ? {} : { contacts: [...rule.contacts] }),
    ...(rule.steps === undefined ? {} : { steps: rule.steps.map((step) => ({ ...step, ...(step.schema === undefined ? {} : { schema: step.schema.map((field) => ({ ...field, options: [...field.options] })) }) })) }),
    actions: (rule.actions ?? []).map((action) => (action.type === 'reply' ? { ...action } : { ...action, fields: action.fields.map((field) => ({ ...field })) })),
  };
}

export function AutomationRuleEditor({
  libraries,
  zh,
  client,
  model,
  globalCooldownSeconds,
  policy,
  initial,
  isNew,
  onCancel,
  onSave,
}: {
  libraries: Libraries;
  zh: boolean;
  client: TableClient;
  model: string;
  globalCooldownSeconds: number;
  policy?: { enabled: boolean; respectQuiet: boolean; dryRun: boolean };
  initial: MessageAutoReplyRule;
  isNew?: boolean;
  onCancel(): void;
  onSave(rule: MessageAutoReplyRule): void;
}) {
  const [rule, setRule] = useState<MessageAutoReplyRule>(() => cloneRule(initial));
  const [cooldownInput, setCooldownInput] = useState(() => displayCooldown(initial.cooldownSeconds ?? globalCooldownSeconds));
  const [actionMenuOpen, setActionMenuOpen] = useState(false);
  const [pendingTablePicker, setPendingTablePicker] = useState<string | null>(null);
  const [touched, setTouched] = useState<Partial<Record<RuleField, boolean>>>({});
  const [touchedActions, setTouchedActions] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState<FlowNode>({ kind: 'trigger' });
  const [compactFlow, setCompactFlow] = useState(true);
  const railRef = useRef<HTMLElement>(null);
  const inspectorRef = useRef<HTMLElement>(null);
  const focusIssueAfterLocate = useRef(false);
  const [locateRequest, setLocateRequest] = useState(0);
  function chooseNode(node: FlowNode) {
    setSelected(node);
    setLocateRequest((value) => value + 1);
  }
  const selectedKey = flowNodeKey(selected);
  const lastInspectorKey = useRef(selectedKey);
  useLayoutEffect(() => {
    const rail = railRef.current;
    const node = Array.from(rail?.querySelectorAll<HTMLElement>('[data-flow-key]') ?? []).find((element) => element.dataset.flowKey === selectedKey);
    if (rail && node && locateRequest > 0) {
      const bounds = rail.getBoundingClientRect();
      const heading = rail.querySelector('.ma-flow-rail-heading')?.getBoundingClientRect();
      const rect = node.getBoundingClientRect();
      const top = Math.max(bounds.top, heading?.bottom ?? bounds.top) + 6;
      if (rect.top < top) rail.scrollTop += rect.top - top;
      else if (rect.bottom > bounds.bottom - 6) rail.scrollTop += rect.bottom - bounds.bottom + 6;
    }
    if (lastInspectorKey.current !== selectedKey) {
      if (inspectorRef.current) inspectorRef.current.scrollTop = 0;
      lastInspectorKey.current = selectedKey;
    }
    if (focusIssueAfterLocate.current) {
      focusIssueAfterLocate.current = false;
      // 窄窗属性位于画布下方；显式定位错误时让说明可见，Tab 可继续到对应节点的输入。
      const detail = inspectorRef.current?.querySelector<HTMLElement>('.ma-flow-current-issue');
      detail?.focus({ preventScroll: true });
      detail?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [selectedKey, locateRequest]);

  const matches = zh
    ? [
        { value: 'contains', label: '包含关键词' },
        { value: 'equals', label: '完全匹配' },
        { value: 'regex', label: '正则表达式' },
        { value: 'ai', label: 'AI 分析意图' },
        { value: 'any', label: '任意消息' },
      ]
    : [
        { value: 'contains', label: 'Contains' },
        { value: 'equals', label: 'Exact match' },
        { value: 'regex', label: 'Regex' },
        { value: 'ai', label: 'AI intent analysis' },
        { value: 'any', label: 'Any message' },
      ];
  const scopes = zh
    ? [
        { value: 'all', label: '全部会话' },
        { value: 'direct', label: '仅私聊' },
        { value: 'mention', label: '仅群聊 @ 我' },
      ]
    : [
        { value: 'all', label: 'All conversations' },
        { value: 'direct', label: 'Direct only' },
        { value: 'mention', label: 'Group mentions only' },
      ];
  const actionOptions = zh
    ? [
        { value: 'reply' as const, label: '自动回复', description: '命中后自动向对方发送一条文本回复' },
        { value: 'table' as const, label: '写入钉钉 AI 表格', description: '命中后按字段映射向指定表格插入一条记录' },
      ]
    : [
        { value: 'reply' as const, label: 'Auto reply', description: 'Send a text reply to the sender automatically' },
        { value: 'table' as const, label: 'Write to DingTalk AI table', description: 'Insert a record into the configured table with field mappings' },
      ];

  function touch(field: RuleField) {
    setTouched((old) => (old[field] ? old : { ...old, [field]: true }));
  }
  function touchAction(id: string) {
    setTouchedActions((old) => (old[id] ? old : { ...old, [id]: true }));
  }
  function updateRule(update: Partial<MessageAutoReplyRule>) {
    setRule((current) => ({ ...current, ...update }));
  }
  function updateAction(id: string, update: Partial<MessageRuleAction>, forceAiMatch = false) {
    setRule((current) => {
      const actions = current.actions.map((action) => (action.id === id ? ({ ...action, ...update } as MessageRuleAction) : action));
      return { ...current, actions, ...(forceAiMatch && current.match !== 'ai' ? { match: 'ai' as const } : {}) };
    });
  }
  function updateTable(id: string, tableRecord: MessageTableRecordAction) {
    updateAction(
      id,
      tableRecord,
      tableRecord.fields.some((field) => field.source === 'ai'),
    );
  }
  function addAction(kind: 'reply' | 'table') {
    if (rule.actions.length >= 30) return;
    const id = crypto.randomUUID();
    const action: MessageRuleAction = kind === 'reply' ? { id, type: 'reply', reply: '' } : { id, type: 'table-record', baseId: '', baseName: '', tableId: '', tableName: '', fields: [] };
    setRule((current) => ({ ...current, actions: [...current.actions, action] }));
    if (kind === 'table') setPendingTablePicker(id);
    else touchAction(id);
    setActionMenuOpen(false);
    chooseNode({ kind: 'action', id });
  }
  function moveAction(id: string, delta: -1 | 1) {
    setRule((current) => {
      const index = current.actions.findIndex((action) => action.id === id),
        target = index + delta;
      if (index < 0 || target < 0 || target >= current.actions.length) return current;
      const actions = [...current.actions];
      [actions[index], actions[target]] = [actions[target], actions[index]];
      return { ...current, actions };
    });
    chooseNode({ kind: 'action', id });
  }
  function removeAction(id: string) {
    if (rule.actions.length <= 1) return;
    setRule((current) => (current.actions.length > 1 ? { ...current, actions: current.actions.filter((action) => action.id !== id) } : current));
    setPendingTablePicker((current) => (current === id ? null : current));
    const i = rule.actions.findIndex((action) => action.id === id);
    const neighbor = rule.actions[i + 1] ?? rule.actions[i - 1];
    chooseNode(neighbor ? { kind: 'action', id: neighbor.id } : { kind: 'actions' });
  }

  const keywords = cleanedKeywords(rule);
  const missingLibrary = rule.steps?.some((step) => step.type === 'knowledge' && !libraries.some((l) => l.id === step.libraryId));
  const isAi = rule.match === 'ai';
  const isAny = rule.match === 'any';
  const timeEnabled = rule.timeFrom !== undefined || rule.timeTo !== undefined;
  const cooldownEnabled = rule.cooldownSeconds !== undefined;
  const cooldownFactor = cooldownUnitFactor[cooldownInput.unit];
  const cooldownOptions = cooldownUnitOptions(zh);
  const errors = automationRuleErrors(rule, zh);
  const actionErrors = new Map(errors.actions.map((item) => [item.id, item.error]));
  // 共享校验按顺序解析变量：前置错误会影响后续判断，不能把级联失败重复统计。
  const issues: { node: FlowNode; messages: string[] }[] = [];
  function issue(node: FlowNode, ...messages: (string | undefined)[]) {
    const details = messages.filter((message): message is string => Boolean(message));
    if (details.length) issues.push({ node, messages: details });
  }
  issue({ kind: 'trigger' }, errors.time, errors.cooldown);
  issue({ kind: 'match' }, errors.keyword, errors.intent);
  const steps = rule.steps ?? [];
  let unresolvedPrefix = false;
  const stepInvalid = steps.map((step, index) => {
    const libraryError = step.type === 'knowledge' && !libraries.some((library) => library.id === step.libraryId);
    const invalid = !unresolvedPrefix && !validProcessing({ ...rule, steps: steps.slice(0, index + 1), actions: [] });
    unresolvedPrefix ||= invalid;
    const instructionError = step.type === 'transform' && !step.instruction.trim();
    issue(
      { kind: 'step', index },
      libraryError ? (zh ? '请选择一个可用的知识库' : 'Select an available library') : undefined,
      instructionError ? (zh ? '请填写 AI 整理要求' : 'Describe how AI should transform the content') : undefined,
      invalid && !libraryError && !instructionError ? (zh ? '检查内容来源、字段、输出名称和失败设置' : 'Check source, fields, output name and failure settings') : undefined,
    );
    return libraryError || invalid || instructionError;
  });
  const actionInvalid = new Map<string, boolean>();
  for (const action of rule.actions) {
    const referenceError = !unresolvedPrefix && !validProcessing({ ...rule, actions: [action] });
    const error = actionErrors.get(action.id);
    issue({ kind: 'action', id: action.id }, error, !error && referenceError ? (zh ? '检查动作使用的变量是否仍存在' : 'Check that the action references existing variables') : undefined);
    actionInvalid.set(action.id, Boolean(error || referenceError));
  }
  issue({ kind: 'actions' }, errors.actionsMissing);
  const currentIssue = issues.find((item) => sameFlowNode(item.node, selected));
  function nextIssue() {
    const current = issues.findIndex((item) => sameFlowNode(item.node, selected));
    const next = issues[(current + 1) % issues.length];
    if (!next) return;
    if (next.node.kind === 'trigger') setTouched((old) => ({ ...old, time: true, cooldown: true }));
    if (next.node.kind === 'match') setTouched((old) => ({ ...old, keywords: true, intent: true }));
    if (next.node.kind === 'action') touchAction(next.node.id);
    if (next.node.kind === 'actions') setActionMenuOpen(true);
    focusIssueAfterLocate.current = true;
    chooseNode(next.node);
  }
  const headingName = rule.name.trim() || (isAny ? (zh ? '任意消息' : 'Any message') : isAi ? (rule.intent ?? '').replace(/\s+/g, ' ').trim().slice(0, 24) : keywords[0]) || '';

  return (
    <FormDialog
      className="ma-dialog ma-rule-editor"
      title={isNew ? (zh ? '新建自动化' : 'New automation') : zh ? `编辑自动化${headingName ? ' · ' + headingName : ''}` : `Edit automation${headingName ? ' · ' + headingName : ''}`}
      description={zh ? '先选哪些消息会触发，再设置处理步骤和执行动作。返回列表后保存偏好，规则才会生效。' : 'Configure the trigger and actions. Save preferences after returning to the list to apply changes.'}
      zh={zh}
      busy={false}
      submitLabel={zh ? '确认并返回列表' : 'Apply to draft'}
      footerHint={zh ? '仅保存规则草稿，不执行消息或写表' : 'Save rule draft only; no messages or table writes'}
      submitDisabled={errors.invalid || missingLibrary}
      onClose={onCancel}
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (errors.invalid || missingLibrary) return;
        onSave(rule);
      }}
    >
      <div className="ma-auto-rule-body ma-rule-editor-body">
        <div className="ma-rule-flow">
          <nav ref={railRef} className="ma-flow-rail" data-compact={compactFlow || undefined} aria-label={zh ? '自动化执行流程' : 'Automation flow'}>
            <div className="ma-flow-rail-heading">
              <div>
                <strong>{zh ? '执行流程' : 'Execution flow'}</strong>
                <small>{zh ? '必需节点固定 · 可选处理按需添加 · 至少一项执行动作' : 'Required steps are fixed · add optional processing as needed · at least one action'}</small>
              </div>
              <Button size="compact" type="button" aria-pressed={compactFlow} onClick={() => setCompactFlow((value) => !value)}>
                {zh ? '紧凑视图' : 'Compact view'}
              </Button>
              <div className="ma-flow-navigation" role="group" aria-label={zh ? '流程定位' : 'Flow navigation'}>
                <Button size="compact" type="button" onClick={() => chooseNode({ kind: 'trigger' })}>
                  {zh ? '开始' : 'Start'}
                </Button>
                <Button size="compact" type="button" onClick={() => chooseNode(selected)}>
                  {zh ? '定位当前' : 'Locate selected'}
                </Button>
                <Button size="compact" type="button" onClick={() => chooseNode({ kind: 'result' })}>
                  {zh ? '结束' : 'End'}
                </Button>
                {issues.length > 0 && (
                  <Button size="compact" type="button" className="ma-flow-next-issue" onClick={nextIssue}>
                    {zh ? `${issues.length} 处待配置 · 定位` : `${issues.length} to configure · Locate`}
                  </Button>
                )}
              </div>
            </div>
            <div className="ma-flow-graph">
              <div className="ma-flow-prefix">
                <FlowNodeButton
                  node={{ kind: 'trigger' }}
                  selected={selected}
                  label={zh ? '钉钉收到来信' : 'Incoming DingTalk message'}
                  description={(scopes.find((entry) => entry.value === rule.scope)?.label ?? '') + ' · ' + (timeEnabled ? (rule.timeFrom ?? '—') + '–' + (rule.timeTo ?? '—') : zh ? '全天' : 'All day')}
                  number="1"
                  category="required"
                  badge={zh ? '必需' : 'Required'}
                  icon={<EnvelopeSimpleIcon />}
                  invalid={Boolean(errors.time || errors.cooldown)}
                  onSelect={chooseNode}
                />
                <FlowLink />
                <FlowNodeButton
                  node={{ kind: 'match' }}
                  selected={selected}
                  label={zh ? '判断是否匹配' : 'Check whether it matches'}
                  description={
                    (matches.find((entry) => entry.value === rule.match)?.label ?? '') +
                    (isAny ? '' : isAi ? ' · ' + (rule.intent?.trim().slice(0, 30) || (zh ? '待填写' : 'Required')) : ' · ' + (keywords.join(' / ').slice(0, 48) || (zh ? '待填写' : 'Required')))
                  }
                  number="2"
                  category="required"
                  badge={zh ? '必需' : 'Required'}
                  icon={<FunnelSimpleIcon />}
                  invalid={Boolean(errors.keyword || errors.intent)}
                  onSelect={chooseNode}
                />
              </div>
              <div className="ma-flow-fork" aria-label={zh ? '匹配结果' : 'Match outcomes'}>
                <div className="ma-flow-fork-lane ma-flow-fork-hit">
                  <span>{zh ? '命中' : 'Matched'}</span>
                </div>
                <div className="ma-flow-fork-lane ma-flow-fork-miss">
                  <span>{zh ? '未命中' : 'Not matched'}</span>
                </div>
              </div>
              <div className="ma-flow-primary-path" data-incomplete={!rule.actions.length || undefined} aria-label={zh ? '命中后的执行路径' : 'Matched execution path'}>
                {(rule.steps ?? []).map((step, index) => (
                  <div className="ma-flow-path-item" key={'step-' + index}>
                    <FlowLink />
                    <FlowNodeButton
                      node={{ kind: 'step', index }}
                      selected={selected}
                      label={flowStepLabel(step, zh)}
                      description={(step.name || '—') + ' · ' + (step.failure === 'stop' ? (zh ? '失败停止' : 'Stop on failure') : step.failure === 'skip' ? (zh ? '失败跳过' : 'Skip on failure') : zh ? '默认值' : 'Fallback')}
                      number={String(3 + index)}
                      category="optional"
                      badge={zh ? '可选' : 'Optional'}
                      icon={step.type === 'knowledge' ? <DatabaseIcon /> : <SparkleIcon />}
                      invalid={stepInvalid[index]}
                      onSelect={chooseNode}
                    />
                  </div>
                ))}
                <FlowLink>
                  <button type="button" className="ma-flow-add" data-add-kind="processing" data-flow-key="processing" aria-pressed={selected.kind === 'processing'} onClick={() => chooseNode({ kind: 'processing' })}>
                    <PlusIcon aria-hidden="true" />
                    {zh ? '添加处理步骤' : 'Add processing step'}
                  </button>
                </FlowLink>
                {rule.actions.map((action, index) => (
                  <div className="ma-flow-path-item" key={action.id}>
                    {index > 0 ? <FlowLink /> : null}
                    <FlowNodeButton
                      node={{ kind: 'action', id: action.id }}
                      selected={selected}
                      label={action.type === 'reply' ? (zh ? '自动回复' : 'Auto reply') : zh ? '写入钉钉 AI 表格' : 'Write to DingTalk AI table'}
                      description={
                        action.type === 'reply'
                          ? action.reply.trim().slice(0, 42) || (zh ? '待设置回复内容' : 'Reply required')
                          : [action.baseName, action.tableName].filter(Boolean).join(' / ') || (zh ? '待选择目标表' : 'Choose target table')
                      }
                      number={String(3 + (rule.steps?.length ?? 0) + index)}
                      category="action"
                      badge={rule.actions.length === 1 ? (zh ? '必需' : 'Required') : zh ? '动作' : 'Action'}
                      icon={action.type === 'reply' ? <ChatCircleIcon /> : <TableIcon />}
                      invalid={actionInvalid.get(action.id)}
                      onSelect={chooseNode}
                    />
                  </div>
                ))}
                <FlowLink>
                  <button
                    type="button"
                    className="ma-flow-add"
                    data-add-kind="action"
                    data-flow-key="actions"
                    data-required={!rule.actions.length || undefined}
                    aria-pressed={selected.kind === 'actions'}
                    onClick={() => {
                      chooseNode({ kind: 'actions' });
                      setActionMenuOpen(true);
                    }}
                  >
                    <PlusIcon aria-hidden="true" />
                    {!rule.actions.length ? (zh ? '添加执行动作（必需）' : 'Add action (required)') : zh ? '添加执行动作' : 'Add action'}
                  </button>
                </FlowLink>
                <FlowNodeButton
                  node={{ kind: 'result' }}
                  selected={selected}
                  label={zh ? '流程结束' : 'Flow ends'}
                  description={policy?.dryRun ? (zh ? '试运行 · 不发送、不写表' : 'Dry run · no external writes') : zh ? '记录实际执行状态' : 'Record actual outcomes'}
                  number={String(3 + (rule.steps?.length ?? 0) + rule.actions.length)}
                  category="terminal"
                  badge={zh ? '结束' : 'End'}
                  icon={<CheckCircleIcon />}
                  invalid={Boolean(errors.invalid || missingLibrary)}
                  onSelect={chooseNode}
                />
              </div>
              <div className="ma-flow-skip-path" aria-label={zh ? '未命中的跳过路径' : 'Unmatched skip path'}>
                <FlowLink />
                <div className="ma-flow-skip-card">
                  <strong>{zh ? '跳过本规则' : 'Skip this rule'}</strong>
                  <small>{zh ? '后续规则仍可另行匹配' : 'Later rules can still match'}</small>
                </div>
                <FlowLink />
                <div className="ma-flow-skip-end">
                  <CheckCircleIcon aria-hidden="true" />
                  {zh ? '流程结束' : 'Flow ends'}
                </div>
              </div>
            </div>
          </nav>
          <section ref={inspectorRef} className="ma-flow-inspector" aria-label={zh ? '所选步骤配置' : 'Selected step settings'}>
            {currentIssue && (
              <div className="ma-flow-validation ma-flow-current-issue" role="status" tabIndex={-1}>
                <WarningCircleIcon aria-hidden="true" size={17} />
                <span>{currentIssue.messages.join(' · ')}</span>
              </div>
            )}
            {selected.kind === 'trigger' ? (
              <div className="ma-flow-inspector-form">
                <div className="ma-flow-inspector-heading">
                  <strong>{zh ? '触发条件' : 'Trigger conditions'}</strong>
                  <small>{zh ? '收到真实联系人的钉钉来信后，先检查作用范围、时段和冷却。' : 'Incoming messages from verified contacts are checked against scope, time, and cooldown.'}</small>
                </div>
                {policy ? (
                  <div className="ma-flow-policy">
                    <span>{policy.enabled ? (zh ? '全局自动化已启用' : 'Global automation enabled') : zh ? '全局自动化未启用' : 'Global automation disabled'}</span>
                    <span>{policy.respectQuiet ? (zh ? '遵守免打扰时段' : 'Respects quiet hours') : zh ? '不限制免打扰时段' : 'Quiet hours not limiting'}</span>
                    {policy.dryRun ? <span>{zh ? '试运行' : 'Dry run'}</span> : null}
                  </div>
                ) : null}
                {rule.contacts?.length ? (
                  <small className="ma-rule-field-hint">{zh ? `已限定 ${rule.contacts.length} 位联系人，原联系人范围会保留。` : `Limited to ${rule.contacts.length} contacts; the existing restriction is retained.`}</small>
                ) : null}
                <div className="ma-auto-rule-grid">
                  <label className="ma-rule-field">
                    <span>{zh ? '作用范围' : 'Scope'}</span>
                    <select value={rule.scope} onChange={(event) => updateRule({ scope: event.target.value as MessageAutoReplyRule['scope'] })}>
                      {scopes.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="ma-rule-field">
                    <span>{zh ? '名称（可选）' : 'Name (optional)'}</span>
                    <input type="text" maxLength={100} value={rule.name} placeholder={zh ? '便于在自动化列表中识别它' : 'Shown in the automation list'} onChange={(event) => updateRule({ name: event.target.value })} />
                  </label>
                </div>
                <div className="ma-rule-field ma-rule-time-field">
                  <label className="ma-rule-time-toggle">
                    <span>{zh ? '限定生效时段' : 'Limit to a time window'}</span>
                    <input
                      type="checkbox"
                      checked={timeEnabled}
                      onChange={(event) => {
                        if (event.target.checked) updateRule({ timeFrom: '18:00', timeTo: '08:00' });
                        else updateRule({ timeFrom: undefined, timeTo: undefined });
                        touch('time');
                      }}
                    />
                  </label>
                  {timeEnabled && (
                    <div className="ma-rule-time-range">
                      <label>
                        <span>{zh ? '开始' : 'Start'}</span>
                        <input
                          type="time"
                          required
                          value={rule.timeFrom ?? ''}
                          aria-invalid={touched.time && errors.time ? true : undefined}
                          onChange={(event) => {
                            updateRule({ timeFrom: event.target.value });
                            touch('time');
                          }}
                          onBlur={() => touch('time')}
                        />
                      </label>
                      <span aria-hidden="true">{zh ? '至' : 'to'}</span>
                      <label>
                        <span>{zh ? '结束' : 'End'}</span>
                        <input
                          type="time"
                          required
                          value={rule.timeTo ?? ''}
                          aria-invalid={touched.time && errors.time ? true : undefined}
                          onChange={(event) => {
                            updateRule({ timeTo: event.target.value });
                            touch('time');
                          }}
                          onBlur={() => touch('time')}
                        />
                      </label>
                      <small className="ma-rule-field-hint">
                        {zh ? '每天按本机时间生效；结束时间早于开始时间表示跨零点，例如 18:00 至次日 08:00。' : 'Repeats daily in local time; an end earlier than the start crosses midnight, e.g. 18:00 to 08:00.'}
                      </small>
                    </div>
                  )}
                  {touched.time && errors.time && <small className="ma-rule-field-error">{errors.time}</small>}
                </div>
                <div className="ma-rule-field ma-rule-cooldown-field">
                  <label className="ma-rule-time-toggle">
                    <span>{zh ? '单独设置会话冷却' : 'Set a custom cooldown'}</span>
                    <input
                      type="checkbox"
                      checked={cooldownEnabled}
                      onChange={(event) => {
                        if (event.target.checked) {
                          const seconds = rule.cooldownSeconds ?? globalCooldownSeconds;
                          setCooldownInput(displayCooldown(seconds));
                          updateRule({ cooldownSeconds: seconds });
                        } else {
                          updateRule({ cooldownSeconds: undefined });
                        }
                        touch('cooldown');
                      }}
                    />
                  </label>
                  {cooldownEnabled ? (
                    <div className="ma-rule-time-range ma-rule-cooldown-range">
                      <label>
                        <span>{zh ? '冷却时间' : 'Cooldown'}</span>
                        <span className="ma-cooldown-fields">
                          <input
                            type="number"
                            min={0}
                            max={Math.floor(86400 / cooldownFactor)}
                            step={cooldownInput.unit === 's' ? 1 : 'any'}
                            value={cooldownInput.amount}
                            aria-invalid={touched.cooldown && errors.cooldown ? true : undefined}
                            onChange={(event) => {
                              const raw = event.target.value;
                              setCooldownInput((current) => ({ ...current, amount: raw }));
                              const parsed = Number(raw);
                              const seconds = raw.trim() && Number.isFinite(parsed) ? Math.max(0, Math.min(86400, Math.round(parsed * cooldownFactor))) : 0;
                              updateRule({ cooldownSeconds: seconds });
                              touch('cooldown');
                            }}
                            onBlur={() => {
                              touch('cooldown');
                              setCooldownInput(displayCooldown(rule.cooldownSeconds ?? 0, cooldownInput.unit));
                            }}
                          />
                          <select
                            value={cooldownInput.unit}
                            aria-label={zh ? '冷却时间单位' : 'Cooldown unit'}
                            onChange={(event) => {
                              const unit = event.target.value as CooldownUnit;
                              setCooldownInput(displayCooldown(rule.cooldownSeconds ?? 0, unit));
                            }}
                          >
                            {cooldownOptions.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                        </span>
                      </label>
                      <small className="ma-rule-field-hint">
                        {zh
                          ? '同一会话中，距上次自动执行不足该时长时不会再次执行本条自动化；设为 0 表示不限制。'
                          : 'In the same conversation, this automation will not run again until the cooldown has passed since the last automated run; 0 disables the cooldown.'}
                      </small>
                    </div>
                  ) : (
                    <small className="ma-rule-field-hint">
                      {zh ? `跟随全局会话冷却（${cooldownSummaryText(globalCooldownSeconds, zh)}）` : `Uses the global per-conversation cooldown (${cooldownSummaryText(globalCooldownSeconds, zh)}).`}
                    </small>
                  )}
                  {touched.cooldown && errors.cooldown && <small className="ma-rule-field-error">{errors.cooldown}</small>}
                </div>
              </div>
            ) : null}
            {selected.kind === 'match' ? (
              <div className="ma-flow-inspector-form">
                <div className="ma-flow-inspector-heading">
                  <strong>{zh ? '匹配来信' : 'Match the message'}</strong>
                  <small>{zh ? '不匹配时不执行本条规则；优先级沿用自动化列表。' : 'Unmatched messages do not run this rule; rule-list priority is unchanged.'}</small>
                </div>
                <div className="ma-auto-rule-grid">
                  <label className="ma-rule-field">
                    <span>{zh ? '匹配方式' : 'Match'}</span>
                    <select
                      value={rule.match}
                      onChange={(event) => {
                        const match = event.target.value as MessageAutoReplyRule['match'];
                        updateRule({ match });
                        if (match === 'regex' && keywords.length) touch('keywords');
                      }}
                    >
                      {matches.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {!isAi && !isAny && keywords.length > 1 && (
                    <label className="ma-rule-field">
                      <span>{zh ? '关键词组合' : 'Keyword match'}</span>
                      <select value={rule.mode} onChange={(event) => updateRule({ mode: event.target.value as MessageAutoReplyRule['mode'] })}>
                        <option value="any">{zh ? '任一命中' : 'Any match'}</option>
                        <option value="all">{zh ? '全部命中' : 'All match'}</option>
                      </select>
                    </label>
                  )}
                </div>
                {isAny && (
                  <p className="ma-rule-field-hint">
                    {zh ? '任意消息不筛选内容，作用范围内收到的每条来信都会命中（可再限定生效时段）。' : 'Any message matches every incoming message within the scope, optionally limited to the active time window.'}
                  </p>
                )}
                {isAi ? (
                  <label className="ma-rule-field">
                    <span>{zh ? '意图描述' : 'Intent description'}</span>
                    <textarea
                      rows={2}
                      maxLength={1000}
                      value={rule.intent ?? ''}
                      aria-invalid={touched.intent && errors.intent ? true : undefined}
                      placeholder={zh ? '用自然语言描述要识别的意图，例如：对方想索要测试环境链接或访问地址' : 'Describe the intent in natural language, e.g. the sender is asking for the test environment link or URL.'}
                      onChange={(event) => {
                        updateRule({ intent: event.target.value });
                        touch('intent');
                      }}
                      onBlur={() => touch('intent')}
                    />
                    {touched.intent && errors.intent && <small className="ma-rule-field-error">{errors.intent}</small>}
                    <small className="ma-rule-field-hint">{zh ? 'AI 会分析来信意图是否匹配，命中后再依次执行下面添加的动作。' : 'AI analyzes the incoming intent before running the added actions.'}</small>
                  </label>
                ) : isAny ? null : (
                  <label className="ma-rule-field">
                    <span>{rule.match === 'regex' ? (zh ? '正则表达式（每行一个）' : 'Regex patterns (one per line)') : zh ? '关键词（每行一个）' : 'Keywords (one per line)'}</span>
                    <textarea
                      rows={2}
                      maxLength={10000}
                      value={rule.keywords.join('\n')}
                      aria-invalid={touched.keywords && errors.keyword ? true : undefined}
                      placeholder={
                        rule.match === 'regex'
                          ? zh
                            ? '例如：^测试.*$'
                            : 'For example: ^test.*$'
                          : rule.match === 'equals'
                            ? zh
                              ? '每行一个完整的消息文本'
                              : 'One exact message per line'
                            : zh
                              ? '例如：测试环境'
                              : 'For example: test environment'
                      }
                      onChange={(event) => {
                        updateRule({ keywords: event.target.value.split('\n') });
                        touch('keywords');
                      }}
                      onBlur={() => touch('keywords')}
                    />
                    {touched.keywords && errors.keyword && <small className="ma-rule-field-error">{errors.keyword}</small>}
                  </label>
                )}
              </div>
            ) : null}
            {selected.kind === 'processing' || selected.kind === 'step' ? (
              <div className="ma-flow-inspector-form">
                <div className="ma-flow-inspector-heading">
                  <strong>{zh ? '前置处理' : 'Before actions'}</strong>
                  <small>{zh ? '每步只能引用此前的结果。调整顺序可能需要重新选择内容。' : 'A step may reference only earlier outputs. Reordering may require updating references.'}</small>
                </div>
                <ProcessingSteps
                  client={client}
                  model={model}
                  selectedIndex={selected.kind === 'step' ? selected.index : null}
                  onSelectionChange={(index) => chooseNode(index === null ? { kind: 'processing' } : { kind: 'step', index })}
                  onPreset={
                    rule.actions.length
                      ? undefined
                      : (steps, reply) => {
                          const id = crypto.randomUUID();
                          updateRule({ steps, actions: [{ id, type: 'reply', reply }] });
                          chooseNode({ kind: 'step', index: 0 });
                        }
                  }
                  zh={zh}
                  libraries={libraries}
                  steps={rule.steps ?? []}
                  onChange={(steps) => updateRule({ steps })}
                />
                {!missingLibrary && !validProcessing(rule) && (
                  <small className="ma-rule-field-error">{zh ? '请补全处理步骤。若调整了顺序或名称，请重新选择要使用的内容。' : 'Complete each step and check names and variable references.'}</small>
                )}
              </div>
            ) : null}
            {selected.kind === 'actions' || selected.kind === 'action' ? (
              <div className="ma-flow-inspector-form">
                <div className="ma-flow-inspector-heading">
                  <strong>{zh ? '执行动作' : 'Actions'}</strong>
                  <small>{zh ? '命中后按配置顺序尝试各动作；各自结果独立记录。' : 'Actions are attempted in the listed order and outcomes are recorded independently.'}</small>
                </div>
                <div className="ma-rule-actions-builder">
                  <div>
                    <span className="ma-rule-field-title">{zh ? '执行动作' : 'Actions'}</span>
                    <small className="ma-rule-field-hint">
                      {zh ? '至少保留一个执行动作；可添加多个并按顺序执行。要替换最后一个动作，请先添加新动作。' : 'At least one action is required. Add more actions to run in order; add another before replacing the last action.'}
                    </small>
                  </div>
                  {rule.actions
                    .filter((action) => selected.kind === 'action' && selected.id === action.id)
                    .map((action) =>
                      action.type === 'reply' ? (
                        <div className="ma-rule-action-card" key={action.id}>
                          <div className="ma-rule-action-head">
                            <span>{zh ? '自动回复' : 'Auto reply'}</span>
                            <div className="ma-flow-action-order">
                              <Button type="button" size="compact" disabled={rule.actions[0]?.id === action.id} onClick={() => moveAction(action.id, -1)}>
                                {zh ? '上移' : 'Up'}
                              </Button>
                              <Button type="button" size="compact" disabled={rule.actions.at(-1)?.id === action.id} onClick={() => moveAction(action.id, 1)}>
                                {zh ? '下移' : 'Down'}
                              </Button>
                              <Button
                                type="button"
                                size="compact"
                                disabled={rule.actions.length <= 1}
                                title={rule.actions.length <= 1 ? (zh ? '至少保留一个执行动作，请先添加新动作。' : 'Keep at least one action. Add another first.') : undefined}
                                onClick={() => removeAction(action.id)}
                              >
                                {zh ? '移除' : 'Remove'}
                              </Button>
                            </div>
                          </div>
                          <ContentSource
                            zh={zh}
                            label={zh ? '发给对方的内容' : 'What to send'}
                            steps={rule.steps ?? []}
                            value={action.reply}
                            onChange={(reply) => {
                              updateRule({ steps: rule.steps ?? [] });
                              updateAction(action.id, { reply });
                            }}
                            onBlur={() => touchAction(action.id)}
                          />
                          {touchedActions[action.id] && actionErrors.get(action.id) && <small className="ma-rule-field-error">{actionErrors.get(action.id)}</small>}
                        </div>
                      ) : (
                        <div className="ma-rule-action-card" key={action.id}>
                          <div className="ma-rule-action-head">
                            <span>{zh ? '写入钉钉 AI 表格' : 'Write to DingTalk AI table'}</span>
                            <div className="ma-flow-action-order">
                              <Button type="button" size="compact" disabled={rule.actions[0]?.id === action.id} onClick={() => moveAction(action.id, -1)}>
                                {zh ? '上移' : 'Up'}
                              </Button>
                              <Button type="button" size="compact" disabled={rule.actions.at(-1)?.id === action.id} onClick={() => moveAction(action.id, 1)}>
                                {zh ? '下移' : 'Down'}
                              </Button>
                              <Button
                                type="button"
                                size="compact"
                                disabled={rule.actions.length <= 1}
                                title={rule.actions.length <= 1 ? (zh ? '至少保留一个执行动作，请先添加新动作。' : 'Keep at least one action. Add another first.') : undefined}
                                onClick={() => removeAction(action.id)}
                              >
                                {zh ? '移除' : 'Remove'}
                              </Button>
                            </div>
                          </div>
                          <TableRecordConfig
                            steps={rule.steps ?? []}
                            onVariable={() => updateRule({ steps: rule.steps ?? [] })}
                            zh={zh}
                            client={client}
                            value={action}
                            autoOpen={pendingTablePicker === action.id}
                            onAutoOpen={() => setPendingTablePicker((current) => (current === action.id ? null : current))}
                            onChange={(tableRecord) => updateTable(action.id, tableRecord)}
                          />
                          {actionErrors.get(action.id) && <small className="ma-rule-field-error">{actionErrors.get(action.id)}</small>}
                          <small className="ma-rule-field-hint">
                            {zh ? '每次命中新增一条记录。写入结果未知时不会自动重试，可在时间线查看状态。' : 'Inserts one record using the field mappings. Ambiguous writes are never replayed automatically; check status in the timeline.'}
                          </small>
                        </div>
                      ),
                    )}
                  {selected.kind === 'actions' ? (
                    <div className="ma-action-add">
                      <Button type="button" size="compact" className="ma-add-rule" disabled={rule.actions.length >= 30} aria-expanded={actionMenuOpen} onClick={() => setActionMenuOpen((open) => !open)}>
                        <PlusIcon aria-hidden="true" />
                        {zh ? '添加执行动作' : 'Add action'}
                      </Button>
                      {actionMenuOpen && (
                        <div className="ma-action-menu" role="menu" aria-label={zh ? '选择执行动作类型' : 'Choose action type'}>
                          {actionOptions.map((option) => (
                            <button type="button" role="menuitem" className="ma-action-option" key={option.value} onClick={() => addAction(option.value)}>
                              <strong>{option.label}</strong>
                              <small>{option.description}</small>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : null}
                  {rule.actions.length === 0 && <p className="ma-rule-action-empty">{zh ? '请点击「添加执行动作」主动选择并添加至少一个执行动作；可添加多个。' : 'Click “Add action” to add one or more actions.'}</p>}
                </div>
              </div>
            ) : null}
            {selected.kind === 'result' ? (
              <div className="ma-flow-inspector-form">
                <div className="ma-flow-inspector-heading">
                  <strong>{zh ? '执行结果与安全边界' : 'Outcomes and safety'}</strong>
                  <small>{zh ? '这是规则流程预览，不会在编辑中发送消息或写入表格。' : 'This is a rule preview; editing does not send messages or write records.'}</small>
                </div>
                <div className="ma-flow-result">
                  <strong>{zh ? '匹配成功后的行为' : 'When a rule matches'}</strong>
                  <div className="ma-flow-result-counts">
                    <span>
                      <strong>{rule.steps?.length ?? 0}</strong>
                      {zh ? '个前置处理步骤' : 'processing steps'}
                    </span>
                    <span>
                      <strong>{rule.actions.length}</strong>
                      {zh ? '个执行动作' : 'actions'}
                    </span>
                  </div>
                  <ul className="ma-flow-result-rules">
                    <li>{zh ? '前置处理的失败策略按各步骤配置（停止、跳过或默认值）；停止时不会发送后续动作。' : 'Processing failure follows each step’s policy. Stop prevents the action chain.'}</li>
                    <li>
                      {zh
                        ? '动作按顺序尝试，成功、失败、未知或试运行由实际执行记录确认；未知写入不自动重试。'
                        : 'Actions are attempted in order. Actual success, failure, unknown or dry-run outcomes appear in history; uncertain writes are not replayed.'}
                    </li>
                  </ul>
                </div>
                {policy?.dryRun ? (
                  <p className="ma-rule-field-hint">{zh ? '当前全局试运行已开启：记录执行意图，不向对方发送回复或写表。' : 'Global dry run is on: execution intent is recorded without sending replies or writing records.'}</p>
                ) : null}
                {errors.invalid || missingLibrary ? (
                  <div role="alert" className="ma-flow-validation">
                    <WarningCircleIcon aria-hidden="true" size={17} />
                    <span>{zh ? '规则尚不能保存，请检查有警示的步骤、变量引用及执行动作。' : 'Rule is not ready. Check flagged steps, variable references and actions.'}</span>
                  </div>
                ) : (
                  <p className="ma-rule-field-hint">{zh ? '配置检查通过；返回列表后仍须保存偏好，规则才会生效。' : 'Configuration checks passed. Save preferences after returning to the list to apply the rule.'}</p>
                )}
              </div>
            ) : null}
          </section>
        </div>
        {(errors.invalid || missingLibrary) && (
          <small className="ma-rule-field-error">{zh ? '尚有未完成的配置；修复前置问题后将继续检查引用。' : 'Configuration is incomplete; references are checked again after prior issues are fixed.'}</small>
        )}
        {automationNeedsModel(rule) && !model.trim() && (
          <div className="ma-auto-model-warning" role="status">
            <span>{zh ? 'AI 匹配和 AI 前置处理需要先在「分析与回复」选择全局默认模型。' : 'AI matching and processing need a default model in “Replies”.'}</span>
          </div>
        )}
      </div>
    </FormDialog>
  );
}
