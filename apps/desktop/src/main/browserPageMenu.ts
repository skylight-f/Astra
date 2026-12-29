import { dialog, Menu, type BrowserWindow, type ContextMenuParams, type MenuItemConstructorOptions, type WebContentsView } from 'electron';
import { extname, join } from 'node:path';
import { browserAnnotationOverlayRootId, type AstraBrowserCommand, type AstraBrowserPagePanel } from '@astra/shared';
import { sanitizeBrowserArtifactName } from './browserArtifactExport.js';
import { isPresentingPage, presentBrowserPage, stopPresentingPage } from './browserPresentation.js';
import { writeClipboardImage, writeClipboardText } from './clipboardAccess.js';

interface PageMenuOptions {
  window: BrowserWindow;
  view: WebContentsView;
  params: ContextMenuParams;
  downloadDirectory: string;
  translated: boolean;
  isCurrent(): boolean;
  text(zh: string, en: string): string;
  webUrl(value: string): string | null;
  command(command: AstraBrowserCommand): Promise<void>;
  openTab(url: string, mode?: 'new' | 'source'): Promise<unknown>;
  openExternal(url: string): Promise<void>;
  inspect(): void;
  showPanel(panel: AstraBrowserPagePanel): void;
  onError(error: unknown): void;
}

/** 菜单只挂在网页本身。网页决定命中的内容，操作和可用协议由宿主决定。 */
export function showBrowserPageMenu(options: PageMenuOptions): void {
  const { window, view, params, text: t, isCurrent, webUrl, command, openTab, openExternal, showPanel } = options;
  const page = view.webContents;
  const { editFlags: edit, isEditable, mediaType, x, y } = params;
  const password = params.formControlType === 'input-password';
  const selection = !password && edit.canCopy ? params.selectionText.trim() : '';
  const link = webUrl(params.linkURL);
  const media = webUrl(params.srcURL);
  const url = page.getURL();
  const shareUrl = webUrl(url);
  const documentPage = Boolean(shareUrl || url.startsWith('file:'));
  const template: MenuItemConstructorOptions[] = [];
  const item = (label: string, run: () => unknown, enabled = true): MenuItemConstructorOptions => ({
    label,
    enabled,
    click: async () => {
      if (!isCurrent()) return;
      try {
        await run();
      } catch (error) {
        if (isCurrent()) options.onError(error);
      }
    },
  });
  const group = (...entries: MenuItemConstructorOptions[]): void => {
    if (!entries.length) return;
    if (template.length) template.push({ type: 'separator' });
    template.push(...entries);
  };

  if (link) {
    group(
      item(t('在新标签页中打开链接', 'Open link in new tab'), () => openTab(link)),
      item(t('在默认浏览器中打开链接', 'Open link in default browser'), () => openExternal(link)),
      item(t('下载链接文件', 'Download linked file'), () => page.downloadURL(link)),
      item(t('复制链接地址', 'Copy link address'), () => writeClipboardText(link)),
    );
  }
  const image = mediaType === 'image' || mediaType === 'canvas';
  if (image) {
    const actions: MenuItemConstructorOptions[] = [];
    if (media)
      actions.push(
        item(t('在新标签页中打开图片', 'Open image in new tab'), () => openTab(media)),
        // 图片即使已加载也可能没有音视频的 canSave 标记。
        item(t('下载图片', 'Download image'), () => page.downloadURL(media), params.hasImageContents),
      );
    actions.push(item(t('复制图片', 'Copy image'), () => page.copyImageAt(x, y), params.hasImageContents || mediaType === 'canvas'));
    if (media) actions.push(item(t('复制图片地址', 'Copy image address'), () => writeClipboardText(media)));
    group(...actions);
  } else if (media && (mediaType === 'video' || mediaType === 'audio')) {
    group(
      item(t('在新标签页中打开媒体', 'Open media in new tab'), () => openTab(media)),
      item(t('下载媒体', 'Download media'), () => page.downloadURL(media), params.mediaFlags.canSave),
      item(t('复制媒体地址', 'Copy media address'), () => writeClipboardText(media)),
    );
  }
  if (isEditable) {
    group(
      item(t('撤销', 'Undo'), () => page.undo(), edit.canUndo),
      item(t('重做', 'Redo'), () => page.redo(), edit.canRedo),
    );
    group(
      item(t('剪切', 'Cut'), () => page.cut(), edit.canCut && !password),
      item(t('复制', 'Copy'), () => page.copy(), edit.canCopy && !password),
      item(t('粘贴', 'Paste'), () => page.paste(), edit.canPaste),
      ...(edit.canEditRichly ? [item(t('粘贴并匹配样式', 'Paste and match style'), () => page.pasteAndMatchStyle(), edit.canPaste)] : []),
      item(t('删除', 'Delete'), () => page.delete(), edit.canDelete),
      item(t('全选', 'Select all'), () => page.selectAll(), edit.canSelectAll),
    );
  } else if (selection) {
    group(
      item(t('复制', 'Copy'), () => page.copy()),
      item(t('使用 Google 搜索选中文字', 'Search Google for selection'), () => openTab('https://www.google.com/search?' + new URLSearchParams({ q: selection }))),
    );
  }

  const background = !template.length;
  if (background) {
    group(
      item(t('返回', 'Back'), () => command({ action: 'back' }), page.navigationHistory.canGoBack()),
      item(t('前进', 'Forward'), () => command({ action: 'forward' }), page.navigationHistory.canGoForward()),
      item(t('重新加载', 'Reload'), () => command({ action: 'reload' })),
    );
    group(
      item(t('存储为…', 'Save as…'), () => savePage(options), documentPage),
      item(t('打印…', 'Print…'), () => printPage(options), !!url),
      isPresentingPage(page) ? item(t('停止投放', 'Stop presenting'), () => stopPresentingPage(page)) : item(t('投放到显示器…', 'Present on display…'), () => presentBrowserPage(window, page, t, isCurrent)),
      item(t('使用 Google 智能镜头搜索此标签页…', 'Search this tab with Google Lens…'), () => openSearch(options), documentPage),
      item(t('在阅读模式下打开', 'Open in reading mode'), () => showPageText(options, 'reader'), documentPage),
    );
    if (shareUrl) {
      const sharing: MenuItemConstructorOptions[] = [];
      if (process.platform === 'darwin') sharing.push({ role: 'shareMenu', label: t('发送到您的设备', 'Send to your devices'), sharingItem: { urls: [shareUrl] } });
      group(
        ...sharing,
        item(t('为此页面创建二维码', 'Create QR code for this page'), () => showPanel({ kind: 'qr', url: shareUrl })),
        item(t('复制页面链接', 'Copy page link'), () => command({ action: 'copy_url' })),
        item(t('在默认浏览器中打开', 'Open in default browser'), () => command({ action: 'open_external' })),
      );
    }
    group(
      options.translated
        ? item(t('恢复原文', 'Show original'), () => command({ action: 'restore_original' }))
        : item(t('翻译成中文（简体）', 'Translate to Chinese (Simplified)'), () => command({ action: 'translate' }), documentPage && !page.isLoading()),
    );
  }

  const chatText = selection || (background && shareUrl);
  if (!isEditable && chatText) group(item('Ask ChatGPT…', () => openSearch(options, chatText)));
  if (documentPage && (background || image)) group(item(t('查看网页图片说明', 'Show page image descriptions'), () => showPageText(options, 'descriptions')));
  group(...(background && documentPage ? [item(t('显示网页源代码', 'View page source'), () => openTab(url, 'source'))] : []), item(t('检查', 'Inspect'), options.inspect));

  // Electron 菜单定位相对窗口，检查和复制图片使用原始网页坐标。
  const bounds = view.getBounds();
  Menu.buildFromTemplate(template).popup({ window, x: bounds.x + x, y: bounds.y + y, sourceType: params.menuSourceType, ...(isEditable && !password && params.frame ? { frame: params.frame } : {}) });
}

async function savePage({ window, view, downloadDirectory, text: t, isCurrent }: PageMenuOptions): Promise<void> {
  const page = view.webContents;
  const name = sanitizeBrowserArtifactName(page.getTitle().normalize('NFKC'), 'page')
    .replace(/[<>"|?*]/gu, '-')
    .slice(0, 72);
  const target = await dialog.showSaveDialog(window, {
    title: t('存储网页', 'Save page'),
    defaultPath: join(downloadDirectory, name + '.html'),
    filters: [
      { name: t('网页，全部', 'Webpage, complete'), extensions: ['html', 'htm'] },
      { name: t('网页，单个文件', 'Webpage, single file'), extensions: ['mhtml', 'mht'] },
    ],
  });
  if (target.canceled || !target.filePath || !isCurrent()) return;
  const extension = extname(target.filePath).toLowerCase();
  if (!['.html', '.htm', '.mhtml', '.mht'].includes(extension)) throw new Error(t('请使用 HTML 或 MHTML 扩展名。', 'Use an HTML or MHTML filename extension.'));
  await page.savePage(target.filePath, extension.startsWith('.mht') ? 'MHTML' : 'HTMLComplete');
}

function printPage({ view, isCurrent, onError, text: t }: PageMenuOptions): void {
  view.webContents.print({ silent: false }, (success, reason) => {
    if (!success && !/cancel/iu.test(reason) && isCurrent()) onError(new Error(reason || t('无法打印网页。', 'Could not print the page.')));
  });
}

/** 内容留在本地，用户在目标站点粘贴后才会提交给第三方。 */
async function openSearch({ window, view, text: t, isCurrent, openTab }: PageMenuOptions, chatText?: string): Promise<void> {
  const shortcut = process.platform === 'darwin' ? '⌘V' : 'Ctrl+V';
  const confirm = await dialog.showMessageBox(window, {
    type: 'question',
    message: chatText ? t('复制内容并打开 ChatGPT？', 'Copy and open ChatGPT?') : t('复制可见网页并打开 Google 图片？', 'Copy the visible page and open Google Images?'),
    detail: chatText
      ? t('将选中文字或页面链接复制到剪贴板。在 ChatGPT 中按 ' + shortcut + ' 粘贴，确认后再发送。', 'Copy the selected text or page URL. Paste with ' + shortcut + ' in ChatGPT and review before sending.')
      : t('只复制当前标签页的可见区域。在 Google 图片中按 ' + shortcut + ' 粘贴后，截图才会上传到 Google。', 'Only the visible area of this tab will be copied. Paste with ' + shortcut + ' in Google Images to upload it to Google.'),
    buttons: [t('复制并打开', 'Copy and open'), t('取消', 'Cancel')],
    cancelId: 1,
    defaultId: 1,
  });
  if (confirm.response !== 0 || !isCurrent()) return;
  if (chatText) await writeClipboardText(chatText);
  else {
    const image = await view.webContents.capturePage();
    if (!isCurrent()) return;
    if (image.isEmpty()) throw new Error(t('无法获取当前网页截图。', 'Could not capture the visible page.'));
    await writeClipboardImage(image);
  }
  if (isCurrent()) await openTab(chatText ? 'https://chatgpt.com/' : 'https://images.google.com/');
}

async function showPageText({ view, showPanel, isCurrent }: PageMenuOptions, kind: 'reader' | 'descriptions'): Promise<void> {
  const page = view.webContents;
  // 在独立上下文读取文字，不调用网页提供的脚本，也不把原网页 HTML 渲染到应用界面。
  const code = `(${extractPageText})(${JSON.stringify(kind)}, ${JSON.stringify(browserAnnotationOverlayRootId)})`;
  const text: string = await page.executeJavaScriptInIsolatedWorld(1001, [{ code }]);
  if (isCurrent()) showPanel({ kind, title: page.getTitle(), text });
}

/** 由网页的隔离世界执行，不引用宿主变量，不更改页面、滚动位置和表单。 */
function extractPageText(kind: 'reader' | 'descriptions', overlayId: string): string {
  const ignored = '#' + overlayId + ', [hidden], [aria-hidden="true"], [inert], script, style, noscript, template, input, textarea, select, [contenteditable]:not([contenteditable="false"])';
  const lines: string[] = [];
  let length = 0;
  if (kind === 'descriptions') {
    for (const image of document.images) {
      if (image.closest(ignored) || !image.getClientRects().length) continue;
      const caption = image.closest('figure')?.querySelector('figcaption')?.innerText;
      const description = (image.alt || image.getAttribute('aria-label') || caption || image.title || '').trim();
      if (!description) continue;
      lines.push(lines.length + 1 + '. ' + description);
      length += description.length;
      if (length >= 2_000_000) break;
    }
    return lines.join('\n\n').slice(0, 2_000_000);
  }

  const root = document.querySelector('main, [role="main"]') ?? document.body;
  if (!root) return '';
  const articles = root.querySelectorAll('article');
  const content = articles.length === 1 ? articles[0] : root;
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  let previous: Element | null = null;
  let previousLink: Element | null = null;
  let space = false;
  const skip = ignored + ', nav, aside, footer, button, [role="navigation"], [role="banner"], [role="dialog"], [role="menu"]';
  for (let node = walker.nextNode(); node && length < 2_000_000; node = walker.nextNode()) {
    const parent = node.parentElement;
    // 网页图标字体使用的私用区字符在纯文本中会显示为方框。
    const text = node.textContent?.replace(/[\p{Co}\u200b\ufeff\ufffc]/gu, '').replace(/\s+/gu, ' ');
    if (text === ' ') {
      space = true;
      continue;
    }
    if (!parent || !text || parent.closest(skip) || !parent.checkVisibility({ visibilityProperty: true })) continue;
    const block = parent.closest('p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, figcaption, tr, div, section, article, dt, dd');
    const link = parent.closest('a');
    if (previous !== block && lines.length) lines.push('\n\n');
    else if (lines.length && (space || text.startsWith(' ') || (link && previousLink && link !== previousLink))) lines.push(' ');
    lines.push(text.trim());
    previous = block;
    previousLink = link;
    space = text.endsWith(' ');
    length += text.length;
  }
  return lines.join('').slice(0, 2_000_000);
}
