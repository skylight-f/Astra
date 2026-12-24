import { normalizeTaskSchedule, taskScheduleDate, taskScheduleDay, type TaskSchedule } from '@astra/shared';

export type PlanGanttSnapshot = {
  /** 保留具体事项/账号身份，绝不因投影相同而跨源操作。 */
  identity: string;
  revision: string;
  range: TaskSchedule | null;
  storage: 'task' | 'standalone' | 'override' | 'inherited';
};
export type PlanGanttMutation = { rowId: string; expected: PlanGanttSnapshot; range: TaskSchedule | null; inherit?: boolean };
export type PlanGanttResult = { ok: true; after: PlanGanttSnapshot } | { ok: false; message: string };
export type PlanGanttUndo = { rowId: string; before: PlanGanttSnapshot; after: PlanGanttSnapshot };
export type PlanGanttMode = 'create' | 'move' | 'start' | 'end';

export const sameGanttRange = (left: TaskSchedule | null, right: TaskSchedule | null) => left?.startDate === right?.startDate && left?.endDate === right?.endDate;
export const sameGanttSnapshot = (left: PlanGanttSnapshot, right: PlanGanttSnapshot) => left.identity === right.identity && left.revision === right.revision && left.storage === right.storage && sameGanttRange(left.range, right.range);

const minDay = taskScheduleDay('0001-01-01')!;
const maxDay = taskScheduleDay('9999-12-31')!;
const bound = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
/** 用实际 track 边界而不是滚动容器的 clientX；虚拟时间窗平移/重建后仍按绝对日定位。 */
export function ganttDayAt(clientX: number, trackLeft: number, start: number, count: number, dayWidth: number): number | null {
  if (![clientX, trackLeft, dayWidth].every(Number.isFinite) || dayWidth <= 0 || !Number.isSafeInteger(start) || !Number.isSafeInteger(count) || count <= 0) return null;
  const day = start + Math.floor((clientX - trackLeft) / dayWidth);
  return day >= start && day < start + count && day >= minDay && day <= maxDay ? day : null;
}
export function ganttRangeForDays(first: number, last: number): TaskSchedule | null {
  if (![first, last].every(Number.isSafeInteger) || first < minDay || first > maxDay || last < minDay || last > maxDay) return null;
  return normalizeTaskSchedule({ startDate: taskScheduleDate(Math.min(first, last)), endDate: taskScheduleDate(Math.max(first, last)) });
}
/** 创建可双向拖选；移动保留实际计划长度，边缘调整仅修改对应端。 */
export function ganttDragRange(mode: PlanGanttMode, original: TaskSchedule | null, anchor: number, current: number): TaskSchedule | null {
  if (!Number.isSafeInteger(anchor) || !Number.isSafeInteger(current)) return null;
  if (mode === 'create') return original ? null : ganttRangeForDays(anchor, current);
  if (!original) return null;
  const first = taskScheduleDay(original.startDate),
    last = taskScheduleDay(original.endDate);
  if (first === null || last === null || last < first) return null;
  const delta = current - anchor;
  if (mode === 'move') {
    const safe = bound(delta, minDay - first, maxDay - last);
    return ganttRangeForDays(first + safe, last + safe);
  }
  if (mode === 'start') return ganttRangeForDays(bound(first + delta, minDay, last), last);
  return ganttRangeForDays(first, bound(last + delta, first, maxDay));
}
export function ganttRangePosition(range: TaskSchedule, start: number, dayWidth: number, offset: number, width: number) {
  const first = taskScheduleDay(range.startDate),
    last = taskScheduleDay(range.endDate);
  if (first === null || last === null || last < first || dayWidth <= 0 || width <= 0) return null;
  const rawLeft = (first - start) * dayWidth,
    rawRight = (last - start + 1) * dayWidth;
  const visibleLeft = Math.max(rawLeft, offset),
    visibleRight = Math.min(rawRight, offset + width);
  if (visibleRight <= visibleLeft) return null;
  // 日期对齐计算不受内容边距影响；被裁切的边不能当作真实起止端。
  const padding = Math.min(3, Math.max(0, (visibleRight - visibleLeft - 2) / 2));
  return { left: visibleLeft + padding, width: Math.max(1, visibleRight - visibleLeft - padding * 2), startVisible: rawLeft >= offset - 0.5, endVisible: rawRight <= offset + width + 0.5 };
}
