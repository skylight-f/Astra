import { useEffect, useState } from 'react';
import { AstraSelect } from '../../AstraSelect.js';
import type { DashboardClient } from '../../dashboardClient.js';
import { FormDialog } from '../../ui/FormDialog.js';
import { VisibleApplicationError } from '../../ui/ApplicationErrorDialog.js';
import type { ProjectRecord } from '../projects/projectContracts.js';
import type { TaskRecord } from '../tasks/taskContracts.js';
import type { DigitalEmployeeTemplateRecord } from './digitalEmployeeContracts.js';

export interface EmployeeAssignmentEntry {
  client: Pick<DashboardClient, 'loadTasks' | 'loadTask'>;
  projects: ProjectRecord[];
  initialProjectId?: string;
  onOpenTask(task: TaskRecord): Promise<void>;
}

/** 只选择真实任务，不提前指派、预选员工或触发执行。 */
export function EmployeeAssignmentDialog(props: EmployeeAssignmentEntry & { employee: DigitalEmployeeTemplateRecord; zh: boolean; onClose(): void }) {
  const { client, projects, employee, zh } = props;
  const [projectId, setProjectId] = useState(() => (projects.some((project) => project.id === props.initialProjectId) ? props.initialProjectId! : ''));
  const [taskId, setTaskId] = useState('');
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let active = true;
    setTaskId('');
    setTasks([]);
    setError(null);
    if (!projectId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    void client
      .loadTasks({ projectId })
      .then((items) => {
        if (active) setTasks(items.filter((item) => item.projectId === projectId));
      })
      .catch((cause: unknown) => {
        if (active) setError(cause);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [client, projectId]);

  return (
    <FormDialog
      title={zh ? `给「${employee.name}」指派工作` : `Assign work to ${employee.name}`}
      description={
        zh
          ? `选择已有任务，打开任务详情后在「执行人」中选择「${employee.name}」，核对工作与权限。此处不会直接指派或启动员工。`
          : `Choose an existing task, then select ${employee.name} in Executor and review the work and permissions. No employee is assigned or started here.`
      }
      zh={zh}
      busy={busy}
      submitLabel={zh ? '打开任务详情' : 'Open task details'}
      submitDisabled={loading || !taskId || !projects.some((project) => project.id === projectId)}
      onClose={props.onClose}
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy || loading || !taskId || !projects.some((project) => project.id === projectId)) return;
        setBusy(true);
        setError(null);
        try {
          const task = await client.loadTask(taskId);
          if (task.id !== taskId || task.projectId !== projectId || Reflect.get(task, 'archived') || Reflect.get(task, 'deletedAt'))
            throw new Error(zh ? '任务已移动或不可用，请重新选择。' : 'The task was moved or is unavailable. Select another task.');
          await props.onOpenTask(task);
          props.onClose();
        } catch (cause) {
          setError(cause);
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>
        <span>{zh ? '项目' : 'Project'}</span>
        <AstraSelect
          size="regular"
          ariaLabel={zh ? '指派项目' : 'Assignment project'}
          value={projectId}
          options={[{ value: '', label: zh ? '选择项目' : 'Choose project' }, ...projects.map((project) => ({ value: project.id, label: project.name }))]}
          onChange={(value) => {
            setProjectId(value);
            setTaskId('');
          }}
          searchable
        />
      </label>
      <label>
        <span>{zh ? '现有任务' : 'Existing task'}</span>
        <AstraSelect
          size="regular"
          ariaLabel={zh ? '指派任务' : 'Assignment task'}
          value={taskId}
          options={[{ value: '', label: zh ? '选择任务' : 'Choose task' }, ...tasks.map((task) => ({ value: task.id, label: [task.taskCode, task.title].filter(Boolean).join(' · ') }))]}
          onChange={setTaskId}
          searchable
          disabled={!projectId || loading}
        />
      </label>
      {loading ? (
        <p role="status">{zh ? '正在读取任务…' : 'Loading tasks…'}</p>
      ) : projectId && !tasks.length && !error ? (
        <p>{zh ? '项目暂无任务，请先在项目任务页创建任务。' : 'No tasks in this project. Create a task in the project first.'}</p>
      ) : null}
      {error ? <VisibleApplicationError error={error} language={zh ? 'zh-CN' : 'en'} /> : null}
    </FormDialog>
  );
}
