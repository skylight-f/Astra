import { Buffer } from 'node:buffer';
import type { FileManagerEntry, FileManagerPreview } from '@astra/shared';
import type { FileManagerAdapter } from './adapter.js';

export type PreviewMime = 'application/pdf' | 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'video/mp4' | 'audio/mp4' | 'video/webm' | 'audio/webm' | 'audio/mpeg' | 'audio/wav' | 'audio/ogg';
export type PreviewPolicy = { mime: PreviewMime; limit: number };
const MiB = 1024 * 1024;
const policies: Record<string, PreviewPolicy> = Object.freeze({
  pdf: { mime: 'application/pdf', limit: 20 * MiB },
  png: { mime: 'image/png', limit: 4 * MiB },
  jpg: { mime: 'image/jpeg', limit: 4 * MiB },
  jpeg: { mime: 'image/jpeg', limit: 4 * MiB },
  gif: { mime: 'image/gif', limit: 4 * MiB },
  webp: { mime: 'image/webp', limit: 4 * MiB },
  mp4: { mime: 'video/mp4', limit: 16 * MiB },
  m4a: { mime: 'audio/mp4', limit: 16 * MiB },
  webm: { mime: 'video/webm', limit: 16 * MiB },
  weba: { mime: 'audio/webm', limit: 16 * MiB },
  mp3: { mime: 'audio/mpeg', limit: 16 * MiB },
  wav: { mime: 'audio/wav', limit: 16 * MiB },
  ogg: { mime: 'audio/ogg', limit: 16 * MiB },
});
export function previewPolicy(name: string, size: number): PreviewPolicy {
  const ext = name.match(/\.([a-zA-Z0-9]+)$/)?.[1].toLowerCase() ?? '';
  const policy = Object.hasOwn(policies, ext) ? policies[ext] : undefined;
  if (!policy || !Number.isSafeInteger(size) || size <= 0 || size > policy.limit) throw Error('此文件不支持有限本地预览，请选择下载。');
  return { ...policy };
}
const ascii = (b: Buffer, start: number, text: string) => b.subarray(start, start + text.length).equals(Buffer.from(text, 'ascii'));
const prefix = (b: Buffer, hex: string) => b.subarray(0, hex.length / 2).equals(Buffer.from(hex, 'hex'));
function matchesMagic(b: Buffer, mime: PreviewMime): boolean {
  if (b.length < 12) return false;
  switch (mime) {
    case 'application/pdf':
      return /^%PDF-(?:1\.[0-7]|2\.0)(?:\r|\n)/.test(b.subarray(0, 16).toString('ascii'));
    case 'image/png':
      return prefix(b, '89504e470d0a1a0a') && ascii(b, 12, 'IHDR');
    case 'image/jpeg':
      return prefix(b, 'ffd8ff');
    case 'image/gif':
      return ascii(b, 0, 'GIF87a') || ascii(b, 0, 'GIF89a');
    case 'image/webp':
      return ascii(b, 0, 'RIFF') && ascii(b, 8, 'WEBP');
    case 'video/mp4':
    case 'audio/mp4': {
      if (!ascii(b, 4, 'ftyp') || b.length < 16) return false;
      const box = b.readUInt32BE(0);
      return box >= 16 && box <= b.length && box <= 4096 && ['isom', 'iso2', 'mp41', 'mp42', 'avc1', 'M4A ', 'M4V ', 'dash'].includes(b.subarray(8, 12).toString('ascii'));
    }
    case 'video/webm':
    case 'audio/webm':
      return prefix(b, '1a45dfa3') && b.subarray(0, 4096).includes(Buffer.from([0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]));
    case 'audio/mpeg':
      return ascii(b, 0, 'ID3') || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x18) !== 0x08 && (b[1] & 0x06) !== 0);
    case 'audio/wav':
      return ascii(b, 0, 'RIFF') && ascii(b, 8, 'WAVE');
    case 'audio/ogg':
      return ascii(b, 0, 'OggS') && b[4] === 0;
  }
}
export async function boundedPreview(input: {
  name: string;
  size: number;
  expectedIdentity: string;
  actualIdentity: string;
  read: AsyncIterable<Uint8Array>;
  signal: AbortSignal;
  stillCurrent: () => boolean;
}): Promise<{ mime: PreviewMime; bytes: Uint8Array }> {
  const policy = previewPolicy(input.name, input.size);
  function guard() {
    if (input.signal.aborted || !input.stillCurrent()) throw Error('预览已取消或来源已变化。');
  }
  guard();
  if (!input.expectedIdentity || input.actualIdentity !== input.expectedIdentity) throw Error('文件版本已变化，请重新打开。');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of input.read) {
    guard();
    if (!(chunk instanceof Uint8Array)) throw Error('预览内容无效。');
    size += chunk.byteLength;
    if (size > policy.limit || size > input.size) throw Error('预览长度不符。');
    chunks.push(Buffer.from(chunk));
  }
  guard();
  if (size !== input.size) throw Error('预览长度不符。');
  const bytes = Buffer.concat(chunks, size);
  if (!matchesMagic(bytes, policy.mime)) throw Error('文件格式不符，无法安全预览。');
  // 魔数只是保守类型门槛，不等价于解析/解码验证。只交给沙箱内本地 PDF/媒体组件。
  return { mime: policy.mime, bytes };
}

/** 先核验容器尺寸再交给 Chromium 解码；限制超大图片而不使用任意文件或远程 URL。 */
export function imagePixelLimit(b: Buffer, mime: string): boolean {
  try {
    let w = 0,
      h = 0;
    if (mime === 'image/png') {
      if (!matchesMagic(b, 'image/png') || b.length < 33 || b.readUInt32BE(8) !== 13) return false;
      w = b.readUInt32BE(16);
      h = b.readUInt32BE(20);
      // APNG 的帧数可能带来额外资源成本，本机预览仅处理静态 PNG。
      let pos = 8;
      while (pos + 12 <= b.length) {
        const n = b.readUInt32BE(pos);
        if (n > b.length - pos - 12) return false;
        if (ascii(b, pos + 4, 'acTL')) return false;
        pos += n + 12;
      }
    } else if (mime === 'image/jpeg') {
      if (!prefix(b, 'ffd8ff')) return false;
      let offset = 2;
      while (offset + 4 <= b.length) {
        if (b[offset++] !== 0xff) return false;
        while (b[offset] === 0xff) offset++;
        const marker = b[offset++];
        if (marker === 0xda || marker === 0xd9) break;
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
        if (offset + 2 > b.length) return false;
        const len = b.readUInt16BE(offset);
        if (len < 2 || offset + len > b.length) return false;
        if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
          if (len < 8 || w) return false;
          h = b.readUInt16BE(offset + 3);
          w = b.readUInt16BE(offset + 5);
        }
        offset += len;
      }
    } else if (mime === 'image/gif') {
      if (!matchesMagic(b, 'image/gif')) return false;
      w = b.readUInt16LE(6);
      h = b.readUInt16LE(8);
      // GIF 帧数和像素总量有界，不能通过压缩帧序列规避像素限制。
      let pos = 13 + (b[10] & 0x80 ? 3 * 2 ** ((b[10] & 7) + 1) : 0),
        frames = 0;
      function subBlocks() {
        while (pos < b.length) {
          const n = b[pos++];
          if (!n) return true;
          pos += n;
          if (pos > b.length) return false;
        }
        return false;
      }
      while (pos < b.length) {
        const marker = b[pos++];
        if (marker === 0x3b) break;
        if (marker === 0x21) {
          pos++;
          if (!subBlocks()) return false;
        } else if (marker === 0x2c) {
          if (pos + 9 > b.length) return false;
          const fw = b.readUInt16LE(pos + 4),
            fh = b.readUInt16LE(pos + 6),
            packed = b[pos + 8];
          if (!fw || !fh || fw > w || fh > h || ++frames > 60 || frames * w * h > 64_000_000) return false;
          pos += 9 + (packed & 0x80 ? 3 * 2 ** ((packed & 7) + 1) : 0) + 1;
          if (!subBlocks()) return false;
        } else return false;
      }
      if (!frames) return false;
    } else if (mime === 'image/webp') {
      if (!matchesMagic(b, 'image/webp') || b.length < 30 || b.readUInt32LE(4) + 8 !== b.length) return false;
      if (ascii(b, 12, 'VP8X')) {
        if (b[20] & 2) return false;
        w = 1 + b.readUIntLE(24, 3);
        h = 1 + b.readUIntLE(27, 3);
      } else if (ascii(b, 12, 'VP8 ') && prefix(b.subarray(23), '9d012a')) {
        w = b.readUInt16LE(26) & 0x3fff;
        h = b.readUInt16LE(28) & 0x3fff;
      } else if (ascii(b, 12, 'VP8L') && b[20] === 0x2f) {
        const n = b.readUInt32LE(21);
        w = (n & 0x3fff) + 1;
        h = ((n >>> 14) & 0x3fff) + 1;
      } else return false;
    } else return false;
    return w > 0 && h > 0 && w <= 8192 && h <= 8192 && w * h <= 16_000_000;
  } catch {
    return false;
  }
}
export async function boundedMediaPreview(adapter: FileManagerAdapter, item: FileManagerEntry, signal: AbortSignal, thumbnail: boolean): Promise<FileManagerPreview | null> {
  const ext = item.name.match(/\.([a-zA-Z0-9]+)$/)?.[1].toLowerCase() ?? '';
  const policy = Object.hasOwn(policies, ext) ? policies[ext] : undefined;
  if (!policy) return null;
  const limit = thumbnail ? Math.min(policy.limit, 1024 * 1024) : policy.limit;
  if (thumbnail && !['image/png', 'image/jpeg'].includes(policy.mime)) return null;
  const unavailable = () => ({ kind: 'unavailable' as const, reason: '文件超出本地安全预览范围，或格式及版本无法核验，请下载查看。' });
  if (!item.identity || item.size === null || item.size <= 0 || item.size > limit) return unavailable();
  // 所有带非空 identity 的 read 实现会在打开时校验对象版本；OSS/WebDAV 同时使用 If-Match。
  const read = await adapter.read(item, signal);
  try {
    if (read.size !== item.size) return unavailable();
    const data = await boundedPreview({ name: item.name, size: item.size, expectedIdentity: item.identity, actualIdentity: item.identity, read: read.stream, signal, stillCurrent: () => !signal.aborted });
    if (data.mime.startsWith('image/')) {
      if (!imagePixelLimit(Buffer.from(data.bytes), data.mime)) return unavailable();
      return { kind: 'image', mime: data.mime, base64: Buffer.from(data.bytes).toString('base64') };
    }
    return { kind: 'binary', mime: data.mime, bytes: data.bytes };
  } catch {
    return unavailable();
  } finally {
    read.stream.destroy();
  }
}
