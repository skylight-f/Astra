import type { BrowserWindow, IpcMainEvent } from 'electron';
import { randomUUID } from 'node:crypto';

/** 设置只传任务身份。主工作区重新读取任务和会话，禁止跨窗口传入提示词、权限或任意导航地址。 */
export async function openEvolutionTask(settings: BrowserWindow, workspace: BrowserWindow, input: unknown) {
  const { id, projectId, destination } = (input ?? {}) as Record<string, unknown>;
  if (typeof id !== 'string' || !/^evolution_task_[0-9a-f]{40}$/u.test(id) || typeof projectId !== 'string' || !projectId.trim() || (destination !== 'details' && destination !== 'development')) {
    throw new Error('自进化任务或打开方式无效。');
  }
  const requestId = randomUUID();
  const contents = workspace.webContents;
  const ipc = contents.ipc;
  // 允许用户在主窗口处理未保存的工作。跳转取消或失败时，恢复到原提案。
  settings.hide();
  let opened = false;
  try {
    const result = await new Promise<{ opened: boolean; error?: string }>((resolve) => {
      const finish = (result: { opened: boolean; error?: string }) => {
        clearTimeout(timeout);
        ipc.removeListener('astra:evolution-task:result', receive);
        workspace.removeListener('closed', unavailable);
        resolve(result);
      };
      const unavailable = () => finish({ opened: false, error: '主窗口未能打开任务，请重试。' });
      const receive = (event: IpcMainEvent, value: { requestId?: string; opened?: boolean; error?: string }) => {
        if (event.senderFrame !== contents.mainFrame || value?.requestId !== requestId) return;
        finish({ opened: value.opened === true, error: typeof value.error === 'string' ? value.error : undefined });
      };
      const timeout = setTimeout(unavailable, 60_000);
      workspace.once('closed', unavailable);
      ipc.on('astra:evolution-task:result', receive);
      try {
        contents.send('astra:evolution-task:open', { requestId, id, projectId, destination });
      } catch {
        unavailable();
      }
    });
    opened = result.opened;
    return result;
  } finally {
    if (!opened && !settings.isDestroyed()) settings.show();
  }
}
