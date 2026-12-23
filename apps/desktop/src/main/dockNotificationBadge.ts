/** Dock 未读角标只接收本地服务给出的完整、权威未读数，不累计事件或系统弹窗。 */
export function createDockNotificationBadge(options: { loadUnreadCount(): Promise<number>; setBadge(text: string): void; refreshDelayMs?: number; reconcileIntervalMs?: number; onError?(error: unknown): void }) {
  let closed = false;
  let reading = false;
  let revision = 0;
  let applied: string | undefined;
  let scheduled: ReturnType<typeof setTimeout> | undefined;
  let errorReported = false;

  async function reconcile(): Promise<void> {
    if (closed || reading) return;
    reading = true;
    const requestedRevision = revision;
    try {
      const count = await options.loadUnreadCount();
      if (closed || requestedRevision !== revision) return;
      if (!Number.isSafeInteger(count) || count < 0) throw new Error('Invalid notification unread count.');
      const text = count > 99 ? '99+' : count > 0 ? String(count) : '';
      if (applied !== text) {
        options.setBadge(text);
        applied = text;
      }
      errorReported = false;
    } catch (error) {
      // 读取失败不是未读归零；下一次事件或定时补读仍可恢复。
      if (!closed && !errorReported) {
        errorReported = true;
        try {
          options.onError?.(error);
        } catch {
          // 诊断回调失败也不能影响主进程定时对账。
        }
      }
    } finally {
      reading = false;
      if (!closed && requestedRevision !== revision) schedule();
    }
  }

  function schedule(): void {
    if (closed || reading || scheduled !== undefined) return;
    scheduled = setTimeout(() => {
      scheduled = undefined;
      void reconcile();
    }, options.refreshDelayMs ?? 50);
    scheduled.unref?.();
  }

  function refresh(): void {
    if (closed) return;
    revision += 1;
    schedule();
  }

  /** 即使没有窗口、WebSocket 断开，定时读取也能恢复持久未读数。 */
  const interval = setInterval(() => {
    // 定时对账不让当前正在读取的最新结果失效。
    if (!closed && !reading) refresh();
  }, options.reconcileIntervalMs ?? 60_000);
  interval.unref?.();
  void reconcile();

  return {
    refresh,
    close(): void {
      closed = true;
      clearTimeout(scheduled);
      clearInterval(interval);
    },
  };
}

/** 领域事件只使已读取的通知摘要过期，不承担计数。 */
export function notificationBadgeNeedsRefresh(type: string): boolean {
  return type === 'notifications.changed' || type.startsWith('automation.') || type.startsWith('task.') || type.startsWith('project.') || type.startsWith('command.run.') || type === 'conversation.thread.deleted';
}
