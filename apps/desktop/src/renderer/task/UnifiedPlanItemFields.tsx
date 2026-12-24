import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { formatTaskManagementStatusLabel, normalizeTaskSchedule, taskScheduleDay, type TaskManagementStatusDefinition } from '@astra/shared';
import { Button } from '../ui/Button.js';
import { FormDialog } from '../ui/FormDialog.js';
import { PlanDateField, PlanSelect, usePlanConfirm } from './PlanOperationControls.js';
import {
  createPlanItem,
  createPlanLink,
  getPlanCellValue,
  getPlanRowMetadata,
  isUnifiedPlanRowKey,
  removePlanItem,
  setPlanCellValue,
  setPlanRowMetadata,
  updatePlanItem,
  verifiedPlanLinkUrl,
  verifyPlanSourceRef,
  type UnifiedPlanColumn,
  type UnifiedPlanItemInput,
  type UnifiedPlanLink,
  type UnifiedPlanPriority,
  type UnifiedPlanReferenceOption,
  type UnifiedPlanRowMetadata,
  type UnifiedPlanSourceRef,
  type UnifiedPlanStandalone,
  type UnifiedPlanState,
  type UnifiedPlanValue,
} from './unifiedPlanModel.js';
import type { PlanKind } from './taskPlanModel.js';
import './unifiedPlanDialogs.css';

type Language = 'zh-CN' | 'en-US';
export type UnifiedPlanSourceOption = { source: UnifiedPlanSourceRef; label: string };
type ItemDraft = { title: string; description: string; kind: PlanKind; status: string; priority: UnifiedPlanPriority; startDate: string; endDate: string; projectId: string };
type MetadataDraft = { owner: string; role: string; hours: string; release: string; risk: string };
type CellDraft = string | string[];
type RowDraft = { item: ItemDraft; metadata: MetadataDraft; values: Record<string, CellDraft>; links: UnifiedPlanLink[]; source: UnifiedPlanSourceRef | null };
const kinds: PlanKind[] = ['requirement', 'task', 'defect'];
const priorities: UnifiedPlanPriority[] = ['p0', 'p1', 'p2', 'p3', 'p4'];
function kindName(kind: PlanKind, zh: boolean) {
  return kind === 'requirement' ? (zh ? '需求' : 'Requirement') : kind === 'defect' ? 'Bug' : zh ? '任务' : 'Task';
}
function columnName(column: UnifiedPlanColumn, zh: boolean) {
  return zh ? column.label : column.labelEn || column.label;
}
function readDraft(state: UnifiedPlanState, rowId: string | undefined, defaultStatus: string): RowDraft {
  const stand = state.items.find((item) => item.id === rowId);
  const metadata = rowId ? getPlanRowMetadata(state, rowId) : undefined;
  return {
    item: {
      title: stand?.title ?? '',
      description: stand?.description ?? '',
      kind: stand?.kind ?? 'task',
      status: stand?.status ?? defaultStatus,
      priority: stand?.priority ?? 'p2',
      startDate: stand?.schedule?.startDate ?? '',
      endDate: stand?.schedule?.endDate ?? '',
      projectId: stand?.projectId ?? '',
    },
    metadata: { owner: metadata?.owner ?? '', role: metadata?.role ?? '', hours: metadata?.hours === undefined ? '' : String(metadata.hours), release: metadata?.release ?? '', risk: metadata?.risk ?? '' },
    values: Object.fromEntries(
      state.columns
        .filter((column) => !column.builtin)
        .map((column) => {
          const value = rowId ? getPlanCellValue(state, rowId, column.id) : null;
          return [column.id, value === null ? '' : Array.isArray(value) ? [...value] : String(value)];
        }),
    ),
    links: metadata?.links?.map((link) => ({ ...link })) ?? [],
    source: stand && metadata?.source ? { ...metadata.source } : null,
  };
}
function parseCell(column: UnifiedPlanColumn, raw: CellDraft, projects: readonly UnifiedPlanReferenceOption[]): UnifiedPlanValue | undefined {
  if (Array.isArray(raw)) {
    if (column.type !== 'multiselect') return undefined;
    if (!raw.length) return null;
    return new Set(raw).size === raw.length && raw.every((option) => column.options?.includes(option)) ? [...raw] : undefined;
  }
  if (!raw.trim()) return null;
  if (column.type === 'project') return projects.some((project) => project.id === raw) ? raw : undefined;
  if (column.type === 'multiselect') return undefined;
  if (column.type === 'text') return raw;
  if (column.type === 'number') {
    const number = Number(raw);
    return Number.isFinite(number) && number >= -1e12 && number <= 1e12 ? number : undefined;
  }
  if (column.type === 'date') return taskScheduleDay(raw) !== null ? raw : undefined;
  if (column.type === 'select' || column.type === 'person') return column.options?.includes(raw) ? raw : undefined;
  return raw === 'true' ? true : raw === 'false' ? false : undefined;
}
function displayAddress(url: string) {
  try {
    const address = new URL(url);
    return address.host + address.pathname;
  } catch {
    return '';
  }
}
function prepareItem(draft: ItemDraft): UnifiedPlanItemInput | null {
  if (!draft.title.trim() || !draft.status) return null;
  const hasDates = Boolean(draft.startDate || draft.endDate);
  const schedule = hasDates ? normalizeTaskSchedule({ startDate: draft.startDate, endDate: draft.endDate }) : null;
  if (hasDates && !schedule) return null;
  return { title: draft.title, description: draft.description, kind: draft.kind, status: draft.status, priority: draft.priority, schedule, projectId: draft.projectId || null };
}
function standaloneMetadata(original: UnifiedPlanRowMetadata, values: MetadataDraft): UnifiedPlanRowMetadata | null {
  const next = { ...original };
  for (const key of ['owner', 'role', 'release', 'risk'] as const) {
    if (values[key].trim()) next[key] = values[key];
    else delete next[key];
  }
  if (values.release && taskScheduleDay(values.release) === null) return null;
  const hours = values.hours.trim() === '' ? undefined : Number(values.hours);
  if (hours !== undefined && (!Number.isFinite(hours) || hours < 0.25 || hours > 24)) return null;
  if (hours === undefined) delete next.hours;
  else next.hours = hours;
  return next;
}

function CustomFieldInput({ column, language, value: raw, projects, onChange }: { column: UnifiedPlanColumn; language: Language; value: CellDraft; projects: readonly UnifiedPlanReferenceOption[]; onChange(value: CellDraft): void }) {
  const zh = language === 'zh-CN';
  const label = columnName(column, zh);
  if (column.type === 'multiselect') {
    const selected = Array.isArray(raw) ? raw : [];
    return (
      <fieldset className="unified-plan-multiselect-field">
        <legend>
          {label}
          {!column.visible ? (zh ? ' · 隐藏列' : ' · Hidden column') : ''}
        </legend>
        <div className="unified-plan-multiselect-options">
          {column.options?.map((option) => (
            <label key={option}>
              <input type="checkbox" checked={selected.includes(option)} onChange={(event) => onChange(event.target.checked ? [...selected, option] : selected.filter((entry) => entry !== option))} />
              <span>{option}</span>
            </label>
          ))}
        </div>
        <Button size="compact" disabled={!selected.length} onClick={() => onChange([])}>
          {zh ? '清空' : 'Clear'}
        </Button>
      </fieldset>
    );
  }
  const value = typeof raw === 'string' ? raw : '';

  if (column.type === 'checkbox') {
    return (
      <div className="unified-plan-checkbox-field">
        <label>
          <input
            type="checkbox"
            ref={(element) => {
              if (element) element.indeterminate = value === '';
            }}
            aria-label={label}
            aria-checked={value === '' ? 'mixed' : value === 'true'}
            checked={value === 'true'}
            onChange={(event) => onChange(event.target.checked ? 'true' : 'false')}
          />
          <span>
            {label}
            <small>
              {value === '' ? (zh ? '未填写' : 'Unset') : value === 'true' ? (zh ? '已勾选' : 'Checked') : zh ? '未勾选' : 'Unchecked'}
              {!column.visible ? (zh ? ' · 隐藏列' : ' · Hidden column') : ''}
            </small>
          </span>
        </label>
        <Button size="compact" disabled={value === ''} onClick={() => onChange('')}>
          {zh ? '清空' : 'Clear'}
        </Button>
      </div>
    );
  }
  return (
    <label>
      <span>
        {label}
        {!column.visible && <small className="unified-plan-dialog-muted">{zh ? ' · 隐藏列' : ' · Hidden column'}</small>}
      </span>
      {column.type === 'project' ? (
        <PlanSelect
          zh={zh}
          label={label}
          value={value}
          onChange={onChange}
          options={[
            { value: '', label: zh ? '不关联项目' : 'No associated project' },
            ...projects.map((project) => ({ value: project.id, label: project.name })),
            ...(value && !projects.some((project) => project.id === value) ? [{ value, label: zh ? '历史项目（已移除）' : 'Historical project (removed)' }] : []),
          ]}
        />
      ) : column.type === 'select' || column.type === 'person' ? (
        <PlanSelect zh={zh} label={label} value={value} onChange={onChange} options={[{ value: '', label: zh ? '未选择' : 'Not selected' }, ...(column.options ?? []).map((option) => ({ value: option, label: option }))]} />
      ) : column.type === 'text' ? (
        <textarea aria-label={label} rows={2} maxLength={2000} value={value} onChange={(event) => onChange(event.target.value)} />
      ) : column.type === 'date' ? (
        <PlanDateField zh={zh} label={label} value={value} onChange={onChange} />
      ) : (
        <input aria-label={label} type="number" min={-1e12} max={1e12} step="any" value={value} onChange={(event) => onChange(event.target.value)} />
      )}
    </label>
  );
}

/** native/禅道编辑仅保存本机自定义值和关联；独立事项使用同一模型保存基础字段。 */
export function UnifiedPlanItemFields({
  language,
  state,
  rowId,
  title,
  statusDefinitions,
  projects,
  sourceOptions = [],
  sourceChanged = false,
  onApply,
  onClose,
  onOpenLink,
}: {
  language: Language;
  state: UnifiedPlanState;
  rowId?: string;
  title?: string;
  statusDefinitions: readonly TaskManagementStatusDefinition[];
  projects: readonly { id: string; name: string }[];
  sourceOptions?: readonly UnifiedPlanSourceOption[];
  sourceChanged?: boolean;
  onApply(state: UnifiedPlanState): boolean | Promise<boolean>;
  onClose(): void;
  onOpenLink?: (url: string) => boolean | void | Promise<boolean | void>;
}) {
  const zh = language === 'zh-CN';
  const defaultStatus = statusDefinitions[0]?.id ?? 'todo';
  const [base, setBase] = useState(state);
  const [baseId] = useState(rowId);
  const [draft, setDraft] = useState(() => readDraft(state, rowId, defaultStatus));
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const [working, setWorking] = useState(false);
  const locked = useRef(false);
  const alive = useRef(true);
  const latest = useRef({ state, rowId, sourceChanged });
  latest.current = { state, rowId, sourceChanged };
  const { confirm, confirmation } = usePlanConfirm(zh);
  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  async function exclusive(action: () => void | Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setWorking(true);
    try {
      await action();
    } finally {
      locked.current = false;
      if (alive.current) setWorking(false);
    }
  }
  function validContinuation() {
    return alive.current && latest.current.rowId === baseId && !latest.current.sourceChanged && JSON.stringify(latest.current.state) === JSON.stringify(base);
  }
  const [pendingLabel, setPendingLabel] = useState('');
  const [pendingUrl, setPendingUrl] = useState('');
  const standalone = !baseId || baseId.startsWith('plan:');
  const existing = base.items.find((item) => item.id === baseId);
  const rowMissing = Boolean(baseId && (!isUnifiedPlanRowKey(baseId) || (standalone && !existing)));
  const stale = rowId !== baseId || sourceChanged || JSON.stringify(base) !== JSON.stringify(state) || rowMissing;
  const originalDraft = readDraft(base, baseId, defaultStatus);
  const dirty = JSON.stringify(draft) !== JSON.stringify(originalDraft) || Boolean(pendingLabel.trim() || pendingUrl.trim());
  const columns = base.columns.filter((column) => !column.builtin);
  const sources = useMemo(() => {
    const result = new Map<string, UnifiedPlanSourceOption>();
    for (const option of sourceOptions) {
      const source = verifyPlanSourceRef(option.source);
      if (source && !result.has(source.scopedKey)) result.set(source.scopedKey, { source, label: option.label });
    }
    return result;
  }, [sourceOptions]);
  const selectedSource = draft.source ? sources.get(draft.source.scopedKey) : undefined;
  const sourceValid = !!selectedSource && selectedSource.source.sourceUrl === draft.source?.sourceUrl;
  const historicalStatus = !statusDefinitions.some((status) => status.id === draft.item.status);
  const historicalProject = Boolean(draft.item.projectId && !projects.some((project) => project.id === draft.item.projectId));
  function patchItem(patch: Partial<ItemDraft>) {
    setDraft((current) => ({ ...current, item: { ...current.item, ...patch } }));
  }
  function patchMetadata(patch: Partial<MetadataDraft>) {
    setDraft((current) => ({ ...current, metadata: { ...current.metadata, ...patch } }));
  }
  function patchValue(column: UnifiedPlanColumn, value: CellDraft) {
    setDraft((current) => ({ ...current, values: { ...current.values, [column.id]: value } }));
  }
  function addPending(links: UnifiedPlanLink[]) {
    if (!pendingLabel.trim() && !pendingUrl.trim()) return links;
    const link = createPlanLink(pendingLabel, pendingUrl);
    if (!link || links.length >= 30) {
      setFeedback(zh ? '关联名称和完整 HTTPS 地址必须有效，最多可保存 30 个链接。不会主动访问地址。' : 'Enter a valid link name and HTTPS address. Up to 30 links are supported. Addresses are not fetched automatically.');
      return null;
    }
    setPendingLabel('');
    setPendingUrl('');
    setFeedback('');
    return [...links, link];
  }
  function addLink() {
    const next = addPending(draft.links);
    if (next) setDraft((current) => ({ ...current, links: next }));
  }
  async function removeLink(link: UnifiedPlanLink) {
    if (
      !(await confirm({
        title: zh ? '清除第三方关联' : 'Remove external reference',
        description: zh ? `清除“${link.label}”关联？仅删本机引用，保存后生效。` : `Remove the “${link.label}” link? Only the local reference will be removed when saved.`,
        acceptLabel: zh ? '清除关联' : 'Remove reference',
        danger: true,
      })) ||
      !validContinuation()
    )
      return;
    setDraft((current) => ({ ...current, links: current.links.filter((entry) => entry.id !== link.id) }));
  }
  async function chooseSource(key: string) {
    const option = sources.get(key);
    if (
      !key &&
      draft.source &&
      !(await confirm({
        title: zh ? '清除禅道关联' : 'Remove ZenTao reference',
        description: zh ? '清除与此禅道原单的本机关联？不会修改禅道，保存后生效。' : 'Clear the local reference to this ZenTao item? The source is not modified; this takes effect on Save.',
        acceptLabel: zh ? '清除关联' : 'Remove reference',
        danger: true,
      }))
    )
      return;
    if (!validContinuation() || (key && !option)) return;
    setDraft((current) => ({ ...current, source: option?.source ?? null }));
  }
  async function openLink(url: string, source = false) {
    if (!onOpenLink || sourceChanged || (source ? !sourceValid : !verifiedPlanLinkUrl(url))) {
      setFeedback(zh ? '当前无法安全打开此关联。请确认来源账号或有效 HTTPS 地址。' : 'This link cannot be opened safely. Verify the source account or HTTPS address.');
      return;
    }
    try {
      if ((await onOpenLink(url)) === false) setFeedback(zh ? '未能打开关联，请重试。' : 'The link could not be opened. Try again.');
    } catch {
      setFeedback(zh ? '未能打开关联，请重试。' : 'The link could not be opened. Try again.');
    }
  }
  async function close() {
    if (
      (!dirty ||
        (await confirm({
          title: zh ? '放弃计划事项？' : 'Discard plan item?',
          description: zh ? '计划事项草稿尚未保存，确认放弃？' : 'This plan item has unsaved changes. Discard the draft?',
          acceptLabel: zh ? '放弃草稿' : 'Discard draft',
          danger: true,
        }))) &&
      alive.current
    )
      onClose();
  }
  async function reload() {
    if (
      sourceChanged ||
      rowId !== baseId ||
      !(await confirm({
        title: zh ? '载入最新计划数据？' : 'Load latest plan data?',
        description: zh ? '载入最新计划数据并放弃当前草稿？' : 'Load the latest plan data and discard this draft?',
        acceptLabel: zh ? '载入最新数据' : 'Load latest data',
      }))
    )
      return;
    if (!alive.current || latest.current.sourceChanged || latest.current.rowId !== baseId) return;
    setBase(latest.current.state);
    setDraft(readDraft(latest.current.state, baseId, defaultStatus));
    setPendingLabel('');
    setPendingUrl('');
    setFeedback('');
  }
  async function save(next: UnifiedPlanState) {
    if (!validContinuation()) {
      if (alive.current) setFeedback(zh ? '计划数据或来源已更新，草稿仍保留。' : 'Plan or source changed. Your draft is retained.');
      return;
    }
    setBusy(true);
    try {
      const saved = await onApply(next);
      if (!alive.current) return;
      if (saved) {
        onClose();
        return;
      }
      setFeedback(zh ? '计划数据未保存，草稿仍保留；未覆盖其他窗口的数据。' : 'The plan was not saved. Your draft is retained; newer window data was not overwritten.');
    } catch {
      if (alive.current) setFeedback(zh ? '保存失败，草稿仍保留。' : 'Save failed. Your draft is retained.');
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  async function submit() {
    if (busy || stale) return;
    let next = base;
    let key = baseId;
    if (standalone) {
      const item = prepareItem(draft.item);
      if (!item) {
        setFeedback(zh ? '请填写事项标题，并设置有效的起止日期（也可全部留空）。' : 'Provide a title and valid start/end dates, or leave both dates empty.');
        return;
      }
      if (key) {
        const updated = updatePlanItem(next, key, item);
        if (!updated) {
          setFeedback(zh ? '独立计划事项字段校验失败。' : 'Standalone plan fields could not be validated.');
          return;
        }
        next = updated;
      } else {
        const created = createPlanItem(next, item);
        if (!created) {
          setFeedback(zh ? '无法创建计划事项，请核对必填项或事项上限。' : 'Cannot create the plan item. Check the required fields or item limit.');
          return;
        }
        next = created.state;
        key = created.item.id;
      }
    }
    if (!key || !isUnifiedPlanRowKey(key)) return;
    for (const column of columns) {
      const raw = draft.values[column.id] ?? '';
      if (JSON.stringify(raw) === JSON.stringify(originalDraft.values[column.id] ?? '')) continue;
      const value = parseCell(column, raw, projects);
      const result = value === undefined ? null : setPlanCellValue(next, key, column.id, value);
      if (!result) {
        setFeedback(zh ? `“${columnName(column, zh)}”字段值无效，草稿仍保留。` : `Invalid value for “${columnName(column, zh)}”. Your draft is retained.`);
        return;
      }
      next = result;
    }
    let metadata = { ...getPlanRowMetadata(next, key) };
    if (standalone) {
      const parsed = standaloneMetadata(metadata, draft.metadata);
      if (!parsed) {
        setFeedback(zh ? '发布日期或每日工作量无效（0.25–24 小时）。' : 'Invalid release date or daily workload (0.25–24 hours).');
        return;
      }
      metadata = parsed;
      if (draft.source) {
        const previous = originalDraft.source;
        const unchanged = previous && previous.scopedKey === draft.source.scopedKey && previous.sourceUrl === draft.source.sourceUrl;
        if (!unchanged && !sourceValid) {
          setFeedback(zh ? '所选禅道来源已不可验证，请重新选择；不会修改源事项。' : 'The selected source is no longer verified. Choose again; no source item will be changed.');
          return;
        }
        metadata.source = draft.source;
      } else delete metadata.source;
    }
    const finalLinks = addPending(draft.links);
    if (!finalLinks) return;
    if (finalLinks !== draft.links) setDraft((current) => ({ ...current, links: finalLinks }));
    if (finalLinks.length) metadata.links = finalLinks;
    else delete metadata.links;
    const committed = setPlanRowMetadata(next, key, metadata);
    if (!committed) {
      setFeedback(zh ? '字段及关联未通过校验，草稿仍保留。' : 'Fields and references failed validation. Your draft is retained.');
      return;
    }
    await save(committed);
  }
  async function removeStandalone(item: UnifiedPlanStandalone) {
    if (
      stale ||
      !(await confirm({
        title: zh ? '删除独立事项' : 'Delete standalone item',
        description: zh ? `删除本机计划事项“${item.title}”及其自定义值和关联？不会删除任何来源原单。` : `Delete local plan item “${item.title}” and its custom values/references? No source record is deleted.`,
        acceptLabel: zh ? '删除独立事项' : 'Delete standalone item',
        danger: true,
      })) ||
      !validContinuation()
    )
      return;
    const next = removePlanItem(base, item.id);
    if (next) await save(next);
    else setFeedback(zh ? '事项未删除。' : 'The item was not deleted.');
  }

  return (
    <>
      <FormDialog
        zh={zh}
        title={standalone ? (!baseId ? (zh ? '新建独立计划事项' : 'New standalone plan item') : zh ? '编辑独立计划事项' : 'Edit standalone plan item') : zh ? '自定义字段与关联' : 'Custom fields and references'}
        className="unified-plan-item-fields-dialog"
        description={
          standalone
            ? zh
              ? '独立事项无需关联代码项目或第三方任务，全部修改只保存在本机计划。'
              : 'Standalone items do not require a code project or source task. All changes are saved only in the local plan.'
            : zh
              ? '仅补充本机计划字段和关联，不修改本机任务或禅道原单。'
              : 'Add local plan fields and references only. Native tasks and original ZenTao items are not modified.'
        }
        busy={busy || working}
        submitLabel={zh ? '保存事项' : 'Save item'}
        submitDisabled={stale || (!dirty && !!baseId)}
        onClose={() => void exclusive(close)}
        onSubmit={() => exclusive(submit)}
      >
        {!!title && !standalone && <strong className="unified-plan-item-title">{title}</strong>}
        {(feedback || stale) && (
          <div className="unified-plan-dialog-feedback" role="alert">
            <span>{feedback || (zh ? '计划数据或来源已更改，草稿仍保留。' : 'The plan or source changed. Your draft is retained.')}</span>
            {stale && !sourceChanged && rowId === baseId && (
              <Button size="compact" onClick={() => void exclusive(reload)}>
                {zh ? '载入最新数据…' : 'Load latest data…'}
              </Button>
            )}
          </div>
        )}
        {standalone && (
          <>
            <section className="unified-plan-item-section">
              <h3>{zh ? '基本信息' : 'Basic details'}</h3>
              <label>
                <span>{zh ? '事项标题' : 'Item title'}</span>
                <input aria-label={zh ? '事项标题' : 'Item title'} value={draft.item.title} maxLength={240} required onChange={(event) => patchItem({ title: event.target.value })} />
              </label>
              <label>
                <span>{zh ? '说明' : 'Description'}</span>
                <textarea aria-label={zh ? '说明' : 'Description'} rows={3} value={draft.item.description} maxLength={12000} onChange={(event) => patchItem({ description: event.target.value })} />
              </label>
              <div className="unified-plan-item-grid">
                <label>
                  <span>{zh ? '事项类型' : 'Type'}</span>
                  <PlanSelect zh={zh} label={zh ? '事项类型' : 'Type'} value={draft.item.kind} onChange={(value) => patchItem({ kind: value as PlanKind })} options={kinds.map((kind) => ({ value: kind, label: kindName(kind, zh) }))} />
                </label>
                <label>
                  <span>{zh ? '状态' : 'Status'}</span>
                  <PlanSelect
                    zh={zh}
                    label={zh ? '状态' : 'Status'}
                    value={draft.item.status}
                    onChange={(value) => patchItem({ status: value })}
                    options={[
                      ...statusDefinitions.map((status) => ({ value: status.id, label: formatTaskManagementStatusLabel(status, language) })),
                      ...(historicalStatus ? [{ value: draft.item.status, label: zh ? '历史状态' : 'Historical status' }] : []),
                    ]}
                  />
                </label>
                <label>
                  <span>{zh ? '优先级' : 'Priority'}</span>
                  <PlanSelect
                    zh={zh}
                    label={zh ? '优先级' : 'Priority'}
                    value={draft.item.priority}
                    onChange={(value) => patchItem({ priority: value as UnifiedPlanPriority })}
                    options={priorities.map((priority) => ({ value: priority, label: priority.toUpperCase() }))}
                  />
                </label>
                <label>
                  <span>{zh ? '项目（可选）' : 'Project (optional)'}</span>
                  <PlanSelect
                    zh={zh}
                    label={zh ? '项目' : 'Project'}
                    value={draft.item.projectId}
                    onChange={(value) => patchItem({ projectId: value })}
                    options={[
                      { value: '', label: zh ? '不关联项目' : 'No associated project' },
                      ...projects.map((project) => ({ value: project.id, label: project.name })),
                      ...(historicalProject ? [{ value: draft.item.projectId, label: zh ? '历史项目（已移除）' : 'Historical project (removed)' }] : []),
                    ]}
                  />
                </label>
                <label>
                  <span>{zh ? '开始日期' : 'Start date'}</span>
                  <PlanDateField zh={zh} label={zh ? '开始日期' : 'Start date'} value={draft.item.startDate} onChange={(value) => patchItem({ startDate: value })} />
                </label>
                <label>
                  <span>{zh ? '结束日期' : 'End date'}</span>
                  <PlanDateField zh={zh} label={zh ? '结束日期' : 'End date'} value={draft.item.endDate} onChange={(value) => patchItem({ endDate: value })} />
                </label>
              </div>
            </section>
            <section className="unified-plan-item-section">
              <h3>{zh ? '排期信息' : 'Planning information'}</h3>
              <div className="unified-plan-item-grid">
                <label>
                  <span>{zh ? '负责人' : 'Owner'}</span>
                  <input aria-label={zh ? '负责人' : 'Owner'} maxLength={120} value={draft.metadata.owner} onChange={(event) => patchMetadata({ owner: event.target.value })} />
                </label>
                <label>
                  <span>{zh ? '角色' : 'Role'}</span>
                  <input aria-label={zh ? '角色' : 'Role'} maxLength={120} value={draft.metadata.role} onChange={(event) => patchMetadata({ role: event.target.value })} />
                </label>
                <label>
                  <span>{zh ? '日负荷（小时）' : 'Daily workload (hours)'}</span>
                  <input type="number" aria-label={zh ? '日负荷（小时）' : 'Daily workload (hours)'} min={0.25} max={24} step="any" value={draft.metadata.hours} onChange={(event) => patchMetadata({ hours: event.target.value })} />
                </label>
                <label>
                  <span>{zh ? '发布日期' : 'Release date'}</span>
                  <PlanDateField zh={zh} label={zh ? '发布日期' : 'Release date'} value={draft.metadata.release} onChange={(value) => patchMetadata({ release: value })} />
                </label>
              </div>
              <label>
                <span>{zh ? '风险' : 'Risk'}</span>
                <textarea aria-label={zh ? '风险' : 'Risk'} maxLength={1000} rows={2} value={draft.metadata.risk} onChange={(event) => patchMetadata({ risk: event.target.value })} />
              </label>
            </section>
          </>
        )}
        <section className="unified-plan-item-section">
          <h3>{zh ? '自定义字段' : 'Custom fields'}</h3>
          {columns.length ? (
            <div className="unified-plan-item-grid">
              {columns.map((column) => (
                <CustomFieldInput key={column.id} column={column} language={language} projects={projects} value={draft.values[column.id] ?? ''} onChange={(value) => patchValue(column, value)} />
              ))}
            </div>
          ) : (
            <p className="unified-plan-dialog-muted">{zh ? '尚未配置自定义字段，可在计划字段配置中新建。' : 'No custom fields yet. Create them in Plan field settings.'}</p>
          )}
        </section>
        <section className="unified-plan-item-section">
          <h3>{zh ? '第三方关联' : 'External references'}</h3>
          {standalone && (
            <div className="unified-plan-source-reference">
              <label>
                <span>{zh ? '关联禅道事项（可选）' : 'Link a ZenTao item (optional)'}</span>
                <PlanSelect
                  zh={zh}
                  label={zh ? '关联禅道事项' : 'Link a ZenTao item'}
                  value={draft.source?.scopedKey ?? ''}
                  onChange={(value) => void exclusive(() => chooseSource(value))}
                  options={[
                    { value: '', label: zh ? '不关联禅道事项' : 'No linked ZenTao item' },
                    ...[...sources.values()].map(({ source, label }) => ({ value: source.scopedKey, label })),
                    ...(draft.source && !sources.has(draft.source.scopedKey) ? [{ value: draft.source.scopedKey, label: zh ? '历史关联（当前未验证）' : 'Historical reference (not verified)' }] : []),
                  ]}
                />
              </label>
              {draft.source && (
                <Button size="compact" disabled={!onOpenLink || !sourceValid || sourceChanged} onClick={() => void openLink(draft.source!.sourceUrl, true)}>
                  {zh ? '打开禅道原单' : 'Open original in ZenTao'}
                </Button>
              )}
            </div>
          )}
          <p className="unified-plan-dialog-muted">
            {zh ? '普通第三方链接仅支持 HTTPS。不会自动访问或抓取内容；打开与清除均由你决定。' : 'General third-party links require HTTPS. Nothing is fetched automatically; you decide when to open or remove them.'}
          </p>
          {draft.links.map((link) => (
            <div className="unified-plan-link-row" key={link.id}>
              <div>
                <strong>{link.label}</strong>
                <small>{displayAddress(link.url)}</small>
              </div>
              <div>
                <Button size="compact" disabled={!onOpenLink || sourceChanged} onClick={() => void openLink(link.url)}>
                  {zh ? '打开' : 'Open'}
                </Button>
                <Button size="compact" variant="danger" onClick={() => void exclusive(() => removeLink(link))}>
                  {zh ? '清除' : 'Remove'}
                </Button>
              </div>
            </div>
          ))}
          <div className="unified-plan-link-inputs">
            <label>
              <span>{zh ? '关联名称' : 'Reference name'}</span>
              <input aria-label={zh ? '关联名称' : 'Reference name'} value={pendingLabel} maxLength={120} onChange={(event) => setPendingLabel(event.target.value)} />
            </label>
            <label>
              <span>{zh ? 'HTTPS 地址' : 'HTTPS URL'}</span>
              <input aria-label={zh ? 'HTTPS 地址' : 'HTTPS URL'} value={pendingUrl} maxLength={4096} placeholder="https://…" onChange={(event) => setPendingUrl(event.target.value)} />
            </label>
            <Button onClick={addLink}>{zh ? '添加关联' : 'Add reference'}</Button>
          </div>
        </section>
        {existing && (
          <Button variant="danger" size="compact" className="unified-plan-delete-item" disabled={stale} onClick={() => void exclusive(() => removeStandalone(existing))}>
            {zh ? '删除独立事项…' : 'Delete standalone item…'}
          </Button>
        )}
      </FormDialog>
      {confirmation}
    </>
  );
}
