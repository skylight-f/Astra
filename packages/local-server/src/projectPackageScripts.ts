import { createHash } from 'node:crypto';
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import type { CommandDefinition, ProjectPackageScriptCatalog, PackageScriptManager } from '@astra/shared';

const maxManifestBytes = 1024 * 1024;
const lockfiles: Record<PackageScriptManager, string[]> = { pnpm: ['pnpm-lock.yaml'], npm: ['package-lock.json', 'npm-shrinkwrap.json'], yarn: ['yarn.lock'], bun: ['bun.lock', 'bun.lockb'] };
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
export const packageScriptCommandPrefix = 'package_script_';
const safeScriptName = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/u;
function plain(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function regular(path: string) {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}
/** 只读取项目明确登记的根下的普通文件；不递归、跟随符号链接或执行 package manager。 */
export function readProjectPackageScripts(project: { id: string; localPath: string }): ProjectPackageScriptCatalog {
  const fail = (status: ProjectPackageScriptCatalog['status'], message: string): ProjectPackageScriptCatalog => ({ status, cwd: project.localPath, scripts: [], message });
  let root: string;
  try {
    if (!isAbsolute(project.localPath)) return fail('invalid', '项目目录不是绝对路径。');
    root = resolve(project.localPath);
    if (!lstatSync(root).isDirectory() || realpathSync(root) !== root) return fail('invalid', '项目根目录无法安全核验（不跟随符号链接）。');
  } catch {
    return fail('invalid', '项目根目录不可读取。');
  }
  const path = join(root, 'package.json');
  let payload: Buffer;
  let fd: number | undefined;
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.size > maxManifestBytes) return fail('invalid', 'package.json 不是普通文件或超过 1 MiB。');
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const actual = fstatSync(fd);
    if (!actual.isFile() || actual.dev !== info.dev || actual.ino !== info.ino || actual.size > maxManifestBytes) return fail('invalid', 'package.json 已变化，请重新读取。');
    // 以文件大小和限定读取为界；读取期间文件变化则拒绝。
    const buffer = Buffer.alloc(maxManifestBytes + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const bytes = readSync(fd, buffer, offset, buffer.length - offset, null);
      if (!bytes) break;
      offset += bytes;
    }
    payload = buffer.subarray(0, offset);
    const after = fstatSync(fd);
    if (payload.length > maxManifestBytes || after.size !== actual.size || after.mtimeMs !== actual.mtimeMs || realpathSync(root) !== root || lstatSync(path).ino !== actual.ino) return fail('invalid', 'package.json 已变化，请重新读取。');
  } catch (error) {
    return fail((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'invalid', '未能安全读取项目根目录 package.json。');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  let manifest: unknown;
  try {
    manifest = JSON.parse(payload.toString('utf8').replace(/^\uFEFF/u, ''));
  } catch {
    return fail('invalid', 'package.json JSON 格式无效。');
  }
  if (!plain(manifest)) return fail('invalid', 'package.json 格式无效。');
  const lockEvidence = (Object.keys(lockfiles) as PackageScriptManager[]).flatMap((key) => lockfiles[key].filter((name) => regular(join(root, name))));
  let manager: PackageScriptManager | undefined;
  let managerSource: 'manifest' | 'lockfile' | undefined;
  if (manifest.packageManager !== undefined) {
    if (typeof manifest.packageManager !== 'string') return fail('ambiguous', 'packageManager 配置无效。');
    // 仅接受标准版本或 Corepack 完整性后缀，不将仓库提供的 URL/file: 等当作包管理器版本。
    const match = /^(pnpm|npm|yarn|bun)@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u.exec(manifest.packageManager);
    if (!match) return fail('ambiguous', 'packageManager 未声明受支持的包管理器及精确版本。');
    manager = match[1] as PackageScriptManager;
    managerSource = 'manifest';
  } else {
    const matches = (Object.keys(lockfiles) as PackageScriptManager[]).filter((key) => lockfiles[key].some((name) => lockEvidence.includes(name)));
    if (matches.length !== 1) return fail('ambiguous', matches.length ? '项目存在多种锁文件，请在 package.json 明确 packageManager。' : '未发现明确的包管理器，请配置 packageManager 或根目录锁文件。');
    manager = matches[0];
    managerSource = 'lockfile';
  }
  const identity = hash(JSON.stringify([root, hash(payload), manager, managerSource, managerSource === 'lockfile' ? lockEvidence : []]));
  const scripts: CommandDefinition[] = [];
  const entries = plain(manifest.scripts) ? Object.entries(manifest.scripts) : [];
  let skipped = 0;
  for (const [name, body] of entries) {
    if (!safeScriptName.test(name) || typeof body !== 'string' || !body.trim() || body.length > 32768 || scripts.length >= 200) {
      skipped++;
      continue;
    }
    const id = packageScriptCommandPrefix + hash(JSON.stringify([project.id, name]));
    scripts.push({
      id,
      kind: 'shell',
      scope: 'project',
      projectId: project.id,
      name,
      aliases: [],
      title: name,
      description: body,
      command: manager + ' run ' + name,
      shell: 'sh',
      parameters: [],
      timeoutSeconds: 0,
      enabled: true,
      riskFlags: { gitWrite: true, outsideProjectWrite: true, externalServiceWrite: true },
      revision: 1,
      createdAt: '1970-01-01T00:00:00.000Z',
      updatedAt: '1970-01-01T00:00:00.000Z',
      packageScript: { name, manager, manifestIdentity: identity, cwd: root },
    });
  }
  return { status: 'ready', cwd: root, manager, managerSource, scripts, skipped };
}
