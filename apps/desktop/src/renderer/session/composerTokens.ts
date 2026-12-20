import type { PluginSkillReference } from './sessionTypes.js';

export type StructuredTokenKind = 'expert' | 'skill' | 'plugin' | 'plugin-skill' | 'computer';

/** 保留标签展示范围、结构化身份与模型可识别的调用文本。 */
export interface StructuredToken {
  id: string;
  kind: StructuredTokenKind;
  start: number;
  end: number;
  label: string;
  stableId: string;
  /** 扩展与电脑操作的显式调用文本；员工标签通过结构化字段提交。 */
  invocation?: string;
}

export interface StructuredComposerSelection {
  displayText: string;
  promptText: string;
  expertMentions: Array<{ employeeId: string }>;
  skillReferences: Array<{ id: string }>;
  pluginReferences: PluginSkillReference[];
  /** 可选的电脑操作意图，不是每轮授权开关。 */
  computerUseRequested: boolean;
  /** 保存可编辑草稿中引用的实际位置与身份。 */
  composerTokens?: StructuredToken[];
}

export function selectionFromTokens(value: string, tokens: StructuredToken[]): StructuredComposerSelection {
  const ordered = [...tokens].sort((left, right) => left.start - right.start);
  let cursor = 0;
  let promptText = '';
  for (const token of ordered) {
    promptText += value.slice(cursor, token.start) + (token.invocation ?? '');
    cursor = token.end;
  }
  promptText += value.slice(cursor);
  return {
    displayText: value,
    // 空格、制表符和行尾双空格具有 Markdown 语义，不能为清理标签间距而压缩正文。
    promptText,
    expertMentions: ordered.filter((token) => token.kind === 'expert').map((token) => ({ employeeId: token.stableId })),
    skillReferences: ordered.filter((token) => token.kind === 'skill').map((token) => ({ id: token.stableId })),
    pluginReferences: ordered.filter((token) => token.kind === 'plugin' || token.kind === 'plugin-skill').map((token) => ({ kind: token.kind === 'plugin' ? ('plugin' as const) : ('skill' as const), id: token.stableId })),
    computerUseRequested: ordered.some((token) => token.kind === 'computer'),
    composerTokens: ordered,
  };
}

/** 保留正文编辑范围外的引用，并更新后续标签的位置。 */
export function reconcileTokens(previousValue: string, nextValue: string, tokens: StructuredToken[]): StructuredToken[] {
  if (tokens.length === 0) return tokens;
  let prefix = 0;
  while (prefix < previousValue.length && prefix < nextValue.length && previousValue[prefix] === nextValue[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < previousValue.length - prefix && suffix < nextValue.length - prefix && previousValue[previousValue.length - 1 - suffix] === nextValue[nextValue.length - 1 - suffix]) suffix += 1;
  const previousEnd = previousValue.length - suffix;
  const delta = nextValue.length - previousValue.length;
  return tokens
    .flatMap((token) => {
      if (token.end <= prefix) return [token];
      if (token.start >= previousEnd) return [{ ...token, start: token.start + delta, end: token.end + delta }];
      return [];
    })
    .filter((token) => nextValue.slice(token.start, token.end) === token.label);
}
