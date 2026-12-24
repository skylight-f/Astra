import { compareConversationWorkStartedDesc } from '@astra/shared';
import type { NativeConversationChoice, NativeConversationChoicesSnapshot } from '../../session/sessionTypes.js';

/** 项目目录只证明物理项目中的会话，不证明同一工作项在其他项目没有会话。 */
export function mergeTaskConversationProjectScope(current: NativeConversationChoicesSnapshot | undefined, received: NativeConversationChoicesSnapshot, projectId: string): NativeConversationChoicesSnapshot {
  const incoming = received.choices.filter((choice) => choice.projectId === projectId && choice.workItemId === received.taskId);
  const ids = new Set(incoming.map((choice) => choice.id));
  const choices = [...(current?.choices ?? []).filter((choice) => choice.projectId !== projectId && !ids.has(choice.id)), ...incoming].sort(compareConversationWorkStartedDesc);
  return {
    ...received,
    choices,
    items: choices,
    hasHistory: choices.length > 0,
    requiresChoice: choices.length > 0,
  };
}

/** 目录空结果同样要校准已知跨项目成员，但不能把其他项目的会话清空。 */
export function taskIdsInConversationProject(choices: Readonly<Record<string, NativeConversationChoicesSnapshot>>, projectId: string, ownerTaskIds: readonly string[]): string[] {
  return [
    ...new Set([
      ...ownerTaskIds,
      ...Object.entries(choices)
        .filter(([, snapshot]) => snapshot.choices.some((choice) => choice.projectId === projectId))
        .map(([id]) => id),
    ]),
  ];
}

/** 后台只校准已知尚未结束的会话所在项目，按轮次分散，不扫描所有历史项目。 */
export function backgroundConversationProjects(choices: readonly NativeConversationChoice[], states: Readonly<Record<string, string>>, activeProjectId: string | undefined): string[] {
  const activeStates = new Set(['connecting', 'reconnecting', 'queued', 'streaming', 'pending_approval', 'pending_user_input', 'paused']);
  return [
    ...new Set(
      choices
        .filter((choice) => {
          if (choice.archived || choice.readOnly || choice.projectId === activeProjectId) return false;
          const state = states[choice.navigationId ?? choice.id] ?? states[choice.id] ?? choice.listRuntimeState;
          return Boolean(state && activeStates.has(state)) || Boolean(choice.listRuntimeState && activeStates.has(choice.listRuntimeState)) || Boolean(choice.operationAgentRunning) || Boolean(choice.hasPendingAsyncQuestion);
        })
        .map((choice) => choice.projectId),
    ),
  ].sort();
}
