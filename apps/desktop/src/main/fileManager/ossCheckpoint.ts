import { numberedName, reviewOssWrite, writePaused, writeSkipped, type WriteReview } from './ossWriteReview.js';
import { OssMutationBlocked } from './ossMutationGuard.js';
import { createHash, randomUUID } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, mkdir, open, realpath, readdir, link, rename, unlink, type FileHandle } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { Readable } from 'node:stream';
import { assertPrivatePathSync, ensurePrivatePathSync, publishPrivateFile, readPrivateFileSync } from '@astra/storage/platform-security';
import { ossTransferEntryLimit } from '@astra/shared';
import type { FileManagerEntry, FileManagerLocation, FileManagerTransferItem, FileManagerTransferStatus, OssVersioning } from '@astra/shared';
import type { FileManagerAdapter, OssPart, OssTransferPort } from './adapter.js';
import { throwIfAborted } from './adapter.js';

const maxParts = 10000,
  maxPart = 5 * 1024 ** 3,
  maxObject = maxParts * maxPart,
  maxItems = 100,
  maxCheckpoint = 4 * 1024 ** 2;
const noFollow = constants.O_NOFOLLOW ?? 0;
export const transferEntryLimitError = '单次传输最多支持 10,000 个 OSS 对象，请分目录选择。';
export const checkpointError = 'OSS 断点或对象身份无法核验，已保留记录；请核对来源与目标。';
export const checkpointUnknown = 'OSS 写入结果无法确认，已冻结断点；请核对远端或原目标，禁止自动重复写入。';
export const checkpointStoreError = '系统安全断点存储不可用，未继续传输。';
export const checkpointBusy = '请先取消或核对此来源的未完成断点传输。';
function fail(msg = checkpointError): never {
  throw new Error(msg);
}
type Identity = { dev: string; ino: string; size: string; mtime: string; ctime: string };
function identity(stat: BigIntStats): Identity {
  return { dev: String(stat.dev), ino: String(stat.ino), size: String(stat.size), mtime: String(stat.mtimeNs), ctime: String(stat.ctimeNs) };
}
function same(a: Identity, b: BigIntStats, content = true) {
  return a.dev === String(b.dev) && a.ino === String(b.ino) && (!content || (a.size === String(b.size) && a.mtime === String(b.mtimeNs) && a.ctime === String(b.ctimeNs)));
}
const regular = (st: BigIntStats) => st.isFile() && !st.isSymbolicLink() && st.nlink === 1n;
const missing = (err: unknown) => (err as NodeJS.ErrnoException)?.code === 'ENOENT';
function segment(name: string) {
  if (
    !name ||
    name === '.' ||
    name === '..' ||
    name.length > 255 ||
    Buffer.byteLength(name) > 255 ||
    /[\\/<>:"|?*]/u.test(name) ||
    /[. ]$/u.test(name) ||
    /^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$)/iu.test(name) ||
    Array.from(name).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  )
    fail();
  return name;
}
function relativeParts(name: string) {
  return name
    .split('/')
    .filter((part, index, all) => !(index === all.length - 1 && part === ''))
    .map(segment);
}
function safeKey(path: string) {
  if (!path || Buffer.byteLength(path) > 1023 || path.startsWith('/') || path.includes('\\') || path.split('/').some((x) => x === '.' || x === '..') || Array.from(path).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) fail();
  return path;
}
function partSize(size: number, preferredMiB = 8) {
  if (!Number.isInteger(preferredMiB) || preferredMiB < 5 || preferredMiB > 100) fail();
  if (!Number.isSafeInteger(size) || size < 0 || size > maxObject) fail();
  const part = Math.max(preferredMiB * 1024 ** 2, Math.ceil(size / maxParts / 1048576) * 1048576);
  if (part > maxPart || Math.ceil(size / part) > maxParts) fail();
  return part;
}
function validVersionId(value: unknown, immutable: boolean): value is string {
  return typeof value === 'string' && Boolean(value) && value.length <= 1024 && (!immutable || value !== 'null') && !Array.from(value).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
}
export type CheckpointBinding = { sourceId: string; configRevision: string; credentialEpoch: string };
type Phase = 'planned' | 'beginning' | 'upload-open' | 'part-writing' | 'completing' | 'download-open' | 'publishing' | 'abort-pending' | 'done' | 'cancelled' | 'failed' | 'unknown';
type LocalRef = { path: string; identity: Identity };
type Receipt = OssPart & { sha256: string };
type DownloadReceipt = { offset: number; size: number; sha256: string };
export interface OssCheckpointItem {
  view: FileManagerTransferItem;
  phase: Phase;
  local?: LocalRef;
  target?: { root: LocalRef; relative: string[] };
  entry?: FileManagerEntry;
  marker?: boolean;
  /** 历史下载必须在耐久清单中保留精确、非 null 的版本 ID，不能默认为当前对象。 */
  historicalVersionId?: string;
  uploadId?: string;
  parts: Receipt[];
  ranges: DownloadReceipt[];
  temporary?: LocalRef;
  copiedEntry?: FileManagerEntry;
  sourceAttributeDigest?: string;
  sourceDeletion?: 'pending' | 'deleting' | 'deleted' | 'unknown';
}
export interface OssCheckpoint {
  version: 1;
  id: string;
  binding: CheckpointBinding;
  direction: 'upload' | 'download' | 'copy';
  destinationBinding?: CheckpointBinding;
  move?: boolean;
  partSizeMiB?: number;
  downloadPartConcurrency?: number;
  items: OssCheckpointItem[];
}
function validatedCheckpoint(raw: unknown, id: string): OssCheckpoint {
  const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
  const bounded = (value: unknown, max: number) => typeof value === 'string' && value.length > 0 && value.length <= max && !value.includes(String.fromCharCode(0));
  const local = (value: unknown): value is LocalRef => {
    if (!record(value) || typeof value.path !== 'string' || !isAbsolute(value.path) || !record(value.identity)) return false;
    return ['dev', 'ino', 'size', 'mtime', 'ctime'].every((key) => typeof (value.identity as Record<string, unknown>)[key] === 'string' && /^-?\d{1,30}$/u.test(String((value.identity as Record<string, unknown>)[key])));
  };
  if (
    !record(raw) ||
    raw.version !== 1 ||
    raw.id !== id ||
    !record(raw.binding) ||
    !bounded(raw.binding.sourceId, 160) ||
    !bounded(raw.binding.configRevision, 128) ||
    !bounded(raw.binding.credentialEpoch, 128) ||
    !['upload', 'download', 'copy'].includes(String(raw.direction)) ||
    !Array.isArray(raw.items) ||
    !raw.items.length ||
    raw.items.length > maxItems
  )
    fail(checkpointStoreError);
  const value = raw as unknown as OssCheckpoint;
  if (value.direction === 'copy') {
    const dest = value.destinationBinding;
    if (
      !dest ||
      !bounded(dest.sourceId, 160) ||
      !bounded(dest.configRevision, 128) ||
      !bounded(dest.credentialEpoch, 128) ||
      (dest.sourceId === value.binding.sourceId && !sameBinding(dest, value.binding)) ||
      typeof value.move !== 'boolean'
    )
      fail(checkpointStoreError);
  } else if (value.destinationBinding || value.move !== undefined) fail(checkpointStoreError);

  if (value.downloadPartConcurrency !== undefined && (!Number.isInteger(value.downloadPartConcurrency) || value.downloadPartConcurrency < 1 || value.downloadPartConcurrency > 100 || value.direction !== 'download'))
    fail(checkpointStoreError);
  const ids = new Set<string>();
  let count = 0;
  for (const item of value.items) {
    const view = item.view;
    if (
      !record(item) ||
      !record(view) ||
      !validId(view.id) ||
      ids.has(view.id) ||
      !bounded(view.name, 4096) ||
      !record(view.location) ||
      !bounded(view.location.container, 63) ||
      !['planned', 'beginning', 'upload-open', 'part-writing', 'completing', 'download-open', 'publishing', 'abort-pending', 'done', 'cancelled', 'failed', 'unknown'].includes(item.phase) ||
      !['queued', 'running', 'pausing', 'paused', 'completed', 'failed', 'cancelled', 'interrupted'].includes(view.status) ||
      !Number.isSafeInteger(view.total) ||
      !Number.isSafeInteger(view.transferred) ||
      view.transferred < 0 ||
      view.transferred > view.total
    )
      fail(checkpointStoreError);
    ids.add(view.id);
    safeKey(view.location.path);
    if (item.entry?.versionId !== undefined && !validVersionId(item.entry.versionId, false)) fail(checkpointStoreError);
    if (item.historicalVersionId !== undefined && (value.direction !== 'download' || item.marker || view.location.path.endsWith('/') || !validVersionId(item.historicalVersionId, true) || item.entry?.versionId !== item.historicalVersionId))
      fail(checkpointStoreError);
    const step = partSize(view.total, value.partSizeMiB ?? 8);

    count += Math.ceil(view.total / step);
    if (count > maxParts || !Array.isArray(item.parts) || !Array.isArray(item.ranges) || item.parts.length > maxParts || item.ranges.length > maxParts) fail(checkpointStoreError);
    const sha = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
    if (value.direction === 'upload' || value.direction === 'copy') {
      if (value.direction === 'copy') {
        if (item.local || !item.entry || item.entry.kind !== 'file' || item.entry.size !== view.total || !bounded(item.entry.identity, 1024) || !bounded(item.entry.location.container, 63)) fail(checkpointStoreError);
        safeKey(item.entry.location.path);
        if (item.entry.location.container === view.location.container && (item.entry.location.path === view.location.path || value.destinationBinding?.sourceId === value.binding.sourceId)) fail(checkpointStoreError);
        if (
          item.copiedEntry &&
          (item.copiedEntry.kind !== 'file' ||
            item.copiedEntry.size !== view.total ||
            !bounded(item.copiedEntry.identity, 1024) ||
            item.copiedEntry.location.container !== view.location.container ||
            item.copiedEntry.location.path !== view.location.path)
        )
          fail(checkpointStoreError);
        if (item.phase === 'done' && !item.copiedEntry) fail(checkpointStoreError);
        if (value.move && !sha(item.sourceAttributeDigest)) fail(checkpointStoreError);
        if (item.sourceDeletion !== undefined && (!value.move || !['pending', 'deleting', 'deleted', 'unknown'].includes(item.sourceDeletion) || item.phase !== 'done')) fail(checkpointStoreError);
      }
      if (item.ranges.length || item.target || item.temporary || (value.direction === 'upload' && ((!item.marker && !local(item.local)) || (item.marker && (item.local || view.total !== 0))))) fail(checkpointStoreError);
      if (item.uploadId !== undefined && !bounded(item.uploadId, 4096)) fail(checkpointStoreError);
      if (view.total > 0 && ['upload-open', 'part-writing', 'completing', 'abort-pending'].includes(item.phase) && !item.uploadId) fail(checkpointStoreError);
      if (item.parts.length && !item.uploadId) fail(checkpointStoreError);
      let bytes = 0;
      for (const [i, part] of item.parts.entries()) {
        if (!record(part) || part.number !== i + 1 || !bounded(part.etag, 1024) || !sha(part.sha256) || part.size <= 0 || part.size !== Math.min(step, view.total - bytes)) fail(checkpointStoreError);
        bytes += part.size;
      }
      if (bytes !== view.transferred) fail(checkpointStoreError);
    } else {
      if (
        item.parts.length ||
        item.uploadId ||
        item.local ||
        !item.entry ||
        item.entry.kind !== 'file' ||
        item.entry.size !== view.total ||
        !bounded(item.entry.identity, 1024) ||
        item.entry.location.container !== view.location.container ||
        item.entry.location.path !== view.location.path ||
        !item.target ||
        !local(item.target.root) ||
        !Array.isArray(item.target.relative) ||
        !item.target.relative.length ||
        item.target.relative.length > 100
      )
        fail(checkpointStoreError);
      for (const part of item.target.relative) segment(part);
      if (item.temporary) {
        if (!local(item.temporary) || item.temporary.path !== join(item.target.root.path, ...item.target.relative.slice(0, -1), '.astra-oss-download-' + view.id)) fail(checkpointStoreError);
      } else if (item.phase === 'download-open') fail(checkpointStoreError);
      let bytes = 0;
      for (const range of item.ranges) {
        if (!record(range) || range.offset !== bytes || !sha(range.sha256) || range.size <= 0 || range.size !== Math.min(step, view.total - bytes)) fail(checkpointStoreError);
        bytes += range.size;
      }
      if (bytes !== view.transferred) fail(checkpointStoreError);
    }
  }
  return value;
}
type Cipher = { encryptCheckpoint(plain: string): Promise<Buffer>; decryptCheckpoint(cipher: Buffer): Promise<string> };
const validId = (id: string) => /^[0-9a-f-]{36}$/u.test(id);
export function createOssCheckpointStore(root: string, cipher: Cipher) {
  let folder: LocalRef | undefined;
  async function directory() {
    ensurePrivatePathSync(root, 'directory');
    const path = await realpath(root),
      stat = await lstat(path, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || (folder && !same(folder.identity, stat, false))) fail(checkpointStoreError);
    folder ??= { path, identity: identity(stat) };
    assertPrivatePathSync(folder.path, 'directory');
    return folder.path;
  }
  const name = (id: string) => {
    if (!validId(id)) fail(checkpointStoreError);
    return id + '.json';
  };
  async function get(id: string): Promise<OssCheckpoint | null> {
    const path = join(await directory(), name(id));
    let bytes: Buffer;
    try {
      bytes = readPrivateFileSync(path, maxCheckpoint);
    } catch (err) {
      if (missing(err)) return null;
      throw new Error(checkpointStoreError);
    }
    try {
      const wrapper = JSON.parse(bytes.toString('utf8'));
      if (wrapper.version !== 1 || wrapper.id !== id || typeof wrapper.ciphertext !== 'string') fail(checkpointStoreError);
      return validatedCheckpoint(JSON.parse(await cipher.decryptCheckpoint(Buffer.from(wrapper.ciphertext, 'base64'))), id);
    } catch {
      fail(checkpointStoreError);
    }
  }
  async function put(value: OssCheckpoint) {
    validatedCheckpoint(value, value.id);
    const base = await directory(),
      path = join(base, name(value.id)),
      temp = join(base, '.checkpoint-' + randomUUID());
    const encrypted = await cipher.encryptCheckpoint(JSON.stringify(value));
    if (!Buffer.isBuffer(encrypted) || !encrypted.length) fail(checkpointStoreError);
    const data = Buffer.from(JSON.stringify({ version: 1, id: value.id, ciphertext: encrypted.toString('base64') }));
    if (data.length > maxCheckpoint) fail(checkpointStoreError);
    let fd: FileHandle | undefined, owned: Identity | undefined;
    try {
      let replace = false;
      try {
        assertPrivatePathSync(path, 'file');
        replace = true;
      } catch (err) {
        if (!missing(err)) throw err;
      }
      fd = await open(temp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollow, 0o600);
      owned = identity(await fd.stat({ bigint: true }));
      await fd.writeFile(data);
      await fd.sync();
      await fd.close();
      fd = undefined;
      ensurePrivatePathSync(temp, 'file');
      await directory();
      await publishPrivateFile(temp, path, { replace });
    } finally {
      await fd?.close().catch(() => {});
      if (owned) await removeOwned(temp, owned);
    }
  }
  async function remove(id: string) {
    const path = join(await directory(), name(id));
    const value = await get(id);
    if (!value) return;
    if (value.items.some((item) => !['done', 'cancelled', 'failed', 'planned'].includes(item.phase))) fail(checkpointBusy);
    assertPrivatePathSync(path, 'file');
    await unlink(path);
  }
  return { get, put, remove };
}
async function removeOwned(path: string, ref: Identity) {
  try {
    const st = await lstat(path, { bigint: true });
    if (st.isFile() && same(ref, st, false)) await unlink(path);
  } catch {
    /* 不删无身份文件 */
  }
}
async function localFile(path: string): Promise<LocalRef> {
  if (!isAbsolute(path)) fail();
  const before = await lstat(path, { bigint: true });
  if (!regular(before) || before.size > BigInt(maxObject)) fail();
  const canonical = await realpath(path),
    actual = await lstat(canonical, { bigint: true });
  if (!regular(actual) || !same(identity(before), actual)) fail();
  return { path: canonical, identity: identity(actual) };
}
async function localDirectory(path: string): Promise<LocalRef> {
  if (!isAbsolute(path)) fail();
  const st = await lstat(path, { bigint: true });
  if (!st.isDirectory() || st.isSymbolicLink()) fail();
  const canonical = await realpath(path),
    actual = await lstat(canonical, { bigint: true });
  if (!actual.isDirectory() || !same(identity(st), actual, false)) fail();
  return { path: canonical, identity: identity(actual) };
}
async function verifyLocalDirectory(ref: LocalRef) {
  const actual = await lstat(ref.path, { bigint: true });
  if (!actual.isDirectory() || actual.isSymbolicLink() || !same(ref.identity, actual, false) || (await realpath(ref.path)) !== ref.path) fail();
}
async function verifyFile(ref: LocalRef, fd: FileHandle) {
  const stat = await fd.stat({ bigint: true }),
    actual = await lstat(ref.path, { bigint: true });
  if (!regular(stat) || !regular(actual) || !same(ref.identity, stat) || !same(ref.identity, actual) || (await realpath(ref.path)) !== ref.path) fail();
}
function newItem(name: string, location: FileManagerLocation, total: number): OssCheckpointItem {
  partSize(total);
  return { view: { id: randomUUID(), name, location, status: 'queued', transferred: 0, total }, phase: 'planned', parts: [], ranges: [] };
}
export function collisionKey(path: string) {
  return path.normalize('NFC').toLocaleLowerCase('en-US');
}
/** 每个断点独立加密，剥离整棵目录的分片数和单个断点的限制。 */
export function splitOssCheckpoint(plan: OssCheckpoint): OssCheckpoint[] {
  if (!plan.items.length || plan.items.length > ossTransferEntryLimit) fail(transferEntryLimitError);
  const chunks: OssCheckpoint[] = [];
  let count = 0;
  for (const item of plan.items) {
    const parts = Math.ceil(item.view.total / partSize(item.view.total, plan.partSizeMiB));
    let current = chunks.at(-1);
    if (!current || current.items.length >= maxItems || count + parts > maxParts) {
      current = { ...plan, id: chunks.length ? randomUUID() : plan.id, items: [] };
      chunks.push(current);
      count = 0;
    }
    current.items.push(item);
    count += parts;
  }
  return chunks;
}
export async function planOssUpload(paths: string[], directory: boolean | 'drop', location: FileManagerLocation, binding: CheckpointBinding, partSizeMiB = 8): Promise<OssCheckpoint> {
  if (!location.container || (location.path && !location.path.endsWith('/'))) fail();
  const items: OssCheckpointItem[] = [],
    seen = new Set<string>();
  function add(relative: string, local?: LocalRef, marker = false) {
    const key = safeKey(location.path + relative),
      collision = collisionKey(key);
    if (items.length >= ossTransferEntryLimit) fail(transferEntryLimitError);
    if (seen.has(collision)) fail('所选文件中有重名或仅大小写不同的目标，请分别上传。');
    seen.add(collision);
    const item = newItem(relative, { container: location.container, path: key }, local ? Number(local.identity.size) : 0);
    item.local = local;
    item.marker = marker;
    items.push(item);
  }
  let visited = 0;
  async function walk(root: LocalRef, relative: string) {
    if (++visited > ossTransferEntryLimit * 2) fail(transferEntryLimitError);
    if (relative.split('/').length > 100 || Buffer.byteLength(relative) > 1023) fail();
    await verifyLocalDirectory(root);
    const children = await readdir(root.path, { withFileTypes: true });
    if (!children.length) {
      add(relative + '/', undefined, true);
      return;
    }
    if (children.length > ossTransferEntryLimit) fail(transferEntryLimitError);
    const names = new Set<string>();
    for (const child of children) {
      const part = segment(child.name),
        collision = collisionKey(part);
      if (names.has(collision) || child.isSymbolicLink()) fail();
      names.add(collision);
      const path = join(root.path, part),
        name = relative + '/' + part;
      if (child.isDirectory()) await walk(await localDirectory(path), name);
      else if (child.isFile()) add(name, await localFile(path));
      else fail();
    }
    await verifyLocalDirectory(root);
  }
  if (!paths.length || (directory === true && paths.length !== 1)) fail();
  if (paths.length > ossTransferEntryLimit) fail(transferEntryLimitError);
  for (const path of paths) {
    if (directory === true || (directory === 'drop' && (await lstat(path)).isDirectory())) {
      const root = await localDirectory(path);
      await walk(root, segment(basename(root.path)));
    } else add(segment(basename(path)), await localFile(path));
  }
  return { version: 1, id: randomUUID(), binding, direction: 'upload', partSizeMiB, items };
}
export async function planOssDownload(
  inputs: { entry: FileManagerEntry; relative: string; historicalVersionId?: string }[],
  output: string,
  directory: boolean,
  binding: CheckpointBinding,
  partSizeMiB = 8,
  downloadPartConcurrency = 1,
): Promise<OssCheckpoint> {
  if (!Number.isInteger(downloadPartConcurrency) || downloadPartConcurrency < 1 || downloadPartConcurrency > 100) fail();
  if (!inputs.length || inputs.length > ossTransferEntryLimit || (!directory && inputs.length !== 1)) fail();
  const root = await localDirectory(directory ? output : dirname(output)),
    items: OssCheckpointItem[] = [],
    seen = new Map<string, string>(),
    parents = new Set<string>();
  for (const { entry, relative, historicalVersionId } of inputs) {
    if (historicalVersionId !== undefined && (!validVersionId(historicalVersionId, true) || entry.versionId !== historicalVersionId || entry.location.path.endsWith('/'))) fail(checkpointError);
    if (entry.size === null || !entry.identity || /^W\//iu.test(entry.identity) || entry.kind !== 'file') fail();
    const marker = entry.location.path.endsWith('/') && entry.size === 0;
    const parts = directory ? relativeParts(relative) : [segment(basename(output))];
    if (!parts.length || (!directory && marker)) fail();
    for (let i = 1; i <= parts.length; i++) {
      const key = parts.slice(0, i).join('/'),
        fold = collisionKey(key),
        prior = seen.get(fold);
      if (prior && prior !== key) fail();
      seen.set(fold, key);
      if (i < parts.length) parents.add(fold);
    }
    const item = newItem(parts.join('/'), entry.location, entry.size);
    item.target = { root, relative: parts };
    item.entry = structuredClone(entry);
    item.marker = marker;
    if (historicalVersionId !== undefined) item.historicalVersionId = historicalVersionId;
    items.push(item);
  }
  const names = new Set<string>();
  for (const item of items) {
    const key = collisionKey(item.target!.relative.join('/'));
    if (names.has(key) || (!item.marker && parents.has(key))) fail();
    names.add(key);
  }
  return { version: 1, id: randomUUID(), binding, direction: 'download', partSizeMiB, downloadPartConcurrency, items };
}
/** 只定位由当前下载断点确认完成的文件。这里不复用会创建目录的写入逻辑。 */
export async function completedDownloadPath(cp: OssCheckpoint, itemId: string) {
  const item = cp.items.find((entry) => entry.view.id === itemId);
  if (cp.direction !== 'download' || item?.phase !== 'done' || !item.target || item.view.skipped) fail();
  const { root, relative } = item.target;
  await verifyLocalDirectory(root);
  const path = join(root.path, ...relative.map(segment));
  const info = await lstat(path, { bigint: true });
  if ((await realpath(path)) !== path || (item.marker ? !info.isDirectory() : !regular(info) || info.size !== BigInt(item.view.total))) fail();
  await verifyLocalDirectory(root);
  return path;
}
async function destination(item: OssCheckpointItem) {
  const { root, relative } = item.target!;
  await verifyLocalDirectory(root);
  let parent = root.path;
  for (const part of relative.slice(0, item.marker ? undefined : -1)) {
    const path = join(parent, segment(part));
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const stat = await lstat(path, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || (await realpath(path)) !== path) fail();
    parent = path;
  }
  await verifyLocalDirectory(root);
  return item.marker ? parent : join(parent, segment(relative.at(-1)!));
}
async function existingTarget(path: string) {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if (missing(error)) return undefined;
    throw error;
  }
}
async function reviewDownload(item: OssCheckpointItem, path: string, control: Control) {
  const current = await existingTarget(path);
  if (!current) return { path };
  const choice = await control.review({
    mode: 'local',
    target: path,
    exists: true,
    canRename: true,
    canReplace: regular(current),
    size: Number(current.size),
    modified: current.mtime.toISOString(),
  });
  if (choice === 'skip') return null;
  if (choice === 'replace' && regular(current)) return { path, replace: identity(current) };
  if (choice !== 'keep-both') throw new OssMutationBlocked(writePaused);
  const relative = item.target!.relative;
  const original = relative.at(-1)!;
  for (let n = 1; n <= 1000; n++) {
    const name = segment(numberedName(original, n));
    const candidate = join(dirname(path), name);
    const key = collisionKey([...relative.slice(0, -1), name].join('/'));
    if ((await existingTarget(candidate)) || control.reserved.has(key)) continue;
    control.reserved.add(key);
    relative[relative.length - 1] = name;
    item.view.name = relative.join('/');
    return { path: candidate };
  }
  throw new OssMutationBlocked(writePaused);
}
async function checkDownloadTarget(path: string, replace?: Identity) {
  const target = await existingTarget(path);
  if (replace ? !target || !regular(target) || !same(replace, target) : Boolean(target)) throw new OssMutationBlocked('本地目标已变化，请重新确认后继续。');
}
function rangeStream(fd: FileHandle, start: number, size: number, signal: AbortSignal, hash: ReturnType<typeof createHash>): Readable {
  return Readable.from(
    (async function* () {
      let offset = 0;
      while (offset < size) {
        throwIfAborted(signal);
        const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, size - offset));
        const { bytesRead } = await fd.read(chunk, 0, chunk.length, start + offset);
        if (!bytesRead) fail();
        const bytes = chunk.subarray(0, bytesRead);
        offset += bytesRead;
        hash.update(bytes);
        yield bytes;
      }
    })(),
  );
}
async function hashRange(fd: FileHandle, start: number, size: number, signal: AbortSignal) {
  const hash = createHash('sha256'),
    stream = rangeStream(fd, start, size, signal, hash);
  for await (const chunk of stream) {
    void chunk; // 有界读取并计算摘要。
  }
  return hash.digest('hex');
}
export const checkpointCanResume = (value: OssCheckpoint) => value.items.every((item) => ['planned', 'upload-open', 'download-open', 'done', 'cancelled', 'failed'].includes(item.phase));
export const checkpointCanClear = (value: OssCheckpoint) => value.items.every((item) => ['planned', 'done', 'cancelled', 'failed'].includes(item.phase) && !['deleting', 'unknown'].includes(item.sourceDeletion ?? ''));
export const checkpointItems = (value: OssCheckpoint) => value.items.map((item) => ({ ...structuredClone(item.view), ...(item.sourceDeletion ? { sourceDeletion: item.sourceDeletion } : {}) }));
export function checkpointTotal(value: OssCheckpoint) {
  const total = value.items.reduce((sum, item) => sum + item.view.total, 0);
  if (!Number.isSafeInteger(total)) fail();
  return total;
}
export function sameBinding(left: CheckpointBinding, right: CheckpointBinding) {
  return left.sourceId === right.sourceId && left.configRevision === right.configRevision && left.credentialEpoch === right.credentialEpoch;
}
type Control = { review: WriteReview; reserved: Set<string>; signal: AbortSignal; pause: () => boolean; cancel: () => boolean; save: () => Promise<void> };
const rangeLimit = 32;
let activeRanges = 0;
const rangeWaiters = new Set<() => void>();
async function acquireRange(signal: AbortSignal): Promise<() => void> {
  while (activeRanges >= rangeLimit) {
    throwIfAborted(signal);
    await new Promise<void>((resolve, reject) => {
      const wake = () => {
        signal.removeEventListener('abort', abort);
        rangeWaiters.delete(wake);
        resolve();
      };
      const abort = () => {
        rangeWaiters.delete(wake);
        reject(new Error('操作已取消。'));
      };
      rangeWaiters.add(wake);
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    });
  }
  throwIfAborted(signal);
  activeRanges++;
  return () => {
    activeRanges--;
    for (const wake of [...rangeWaiters]) wake();
  };
}
/** 同组多个真实网络 Range；只在唯一 owned FD 上串行、显式定位写。 */
async function downloadRangeGroup(fd: FileHandle, entry: FileManagerEntry, offset: number, total: number, step: number, parallel: number, port: NonNullable<FileManagerAdapter['ossTransfer']>, signal: AbortSignal) {
  const group = new AbortController();
  const abort = () => group.abort();
  if (signal.aborted) abort();
  else signal.addEventListener('abort', abort, { once: true });
  let writes: Promise<void> = Promise.resolve();
  function writeAt(bytes: Buffer, position: number) {
    const write = writes.then(async () => {
      throwIfAborted(group.signal);
      let count = 0;
      while (count < bytes.length) {
        const { bytesWritten } = await fd.write(bytes, count, bytes.length - count, position + count);
        if (!bytesWritten) fail();
        count += bytesWritten;
      }
    });
    writes = write.catch(() => {});
    return write;
  }
  const requests: { offset: number; size: number }[] = [];
  let next = offset;
  while (next < total && requests.length < Math.min(parallel, rangeLimit)) {
    const size = Math.min(step, total - next);
    requests.push({ offset: next, size });
    next += size;
  }
  const results = await Promise.allSettled(
    requests.map(async (range): Promise<DownloadReceipt> => {
      let stream: Readable | undefined;
      let release: (() => void) | undefined;
      try {
        release = await acquireRange(group.signal);
        throwIfAborted(group.signal);
        const read = await port.readRange(entry, range.offset, range.offset + range.size - 1, group.signal);
        stream = read.stream;
        if (read.size !== range.size) fail();
        const hash = createHash('sha256');
        let received = 0;
        for await (const raw of stream) {
          throwIfAborted(group.signal);
          const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
          if (received + bytes.length > range.size) fail();
          // 每个流只等待当前 chunk 写入；不把分片全部读入内存。
          await writeAt(bytes, range.offset + received);
          hash.update(bytes);
          received += bytes.length;
        }
        if (received !== range.size) fail();
        return { ...range, sha256: hash.digest('hex') };
      } catch (error) {
        group.abort();
        throw error;
      } finally {
        stream?.destroy();
        release?.();
      }
    }),
  );
  signal.removeEventListener('abort', abort);
  await writes;
  const confirmed: DownloadReceipt[] = [];
  for (const result of results) {
    if (result.status !== 'fulfilled') break;
    confirmed.push(result.value);
  }
  return { confirmed, failed: results.some((result) => result.status === 'rejected') };
}
async function prepareUpload(item: OssCheckpointItem, port: OssTransferPort, control: Control) {
  const check = await reviewOssWrite(port, item.view.location, control.signal, control.review, !item.uploadId, control.reserved);
  if (control.cancel() || control.pause()) throw new OssMutationBlocked(writePaused);
  if (check) {
    if (check.location.path !== item.view.location.path) {
      item.view.location = check.location;
      item.view.name = check.location.path;
      await control.save();
    }
    return check;
  }
  if (item.uploadId) {
    item.phase = 'abort-pending';
    await control.save();
    await port.abortUpload(item.view.location, item.uploadId, control.signal);
  }
  await skipItem(item, control);
  return null;
}
async function skipItem(item: OssCheckpointItem, control: Control) {
  item.phase = 'cancelled';
  item.view.status = 'cancelled';
  item.view.skipped = true;
  item.view.error = writeSkipped;
  await control.save();
}
export async function executeOssCheckpoint(value: OssCheckpoint, adapter: FileManagerAdapter, control: Control): Promise<'completed' | 'paused' | 'cancelled' | 'interrupted' | 'failed'> {
  const port = adapter.ossTransfer;
  if (!port || !checkpointCanResume(value)) return 'interrupted';
  const signal = control.signal;
  async function save(item: OssCheckpointItem, phase?: Phase, status?: FileManagerTransferStatus) {
    if (phase) item.phase = phase;
    if (status) item.view.status = status;
    await control.save();
  }
  async function verifyParts(item: OssCheckpointItem) {
    if (!item.uploadId) fail();
    let cursor: number | null = null,
      index = 0,
      pages = 0;
    do {
      if (++pages > 11) fail();
      const page = await port!.listParts(item.view.location, item.uploadId, cursor, signal);
      for (const part of page.parts) {
        const expected = item.parts[index++];
        if (!expected || part.number !== expected.number || part.etag !== expected.etag || part.size !== expected.size) fail();
      }
      if (page.nextCursor !== null && page.nextCursor <= (cursor ?? 0)) fail();
      cursor = page.nextCursor;
    } while (cursor !== null);
    if (index !== item.parts.length) fail();
  }
  async function cancelAll() {
    for (const item of value.items) {
      if (['done', 'cancelled', 'failed'].includes(item.phase)) continue;
      if (item.phase === 'upload-open' && item.uploadId) {
        await save(item, 'abort-pending', 'running');
        await port!.abortUpload(item.view.location, item.uploadId, signal);
      } else if (item.phase === 'download-open' && item.temporary) {
        const target = item.target!;
        await verifyLocalDirectory(target.root);
        const expected = join(target.root.path, ...target.relative.slice(0, -1), '.astra-oss-download-' + item.view.id);
        if (item.temporary.path !== expected || (await realpath(dirname(expected))) !== dirname(expected)) fail();
        const stat = await lstat(item.temporary.path, { bigint: true });
        if (!same(item.temporary.identity, stat, false)) fail();
        await removeOwned(item.temporary.path, item.temporary.identity);
      } else if (item.phase !== 'planned') fail(checkpointUnknown);
      await save(item, 'cancelled', 'cancelled');
    }
    return 'cancelled' as const;
  }
  let current: OssCheckpointItem | undefined;
  try {
    for (const item of value.items) {
      current = item;
      if (['done', 'cancelled', 'failed'].includes(item.phase)) continue;
      if (control.cancel()) return await cancelAll();
      if (control.pause()) {
        await save(item, undefined, 'paused');
        return 'paused';
      }
      throwIfAborted(signal);
      delete item.view.error;
      await save(item, undefined, 'running');
      try {
        if (value.direction === 'upload') {
          const check = await prepareUpload(item, port, control);
          if (!check) continue;
          if (item.marker) {
            await save(item, 'completing');
            await adapter.write(item.view.location, { stream: Readable.from([]), size: 0, signal, ossCheck: check });
            await save(item, 'done', 'completed');
            continue;
          }
          const ref = item.local!;
          const fd = await open(ref.path, constants.O_RDONLY | noFollow),
            size = item.view.total;
          try {
            await verifyFile(ref, fd);
            if (!size) {
              await save(item, 'completing');
              await adapter.write(item.view.location, { stream: Readable.from([]), size: 0, signal, ossCheck: check });
              await verifyFile(ref, fd);
              await save(item, 'done', 'completed');
              continue;
            }
            if (item.phase === 'planned') {
              await save(item, 'beginning');
              item.uploadId = await port.beginUpload(item.view.location, signal, check);
              await save(item, 'upload-open');
            }
            await verifyParts(item);
            let offset = 0;
            const step = partSize(size, value.partSizeMiB ?? 8);
            for (const prior of item.parts) {
              if (prior.size !== Math.min(step, size - offset) || (await hashRange(fd, offset, prior.size, signal)) !== prior.sha256) fail();
              offset += prior.size;
            }
            while (offset < size) {
              if (control.cancel()) return await cancelAll();
              if (control.pause()) {
                await save(item, undefined, 'paused');
                return 'paused';
              }
              await verifyFile(ref, fd);
              const length = Math.min(step, size - offset),
                sha = await hashRange(fd, offset, length, signal),
                hash = createHash('sha256');
              await save(item, 'part-writing');
              const stream = rangeStream(fd, offset, length, signal, hash);
              try {
                const receipt = await port.uploadPart(item.view.location, item.uploadId!, item.parts.length + 1, stream, length, signal);
                if (receipt.size !== length || receipt.number !== item.parts.length + 1 || hash.digest('hex') !== sha) fail();
                item.parts.push({ ...receipt, sha256: sha });
              } finally {
                stream.destroy();
              }
              await verifyFile(ref, fd);
              offset += length;
              item.view.transferred = offset;
              await save(item, 'upload-open');
            }
            if (control.cancel()) return await cancelAll();
            if (control.pause()) {
              await save(item, undefined, 'paused');
              return 'paused';
            }
            await verifyFile(ref, fd);
            await save(item, 'completing');
            const receipt = await port.completeUpload(item.view.location, item.uploadId!, item.parts, signal, check);
            if (receipt.entry.identity === null || receipt.entry.size !== size || receipt.entry.location.path !== item.view.location.path || receipt.entry.location.container !== item.view.location.container) fail();
            await save(item, 'done', 'completed');
          } finally {
            await fd.close();
          }
        } else {
          if (item.marker) {
            const read = await adapter.read(item.entry!, signal);
            try {
              for await (const data of read.stream) if (Buffer.byteLength(data)) fail();
            } finally {
              read.stream.destroy();
            }
          }
          const initialPath = await destination(item);
          if (item.marker) {
            await save(item, 'done', 'completed');
            continue;
          }
          const reviewed = await reviewDownload(item, initialPath, control);
          if (control.cancel()) return await cancelAll();
          if (control.pause()) {
            await save(item, undefined, 'paused');
            return 'paused';
          }
          if (!reviewed) {
            if (item.temporary) {
              const expected = join(dirname(initialPath), '.astra-oss-download-' + item.view.id);
              if (item.temporary.path !== expected) fail();
              await removeOwned(expected, item.temporary.identity);
            }
            await skipItem(item, control);
            continue;
          }
          const { path, replace } = reviewed;
          const total = item.view.total,
            entry = item.entry!;
          if (item.phase === 'planned') {
            const tempPath = join(dirname(path), '.astra-oss-download-' + item.view.id);
            await save(item, 'publishing');
            const fd = await open(tempPath, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | noFollow, 0o600);
            try {
              item.temporary = { path: tempPath, identity: identity(await fd.stat({ bigint: true })) };
              await fd.sync();
              await save(item, 'download-open');
            } finally {
              await fd.close();
            }
          }
          await checkDownloadTarget(path, replace);
          const temporary = item.temporary!;
          const fd = await open(temporary.path, constants.O_RDWR | noFollow);
          try {
            const stat = await fd.stat({ bigint: true }),
              atPath = await lstat(temporary.path, { bigint: true });
            if (!regular(stat) || !same(temporary.identity, stat, false) || !same(temporary.identity, atPath, false)) fail();
            let offset = 0;
            for (const range of item.ranges) {
              if (range.offset !== offset || (await hashRange(fd, offset, range.size, signal)) !== range.sha256) fail();
              offset += range.size;
            }
            if (stat.size < BigInt(offset)) fail();
            if (stat.size > BigInt(offset)) {
              await fd.truncate(offset);
              await fd.sync();
            }
            if (!total) {
              const read = await adapter.read(entry, signal);
              try {
                for await (const chunk of read.stream) if (Buffer.byteLength(chunk)) fail();
              } finally {
                read.stream.destroy();
              }
            }
            while (offset < total) {
              if (control.cancel()) {
                await fd.close();
                return await cancelAll();
              }
              if (control.pause()) {
                await save(item, undefined, 'paused');
                return 'paused';
              }
              const group = await downloadRangeGroup(fd, entry, offset, total, partSize(total, value.partSizeMiB ?? 8), value.downloadPartConcurrency ?? 1, port, signal);
              if (group.confirmed.length) {
                // 即使后段先抵达也只提交从当前offset连续无缺口的已核验区间。
                await fd.sync();
                for (const receipt of group.confirmed) {
                  item.ranges.push(receipt);
                  offset += receipt.size;
                }
                item.view.transferred = offset;
                await save(item, 'download-open');
              }
              if (group.failed) {
                if (control.cancel() && !signal.aborted) {
                  await fd.close();
                  return await cancelAll();
                }
                fail();
              }
            }
            if (control.cancel()) {
              await fd.close();
              return await cancelAll();
            }
            if (control.pause()) {
              await save(item, undefined, 'paused');
              return 'paused';
            }
            const final = await fd.stat({ bigint: true });
            if (!same(temporary.identity, final, false) || final.size !== BigInt(total)) fail();
            await fd.sync();
            if ((await destination(item)) !== path) fail();
            await checkDownloadTarget(path, replace);
            const before = await lstat(temporary.path, { bigint: true });
            if (!same(temporary.identity, before, false)) fail();
            await save(item, 'publishing');
            await checkDownloadTarget(path, replace);
            if (replace) await rename(temporary.path, path);
            else await link(temporary.path, path);
            await save(item, 'done', 'completed');
            if (!replace) await removeOwned(temporary.path, temporary.identity);
          } finally {
            await fd.close().catch(() => {});
          }
        }
      } catch (error) {
        // 确认被拒绝或写入冲突时，没有已生效的写入。保留已核验的分片，响应等待期间的取消请求。
        if (error instanceof OssMutationBlocked) {
          item.view.error = error.message;
          await save(item, item.temporary ? 'download-open' : item.uploadId ? 'upload-open' : 'planned', 'paused');
          if (control.cancel()) return await cancelAll();
          return 'paused';
        }
        // 在任何远端写或本地临时文件创建前的确定失败，不会阻塞其余项目。
        if (item.phase === 'planned' && !control.cancel() && !signal.aborted) {
          item.view.error = error instanceof Error && error.message === '同名文件或目录已存在，未覆盖。' ? error.message : checkpointError;
          await save(item, 'failed', 'failed');
          continue;
        }
        throw error;
      }
    }
    return value.items.some((item) => item.phase === 'failed') ? 'failed' : 'completed';
  } catch {
    const uncertain = value.items.find((item) => !['planned', 'download-open', 'upload-open', 'done', 'cancelled', 'failed'].includes(item.phase));
    if (uncertain) {
      uncertain.phase = 'unknown';
      uncertain.view.status = 'interrupted';
      uncertain.view.error = checkpointUnknown;
      await control.save().catch(() => {});
      return 'interrupted';
    }
    if (current && !['done', 'failed', 'cancelled'].includes(current.phase)) {
      current.view.status = 'paused';
      current.view.error = checkpointError;
      await control.save().catch(() => {});
    }
    return 'paused';
  }
}

export function planOssCopy(
  inputs: { entry: FileManagerEntry; relative: string; attributeDigest?: string }[],
  destination: FileManagerLocation,
  binding: CheckpointBinding,
  destinationBinding: CheckpointBinding,
  move: boolean,
  partSizeMiB: number,
): OssCheckpoint {
  if (
    !destination.container ||
    (destination.path && !destination.path.endsWith('/')) ||
    !inputs.length ||
    inputs.length > ossTransferEntryLimit ||
    (binding.sourceId === destinationBinding.sourceId && !sameBinding(binding, destinationBinding))
  )
    fail();
  const keys = new Set<string>();
  const sourceKeys = new Set(inputs.filter(({ entry }) => entry.location.container === destination.container).map(({ entry }) => entry.location.path));
  if (binding.sourceId === destinationBinding.sourceId && sourceKeys.size) fail();
  const items = inputs.map(({ entry, relative, attributeDigest }) => {
    if (entry.kind !== 'file' || entry.size === null || !entry.identity || /^W\//iu.test(entry.identity) || (move && (!attributeDigest || !/^[a-f0-9]{64}$/u.test(attributeDigest)))) fail();
    const path = safeKey(destination.path + relative),
      folded = collisionKey(path);
    if (keys.has(folded) || sourceKeys.has(path)) fail();
    keys.add(folded);
    // Object keys are kept exact. Directory markers are zero-byte objects.
    return { ...newItem(relative, { container: destination.container, path }, entry.size), entry: structuredClone(entry), ...(attributeDigest ? { sourceAttributeDigest: attributeDigest } : {}) };
  });
  return { version: 1, id: randomUUID(), binding, destinationBinding, direction: 'copy', move, partSizeMiB, items };
}
async function hashRemote(adapter: FileManagerAdapter, entry: FileManagerEntry, start: number, length: number, signal: AbortSignal): Promise<string> {
  const result = length === 0 ? await adapter.read(entry, signal) : await adapter.ossTransfer!.readRange(entry, start, start + length - 1, signal);
  const hash = createHash('sha256');
  let bytes = 0;
  try {
    if (result.size !== length) fail();
    for await (const chunk of result.stream) {
      throwIfAborted(signal);
      bytes += Buffer.byteLength(chunk);
      if (bytes > length) fail();
      hash.update(chunk);
    }
    if (bytes !== length) fail();
    return hash.digest('hex');
  } finally {
    result.stream.destroy();
  }
}
async function verifyCopiedObject(item: OssCheckpointItem, dst: FileManagerAdapter, signal: AbortSignal) {
  const entry = item.copiedEntry;
  if (!entry || !dst.ossTransfer?.stat) fail();
  const actual = await dst.ossTransfer.stat(entry.location, signal);
  if (actual.identity !== entry.identity || actual.size !== entry.size || actual.versionId !== entry.versionId) fail();
  let offset = 0;
  for (const part of item.parts) {
    if ((await hashRemote(dst, actual, offset, part.size, signal)) !== part.sha256) fail();
    offset += part.size;
  }
  if (offset !== item.view.total) fail();
  if (!offset) await hashRemote(dst, actual, 0, 0, signal);
}
export const checkpointMoveReview = (cp: OssCheckpoint) =>
  cp.direction === 'copy' &&
  cp.move === true &&
  cp.items.every((item) => item.phase === 'done' || (item.phase === 'cancelled' && item.view.skipped)) &&
  cp.items.some((item) => item.sourceDeletion === 'pending') &&
  cp.items.every((item) => (item.phase === 'cancelled' && item.view.skipped) || ['pending', 'deleted'].includes(item.sourceDeletion ?? ''));
/** Explicit two-stage move: independently re-read all destinations BEFORE any source mutation. */
export async function confirmOssCopyMove(cp: OssCheckpoint, src: FileManagerAdapter, dst: FileManagerAdapter, signal: AbortSignal, save: () => Promise<void>): Promise<void> {
  if (!checkpointMoveReview(cp) || !src.manage || !src.ossTransfer?.stat || !src.ossTransfer.attributeDigest) fail();
  const pending = cp.items.filter((item) => item.sourceDeletion === 'pending');
  const operations: Array<{ item: OssCheckpointItem; mode: OssVersioning }> = [];
  for (const item of pending) {
    await verifyCopiedObject(item, dst, signal);
    const source = item.entry!,
      actual = await src.ossTransfer.stat(source.location, signal);
    if (actual.identity !== source.identity || actual.size !== source.size || source.versionId !== actual.versionId || (await src.ossTransfer.attributeDigest(source, signal)) !== item.sourceAttributeDigest) fail();
    let offset = 0;
    for (const part of item.parts) {
      if ((await hashRemote(src, source, offset, part.size, signal)) !== part.sha256) fail();
      offset += part.size;
    }
    if (!item.view.total) await hashRemote(src, source, 0, 0, signal);
    const { versioning } = await src.ossTransfer.bucketState(source.location.container, signal);
    operations.push({ item, mode: versioning });
  }
  for (const { item, mode } of operations) {
    // Never retry after a possibly sent deletion; preserve exact per-item outcome.
    await verifyCopiedObject(item, dst, signal);
    const source = await src.ossTransfer!.stat!(item.entry!.location, signal);
    if (source.identity !== item.entry!.identity || source.size !== item.entry!.size || source.versionId !== item.entry!.versionId || (await src.ossTransfer.attributeDigest(item.entry!, signal)) !== item.sourceAttributeDigest) fail();
    item.sourceDeletion = 'deleting';
    await save();
    try {
      const result = await src.manage!({ kind: mode === 'enabled' ? 'hide-versioned' : 'delete', entry: item.entry!, confirmed: true, acceptNonAtomic: true }, signal, { deletion: mode });
      if (result.kind !== 'mutation' || result.status !== 'completed') fail(checkpointUnknown);
      item.sourceDeletion = 'deleted';
      await save();
    } catch (error) {
      if (error instanceof OssMutationBlocked) {
        item.sourceDeletion = 'pending';
        await save();
        throw error;
      }
      item.sourceDeletion = 'unknown';
      await save().catch(() => {});
      fail(checkpointUnknown);
    }
  }
}
export async function executeOssCopyCheckpoint(value: OssCheckpoint, src: FileManagerAdapter, dst: FileManagerAdapter, control: Control): Promise<'completed' | 'paused' | 'cancelled' | 'interrupted' | 'failed'> {
  if (value.direction !== 'copy' || !src.ossTransfer || !dst.ossTransfer?.stat || !checkpointCanResume(value)) return 'interrupted';
  const port = dst.ossTransfer,
    signal = control.signal;
  let item: OssCheckpointItem | undefined;
  async function save(phase?: Phase, status?: FileManagerTransferStatus) {
    if (phase) item!.phase = phase;
    if (status) item!.view.status = status;
    await control.save();
  }
  async function cancelAll() {
    for (const candidate of value.items) {
      if (['done', 'cancelled', 'failed'].includes(candidate.phase)) continue;
      item = candidate;
      if (candidate.phase === 'upload-open' && candidate.uploadId) {
        await save('abort-pending');
        await port.abortUpload(candidate.view.location, candidate.uploadId, signal);
      } else if (candidate.phase !== 'planned') fail(checkpointUnknown);
      await save('cancelled', 'cancelled');
    }
    return 'cancelled' as const;
  }
  try {
    for (const current of value.items) {
      item = current;
      if (['done', 'cancelled', 'failed'].includes(item.phase)) continue;
      if (control.cancel()) return await cancelAll();
      if (control.pause()) {
        await save(undefined, 'paused');
        return 'paused';
      }
      const source = item.entry!,
        size = item.view.total,
        step = partSize(size, value.partSizeMiB ?? 8);
      const before = await src.ossTransfer.stat?.(source.location, signal);
      if (!before || before.identity !== source.identity || before.size !== source.size || before.versionId !== source.versionId) fail();
      delete item.view.error;
      await save(undefined, 'running');
      const check = await prepareUpload(item, port, control);
      if (!check) continue;
      if (!size) {
        await hashRemote(src, source, 0, 0, signal);
        await save('completing');
        await dst.write(item.view.location, { stream: Readable.from([]), size: 0, signal, ossCheck: check });
        item.copiedEntry = await port.stat!(item.view.location, signal);
      } else {
        if (item.phase === 'planned') {
          await save('beginning');
          item.uploadId = await port.beginUpload(item.view.location, signal, check);
          await save('upload-open');
        }
        let cursor: number | null = null,
          index = 0,
          pages = 0;
        do {
          if (++pages > 11) fail();
          const listed = await port.listParts(item.view.location, item.uploadId!, cursor, signal);
          for (const remote of listed.parts) {
            const prior = item.parts[index++];
            if (!prior || prior.number !== remote.number || prior.etag !== remote.etag || prior.size !== remote.size) fail();
          }
          if (listed.nextCursor !== null && listed.nextCursor <= (cursor ?? 0)) fail();
          cursor = listed.nextCursor;
        } while (cursor !== null);
        if (index !== item.parts.length) fail();
        let offset = 0;
        for (const prior of item.parts) {
          if ((await hashRemote(src, source, offset, prior.size, signal)) !== prior.sha256) fail();
          offset += prior.size;
        }
        while (offset < size) {
          if (control.cancel()) return await cancelAll();
          if (control.pause()) {
            await save(undefined, 'paused');
            return 'paused';
          }
          const length = Math.min(step, size - offset);
          const read = await src.ossTransfer.readRange(source, offset, offset + length - 1, signal);
          if (read.size !== length) {
            read.stream.destroy();
            fail();
          }
          const hash = createHash('sha256');
          let transferred = 0;
          const stream = Readable.from(
            (async function* () {
              for await (const chunk of read.stream) {
                throwIfAborted(signal);
                transferred += Buffer.byteLength(chunk);
                if (transferred > length) fail();
                hash.update(chunk);
                yield chunk;
              }
              if (transferred !== length) fail();
            })(),
          );
          try {
            await save('part-writing');
            const part = await port.uploadPart(item.view.location, item.uploadId!, item.parts.length + 1, stream, length, signal);
            if (part.number !== item.parts.length + 1 || part.size !== length || transferred !== length) fail();
            item.parts.push({ ...part, sha256: hash.digest('hex') });
          } finally {
            stream.destroy();
            read.stream.destroy();
          }
          offset += length;
          item.view.transferred = offset;
          await save('upload-open');
        }
        if (control.cancel()) return await cancelAll();
        if (control.pause()) {
          await save(undefined, 'paused');
          return 'paused';
        }
        await save('completing');
        item.copiedEntry = (await port.completeUpload(item.view.location, item.uploadId!, item.parts, signal, check)).entry;
      }
      await verifyCopiedObject(item, dst, signal);
      if (value.move) item.sourceDeletion = 'pending';
      await save('done', 'completed');
    }
    return value.items.some((item) => item.phase === 'failed') ? 'failed' : 'completed';
  } catch (error) {
    if (item && error instanceof OssMutationBlocked) {
      item.view.error = error.message;
      await save(item.uploadId ? 'upload-open' : 'planned', 'paused');
      if (control.cancel()) return await cancelAll();
      return 'paused';
    }
    if (item && !['planned', 'upload-open', 'done', 'cancelled', 'failed'].includes(item.phase)) {
      item.phase = 'unknown';
      item.view.status = 'interrupted';
      item.view.error = checkpointUnknown;
      await control.save().catch(() => {});
      return 'interrupted';
    }
    if (item) {
      item.view.status = 'paused';
      item.view.error = checkpointError;
      await control.save().catch(() => {});
    }
    return 'paused';
  }
}
