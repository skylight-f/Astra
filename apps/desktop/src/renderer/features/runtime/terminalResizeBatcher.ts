export type TerminalGrid = { cols: number; rows: number };

export function sameTerminalGrid(a: TerminalGrid | null, b: TerminalGrid | null): boolean {
  return Boolean(a && b && a.cols === b.cols && a.rows === b.rows);
}

/** FitAddon.fit() 内部会重复 proposeDimensions 并清空渲染器；xterm 公开 resize 本身已驱动 buffer resize、renderer 全量刷新和 viewport 同步。 */
export function fitTerminalGrid(terminal: { cols: number; rows: number; resize(cols: number, rows: number): void }, propose: () => TerminalGrid | undefined): TerminalGrid | null {
  const grid = propose();
  if (!grid || !Number.isSafeInteger(grid.cols) || !Number.isSafeInteger(grid.rows) || grid.cols < 2 || grid.rows < 1) return null;
  if (!sameTerminalGrid(terminal, grid)) terminal.resize(grid.cols, grid.rows);
  return { cols: terminal.cols, rows: terminal.rows };
}

type FrameClock = { request(callback: () => void): number; cancel(id: number): void };
/** 多次 ResizeObserver 通知只需一帧，回调读取最新尺寸；输入发生时可先消费尚未执行的最后一帧。 */
export function createTerminalFitScheduler(clock: FrameClock, fit: () => void) {
  let frame: number | null = null;
  let disposed = false;
  function run() {
    frame = null;
    if (!disposed) fit();
  }
  return {
    schedule() {
      if (!disposed && frame === null) frame = clock.request(run);
    },
    flush() {
      if (disposed || frame === null) return;
      clock.cancel(frame);
      run();
    },
    dispose() {
      disposed = true;
      if (frame !== null) clock.cancel(frame);
      frame = null;
    },
  };
}

type TimerClock = { set(callback: () => void, delay: number): number; clear(id: number): void; now(): number };
/** 连续观测只延长单一 settle 截止时间，不每帧重建定时器。仍等到布局停稳；输入前显式 flush。 */
export function createTerminalPtyResizeBatcher(clock: TimerClock, delay: number, initial: TerminalGrid, send: (size: TerminalGrid) => void) {
  let lastSent: TerminalGrid | null = initial;
  let pending: TerminalGrid | null = null;
  let timer: number | null = null;
  let dueAt = 0;
  function cancel() {
    if (timer !== null) clock.clear(timer);
    timer = null;
    pending = null;
  }
  function flush() {
    const size = pending;
    cancel();
    if (!size || sameTerminalGrid(lastSent, size)) return;
    lastSent = size;
    send(size);
  }
  function settle() {
    timer = null;
    if (!pending) return;
    const remaining = dueAt - clock.now();
    if (remaining > 0) timer = clock.set(settle, remaining);
    else flush();
  }
  return {
    offer(size: TerminalGrid) {
      if (sameTerminalGrid(lastSent, size)) {
        cancel();
        return;
      }
      if (!sameTerminalGrid(pending, size)) pending = size;
      dueAt = clock.now() + delay;
      if (timer === null) timer = clock.set(settle, delay);
    },
    cancel,
    flush,
    /** 快照回放和冷 TUI 重绘明确记录远端已安排的尺寸。 */
    recordSent(size: TerminalGrid) {
      lastSent = size;
      if (sameTerminalGrid(pending, size)) cancel();
    },
  };
}
