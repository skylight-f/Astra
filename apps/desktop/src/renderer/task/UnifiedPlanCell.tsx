import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../ui/Button.js';
import { PlanSelect, PlanDateField } from './PlanOperationControls.js';
import { WarningCircleIcon } from '@phosphor-icons/react/dist/csr/WarningCircle';
import { InfoIcon } from '@phosphor-icons/react/dist/csr/Info';
import type { UnifiedPlanFieldType, UnifiedPlanValue } from './unifiedPlanModel.js';
import './unifiedPlanCell.css';

export interface UnifiedPlanCellOption {
  id: string;
  label: string;
  disabled?: boolean;
}
export interface UnifiedPlanCellDescription {
  value: UnifiedPlanValue;
  type: UnifiedPlanFieldType;
  editable: boolean;
  /** 仅业务确认可单格清空时赋 true；使用相同 CAS 保存流程。 */
  clearable?: boolean;
  options?: readonly UnifiedPlanCellOption[];
  /** 项目等字段确实支持多个稳定 ID 时由业务明确声明。 */
  multiple?: boolean;
  display?: string;
  revision?: string;
  reason?: string;
}
export interface UnifiedPlanCellEdit {
  rowId: string;
  columnId: string;
  previous: UnifiedPlanValue;
  value: UnifiedPlanValue;
  revision?: string;
}
export type UnifiedPlanCellCommitResult = { ok: true } | { ok: false; message: string };
export interface UnifiedPlanCellDraft {
  rowId: string;
  columnId: string;
  rowLabel: string;
  columnLabel: string;
  description: UnifiedPlanCellDescription;
  value: UnifiedPlanValue;
  rawNumber?: string;
  error?: string;
  pending?: boolean;
}
export function samePlanCellValue(a: UnifiedPlanValue, b: UnifiedPlanValue): boolean {
  return Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((value) => b.includes(value)) : a === b;
}
export function planCellDraftValue(draft: UnifiedPlanCellDraft): { ok: true; value: UnifiedPlanValue } | { ok: false } {
  if (draft.description.type === 'number' && draft.rawNumber !== undefined) {
    if (!draft.rawNumber.trim()) return { ok: true, value: null };
    const value = Number(draft.rawNumber);
    return Number.isFinite(value) ? { ok: true, value } : { ok: false };
  }
  return {
    ok: true,
    value: Array.isArray(draft.value) && draft.value.length === 0 ? null : draft.value === '' ? null : draft.value,
  };
}
export function describePlanCellDisplay(description: UnifiedPlanCellDescription, zh: boolean): string {
  if (description.display !== undefined && description.display !== '') return description.display;
  const value = description.value;
  const label = (id: string) => description.options?.find((option) => option.id === id)?.label ?? id;
  if (Array.isArray(value)) return value.map(label).join('、') || '—';
  if (value === null || value === '') return '—';
  if (typeof value === 'boolean') return value ? (zh ? '是' : 'Yes') : zh ? '否' : 'No';
  if (typeof value === 'string' && ['select', 'person', 'project'].includes(description.type)) return label(value);
  return String(value);
}
/** 仅单格在编辑；浮层不改变表格行高，过滤/滚动后仍有显式保留的草稿。 */
export function UnifiedPlanCellEditor(props: {
  draft: UnifiedPlanCellDraft;
  zh: boolean;
  anchor: HTMLElement | null;
  onChange(patch: Partial<Pick<UnifiedPlanCellDraft, 'value' | 'rawNumber' | 'error'>>): void;
  onCommit(direction?: 'next' | 'previous' | 'down'): void;
  onCancel(): void;
}) {
  const { draft, zh } = props;
  const editor = useRef<HTMLFormElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  const popupOpen = useRef(false);
  const pickerWasOpen = useRef(false);
  const onPopupOpen = (open: boolean) => {
    popupOpen.current = open;
  };
  const [position, setPosition] = useState<CSSProperties>({});
  useLayoutEffect(() => {
    let frame = 0;
    const update = () => {
      const anchor = props.anchor?.isConnected ? props.anchor : null;
      const box = anchor?.getBoundingClientRect();
      const width = Math.max(0, Math.min(340, Math.max(250, box?.width ?? 280), window.innerWidth - 24));
      const height = Math.min(editor.current?.offsetHeight ?? 120, window.innerHeight - 24);
      const left = Math.max(12, Math.min(box?.left ?? 12, window.innerWidth - width - 12));
      const below = box?.top ?? 80;
      const top = Math.max(12, Math.min(below + height > window.innerHeight - 12 ? (box?.bottom ?? below) - height : below, window.innerHeight - height - 12));
      setPosition({ left, top, width, maxHeight: window.innerHeight - 24 });
    };
    const schedule = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    update();
    const observer = new ResizeObserver(schedule);
    if (editor.current) observer.observe(editor.current);
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
    };
  }, [props.anchor]);
  useLayoutEffect(() => {
    popupOpen.current = false;
    const first = [...(editor.current?.querySelectorAll<HTMLElement>('input:not([type=hidden]),[role=combobox],button') ?? [])].find((node) => !node.matches(':disabled,[aria-disabled=true]') && node.checkVisibility());
    first?.focus({ preventScroll: true });
    if (first instanceof HTMLInputElement && first.type === 'text') first.select();
  }, [draft.rowId, draft.columnId]);
  const type = draft.description.type;
  const multiple = type === 'multiselect' || draft.description.multiple;
  const options = draft.description.options ?? [];
  const values = Array.isArray(draft.value) ? draft.value : typeof draft.value === 'string' && draft.value ? [draft.value] : [];
  const controlLabel = `${draft.rowLabel} · ${draft.columnLabel}`;
  const change = (value: UnifiedPlanValue) => props.onChange({ value, error: undefined });
  function keyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.nativeEvent.isComposing || draft.pending || popupOpen.current || picker.current?.contains(event.target as Node) || !editor.current?.contains(event.target as Node)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      props.onCancel();
    }
    // 多选内部 Tab 保留键盘遍历；最后的保存按钮可用 Enter 提交。普通单控件 Tab 提交后移动相邻单格。
    if (event.key === 'Enter' && !multiple && event.target instanceof HTMLInputElement && event.target.type === 'text') {
      event.preventDefault();
      props.onCommit('down');
    }
    if (event.key === 'Tab' && !multiple && event.target instanceof HTMLInputElement && event.target.type === 'text') {
      event.preventDefault();
      props.onCommit(event.shiftKey ? 'previous' : 'next');
    }
  }
  return createPortal(
    <form
      ref={editor}
      className="unified-plan-cell-editor"
      style={position}
      role="dialog"
      aria-label={controlLabel}
      onKeyDown={keyDown}
      // 普通文本 Enter/Tab 由 keyDown 提交；选择器生成的隐式 submit 永远不提交。
      onSubmit={(event) => event.preventDefault()}
    >
      <div className="unified-plan-cell-editor-label">
        <strong>{draft.columnLabel}</strong>
        <small>{draft.rowLabel}</small>
      </div>
      {multiple ? (
        <div className="unified-plan-cell-options" role="group" aria-label={controlLabel}>
          {values
            .filter((id) => !options.some((option) => option.id === id))
            .map((id) => (
              <label key={id}>
                <input type="checkbox" checked disabled={draft.pending} onChange={() => change(values.filter((v) => v !== id))} />
                <span>
                  {zh ? '已保存（不可用）' : 'Saved (unavailable)'} · {id}
                </span>
              </label>
            ))}
          {options.map((option) => (
            <label key={option.id}>
              <input
                type="checkbox"
                checked={values.includes(option.id)}
                disabled={draft.pending || (Boolean(option.disabled) && !values.includes(option.id))}
                onChange={(event) => change(event.target.checked ? [...values, option.id] : values.filter((v) => v !== option.id))}
              />
              <span>{option.label}</span>
            </label>
          ))}
          {!options.length && !values.length ? <small>{zh ? '暂无可选项' : 'No available options'}</small> : null}
        </div>
      ) : type === 'checkbox' || ['select', 'person', 'project', 'date'].includes(type) ? (
        <div
          className="unified-plan-cell-picker"
          ref={picker}
          onKeyDownCapture={() => {
            pickerWasOpen.current = popupOpen.current;
          }}
          onKeyDown={(event) => {
            // Portal 里的按键也会沿 React 树冒泡；下拉自行处理，不让编辑器提交或取消。
            event.stopPropagation();
            if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing && !draft.pending && !pickerWasOpen.current && !popupOpen.current && picker.current?.contains(event.target as Node)) {
              event.preventDefault();
              props.onCancel();
            }
          }}
        >
          {type === 'date' ? (
            <PlanDateField zh={zh} label={controlLabel} value={typeof draft.value === 'string' ? draft.value : ''} onChange={(value) => change(value || null)} disabled={draft.pending} onPopupOpen={onPopupOpen} />
          ) : type === 'checkbox' ? (
            <PlanSelect
              zh={zh}
              label={controlLabel}
              value={draft.value === true ? 'true' : draft.value === false ? 'false' : ''}
              options={[
                { value: '', label: zh ? '未设置' : 'Not set' },
                { value: 'true', label: zh ? '是' : 'Yes' },
                { value: 'false', label: zh ? '否' : 'No' },
              ]}
              onChange={(value) => change(value === '' ? null : value === 'true')}
              disabled={draft.pending}
              onPopupOpen={onPopupOpen}
            />
          ) : (
            <PlanSelect
              zh={zh}
              label={controlLabel}
              value={values[0] ?? ''}
              options={[
                { value: '', label: zh ? '未设置' : 'Not set' },
                ...(values[0] && !options.some((option) => option.id === values[0]) ? [{ value: values[0], label: zh ? '已保存（不可用）' : 'Saved (unavailable)', disabled: true }] : []),
                ...options.map((option) => ({ value: option.id, label: option.label, disabled: option.disabled })),
              ]}
              onChange={(value) => change(value || null)}
              disabled={draft.pending}
              onPopupOpen={onPopupOpen}
            />
          )}
        </div>
      ) : (
        <input
          aria-label={controlLabel}
          disabled={draft.pending}
          type="text"
          className="unified-plan-cell-input"
          inputMode={type === 'number' ? 'decimal' : undefined}
          value={type === 'number' ? (draft.rawNumber ?? (draft.value === null ? '' : String(draft.value))) : typeof draft.value === 'string' ? draft.value : ''}
          onChange={(event) =>
            type === 'number'
              ? props.onChange({
                  rawNumber: event.target.value,
                  error: undefined,
                })
              : change(event.target.value)
          }
        />
      )}
      {draft.description.reason ? (
        <small className="unified-plan-cell-hint">
          <InfoIcon aria-hidden="true" />
          <span>{draft.description.reason}</span>
        </small>
      ) : null}
      {draft.error ? (
        <small role="alert" className="unified-plan-cell-error">
          <WarningCircleIcon aria-hidden="true" />
          <span>{draft.error}</span>
        </small>
      ) : null}
      <div className="unified-plan-cell-editor-actions">
        <Button type="button" size="compact" disabled={draft.pending} onClick={() => props.onCancel()}>
          {zh ? '取消' : 'Cancel'}
        </Button>
        <Button
          type="button"
          variant="primary"
          size="compact"
          busy={draft.pending}
          onClick={() => {
            // 保存是真实按钮动作，支持指针、键盘与辅助技术激活；下拉选项绝不触发它。
            if (!draft.pending) props.onCommit('down');
          }}
        >
          {zh ? '保存' : 'Save'}
        </Button>
      </div>
    </form>,
    document.querySelector<HTMLElement>('.macos-ai-app.astra-shell') ?? document.body,
  );
}
