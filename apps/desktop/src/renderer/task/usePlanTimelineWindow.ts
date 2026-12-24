import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { taskScheduleDay } from '@astra/shared';
import type { planPeriod } from './taskPlanModel.js';

const firstSupportedDay = taskScheduleDay('0001-01-01')!;
const lastSupportedDay = taskScheduleDay('9999-12-31')!;
const supportedDays = lastSupportedDay - firstSupportedDay + 1;
const bufferDays = 84;
const edgeDays = 14;

type Period = ReturnType<typeof planPeriod>;
type VisibleRange = { first: number; last: number };
type TimelineWindow = { start: number; count: number; offset: number };

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

export function dayWidthFor(period: Period): number {
  return period.scale === 'week' ? 72 : 42;
}

/** Date-space is continuous while DOM width is bounded by viewport plus a fixed buffer. */
export function timelineWindowForAnchor(anchor: number, dayWidth: number, viewport: number): TimelineWindow {
  const visibleDays = Math.max(1, Math.ceil(viewport / dayWidth));
  const count = Math.min(supportedDays, 2 * bufferDays + visibleDays + 2);
  const safeAnchor = clamp(Number.isFinite(anchor) ? anchor : firstSupportedDay, firstSupportedDay, lastSupportedDay);
  const start = clamp(Math.floor(safeAnchor) - bufferDays, firstSupportedDay, lastSupportedDay - count + 1);
  return { start, count, offset: clamp((safeAnchor - start) * dayWidth, 0, Math.max(0, count * dayWidth - viewport)) };
}

/** Rebase only near a movable edge; the first visible fractional calendar day never changes. */
export function advanceTimelineWindow(current: TimelineWindow, offset: number, dayWidth: number, viewport: number): TimelineWindow {
  const right = current.count * dayWidth - viewport;
  const safeOffset = clamp(offset, 0, Math.max(0, right));
  const needsLeft = safeOffset < edgeDays * dayWidth && current.start > firstSupportedDay;
  const needsRight = right - safeOffset < edgeDays * dayWidth && current.start + current.count - 1 < lastSupportedDay;
  if (needsLeft || needsRight) return timelineWindowForAnchor(current.start + safeOffset / dayWidth, dayWidth, viewport);
  return { ...current, offset: safeOffset };
}

/** 改变分栏、窗口尺寸或日列密度时保持同一个可见中心日期。 */
export function reframeTimelineWindow(current: TimelineWindow, previousDayWidth: number, previousViewport: number, nextDayWidth: number, nextViewport: number): TimelineWindow {
  const center = current.start + (current.offset + Math.max(0, previousViewport) / 2) / previousDayWidth;
  return timelineWindowForAnchor(center - Math.max(0, nextViewport) / nextDayWidth / 2, nextDayWidth, nextViewport);
}

function rangeFor(window: TimelineWindow, dayWidth: number, viewport: number): VisibleRange {
  const first = window.start + Math.floor(window.offset / dayWidth);
  return { first, last: clamp(window.start + Math.ceil((window.offset + Math.max(1, viewport)) / dayWidth) - 1, first, window.start + window.count - 1) };
}

/** The scrollbar is a lease on a nearby calendar window, not on the entire ISO date domain. */
export function usePlanTimelineWindow(period: Period, viewportWidth: number, scrollRef: RefObject<HTMLDivElement | null>, onRangeChange?: (range: VisibleRange) => void) {
  const dayWidth = dayWidthFor(period);
  const [window, setWindow] = useState(() => timelineWindowForAnchor(period.focus - viewportWidth / dayWidth / 2, dayWidth, viewportWidth));
  const current = useRef(window);
  const navigation = useRef({ period, dayWidth, viewportWidth });
  const lastRange = useRef('');
  function update(next: TimelineWindow) {
    const previous = current.current;
    if (previous.start === next.start && previous.count === next.count && previous.offset === next.offset) return;
    current.current = next;
    setWindow(next);
  }

  useLayoutEffect(() => {
    const previous = navigation.current;
    const viewport = scrollRef.current?.clientWidth || viewportWidth;
    if (previous.period !== period) lastRange.current = '';
    if (previous.dayWidth !== dayWidth || (previous.period === period && previous.viewportWidth !== viewport)) {
      update(reframeTimelineWindow(current.current, previous.dayWidth, previous.viewportWidth, dayWidth, viewport));
    } else if (previous.period !== period) {
      // 显式跳日、今天、上一或下一时段仍以调用方指定日期为中心。
      update(timelineWindowForAnchor(period.focus - viewport / dayWidth / 2, dayWidth, viewport));
    }
    navigation.current = { period, dayWidth, viewportWidth: viewport };
  }, [period, dayWidth, viewportWidth, scrollRef]);

  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    // A navigation or resize queued another frame; don't announce the obsolete range.
    if (!scroll || window !== current.current) return;
    if (Math.abs(scroll.scrollLeft - window.offset) > 0.01) scroll.scrollLeft = window.offset;
    const range = rangeFor(window, dayWidth, scroll.clientWidth || viewportWidth);
    const key = range.first + ':' + range.last;
    if (lastRange.current !== key) {
      lastRange.current = key;
      onRangeChange?.(range);
    }
  }, [window, period, dayWidth, viewportWidth, scrollRef, onRangeChange]);

  function onScroll(offset: number) {
    // Ignore the intermediate browser clamp from an obsolete track while rebasing.
    if (window !== current.current) return;
    update(advanceTimelineWindow(current.current, offset, dayWidth, scrollRef.current?.clientWidth || viewportWidth));
  }

  function scrollBy(delta: number) {
    if (!Number.isFinite(delta) || !delta) return;
    const active = current.current;
    const viewport = scrollRef.current?.clientWidth || viewportWidth;
    const nextOffset = active.offset + delta;
    if (nextOffset < 0 || nextOffset > active.count * dayWidth - viewport) {
      // A large wheel/page gesture can cross the entire current track in one event.
      // Carry its full logical distance into the next window instead of clipping at the old edge.
      update(timelineWindowForAnchor(active.start + nextOffset / dayWidth, dayWidth, viewport));
    } else update(advanceTimelineWindow(active, nextOffset, dayWidth, viewport));
  }

  return { ...window, dayWidth, onScroll, scrollBy };
}
