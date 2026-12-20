import type { ConversationResource } from '@astra/shared';
import { isAssistantDeliverableItem, type NativeSessionItemBuffer } from './sessionTypes.js';

export type ThreadItemRole = 'user' | 'assistant' | 'commentary' | 'notice' | 'tool' | 'file' | 'image' | 'request' | 'error' | 'unknown';

function normalizeType(value: string): string {
  return value.toLocaleLowerCase().replace(/[\s_\-/]+/g, '');
}

/** 资源是否为图片；与预览层判定一致，避免侧栏判断引用完整预览模块。 */
function isImageResource(resource: ConversationResource): boolean {
  return resource.kind === 'attachment' ? resource.previewKind === 'image' : resource.kind === 'file' && !resource.externalReference && resource.iconKind === 'image';
}

export function itemRole(item: NativeSessionItemBuffer): ThreadItemRole {
  const type = normalizeType(item.type);
  if (type === 'servicetiernotice' || (type === 'systemmessage' && item.payload.kind === 'service_tier_downgrade')) return 'notice';
  if (isAssistantDeliverableItem(item)) {
    const deliverables = item.resources.filter((resource) => resource.delivery === 'assistant');
    return deliverables.length > 0 && deliverables.every(isImageResource) ? 'image' : 'assistant';
  }
  if (type === 'usermessage' || type === 'user') return 'user';
  if (type === 'agentmessage' || type === 'assistantmessage' || type === 'assistant' || type === 'message') return 'assistant';
  if (type === 'reasoning' || type === 'plan' || type === 'commentary' || type === 'analysis' || type === 'contextupdate') return 'commentary';
  if (type === 'filechange' || type === 'file') return 'file';
  if (type === 'imagegeneration') return item.status === 'failed' ? 'error' : 'image';
  if (['commandexecution', 'command', 'mcptoolcall', 'dynamictoolcall', 'websearch', 'imageview', 'toolcall', 'tool', 'providerevent', 'hookprompt', 'sleep', 'enteredreviewmode', 'exitedreviewmode'].includes(type)) return 'tool';
  if (type.includes('request') || type.includes('approval')) return 'request';
  if (type === 'error' || type.endsWith('error') || item.status === 'failed') return 'error';
  return 'unknown';
}
