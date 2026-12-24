/** XLSX 安全容器边界。仅核对 ZIP 记录并消毒容器；工作簿内容始终交给既有 SheetJS。 */
import { CFB } from 'xlsx';

export const planWorkbookFileLimit = 8 * 1024 * 1024;
const expandedLimit = 32 * 1024 * 1024;
const entryLimit = 16 * 1024 * 1024;
const maxEntries = 256;

function requireZip(condition: unknown): asserts condition {
  if (!condition) throw new Error('invalid');
}
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
interface ZipEntry {
  name: string;
  flag: number;
  method: number;
  crc: number;
  size: number;
  compressed: number;
  offset: number;
  data: number;
  end: number;
}
function entriesFor(bytes: Uint8Array): ZipEntry[] {
  requireZip(bytes.byteLength >= 22 && bytes.byteLength <= planWorkbookFileLimit);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (offset: number) => view.getUint16(offset, true);
  const u32 = (offset: number) => view.getUint32(offset, true);
  const end = bytes.byteLength - 22;
  // 常规 XLSX 不使用多卷、ZIP64 或尾注。拒绝不确定的二义结构。
  requireZip(u32(0) === 0x04034b50 && u32(end) === 0x06054b50 && u16(end + 4) === 0 && u16(end + 6) === 0 && u16(end + 20) === 0);
  const count = u16(end + 10),
    directorySize = u32(end + 12),
    directory = u32(end + 16);
  requireZip(count > 0 && count <= maxEntries && count === u16(end + 8) && directory + directorySize === end);
  const names = new Set<string>();
  const records: ZipEntry[] = [];
  const nameAt = (offset: number, length: number) => {
    requireZip(length > 0 && length <= 240 && offset + length <= bytes.byteLength);
    // OPC 部件使用 ASCII URI 路径，拒绝大小写重复、绝对路径和遍历。
    const name = String.fromCharCode(...bytes.subarray(offset, offset + length));
    requireZip(
      /^[\x21-\x7e]+$/u.test(name) &&
        !/[\\:%?#]/u.test(name) &&
        !name.startsWith('/') &&
        !name
          .replace(/\/$/u, '')
          .split('/')
          .some((part) => part === '.' || part === '..' || part === ''),
    );
    return name;
  };
  const verifyExtra = (offset: number, length: number) => {
    const limit = offset + length;
    while (offset < limit) {
      requireZip(offset + 4 <= limit);
      const type = u16(offset),
        size = u16(offset + 2);
      requireZip(type !== 1 && offset + 4 + size <= limit);
      offset += 4 + size;
    }
  };
  let position = directory,
    total = 0;
  for (let index = 0; index < count; index++) {
    requireZip(position + 46 <= end && u32(position) === 0x02014b50);
    const flag = u16(position + 8),
      method = u16(position + 10),
      crc = u32(position + 16),
      compressed = u32(position + 20),
      size = u32(position + 24);
    const nameLength = u16(position + 28),
      extraLength = u16(position + 30),
      commentLength = u16(position + 32),
      offset = u32(position + 42);
    requireZip(u16(position + 34) === 0 && (flag & ~0x080e) === 0 && (method === 0 || method === 8) && (method !== 0 || compressed === size));
    requireZip(position + 46 + nameLength + extraLength + commentLength <= end && size <= entryLimit && total + size <= expandedLimit);
    total += size;
    const name = nameAt(position + 46, nameLength);
    requireZip(!name.endsWith('/') || size === 0);
    requireZip(!names.has(name.toLowerCase()));
    names.add(name.toLowerCase());
    verifyExtra(position + 46 + nameLength, extraLength);
    position += 46 + nameLength + extraLength + commentLength;
    requireZip(offset + 30 <= directory && u32(offset) === 0x04034b50 && u16(offset + 6) === flag && u16(offset + 8) === method);
    const localName = u16(offset + 26),
      localExtra = u16(offset + 28),
      data = offset + 30 + localName + localExtra;
    requireZip(data + compressed <= directory && nameAt(offset + 30, localName) === name);
    verifyExtra(offset + 30 + localName, localExtra);
    let dataEnd = data + compressed;
    if (flag & 8) {
      requireZip((u32(offset + 14) === 0 || u32(offset + 14) === crc) && (u32(offset + 18) === 0 || u32(offset + 18) === compressed) && (u32(offset + 22) === 0 || u32(offset + 22) === size));
      requireZip(dataEnd + 12 <= directory);
      if (u32(dataEnd) === 0x08074b50) dataEnd += 4;
      requireZip(dataEnd + 12 <= directory && u32(dataEnd) === crc && u32(dataEnd + 4) === compressed && u32(dataEnd + 8) === size);
      dataEnd += 12;
    } else requireZip(u32(offset + 14) === crc && u32(offset + 18) === compressed && u32(offset + 22) === size);
    records.push({ name, flag, method, crc, size, compressed, offset, data, end: dataEnd });
  }
  requireZip(position === end && names.has('[content_types].xml') && names.has('xl/workbook.xml'));
  const ordered = [...records].sort((a, b) => a.offset - b.offset);
  let cursor = 0;
  for (const item of ordered) {
    requireZip(item.offset === cursor);
    cursor = item.end;
  }
  requireZip(cursor === directory);
  return records;
}

/** 实际解压尺寸受硬上限及中央目录、CRC 三重核对；未知压缩容器不会传给工作簿解析器。 */
export async function sanitizePlanWorkbookZip(bytes: Uint8Array): Promise<Uint8Array> {
  const entries = entriesFor(bytes);
  const container = CFB.utils.cfb_new();
  for (const entry of entries) {
    // 外部链接、宏、嵌入对象等不是计划导入数据。样式、共享字符串、内部关系仍交给 SheetJS。
    if (/^(xl\/(externalLinks|embeddings|activeX)\/|xl\/vbaProject\.bin$)/iu.test(entry.name)) throw new Error('unsupported');
    const compressed = bytes.slice(entry.data, entry.data + entry.compressed);
    let decoded = compressed;
    if (entry.method === 8) {
      const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      const reader = stream.getReader();
      decoded = new Uint8Array(entry.size);
      let written = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value.byteLength > decoded.byteLength - written) {
            await reader.cancel();
            throw new Error('limit');
          }
          decoded.set(value, written);
          written += value.byteLength;
        }
        requireZip(written === decoded.byteLength);
      } finally {
        reader.releaseLock();
      }
    }
    requireZip(decoded.byteLength === entry.size && crc32(decoded) === entry.crc);
    // 拒绝 DTD/实体扩展；不解析 XML，仅在交给现有解析器前排除活动声明。
    if (/\.(xml|rels)$/iu.test(entry.name)) {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(decoded);
      requireZip(!text.includes('\0') && !/<!\s*(DOCTYPE|ENTITY)\b/iu.test(text));
    }
    if (!entry.name.endsWith('/')) CFB.utils.cfb_add(container, entry.name, decoded);
  }
  return new Uint8Array(CFB.write(container, { type: 'array', fileType: 'zip', compression: false }));
}
