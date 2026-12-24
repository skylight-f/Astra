import type { TaskLifecycleSnapshot, TaskLifecycleState, TaskManagementStatusConfig } from '@astra/shared';

export const taskLifecycleUiConfig: TaskManagementStatusConfig = {
  statuses: [
    { id: 'open', label: null, color: '#64748b' },
    { id: 'completed', label: null, color: '#16865a' },
    { id: 'cancelled', label: null, color: '#6b7280' },
    { id: 'legacy_review', label: null, color: '#a66c17' },
  ],
  roles: { defaultStatusId: 'open', pushedStatusId: 'open', completedStatusId: 'completed', cancelledStatusId: 'cancelled' },
};
export function taskLifecycleState(task: { lifecycle?: TaskLifecycleSnapshot }): TaskLifecycleState {
  return task.lifecycle?.state ?? 'legacy_review';
}
export function taskLifecycleLabel(state: string, language: 'zh-CN' | 'en-US'): string {
  const zh = language === 'zh-CN';
  switch (state) {
    case 'open':
      return zh ? '未完成' : 'Open';
    case 'completed':
      return zh ? '已完成' : 'Completed';
    case 'cancelled':
      return zh ? '已取消' : 'Cancelled';
    case 'legacy_review':
      return zh ? '历史状态待核对' : 'Review historical status';
    default:
      return zh ? '状态未知' : 'Unknown state';
  }
}
export function taskLifecycleColor(state: string): string {
  return taskLifecycleUiConfig.statuses.find((status) => status.id === state)?.color ?? '#64748b';
}
export function taskLifecycleIsClosed(task: { lifecycle?: TaskLifecycleSnapshot }): boolean {
  return taskLifecycleState(task) === 'completed' || taskLifecycleState(task) === 'cancelled';
}

export function taskLifecycleConfig(language: 'zh-CN' | 'en-US'): TaskManagementStatusConfig {
  return { ...taskLifecycleUiConfig, statuses: taskLifecycleUiConfig.statuses.map((status) => ({ ...status, label: taskLifecycleLabel(status.id, language) })) };
}
