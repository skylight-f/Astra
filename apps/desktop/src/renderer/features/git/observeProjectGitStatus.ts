import { projectGitQueryEntries, subscribeProjectGitRefresh, type ProjectGitQueryClient } from '../../git/projectGitWorkbenchState.js';
import type { ProjectGitFileStatusSnapshot } from '@astra/git-core';

/** 源码和搜索只消费仓库状态。插件写入后通过同一缓存刷新。 */
export function observeProjectGitStatus(client: ProjectGitQueryClient, projectId: string, publish: (snapshot: ProjectGitFileStatusSnapshot | null) => void): () => void {
  const entries = projectGitQueryEntries(client, projectId);
  const entry = entries.fileStatuses ?? entries.workbench;
  function sync(): void {
    const { value } = entry.getSnapshot();
    publish(value?.projectId === projectId ? value : null);
  }
  const unsubscribe = entry.subscribe(sync);
  sync();

  let pending = false;
  let dirty = false;
  let active = true;
  function refresh(force = false): void {
    if (force && pending) {
      dirty = true;
      // 旧请求不能覆盖写入之后的状态；等它退出再发一个合并后的新读取。
      entry.invalidate();
    }
    if (pending || !active) return;
    if (force) entry.invalidate();
    pending = true;
    void entry
      .load(force)
      .catch(() => undefined)
      .finally(() => {
        pending = false;
        if (active && dirty) {
          dirty = false;
          refresh(true);
        }
      });
  }
  const stop = subscribeProjectGitRefresh(projectId, refresh);
  refresh();
  return () => {
    active = false;
    stop();
    unsubscribe();
  };
}
