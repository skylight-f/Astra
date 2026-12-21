import { useEffect, useMemo, useState } from 'react';
import type { UsageLanguage } from './usageFormat.js';

export type UsageTaskSummary = {
  id: string;
  projectId: string;
  title: string;
  taskCode?: string | null;
  managementStatus?: string | null;
  status?: string | null;
  schedule?: unknown;
  updatedAt?: string | null;
  createdAt?: string | null;
};

export type UsageTaskClient = { loadTasks: (input: { projectId: string }) => Promise<UsageTaskSummary[]> };

type TaskColumn = 'active' | 'pending' | 'scheduled' | 'done';

const columnOrder: TaskColumn[] = ['active', 'pending', 'scheduled', 'done'];

const columnLabels: Record<TaskColumn, { zh: string; en: string }> = {
  active: { zh: '进行中', en: 'Active' },
  pending: { zh: '待处理', en: 'Pending' },
  scheduled: { zh: '定时', en: 'Scheduled' },
  done: { zh: '已完成', en: 'Done' },
};

const statusLabels: Record<string, { zh: string; en: string }> = {
  todo: { zh: '待开始', en: 'Todo' },
  in_development: { zh: '开发中', en: 'In development' },
  in_testing: { zh: '测试中', en: 'In testing' },
  awaiting_acceptance: { zh: '待验收', en: 'Awaiting acceptance' },
  blocked: { zh: '已阻塞', en: 'Blocked' },
  awaiting_release: { zh: '待发布', en: 'Awaiting release' },
  completed: { zh: '已完成', en: 'Completed' },
  cancelled: { zh: '已取消', en: 'Cancelled' },
  running: { zh: '运行中', en: 'Running' },
  waiting_user: { zh: '等待用户', en: 'Waiting user' },
  waiting_approval: { zh: '等待审批', en: 'Waiting approval' },
  failed: { zh: '失败', en: 'Failed' },
  idle: { zh: '空闲', en: 'Idle' },
};

function bucketTask(task: UsageTaskSummary): TaskColumn {
  if (task.schedule) return 'scheduled';
  if (task.managementStatus === 'completed' || task.status === 'completed') return 'done';
  if (task.managementStatus === 'in_development' || task.managementStatus === 'in_testing') return 'active';
  if (task.status && ['running', 'waiting_user', 'waiting_approval', 'connecting', 'reconnecting'].includes(task.status)) return 'active';
  return 'pending';
}

/** AgentDesk 项目任务看板：四列任务，数据来自 Astra 项目任务。 */
export function UsageTodayTasksPanel(props: { taskClient?: UsageTaskClient | null; projects?: Array<{ id: string; name: string }>; language: UsageLanguage }) {
  const { language } = props;
  const zh = language === 'zh-CN';
  const [tasks, setTasks] = useState<UsageTaskSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [failedCount, setFailedCount] = useState(0);
  const projectIds = JSON.stringify(props.projects?.map((project) => project.id) ?? []);

  useEffect(() => {
    let cancelled = false;
    const client = props.taskClient;
    const ids = JSON.parse(projectIds) as string[];
    setFailedCount(0);
    if (!client || ids.length === 0) {
      setTasks([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    void Promise.allSettled(ids.map((projectId) => client.loadTasks({ projectId })))
      .then((results) => {
        if (cancelled) return;
        const all = results.flatMap((result) => (result.status === 'fulfilled' && Array.isArray(result.value) ? result.value : []));
        setFailedCount(results.filter((result) => result.status === 'rejected').length);
        setTasks(all);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectIds, props.taskClient]);

  const projectNames = useMemo(() => new Map(props.projects?.map((project) => [project.id, project.name])), [props.projects]);
  const columns = useMemo(
    () =>
      columnOrder.map((column) => ({
        id: column,
        tasks: tasks.filter((task) => bucketTask(task) === column),
      })),
    [tasks],
  );

  return (
    <div className="astra-usage-tasks-panel">
      <header className="astra-usage-inference-header">
        <span className="astra-usage-card-title">
          <strong>{zh ? '项目任务' : 'Project tasks'}</strong>
        </span>
        <small>{loading ? (zh ? '正在读取任务…' : 'Loading tasks…') : zh ? `${tasks.length} 事项` : `${tasks.length} items`}</small>
      </header>
      {failedCount > 0 ? <p role="status">{zh ? `${failedCount} 个项目的任务读取失败` : `Failed to load tasks for ${failedCount} projects`}</p> : null}
      {!loading && tasks.length === 0 ? (
        <p className="astra-usage-state">{zh ? '暂无可展示的任务。' : 'No tasks to display.'}</p>
      ) : (
        <div className="astra-usage-task-columns">
          {columns.map((column) => (
            <section className="astra-usage-task-column" key={column.id} aria-label={zh ? columnLabels[column.id].zh : columnLabels[column.id].en}>
              <header>
                <strong>{zh ? columnLabels[column.id].zh : columnLabels[column.id].en}</strong>
                <small>{column.tasks.length}</small>
              </header>
              <div className="astra-usage-task-column-body">
                {column.tasks.length === 0 ? (
                  <p className="astra-usage-task-empty">{zh ? '暂无事项' : 'No items'}</p>
                ) : (
                  column.tasks.map((task) => (
                    <article className="astra-usage-task-card" key={task.id}>
                      <strong title={task.title}>{task.title}</strong>
                      <small>
                        {task.taskCode ? `${task.taskCode} · ` : ''}
                        {projectNames.get(task.projectId) ?? task.projectId}
                      </small>
                      <span>{statusLabels[task.managementStatus ?? '']?.[zh ? 'zh' : 'en'] ?? statusLabels[task.status ?? '']?.[zh ? 'zh' : 'en'] ?? (zh ? '未记录' : 'Unknown')}</span>
                    </article>
                  ))
                )}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
