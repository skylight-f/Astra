import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { DatePicker } from '@skylight-f/tl-design';
import datePickerChineseModule from '@skylight-f/tl-design/es/date-picker/locale/zh_CN.js';
import dayjs from 'dayjs';
import 'dayjs/locale/zh-cn.js';
import { AstraSelect, type AstraSelectOption } from '../AstraSelect.js';
import { FormDialog } from '../ui/FormDialog.js';
import './planOperationControls.css';

const datePickerChinese = datePickerChineseModule.default ?? datePickerChineseModule;
const dateFormat = 'YYYY-MM-DD';
function asDate(value: string | undefined) {
  // 日期字段是本地日历日期，不经过 ISO UTC 转换，也不接受被 JS 自动进位的非法日期。
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const result = dayjs(new Date(value + 'T00:00:00'));
  return result.isValid() && result.format(dateFormat) === value ? result : null;
}
const earliest = dayjs(new Date('0001-01-01T00:00:00'));
const latest = dayjs(new Date('9999-12-31T00:00:00'));

export function PlanSelect({
  zh,
  label,
  value,
  options,
  onChange,
  disabled,
  onPopupOpen,
}: {
  zh: boolean;
  label: string;
  value: string;
  options: readonly AstraSelectOption<string>[];
  onChange(value: string): void;
  disabled?: boolean;
  onPopupOpen?(open: boolean): void;
}) {
  return (
    <AstraSelect
      className="plan-operation-select"
      size="regular"
      ariaLabel={label}
      value={value}
      options={options}
      disabled={disabled}
      onChange={onChange}
      onOpenChange={onPopupOpen}
      searchPlaceholder={zh ? '搜索选项' : 'Search options'}
      emptyLabel={zh ? '没有匹配选项' : 'No matching options'}
    />
  );
}

export function PlanDateField({
  zh,
  label,
  value,
  onChange,
  min,
  max,
  disabled,
  onPopupOpen,
}: {
  zh: boolean;
  label: string;
  value: string;
  onChange(value: string): void;
  min?: string;
  max?: string;
  disabled?: boolean;
  onPopupOpen?(open: boolean): void;
}) {
  return (
    <DatePicker
      className="plan-operation-date"
      classNames={{ popup: { root: 'plan-operation-date-popup' } }}
      aria-label={label}
      format={dateFormat}
      minDate={asDate(min) ?? earliest}
      maxDate={asDate(max) ?? latest}
      value={asDate(value)}
      disabled={disabled}
      locale={zh ? datePickerChinese : undefined}
      placeholder={zh ? '选择日期' : 'Select date'}
      onChange={(date) => onChange(date?.format(dateFormat) ?? '')}
      onOpenChange={onPopupOpen}
      getPopupContainer={(trigger) => trigger.closest<HTMLElement>('.astra-modal-portal-root, .macos-ai-app.astra-shell') ?? trigger.ownerDocument.body}
    />
  );
}

type Confirmation = { title: string; description: string; acceptLabel?: string; danger?: boolean };
/** 统一计划确认交互：等待真正用户决定，不把取消或组件卸载当成已确认。 */
export function usePlanConfirm(zh: boolean): { confirm(input: Confirmation): Promise<boolean>; confirmation: ReactNode } {
  const [request, setRequest] = useState<Confirmation | null>(null);
  const current = useRef<{ resolve(value: boolean): void } | null>(null);
  const alive = useRef(true);
  const confirm = useCallback((input: Confirmation) => {
    if (!alive.current || current.current) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      current.current = { resolve };
      setRequest(input);
    });
  }, []);
  const settle = useCallback((accepted: boolean) => {
    const pending = current.current;
    if (!pending) return;
    current.current = null;
    setRequest(null);
    pending.resolve(accepted);
  }, []);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      current.current?.resolve(false);
      current.current = null;
    };
  }, []);
  const confirmation = request ? (
    <FormDialog
      title={request.title}
      description={request.description}
      className="plan-operation-confirm"
      zh={zh}
      busy={false}
      danger={request.danger}
      submitLabel={request.acceptLabel ?? (zh ? '确认' : 'Confirm')}
      onClose={() => settle(false)}
      onSubmit={(event) => {
        event.preventDefault();
        settle(true);
      }}
    />
  ) : null;
  return { confirm, confirmation };
}
