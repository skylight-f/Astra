import { useRef, useState } from 'react';
import { ArrowDownIcon } from '@phosphor-icons/react/dist/csr/ArrowDown';
import { ArrowUpIcon } from '@phosphor-icons/react/dist/csr/ArrowUp';
import { EyeIcon } from '@phosphor-icons/react/dist/csr/Eye';
import { EyeSlashIcon } from '@phosphor-icons/react/dist/csr/EyeSlash';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { TrashIcon } from '@phosphor-icons/react/dist/csr/Trash';
import { Button } from '../ui/Button.js';
import { FormDialog } from '../ui/FormDialog.js';
import { addPlanField, movePlanColumn, removePlanField, updatePlanColumn, type UnifiedPlanColumn, type UnifiedPlanState } from './unifiedPlanModel.js';
import './unifiedPlanDialogs.css';

type Language = 'zh-CN' | 'en-US';
type FieldType = UnifiedPlanColumn['type'];
type ColumnDraft = { label: string; type: FieldType; options: string; width: string };
const fieldTypes: FieldType[] = ['text', 'number', 'date', 'select', 'checkbox'];
const typeLabels: Record<FieldType, [string, string]> = {
  text: ['文本', 'Text'],
  number: ['数字', 'Number'],
  date: ['日期', 'Date'],
  select: ['单选', 'Single select'],
  checkbox: ['复选框', 'Checkbox'],
};
function columnLabel(column: UnifiedPlanColumn, zh: boolean) {
  return zh ? column.label : column.labelEn || column.label;
}
function editDraft(column?: UnifiedPlanColumn): ColumnDraft {
  return column ? { label: column.label, type: column.type, options: (column.options ?? []).join('\n'), width: String(column.width) } : { label: '', type: 'text', options: '', width: '160' };
}
function values(form: ColumnDraft) {
  return {
    label: form.label.trim(),
    type: form.type,
    width: Number(form.width),
    options:
      form.type === 'select'
        ? form.options
            .split(/\r?\n/u)
            .map((option) => option.trim())
            .filter(Boolean)
        : undefined,
  };
}
function sameState(left: UnifiedPlanState, right: UnifiedPlanState) {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** 列布局和自定义字段共用计划账本，提交成功前只操作弹窗草稿。 */
export function PlanColumnConfigDialog({ language, state, onApply, onClose }: { language: Language; state: UnifiedPlanState; onApply(state: UnifiedPlanState): boolean | Promise<boolean>; onClose(): void }) {
  const zh = language === 'zh-CN';
  const [base, setBase] = useState(state);
  const [draft, setDraft] = useState(state);
  const [selected, setSelected] = useState<string | null>(state.columns[0]?.id ?? null);
  const [creating, setCreating] = useState(false);
  const [field, setField] = useState<ColumnDraft>(() => editDraft(state.columns[0]));
  const [feedback, setFeedback] = useState('');
  const [saving, setSaving] = useState(false);
  const fieldForm = useRef<HTMLDivElement>(null);
  const current = draft.columns.find((column) => column.id === selected);
  const detailDirty = creating ? Boolean(field.label.trim() || field.options.trim() || field.type !== 'text' || field.width !== '160') : Boolean(current && JSON.stringify(editDraft(current)) !== JSON.stringify(field));
  const dirty = detailDirty || !sameState(base, draft);
  const stale = !sameState(base, state);
  const visibleCount = draft.columns.filter((column) => column.visible).length;

  function error(message: string) {
    setFeedback(message);
  }
  function commitDetail(source: UnifiedPlanState): UnifiedPlanState | null {
    if (!detailDirty) return source;
    const normalized = values(field);
    if (!field.width.trim() || !Number.isSafeInteger(normalized.width) || normalized.width < 72 || normalized.width > 640) {
      error(zh ? '请输入 72–640 像素范围内的整数列宽。' : 'Enter an integer column width between 50 and 1200 px.');
      return null;
    }
    if (!current?.builtin && (!normalized.label || (normalized.type === 'select' && (!normalized.options?.length || new Set(normalized.options).size !== normalized.options.length)))) {
      error(zh ? '字段名不可为空；单选字段至少填写一个不重复的选项。' : 'Provide a field name and at least one unique option for a single-select field.');
      return null;
    }
    if (creating) {
      const added = addPlanField(source, normalized);
      if (!added) {
        error(zh ? '无法新增字段，请核对名称、选项、宽度和字段上限。草稿仍保留。' : 'Cannot add a field. Check the name, options, width and field limit. Your draft is retained.');
        return null;
      }
      setSelected(added.column.id);
      setCreating(false);
      setField(editDraft(added.column));
      return added.state;
    }
    if (!current) return null;
    const next = updatePlanColumn(source, current.id, current.builtin ? { width: normalized.width } : normalized);
    if (!next) {
      error(
        zh
          ? '无法应用该字段设置。名称可能重复，或已有字段值不兼容新类型/选项；原值不会被删除，草稿仍保留。'
          : 'Cannot apply this field configuration. The name may be duplicated or existing values may conflict with the new type/options. Existing values and your draft are preserved.',
      );
      return null;
    }
    const changed = next.columns.find((column) => column.id === current.id);
    if (changed) setField(editDraft(changed));
    return next;
  }
  function choose(columnId: string | null) {
    if (saving) return;
    const next = commitDetail(draft);
    if (!next) return;
    setDraft(next);
    setSelected(columnId);
    setCreating(columnId === null);
    setField(editDraft(next.columns.find((column) => column.id === columnId)));
    setFeedback('');
    if (columnId === null) requestAnimationFrame(() => fieldForm.current?.querySelector('input')?.focus());
  }
  function updateColumn(column: UnifiedPlanColumn, patch: { visible?: boolean }) {
    const next = updatePlanColumn(draft, column.id, patch);
    if (next) {
      setDraft(next);
      setFeedback('');
    } else error(zh ? '字段显示设置未生效，请检查是否为锁定字段。' : 'The field visibility could not be changed. Check whether the field is required.');
  }
  function move(column: UnifiedPlanColumn, index: number) {
    const next = movePlanColumn(draft, column.id, index);
    if (next) {
      setDraft(next);
      setFeedback('');
    } else error(zh ? '无法移动此字段。' : 'This field could not be moved.');
  }
  function remove(column: UnifiedPlanColumn) {
    if (column.builtin) return;
    if (
      !window.confirm(
        zh ? `删除“${columnLabel(column, zh)}”字段及其本机已填写的值？此操作仅在保存后生效，不影响任何来源原单。` : `Delete “${columnLabel(column, zh)}” and its local values? This takes effect on Save and does not affect source records.`,
      )
    )
      return;
    const next = removePlanField(draft, column.id);
    if (!next) {
      error(zh ? '字段未删除。' : 'The field was not deleted.');
      return;
    }
    setDraft(next);
    if (selected === column.id) {
      setSelected(next.columns[0]?.id ?? null);
      setField(editDraft(next.columns[0]));
      setCreating(false);
    }
    setFeedback('');
  }
  function close() {
    if (!dirty || window.confirm(zh ? '字段配置尚未保存，确认放弃草稿？' : 'Field settings have unsaved changes. Discard the draft?')) onClose();
  }
  async function submit() {
    if (saving) return;
    if (stale) {
      error(zh ? '计划配置已在其他窗口更新。本次草稿尚未保存，避免覆盖新配置。' : 'The plan configuration changed in another window. Your draft is kept to avoid overwriting the newer state.');
      return;
    }
    const next = commitDetail(draft);
    if (!next) return;
    setDraft(next);
    setSaving(true);
    try {
      if (await onApply(next)) {
        onClose();
        return;
      }
      error(zh ? '未能保存计划字段配置，草稿仍保留。请核对最新计划状态后再保存。' : 'Field settings were not saved. Your draft is retained; review the latest plan state before retrying.');
    } catch {
      error(zh ? '保存失败，字段草稿仍保留。' : 'Save failed. Your field draft is retained.');
    } finally {
      setSaving(false);
    }
  }
  function reload() {
    if (!window.confirm(zh ? '使用最新计划配置并放弃当前字段草稿？' : 'Use the latest plan configuration and discard this field draft?')) return;
    setBase(state);
    setDraft(state);
    setSelected(state.columns[0]?.id ?? null);
    setField(editDraft(state.columns[0]));
    setCreating(false);
    setFeedback('');
  }

  return (
    <FormDialog
      zh={zh}
      title={zh ? '计划字段配置' : 'Plan field settings'}
      description={zh ? '选择表格显示字段和排序，自定义字段可用于所有类型的计划事项。修改仅保存在本机计划。' : 'Choose and order table columns. Custom fields are available to all plan item types. Changes are saved only in the local plan.'}
      className="unified-plan-columns-dialog"
      busy={saving}
      submitLabel={zh ? '保存配置' : 'Save settings'}
      submitDisabled={!dirty || stale}
      onClose={close}
      onSubmit={submit}
    >
      {(feedback || stale) && (
        <div className="unified-plan-dialog-feedback" role="alert">
          <span>{feedback || (zh ? '计划配置已有更新，草稿仍保留，未覆盖任何新数据。' : 'Plan settings changed. Your draft is retained; newer data was not overwritten.')}</span>
          {stale && (
            <Button size="compact" onClick={reload}>
              {zh ? '载入最新配置…' : 'Load latest settings…'}
            </Button>
          )}
        </div>
      )}
      <div className="unified-plan-column-layout">
        <section className="unified-plan-column-list">
          <header>
            <div>
              <strong>{zh ? '表格字段' : 'Table fields'}</strong>
              <small>{zh ? `显示 ${visibleCount} / ${draft.columns.length}` : `${visibleCount} of ${draft.columns.length} visible`}</small>
            </div>
            <Button size="compact" onClick={() => choose(null)}>
              <PlusIcon aria-hidden="true" size={14} />
              {zh ? '新增字段' : 'Add field'}
            </Button>
          </header>
          <div className="unified-plan-column-rows">
            {draft.columns.map((column, index) => {
              const label = columnLabel(column, zh);
              return (
                <div key={column.id} className="unified-plan-column-row" data-selected={!creating && column.id === selected}>
                  <Button
                    unstyled
                    type="button"
                    className="unified-plan-column-visibility"
                    title={column.id === 'title' ? (zh ? '标题必须显示' : 'Title is required') : column.visible ? (zh ? '隐藏字段' : 'Hide field') : zh ? '显示字段' : 'Show field'}
                    disabled={column.id === 'title'}
                    aria-label={`${column.visible ? (zh ? '隐藏' : 'Hide') : zh ? '显示' : 'Show'} ${label}`}
                    aria-pressed={column.visible}
                    onClick={() => updateColumn(column, { visible: !column.visible })}
                  >
                    {column.visible ? <EyeIcon aria-hidden="true" size={17} /> : <EyeSlashIcon aria-hidden="true" size={17} />}
                  </Button>
                  <Button unstyled type="button" className="unified-plan-column-name" aria-pressed={!creating && selected === column.id} onClick={() => choose(column.id)}>
                    <span>{label}</span>
                    <small>{column.builtin ? (zh ? '系统字段' : 'System') : typeLabels[column.type][zh ? 0 : 1]}</small>
                  </Button>
                  <div className="unified-plan-column-row-actions">
                    <Button size="compact" title={zh ? '上移' : 'Move up'} aria-label={`${zh ? '上移' : 'Move up'} ${label}`} disabled={index === 0} onClick={() => move(column, index - 1)}>
                      <ArrowUpIcon aria-hidden="true" size={13} />
                    </Button>
                    <Button size="compact" title={zh ? '下移' : 'Move down'} aria-label={`${zh ? '下移' : 'Move down'} ${label}`} disabled={index === draft.columns.length - 1} onClick={() => move(column, index + 1)}>
                      <ArrowDownIcon aria-hidden="true" size={13} />
                    </Button>
                    {!column.builtin && (
                      <Button size="compact" variant="danger" aria-label={`${zh ? '删除字段' : 'Delete field'} ${label}`} title={zh ? '删除字段' : 'Delete field'} onClick={() => remove(column)}>
                        <TrashIcon aria-hidden="true" size={13} />
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
        <section className="unified-plan-column-detail" ref={fieldForm}>
          <h3>{creating ? (zh ? '新增自定义字段' : 'New custom field') : current ? columnLabel(current, zh) : zh ? '字段设置' : 'Field settings'}</h3>
          {current?.builtin ? (
            <p className="unified-plan-dialog-muted">{zh ? '系统字段支持显示、排序及列宽配置，不改变原始字段含义。' : 'System fields support visibility, order and width without changing their underlying meaning.'}</p>
          ) : null}
          {(creating || current) && (
            <>
              <label>
                <span>{zh ? '字段名称' : 'Field name'}</span>
                <input aria-label={zh ? '字段名称' : 'Field name'} value={field.label} maxLength={120} disabled={!!current?.builtin} onChange={(event) => setField({ ...field, label: event.target.value })} />
              </label>
              <label>
                <span>{zh ? '字段类型' : 'Field type'}</span>
                <select aria-label={zh ? '字段类型' : 'Field type'} value={field.type} disabled={!!current?.builtin} onChange={(event) => setField({ ...field, type: event.target.value as FieldType })}>
                  {fieldTypes.map((type) => (
                    <option key={type} value={type}>
                      {typeLabels[type][zh ? 0 : 1]}
                    </option>
                  ))}
                </select>
              </label>
              {field.type === 'select' && !current?.builtin && (
                <label>
                  <span>{zh ? '可选值（每行一项）' : 'Options (one per line)'}</span>
                  <textarea aria-label={zh ? '可选值' : 'Options'} rows={5} value={field.options} onChange={(event) => setField({ ...field, options: event.target.value })} />
                </label>
              )}
              <label>
                <span>{zh ? '列宽（像素）' : 'Column width (px)'}</span>
                <input type="number" aria-label={zh ? '列宽' : 'Column width'} min={72} max={640} step={1} value={field.width} onChange={(event) => setField({ ...field, width: event.target.value })} />
              </label>
              {detailDirty && (
                <Button
                  onClick={() => {
                    const next = commitDetail(draft);
                    if (next) {
                      setDraft(next);
                      setFeedback('');
                    }
                  }}
                >
                  {creating ? (zh ? '添加到字段列表' : 'Add to fields') : zh ? '应用字段设置' : 'Apply field settings'}
                </Button>
              )}
            </>
          )}
        </section>
      </div>
    </FormDialog>
  );
}
