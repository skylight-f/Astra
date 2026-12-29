import { redactConversationPreviewText, redactRuntimeCredentialText } from './credentialTextRedaction.js';

export type PortableHistoryRole = 'user' | 'assistant' | 'tool';

/** 交接只取可见正文。结构化工具参数、附件路径、浏览器批注和可回读原件的句柄均不跟随。 */
export function sharedCodexHistoryText(content: unknown): string {
  const message = content && typeof content === 'object' ? (content as Record<string, unknown>) : {};
  if (message.type === 'tool_call' || message.type === 'tool_result' || message.type === 'reasoning') return '';
  const text = typeof content === 'string' ? content : typeof message.displayText === 'string' ? message.displayText : message.text;
  if (typeof text !== 'string') return '';
  // 整行移除认证头和带引号的赋值，以免只处理第一个值或留下 Cookie 的后半段。
  const filtered = redactConversationPreviewText(text)
    .text.replace(
      /\b(?:authorization|proxy-authorization|(?:set-)?cookie|(?:[\w-]{1,80}[_-])?(?:api[_-]?key|(?:access|refresh|id)[_-]?token|token|password|passwd|(?:client[_-]?)?secret|private[_-]?key))["']?[ \t]*[:=][^\r\n]*/giu,
      '[REDACTED]',
    )
    .replace(/--(?:api-key|token|secret|password|client-secret)\b[ \t]+[^\r\n]*/giu, '[REDACTED]')
    .replace(/\b(?:basic|bearer)\s+[a-z0-9._~+/-]+=*/giu, '[REDACTED]')
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^/\s?#]*@/giu, '$1[REDACTED]@')
    .replace(/\bconversation_tool_(?:result|image)_[\w-]+/gu, '[已省略工具原件]')
    .replace(/\bdata:[^\s,]*,[^\s]+/giu, '[已省略媒体]');
  return redactRuntimeCredentialText(filtered).text.trim();
}

/** 确认正文入库时顺带生成本地摘录。按码点保留首尾，避免截断代理对或只留下开场白。 */
export function conversationHandoffExcerpt(role: PortableHistoryRole, content: unknown, reasoningSource?: unknown, toolPairId?: string | null): string {
  if (role === 'tool' || toolPairId || (typeof reasoningSource === 'object' && reasoningSource && 'readableSummary' in reasoningSource && reasoningSource.readableSummary)) return '';
  const text = sharedCodexHistoryText(content);
  const limit = role === 'user' ? 1200 : 800;
  if (text.length <= limit) return text;
  const first = Array.from(text.slice(0, limit))
    .slice(0, limit / 2)
    .join('');
  const last = Array.from(text.slice(-limit))
    .slice(-limit / 2)
    .join('');
  return first.length + last.length >= text.length ? text : `${first}\n[…中间内容省略…]\n${last}`;
}

export interface PortableHistoryEntry {
  sequence: number;
  role: PortableHistoryRole;
  content: unknown;
  sourceSegmentId: string;
  sourceRuntime: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'codebuddy' | 'doubao';
  toolPairId?: string;
  convertedReasoning?: boolean;
}

export interface PortableConversationContext {
  conversationId: string;
  throughModelHistorySequence: number;
  entries: PortableHistoryEntry[];
  capabilityLosses: Array<{
    sequence: number;
    kind: 'hidden_reasoning_omitted' | 'reasoning_signature_omitted' | 'media_omitted' | 'dangling_tool_closed' | 'history_excerpted';
    detail: string;
  }>;
}

/** app-server v2 additionalContext 的单个命名条目。 */
export interface CodexAdditionalContextEntry {
  kind: 'application' | 'untrusted';
  value: string;
}

/** Codex bootstrap 的可信清单与不可信正文必须使用 app-server 的精确线协议。 */
export type CodexBootstrapAdditionalContext = Record<string, CodexAdditionalContextEntry>;
