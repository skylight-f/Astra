import { net, powerMonitor } from 'electron';

/** Main 独立报告系统联网状态，切页或关闭会话窗口不影响 Core 的离线等待。 */
export function startInputSuggestionNetworkBridge(readConnection: () => { baseUrl: string; apiToken: string } | undefined): () => void {
  /** 同一时刻只保留一个本机状态报告。 */
  let pending: AbortController | null = null;
  /** 退出后不再向旧宿主报告状态。 */
  let closed = false;
  // 复用系统联网检测。系统唤醒可能早于恢复网络，等宿主确认后再清除恢复请求。
  let resumePending = false;
  /** 网络状态来自系统；连接存在不代表模型服务一定可达。 */
  const report = async (): Promise<void> => {
    if (closed || pending) return;
    const connection = readConnection();
    if (!connection) return;
    const controller = new AbortController();
    pending = controller;
    try {
      const online = net.isOnline();
      if (!online) resumePending = true;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(3_000)]);
      const authorization = `Bearer ${connection.apiToken}`;
      const reportNetwork = fetch(`${connection.baseUrl}/api/input-suggestions/network`, {
        method: 'POST',
        headers: { authorization, 'content-type': 'application/json' },
        body: JSON.stringify({ online }),
        signal,
      });
      if (online && resumePending) {
        const resume = fetch(`${connection.baseUrl}/api/dws-cli/events/resume`, { method: 'POST', headers: { authorization }, signal });
        const [, result] = await Promise.allSettled([reportNetwork, resume]);
        resumePending = result.status !== 'fulfilled' || !result.value.ok;
      } else await reportNetwork;
    } catch {
      // 宿主短暂重启不弹出用户错误，下次报告使用最新端点；Core 不永久信任过期离线状态。
    } finally {
      if (pending === controller) pending = null;
    }
  };
  /** 五秒刷新保证 Core 重启后也能重新获得状态。 */
  const timer = setInterval(() => {
    void report();
  }, 5_000);
  timer.unref();
  const onResume = () => {
    resumePending = true;
    void report();
  };
  powerMonitor.on('resume', onResume);
  void report();
  return () => {
    closed = true;
    powerMonitor.removeListener('resume', onResume);
    clearInterval(timer);
    pending?.abort();
  };
}
