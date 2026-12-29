import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { isIgnoredDingTalkServiceConversation, type MessageSourceSettings } from '@astra/shared';
import { findDingTalkCli } from './dingTalkCalendarSource.js';
import { dwsFailure } from './dingTalkEventBus.js';
import { parseDingTalkEvent, type IncomingMessage } from './dingTalkMessageSource.js';

const exec = promisify(execFile);
const halfHour = 30 * 60 * 1000;
export interface MessageRecoveryGap {
  start: number;
  end: number;
  paused?: boolean;
  retryAt?: number;
}

/** 优先恢复最近半小时，过往空档每轮处理一段。手动查询不改变后台进度。 */
export function recoveryWindow(since: number, enabledAt: number, gaps: MessageRecoveryGap[], manual: boolean, history: boolean) {
  const now = Math.floor(Date.now() / 1000) * 1000;
  const remaining = gaps.slice();
  const gap = history && !manual && remaining.find((item) => !item.paused && (!item.retryAt || item.retryAt <= Date.now()));
  if (gap) {
    const end = Math.min(gap.end, Math.floor(gap.start / 1000) * 1000 + halfHour);
    remaining.splice(remaining.indexOf(gap), 1, ...(end < gap.end ? [{ start: end, end: gap.end }] : []));
    return { start: gap.start, end, historical: true, remaining, retrying: Boolean(gap.retryAt) };
  }
  const from = manual ? now - halfHour : Math.max(enabledAt, since - 3000);
  const start = Math.max(from, now - halfHour);
  if (from < start) remaining.push({ start: from, end: start });
  return { start, end: now, historical: false, remaining, retrying: false };
}

/** 不完整的区间保留到重新授权，不在每轮巡检反复读取无权限的会话。 */
export function deferRecovery(gaps: MessageRecoveryGap[], start: number, end: number, retryAt?: number): MessageRecoveryGap[] {
  if (retryAt) return [...gaps, { start, end, retryAt }];
  const remaining = gaps.filter((gap) => {
    if (!gap.paused || gap.end < start || gap.start > end) return true;
    start = Math.min(start, gap.start);
    end = Math.max(end, gap.end);
    return false;
  });
  return [...remaining, { start, end, paused: true }];
}

const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z');
type Result = {
  complete?: boolean;
  messages?: Record<string, unknown>[];
  data?: { complete?: boolean; conversations?: { conversationId: string; type: string; name: string }[] };
  result?: { orgEmployeeModel?: { corpId: string; userId: string; openDingTalkId: string } }[];
};

/** 只取活跃会话的元数据。私聊逐个使用确定的会话 ID，群聊仅查直接提及，避免批量查询跨组织越权。 */
export async function recoverDingTalkMessages(settings: MessageSourceSettings, start: number, end: number, signal: AbortSignal, manual = false) {
  const cli = findDingTalkCli();
  if (!cli) throw new Error('未找到 DWS');
  const read = async (...args: string[]): Promise<Result> => {
    signal.throwIfAborted();
    const { stdout } = await exec(cli, ['--profile', settings.profile, ...args, '--format', 'json'], {
      cwd: homedir(),
      windowsHide: true,
      signal,
      timeout: 20000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return JSON.parse(stdout) as Result;
  };
  const self = await read('contact', 'user', 'get-self');
  const me = self.result?.map((i) => i.orgEmployeeModel).find((i) => i && i.corpId + ':' + i.userId === settings.profile);
  if (!me?.openDingTalkId) throw new Error('当前账号身份不可用');
  const range = ['--start', iso(start), '--end', iso(end)];
  const recent = (await read('chat', '+recent-conversations', ...range)).data;
  if (!Array.isArray(recent?.conversations)) throw new Error('会话目录不可用');
  const conversations = new Map(recent.conversations.map((c) => [c.conversationId, c]));
  const direct = settings.direct ? recent.conversations.filter((c) => c.type === 'direct' && c.conversationId && !isIgnoredDingTalkServiceConversation(c.name)) : [];
  let complete = recent.complete === true && (!manual || direct.length <= 15);
  let retryAt = 0;
  let denied = false;
  const collected: IncomingMessage[] = [];
  const search = async (id?: string) => {
    try {
      const response = await read('chat', '+search-msg', ...range, ...(id ? ['--chat-id', id] : ['--at-me']), '--no-enrich', '--no-reactions', '--page-all');
      if (!response.complete || !Array.isArray(response.messages)) complete = false;
      for (const m of response.messages ?? []) {
        if (typeof m.conversationId !== 'string' || (id ? m.conversationId !== id : conversations.get(m.conversationId)?.type === 'direct')) continue;
        if (isIgnoredDingTalkServiceConversation(conversations.get(m.conversationId)?.name ?? '')) continue;
        if (!m.senderId) {
          complete = false;
          continue;
        }
        if (m.senderId === me.openDingTalkId || m.senderId === me.userId) continue;
        const createdAt = Date.parse(String(m.createTime ?? m.time));
        if (!Number.isFinite(createdAt) || createdAt < start || createdAt >= end) continue;
        const message = parseDingTalkEvent(
          {
            type: id ? 'user_im_message_receive_o2o_all' : 'user_im_message_receive_at',
            conversation_id: m.conversationId,
            conversation_title: conversations.get(m.conversationId)?.name,
            sender: m.sender,
            sender_open_dingtalk_id: m.senderId,
            message_id: m.messageId,
            event_time: createdAt,
            content: m.text,
            is_robot: m.isRobot,
            sender_type: m.senderType,
            at_all: m.atAll,
          },
          settings,
        );
        if (message) collected.push(message);
      }
    } catch (error) {
      signal.throwIfAborted();
      const failure = dwsFailure((error as { stderr?: string })?.stderr);
      if (failure.blocked || failure.retryable === false) denied = true;
      else if (failure.retryable || (error as { killed?: boolean })?.killed) retryAt = Math.max(retryAt, Date.now() + 45_000, failure.retryAt ?? 0);
      complete = false;
    }
  };
  if (settings.mentions) await search();
  for (let offset = 0; offset < direct.length; offset += 15) {
    if (offset) await delay(1000, undefined, { signal });
    for (const conversation of direct.slice(offset, offset + 15)) await search(conversation.conversationId);
    if (manual) break;
  }
  return { messages: collected.sort((a, b) => a.createdAt - b.createdAt), complete, retryAt: denied ? 0 : retryAt };
}
