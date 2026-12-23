import { digitalTeamExecutionDefinition, type DigitalTeamWorkflowRunRecord, type DigitalTeamWorkflowTemplateRecord } from '@astra/shared';
import { useEffect, useMemo, useState } from 'react';
import type { DashboardClient } from '../../dashboardClient.js';
import type { ProjectRecord } from '../projects/projectContracts.js';
import type { TaskRecord } from '../tasks/taskContracts.js';
import { AstraSelect } from '../../AstraSelect.js';
import { Button } from '../../ui/Button.js';
import type { DigitalTeamRunProjection } from './digitalTeamApiClient.js';
import { digitalTeamRunStatusLabel, getDigitalTeamRunBlocker } from './digitalTeamRunPresentation.js';
import './digitalCollaboration.css';
import { DigitalDispatchWorkspace } from './DigitalDispatchWorkspace.js';

type Category = 'confirm' | 'blocked' | 'accept' | 'active' | 'recent';
type Entry = { run: DigitalTeamWorkflowRunRecord; projection?: DigitalTeamRunProjection; detailFailed?: boolean };
const terminal = new Set(['completed', 'failed', 'cancelled']);
const categories: Category[] = ['confirm', 'blocked', 'accept', 'active', 'recent'];

export function collaborationEntry(entry: Entry) {
  const { run, projection } = entry;
  const blocker = projection && getDigitalTeamRunBlocker(projection);
  const waiting = projection?.currentAttempts.find((attempt) => {
    if (attempt.status === 'awaiting_approval') return true;
    if (attempt.status !== 'waiting' || !attempt.execution?.wait) return false;
    const node = digitalTeamExecutionDefinition(run).nodes.find((item) => item.id === attempt.nodeId);
    return attempt.execution.wait.kind === 'tool_approval' || (node?.type === 'await' && node.data.mode === 'human');
  });
  const finalAcceptance = waiting?.nodeId === 'dispatch_acceptance' && !terminal.has(run.status);
  const category: Category =
    run.status === 'awaiting_final_approval' || finalAcceptance
      ? 'accept'
      : run.status === 'failed' || run.status === 'outcome_unknown' || (!terminal.has(run.status) && blocker)
        ? 'blocked'
        : run.status === 'awaiting_plan_approval' || (!terminal.has(run.status) && waiting)
          ? 'confirm'
          : terminal.has(run.status)
            ? 'recent'
            : 'active';
  return { category, nodeId: category === 'blocked' ? blocker?.nodeId : category === 'confirm' || category === 'accept' ? waiting?.nodeId : undefined, blocker };
}
export interface DigitalCollaborationWorkspaceProps {
  client: DashboardClient | null;
  projects: ProjectRecord[];
  language: 'zh-CN' | 'en-US';
  onOpenRun(run: DigitalTeamWorkflowRunRecord, nodeId?: string): void;
  onOpenTemplate(templateId: string, projectId: string, task?: TaskRecord): void;
  onNavigate(target: 'digital-employees' | 'digital-teams'): void;
}

export function DigitalCollaborationWorkspace({ client, projects, language, onOpenRun, onOpenTemplate, onNavigate }: DigitalCollaborationWorkspaceProps) {
  const zh = language === 'zh-CN';
  const [projectId, setProjectId] = useState('');
  const [filter, setFilter] = useState<Category | 'all'>('all');
  const [query, setQuery] = useState('');
  const projectIds = JSON.stringify(projects.map((project) => project.id).sort());
  const [entries, setEntries] = useState<Entry[]>([]);
  const [failures, setFailures] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [templates, setTemplates] = useState<DigitalTeamWorkflowTemplateRecord[]>([]);
  const [employeeCount, setEmployeeCount] = useState<number | null>(null);
  const [catalogError, setCatalogError] = useState(false);
  const [showRecords, setShowRecords] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startProject, setStartProject] = useState('');
  const [startTemplate, setStartTemplate] = useState('');
  const [taskId, setTaskId] = useState('');
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [tasksError, setTasksError] = useState(false);
  const [startBusy, setStartBusy] = useState(false);
  const [startError, setStartError] = useState('');

  useEffect(() => {
    let active = true;
    let reading = false;
    let again = false;
    let timer: number | undefined;
    const ids: string[] = JSON.parse(projectIds);
    setEntries([]);
    setFailures([]);
    setLoading(true);
    if (!client?.loadDigitalTeamRuns || !client.loadDigitalTeamRun) {
      setLoading(false);
      setFailures(ids.length ? ids : ['service']);
      return;
    }
    const refresh = async () => {
      if (!active) return;
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      try {
        const result = await Promise.allSettled(ids.map((id) => client.loadDigitalTeamRuns(id)));
        if (!active) return;
        const failed = ids.filter((_, index) => result[index].status === 'rejected');
        const runs = result.flatMap((item) => (item.status === 'fulfilled' ? item.value : []));
        const unique = [...new Map(runs.map((run) => [run.id, run])).values()];
        // 仅需行动的运行读取当前尝试，历史完成记录不批量读取全文。
        const candidates = unique.filter((run) => !terminal.has(run.status) || run.status === 'failed' || run.definitionSnapshot.nodes.some((node) => node.id === 'dispatch_acceptance'));
        const details = new Map<string, Entry>();
        for (let index = 0; index < candidates.length; index += 6) {
          if (!active) return;
          await Promise.all(
            candidates.slice(index, index + 6).map(async (run) => {
              try {
                const projection = await client.loadDigitalTeamRun(run.id);
                if (projection.run.id !== run.id || projection.run.projectId !== run.projectId) throw new Error('Run mismatch');
                details.set(run.id, { run: projection.run, projection });
              } catch {
                details.set(run.id, { run, detailFailed: true });
              }
            }),
          );
        }
        if (!active) return;
        setEntries(unique.map((run) => details.get(run.id) ?? { run }));
        setFailures(failed);
      } finally {
        reading = false;
        if (active) {
          setLoading(false);
          if (again) {
            again = false;
            void refresh();
          }
        }
      }
    };
    const schedule = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => void refresh(), 200);
    };
    const unsub = client.subscribeEvents?.(
      (event) => {
        if (event.type.includes('digital_team')) schedule();
      },
      (state) => {
        if (state === 'connected') schedule();
      },
    );
    const interval = window.setInterval(() => void refresh(), 15_000);
    void refresh();
    return () => {
      active = false;
      unsub?.();
      window.clearInterval(interval);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [client, projectIds, reload]);

  useEffect(() => {
    let active = true;
    setCatalogError(false);
    if (!client?.loadDigitalTeamTemplates || !client.loadDigitalEmployeeTemplates) {
      setCatalogError(true);
      return;
    }
    void Promise.allSettled([client.loadDigitalTeamTemplates(), client.loadDigitalEmployeeTemplates()]).then(([teams, employees]) => {
      if (!active) return;
      setTemplates(teams.status === 'fulfilled' ? teams.value : []);
      setEmployeeCount(employees.status === 'fulfilled' ? employees.value.filter((employee) => !employee.builtIn).length : null);
      setCatalogError(teams.status === 'rejected' || employees.status === 'rejected');
    });
    return () => {
      active = false;
    };
  }, [client, reload]);

  useEffect(() => {
    let active = true;
    setTasks([]);
    setTaskId('');
    setTasksError(false);
    setTasksLoading(false);
    if (!starting || !startProject || !client?.loadTasks) return;
    setTasksLoading(true);
    void client
      .loadTasks({ projectId: startProject })
      .then((items) => {
        if (active) setTasks(items.filter((item) => item.projectId === startProject));
      })
      .catch(() => {
        if (active) setTasksError(true);
      })
      .finally(() => {
        if (active) setTasksLoading(false);
      });
    return () => {
      active = false;
    };
  }, [client, starting, startProject, reload]);

  const projectNames = useMemo(() => new Map(projects.map((item) => [item.id, item.name])), [projects]);
  const names = new Map(templates.map((item) => [item.id, item.name]));
  const labels = zh
    ? { confirm: '待确认', blocked: '受阻 / 待核对', accept: '待验收', active: '进行中', recent: '已结束' }
    : { confirm: 'Needs confirmation', blocked: 'Blocked / Unknown', accept: 'Needs acceptance', active: 'In progress', recent: 'Finished' };
  const titleOf = (run: DigitalTeamWorkflowRunRecord) => (typeof run.taskFacts.title === 'string' && run.taskFacts.title.trim() ? run.taskFacts.title : run.taskId);
  const filtered = entries
    .filter(
      ({ run }) =>
        (!projectId || run.projectId === projectId) &&
        (!query.trim() || [titleOf(run), projectNames.get(run.projectId), names.get(run.templateId ?? '')].some((value) => value?.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))),
    )
    .sort((a, b) => b.run.updatedAt.localeCompare(a.run.updatedAt));
  const rows = filtered.map((entry) => ({ ...entry, ...collaborationEntry(entry) }));
  const start = async () => {
    if (!startTemplate || !startProject || startBusy || !projects.some((project) => project.id === startProject)) return;
    setStartError('');
    if (!taskId) {
      onOpenTemplate(startTemplate, startProject);
      return;
    }
    if (!client?.loadTask) return;
    setStartBusy(true);
    try {
      const task = await client.loadTask(taskId);
      if (task.id !== taskId || task.projectId !== startProject) throw new Error('Task mismatch');
      onOpenTemplate(startTemplate, startProject, task);
    } catch {
      setStartError(zh ? '未能读取任务最新详情，请重试。' : 'Could not read the current task. Try again.');
    } finally {
      setStartBusy(false);
    }
  };

  return (
    <section className="collaboration-board" aria-label={zh ? '数字协作工作台' : 'Collaboration desk'}>
      <div hidden={showRecords} className="dispatch-home">
        <DigitalDispatchWorkspace
          client={client}
          projects={projects}
          templates={templates}
          entries={entries}
          loading={loading}
          zh={zh}
          onOpenRecords={() => setShowRecords(true)}
          onOpenRun={onOpenRun}
          onCreated={(projection) => {
            setEntries((previous) => [...previous.filter((e) => e.run.id !== projection.run.id), { run: projection.run, projection }]);
            setReload((r) => r + 1);
          }}
        />
      </div>
      {showRecords ? (
        <>
          <header className="collaboration-intro">
            <div className="collaboration-intro-copy">
              <h1>{zh ? '执行记录' : 'Execution records'}</h1>
              <p>{zh ? '跟进跨项目协作，确认关键决定，核对成果。' : 'Follow work across projects, confirm decisions and review results.'}</p>
            </div>
            <Button onClick={() => setShowRecords(false)}>{zh ? '返回我下达的任务' : 'Back to my tasks'}</Button>
            <Button
              variant="secondary"
              onClick={() => {
                setStarting(true);
                setStartProject(projectId || projects[0]?.id || '');
                setStartTemplate(templates.find((item) => item.ready)?.id ?? '');
              }}
            >
              {zh ? '直接选择团队' : 'Choose a team directly'}
            </Button>
          </header>
          <div className="collaboration-catalog">
            <button type="button" onClick={() => onNavigate('digital-employees')}>
              <strong>{zh ? '数字员工' : 'Digital employees'}</strong>
              <span>
                {employeeCount ?? '—'} · {zh ? '能力、角色与执行配置' : 'Capabilities and roles'}
              </span>
              <b aria-hidden="true">›</b>
            </button>
            <button type="button" onClick={() => onNavigate('digital-teams')}>
              <strong>{zh ? '团队模板' : 'Team templates'}</strong>
              <span>
                {catalogError && !templates.length ? '—' : templates.length} · {zh ? '可复用分工与依赖' : 'Reusable assignments'}
              </span>
              <b aria-hidden="true">›</b>
            </button>
          </div>
          {starting ? (
            <section className="collaboration-start" aria-label={zh ? '选择协作任务' : 'Choose collaboration task'}>
              <header>
                <div>
                  <h2>{zh ? '选择团队与任务' : 'Choose team and task'}</h2>
                  <p>{zh ? '接下来核对分工和权限；本页不会启动员工。' : 'Review assignments and permissions next. This page does not start employees.'}</p>
                </div>
                <Button disabled={startBusy} onClick={() => setStarting(false)}>
                  {zh ? '关闭' : 'Close'}
                </Button>
              </header>
              <div className="collaboration-start-fields">
                <AstraSelect
                  size="regular"
                  ariaLabel={zh ? '团队模板' : 'Team template'}
                  value={startTemplate}
                  options={[{ value: '', label: zh ? '选择团队模板' : 'Choose a template' }, ...templates.filter((item) => item.ready).map((item) => ({ value: item.id, label: item.name }))]}
                  onChange={setStartTemplate}
                  disabled={startBusy}
                  searchable
                />
                <AstraSelect
                  size="regular"
                  ariaLabel={zh ? '项目' : 'Project'}
                  value={startProject}
                  options={[{ value: '', label: zh ? '选择项目' : 'Choose project' }, ...projects.map((item) => ({ value: item.id, label: item.name }))]}
                  onChange={(value) => {
                    setStartProject(value);
                    setTaskId('');
                  }}
                  disabled={startBusy}
                  searchable
                />
                <AstraSelect
                  size="regular"
                  ariaLabel={zh ? '关联任务' : 'Linked task'}
                  value={taskId}
                  options={[{ value: '', label: zh ? '创建新任务' : 'Create new task' }, ...tasks.map((item) => ({ value: item.id, label: [item.taskCode, item.title].filter(Boolean).join(' · ') }))]}
                  onChange={setTaskId}
                  searchable
                  disabled={startBusy || tasksLoading || !startProject}
                />
                <Button variant="primary" disabled={startBusy || !startTemplate || !startProject} onClick={() => void start()}>
                  {zh ? '核对分工' : 'Review assignments'}
                </Button>
              </div>
              {tasksLoading ? <p role="status">{zh ? '读取现有任务…' : 'Loading tasks…'}</p> : null}
              {tasksError ? <p role="alert">{zh ? '现有任务读取失败；可刷新重试，或新建任务。' : 'Existing tasks could not be loaded. Refresh or create a new task.'}</p> : null}
              {!templates.some((item) => item.ready) ? <p>{zh ? '尚无可运行团队。请先在团队模板配置成员和分工。' : 'No ready teams. Configure members and assignments in Team templates.'}</p> : null}
              {startError ? <p role="alert">{startError}</p> : null}
            </section>
          ) : null}
          <div className="collaboration-toolbar">
            <h2>{zh ? '执行记录' : 'Execution records'}</h2>
            <AstraSelect
              size="regular"
              ariaLabel={zh ? '筛选项目' : 'Filter project'}
              value={projectId}
              options={[{ value: '', label: zh ? '全部项目' : 'All projects' }, ...projects.map((item) => ({ value: item.id, label: item.name }))]}
              onChange={setProjectId}
              searchable
            />
            <input aria-label={zh ? '搜索协作' : 'Search collaboration'} placeholder={zh ? '搜索任务、项目或团队' : 'Search tasks, projects or teams'} value={query} onChange={(event) => setQuery(event.target.value)} />
            <Button onClick={() => setReload((current) => current + 1)} disabled={loading}>
              {zh ? '刷新' : 'Refresh'}
            </Button>
          </div>
          <div className="collaboration-metrics">
            {categories.map((category) => (
              <button key={category} type="button" aria-pressed={filter === category} onClick={() => setFilter(filter === category ? 'all' : category)} data-kind={category}>
                <span>{labels[category]}</span>
                <strong>{loading ? '—' : rows.filter((item) => item.category === category).length}</strong>
              </button>
            ))}
          </div>
          {failures.length || entries.some((item) => item.detailFailed) || catalogError ? (
            <p className="collaboration-warning" role="alert">
              {zh ? '部分协作或目录数据读取失败，以下仅显示已核实记录，数量可能不完整。' : 'Some records could not be loaded. Counts reflect verified records only.'}
            </p>
          ) : null}
          {loading ? <p role="status">{zh ? '正在读取真实执行记录…' : 'Loading execution records…'}</p> : null}
          {!loading && !rows.length ? (
            <div className="collaboration-empty">
              <h2>{zh ? '没有符合条件的执行记录' : 'No matching runs'}</h2>
              <p>{zh ? '选择团队和任务后开始协作，执行记录将在这里集中显示。' : 'Start collaboration with a team and task to see records here.'}</p>
            </div>
          ) : null}
          {rows.length ? (
            <div role="region" className="collaboration-records" aria-label={zh ? '协作执行记录' : 'Collaboration execution records'}>
              {categories
                .filter((category) => filter === 'all' || filter === category)
                .map((category) => {
                  const items = rows.filter((item) => item.category === category);
                  return (
                    <section key={category} className="collaboration-group" data-category={category}>
                      <header className="collaboration-group-heading">
                        <h3>
                          {labels[category]} <small>{items.length}</small>
                        </h3>
                        {!items.length ? <span className="collaboration-no-items">{zh ? '暂无记录' : 'No records'}</span> : null}
                      </header>
                      {items.map(({ run, nodeId, blocker, detailFailed }) => (
                        <button type="button" className="collaboration-run" data-category={category} key={run.id} onClick={() => onOpenRun(run, nodeId)}>
                          <span>
                            <strong>{titleOf(run)}</strong>
                            <small>{[projectNames.get(run.projectId), names.get(run.templateId ?? '')].filter(Boolean).join(' · ')}</small>
                            {blocker && category === 'blocked' ? (
                              <small className="collaboration-reason" title={blocker.reason}>
                                {blocker.reason}
                              </small>
                            ) : null}
                          </span>
                          <span>
                            <span className="collaboration-status">
                              {digitalTeamRunStatusLabel(run, zh)}
                              {run.controlState === 'paused' && !terminal.has(run.status) ? (zh ? ' · 已暂停' : ' · Paused') : ''}
                            </span>
                            <small>{detailFailed ? (zh ? '分工详情未读取' : 'Details unavailable') : new Date(run.updatedAt).toLocaleString(language)}</small>
                          </span>
                          <b aria-hidden="true">›</b>
                        </button>
                      ))}
                    </section>
                  );
                })}
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
