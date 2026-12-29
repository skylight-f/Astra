import type { UsageAnalyticsSnapshot } from '@astra/shared';
import type { DashboardClient } from '../../apiClient.js';

/** 用量详情只读取统一分析快照，不触发官方额度查询。 */
export type UsageClient = Pick<DashboardClient, 'loadUsageAnalytics'>;

/** 相邻自动读取按开始时间限频，空闲时不轮询。 */
const autoRefreshIntervalMs = 10_000;

/** 首次和手动读取显示进度，后台读取只在成功时更新页面。 */
export function startUsageAnalyticsRefresh(client: UsageClient, view: { setLoading(loading: boolean): void; setSnapshot(snapshot: UsageAnalyticsSnapshot): void; setError(error: unknown): void }) {
  let disposed = false;
  let nextAutoAt = 0;
  let current: { visible: boolean; pending: boolean } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  // 合并等待中的通知。读取期间到达的变化保留到下一次，不丢弃在途结果。
  function schedule() {
    if (disposed || timer !== undefined) return;
    if (current) {
      current.pending = true;
      return;
    }
    const delay = Math.max(0, Math.ceil(nextAutoAt - performance.now()));
    timer = setTimeout(() => void read(false), delay);
  }

  async function read(visible: boolean) {
    if (disposed) return;
    if (visible) view.setLoading(true);
    if (current) {
      // 手动刷新可以接管正在进行的后台读取。
      current.visible ||= visible;
      return;
    }
    clearTimeout(timer);
    timer = undefined;
    const request = { visible, pending: false };
    current = request;
    nextAutoAt = performance.now() + autoRefreshIntervalMs;
    try {
      const snapshot = await client.loadUsageAnalytics({ range: 'all' });
      if (disposed) return;
      view.setSnapshot(snapshot);
      view.setError(null);
    } catch (cause) {
      if (!disposed && request.visible) view.setError(cause);
    } finally {
      current = undefined;
      if (!disposed) {
        if (request.visible) view.setLoading(false);
        if (request.pending) schedule();
      }
    }
  }

  timer = setTimeout(() => void read(true), 0);
  return {
    schedule,
    manual: () => read(true),
    dispose() {
      disposed = true;
      clearTimeout(timer);
    },
  };
}
