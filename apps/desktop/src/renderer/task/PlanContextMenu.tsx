import { PencilSimpleIcon } from '@phosphor-icons/react/dist/csr/PencilSimple';
import { CopyIcon } from '@phosphor-icons/react/dist/csr/Copy';
import { ClipboardIcon } from '@phosphor-icons/react/dist/csr/Clipboard';
import { EraserIcon } from '@phosphor-icons/react/dist/csr/Eraser';
import { ArrowSquareOutIcon } from '@phosphor-icons/react/dist/csr/ArrowSquareOut';
import { CaretUpDownIcon } from '@phosphor-icons/react/dist/csr/CaretUpDown';
import { UsersIcon } from '@phosphor-icons/react/dist/csr/Users';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { TrashIcon } from '@phosphor-icons/react/dist/csr/Trash';
import { SortAscendingIcon } from '@phosphor-icons/react/dist/csr/SortAscending';
import { SortDescendingIcon } from '@phosphor-icons/react/dist/csr/SortDescending';
import { ArrowUUpLeftIcon } from '@phosphor-icons/react/dist/csr/ArrowUUpLeft';
import { SlidersHorizontalIcon } from '@phosphor-icons/react/dist/csr/SlidersHorizontal';
import { EyeSlashIcon } from '@phosphor-icons/react/dist/csr/EyeSlash';
import { ArrowsInLineVerticalIcon } from '@phosphor-icons/react/dist/csr/ArrowsInLineVertical';
import { CalendarCheckIcon } from '@phosphor-icons/react/dist/csr/CalendarCheck';
import { CalendarXIcon } from '@phosphor-icons/react/dist/csr/CalendarX';
import { CalendarBlankIcon } from '@phosphor-icons/react/dist/csr/CalendarBlank';
import { DotsThreeIcon } from '@phosphor-icons/react/dist/csr/DotsThree';
import { InfoIcon } from '@phosphor-icons/react/dist/csr/Info';
import { WarningCircleIcon } from '@phosphor-icons/react/dist/csr/WarningCircle';
import { Fragment, useLayoutEffect, useRef, useState, useId } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../ui/Button.js';
import { MenuSurface } from '../ui/MenuSurface.js';
import './planContextMenu.css';

const actionIcons = {
  edit: PencilSimpleIcon,
  copy: CopyIcon,
  paste: ClipboardIcon,
  clear: EraserIcon,
  details: ArrowSquareOutIcon,
  toggle: CaretUpDownIcon,
  group: UsersIcon,
  'new-item': PlusIcon,
  delete: TrashIcon,
  asc: SortAscendingIcon,
  desc: SortDescendingIcon,
  unsort: ArrowUUpLeftIcon,
  config: SlidersHorizontalIcon,
  'new-field': PlusIcon,
  hide: EyeSlashIcon,
  'merge-field': ArrowsInLineVerticalIcon,
  'staffing-schedule': CalendarBlankIcon,
  'staffing-copy': CopyIcon,
  'staffing-paste': ClipboardIcon,
  'staffing-previous': CalendarCheckIcon,
  'staffing-clear': CalendarXIcon,
} as const;
export interface PlanContextMenuItem {
  id: string;
  label: string;
  onSelect(): void | boolean | Promise<void | boolean>;
  disabled?: boolean;
  reason?: string;
  danger?: boolean;
  separatorBefore?: boolean;
  shortcut?: string;
}
/** 表格、行、日期格复用原生风格菜单和同一键盘与关闭机制。 */
export function PlanContextMenu({ x, y, anchor, items, label, onClose, feedback }: { x: number; y: number; anchor?: HTMLElement | null; items: readonly PlanContextMenuItem[]; label: string; feedback?: string; onClose(): void }) {
  const alive = useRef(true),
    pending = useRef(false),
    id = useId();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  async function invoke(item: PlanContextMenuItem) {
    if (item.disabled || pending.current) return;
    pending.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const result = await item.onSelect();
      if (alive.current && result !== false) onClose();
      else if (alive.current) setFailed(true);
    } catch {
      if (alive.current) setFailed(true);
    } finally {
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const reasons = [...new Set(items.flatMap((item) => (item.disabled && item.reason ? [item.reason] : [])))];
  if (anchor && !anchor.isConnected) return null;
  return createPortal(
    <MenuSurface onClose={onClose} style={{ left: x, top: y }} className="astra-context-menu plan-context-menu" aria-label={label}>
      <div className="plan-context-heading" aria-hidden="true">
        {label}
      </div>
      {items.map((item) => {
        const Icon = actionIcons[item.id as keyof typeof actionIcons] ?? DotsThreeIcon;
        return (
          <Fragment key={item.id}>
            {item.separatorBefore ? <hr /> : null}
            <Button
              unstyled
              role="menuitem"
              type="button"
              disabled={item.disabled || busy}
              data-danger={item.danger || undefined}
              title={item.disabled ? item.reason : undefined}
              aria-describedby={item.disabled && item.reason ? `${id}-reason-${reasons.indexOf(item.reason)}` : undefined}
              onClick={() => void invoke(item)}
            >
              <Icon aria-hidden="true" />
              <span>{item.label}</span>
              {item.shortcut ? <kbd>{item.shortcut}</kbd> : null}
            </Button>
          </Fragment>
        );
      })}
      {reasons.length ? (
        <div className="plan-context-reasons">
          <InfoIcon aria-hidden="true" />
          <div>
            {reasons.map((reason, index) => (
              <small key={reason} id={`${id}-reason-${index}`} className="plan-context-reason">
                {reason}
              </small>
            ))}
          </div>
        </div>
      ) : null}
      {feedback || failed ? (
        <small role="alert" className="plan-context-error">
          <WarningCircleIcon aria-hidden="true" /> <span>{feedback || (label.includes('计划') || label.includes('排期') ? '操作未完成，请核对。' : 'Action not completed. Please review.')}</span>
        </small>
      ) : null}
    </MenuSurface>,
    document.querySelector<HTMLElement>('.macos-ai-app.astra-shell') ?? document.body,
  );
}
