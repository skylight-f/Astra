import type { NativeConversationAttachmentInput } from './codexNativeConversationContracts.js';

/** 正文或文件名无法形成标题时使用的任务占位。 */
export const localConversationPlaceholderTitle = '新任务';

/** 标题只保留合理的数据上限；具体显示长度由展示容器按宽度省略。 */
export const conversationTitleMaxCharacters = 80;

/** 旧版临时标题的截断规则，仅用于识别存量系统标题并替换为自动标题。 */
const legacyLocalTitleHanMaxCharacters = 20;
const legacyLocalTitleNonHanMaxCharacters = 80;
const legacyLocalTitleMaxWords = 10;
const legacyProjectTitleMaxCharacters = 48;

/** 去掉模型常见的外层引号，长度按 Unicode 字符计算。 */
export function normalizeConversationTitle(text: string): string | null {
  const title = text
    .trim()
    .replace(/^["'“「『]|["'”」』]$/gu, '')
    .trim();
  return title && /[\p{L}\p{N}]/u.test(title) && [...title].length <= conversationTitleMaxCharacters && !/[<>`\p{Cc}]/u.test(title) ? title : null;
}

/** 提取临时标题的首行，清除标记及控制字符后按词数上限拼接。 */
function localConversationWords(text: string, attachments: readonly { name: string }[], maxWords: number): string {
  const firstLine = text.split(/\r\n?|\n/u).find((line) => line.trim()) ?? attachments.find((attachment) => attachment.name.trim())?.name ?? '';
  return firstLine
    .replace(/[<>`\p{Cc}]/gu, ' ')
    .trim()
    .split(/\s+/u)
    .slice(0, maxWords)
    .join(' ');
}

/** 从用户原话或附件名提取临时标题，空值表示来源无法形成标题。 */
export function localConversationTitle(text: string, attachments: readonly { name: string }[] = []): string | null {
  const words = localConversationWords(text, attachments, Number.POSITIVE_INFINITY);
  return normalizeConversationTitle([...words].slice(0, conversationTitleMaxCharacters).join(''));
}

/** 旧版临时标题按中文 20 字、其他语言 10 词且不超过 80 字符截断。 */
export function legacyLocalConversationTitle(text: string, attachments: readonly { name: string }[] = []): string | null {
  const words = localConversationWords(text, attachments, legacyLocalTitleMaxWords);
  const limit = /\p{Script=Han}/u.test(words) ? legacyLocalTitleHanMaxCharacters : legacyLocalTitleNonHanMaxCharacters;
  return normalizeConversationTitle([...words].slice(0, limit).join(''));
}

/** 按指定字符上限截取首条正文或附件名作为初始标题。 */
function projectConversationTitle(prompt: string, attachments: NativeConversationAttachmentInput[] | undefined, maxCharacters: number): string {
  const firstLine = prompt
    .split(/\r\n?|\n/u)
    .map((line) => line.replace(/\s+/gu, ' ').trim())
    .find(Boolean);
  if (firstLine) return [...firstLine].slice(0, maxCharacters).join('');
  const attachmentName = attachments?.find((attachment) => attachment.name.trim())?.name.trim();
  if (attachmentName) return [...attachmentName].slice(0, maxCharacters).join('');
  throw Object.assign(new Error('Project conversation content or attachments are required.'), { code: 'ASTRA_INVALID_CONVERSATION_START' });
}

/** 会话标题只取当前用户输入，不借 Provider 回显猜测。 */
export function projectNativeConversationTitle(prompt: string, attachments: NativeConversationAttachmentInput[] | undefined): string {
  return projectConversationTitle(prompt, attachments, conversationTitleMaxCharacters);
}

/** 旧版项目会话标题固定截到 48 字符。 */
export function legacyProjectNativeConversationTitle(prompt: string, attachments: NativeConversationAttachmentInput[] | undefined): string {
  return projectConversationTitle(prompt, attachments, legacyProjectTitleMaxCharacters);
}
