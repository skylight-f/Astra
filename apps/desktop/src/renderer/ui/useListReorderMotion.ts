import { useLayoutEffect, useRef } from 'react';

/** 同一提交及绘制前的连续提交共用测量阶段，防止各列表交替读布局、写动画。 */
const pendingListMeasurements = new Set<() => (() => void) | undefined>();
let measurementScheduled = false;

function scheduleListMeasurement(measure: () => (() => void) | undefined): () => void {
  pendingListMeasurements.add(measure);
  if (!measurementScheduled) {
    measurementScheduled = true;
    // React 完成同步提交后、浏览器绘制前，先读所有列表，再统一写动画。
    queueMicrotask(() => {
      measurementScheduled = false;
      const measurements = [...pendingListMeasurements];
      pendingListMeasurements.clear();
      const apply = measurements.map((read) => read());
      for (const write of apply) write?.();
    });
  }
  return () => {
    pendingListMeasurements.delete(measure);
  };
}

/** 列表项沿自然位置重排；连续更新接续当前位移，首屏及减少动态效果时直接显示结果。 */
export function useListReorderMotion<T extends HTMLElement>(layoutKey: string, observeRowSize = false) {
  /** 测量限于调用方的列表容器。 */
  const ref = useRef<T>(null);
  /** 自然位置不包含动画位移，侧栏滚动也不会改变它。 */
  const positionsRef = useRef(new Map<string, number>());
  /** 每行最多保留一段可被接续的原生动画。 */
  const animationsRef = useRef(new Map<HTMLElement, Animation>());
  useLayoutEffect(() => {
    const list = ref.current;
    if (!list) {
      positionsRef.current.clear();
      return;
    }
    const measure = () => {
      if (ref.current !== list || !list.isConnected) return;
      /** 先完成全部列表的位置与活动位移读取，再统一写入动画。 */
      const positions = new Map<string, number>();
      const moves: { element: HTMLElement; offset: number }[] = [];
      for (const element of list.querySelectorAll<HTMLElement>('[data-list-motion-id]')) {
        const id = element.dataset.listMotionId!;
        const top = element.offsetTop;
        const previousTop = positionsRef.current.get(id);
        /** 旧动画尚未结束时，接住用户此刻看到的位置。 */
        const translation = animationsRef.current.has(element) ? Number.parseFloat(getComputedStyle(element).translate.split(' ')[1] ?? '0') || 0 : 0;
        positions.set(id, top);
        if (previousTop !== undefined && Math.abs(previousTop + translation - top) >= 1) moves.push({ element, offset: previousTop + translation - top });
      }
      let timing: KeyframeAnimationOptions | undefined;
      if (moves.length > 0 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        /** 行位移复用品牌层级动效的时长和缓动，不改变透明度及选中态。 */
        const style = getComputedStyle(list);
        const duration = CSSNumericValue.parse(style.getPropertyValue('--astra-motion-duration-layer-enter') || '220ms').to('ms').value;
        const easing = style.getPropertyValue('--astra-motion-ease-out').trim() || 'ease-out';
        timing = { duration, easing };
      }
      return () => {
        if (ref.current !== list || !list.isConnected) return;
        for (const animation of animationsRef.current.values()) animation.cancel();
        animationsRef.current.clear();
        positionsRef.current = positions;
        if (!timing) return;
        for (const { element, offset } of moves) {
          const animation = element.animate([{ translate: `0 ${offset}px` }, { translate: '0 0' }], timing);
          animationsRef.current.set(element, animation);
          /** 动画完成后释放句柄，旧回调不能清除接续的新动画。 */
          animation.onfinish = () => {
            if (animationsRef.current.get(element) === animation) animationsRef.current.delete(element);
          };
        }
      };
    };
    // 高度跟踪的队列在相邻 layout effect 中读取当前动画 finished；保留其同步语义。
    if (observeRowSize) {
      measure()?.();
      return;
    }
    return scheduleListMeasurement(measure);
  }, [layoutKey, observeRowSize]);
  useLayoutEffect(() => {
    if (!observeRowSize || !ref.current || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    /** 逐行高度过渡会自然移动后续行，更新位置基线以免第二次播放补位。 */
    const rows = ref.current.querySelectorAll<HTMLElement>('[data-list-motion-id]');
    const observer = new ResizeObserver(() => {
      for (const row of rows) positionsRef.current.set(row.dataset.listMotionId!, row.offsetTop);
    });
    for (const row of rows) observer.observe(row, { box: 'border-box' });
    return () => observer.disconnect();
  }, [layoutKey, observeRowSize]);
  useLayoutEffect(
    () => () => {
      for (const animation of animationsRef.current.values()) animation.cancel();
      animationsRef.current.clear();
    },
    [],
  );
  return ref;
}
