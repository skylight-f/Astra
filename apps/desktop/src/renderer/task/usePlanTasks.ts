import { useEffect, useMemo, useState } from 'react';
import type { TaskRecord } from '../features/tasks/taskContracts.js';

/** 计划与日历使用同一批项目任务，并优先呈现工作台已收到的更新。 */
export function usePlanTasks(projectIds: string, loadTasks: ((projectId: string) => Promise<TaskRecord[]>) | undefined, knownTasks: readonly TaskRecord[]) {
  const [revision, setRevision] = useState(0);
  const key = projectIds + ':' + revision;
  const [loaded, setLoaded] = useState<{ key: string; loader: NonNullable<typeof loadTasks>; byProject: Map<string, TaskRecord[]>; failed: number } | null>(null);
  // 仅登记本次工作台收到明确成功回执的本地任务删除；缺少任务不等于已删除。
  const [confirmedDeletions, setConfirmedDeletions] = useState<ReadonlyMap<string, string>>(() => new Map());
  useEffect(() => {
    if (!projectIds || !loadTasks) return;
    let current = true;
    const projects = projectIds.split('\n');
    void Promise.allSettled(projects.map((projectId) => Promise.resolve().then(() => loadTasks(projectId)))).then((results) => {
      if (!current) return;
      setLoaded((previous) => {
        const byProject = new Map<string, TaskRecord[]>();
        for (const [index, projectId] of projects.entries()) {
          const result = results[index];
          if (result.status === 'fulfilled')
            byProject.set(
              projectId,
              result.value.filter((task) => task.projectId === projectId),
            );
          else if (previous?.loader === loadTasks && previous.byProject.has(projectId)) byProject.set(projectId, previous.byProject.get(projectId)!);
        }
        return { key, loader: loadTasks, byProject, failed: results.filter((result) => result.status === 'rejected').length };
      });
    });
    return () => {
      current = false;
    };
  }, [key, loadTasks, projectIds]);

  /** 失败时按项目保留上一份结果，成功返回的空列表则照实更新。不同数据源不能共享副本。 */
  const active = loaded?.loader === loadTasks ? loaded : null;
  const tasks = useMemo(() => {
    const allowed = new Set(projectIds.split('\n'));
    const rows = new Map<string, TaskRecord>();
    for (const [projectId, group] of active?.byProject ?? []) {
      if (allowed.has(projectId)) for (const task of group) rows.set(task.id, task);
    }
    for (const task of knownTasks) {
      if (!allowed.has(task.projectId)) continue;
      const previous = rows.get(task.id);
      if (!previous || (task.updatedAt ?? '') >= (previous.updatedAt ?? '')) rows.set(task.id, { ...previous, ...task });
    }
    // 已确认删除的准确身份不得被旧工作台快照或尚未完成的项目读取重新带回。
    return [...rows.values()].filter((task) => confirmedDeletions.get(task.id) !== task.projectId);
  }, [active, knownTasks, projectIds, confirmedDeletions]);

  function removeConfirmedTask(task: Pick<TaskRecord, 'id' | 'projectId'>): void {
    if (!projectIds.split('\n').includes(task.projectId)) return;
    setConfirmedDeletions((previous) => new Map(previous).set(task.id, task.projectId));
    setLoaded((previous) => {
      const group = previous?.byProject.get(task.projectId);
      if (!previous || !group) return previous;
      const byProject = new Map(previous.byProject);
      byProject.set(
        task.projectId,
        group.filter((entry) => entry.id !== task.id),
      );
      return { ...previous, byProject };
    });
  }

  return { tasks, loading: Boolean(loadTasks && projectIds && active?.key !== key), failed: active?.key === key ? active.failed : 0, reload: () => setRevision((value) => value + 1), removeConfirmedTask };
}
