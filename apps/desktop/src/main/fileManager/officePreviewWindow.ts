// 仅 Electron 主进程使用；普通渲染进程和 preload 不导入签名窗口。
import { BrowserWindow, session } from 'electron';
import { randomUUID } from 'node:crypto';
import { previewPolicy } from './officePreviewPolicy.js';
export type OfficeWindowResult = { status: 'opened' | 'failed' | 'unknown'; message: string };
const genericFailure: OfficeWindowResult = { status: 'failed', message: 'Office preview could not be opened safely. Check the bound IMM project, region, custom HTTPS domain and access rights.' };
export async function openOfficePreviewWindow(parent: BrowserWindow, signedUrl: string, region: string, identity: string, signal: AbortSignal, zh: boolean, onWindow: (window: BrowserWindow) => void): Promise<OfficeWindowResult> {
  let policy: ReturnType<typeof previewPolicy>;
  try {
    policy = previewPolicy(signedUrl, region);
  } catch {
    return genericFailure;
  }
  const viewerSession = session.fromPartition('astra-oss-office-' + randomUUID(), { cache: false });
  const viewer = new BrowserWindow({
    parent,
    width: 1050,
    height: 760,
    show: false,
    title: zh ? 'OSS Office 在线预览' : 'OSS Office preview',
    autoHideMenuBar: true,
    webPreferences: { session: viewerSession, nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, allowRunningInsecureContent: false, devTools: false, webviewTag: false, spellcheck: false },
  });
  const contents = viewer.webContents;
  onWindow(viewer);
  let failed = false;
  let closed = false;
  const safeClose = () => {
    if (!viewer.isDestroyed()) viewer.destroy();
  };
  const reject = () => {
    failed = true;
    safeClose();
  };
  const expires = setTimeout(safeClose, 15 * 60 * 1000);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let signedSent = false;
  const abort = () => safeClose();
  signal.addEventListener('abort', abort, { once: true });
  viewer.on('closed', () => {
    closed = true;
    clearTimeout(expires);
    if (timeout) clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
    // 该唯一临时分区关闭后移除持有签名的闭包，避免 Session 生存期保留凭据。
    viewerSession.webRequest.onBeforeRequest(null);
    viewerSession.webRequest.onBeforeSendHeaders(null);
    viewerSession.webRequest.onHeadersReceived(null);
    viewerSession.removeAllListeners('will-download');
    viewerSession.setPermissionRequestHandler(null);
    viewerSession.setPermissionCheckHandler(null);
    void viewerSession.clearStorageData().catch(() => {});
    void viewerSession.clearCache().catch(() => {});
  });
  contents.on('page-title-updated', (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('will-redirect', (event, url) => {
    if (!policy.allowRedirect(url)) {
      event.preventDefault();
      reject();
    }
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
  viewerSession.setPermissionRequestHandler((_webContents, _permission, cb) => cb(false));
  viewerSession.setPermissionCheckHandler(() => false);
  viewerSession.on('will-download', (event) => {
    event.preventDefault();
    reject();
  });
  viewerSession.webRequest.onBeforeRequest((details, callback) => {
    const initial = details.url === signedUrl;
    const allowed = policy.allowRequest(details) && (!initial || !signedSent);
    if (allowed && initial) signedSent = true;
    callback({ cancel: !allowed });
  });
  viewerSession.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = { ...details.requestHeaders };
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === 'referer' || key.toLowerCase() === 'referrer' || (details.url !== signedUrl && (key.toLowerCase() === 'if-match' || policy.containsSigned(String(headers[key] ?? ''))))) delete headers[key];
    }
    if (details.url === signedUrl) headers['If-Match'] = identity;
    callback({ requestHeaders: headers });
  });
  viewerSession.webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...details.responseHeaders };
    const lowered = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v.join(',')]));
    if (details.resourceType === 'mainFrame' && details.statusCode >= 200 && details.statusCode < 300 && (!/^text\/html(?:;|$)/iu.test(lowered['content-type'] ?? '') || /attachment/iu.test(lowered['content-disposition'] ?? ''))) {
      callback({ cancel: true });
      reject();
      return;
    }
    if (details.resourceType === 'mainFrame' && details.statusCode >= 400) {
      callback({ cancel: true });
      reject();
      return;
    }
    for (const key of Object.keys(headers)) if (['referrer-policy', 'cache-control'].includes(key.toLowerCase())) delete headers[key];
    headers['Referrer-Policy'] = ['no-referrer'];
    headers['Cache-Control'] = ['no-store'];
    callback({ responseHeaders: headers });
  });
  // 不使用持久会话、preload、开发者工具、自由浏览、弹窗或下载。
  // HTML 已加载不代表 Office 文档已完整呈现。
  const unknown: OfficeWindowResult = { status: 'unknown', message: 'Office preview request may have reached IMM. Loading was not confirmed; no automatic retry.' };
  try {
    if (signal.aborted) {
      safeClose();
      return genericFailure;
    }
    await Promise.race([
      contents.loadURL(signedUrl, { httpReferrer: '' }),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          safeClose();
          reject(new Error('Office preview timeout'));
        }, 25_000);
      }),
    ]);
    if (timeout) clearTimeout(timeout);
    if (failed || closed || viewer.isDestroyed()) return signedSent ? unknown : genericFailure;
    viewer.show();
    return { status: 'opened', message: 'Isolated Office viewer opened. The cloud service must finish loading the document.' };
  } catch {
    safeClose();
    return signedSent ? unknown : genericFailure;
  }
}
