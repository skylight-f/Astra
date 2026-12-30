import { compareConversationWorkStartedDesc, type SidebarConversationGroup } from '@astra/shared';
import type { NativeConversationChoice } from './sessionTypes.js';
import type { ProjectConversationGroup, ProjectConversationTaskGroup } from './ProjectConversationTree.js';
import type { ConversationWorkItemOption } from './ConversationContextMenu.js';
import { conversationDisplayTitle } from './conversationDisplayTitle.js';

export interface FlattenedConversation {
  conversation: NativeConversationChoice;
  displayTitle: string;
}

export interface WorkItemConversationGroup {
  id: string;
  title: string;
  /** 工作项类型（任务/需求/缺陷/优化），用于分组标题展示。 */
  kind: string;
  conversations: FlattenedConversation[];
}

export type WorkItemConversationLayoutItem = { kind: 'workItem'; group: WorkItemConversationGroup } | { kind: 'conversation'; entry: FlattenedConversation };

/** 关联工作项索引：跨项目汇总工作项，供分组解析与归属菜单选择。 */
export function buildWorkItemContext(projects: readonly ProjectConversationGroup[]) {
  const workItems = new Map<string, { task: ProjectConversationTaskGroup; project: ProjectConversationGroup }>();
  const options: ConversationWorkItemOption[] = [];
  // 原默认区域、数字排序选项不变，避免每次比较重新解析排序配置。
  const projectCollator = new Intl.Collator();
  const codeCollator = new Intl.Collator(undefined, { numeric: true });
  for (const project of projects) {
    for (const task of project.tasks) {
      if (!workItems.has(task.taskId)) workItems.set(task.taskId, { task, project });
      options.push({
        workItemId: task.taskId,
        projectName: project.projectName,
        taskCode: task.taskCode,
        title: task.taskTitle,
      });
    }
  }
  options.sort((left, right) => projectCollator.compare(left.projectName ?? '', right.projectName ?? '') || codeCollator.compare(left.taskCode ?? '', right.taskCode ?? ''));
  return { workItems, options };
}

/** 已关联工作项的会话按工作项成组（可跨项目）；未关联的会话保持单条平铺，二者按最近活跃时间混排。 */
export function buildWorkItemConversationLayout(conversations: FlattenedConversation[], workItems: ReadonlyMap<string, { task: ProjectConversationTaskGroup; project: ProjectConversationGroup }>): WorkItemConversationLayoutItem[] {
  const groups = new Map<string, WorkItemConversationGroup>();
  const items: WorkItemConversationLayoutItem[] = [];
  for (const entry of conversations) {
    const workItemId = entry.conversation.workItemId;
    const resolved = workItemId ? workItems.get(workItemId) : undefined;
    if (!workItemId || !resolved) {
      items.push({ kind: 'conversation', entry });
      continue;
    }
    let group = groups.get(workItemId);
    if (!group) {
      const { task: workItem } = resolved;
      group = {
        id: workItemId,
        title: workItem.taskTitle,
        kind: workItem.taskType ?? 'task',
        conversations: [],
      };
      groups.set(workItemId, group);
      items.push({ kind: 'workItem', group });
    }
    group.conversations.push(entry);
  }
  const conversationOf = (item: WorkItemConversationLayoutItem): NativeConversationChoice => (item.kind === 'workItem' ? item.group.conversations[0]!.conversation : item.entry.conversation);
  return items.sort((left, right) => compareConversationWorkStartedDesc(conversationOf(left), conversationOf(right)));
}

export function conversationNavigationId(conversation: NativeConversationChoice): string {
  return conversation.navigationId ?? conversation.id;
}

/** 会话最多归入一个手动分组；手动分组展示时优先于工作项分组。 */
export function findConversationCustomGroup(groups: readonly SidebarConversationGroup[], conversation: NativeConversationChoice): SidebarConversationGroup | undefined {
  const navigationId = conversationNavigationId(conversation);
  return groups.find((group) => group.conversationIds.includes(navigationId) || group.conversationIds.includes(conversation.id));
}

export interface ConversationSelection {
  ids: ReadonlySet<string>;
  anchorId?: string;
  /** 连续按 Shift 调整范围时，保留此前逐条勾选的会话。 */
  rangeBase?: ReadonlySet<string>;
}

/** 只在操作时计算范围，列表实时重排或插入新行时不自动扩大已选集合。 */
export function changeConversationSelection(selection: ConversationSelection | null, selectableIds: ReadonlySet<string>, id: string, extend: boolean, fromId?: string | null): ConversationSelection | null {
  if (!selectableIds.has(id)) return selection;
  const anchorId = selection ? selection.anchorId : fromId;
  if (extend && anchorId && selectableIds.has(anchorId)) {
    const order = [...selectableIds];
    const start = order.indexOf(anchorId);
    const end = order.indexOf(id);
    const rangeBase = selection?.rangeBase ?? selection?.ids ?? new Set<string>();
    const ids = new Set(rangeBase);
    for (const key of order.slice(Math.min(start, end), Math.max(start, end) + 1)) ids.add(key);
    return { ids, anchorId, rangeBase };
  }
  const ids = new Set(selection?.ids);
  if (extend || !ids.delete(id)) ids.add(id);
  return { ids, anchorId: id };
}

/** 合并项目直属与任务会话，按显示标题搜索，再按最近创建或主动输入时间排序。 */
export function flattenProjectConversations(project: ProjectConversationGroup, normalizedQuery: string, language: 'zh-CN' | 'en-US'): FlattenedConversation[] {
  /** 同一会话只保留一条；工作项归属的结果覆盖项目直属旧副本，避免归属切换瞬间重复展示。 */
  const byNavigationId = new Map<string, FlattenedConversation>();
  for (const conversation of project.conversations ?? []) {
    byNavigationId.set(conversationNavigationId(conversation), { conversation, displayTitle: conversationDisplayTitle(conversation.title, undefined, language) });
  }
  for (const task of project.tasks) {
    for (const conversation of task.conversations) {
      byNavigationId.set(conversationNavigationId(conversation), {
        conversation,
        displayTitle: conversationDisplayTitle(conversation.title, task.taskTitle, language),
      });
    }
  }
  return [...byNavigationId.values()].filter((entry) => !normalizedQuery || entry.displayTitle.toLocaleLowerCase().includes(normalizedQuery)).sort((left, right) => compareConversationWorkStartedDesc(left.conversation, right.conversation));
}

export type WorkItemContext = ReturnType<typeof buildWorkItemContext>;

/** 不改目录身份：无筛选直接复用真实列表；有筛选时保留所有未变化的任务与项目引用。 */
export function filterSidebarConversationGroups(
  groups: ProjectConversationGroup[],
  options: { query: string; language: 'zh-CN' | 'en-US'; projectOnly: boolean; latestOnly: boolean; matchesRunStatus?: (conversation: NativeConversationChoice) => boolean },
): ProjectConversationGroup[] {
  const { query, language, projectOnly, latestOnly, matchesRunStatus } = options;
  if (!query && !projectOnly && !latestOnly && !matchesRunStatus) return groups;
  const matchesKeyword = (conversation: NativeConversationChoice, taskTitle?: string) => !query || conversationDisplayTitle(conversation.title, taskTitle, language).toLocaleLowerCase().includes(query);
  const same = (old: readonly unknown[], next: readonly unknown[]) => old.length === next.length && old.every((value, index) => value === next[index]);
  const result = groups.map((group) => {
    const direct = group.conversations?.filter((conversation) => (!matchesRunStatus || matchesRunStatus(conversation)) && matchesKeyword(conversation));
    const conversations = group.conversations && direct && same(group.conversations, direct) ? group.conversations : direct;
    const filteredTasks = projectOnly
      ? []
      : group.tasks.map((task) => {
          // 保持“先关键词首条、再运行状态”语义：首条不匹配状态时不能回退更旧会话。
          const first = latestOnly ? task.conversations.find((conversation) => matchesKeyword(conversation, task.taskTitle)) : undefined;
          const keywordMatches = latestOnly ? (first ? [first] : []) : query ? task.conversations.filter((conversation) => matchesKeyword(conversation, task.taskTitle)) : task.conversations;
          const filtered = matchesRunStatus ? keywordMatches.filter(matchesRunStatus) : keywordMatches;
          return same(task.conversations, filtered) ? task : { ...task, conversations: filtered };
        });
    const tasks = same(group.tasks, filteredTasks) ? group.tasks : filteredTasks;
    return conversations === group.conversations && tasks === group.tasks ? group : { ...group, conversations, tasks };
  });
  return same(groups, result) ? groups : result;
}
