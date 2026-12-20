import { useSyncExternalStore } from 'react';

/**
 * 多个耗时展示共用的秒级时钟。
 *
 * 同一时刻最多只保留一个定时器，页面不可见时暂停，恢复可见时立即对齐当前时间；
 * 避免每个活动计时组件各自创建每秒触发的定时器与组件更新。
 */
const listeners = new Set<() => void>();
let nowMs = Date.now();
let timer: ReturnType<typeof setInterval> | null = null;

function emit(): void {
  nowMs = Date.now();
  for (const listener of listeners) listener();
}

function startTimer(): void {
  if (timer !== null) return;
  nowMs = Date.now();
  timer = setInterval(emit, 1_000);
}

function stopTimer(): void {
  if (timer === null) return;
  clearInterval(timer);
  timer = null;
}

function handleVisibilityChange(): void {
  if (document.visibilityState === 'visible') {
    emit();
    startTimer();
  } else {
    stopTimer();
  }
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    document.addEventListener('visibilitychange', handleVisibilityChange);
    if (document.visibilityState === 'visible') startTimer();
  }
  listeners.add(listener);
  /** 复用停用期间遗留的时钟前先对齐当前时间，订阅后的快照核对会触发必要重绘。 */
  nowMs = Date.now();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      stopTimer();
    }
  };
}

function getSnapshot(): number {
  return nowMs;
}

function noopSubscribe(): () => void {
  return () => undefined;
}

/** enabled 为 false 时不参与共享定时器，返回最近一次对齐的时间。 */
export function useSecondClock(enabled = true): number {
  return useSyncExternalStore(enabled ? subscribe : noopSubscribe, getSnapshot, getSnapshot);
}
