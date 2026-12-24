import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type MouseEvent } from 'react';
import { taskScheduleDate, type TaskSchedule } from '@astra/shared';
import { PlanContextMenu, type PlanContextMenuItem } from './PlanContextMenu.js';
import { formatPlanRange } from './taskPlanModel.js';
import { ganttDayAt, ganttDragRange, ganttRangeForDays, ganttRangePosition, sameGanttRange, sameGanttSnapshot, type PlanGanttMode, type PlanGanttMutation, type PlanGanttResult, type PlanGanttSnapshot } from './planGanttRange.js';
import type { UnifiedPlanItem } from './UnifiedPlanBoard.js';

type Props = {
  item: UnifiedPlanItem;
  language: 'zh-CN' | 'en-US';
  snapshot: PlanGanttSnapshot | null;
  disabled: boolean;
  start: number;
  count: number;
  dayWidth: number;
  offset: number;
  width: number;
  todayDay: number | null;
  onScroll(delta: number): void;
  onNavigateDate?(date: string): void;
  onCommit?(input: PlanGanttMutation): Promise<PlanGanttResult>;
  canUndo: boolean;
  onUndo(): Promise<boolean>;
};

type Gesture = {
  pointerId: number;
  expected: PlanGanttSnapshot;
  mode: PlanGanttMode;
  anchor: number;
  x: number;
  y: number;
  clientX: number;
  clientY: number;
  moved: boolean;
  range: TaskSchedule | null;
};

/** 甘特行只记录当前用户的手势，不将投影工时当成可写的计划日期。 */
export function PlanGanttTrack(props: Props) {
  const { item, language, snapshot, disabled, start, count, dayWidth, offset, width, todayDay, onNavigateDate } = props;
  const zh = language === 'zh-CN';
  const tr = (a: string, b: string) => (zh ? a : b);
  const track = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const gesture = useRef<Gesture | null>(null);
  const frame = useRef<number | null>(null);
  const lastFrame = useRef(0);
  const pending = useRef(false);
  const alive = useRef(true);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<TaskSchedule | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [keyboardDay, setKeyboardDay] = useState<number | null>(null);
  const [keyboardAnchor, setKeyboardAnchor] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [menu, setMenu] = useState<{ x: number; y: number; day: number | null; expected: PlanGanttSnapshot | null } | null>(null);
  const editable = Boolean(snapshot && props.onCommit && !disabled && !item.busy && !saving);
  const planned = snapshot ? snapshot.range : item.schedule;
  const derived = snapshot && !sameGanttRange(snapshot.range, item.schedule) ? item.schedule : null;

  function viewport() {
    return track.current?.parentElement?.getBoundingClientRect();
  }

  function dayAt(clientX: number, clampToPane = false) {
    const node = track.current,
      bounds = viewport(),
      current = latest.current;
    if (!node || !bounds || bounds.width <= 0) return null;
    if (!clampToPane && (clientX < bounds.left || clientX >= bounds.right)) return null;
    const x = clampToPane ? Math.max(bounds.left + 0.1, Math.min(bounds.right - 0.1, clientX)) : clientX;
    return ganttDayAt(x, node.getBoundingClientRect().left, current.start, current.count, current.dayWidth);
  }

  function visibleDay() {
    const bounds = viewport();
    return bounds ? dayAt(bounds.left + bounds.width / 2, true) : null;
  }

  function isVisibleDay(day: number | null) {
    if (day === null) return false;
    const current = latest.current;
    const left = (day - current.start) * current.dayWidth;
    return left + current.dayWidth > current.offset && left < current.offset + current.width;
  }

  function setGesturePreview(current: Gesture) {
    const day = dayAt(current.clientX, true);
    if (day === null) return;
    const range = ganttDragRange(current.mode, current.expected.range, current.anchor, day);
    current.range = range;
    setPreview(range);
  }

  function stopScrolling() {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    lastFrame.current = 0;
  }

  /** 边缘继续拖动时推进共享时间轴，按绝对日重新计算，不积累像素舍入差。 */
  function autoScroll() {
    if (frame.current !== null) return;
    const tick = (time: number) => {
      frame.current = null;
      const current = gesture.current;
      const bounds = viewport();
      if (!current?.moved || !bounds) return;
      const zone = Math.min(28, bounds.width / 5);
      const left = current.clientX - bounds.left;
      const right = bounds.right - current.clientX;
      const direction = left < zone ? -1 : right < zone ? 1 : 0;
      if (!direction) return;
      if (time - lastFrame.current > 35) {
        lastFrame.current = time;
        latest.current.onScroll(direction * Math.min(15, latest.current.dayWidth / 3));
        // 需要等待有限时间窗更新后再按新坐标计算。
        setGesturePreview(current);
      }
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  }

  function cancelGesture() {
    const current = gesture.current;
    gesture.current = null;
    stopScrolling();
    if (current && track.current?.hasPointerCapture(current.pointerId)) track.current.releasePointerCapture(current.pointerId);
    setPreview(null);
  }

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      stopScrolling();
      gesture.current = null;
    };
  }, []);
  useEffect(() => {
    const current = gesture.current;
    if (current && (disabled || item.busy || !snapshot || !sameGanttSnapshot(current.expected, snapshot))) cancelGesture();
  }, [disabled, item.busy, snapshot]);
  useEffect(() => {
    const current = gesture.current;
    if (current?.moved) setGesturePreview(current);
    else setHover(null);
  }, [start, count, dayWidth, offset]);

  async function mutate(expected: PlanGanttSnapshot, range: TaskSchedule | null) {
    const current = latest.current;
    if (pending.current || !current.onCommit || current.disabled || current.item.busy || !current.snapshot || !sameGanttSnapshot(expected, current.snapshot)) {
      setPreview(null);
      setFeedback(tr('事项或来源已变化，请核对后重试。', 'The item or source changed. Review it before retrying.'));
      return false;
    }
    if (sameGanttRange(expected.range, range)) {
      setPreview(null);
      return true;
    }
    pending.current = true;
    setSaving(true);
    setFeedback('');
    if (range) setPreview(range);
    try {
      const result = await current.onCommit({ rowId: item.id, expected, range });
      if (alive.current && !result.ok) setFeedback(result.message);
      return result.ok;
    } catch {
      if (alive.current) setFeedback(tr('日期未保存，请重试。', 'Dates were not saved. Try again.'));
      return false;
    } finally {
      pending.current = false;
      if (alive.current) {
        setSaving(false);
        setPreview(null);
        setKeyboardAnchor(null);
      }
    }
  }

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!editable || !snapshot || !event.isPrimary || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement;
    const control = target.closest('button');
    const mode = target.closest<HTMLElement>('[data-gantt-edge]')?.dataset.ganttEdge || control?.dataset.ganttMode;
    if (control && !mode) return;
    if (snapshot.range && !mode) return;
    const anchor = dayAt(event.clientX);
    if (anchor === null) return;
    const operation = snapshot.range ? (mode as PlanGanttMode) : 'create';
    if (!['create', 'move', 'start', 'end'].includes(operation)) return;
    event.preventDefault();
    event.stopPropagation();
    track.current?.focus({ preventScroll: true });
    setFeedback('');
    setMenu(null);
    setHover(null);
    setKeyboardAnchor(null);
    setKeyboardDay(anchor);
    const current: Gesture = {
      pointerId: event.pointerId,
      expected: snapshot,
      mode: operation,
      anchor,
      x: event.clientX,
      y: event.clientY,
      clientX: event.clientX,
      clientY: event.clientY,
      moved: false,
      range: ganttDragRange(operation, snapshot.range, anchor, anchor),
    };
    gesture.current = current;
    event.currentTarget.setPointerCapture(event.pointerId);
    if (operation === 'create') setPreview(current.range);
  }

  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const current = gesture.current;
    if (!current) {
      if (editable && !planned && !(event.target as HTMLElement).closest('button')) setHover(dayAt(event.clientX));
      else setHover(null);
      return;
    }
    if (current.pointerId !== event.pointerId) return;
    current.clientX = event.clientX;
    current.clientY = event.clientY;
    if (Math.abs(event.clientX - current.x) >= 4) current.moved = true;
    // 同一行连续拖选；竖向移出超过一行不提交，避免滚动/误划改了排期。
    const bounds = track.current?.getBoundingClientRect();
    if (bounds && (event.clientY < bounds.top - 12 || event.clientY > bounds.bottom + 12)) {
      stopScrolling();
      setPreview(null);
      return;
    }
    if (current.moved || current.mode === 'create') setGesturePreview(current);
    const pane = viewport();
    const zone = Math.min(28, (pane?.width ?? 0) / 5);
    if (current.moved && pane && (event.clientX < pane.left + zone || event.clientX > pane.right - zone)) autoScroll();
    else stopScrolling();
  }

  function pointerUp(event: PointerEvent<HTMLDivElement>) {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    current.clientX = event.clientX;
    current.clientY = event.clientY;
    if (Math.abs(event.clientX - current.x) >= 4) current.moved = true;
    const bounds = track.current?.getBoundingClientRect();
    const pane = viewport();
    const valid = Boolean(bounds && pane && event.clientY >= bounds.top - 12 && event.clientY <= bounds.bottom + 12 && (current.moved || (event.clientX >= pane.left && event.clientX < pane.right)));
    if (valid) setGesturePreview(current);
    gesture.current = null;
    stopScrolling();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (!valid || !current.range) {
      setPreview(null);
      return;
    }
    if (current.mode !== 'create' && !current.moved) {
      setPreview(null);
      item.onOpen(event.currentTarget);
      return;
    }
    if (sameGanttRange(current.expected.range, current.range)) setPreview(null);
    else void mutate(current.expected, current.range);
  }

  function openMenu(event: MouseEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    cancelGesture();
    event.currentTarget.focus({ preventScroll: true });
    setMenu({ x: event.clientX, y: event.clientY, day: dayAt(event.clientX, true), expected: snapshot });
    setFeedback('');
  }

  function revealDay(day: number) {
    const left = (day - start) * dayWidth;
    if (left < offset) props.onScroll(left - offset);
    else if (left + dayWidth > offset + width) props.onScroll(left + dayWidth - offset - width);
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    const fromBar = event.target !== event.currentTarget && (event.target as HTMLElement).closest('.unified-plan-bar');
    if (event.target !== event.currentTarget && !fromBar) return;
    if (event.key === 'Escape') {
      if (!gesture.current && keyboardAnchor === null && !menu) return;
      event.preventDefault();
      cancelGesture();
      setKeyboardAnchor(null);
      setMenu(null);
      return;
    }
    const day = isVisibleDay(keyboardDay) ? keyboardDay : visibleDay();
    if (day === null) return;
    if (keyboardDay !== null && !isVisibleDay(keyboardDay)) {
      setKeyboardDay(day);
      setKeyboardAnchor(null);
      if (event.key === 'Enter' || event.key === ' ') {
        // 滚动/缩放后旧焦点已经不可见：只恢复可见焦点，不误把隐藏日期提交。
        event.preventDefault();
        return;
      }
    }
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault();
      const pane = viewport(),
        row = track.current?.getBoundingClientRect();
      if (pane && row) setMenu({ x: Math.min(pane.right - 4, Math.max(pane.left, row.left + (day - start) * dayWidth)), y: row.bottom, day, expected: snapshot });
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z' && props.canUndo && !event.shiftKey) {
      event.preventDefault();
      void props.onUndo();
      return;
    }
    if (fromBar) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const next = day + (event.key === 'ArrowLeft' ? -1 : 1);
      if (!ganttRangeForDays(next, next)) return;
      if (editable && snapshot && !snapshot.range && event.shiftKey) setKeyboardAnchor(keyboardAnchor ?? day);
      else setKeyboardAnchor(null);
      setKeyboardDay(next);
      revealDay(next);
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (editable && snapshot && !snapshot.range) {
        const range = ganttRangeForDays(keyboardAnchor ?? day, day);
        if (range) void mutate(snapshot, range);
      } else item.onOpen(event.currentTarget);
    }
  }

  function barKeyboard(event: KeyboardEvent<HTMLButtonElement>) {
    if (!editable || !snapshot?.range) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    event.stopPropagation();
    const delta = event.key === 'ArrowLeft' ? -1 : 1;
    const range = ganttDragRange(event.shiftKey ? 'end' : 'move', snapshot.range, 0, delta);
    if (range) void mutate(snapshot, range);
  }

  const keyboardRange = editable && !planned && focused && keyboardDay !== null && isVisibleDay(keyboardDay) ? ganttRangeForDays(keyboardAnchor ?? keyboardDay, keyboardDay) : null;
  const hoverRange = editable && !planned && hover !== null ? ganttRangeForDays(hover, hover) : null;
  const display = preview ?? planned;
  const displayPosition = display ? ganttRangePosition(display, start, dayWidth, offset, width) : null;
  const derivedPosition = derived ? ganttRangePosition(derived, start, dayWidth, offset, width) : null;
  const ghost = !preview && !planned ? (keyboardRange ?? hoverRange) : null;
  const ghostPosition = ghost ? ganttRangePosition(ghost, start, dayWidth, offset, width) : null;
  const rangeText = display ? formatPlanRange(display, language, true) : '';
  const label = [item.code, item.title].filter(Boolean).join(' · ');
  const accessibleHelp = planned
    ? tr('Enter 查看事项；时间条可拖动，右键有清空操作。', 'Enter opens item; drag the bar or right-click for clear.')
    : tr('方向键选日期，Shift 加方向键选区间，Enter 安排日期。', 'Arrow keys select a day, Shift selects a range, Enter schedules.');
  const menuItems: PlanContextMenuItem[] = [];
  if (menu?.expected && editable) {
    if (!menu.expected.range && menu.day !== null) {
      const range = ganttRangeForDays(menu.day, menu.day);
      if (range) menuItems.push({ id: 'staffing-schedule', label: tr('安排这一天', 'Schedule this day') + ' · ' + range.startDate, onSelect: () => mutate(menu.expected!, range) });
    }
    if (menu.expected.range)
      menuItems.push({
        id: 'clear',
        label: menu.expected.storage === 'override' || menu.expected.storage === 'inherited' ? tr('清空本机计划日期', 'Clear local planned dates') : tr('清空计划日期', 'Clear planned dates'),
        onSelect: () => mutate(menu.expected!, null),
      });
  }
  if (props.canUndo) menuItems.push({ id: 'unsort', label: tr('撤销上次排期', 'Undo last schedule edit'), onSelect: props.onUndo });
  if (planned && onNavigateDate) menuItems.push({ id: 'staffing-schedule', label: tr('定位已有排期', 'Locate existing schedule'), onSelect: () => onNavigateDate(planned.startDate) });
  menuItems.push({
    id: 'details',
    label: tr('查看事项详情', 'Open item details'),
    separatorBefore: menuItems.length > 0,
    onSelect: () => {
      if (track.current) item.onOpen(track.current);
    },
  });

  return (
    <div
      ref={track}
      className="unified-plan-time-row unified-plan-timeline-track unified-plan-gantt-track"
      data-gantt-row={item.id}
      data-gantt-editable={editable || undefined}
      data-gantt-empty={!planned || undefined}
      data-gantt-gesture={Boolean(preview) || undefined}
      data-gantt-saving={saving || undefined}
      data-gantt-plan-start={planned?.startDate}
      data-gantt-plan-end={planned?.endDate}
      role="group"
      tabIndex={0}
      aria-label={
        label +
        ' · ' +
        (keyboardDay !== null && ganttRangeForDays(keyboardDay, keyboardDay) ? taskScheduleDate(keyboardDay) + ' · ' : '') +
        (editable ? accessibleHelp : tr('只读排期，Enter 查看事项。', 'Read-only schedule. Enter opens item.'))
      }
      aria-busy={saving || undefined}
      title={editable && !planned && hover !== null ? taskScheduleDate(hover) + ' · ' + tr('点击当天，拖动选择日期范围', 'Click this day or drag a date range') : undefined}
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={pointerUp}
      onPointerCancel={cancelGesture}
      onLostPointerCapture={() => {
        if (gesture.current) cancelGesture();
      }}
      onPointerLeave={() => {
        if (!gesture.current) setHover(null);
      }}
      onContextMenu={openMenu}
      onFocus={(event) => {
        if (event.target !== event.currentTarget) return;
        event.stopPropagation();
        setFocused(true);
        setKeyboardDay((day) => (isVisibleDay(day) ? day : visibleDay()));
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocused(false);
          setKeyboardAnchor(null);
        }
      }}
      onKeyDown={keyDown}
    >
      {todayDay !== null && todayDay >= start && todayDay < start + count ? <i className="unified-plan-today-line" style={{ left: (todayDay - start) * dayWidth }} aria-hidden="true" /> : null}
      {derivedPosition && derived ? (
        <button
          type="button"
          className="unified-plan-derived-bar"
          style={{ left: derivedPosition.left, width: derivedPosition.width }}
          title={tr('包含实际个人投入，编辑计划不改变实际投入。', 'Includes actual work; editing planned dates does not change it.') + ' · ' + formatPlanRange(derived, language, true)}
          aria-label={label + ' · ' + tr('实际投入投影', 'Actual work projection')}
          onClick={(event) => item.onOpen(event.currentTarget)}
        />
      ) : null}
      {ghostPosition && ghost ? <span className="unified-plan-gantt-ghost" aria-hidden="true" style={{ left: ghostPosition.left, width: ghostPosition.width }} data-preview-start={ghost.startDate} data-preview-end={ghost.endDate} /> : null}
      {displayPosition && display ? (
        <button
          type="button"
          className="unified-plan-bar"
          data-kind={item.kind}
          data-complete={item.complete || undefined}
          data-gantt-mode={editable && planned ? 'move' : undefined}
          data-gantt-preview={Boolean(preview) || undefined}
          title={label + ' · ' + rangeText + (editable && planned ? ' · ' + tr('拖动移动，拖两端调整，右键清空。', 'Drag to move, resize at edges, right-click to clear.') : '')}
          aria-label={label + ' · ' + rangeText + (editable && planned ? ' · ' + tr('方向键移动，Shift 加方向键调整结束。', 'Arrow keys move; Shift adjusts end.') : '')}
          disabled={item.busy || saving || Boolean(preview && !planned)}
          tabIndex={preview && !planned ? -1 : 0}
          style={{ left: displayPosition.left, width: displayPosition.width }}
          onKeyDown={barKeyboard}
          onClick={(event) => {
            if (!preview && (!editable || !planned || event.detail === 0)) item.onOpen(event.currentTarget);
          }}
        >
          {editable && planned && displayPosition.startVisible ? <span className="unified-plan-gantt-handle" data-gantt-edge="start" aria-hidden="true" /> : null}
          <span className="unified-plan-gantt-label">{preview ? formatPlanRange(display, language) : item.title}</span>
          {editable && planned && displayPosition.endVisible ? <span className="unified-plan-gantt-handle" data-gantt-edge="end" aria-hidden="true" /> : null}
        </button>
      ) : planned && onNavigateDate ? (
        <button
          type="button"
          className="unified-plan-locate-schedule"
          style={{ left: offset + 8 }}
          title={tr('定位已有排期', 'Locate existing schedule') + ' · ' + formatPlanRange(planned, language, true)}
          onClick={() => onNavigateDate(planned.startDate)}
        >
          {tr('↔ 定位', '↔ Locate')} · {formatPlanRange(planned, language)}
        </button>
      ) : null}
      {feedback ? (
        <span className="unified-plan-gantt-feedback" role="alert" style={{ left: offset + 8 }} title={feedback}>
          {feedback}
        </span>
      ) : null}
      {menu && track.current ? (
        <PlanContextMenu
          x={menu.x}
          y={menu.y}
          anchor={track.current}
          items={menuItems}
          label={item.title + ' · ' + tr('计划日期', 'Planned dates')}
          feedback={feedback || undefined}
          onClose={() => {
            setMenu(null);
            track.current?.focus({ preventScroll: true });
          }}
        />
      ) : null}
    </div>
  );
}
