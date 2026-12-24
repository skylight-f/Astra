/** PDF.js 只读取打包内的字体/CMap 白名单；不按 PDF 内的文件名拼接 URL。 */
const standardFonts = import.meta.glob<string>('/node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}', { query: '?url&inline', import: 'default', exhaustive: true });
const cMaps = import.meta.glob<string>('/node_modules/pdfjs-dist/cmaps/*.bcmap', { query: '?url&inline', import: 'default', exhaustive: true });

export class LocalPdfBinaryDataFactory {
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    if (!/^[A-Za-z0-9_-]+\.(?:pfb|ttf|bcmap)$/u.test(filename)) throw Error('PDF 本地资源不可用。');
    const assets = kind === 'standardFontDataUrl' ? standardFonts : kind === 'cMapUrl' ? cMaps : null;
    const directory = kind === 'standardFontDataUrl' ? 'standard_fonts' : 'cmaps';
    const load = assets?.['/node_modules/pdfjs-dist/' + directory + '/' + filename];
    if (!load) throw Error('PDF 本地资源不可用。');
    const inline = await load();
    const marker = ';base64,',
      offset = inline.indexOf(marker);
    if (!inline.startsWith('data:') || offset < 0 || inline.length > 2 * 1024 * 1024) throw Error('PDF 本地资源无效。');
    return Uint8Array.from(atob(inline.slice(offset + marker.length)), (character) => character.charCodeAt(0));
  }
}
