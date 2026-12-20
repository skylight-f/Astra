import { createHash, randomUUID } from 'node:crypto';
import { watch, type FSWatcher } from 'node:fs';
import { access, lstat, mkdir, open, readFile, realpath, rename, rmdir, stat, unlink } from 'node:fs/promises';
import { readGitHeadFile } from '@astra/git-core';
import { assertWindowsPortablePath, publishFile, windowsSecurityRequestAsync } from '@astra/storage/platform-security';
import { invokeSourceHelper } from './nativeSourceHelper.js';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { detectSourceLanguage } from '@astra/shared';
import { filePreviewMime, filePreviewKind, filePreviewLimits } from '@astra/shared';
import type {
  CreateProjectSourceEntryInput,
  MoveProjectSourceEntryInput,
  ProjectSourceDirectorySnapshot,
  ProjectSourceContentSearchResult,
  ProjectSourceContentSearchOptions,
  ProjectSourceDocument,
  ProjectSourceEntry,
  ProjectSourceEvent,
  ProjectSourceRevision,
  ProjectSourceSearchResult,
  SaveProjectSourceFileInput,
} from '@astra/shared';

const maximumEditableBytes = filePreviewLimits.text;
const utf8Bom = Buffer.from([0xef, 0xbb, 0xbf]);
// 生成目录只供按需浏览，不应把高频外部写入放大成主进程与渲染进程之间的事件风暴。
const ignoredWatchDirectoryNames = new Set(['.git', '.tmp', 'node_modules', 'dist', 'coverage']);

export interface ProjectSourceWorkspaceServices {
  loadProjectRoot(projectId: string): Promise<string>;
  trashItem(path: string): Promise<void>;
}

export class ProjectSourceWorkspaceService {
  readonly #services: ProjectSourceWorkspaceServices;

  constructor(services: ProjectSourceWorkspaceServices) {
    this.#services = services;
  }

  async listDirectory(projectId: string, relativePath = ''): Promise<ProjectSourceDirectorySnapshot> {
    const root = await this.#projectRoot(projectId);
    const directory = await resolveExistingPath(root, relativePath, 'directory');
    const result = await invokeSourceHelper<{ entries: ProjectSourceEntry[] }>({
      operation: 'list_directory',
      root,
      relativePath: directory.relativePath,
    });
    const entries = result.entries.sort(compareEntries);
    return { relativePath: directory.relativePath, entries, ...(directory.relativePath === '' ? { worktreeRoot: root } : {}) };
  }

  async search(projectId: string, query: string): Promise<ProjectSourceSearchResult> {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    if (!normalizedQuery) return { entries: [], truncated: false };
    const root = await this.#projectRoot(projectId);
    const result = await invokeSourceHelper<ProjectSourceSearchResult>({ operation: 'search_entries', root, query });
    result.entries.sort((left, right) => left.relativePath.localeCompare(right.relativePath));
    return result;
  }

  /** 搜索项目内的路径和 UTF-8 文本内容；原生助手统一处理忽略规则、读取预算与匹配。 */
  async searchContent(projectId: string, query: string, options: ProjectSourceContentSearchOptions = {}): Promise<ProjectSourceContentSearchResult> {
    /** 专用内容搜索保留首尾空格，标题栏继续忽略输入两端空白。 */
    const needle = options.contentOnly ? query : query.trim();
    if (!needle) return { matches: [], truncated: false };
    if (needle.length > 512 || /[\r\n]/u.test(needle)) throw new TypeError('请输入不超过 512 个字符的单行搜索内容。');
    /** 已确认的项目根仍是唯一文件访问范围。 */
    const root = await this.#projectRoot(projectId);
    return invokeSourceHelper<ProjectSourceContentSearchResult>({
      operation: 'search_content',
      root,
      query: needle,
      contentOnly: options.contentOnly === true,
      caseSensitive: options.caseSensitive === true,
      wholeWord: options.wholeWord === true,
    });
  }

  /** 在项目目录边界内读取文件；图片返回只读预览，文本继续走原有编辑链路。 */
  async readFile(projectId: string, relativePath: string): Promise<ProjectSourceDocument> {
    const root = await this.#projectRoot(projectId);
    const target = await resolveExistingPath(root, relativePath);
    const targetLstat = await lstat(target.absolutePath);
    const targetStat = await stat(target.absolutePath);
    const isSymlink = targetLstat.isSymbolicLink();
    const basicRevision = revisionFromStat(targetStat.size, targetStat.mtimeMs, targetStat.ctimeMs, targetStat.ino);
    if (!targetStat.isFile()) return readOnlyDocument(target.relativePath, basicRevision, 'not_regular_file');
    /** 只读标签用文件属性识别版本，实际媒体由统一预览读取。 */
    const media = filePreviewKind(filePreviewMime(target.relativePath)) !== 'system';
    if (media || targetStat.size > maximumEditableBytes) return readOnlyDocument(target.relativePath, basicRevision, media ? 'binary' : 'too_large');
    const bytes = await readFile(target.absolutePath);
    const revision = revisionFromBytes(bytes, targetStat.mtimeMs);
    if (bytes.byteLength > maximumEditableBytes) return readOnlyDocument(target.relativePath, revision, 'too_large');
    if (bytes.includes(0)) return readOnlyDocument(target.relativePath, revision, 'binary');
    const hasBom = bytes.subarray(0, utf8Bom.length).equals(utf8Bom);
    const contentBytes = hasBom ? bytes.subarray(utf8Bom.length) : bytes;
    let rawContent: string;
    try {
      rawContent = new TextDecoder('utf-8', { fatal: true }).decode(contentBytes);
    } catch {
      return readOnlyDocument(target.relativePath, revision, 'invalid_encoding');
    }
    const eol = detectEol(rawContent);
    return {
      relativePath: target.relativePath,
      name: basename(target.relativePath),
      language: detectSourceLanguage(target.relativePath, rawContent) ?? 'text',
      content: rawContent.replace(/\r\n?|\n/gu, '\n'),
      encoding: 'utf-8',
      eol,
      hasBom,
      editable: !isSymlink,
      ...(isSymlink ? { readOnlyReason: 'symlink' as const } : {}),
      revision,
    };
  }

  /** 沿用源码窗口的工作树授权；基线缺失或历史正文无法作为 UTF-8 源码时返回空结果。 */
  async readGitBaseline(projectId: string, relativePath: string): Promise<string | null> {
    /** 授权根由当前窗口中的项目或工作树身份决定。 */
    const root = await this.#projectRoot(projectId);
    /** 与打开源码使用同一目录和路径校验。 */
    const target = await resolveExistingPath(root, relativePath, 'file');
    // 父目录的符号链接也不能将 Git 对象读取定位到管理目录。
    assertSafeRelativePath(relative(root, target.canonicalPath).split(sep).join('/'), false);
    /** 只对可编辑的普通文本文件读取历史正文。 */
    const info = await lstat(target.absolutePath);
    if (!info.isFile() || info.size > maximumEditableBytes || filePreviewKind(filePreviewMime(target.relativePath)) !== 'system') return null;
    /** 空缓冲区是 Git 已跟踪新文件的有效基线。 */
    const bytes = await readGitHeadFile(target.canonicalPath, maximumEditableBytes).catch(() => null);
    if (!bytes || bytes.includes(0)) return null;
    try {
      // 采用与源码正文相同的换行格式，工作区的 CRLF 不形成整文件变更。
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n?|\n/gu, '\n');
    } catch {
      return null;
    }
  }

  async saveFile(input: SaveProjectSourceFileInput, beforeWrite?: () => Promise<void>): Promise<ProjectSourceDocument> {
    const root = await this.#projectRoot(input.projectId);
    const target = await resolveExistingPath(root, input.relativePath, 'file');
    const targetLstat = await lstat(target.absolutePath);
    if (targetLstat.isSymbolicLink()) throw workspaceError('ASTRA_PROJECT_SOURCE_SYMLINK_READ_ONLY', '符号链接文件只能查看，不能在 Astra 中保存。');
    const currentBytes = await readFile(target.absolutePath);
    const currentStat = await stat(target.absolutePath);
    const currentRevision = revisionFromBytes(currentBytes, currentStat.mtimeMs);
    if (currentRevision.sha256 !== input.expectedRevision.sha256 || currentRevision.byteLength !== input.expectedRevision.byteLength) {
      throw workspaceError('ASTRA_PROJECT_SOURCE_CONFLICT', '文件已被外部修改，请重新加载或另存为。');
    }
    const eol = input.eol === 'crlf' ? '\r\n' : input.eol === 'cr' ? '\r' : '\n';
    const normalized = input.content.replace(/\r\n?|\n/gu, '\n').replaceAll('\n', eol);
    const body = Buffer.from(normalized, 'utf8');
    const bytes = input.hasBom ? Buffer.concat([utf8Bom, body]) : body;
    if (bytes.byteLength > maximumEditableBytes) throw workspaceError('ASTRA_PROJECT_SOURCE_TOO_LARGE', '保存后的文件超过 2 MiB 编辑上限。');
    const temporaryPath = join(dirname(target.absolutePath), `.${basename(target.absolutePath)}.${randomUUID()}.astra-tmp`);
    // 冲突与大小校验完成后才登记写入，校验失败不会被误报为写入结果未知。
    await beforeWrite?.();
    const temporary = await open(temporaryPath, 'wx', targetLstat.mode);
    try {
      await temporary.writeFile(bytes);
      await temporary.sync();
    } finally {
      await temporary.close();
    }
    try {
      await publishFile(temporaryPath, target.absolutePath, { replace: true });
    } catch (error) {
      await unlink(temporaryPath).catch(() => undefined);
      throw error;
    }
    return this.readFile(input.projectId, target.relativePath);
  }

  async createEntry(input: CreateProjectSourceEntryInput, beforeWrite?: () => Promise<void>): Promise<ProjectSourceEntry> {
    validateEntryName(input.name);
    const root = await this.#projectRoot(input.projectId);
    const parent = await resolveExistingPath(root, input.parentRelativePath, 'directory');
    const relativePath = joinRelative(parent.relativePath, input.name);
    assertSafeRelativePath(relativePath, false);
    const absolutePath = resolveLexicalPath(root, relativePath);
    await assertMissing(absolutePath);
    await beforeWrite?.();
    if (process.platform === 'win32') {
      /** 同目录候选先创建，再原生不覆盖发布；目录不能用文件句柄 fsync。 */
      const temporaryPath = join(parent.absolutePath, `.${randomUUID()}.astra-tmp`);
      try {
        if (input.kind === 'directory') {
          await mkdir(temporaryPath);
          await windowsSecurityRequestAsync({ operation: 'move-entry', source: temporaryPath, target: absolutePath });
        } else {
          /** 独占候选文件，不接触任何已有目标。 */
          const handle = await open(temporaryPath, 'wx', 0o644);
          await handle.close();
          await publishFile(temporaryPath, absolutePath, { replace: false });
        }
      } finally {
        await (input.kind === 'directory' ? rmdir(temporaryPath) : unlink(temporaryPath)).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
        });
      }
      return describeEntry(root, relativePath);
    }
    if (input.kind === 'directory') {
      await mkdir(absolutePath, { mode: 0o755 });
      await syncDirectory(absolutePath);
    } else {
      const handle = await open(absolutePath, 'wx', 0o644);
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    }
    await syncDirectory(parent.absolutePath);
    return describeEntry(root, relativePath);
  }

  async moveEntry(input: MoveProjectSourceEntryInput, beforeWrite?: () => Promise<void>): Promise<ProjectSourceEntry> {
    validateEntryName(input.targetName);
    const root = await this.#projectRoot(input.projectId);
    assertSafeRelativePath(normalizeRelativePath(input.relativePath), false);
    const source = await resolveExistingEntryPath(root, input.relativePath);
    const targetParent = await resolveExistingPath(root, input.targetParentRelativePath, 'directory');
    const targetRelativePath = joinRelative(targetParent.relativePath, input.targetName);
    assertSafeRelativePath(targetRelativePath, false);
    if (source.relativePath === targetRelativePath) return describeEntry(root, source.relativePath);
    if ((await lstat(source.absolutePath)).isDirectory() && isPathWithin(targetRelativePath, source.relativePath)) {
      throw workspaceError('ASTRA_PROJECT_SOURCE_MOVE_DESCENDANT', '目录不能移动到自身内部。');
    }
    const targetAbsolutePath = resolveLexicalPath(root, targetRelativePath);
    await assertMissing(targetAbsolutePath);
    await beforeWrite?.();
    if (process.platform === 'win32') {
      await windowsSecurityRequestAsync({ operation: 'move-entry', source: source.absolutePath, target: targetAbsolutePath });
      return describeEntry(root, targetRelativePath);
    }
    await rename(source.absolutePath, targetAbsolutePath);
    await syncDirectory(dirname(source.absolutePath));
    if (dirname(source.absolutePath) !== dirname(targetAbsolutePath)) await syncDirectory(dirname(targetAbsolutePath));
    return describeEntry(root, targetRelativePath);
  }

  async trashEntry(projectId: string, relativePath: string, beforeWrite?: () => Promise<void>): Promise<{ trashed: true; relativePath: string }> {
    const root = await this.#projectRoot(projectId);
    assertSafeRelativePath(normalizeRelativePath(relativePath), false);
    const target = await resolveExistingEntryPath(root, relativePath);
    await beforeWrite?.();
    await this.#services.trashItem(target.absolutePath);
    return { trashed: true, relativePath: target.relativePath };
  }

  async revealPath(projectId: string, relativePath: string): Promise<string> {
    const root = await this.#projectRoot(projectId);
    return (await resolveExistingEntryPath(root, relativePath)).absolutePath;
  }

  async watch(projectId: string, listener: (event: ProjectSourceEvent) => void): Promise<FSWatcher> {
    const root = await this.#projectRoot(projectId);
    return watch(root, { recursive: true }, (eventType, fileName) => {
      if (!fileName) return;
      const relativePath = fileName.split(sep).join('/');
      if (relativePath.split('/').some((segment) => ignoredWatchDirectoryNames.has(segment))) return;
      try {
        assertSafeRelativePath(relativePath, false);
      } catch {
        return;
      }
      listener({
        projectId,
        relativePath,
        parentRelativePath: dirname(relativePath) === '.' ? '' : dirname(relativePath).split(sep).join('/'),
        kind: eventType === 'change' ? 'changed' : 'unknown',
      });
    });
  }

  async #projectRoot(projectId: string): Promise<string> {
    if (!projectId.trim() || projectId.includes('\0')) throw workspaceError('ASTRA_PROJECT_SOURCE_PROJECT_REQUIRED', '项目标识无效。');
    const root = await realpath(await this.#services.loadProjectRoot(projectId));
    if (!(await stat(root)).isDirectory()) throw workspaceError('ASTRA_PROJECT_SOURCE_ROOT_INVALID', '项目目录不可用。');
    return root;
  }
}

async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function resolveExistingEntryPath(root: string, requestedPath: string): Promise<{ absolutePath: string; relativePath: string }> {
  const relativePath = normalizeRelativePath(requestedPath);
  const absolutePath = resolveLexicalPath(root, relativePath);
  const targetLstat = await lstat(absolutePath);
  // 结构操作针对链接本身，因此不跟随可能指向项目外部的符号链接。
  if (!targetLstat.isSymbolicLink()) {
    const canonicalPath = await realpath(absolutePath);
    if (!isPathWithin(canonicalPath, root, true)) throw workspaceError('ASTRA_PROJECT_SOURCE_PATH_FORBIDDEN', '路径解析到了项目目录之外。');
  }
  return { absolutePath, relativePath };
}

/** 返回源码操作使用的路径与已验证的真实路径。 */
async function resolveExistingPath(root: string, requestedPath: string, expected?: 'file' | 'directory'): Promise<{ absolutePath: string; relativePath: string; canonicalPath: string }> {
  const relativePath = normalizeRelativePath(requestedPath);
  const lexicalPath = resolveLexicalPath(root, relativePath);
  const canonicalPath = await realpath(lexicalPath);
  if (!isPathWithin(canonicalPath, root, true)) throw workspaceError('ASTRA_PROJECT_SOURCE_PATH_FORBIDDEN', '路径解析到了项目目录之外。');
  const targetStat = await stat(canonicalPath);
  if (expected === 'file' && !targetStat.isFile()) throw workspaceError('ASTRA_PROJECT_SOURCE_NOT_FILE', '目标不是普通文件。');
  if (expected === 'directory' && !targetStat.isDirectory()) throw workspaceError('ASTRA_PROJECT_SOURCE_NOT_DIRECTORY', '目标不是目录。');
  return { absolutePath: lexicalPath, relativePath, canonicalPath };
}

function resolveLexicalPath(root: string, relativePath: string): string {
  const absolutePath = resolve(root, relativePath || '.');
  if (!isPathWithin(absolutePath, root, true)) throw workspaceError('ASTRA_PROJECT_SOURCE_PATH_FORBIDDEN', '路径必须位于当前项目内。');
  return absolutePath;
}

function normalizeRelativePath(value: string): string {
  if (typeof value !== 'string' || value.includes('\0') || isAbsolute(value) || value.includes('\\')) throw workspaceError('ASTRA_PROJECT_SOURCE_PATH_INVALID', '项目文件路径无效。');
  const normalized = value
    .split('/')
    .filter((segment) => segment.length > 0)
    .join('/');
  assertSafeRelativePath(normalized, true);
  return normalized;
}

/** Windows 路径必须能无损表示，大小写别名也不能访问 Git 元数据。 */
function assertSafeRelativePath(value: string, allowRoot: boolean): void {
  if ((!allowRoot && !value) || value.includes('\0') || isAbsolute(value)) throw workspaceError('ASTRA_PROJECT_SOURCE_PATH_INVALID', '项目文件路径无效。');
  if (value && process.platform === 'win32') assertWindowsPortablePath(value);
  const segments = value.split('/').filter(Boolean);
  if (segments.some((segment) => segment === '..' || segment === '.' || (process.platform === 'win32' ? segment.toLowerCase() : segment) === '.git'))
    throw workspaceError('ASTRA_PROJECT_SOURCE_PATH_FORBIDDEN', '.git 和项目外路径不允许访问。');
}

/** 创建与重命名共用名称校验，写入前拒绝 Windows 设备名、ADS 和末尾折叠字符。 */
function validateEntryName(name: string): void {
  if (!name || name === '.' || name === '..' || (process.platform === 'win32' ? name.toLowerCase() : name) === '.git' || name.includes('/') || name.includes('\\') || name.includes('\0') || name.length > 255) {
    throw workspaceError('ASTRA_PROJECT_SOURCE_NAME_INVALID', '文件或目录名称无效。');
  }
  if (process.platform === 'win32') assertWindowsPortablePath(name);
}

async function describeEntry(root: string, relativePath: string): Promise<ProjectSourceEntry> {
  const absolutePath = resolveLexicalPath(root, relativePath);
  const entryLstat = await lstat(absolutePath);
  const kind = entryLstat.isSymbolicLink() ? 'symlink' : entryLstat.isDirectory() ? 'directory' : 'file';
  let accessible = true;
  let symlinkTargetInsideProject: boolean | undefined;
  if (kind === 'symlink') {
    try {
      symlinkTargetInsideProject = isPathWithin(await realpath(absolutePath), root, true);
      accessible = symlinkTargetInsideProject;
    } catch {
      symlinkTargetInsideProject = false;
      accessible = false;
    }
  } else {
    try {
      await access(absolutePath);
    } catch {
      accessible = false;
    }
  }
  return {
    name: basename(relativePath),
    relativePath,
    kind,
    byteLength: entryLstat.size,
    modifiedAtMs: entryLstat.mtimeMs,
    accessible,
    ...(symlinkTargetInsideProject === undefined ? {} : { symlinkTargetInsideProject }),
  };
}

function compareEntries(left: ProjectSourceEntry, right: ProjectSourceEntry): number {
  const leftDirectory = left.kind === 'directory' ? 0 : 1;
  const rightDirectory = right.kind === 'directory' ? 0 : 1;
  return leftDirectory - rightDirectory || left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' });
}

function revisionFromBytes(bytes: Buffer, modifiedAtMs: number): ProjectSourceRevision {
  return { sha256: createHash('sha256').update(bytes).digest('hex'), byteLength: bytes.byteLength, modifiedAtMs };
}

/** 为只读标签标识文件替换和内容变化，大小用字节，两个时间用毫秒。 */
function revisionFromStat(byteLength: number, modifiedAtMs: number, changedAtMs: number, inode: number): ProjectSourceRevision {
  return { sha256: createHash('sha256').update(`${inode}:${byteLength}:${modifiedAtMs}:${changedAtMs}`).digest('hex'), byteLength, modifiedAtMs };
}

function readOnlyDocument(relativePath: string, revision: ProjectSourceRevision, reason: NonNullable<ProjectSourceDocument['readOnlyReason']>): ProjectSourceDocument {
  return {
    relativePath,
    name: basename(relativePath),
    language: detectSourceLanguage(relativePath) ?? 'text',
    content: '',
    encoding: 'utf-8',
    eol: 'lf',
    hasBom: false,
    editable: false,
    readOnlyReason: reason,
    revision,
  };
}

function detectEol(content: string): ProjectSourceDocument['eol'] {
  if (content.includes('\r\n')) return 'crlf';
  if (content.includes('\r')) return 'cr';
  return 'lf';
}

function joinRelative(parent: string, name: string): string {
  return parent ? `${parent}/${name}` : name;
}

function isPathWithin(candidate: string, root: string, allowEqual = false): boolean {
  const value = relative(resolve(root), resolve(candidate));
  return (allowEqual && value === '') || (!!value && !value.startsWith('..') && !isAbsolute(value));
}

async function assertMissing(path: string): Promise<void> {
  try {
    await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  throw workspaceError('ASTRA_PROJECT_SOURCE_TARGET_EXISTS', '目标文件或目录已经存在。');
}

function workspaceError(code: string, message: string): Error {
  // Electron IPC 只保证传递 message，保留错误码供渲染层识别具体恢复方式。
  return Object.assign(new Error(`${code}: ${message}`), { code });
}
