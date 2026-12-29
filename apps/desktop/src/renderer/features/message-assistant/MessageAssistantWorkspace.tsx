import { ArrowsClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowsClockwise';
import { FunnelSimpleIcon } from '@phosphor-icons/react/dist/csr/FunnelSimple';
import { SparkleIcon } from '@phosphor-icons/react/dist/csr/Sparkle';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';
import { WorkspaceHeaderTabs, useWorkspaceTab } from '../../features/workspace/WorkspaceHeaderTabs.js';
import { MessageSources } from './MessageSources.js';
import { MessageReplyComposer } from './MessageReplyComposer.js';
import { useMessageModels, type MessageModels } from './useMessageModels.js';
import { resolveMessageReplySettings, type DingTalkContact, type MessageInput, type MessageEdits, type ReplyTarget } from '@astra/shared';
import { MessageTimeline } from './MessageTimeline.js';
import { MessageAvatar } from './MessageAvatar.js';
import type { InboxController } from './useMessageInbox.js';
import type { MessageAssistantApiClient } from './messageAssistantApiClient.js';
import { useState, useEffect, useRef } from 'react';
import { TrayIcon } from '@phosphor-icons/react/dist/csr/Tray';
import { GearSixIcon } from '@phosphor-icons/react/dist/csr/GearSix';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import type { MessageTaskDraft, SaveMessageImages } from './messageTaskDraft.js';
import { Button } from '../../ui/Button.js';
import { FormDialog } from '../../ui/FormDialog.js';
import { MessageAssistantSettings, type AccountReader, type SettingsSection } from './MessageAssistantSettings.js';
import type { AppShellSettings } from '../settings/settingsContracts.js';
import { StartConversation } from './StartConversation.js';
import { sourceLabel, buildReplyRequest, readPreferences, conversationName, type InboxMessage } from './messageAssistantModel.js';

type Props = {
  target: { id: string } | null;
  clearTarget(value: null): void;
  client: (AccountReader & MessageAssistantApiClient) | null;
  zh: boolean;
  appearance: AppShellSettings['appearance'];
  projects: readonly { id: string; name: string }[];
  inbox: InboxController;
  saveImages: SaveMessageImages;
  onCreateTask(draft: MessageTaskDraft & { projectId: string }): void;
};
type Filter = 'all' | 'unread' | 'done' | 'todo';

function AddMessage({ zh, onAdd, onClose }: { zh: boolean; onAdd(message: MessageInput & { id: string }): Promise<boolean>; onClose(): void }) {
  const [failure, setFailure] = useState(false);
  const [sender, setSender] = useState('');
  const [group, setGroup] = useState('');
  const [text, setText] = useState('');
  const [mention, setMention] = useState(false);
  return (
    <FormDialog
      className="ma-dialog"
      zh={zh}
      title={zh ? '添加消息' : 'Add message'}
      description={zh ? '保存到当前账号的本机收件箱。同名手动消息合并，与钉钉自动接收的消息分开。' : 'Manual messages with the same sender share a local thread, separate from synced messages.'}
      busy={false}
      submitLabel={zh ? '加入收件箱' : 'Add to inbox'}
      submitDisabled={!sender.trim() || !text.trim() || (mention && !group.trim())}
      onClose={onClose}
      onSubmit={(event) => {
        event.preventDefault();
        return onAdd({
          id: crypto.randomUUID(),

          sender: sender.trim(),
          text: text.trim(),
          group: mention ? group.trim() : '',
          kind: mention ? 'mention' : 'direct',
        }).then((ok) => {
          if (!ok) setFailure(true);
        });
      }}
    >
      {failure && <p role="alert">{zh ? '保存失败，请刷新再试。' : 'Could not save. Refresh and retry.'}</p>}
      <div className="ma-segments">
        <Button type="button" unstyled aria-pressed={!mention} onClick={() => setMention(false)}>
          {zh ? '私聊' : 'Direct'}
        </Button>
        <Button type="button" unstyled aria-pressed={mention} onClick={() => setMention(true)}>
          {zh ? '群聊 @ 我' : 'Mention'}
        </Button>
      </div>
      <label>
        {zh ? '发送人' : 'Sender'}
        <input required maxLength={80} value={sender} onChange={(event) => setSender(event.target.value)} />
      </label>
      {mention && (
        <label>
          {zh ? '群名称' : 'Group'}
          <input required maxLength={120} value={group} onChange={(event) => setGroup(event.target.value)} />
        </label>
      )}
      <label>
        {zh ? '消息内容' : 'Message'}
        <textarea required rows={6} maxLength={16000} placeholder={zh ? '粘贴对方的消息…' : 'Paste a message…'} value={text} onChange={(event) => setText(event.target.value)} />
      </label>
    </FormDialog>
  );
}

export function MessageAssistantWorkspace({ zh, client, appearance, projects, inbox, target, clearTarget, onCreateTask, saveImages }: Props) {
  const { data } = inbox;
  const profile = data?.settings.profile;
  const [directory, setDirectory] = useState(() => new Map<string, Pick<DingTalkContact, 'name' | 'nick'>>());
  const messages = (data?.threads ?? []).map((item) => {
    const contact = item.directContactId && directory.get(item.id);
    return contact ? { ...item, contactName: contact.name, contactNick: contact.nick } : item;
  });
  const [prefs, setPrefs] = useState(readPreferences);
  const [settings, setSettings] = useState<SettingsSection | null>(null);
  const [recovering, setRecovering] = useState(false);
  const [recoverBusy, setRecoverBusy] = useState(false);
  const recoverLabel = data?.settings.listening ? (zh ? '检查连接并补收消息' : 'Check connection and catch up') : zh ? '补收消息' : 'Catch up';
  const [adding, setAdding] = useState(false);
  const [starting, setStarting] = useState(false);
  const [privateSource, setPrivateSource] = useState<{ threadId: string; sequence: number; sender: string; draft: string } | null>(null);
  const [filter, setFilter] = useWorkspaceTab<Filter>('messages', 'all');
  const [assistant, setAssistant] = useState<boolean | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [onlyRead, setOnlyRead] = useState(false);
  const [kind, setKind] = useState<'all' | InboxMessage['kind']>('all');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showDetail, setShowDetail] = useState(false);
  const labels = zh ? { all: '全部', unread: '未读', done: '已处理', todo: '待处理' } : { all: 'All', unread: 'Unread', done: 'Handled', todo: 'To do' };
  const kinds = zh ? { all: '全部来源', direct: '私聊', mention: '群聊 @ 我' } : { all: 'All sources', direct: 'Direct', mention: 'Mention' };
  const results = messages.filter(
    (item) =>
      (!onlyRead || item.status === 'read') &&
      (kind === 'all' || (kind === 'direct' ? item.hasDirect : item.hasMention)) &&
      [item.sender, conversationName(item, zh), item.group, item.text, item.sentReply ?? '', item.notes, item.draft].some((value) => value.toLowerCase().includes(query.trim().toLowerCase())),
  );
  const visible = results.filter((item) => {
    if (filter === 'all') return true;
    if (filter === 'todo') return item.todoCount > 0;
    if (filter === 'done') return !item.todoCount && (item.delivery === 'sent' || item.delivery === 'local');
    return item.status === filter;
  });
  // 选中的会话保持显示，不因标记已读或筛选变化而跳到下一位；切换筛选时会清空 selectedId。
  const current = results.find((item) => item.id === selectedId) ?? visible[0];
  const rows = current && !visible.includes(current) ? [current, ...visible] : visible;
  const currentId = current?.id;
  // 仅补查当前私聊及重名联系人。姓名只用于查询，绝不按姓名或结果顺序绑定。
  const unresolved = messages.filter((m) => m.directContactId && !directory.has(m.id));
  const nameCounts = new Map<string, number>();
  for (const m of messages) if (m.directContactId) nameCounts.set(m.sender, (nameCounts.get(m.sender) ?? 0) + 1);
  const duplicate = unresolved.find((m) => (nameCounts.get(m.sender) ?? 0) > 1);
  const lookup = unresolved.find((m) => m.id === currentId) ?? duplicate;
  const lookupName = lookup?.sender;
  const lookupId = lookup?.directContactId;
  useEffect(() => {
    if (!profile || !client || !lookupName || !lookupId) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const { items } = await client.searchMessageContacts(lookupName, profile, controller.signal);
        if (controller.signal.aborted) return;
        setDirectory((prev) => {
          const next = new Map(prev);
          for (const thread of data?.threads ?? []) {
            if (!thread.directContactId || thread.sender !== lookupName) continue;
            const match = items.find((c) => c.openDingTalkId === thread.directContactId);
            if (match) next.set(thread.id, { name: match.name, nick: match.nick });
            else if (!next.has(thread.id)) next.set(thread.id, { name: thread.sender });
          }
          return next;
        });
      } catch {
        /* 通讯录不可用时保留消息原名。 */
      }
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [client, profile, lookupName, lookupId]);
  const modelCatalog = useMessageModels(client, Boolean(current || settings));
  const effectivePrefs = { ...prefs, ...data?.ai };
  const lastViewed = useRef<{ id: string; sequence: number } | null>(null);
  useEffect(() => {
    if (currentId && currentId !== selectedId) setSelectedId(currentId);
  }, [currentId, selectedId]);
  // 切到当前会话或该会话收到新来信时，若还没有回复建议则尝试生成一次。
  useEffect(() => {
    if (!current || !client) {
      lastViewed.current = null;
      return;
    }
    const previous = lastViewed.current;
    lastViewed.current = { id: current.id, sequence: current.sequence };
    const switched = !previous || previous.id !== current.id;
    const received = !!previous && previous.id === current.id && previous.sequence !== current.sequence;
    if (!switched && !received) return;
    if (current.analysis || current.analysisState === 'waiting' || current.analysisState === 'working') return;
    if (current.delivery === 'sending') return;
    if (!resolveMessageReplySettings(effectivePrefs, current).model) return;
    void inbox.analyze(current, true);
  }, [current, client, effectivePrefs, inbox]);
  useEffect(() => {
    if (!target || !messages.some((m) => m.id === target.id)) return;
    setQuery('');
    setKind('all');
    setOnlyRead(false);
    setFilter('all');
    setSelectedId(target.id);
    setShowDetail(true);
    clearTarget(null);
  }, [messages, target, clearTarget]);
  // 仅在用户明确打开会话时标记已读；筛选切换与初始选中不清除未读。
  function open(id: string) {
    const item = messages.find((m) => m.id === id);
    if (item && client && item.status === 'unread') void inbox.save(item, { status: 'read' });
    setSelectedId(id);
    setShowDetail(true);
  }
  function reset() {
    setQuery('');
    setKind('all');
    setOnlyRead(false);
    setFilter('all');
  }
  const addLabel = zh ? '添加消息' : 'Add message';
  return (
    <section className="ma-workspace" aria-label={zh ? '消息助理' : 'Message assistant'}>
      <div className="ma-layout" data-detail={showDetail && !!current}>
        <header className="ma-filter-bar">
          {' '}
          <WorkspaceHeaderTabs<Filter>
            inline
            menu="messages"
            label={zh ? '消息筛选' : 'Message filter'}
            value={filter}
            options={(['all', 'unread', 'todo', 'done'] as const).map((value) => ({
              value,
              label: labels[value],
              badge: value === 'unread' ? results.filter((t) => t.status === 'unread').length : value === 'todo' ? results.filter((t) => t.todoCount > 0).length : 0,
            }))}
            onChange={(value) => {
              setSelectedId(null);
              setFilter(value);
              if (value === 'unread') setOnlyRead(false);
              setShowDetail(false);
            }}
            actions={
              <div className="ma-header-actions">
                <Button unstyled className="ma-connection" data-state={data?.state} title={data ? sourceLabel(data.state, zh) : undefined} disabled={!data} onClick={() => setSettings('account')}>
                  {zh ? '钉钉' : 'DingTalk'} · {data ? sourceLabel(data.state, zh) : '…'}
                </Button>
                {data?.settings.profile && (data.settings.mentions || data.settings.direct) && (
                  <Button unstyled className="ma-icon" aria-label={recoverLabel} title={recoverLabel} disabled={data.recovery === 'running' || !client} onClick={() => setRecovering(true)}>
                    <ArrowsClockwiseIcon size={17} />
                  </Button>
                )}
                <Button unstyled className="ma-icon" aria-label={zh ? '消息助理设置' : 'Message settings'} title={zh ? '消息助理设置' : 'Message settings'} disabled={!data} onClick={() => setSettings('account')}>
                  <GearSixIcon size={18} />
                </Button>
              </div>
            }
          />
        </header>{' '}
        {(!client || inbox.error) && (
          <div className="ma-warning" role="alert">
            {inbox.error === 'write' ? (zh ? '保存失败或有新消息，请检查会话后重试。' : 'Save failed. Check for new messages.') : zh ? '无法读取本机消息。' : 'Inbox unavailable.'}
            <Button size="compact" onClick={inbox.refresh}>
              {zh ? '刷新' : 'Refresh'}
            </Button>
          </div>
        )}
        <aside className="ma-inbox" aria-label={zh ? '收件箱' : 'Inbox'}>
          <div className="ma-tools">
            <div className="ma-row">
              <label className="ma-search">
                <MagnifyingGlassIcon size={16} />
                <input type="search" aria-label={zh ? '搜索消息' : 'Search messages'} placeholder={zh ? '搜索消息' : 'Search messages'} value={query} onChange={(event) => setQuery(event.target.value)} />
              </label>

              <Button
                unstyled
                className="ma-icon"
                aria-label={zh ? '筛选消息' : 'Filter messages'}
                title={zh ? '筛选消息' : 'Filter messages'}
                aria-expanded={filterOpen}
                data-active={kind !== 'all' || onlyRead}
                onClick={() => setFilterOpen(!filterOpen)}
              >
                <FunnelSimpleIcon size={17} />
              </Button>
              <Button
                unstyled
                className="ma-icon"
                title={data?.settings.profile ? (zh ? '发起会话' : 'Start chat') : addLabel}
                aria-label={data?.settings.profile ? (zh ? '发起会话' : 'Start chat') : addLabel}
                onClick={() => {
                  if (!data?.settings.profile) return setAdding(true);
                  setPrivateSource(null);
                  setStarting(true);
                }}
              >
                <PlusIcon size={18} />
              </Button>
            </div>
            {filterOpen && (
              <div className="ma-row ma-wrap">
                {' '}
                <select aria-label={zh ? '来源' : 'Source'} value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}>
                  {(['all', 'direct', 'mention'] as const).map((key) => (
                    <option key={key} value={key}>
                      {kinds[key]}
                    </option>
                  ))}
                </select>
                <label>
                  <input
                    type="checkbox"
                    checked={onlyRead}
                    onChange={(e) => {
                      setOnlyRead(e.target.checked);
                      if (filter === 'unread') setFilter('all');
                    }}
                  />
                  {zh ? '仅已读' : 'Read only'}
                </label>
                <Button size="compact" onClick={reset}>
                  {zh ? '重置' : 'Reset'}
                </Button>
                {data?.settings.profile && (
                  <Button size="compact" onClick={() => setAdding(true)}>
                    {addLabel}
                  </Button>
                )}
              </div>
            )}
          </div>
          <div className="ma-list">
            {rows.map((item) => (
              <Button unstyled type="button" key={item.id} className="ma-item" aria-current={current === item ? 'true' : undefined} onClick={() => open(item.id)}>
                <MessageAvatar name={conversationName(item, zh)} />
                <span className="ma-summary">
                  <span className="ma-row">
                    <strong title={conversationName(item, zh)}>{conversationName(item, zh)}</strong>
                    <time>{new Date(item.repliedAt ?? item.createdAt).toLocaleTimeString(zh ? 'zh-CN' : 'en-GB', { hour: '2-digit', minute: '2-digit' })}</time>
                  </span>
                  <span>
                    {item.sentReply
                      ? (item.delivery === 'unknown' ? (zh ? '待核实 · ' : 'Unverified · ') : zh ? '我 · ' : 'Me · ') + item.sentReply
                      : item.text || (item.origin === 'outbound' ? (zh ? '已建立会话' : 'Conversation started') : zh ? '[图片]' : '[Image]')}
                  </span>
                  {item.analysisState === 'working' || item.analysisState === 'waiting' ? (
                    <small>{zh ? '分析中…' : 'Analyzing…'}</small>
                  ) : item.todoCount > 0 ? (
                    <small data-need="todo">{(zh ? '需处理 · ' + item.todoCount + ' 条' : 'To do · ' + item.todoCount) + (item.latestTodoIntent ? ' · ' + item.latestTodoIntent : '')}</small>
                  ) : null}
                  {item.status === 'unread' && <span className="ma-unread-dot" aria-label={labels.unread} />}
                </span>
              </Button>
            ))}
            {!rows.length && (
              <div className="ma-no-results">
                <TrayIcon size={26} weight="duotone" />
                {messages.length ? (zh ? '没有匹配的消息' : 'No matches') : zh ? '收件箱为空' : 'Inbox is empty'}
                {messages.length ? (
                  <Button size="compact" className="ma-narrow-action" onClick={reset}>
                    {zh ? '清除筛选' : 'Reset filters'}
                  </Button>
                ) : (
                  <Button size="compact" className="ma-narrow-action" onClick={() => setAdding(true)}>
                    {addLabel}
                  </Button>
                )}
              </div>
            )}
          </div>
          <footer>
            {data?.historyPending && <div>{zh ? '还有较早的消息待补收' : 'Earlier messages pending'}</div>}
            {data && ['reconnecting', 'waiting_bus', 'waiting_subscription'].includes(data.state) && (
              <div>{zh ? '后台定期检查并补收，可点右上角重新检查' : 'Checking and catching up in the background. Use the top right button to retry.'}</div>
            )}
            {data?.lastCheck && data.recovery !== 'running' ? (
              <div role="status">
                {new Date(data.lastCheck).toLocaleTimeString(zh ? 'zh-CN' : 'en-GB', { hour: '2-digit', minute: '2-digit' })} ·{' '}
                {data.recovery === 'failed'
                  ? zh
                    ? '补收失败，请检查网络或钉钉授权'
                    : 'Retrieval failed. Check your network or DingTalk authorization.'
                  : (zh ? '补收 ' + data.recovered + ' 条' : 'Retrieved ' + data.recovered) + (data.recovery === 'partial' ? (zh ? ' · 部分会话未能读取' : ' · Partial') : '')}
              </div>
            ) : null}
            {data?.account?.label ?? (zh ? '本机收件箱' : 'Local inbox')} · {zh ? '本机保存' : 'Local storage'}
          </footer>
        </aside>
        {current && client ? (
          <MessageDetail
            key={current.id}
            assistant={assistant}
            setAssistant={setAssistant}
            zh={zh}
            client={client}
            inbox={inbox}
            item={current}
            messages={messages}
            projects={projects}
            modelCatalog={modelCatalog}
            prefs={effectivePrefs}
            onAnalyze={(quotedSequence) => inbox.analyze(current, false, quotedSequence)}
            onSetTodo={(sequences, todo) => inbox.setTodo(current, sequences, todo)}
            onSettings={setSettings}
            onBack={() => setShowDetail(false)}
            onUpdate={(patch) => inbox.save(current, patch)}
            onSelect={(id) => {
              reset();
              open(id);
            }}
            onDelete={async () => {
              if (await inbox.remove(current)) setShowDetail(false);
            }}
            onCreateTask={onCreateTask}
            saveImages={saveImages}
            onPrivateReply={(source) => {
              setPrivateSource(source);
              setStarting(true);
            }}
          />
        ) : (
          <div className="ma-welcome">
            <div className="ma-emblem">
              <TrayIcon weight="duotone" size={38} />
            </div>
            <h2>{messages.length ? (zh ? '没有匹配的消息' : 'No matches') : zh ? '从一条消息开始' : 'Start with a message'}</h2>
            <p>
              {messages.length
                ? zh
                  ? '换个关键词或重置筛选条件。'
                  : 'Try a different search or filter.'
                : zh
                  ? '可在钉钉账号中开启实时监听，也可手动添加。来自同一人的消息会归入一个会话。'
                  : 'Enable live messages in DingTalk settings or add messages manually. Messages are grouped by sender.'}
            </p>
            <div className="ma-row">
              {messages.length ? (
                <Button onClick={reset}>{zh ? '清除筛选' : 'Reset filters'}</Button>
              ) : (
                <>
                  {data?.settings.profile ? (
                    <Button
                      variant="primary"
                      onClick={() => {
                        setPrivateSource(null);
                        setStarting(true);
                      }}
                    >
                      {zh ? '发起会话' : 'Start chat'}
                    </Button>
                  ) : (
                    <Button variant="primary" disabled={!data} onClick={() => setSettings('account')}>
                      {zh ? '连接钉钉账号' : 'Connect DingTalk account'}
                    </Button>
                  )}
                  <Button onClick={() => setAdding(true)}>{zh ? '粘贴消息 · 仅本机' : 'Paste message · local only'}</Button>
                  {data?.settings.profile ? (
                    <Button disabled={!data} onClick={() => setSettings('account')}>
                      {zh ? '钉钉账号' : 'DingTalk account'}
                    </Button>
                  ) : null}
                </>
              )}
            </div>
          </div>
        )}
      </div>
      {recovering && client && data && (
        <FormDialog
          zh={zh}
          title={zh ? '补收最近 30 分钟的消息？' : 'Retrieve the last 30 minutes?'}
          busy={recoverBusy || data.recovery === 'running'}
          submitLabel={recoverLabel}
          onClose={() => setRecovering(false)}
          onSubmit={async (event) => {
            event.preventDefault();
            if (recoverBusy || data.recovery === 'running') return;
            setRecoverBusy(true);
            try {
              await inbox.recover();
              setRecovering(false);
            } finally {
              setRecoverBusy(false);
            }
          }}
        >
          <p>
            {data.account?.label} · {[data.settings.direct && (zh ? '私聊' : 'Direct'), data.settings.mentions && (zh ? '群聊 @ 我' : 'Mentions')].filter(Boolean).join(' / ')}
          </p>
          {data.settings.listening && <p>{zh ? '同时检查钉钉连接，订阅缺失时自动恢复。' : 'Check the DingTalk connection and restore missing subscriptions.'}</p>}
          <p>{zh ? '按当前范围查找并保存到本机。已有消息会跳过，不改变监听开关。' : 'Retrieve matching messages into this inbox. Duplicates are skipped. The live subscription setting will not change.'}</p>
        </FormDialog>
      )}
      {starting && client && data?.settings.profile && (
        <StartConversation
          zh={zh}
          client={client}
          profile={data.settings.profile}
          appearance={appearance}
          source={privateSource && { threadId: privateSource.threadId, sequence: privateSource.sequence, sender: privateSource.sender }}
          initialDraft={privateSource?.draft}
          onClose={() => {
            setStarting(false);
            setPrivateSource(null);
          }}
          onStart={async (contact, draft) => {
            const id = await inbox.startChat(contact, draft);
            if (!id) return false;
            if (contact.nick) setDirectory((prev) => new Map(prev).set(id, { name: contact.name, nick: contact.nick }));
            reset();
            open(id);
            setStarting(false);
            setPrivateSource(null);
            return true;
          }}
        />
      )}
      {adding && (
        <AddMessage
          zh={zh}
          onClose={() => setAdding(false)}
          onAdd={async (item) => {
            const id = await inbox.add(item);
            if (!id) return false;
            reset();
            open(id);
            setAdding(false);
            return true;
          }}
        />
      )}
      {settings && (
        <MessageAssistantSettings
          libraries={data?.libraries ?? []}
          zh={zh}
          client={client}
          first={settings}
          modelCatalog={modelCatalog}
          source={data}
          initial={{ ...prefs, ...data?.settings, ...data?.ai }}
          onClose={() => setSettings(null)}
          onSave={async (next) => {
            const { profile, listening, direct, mentions, mentionAll, skipBots } = next;
            const { automatic, model, style, instruction, mergeSeconds, alerts, hideContent, quiet, quietFrom, quietTo, linkThreads, sourceCode, knowledge, learnStyle } = next;
            await inbox.configure({
              profile,
              listening,
              direct,
              mentions,
              mentionAll,
              skipBots,
              ai: { automatic, model, style, instruction, mergeSeconds, alerts, hideContent, quiet, quietFrom, quietTo, linkThreads, sourceCode, knowledge, learnStyle },
            });
            setPrefs(next);
            setSettings(null);
          }}
        />
      )}
    </section>
  );
}

function MessageDetail({
  assistant,
  setAssistant,
  inbox,
  client,
  item,
  zh,
  projects,
  messages,
  prefs,
  modelCatalog,
  saveImages,
  onCreateTask,
  onSelect,
  onUpdate,
  onDelete,
  onBack,
  onSettings,
  onAnalyze,
  onSetTodo,
  onPrivateReply,
}: Pick<Props, 'zh' | 'projects' | 'onCreateTask' | 'saveImages'> & {
  assistant: boolean | null;
  setAssistant: (open: boolean) => void;
  inbox: InboxController;
  messages: InboxMessage[];
  client: MessageAssistantApiClient;
  item: InboxMessage;
  modelCatalog: MessageModels;
  prefs: ReturnType<typeof readPreferences>;
  onSelect(id: string): void;
  onUpdate(patch: Partial<MessageEdits>): void;
  onDelete(): Promise<void>;
  onBack(): void;
  onSettings(section: SettingsSection): void;
  onAnalyze(quotedSequence?: number | null): Promise<void>;
  onSetTodo(sequences: number[], todo: boolean): Promise<Set<number>>;
  onPrivateReply(source: { threadId: string; sequence: number; sender: string; draft: string }): void;
}) {
  const result = item.analysis;
  const effective = resolveMessageReplySettings(prefs, item);
  const [todoHost, setTodoHost] = useState<HTMLDivElement | null>(null);
  const [related, setRelated] = useState(false);
  const [dialog, setDialog] = useState<'prompt' | 'delete' | null>(null);
  /** 选中的引用目标；未选中时按直接发送给联系人处理。切换会话由 key 重置。 */
  const [replyTarget, setReplyTarget] = useState<ReplyTarget | null>(null);
  const [request, setRequest] = useState('');
  const [feedback, setFeedback] = useState('');
  const linked = messages.filter((other) => item.relatedIds.includes(other.id));
  const projectId = projects.some((project) => project.id === item.projectId) ? item.projectId : '';
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setFeedback(zh ? '已复制' : 'Copied');
      setDialog(null);
    } catch {
      setFeedback(zh ? '复制失败，请手动选择文本复制。' : 'Copy failed. Select and copy the text manually.');
    }
  }
  const clear = () => {
    setDialog(null);
    setFeedback('');
  };

  return (
    <>
      <article className="ma-detail">
        <MessageTimeline
          todoHost={todoHost}
          assistant={assistant}
          onAssistant={setAssistant}
          {...{ item, client, zh, onBack, saveImages }}
          selfName={inbox.data?.account?.label?.split(' · ')[0] ?? ''}
          replyTarget={replyTarget}
          onPickTarget={setReplyTarget}
          onPrivateReply={(entry) => onPrivateReply({ threadId: item.id, sequence: entry.sequence, sender: entry.sender, draft: item.draft })}
          onCreateTask={(draft) => onCreateTask({ ...draft, projectId })}
          onRemove={() => {
            setFeedback('');
            setDialog('delete');
          }}
          onSetTodo={onSetTodo}
        />
        <div className="ma-reply-area">
          <MessageReplyComposer
            {...{ zh, item, inbox, client, onUpdate, onAnalyze }}
            replyTarget={replyTarget}
            onClearTarget={() => setReplyTarget(null)}
            onSent={() => {
              setReplyTarget(null);
              inbox.clearSentDraft(item.id, item.draft);
            }}
            configured={Boolean(effective.model)}
            defaults={prefs}
            modelCatalog={modelCatalog}
            onSettings={() => onSettings('reply')}
            feedback={dialog ? '' : feedback}
            onCopy={copy}
            clearFeedback={() => setFeedback('')}
          />
        </div>
        {dialog === 'delete' ? (
          <FormDialog
            zh={zh}
            title={zh ? '移除整个会话？' : 'Remove this conversation?'}
            busy={false}
            danger
            description={zh ? '将清除本机会话中的全部消息、草稿和关联，不影响钉钉原消息。' : 'The draft and links will also be removed. DingTalk is unaffected.'}
            submitLabel={zh ? '移除' : 'Remove'}
            onClose={clear}
            onSubmit={(event) => {
              event.preventDefault();
              clear();
              return onDelete();
            }}
          />
        ) : dialog ? (
          <FormDialog
            className="ma-dialog"
            zh={zh}
            title={zh ? '回复提示词' : 'Reply prompt'}
            busy={false}
            submitLabel={zh ? '复制' : 'Copy'}
            submitDisabled={!request.trim()}
            onClose={clear}
            onSubmit={(event) => {
              event.preventDefault();
              return copy(request);
            }}
          >
            <p>{zh ? '可编辑后复制，不会自动提交给模型。' : 'Edit before copying. No model request will be sent.'}</p>
            <label>
              {zh ? '检查内容' : 'Review content'}
              <textarea rows={9} value={request} onChange={(event) => setRequest(event.target.value)} />
            </label>
            <div role="status">{feedback}</div>
          </FormDialog>
        ) : null}
      </article>
      <aside className="ma-assistant" data-open={assistant ?? 'auto'} aria-label={zh ? 'AI 助理' : 'AI assistant'}>
        <header className="ma-row">
          <SparkleIcon size={19} />
          <strong>{zh ? 'AI 助理' : 'AI assistant'}</strong>
          <div className="ma-spacer" />
          <Button unstyled className="ma-icon" aria-label={zh ? '回复设置' : 'Reply settings'} title={zh ? '回复设置' : 'Reply settings'} onClick={() => onSettings('reply')}>
            <GearSixIcon size={17} />
          </Button>
          <Button unstyled className="ma-icon" aria-label={zh ? '收起助理' : 'Hide assistant'} onClick={() => setAssistant(false)}>
            <XIcon size={17} />
          </Button>
        </header>
        <div className="ma-assistant-body">
          <section>
            <h3>{zh ? '消息摘要' : 'Summary'}</h3>
            {!result && (
              <p className="ma-hint">
                {item.analysisState === 'working' || item.analysisState === 'waiting'
                  ? zh
                    ? '分析中…'
                    : 'Analyzing…'
                  : item.origin === 'outbound' && !item.text
                    ? zh
                      ? '暂无来信'
                      : 'No incoming messages'
                    : zh
                      ? '生成回复建议后显示摘要'
                      : 'Generate a reply to see the summary.'}
              </p>
            )}
            {result && (
              <div className="ma-analysis">
                <strong>{result.priority === 'important' ? (zh ? '重要' : 'Important') : result.priority === 'ignore' ? (zh ? '无需处理' : 'No action') : zh ? '一般' : 'Normal'}</strong>
                <p>{result.intent}</p>
                {result.verify && (
                  <p className="ma-hint">
                    {zh ? '待确认 · ' : 'Check · '}
                    {result.verify}
                  </p>
                )}
                {result.sources?.length ? (
                  <details className="ma-evidence">
                    <summary>
                      {zh ? '本次参考资料' : 'Sources used'} · {result.sources.length}
                    </summary>
                    {result.sources.map((label, index) => (
                      <small key={index}>{label}</small>
                    ))}
                  </details>
                ) : null}
                <small>{result.model}</small>
              </div>
            )}
          </section>
          <div ref={setTodoHost} />
          <section>
            <div className="ma-row">
              <h3>{zh ? '关联资料' : 'Context'}</h3>
              <div className="ma-spacer" />
              <Button unstyled className="ma-icon" aria-expanded={related} aria-label={zh ? '管理关联资料' : 'Manage context'} onClick={() => setRelated(!related)}>
                {related ? <XIcon size={16} /> : <PlusIcon size={18} />}
              </Button>
            </div>
            {!related ? (
              <div className="ma-links ma-hint">
                {[projects.find((p) => p.id === projectId)?.name, inbox.data?.libraries.find((l) => l.id === item.libraryId)?.name, ...linked.map((l) => conversationName(l, zh))].filter(Boolean).join(' · ') ||
                  (zh ? '暂无关联资料' : 'No linked context')}
              </div>
            ) : (
              <>
                <label className="ma-option">
                  {zh ? '关联项目' : 'Project'}
                  <select value={projectId} onChange={(event) => onUpdate({ projectId: event.target.value })}>
                    <option value="">{zh ? '未关联' : 'None'}</option>
                    {projects.map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="ma-row ma-wrap">
                  <select disabled={item.relatedIds.length >= 5} aria-label={zh ? '添加关联消息' : 'Link message'} value="" onChange={(event) => onUpdate({ relatedIds: [...item.relatedIds, event.target.value] })}>
                    <option value="" disabled>
                      {zh ? '添加关联消息' : 'Link message'}
                    </option>
                    {messages
                      .filter((other) => other.id !== item.id && !item.relatedIds.includes(other.id))
                      .map((other) => (
                        <option value={other.id} key={other.id}>
                          {other.sender} · {other.text.slice(0, 30)}
                        </option>
                      ))}
                  </select>
                  <Button size="compact" onClick={() => onSettings('sources')}>
                    {zh ? '管理资料来源' : 'Manage sources'}
                  </Button>
                </div>
                <p className="ma-hint">{zh ? '开启跨会话关联后使用前 5 个关联会话各自最新的一条来信，不含草稿或备注。' : 'When enabled, uses the latest incoming message from each of the first five links. Drafts and notes stay private.'}</p>
                {linked.map((other) => (
                  <div key={other.id} className="ma-row ma-link">
                    <Button unstyled onClick={() => onSelect(other.id)}>
                      {other.sender} · {other.text}
                    </Button>
                    <Button size="compact" onClick={() => onUpdate({ relatedIds: item.relatedIds.filter((id) => id !== other.id) })}>
                      {zh ? '解除' : 'Unlink'}
                    </Button>
                  </div>
                ))}
                <MessageSources {...{ zh, item, client, inbox, onUpdate }} />
              </>
            )}
          </section>
          <section>
            <h3>{zh ? '备注' : 'Notes'}</h3>{' '}
            <textarea
              aria-label={zh ? '补充背景或追问' : 'Context or follow-up'}
              rows={3}
              placeholder={zh ? '添加备注或补充背景…' : 'Add context or a follow-up…'}
              value={item.notes}
              maxLength={64000}
              onChange={(event) => onUpdate({ notes: event.target.value })}
            />
            <div className="ma-row ma-wrap ma-prompt-tools">
              <Button
                size="compact"
                onClick={() => {
                  setRequest(buildReplyRequest(item, effective, zh));
                  setFeedback('');
                  setDialog('prompt');
                }}
              >
                {zh ? '生成回复提示词' : 'Build reply prompt'}
              </Button>
              {item.draft.trim() && (
                <Button
                  size="compact"
                  onClick={() => {
                    setRequest([buildReplyRequest(item, effective, zh), zh ? '请根据上述要求改写以下草稿。' : 'Rewrite this draft using the instructions above.', item.draft].join('\n\n'));
                    setFeedback('');
                    setDialog('prompt');
                  }}
                >
                  {zh ? '改写草稿提示词' : 'Rewrite prompt'}
                </Button>
              )}
            </div>
          </section>
        </div>
      </aside>
    </>
  );
}
