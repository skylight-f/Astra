import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { isAbsolute, join } from 'node:path';
import type { SecretStore } from '@astra/local-server/security-core';
import { createFileManagerProfileStore } from './profileStore.js';
import { createFileManagerService } from './service.js';
import { openOfficePreviewWindow } from './officePreviewWindow.js';

interface FileManagerRegistration {
  /** 仅本机受信 Astra 工作区主 frame 可以访问设备文件和凭据。 */
  isTrusted: (window: BrowserWindow) => boolean;
  readOnly: () => boolean;
  dataRoot: () => string;
  keychain: () => SecretStore;
  zh: () => boolean;
}

function safeSuggestedName(value: string): string {
  const result = Array.from(value, (character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127 || '\\/<>:"|?*'.includes(character) ? '_' : character;
  })
    .join('')
    .trim()
    .replace(/[. ]+$/u, '')
    .slice(0, 200);
  return !result || result === '.' || result === '..' ? 'download' : result;
}

/** 主进程保留目录选择器和系统加密的边界，不把任意文件路径权限交给 Renderer。 */
export function registerFileManager(options: FileManagerRegistration) {
  let service: ReturnType<typeof createFileManagerService> | undefined;
  let serviceRoot: string | undefined;
  const officeViewers = new Map<string, BrowserWindow>();
  const officePending = new Set<string>();
  const previewOwners = new Set<number>();
  const closeOfficeViewer = (id: string) => {
    const viewer = officeViewers.get(id);
    officeViewers.delete(id);
    if (viewer && !viewer.isDestroyed()) viewer.destroy();
  };

  function owner(event: IpcMainInvokeEvent): BrowserWindow {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || window.isDestroyed() || !options.isTrusted(window) || event.senderFrame !== event.sender.mainFrame || options.readOnly()) {
      throw new Error('文件管理仅供本机受信任的 Astra 工作区使用。');
    }
    return window;
  }
  ipcMain.handle('astra:file-manager:request', async (event, request: unknown) => {
    const window = owner(event);
    const root = options.dataRoot();
    if (!isAbsolute(root)) throw new Error('文件管理数据目录尚未就绪。');
    if (serviceRoot && serviceRoot !== root) throw new Error('文件管理数据目录已变化，请重新启动 Astra。');
    serviceRoot = root;
    if (!service) {
      const fileRoot = join(root, 'file-manager');
      // Unsupported platform must still permit local files, but never save remote credentials insecurely.
      let secrets: SecretStore | undefined;
      try {
        secrets = options.keychain();
      } catch {
        /* no secure platform backend */
      }
      service = createFileManagerService({ root: fileRoot, store: createFileManagerProfileStore({ root: fileRoot, secrets }) });
    }
    const zh = options.zh();
    const ownerId = event.sender.id;
    if (!previewOwners.has(ownerId)) {
      previewOwners.add(ownerId);
      event.sender.once('destroyed', () => {
        previewOwners.delete(ownerId);
        service?.cancelPreviews(String(ownerId));
      });
    }
    let reservedOfficeSource: string | undefined;
    try {
      const result = await service.request(
        request,
        {
          confirmOfficePreview: async (sourceId, entry) => {
            const existing = officeViewers.get(sourceId);
            if (existing && !existing.isDestroyed()) {
              existing.focus();
              return false;
            }
            if (officePending.has(sourceId)) return false;
            if (new Set([...officePending, ...officeViewers.keys()]).size >= 3) {
              await dialog.showMessageBox(window, { type: 'info', message: zh ? '最多同时打开三个 Office 预览窗口，请先关闭一个。' : 'At most three Office viewers may be open at once. Close one first.', buttons: [zh ? '知道了' : 'OK'] });
              return false;
            }
            officePending.add(sourceId);
            reservedOfficeSource = sourceId;
            const answer = await dialog.showMessageBox(window, {
              type: 'warning',
              title: zh ? 'Office 在线预览' : 'Office online preview',
              message: zh ? '确认通过阿里云 IMM 在线预览此对象？' : 'Preview this object through Alibaba Cloud IMM?',
              detail:
                entry.location.container +
                '/' +
                entry.location.path +
                '\n' +
                (zh
                  ? '需要已绑定同地域 IMM 项目及自定义 HTTPS 域名，可能产生文档处理和流量费用。只读，不自动重试。'
                  : 'Requires an existing same-region IMM project and verified custom HTTPS domain. Document processing and traffic fees may apply. Read-only; no automatic retry.'),
              buttons: zh ? ['取消', '确认并预览'] : ['Cancel', 'Confirm preview'],
              defaultId: 0,
              cancelId: 0,
              noLink: true,
            });
            return answer.response === 1 && !window.isDestroyed() && options.isTrusted(window) && !options.readOnly();
          },
          openOfficePreview: async (sourceId, preview, signal) => {
            if (signal.aborted || window.isDestroyed() || !options.isTrusted(window) || options.readOnly() || reservedOfficeSource !== sourceId) return { status: 'failed', message: 'Office preview authorization expired.' };
            const outcome = await openOfficePreviewWindow(window, preview.url, preview.region, preview.identity, signal, zh, (viewer) => {
              officeViewers.set(sourceId, viewer);
              viewer.once('closed', () => {
                if (officeViewers.get(sourceId) === viewer) officeViewers.delete(sourceId);
              });
            });
            return {
              status: outcome.status,
              message:
                outcome.status === 'opened'
                  ? zh
                    ? '已打开隔离预览窗口，文档仍由 IMM 加载。'
                    : 'Isolated viewer opened. IMM still needs to render the document.'
                  : outcome.status === 'unknown'
                    ? zh
                      ? '预览请求可能已到达 IMM，加载未确认，不自动重试。'
                      : outcome.message
                    : zh
                      ? '无法安全打开 Office 预览，请检查 IMM 绑定、HTTPS 自定义域名和权限。'
                      : outcome.message,
            };
          },
          chooseRoot: async () => {
            const result = await dialog.showOpenDialog(window, { title: zh ? '授权本地文件夹或已挂载 NAS 目录' : 'Authorize a local or mounted NAS folder', properties: ['openDirectory'] });
            return result.canceled ? null : (result.filePaths[0] ?? null);
          },
          chooseUploadFiles: async () => {
            const result = await dialog.showOpenDialog(window, { title: zh ? '选择要上传的文件' : 'Choose files to upload', properties: ['openFile', 'multiSelections'] });
            return result.canceled ? [] : result.filePaths;
          },
          chooseUploadDirectory: async () => {
            const result = await dialog.showOpenDialog(window, { title: zh ? '选择上传文件夹' : 'Choose upload folder', properties: ['openDirectory'] });
            return result.canceled ? null : (result.filePaths[0] ?? null);
          },
          chooseDownloadDirectory: async () => {
            const result = await dialog.showOpenDialog(window, { title: zh ? '选择下载目标文件夹' : 'Choose download folder', properties: ['openDirectory', 'createDirectory'] });
            return result.canceled ? null : (result.filePaths[0] ?? null);
          },
          chooseDownload: async (name) => {
            const result = await dialog.showSaveDialog(window, { title: zh ? '选择下载位置（不覆盖已有文件）' : 'Choose download location (no overwrite)', defaultPath: safeSuggestedName(name) });
            return result.canceled ? null : (result.filePath ?? null);
          },
        },
        String(ownerId),
      );
      if (request && typeof request === 'object' && !Array.isArray(request) && 'action' in request) {
        if (request.action === 'save-source' && result && typeof result === 'object' && !Array.isArray(result) && 'hasCredential' in result && typeof result.id === 'string') closeOfficeViewer(result.id);
        if (request.action === 'remove-source' && 'sourceId' in request && typeof request.sourceId === 'string' && result && typeof result === 'object' && !Array.isArray(result) && 'ok' in result && result.ok === true)
          closeOfficeViewer(request.sourceId);
      }
      return result;
    } finally {
      if (reservedOfficeSource) officePending.delete(reservedOfficeSource);
    }
  });
  return {
    /** 由宿主确认退出后的统一清理流程等待；用户取消退出时不得提前停止传输。 */
    async close(): Promise<void> {
      for (const id of officeViewers.keys()) closeOfficeViewer(id);
      const current = service;
      if (!current) return;
      await current.close();
      if (service === current) service = undefined;
    },
  };
}
