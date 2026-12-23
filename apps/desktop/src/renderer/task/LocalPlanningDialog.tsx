import { useState } from 'react';
import { formatTaskManagementStatusLabel, normalizeTaskSchedule, taskScheduleDate, taskScheduleDay, type TaskManagementStatusDefinition, type TaskSchedule } from '@astra/shared';
import { AstraSelect } from '../AstraSelect.js';
import { Button } from '../ui/Button.js';
import { FormDialog } from '../ui/FormDialog.js';
import { hasPlannedWork, localPlanFor, setLocalPlanning, sharedWork, splitProjectsFor, updateScheduleItemProjects, workFor, type LocalPlan, type Project, type ScheduleItem, type ScheduleState } from './personalScheduleModel.js';
import './localPlanningDialog.css';

type Language = 'zh-CN' | 'en-US';
type Source = { title?: string; code?: string; status?: string; priority?: string; startDate?: string; endDate?: string; estimate?: number };
type InheritedTeam = { owner?: string; role?: string; hours?: number; release?: string; risk?: string };
interface LocalPlanningDialogProps {
  item: ScheduleItem;
  projects: readonly Project[];
  schedule: ScheduleState;
  statusDefinitions: readonly TaskManagementStatusDefinition[];
  language: Language;
  source?: Source;
  inheritedSchedule?: TaskSchedule | null;
  inheritedStatusLabel?: string;
  inheritedPriorityLabel?: string;
  inheritedTeam?: InheritedTeam;
  onOpenSource?: () => void | boolean | Promise<void | boolean>;
  onOpenLocal?: () => void | boolean | Promise<void | boolean>;
  onEditSource?: () => void;
  importedSourceUnverified?: boolean;
  onOpenFields?: () => void;
  onIgnore?: () => boolean | Promise<boolean>;
  sourceChanged?: boolean;
  onClose(): void;
}
type DateMode = 'inherit' | 'custom' | 'none';
type Priority = NonNullable<LocalPlan['priority']>;
type TextField = 'owner' | 'role' | 'release' | 'risk';
type Draft = { dateMode: DateMode; startDate: string; endDate: string; status: string; priority: Priority | ''; owner: string | undefined; role: string | undefined; hours: string; release: string | undefined; risk: string | undefined };
const priorities: Priority[] = ['p0', 'p1', 'p2', 'p3', 'p4'];
const textFields: TextField[] = ['owner', 'role', 'release', 'risk'];
const draftKeys = ['dateMode', 'startDate', 'endDate', 'status', 'priority', 'owner', 'role', 'hours', 'release', 'risk'] as const;

function fromPlanning(plan: LocalPlan | undefined): Draft {
  return {
    dateMode: plan?.schedule === null ? 'none' : plan?.schedule ? 'custom' : 'inherit',
    startDate: plan?.schedule?.startDate ?? '',
    endDate: plan?.schedule?.endDate ?? '',
    status: plan?.status ?? '',
    priority: plan?.priority ?? '',
    owner: plan?.owner,
    role: plan?.role,
    hours: plan?.hours === undefined ? '' : String(plan.hours),
    release: plan?.release,
    risk: plan?.risk,
  };
}
function sameProjects(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id) => right.includes(id));
}
function draftChanged(left: Draft, right: Draft): boolean {
  return draftKeys.some((key) => ((key === 'startDate' || key === 'endDate') && left.dateMode !== 'custom' && right.dateMode !== 'custom' ? false : left[key] !== right[key]));
}
function draftPlan(draft: Draft): LocalPlan | null {
  const custom = draft.dateMode === 'custom' ? normalizeTaskSchedule({ startDate: draft.startDate, endDate: draft.endDate }) : undefined;
  if (draft.dateMode === 'custom' && !custom) return null;
  const hours = draft.hours.trim() === '' ? undefined : Number(draft.hours);
  if (hours !== undefined && (!Number.isFinite(hours) || hours < 0.25 || hours > 24)) return null;
  if (draft.release && taskScheduleDay(draft.release) === null) return null;
  if (draft.priority && !priorities.includes(draft.priority)) return null;
  if (textFields.some((field) => (draft[field]?.trim().length ?? 0) > (field === 'risk' ? 1000 : 120))) return null;
  return {
    ...(draft.dateMode === 'custom' ? { schedule: custom! } : draft.dateMode === 'none' ? { schedule: null } : {}),
    ...(draft.status ? { status: draft.status } : {}),
    ...(draft.priority ? { priority: draft.priority } : {}),
    ...(draft.owner !== undefined ? { owner: draft.owner.trim() } : {}),
    ...(draft.role !== undefined ? { role: draft.role.trim() } : {}),
    ...(hours !== undefined ? { hours } : {}),
    ...(draft.release !== undefined ? { release: draft.release.trim() } : {}),
    ...(draft.risk !== undefined ? { risk: draft.risk.trim() } : {}),
  };
}
function dateText(schedule: TaskSchedule | null | undefined, zh: boolean) {
  return schedule ? `${schedule.startDate} — ${schedule.endDate}` : zh ? '暂无日期' : 'No dates';
}
function itemDate(day: number | undefined): string | undefined {
  try {
    return Number.isSafeInteger(day) ? taskScheduleDate(day!) : undefined;
  } catch {
    return undefined;
  }
}

/** 只修改本机同一排期数据；原单链接独立，由调用方验证后才允许用户打开。 */
export function LocalPlanningDialog({
  item,
  projects,
  schedule,
  statusDefinitions,
  language,
  source,
  inheritedSchedule,
  inheritedStatusLabel,
  inheritedPriorityLabel,
  inheritedTeam,
  onOpenSource,
  onOpenLocal,
  onEditSource,
  importedSourceUnverified = false,
  onOpenFields,
  onIgnore,
  sourceChanged = false,
  onClose,
}: LocalPlanningDialogProps) {
  const zh = language === 'zh-CN';
  const [baseId] = useState(item.id);
  const [base, setBase] = useState(schedule.data);
  const [baseDraft, setBaseDraft] = useState(() => fromPlanning(localPlanFor(item, schedule.data)));
  const [draft, setDraft] = useState(baseDraft);
  const [baseProjects, setBaseProjects] = useState(() => splitProjectsFor(item, schedule.data));
  const [selection, setSelection] = useState(baseProjects);
  const [destination, setDestination] = useState('');
  const [feedback, setFeedback] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [openingSource, setOpeningSource] = useState(false);
  const [openingLocal, setOpeningLocal] = useState(false);
  const [ignoring, setIgnoring] = useState(false);
  const itemChanged = sourceChanged || item.id !== baseId;
  const stale = itemChanged || schedule.data !== base;
  const projectChanged = !sameProjects(selection, baseProjects);
  const dirty = draftChanged(draft, baseDraft) || projectChanged;
  const planning = draftPlan(draft);
  const choices = new Map(projects.map((project) => [project.id, project.name]));
  choices.set(sharedWork, zh ? '跨端联调（共享工时）' : 'Integration (shared hours)');
  for (const project of [...baseProjects, ...selection]) if (project && !choices.has(project)) choices.set(project, zh ? '已移除的代码项目' : 'Removed project');
  // workFor 可能补全来源日期作为展示排期。只有真实保存过的个人安排才参与清除/合并确认；旧未归属安排仍沿用唯一项目继承规则。
  const currentWork = !itemChanged && base.entries[item.id]?.work.some(hasPlannedWork) ? workFor(item, base) : [];
  const removed = currentWork.filter((work) => work.project && hasPlannedWork(work) && !selection.includes(work.project));
  const unassigned = currentWork.find((work) => !work.project && hasPlannedWork(work));
  const requiresDestination = projectChanged && Boolean(unassigned) && selection.length > 0;
  const validDestination = !requiresDestination || selection.includes(destination);
  const inheritedDates = inheritedSchedule !== undefined ? inheritedSchedule : item.sourceSchedule !== undefined ? item.sourceSchedule : normalizeTaskSchedule({ startDate: itemDate(item.start), endDate: itemDate(item.end) });
  const historicalStatus = Boolean(draft.status && !statusDefinitions.some((status) => status.id === draft.status));
  const statusOptions = [
    { value: '', label: zh ? '继承来源 / 本机事项状态' : 'Inherit source / local item status' },
    ...statusDefinitions.map((status) => ({ value: status.id, label: formatTaskManagementStatusLabel(status, language), color: status.color })),
    ...(historicalStatus ? [{ value: draft.status, label: zh ? '历史本机状态（当前配置已移除）' : 'Historical local status (removed from settings)', disabled: true }] : []),
  ];
  function textLabel(field: TextField) {
    const labels = { owner: item.kind === 'requirement' ? (zh ? '产品负责人' : 'Product owner') : zh ? '负责人' : 'Owner', role: zh ? '岗位' : 'Role', release: zh ? '计划上线' : 'Planned release', risk: zh ? '风险说明' : 'Risk note' };
    return labels[field];
  }
  function projectName(id: string) {
    return id === sharedWork ? (zh ? '跨端联调' : 'Integration') : (choices.get(id) ?? (zh ? '已移除的代码项目' : 'Removed project'));
  }
  function change(patch: Partial<Draft>) {
    setDraft((previous) => ({ ...previous, ...patch }));
    setFeedback('');
  }
  function close() {
    if (!dirty || window.confirm(zh ? '当前本机计划草稿尚未保存，确定放弃修改并关闭？' : 'This local planning draft has unsaved changes. Discard it and close?')) onClose();
  }
  function reload() {
    if (itemChanged) return;
    if (schedule.retry()) {
      setReviewing(true);
      setFeedback('');
    } else setFeedback(zh ? '重新读取失败，草稿仍保留。请稍后重试。' : 'Reload failed. Your draft has been retained; retry later.');
  }
  function rebase() {
    if (itemChanged || schedule.failed) return;
    const latest = fromPlanning(localPlanFor(item, schedule.data));
    const latestProjects = splitProjectsFor(item, schedule.data);
    // 保留用户实际编辑的字段，将未改动字段更新为新基准；项目拆分仍需再次确认影响。
    const next = { ...latest };
    for (const key of draftKeys) {
      if (key !== 'dateMode' && key !== 'startDate' && key !== 'endDate' && draft[key] !== baseDraft[key]) Object.assign(next, { [key]: draft[key] });
    }
    if (draft.dateMode !== baseDraft.dateMode || (draft.dateMode === 'custom' && (draft.startDate !== baseDraft.startDate || draft.endDate !== baseDraft.endDate))) {
      next.dateMode = draft.dateMode;
      next.startDate = draft.startDate;
      next.endDate = draft.endDate;
    }
    setDraft(next);
    if (!projectChanged) setSelection(latestProjects);
    setBaseDraft(latest);
    setBaseProjects(latestProjects);
    setBase(schedule.data);
    setDestination('');
    setReviewing(false);
    setFeedback(zh ? '已读取最新记录，保留你编辑过的字段。请核对草稿并再次保存。' : 'Latest records loaded. Your edited fields are preserved; review and save again.');
  }
  async function openSource() {
    if (!onOpenSource || openingSource || itemChanged) return;
    setOpeningSource(true);
    try {
      if ((await onOpenSource()) === false) setFeedback(zh ? '未能打开禅道原单，请重试。' : 'Could not open the ZenTao item. Try again.');
    } catch {
      setFeedback(zh ? '未能打开禅道原单，请重试。' : 'Could not open the ZenTao item. Try again.');
    } finally {
      setOpeningSource(false);
    }
  }
  async function openLocal() {
    if (!onOpenLocal || openingLocal || itemChanged) return;
    if (dirty && !window.confirm(zh ? '打开本机任务将关闭当前设置，未保存修改会被放弃。确定打开？' : 'Opening the local task closes these settings and discards unsaved changes. Continue?')) return;
    setOpeningLocal(true);
    try {
      if ((await onOpenLocal()) === false) setFeedback(zh ? '无法打开本机任务，请重试。' : 'Could not open the local task. Try again.');
      else onClose();
    } catch {
      setFeedback(zh ? '无法打开本机任务，请重试。' : 'Could not open the local task. Try again.');
    } finally {
      setOpeningLocal(false);
    }
  }
  async function ignore() {
    if (!onIgnore || itemChanged || ignoring) return;
    const reason = zh
      ? '确认本机忽略此事项？它会从计划工作台和排期视图隐藏，计划与个人工时保留，不会修改禅道原单；可从计划页「已忽略」恢复。'
      : 'Ignore this item on this device? It will be hidden from the local plan board and schedules. Plans and personal hours remain, and the ZenTao original is unchanged. Restore it from Ignored items.';
    const discard = dirty ? (zh ? '\n未保存的本机计划草稿将被放弃。' : '\nYour unsaved local planning draft will be discarded.') : '';
    if (!window.confirm(reason + discard)) return;
    setIgnoring(true);
    try {
      if (await onIgnore()) onClose();
      else setFeedback(zh ? '未能保存忽略设置，原记录和草稿保留。请核对后重试。' : 'Ignore was not saved; existing records and the draft are preserved. Review and retry.');
    } catch {
      setFeedback(zh ? '未能保存忽略设置，原记录和草稿保留。请核对后重试。' : 'Ignore was not saved; existing records and the draft are preserved. Review and retry.');
    } finally {
      setIgnoring(false);
    }
  }
  function save() {
    if (stale || schedule.failed || reviewing || !dirty || !planning || !validDestination || historicalStatus) return;
    if (projectChanged && removed.length) {
      const description = removed
        .map(
          (work) =>
            `${projectName(work.project)} · ${Number(
              Object.values(work.hours)
                .reduce((sum, value) => sum + value, 0)
                .toFixed(2),
            )} h`,
        )
        .join('\n');
      if (!window.confirm((zh ? '取消分配将移除以下项目的个人计划日期与工时，其他项目保留。确认保存？\n' : 'Removing these assignments clears their personal dates and hours. Other projects are preserved. Confirm save?\n') + description))
        return;
    }
    if (
      requiresDestination &&
      selection.includes(destination) &&
      !window.confirm(zh ? `未指定项目的个人排期与工时将合并到「${projectName(destination)}」。确认？` : `Unassigned personal allocations will be merged into “${projectName(destination)}”. Confirm?`)
    )
      return;
    const split = projectChanged ? updateScheduleItemProjects(base, item, selection, destination || undefined) : base;
    if (!split) {
      setFeedback(zh ? '项目拆分无法保存。合并后的同日工时可能超过 24 小时，请先到我的排期调整。' : 'Cannot update project assignments. Combined daily hours may exceed 24; adjust them in My schedule first.');
      return;
    }
    const next = setLocalPlanning(split, item, planning);
    if (!next) {
      setFeedback(zh ? '本机计划数据未通过校验，草稿仍保留。请核对日期、工时和字段。' : 'Local plan validation failed. Your draft is retained; check dates, hours and fields.');
      return;
    }
    if (!schedule.save(next, base)) {
      setFeedback(zh ? '未保存；已有记录没有被覆盖。请重新读取并核对，草稿仍保留。' : 'Not saved. Existing records were not overwritten. Reload and review; your draft is preserved.');
      return;
    }
    onClose();
  }
  const latestPlan = reviewing ? localPlanFor(item, schedule.data) : undefined;
  const latestProjects = reviewing ? splitProjectsFor(item, schedule.data) : [];
  const latestFields = reviewing ? fromPlanning(latestPlan) : undefined;
  const changedTeamFields = latestFields ? textFields.filter((field) => latestFields[field] !== baseDraft[field]) : [];
  const inherited = (label: string | undefined) => label || (zh ? '暂无来源值' : 'No inherited value');
  return (
    <FormDialog
      zh={zh}
      title={zh ? '本机计划设置' : 'Local planning settings'}
      className="local-planning-dialog"
      description={
        zh
          ? '计划只保存在此设备，不回写禅道。计划工作台、团队负荷和个人工时共用；不创建本机开发任务。'
          : 'The plan is stored only on this device, with no write-back to ZenTao. The plan board, team workload and personal schedule share it; no local development task is created.'
      }
      busy={ignoring}
      submitLabel={zh ? '保存本机计划' : 'Save local plan'}
      submitDisabled={!dirty || !planning || !validDestination || historicalStatus || stale || schedule.failed || reviewing}
      onClose={close}
      onSubmit={save}
    >
      <section className="local-planning-source" aria-label={zh ? '禅道原单（只读）' : 'Original ZenTao item (read-only)'}>
        <header>
          <div>
            <small>{source?.title ? (zh ? '禅道原单 · 只读' : 'ZenTao source · Read-only') : zh ? '原单标题未读取 · 显示本机已有事项名称' : 'Source title unavailable · Showing existing local item name'}</small>
            <strong>{[source?.code || item.code, source?.title || item.title].filter(Boolean).join(' · ')}</strong>
          </div>
          <div className="local-planning-source-actions">
            {onOpenFields ? (
              <Button onClick={onOpenFields} disabled={itemChanged} size="compact">
                {zh ? '自定义字段与关联' : 'Custom fields & links'}
              </Button>
            ) : null}
            {onOpenLocal ? (
              <Button onClick={() => void openLocal()} busy={openingLocal} disabled={itemChanged} size="compact">
                {zh ? '打开本机任务' : 'Open local task'}
              </Button>
            ) : null}
            {onOpenSource ? (
              <Button onClick={() => void openSource()} busy={openingSource} disabled={itemChanged} size="compact">
                {zh ? '打开禅道原单' : 'Open original in ZenTao'}
              </Button>
            ) : null}
            {onEditSource ? (
              <Button onClick={onEditSource} disabled={itemChanged} size="compact">
                {zh ? '修改禅道原单' : 'Edit original in ZenTao'}
              </Button>
            ) : null}
          </div>
        </header>
        {!onEditSource && !sourceChanged ? (
          <small>
            {importedSourceUnverified
              ? zh
                ? '此本机导入关系未记录原导入账号，不能从这里直接修改原单。请在计划工作台选择「禅道」来源并选择当前账号中的原单。本机计划仍可独立保存。'
                : 'This local import does not record its original account. To edit the original, choose the ZenTao source on the plan board and select the item under your current account. Local plans remain independently editable.'
              : zh
                ? '当前不能直接修改原单；请确认来源账号已认证、原单已成功读取且支持原单编辑。本机计划仍可独立保存。'
                : 'Original editing is unavailable. Verify the source account, successful source retrieval and editing support; local plans remain independently editable.'}
          </small>
        ) : null}
        <dl>
          <div>
            <dt>{zh ? '来源状态' : 'Source status'}</dt>
            <dd>{source?.status || (zh ? '暂无来源状态' : 'Source status unavailable')}</dd>
          </div>
          <div>
            <dt>{zh ? '来源优先级' : 'Source priority'}</dt>
            <dd>{source?.priority || '—'}</dd>
          </div>
          <div>
            <dt>{zh ? '来源日期' : 'Source dates'}</dt>
            <dd>{source?.startDate || source?.endDate ? `${source.startDate || '—'} — ${source.endDate || '—'}` : '—'}</dd>
          </div>
          <div>
            <dt>{zh ? '来源总预计工时' : 'Source total estimate'}</dt>
            <dd>{typeof source?.estimate === 'number' && Number.isFinite(source.estimate) && source.estimate >= 0 ? `${source.estimate} h` : '—'}</dd>
          </div>
        </dl>
      </section>
      {stale || schedule.failed || reviewing ? (
        <div className="local-planning-alert" role="alert">
          <strong>{zh ? '已保存记录需要重新核对' : 'Review saved changes'}</strong>
          <p>
            {itemChanged
              ? sourceChanged
                ? zh
                  ? '来源账号已变化。草稿仍保留，禁止保存或打开来源；请关闭后重新选择事项。'
                  : 'The source account changed. Your draft is retained; saving or opening the source is blocked. Close and select the item again.'
                : zh
                  ? '事项已切换。为保护草稿，请关闭后重新打开正确事项。'
                  : 'The item changed. Close and reopen the correct item to protect this draft.'
              : zh
                ? '其他入口可能已更新计划，当前草稿仍保留，不能直接覆盖。'
                : 'Other views may have updated the plan. Your draft is kept; newer records cannot be overwritten directly.'}
          </p>
          {!itemChanged && !reviewing ? (
            <Button size="compact" onClick={reload}>
              {zh ? '重新读取并核对' : 'Reload and review'}
            </Button>
          ) : null}
          {reviewing && !schedule.failed && !itemChanged ? (
            <>
              <small>
                {zh ? '最新本机覆盖' : 'Latest local overrides'}：{latestPlan?.schedule === null ? (zh ? '不继承日期' : 'No inherited dates') : latestPlan?.schedule ? dateText(latestPlan.schedule, zh) : zh ? '日期继承' : 'Inherit dates'} ·{' '}
                {latestPlan?.priority?.toUpperCase() || (zh ? '优先级继承' : 'Inherit priority')} ·{' '}
                {statusDefinitions.find((status) => status.id === latestPlan?.status)
                  ? formatTaskManagementStatusLabel(
                      statusDefinitions.find((status) => status.id === latestPlan?.status)!,
                      language,
                    )
                  : zh
                    ? '状态继承或历史状态'
                    : 'Inherited or historical status'}
              </small>
              <small>
                {zh ? '最新代码项目' : 'Latest code projects'}：{latestProjects.map(projectName).join(zh ? '、' : ', ') || (zh ? '未拆分' : 'Unsplit')}
              </small>
              {changedTeamFields.map((field) => (
                <small key={field}>
                  {zh ? '最新' : 'Latest'} {textLabel(field)}：{latestFields?.[field] === undefined ? (zh ? '继承' : 'Inherit') : latestFields[field] || (zh ? '明确清空' : 'Explicitly blank')}
                </small>
              ))}
              {latestFields && latestFields.hours !== baseDraft.hours ? (
                <small>
                  {zh ? '最新每日预计工时' : 'Latest estimated hours/day'}：{latestFields.hours || (zh ? '继承' : 'Inherit')}
                </small>
              ) : null}
              <Button size="compact" onClick={rebase}>
                {zh ? '保留已编辑字段并采用最新基准' : 'Keep edited fields and use latest base'}
              </Button>
            </>
          ) : null}
        </div>
      ) : null}
      <section className="local-planning-section" aria-label={zh ? '计划日期与事项状态' : 'Dates and item status'}>
        <h3>{zh ? '计划日期与事项状态' : 'Dates and item status'}</h3>
        {onOpenLocal ? (
          <small>
            {zh
              ? '此事项已导入本机任务，继承优先使用本机任务自身的字段；本机计划覆盖与原单保持独立。'
              : 'This item has been imported. Inheritance uses the local task’s fields first, while local plan overrides remain separate from the original.'}
          </small>
        ) : null}
        {historicalStatus ? (
          <p className="local-planning-warning" role="alert">
            {zh ? '已存的本机状态不在当前任务状态配置中。请选择有效替代状态或恢复继承后保存。' : 'The saved local status is no longer configured. Choose a valid replacement or inherit before saving.'}
          </p>
        ) : null}

        <div className="local-planning-grid">
          <label>
            <span>{zh ? '日期方式' : 'Date mode'}</span>
            <AstraSelect
              size="regular"
              ariaLabel={zh ? '日期方式' : 'Date mode'}
              value={draft.dateMode}
              options={[
                { value: 'inherit', label: zh ? '继承来源 / 本机事项日期' : 'Inherit source / local item dates' },
                { value: 'custom', label: zh ? '自定义计划日期' : 'Custom plan dates' },
                { value: 'none', label: zh ? '本机无计划日期（不继承）' : 'No local plan dates (do not inherit)' },
              ]}
              onChange={(mode) => change({ dateMode: mode as DateMode, ...(mode === 'custom' && !draft.startDate && !draft.endDate && inheritedDates ? inheritedDates : {}) })}
            />
          </label>
          <div className="local-planning-inheritance">
            <small>{zh ? '继承参考日期' : 'Inherited reference dates'}</small>
            <strong>{dateText(inheritedDates, zh)}</strong>
          </div>
          {draft.dateMode === 'custom' ? (
            <>
              <label>
                <span>{zh ? '计划开始' : 'Planned start'}</span>
                <input type="date" min="0001-01-01" max={draft.endDate || '9999-12-31'} required value={draft.startDate} onChange={(event) => change({ startDate: event.target.value })} />
              </label>
              <label>
                <span>{zh ? '计划结束' : 'Planned end'}</span>
                <input type="date" min={draft.startDate || '0001-01-01'} max="9999-12-31" required value={draft.endDate} onChange={(event) => change({ endDate: event.target.value })} />
              </label>
            </>
          ) : null}
          <label>
            <span>{zh ? '本机计划状态' : 'Local plan status'}</span>
            <AstraSelect size="regular" ariaLabel={zh ? '本机计划状态' : 'Local plan status'} value={draft.status} options={statusOptions} onChange={(value) => change({ status: value })} />
            <small>
              {zh ? '继承参考' : 'Inherited reference'}：{inherited(inheritedStatusLabel || source?.status)}
            </small>
          </label>
          <label>
            <span>{zh ? '本机优先级' : 'Local priority'}</span>
            <AstraSelect
              size="regular"
              ariaLabel={zh ? '本机优先级' : 'Local priority'}
              value={draft.priority}
              options={[{ value: '', label: zh ? '继承来源 / 本机事项优先级' : 'Inherit source / local item priority' }, ...priorities.map((value) => ({ value, label: value.toUpperCase() }))]}
              onChange={(value) => change({ priority: value as Draft['priority'] })}
            />
            <small>
              {zh ? '继承参考' : 'Inherited reference'}：{inherited(inheritedPriorityLabel || source?.priority)}
            </small>
          </label>
        </div>
        <small>
          {zh
            ? '这里只改事项总体计划，不移动或平摊个人逐日投入。已有个人安排超出计划时，视图仍覆盖实际安排；无日期也不会清除个人工时。'
            : 'This edits the overall plan only, not daily personal allocations. Views still cover existing personal allocations outside the plan. Choosing no date does not clear personal hours.'}
        </small>
      </section>
      <section className="local-planning-section" aria-label={zh ? '团队排期信息' : 'Team planning details'}>
        <h3>{zh ? '团队排期信息' : 'Team planning details'}</h3>
        <div className="local-planning-grid">
          {textFields
            .filter((field) => (item.kind === 'requirement' ? field !== 'role' : field !== 'release'))
            .map((field) => {
              const value = draft[field];
              const fallback = inheritedTeam?.[field];
              return (
                <div key={field} className={field === 'risk' ? 'local-planning-full-field' : undefined}>
                  <label>
                    <span>{textLabel(field)}</span>
                    {field === 'risk' ? (
                      <textarea rows={2} maxLength={1000} value={value ?? ''} placeholder={fallback || (zh ? '未填写时继承' : 'Inherit when unset')} onChange={(event) => change({ [field]: event.target.value.replace(/[\r\n]/gu, ' ') })} />
                    ) : (
                      <input
                        type={field === 'release' ? 'date' : 'text'}
                        maxLength={120}
                        value={value ?? ''}
                        placeholder={field === 'role' ? fallback || (zh ? '前端、后端、测试…' : 'Frontend, backend, QA…') : fallback}
                        onChange={(event) => change({ [field]: event.target.value })}
                      />
                    )}
                  </label>
                  <div className="local-planning-field-note">
                    <small>{value === undefined ? (zh ? `继承：${inherited(fallback)}` : `Inherit: ${inherited(fallback)}`) : zh ? '本机值（空白也覆盖来源）' : 'Local value (blank overrides source)'}</small>
                    {value !== undefined ? (
                      <Button size="compact" variant="secondary" onClick={() => change({ [field]: undefined })}>
                        {zh ? '恢复继承' : 'Inherit'}
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          {item.kind !== 'requirement' ? (
            <label>
              <span>{zh ? '每日负荷工时（小时）' : 'Estimated workload hours/day'}</span>
              <input type="number" min={0.25} max={24} step="any" value={draft.hours} placeholder={inheritedTeam?.hours !== undefined ? String(inheritedTeam.hours) : undefined} onChange={(event) => change({ hours: event.target.value })} />
              <small>{zh ? '每日预计工时（0.25–24）只用于团队负荷，不会自动填我的排期；留空继承。' : 'Estimated hours per day (0.25–24) affect team workload only; My schedule is not filled automatically. Blank inherits.'}</small>
            </label>
          ) : null}
        </div>
      </section>
      <section className="local-planning-section" aria-label={zh ? '代码项目拆分' : 'Code project assignments'}>
        <h3>{zh ? '代码项目拆分' : 'Code project assignments'}</h3>
        <p>{zh ? '与我的排期共用同一归属。删除有安排的项目必须确认，其他项目的日期和工时保留。' : 'Shared with My schedule. Removing an allocated project requires confirmation; dates and hours for other projects are retained.'}</p>
        <div className="local-planning-projects">
          {[...choices].map(([id, name]) => (
            <label key={id}>
              <input
                type="checkbox"
                checked={selection.includes(id)}
                onChange={(event) => {
                  setSelection((previous) => (event.target.checked ? [...previous, id] : previous.filter((value) => value !== id)));
                  setDestination('');
                  setFeedback('');
                }}
              />
              <span>{name}</span>
              {currentWork.some((work) => work.project === id && hasPlannedWork(work)) ? <small>{zh ? '有个人安排' : 'Allocated'}</small> : null}
            </label>
          ))}
        </div>
        {projectChanged && removed.length ? (
          <p className="local-planning-warning" role="status">
            {zh ? '保存后需确认移除这些项目的个人日期及工时：' : 'Confirm removal of personal dates and hours for: '}
            {removed.map((work) => projectName(work.project)).join(zh ? '、' : ', ')}
          </p>
        ) : null}
        {requiresDestination ? (
          <label>
            <span>{zh ? '未指定项目的已有日期和工时需归入：' : 'Assign existing unassigned dates and hours to:'}</span>
            <AstraSelect
              size="regular"
              ariaLabel={zh ? '已有排期归属' : 'Existing allocation destination'}
              value={destination}
              options={[{ value: '', label: zh ? '请明确选择项目' : 'Choose a project explicitly' }, ...selection.map((value) => ({ value, label: projectName(value) }))]}
              onChange={setDestination}
            />
          </label>
        ) : null}
      </section>
      {onIgnore ? (
        <section className="local-planning-section local-planning-ignore" aria-label={zh ? '本机忽略' : 'Ignore locally'}>
          <div>
            <h3>{zh ? '本机忽略' : 'Ignore locally'}</h3>
            <p>
              {zh
                ? '从计划工作台和排期视图隐藏此事项，保留计划与工时，可在「已忽略」中恢复。不修改禅道。'
                : 'Hide this item in the local plan board and schedules, retain its plan and hours, and restore it from Ignored items. No ZenTao update.'}
            </p>
          </div>
          <Button onClick={() => void ignore()} disabled={itemChanged} busy={ignoring} size="compact">
            {zh ? '本机忽略此事项' : 'Ignore this item locally'}
          </Button>
        </section>
      ) : null}
      {!planning ? (
        <p className="local-planning-warning" role="alert">
          {zh ? '请核对日期范围、每日工时及字段长度。' : 'Check date range, estimated workload and field lengths.'}
        </p>
      ) : null}
      {feedback ? (
        <p role="status" className="local-planning-warning">
          {feedback}
        </p>
      ) : null}
    </FormDialog>
  );
}
