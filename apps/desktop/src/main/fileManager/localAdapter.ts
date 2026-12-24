import { createHash, randomUUID } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { link, lstat, mkdir, open, opendir, realpath, rmdir, unlink, type FileHandle } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { FileManagerEntry, FileManagerLocation, FileManagerListing } from '@astra/shared';
import { requireIdentity, throwIfAborted, validateLocation, validateResourceName, type FileManagerAdapter } from './adapter.js';

const pageSize = 200;
const maxEntries = 20_000;
const noFollow = constants.O_NOFOLLOW ?? 0;
const invalid = () => new Error('本地文件位置无法安全核验，请重新选择来源。');
const changed = () => new Error('本地文件或目录已变化，请刷新后重试。');
function segment(name: unknown): string {
  const value = validateResourceName(name);
  // 保持所有系统一致：不接收 ADS、设备名、尾点/尾空格以及 Windows 非便携字符。
  if (/[<>:"|?*]/u.test(value) || /[. ]$/u.test(value) || /^(?:CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³]|CONIN\$|CONOUT\$)(?:\.|$)/iu.test(value) || Buffer.byteLength(value) > 255) throw invalid();
  return value;
}
function parts(location: FileManagerLocation) {
  const { container, path } = validateLocation(location);
  if (container || isAbsolute(path) || path.startsWith('/') || path.endsWith('/')) throw invalid();
  return path ? path.split('/').map(segment) : [];
}
function sameObject(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino;
}
function sameContent(a: BigIntStats, b: BigIntStats) {
  return sameObject(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs;
}
function identity(stat: BigIntStats) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}
function usableFile(stat: BigIntStats) {
  return stat.isFile() && stat.nlink === 1n;
}
function inside(root: string, file: string) {
  const rel = relative(root, file);
  return !rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep));
}
function notFound(error: unknown) {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}
async function absent(file: string) {
  try {
    await lstat(file);
  } catch (error) {
    if (notFound(error)) return;
    throw error;
  }
  throw new Error('同名文件或目录已存在，未覆盖。');
}
async function cleanupOwned(file: string, stat: BigIntStats) {
  try {
    const now = await lstat(file, { bigint: true });
    if (now.isFile() && sameObject(now, stat)) await unlink(file);
  } catch {
    /* 不删除身份不明的对象。 */
  }
}

export function createLocalFileManagerAdapter(rootPath: string): FileManagerAdapter {
  // 根目录由主进程授权，首次解析后固定实体身份；不接受渲染端提交的绝对路径。
  let rootPromise: Promise<{ path: string; stat: BigIntStats }> | undefined;
  async function root() {
    rootPromise ??= (async () => {
      if (!isAbsolute(rootPath)) throw invalid();
      const path = await realpath(rootPath);
      const stat = await lstat(path, { bigint: true });
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw invalid();
      return { path, stat };
    })();
    const base = await rootPromise;
    const current = await lstat(base.path, { bigint: true });
    if (!current.isDirectory() || current.isSymbolicLink() || !sameObject(current, base.stat) || (await realpath(base.path)) !== base.path) throw changed();
    return base;
  }
  async function resolve(location: FileManagerLocation, kind: 'directory' | 'file' | 'any' = 'any') {
    const names = parts(location),
      base = await root();
    let path = base.path,
      stat = base.stat;
    for (let index = 0; index < names.length; index++) {
      path = join(path, names[index]);
      stat = await lstat(path, { bigint: true });
      if (stat.isSymbolicLink() || !inside(base.path, path) || (await realpath(path)) !== path) throw invalid();
      if (index < names.length - 1 && !stat.isDirectory()) throw invalid();
    }
    if ((kind === 'directory' && !stat.isDirectory()) || (kind === 'file' && !usableFile(stat))) throw invalid();
    return { path, stat };
  }
  function child(parent: FileManagerLocation, name: string): FileManagerLocation {
    return { container: '', path: [...parts(parent), segment(name)].join('/') };
  }
  function parentOf(location: FileManagerLocation) {
    const names = parts(location);
    if (!names.length) throw invalid();
    return { parent: { container: '', path: names.slice(0, -1).join('/') }, name: names.at(-1)! };
  }
  async function verifyParent(parent: FileManagerLocation, expected: { path: string; stat: BigIntStats }) {
    const current = await resolve(parent, 'directory');
    if (current.path !== expected.path || !sameObject(current.stat, expected.stat)) throw changed();
  }
  async function verifyEntry(entry: FileManagerEntry) {
    if (!parts(entry.location).length) throw invalid();
    const actual = await resolve(entry.location);
    if (!actual.stat.isDirectory() && !usableFile(actual.stat)) throw invalid();
    if ((entry.kind === 'file' && !usableFile(actual.stat)) || (entry.kind === 'directory' && !actual.stat.isDirectory()) || !['file', 'directory'].includes(entry.kind)) throw invalid();
    requireIdentity(identity(actual.stat), entry.identity);
    return actual;
  }
  return {
    child,
    async list(location, cursor, signal): Promise<FileManagerListing> {
      throwIfAborted(signal);
      const dir = await resolve(location, 'directory');
      const handle = await opendir(dir.path);
      const names: string[] = [];
      for await (const item of handle) {
        throwIfAborted(signal);
        names.push(item.name);
        if (names.length > maxEntries) throw new Error('当前目录项目过多，请使用更小的授权目录。');
      }
      await verifyParent(location, dir);
      names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      const fingerprint = createHash('sha256')
        .update(JSON.stringify([dir.path, names]))
        .digest('hex');
      let offset = 0;
      if (cursor !== null) {
        const match = /^([a-f0-9]{64}):(\d{1,6})$/u.exec(cursor);
        if (!match || match[1] !== fingerprint) throw changed();
        offset = Number(match[2]);
        if (offset < 0 || offset >= names.length || offset % pageSize) throw changed();
      }
      const entries: FileManagerEntry[] = [];
      for (const name of names.slice(offset, offset + pageSize)) {
        throwIfAborted(signal);
        let locationChild: FileManagerLocation;
        try {
          locationChild = child(location, name);
        } catch {
          entries.push({ name, kind: 'other', location: { container: '', path: [...parts(location), name].join('/') }, size: null, modifiedAt: null, identity: null, canRead: false, canRename: false, canDelete: false, canCopy: false });
          continue;
        }
        let stat: BigIntStats;
        try {
          stat = await lstat(join(dir.path, name), { bigint: true });
        } catch (error) {
          if (notFound(error)) throw changed();
          throw error;
        }
        const file = usableFile(stat),
          folder = stat.isDirectory() && !stat.isSymbolicLink();
        const kind = stat.isSymbolicLink() ? 'link' : file ? 'file' : folder ? 'directory' : 'other';
        entries.push({
          name,
          kind,
          location: locationChild,
          size: file && stat.size <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(stat.size) : null,
          modifiedAt: new Date(Number(stat.mtimeMs)).toISOString(),
          identity: file || folder ? identity(stat) : null,
          canRead: file || folder,
          canRename: file,
          canDelete: file || folder,
          canCopy: file,
        });
      }
      await verifyParent(location, dir);
      return { entries, nextCursor: offset + pageSize < names.length ? `${fingerprint}:${offset + pageSize}` : null, canCreateDirectory: true, canUpload: true };
    },
    async read(entry, signal) {
      throwIfAborted(signal);
      const actual = await verifyEntry(entry);
      if (!usableFile(actual.stat)) throw invalid();
      const handle = await open(actual.path, constants.O_RDONLY | noFollow);
      try {
        const opened = await handle.stat({ bigint: true });
        if (!usableFile(opened) || identity(opened) !== identity(actual.stat)) throw changed();
        const current = await resolve(entry.location, 'file');
        if (identity(current.stat) !== identity(opened)) throw changed();
        throwIfAborted(signal);
        return { stream: handle.createReadStream({ autoClose: true, signal }), size: opened.size <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(opened.size) : null };
      } catch (error) {
        await handle.close();
        throw error;
      }
    },
    async write(location, input) {
      throwIfAborted(input.signal);
      if (!Number.isSafeInteger(input.size) || input.size < 0) throw invalid();
      const { parent, name } = parentOf(location),
        dir = await resolve(parent, 'directory'),
        target = join(dir.path, name);
      await absent(target);
      const temporary = join(dir.path, `.astra-upload-${randomUUID()}.tmp`);
      let handle: FileHandle | undefined, created: BigIntStats | undefined;
      const abort = () => input.stream.destroy();
      input.signal.addEventListener('abort', abort, { once: true });
      try {
        handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow, 0o600);
        created = await handle.stat({ bigint: true });
        if (!usableFile(created)) throw invalid();
        await verifyParent(parent, dir);
        throwIfAborted(input.signal);
        // 输入长度受约束，不缓冲整个文件；出错时临时对象仍只归属本次操作。
        let count = 0;
        for await (const raw of input.stream) {
          throwIfAborted(input.signal);
          const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
          count += bytes.length;
          if (count > input.size) throw new Error('文件大小发生变化。');
          let at = 0;
          while (at < bytes.length) {
            const result = await handle.write(bytes, at, bytes.length - at);
            if (!result.bytesWritten) throw new Error('本地写入未完成。');
            at += result.bytesWritten;
          }
        }
        throwIfAborted(input.signal);
        if (count !== input.size) throw new Error('文件大小发生变化。');
        await handle.sync();
        const final = await handle.stat({ bigint: true });
        if (!usableFile(final) || !sameObject(created, final) || final.size !== BigInt(input.size)) throw changed();
        await verifyParent(parent, dir);
        const atPath = await lstat(temporary, { bigint: true });
        if (!sameObject(atPath, final) || !usableFile(atPath)) throw changed();
        throwIfAborted(input.signal);
        await link(temporary, target);
      } finally {
        input.signal.removeEventListener('abort', abort);
        input.stream.destroy();
        await handle?.close().catch(() => undefined);
        if (created) await cleanupOwned(temporary, created);
      }
    },
    async mkdir(parent, name, signal) {
      throwIfAborted(signal);
      const dir = await resolve(parent, 'directory'),
        target = join(dir.path, segment(name));
      await verifyParent(parent, dir);
      await mkdir(target, { mode: 0o700 });
    },
    async rename(entry, name, signal) {
      throwIfAborted(signal);
      const { parent } = parentOf(entry.location),
        dir = await resolve(parent, 'directory'),
        actual = await verifyEntry(entry);
      if (!usableFile(actual.stat)) throw new Error('目录暂不支持安全无覆盖重命名。');
      const target = join(dir.path, segment(name));
      if (target === actual.path) return;
      await absent(target);
      await verifyParent(parent, dir);
      throwIfAborted(signal);
      const before = await verifyEntry(entry);
      await link(before.path, target);
      let moved = false;
      try {
        const from = await lstat(before.path, { bigint: true }),
          to = await lstat(target, { bigint: true });
        if (!sameContent(before.stat, from) || !sameContent(before.stat, to) || from.nlink !== 2n || to.nlink !== 2n) throw changed();
        await verifyParent(parent, dir);
        await unlink(before.path);
        moved = true;
      } finally {
        if (!moved) await cleanupOwned(target, before.stat);
      }
    },
    async remove(entry, signal) {
      throwIfAborted(signal);
      const { parent } = parentOf(entry.location),
        dir = await resolve(parent, 'directory');
      await verifyEntry(entry);
      await verifyParent(parent, dir);
      const actual = await verifyEntry(entry);
      throwIfAborted(signal);
      if (actual.stat.isDirectory()) await rmdir(actual.path);
      else await unlink(actual.path);
    },
  };
}
