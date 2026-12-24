/** 底部分栏只以可用两行的实际高度计算比例，保留原 25–70% 范围。 */
export const defaultPanelHeightShare = 30;
export const minimumPanelHeightShare = 25;
export const maximumPanelHeightShare = 70;

export function clampPanelHeightShare(value: number): number {
  return Number.isFinite(value) ? Math.min(maximumPanelHeightShare, Math.max(minimumPanelHeightShare, value)) : defaultPanelHeightShare;
}

export function projectPanelRows(share: number): string {
  return `minmax(0, ${100 - share}fr) minmax(0, ${share}fr)`;
}

interface PanelResizeOptions {
  pointer: number;
  startY: number;
  startShare: number;
  height: number;
  requestFrame: (callback: () => void) => number;
  cancelFrame: (frame: number) => void;
  preview: (share: number) => void;
}

/** 一次手势至多安排一帧。拖动只预览布局，最终值由组件一次性提交。 */
export function createPanelResizeDrag(options: PanelResizeOptions) {
  const startShare = clampPanelHeightShare(options.startShare);
  let lastY = options.startY;
  let frame: number | null = null;
  let stopped = false;
  const share = () => (options.height > 0 && Number.isFinite(options.height) ? clampPanelHeightShare(startShare - ((lastY - options.startY) / options.height) * 100) : startShare);
  const cancelFrame = () => {
    if (frame !== null) options.cancelFrame(frame);
    frame = null;
  };
  const updateY = (y: number) => {
    if (Number.isFinite(y)) lastY = y;
  };
  return {
    pointer: options.pointer,
    move(y: number) {
      if (stopped) return;
      updateY(y);
      if (frame !== null) return;
      frame = options.requestFrame(() => {
        frame = null;
        if (!stopped) options.preview(share());
      });
    },
    finish(y: number): number {
      if (stopped) return startShare;
      updateY(y);
      stopped = true;
      cancelFrame();
      const value = share();
      options.preview(value);
      return value;
    },
    cancel() {
      if (stopped) return;
      stopped = true;
      cancelFrame();
      options.preview(startShare);
    },
    dispose() {
      stopped = true;
      cancelFrame();
    },
  };
}
