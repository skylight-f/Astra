import { isIgnoredDingTalkServiceConversation, type MessageInput, type MessageSourceSettings, type MessageSourceState } from '@astra/shared';
import type { DingTalkEventBus } from './dingTalkEventBus.js';
import { DingTalkEventStream } from './dingTalkEventStream.js';
import { readDingTalkSelfIds } from './dingTalkSelf.js';

const directEvent = 'user_im_message_receive_o2o_all';
const mentionEvent = 'user_im_message_receive_at';
const string = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

export interface IncomingMessage {
  input: MessageInput;
  senderId: string;
  conversationId: string;
  originalId?: string;
  messageId: string;
  createdAt: number;
  /** 发送人是当前账号自己：该消息属于用户已发出的消息，不是来信。 */
  outgoing?: boolean;
}

export function parseDingTalkEvent(event: Record<string, unknown>, settings: MessageSourceSettings, selfIds: readonly string[] = []): IncomingMessage | null {
  const direct = event.type === directEvent;
  if (direct ? !settings.direct : event.type !== mentionEvent || !settings.mentions) return null;
  const senderId = string(event.sender_open_dingtalk_id);
  const conversationId = string(event.conversation_id);
  const messageId = string(event.message_id) || string(event.event_id);
  if (!conversationId || !messageId || (!senderId && !direct)) throw new Error('消息身份不完整');
  const sender = string(event.sender);
  const content = string(event.content);
  const group = direct ? '' : string(event.conversation_title) || string(event.group_name) || '群聊';
  if (isIgnoredDingTalkServiceConversation(sender) || (!direct && isIgnoredDingTalkServiceConversation(group))) return null;
  if (settings.skipBots && (event.is_robot === true || event.sender_type === 'robot' || event.sender_type === 'system')) return null;
  if (!direct && !settings.mentionAll && (event.at_all === true || /^@(所有人|全体成员|all)(?:\s|$)/i.test(content))) return null;
  const timestamp = Number(event.event_time || event.timestamp) || Date.parse(string(event.create_time));
  const text = content || (Array.isArray(event.forward_messages) && event.forward_messages.length ? '[合并转发]' : '[非文本消息]');
  return {
    input: { kind: direct ? 'direct' : 'mention', sender: sender || '钉钉用户', group, text },
    senderId: senderId || 'direct:' + conversationId,
    conversationId,
    originalId: string(event.message_id),
    messageId,
    createdAt: Number.isSafeInteger(timestamp) && timestamp > 0 ? timestamp : Date.now(),
    ...(senderId && selfIds.includes(senderId) ? { outgoing: true } : {}),
  };
}

/** 配置切换时先等旧消费者退出，身份查询与重连都绑定到这一份配置。 */
export class DingTalkMessageSource {
  private stream: DingTalkEventStream | null = null;
  private closing: Promise<void> = Promise.resolve();
  private generation = 0;
  private state: MessageSourceState = 'off';
  private transport: MessageSourceState = 'off';

  constructor(
    private readonly handlers: {
      bus: DingTalkEventBus;
      receive(profile: string, message: IncomingMessage): void;
      changed(state: MessageSourceState): void;
      canListen(): boolean;
      resume(reauthorized?: boolean): void;
    },
  ) {}

  private update(state: MessageSourceState) {
    if (this.state === state) return;
    this.state = state;
    this.handlers.changed(state);
  }

  async configure(settings: MessageSourceSettings | null) {
    const generation = ++this.generation;
    if (this.stream) this.closing = this.stream.close();
    this.stream = null;
    this.transport = settings?.listening ? 'connecting' : 'off';
    this.update(this.transport);
    await this.closing;
    if (generation !== this.generation || !settings?.listening) return;
    const keys = [...(settings.direct ? [directEvent] : []), ...(settings.mentions ? [mentionEvent] : [])];
    if (!keys.length) return this.update('off');
    let selfIds: string[] = [];
    this.stream = new DingTalkEventStream({
      bus: this.handlers.bus,
      profile: settings.profile,
      keys,
      active: this.handlers.canListen,
      resume: this.handlers.resume,
      changed: (state) => {
        this.transport = state;
        if (this.state !== 'storage_error') this.update(state);
      },
      prepare: async (cli, signal) => {
        if (!selfIds.length) selfIds = await readDingTalkSelfIds(cli, settings.profile, signal);
        return selfIds.length > 0;
      },
      receive: (line, keys) => {
        if (this.state === 'storage_error') return;
        let message: IncomingMessage | null;
        try {
          const event = JSON.parse(line) as Record<string, unknown>;
          if (typeof event.type === 'string' && !keys.includes(event.type)) return;
          message = parseDingTalkEvent(event, settings, selfIds);
        } catch {
          this.update('invalid_event');
          return;
        }
        if (!message) return;
        try {
          this.handlers.receive(settings.profile, message);
          if (this.state === 'invalid_event') this.update(this.transport);
        } catch {
          this.storageFailed();
        }
      },
    });
  }

  /** 暂停写入期间保留订阅和创建次数。由宿主确认数据库可以提交后，再检查连接并补收。 */
  storageFailed() {
    this.update('storage_error');
  }

  async storageRestored(settings: MessageSourceSettings) {
    if (this.state !== 'storage_error') return;
    if (!this.stream) return this.configure(settings);
    this.update(this.transport);
    this.stream.checkNow();
  }

  /** 主动核对不重置补收游标，也不重启健康的订阅。 */
  check() {
    this.stream?.checkNow(true);
  }
}
