import { app, BrowserWindow, dialog, screen, type Display, type WebContents } from 'electron';
import { join } from 'node:path';

type Translate = (zh: string, en: string) => string;

/** 投放只包含所选标签页的画面，切走、导航或断开显示器时立即结束。 */
let presentation: { page: WebContents; window: BrowserWindow } | undefined;

export function isPresentingPage(page: WebContents): boolean {
  return presentation?.page === page;
}

export function stopPresentingPage(page: WebContents): void {
  if (presentation?.page === page && !presentation.window.isDestroyed()) presentation.window.destroy();
}

export async function presentBrowserPage(owner: BrowserWindow, page: WebContents, t: Translate, isCurrent: () => boolean): Promise<void> {
  const ownerDisplay = screen.getDisplayMatching(owner.getBounds());
  const displays = screen.getAllDisplays().filter((display) => display.id !== ownerDisplay.id);
  if (!displays.length) {
    await dialog.showMessageBox(owner, {
      message: t('没有可用的扩展显示器', 'No extended display available'),
      detail: t('请先在系统显示设置中连接另一台显示器并选择扩展桌面，再投放当前标签页。', 'Connect another display and extend your desktop in system settings before presenting this tab.'),
    });
    return;
  }
  const { response } = await dialog.showMessageBox(owner, {
    message: t('将当前标签页投放到哪台显示器？', 'Where would you like to present this tab?'),
    detail: t('仅显示当前标签页的画面。按 Esc、切换标签或离开网页即可停止投放。', 'Only this tab will be shown. Press Esc, switch tabs or leave the page to stop.'),
    buttons: [...displays.map((display) => (display.label || t('显示器', 'Display')) + ' · ' + display.size.width + ' × ' + display.size.height), t('取消', 'Cancel')],
    cancelId: displays.length,
    defaultId: displays.length,
  });
  const selected = displays[response];
  if (!selected || !isCurrent()) return;
  const target = screen.getAllDisplays().find((display) => display.id === selected.id && display.id !== screen.getDisplayMatching(owner.getBounds()).id);
  if (!target) throw new Error(t('所选显示器已不可用。', 'The selected display is no longer available.'));
  if (presentation) stopPresentingPage(presentation.page);

  const output = new BrowserWindow({
    ...target.bounds,
    show: false,
    frame: false,
    skipTaskbar: true,
    backgroundColor: '#000000',
    title: t('Astra 网页投放', 'Astra tab presentation'),
    webPreferences: { partition: 'astra-browser-presentation', sandbox: true, nodeIntegration: false, contextIsolation: true, devTools: false },
  });
  presentation = { page, window: output };
  const receiver = output.webContents;
  const stop = (): void => {
    if (!output.isDestroyed()) output.destroy();
  };
  const onDisplayRemoved = (_event: unknown, display: Display): void => {
    if (display.id === target.id) stop();
  };
  const onKey = (_event: unknown, input: Electron.Input): void => {
    if (input.type === 'keyDown' && input.key === 'Escape') stop();
  };
  const onNavigation = (_event: unknown, _url: string, inPlace: boolean, mainFrame: boolean): void => {
    if (mainFrame && !inPlace) stop();
  };
  receiver.setWindowOpenHandler(() => ({ action: 'deny' }));
  receiver.on('will-navigate', (event) => event.preventDefault());
  receiver.on('before-input-event', onKey);
  receiver.once('render-process-gone', stop);
  screen.on('display-removed', onDisplayRemoved);
  owner.once('closed', stop);
  page.on('before-input-event', onKey);
  page.on('did-start-navigation', onNavigation);
  page.once('destroyed', stop);
  page.once('render-process-gone', stop);
  output.once('closed', () => {
    if (presentation?.window === output) presentation = undefined;
    screen.off('display-removed', onDisplayRemoved);
    owner.off('closed', stop);
    page.off('before-input-event', onKey);
    page.off('did-start-navigation', onNavigation);
    page.off('destroyed', stop);
    page.off('render-process-gone', stop);
  });

  try {
    await output.loadFile(join(app.getAppPath(), 'assets', 'browser-presentation.html'));
    if (!isCurrent() || output.isDestroyed()) return stop();
    // Chromium 仅允许这个无应用桥接的本地窗口消费当前标签的短时媒体标识。
    const source = page.getMediaSourceId(receiver);
    await receiver.executeJavaScript(`(${playPresentation})(${JSON.stringify(source)})`, true);
    if (!isCurrent() || output.isDestroyed()) return stop();
    output.showInactive();
    output.setFullScreen(true);
  } catch (error) {
    if (output.isDestroyed()) return;
    stop();
    throw error;
  }
}

/** 仅在本地投放窗口执行，媒体标识绑定这个接收窗口，不会传给原网页。 */
async function playPresentation(source: string): Promise<void> {
  const video = document.querySelector('video')!;
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: source } } as MediaTrackConstraints,
  });
  stream.getVideoTracks()[0].onended = () => window.close();
  video.srcObject = stream;
  await video.play();
}
