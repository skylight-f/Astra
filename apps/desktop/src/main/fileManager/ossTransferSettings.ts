import { randomUUID } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, realpath, unlink, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { assertPrivatePathSync, ensurePrivatePathSync, publishPrivateFile, readPrivateFileSync } from '@astra/storage/platform-security';
import type { OssTransferSettings, OssTransferSettingsView } from '@astra/shared';

export const invalidTransferSettings = 'OSS 传输设置无效：任务并发1–10、分片并发1–100，分片5–100 MiB，每页30–1000，超时15–180秒。';
export const transferSettingsStorageError = 'OSS 传输设置无法保存或读取，请重启后核对，原设置未自动改写。';
export const defaultOssTransferSettings: Readonly<OssTransferSettings> = { uploadConcurrency: 3, downloadConcurrency: 1, downloadPartConcurrency: 2, partSizeMiB: 10, objectsPerPage: 100, requestTimeoutSeconds: 60 };
export function decodeOssTransferSettings(raw: unknown): OssTransferSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(invalidTransferSettings);
  const x = raw as Record<string, unknown>;
  const limits = { uploadConcurrency: [1, 10], downloadConcurrency: [1, 10], downloadPartConcurrency: [1, 100], partSizeMiB: [5, 100], objectsPerPage: [30, 1000], requestTimeoutSeconds: [15, 180] } as const;
  if (Object.keys(x).length !== Object.keys(limits).length || Object.keys(x).some((key) => !Object.hasOwn(limits, key))) throw new Error(invalidTransferSettings);
  for (const [name, [min, max]] of Object.entries(limits)) {
    const value = x[name];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new Error(invalidTransferSettings);
  }
  return {
    uploadConcurrency: Number(x.uploadConcurrency),
    downloadConcurrency: Number(x.downloadConcurrency),
    downloadPartConcurrency: Number(x.downloadPartConcurrency),
    partSizeMiB: Number(x.partSizeMiB),
    objectsPerPage: Number(x.objectsPerPage),
    requestTimeoutSeconds: Number(x.requestTimeoutSeconds),
  };
}
export function transferSettingsView(settings: OssTransferSettings): OssTransferSettingsView {
  return { kind: 'oss-transfer-settings', ...settings, effective: { maxActiveJobs: 10, maxDownloadRangesPerJob: Math.min(settings.downloadPartConcurrency, 32) } };
}
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
export function createOssTransferSettingsStore(root: string) {
  let owned: { path: string; stat: BigIntStats } | undefined;
  async function directory() {
    ensurePrivatePathSync(root, 'directory');
    const path = await realpath(root),
      stat = await lstat(path, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || (owned && (owned.path !== path || owned.stat.dev !== stat.dev || owned.stat.ino !== stat.ino))) throw new Error(transferSettingsStorageError);
    owned ??= { path, stat };
    assertPrivatePathSync(path, 'directory');
    return path;
  }
  async function read() {
    const file = join(await directory(), 'oss-transfer-settings.json');
    try {
      const raw = JSON.parse(readPrivateFileSync(file, 4096).toString('utf8'));
      if (raw.version !== 1 || Object.keys(raw).length !== 2) throw new Error(transferSettingsStorageError);
      const persisted = raw.settings;
      // 已有设置保留原先单片顺序行为，新安装默认为2。
      return decodeOssTransferSettings(persisted && typeof persisted === 'object' && !Array.isArray(persisted) && !Object.hasOwn(persisted, 'downloadPartConcurrency') ? { ...persisted, downloadPartConcurrency: 1 } : persisted);
    } catch (error) {
      if (missing(error)) return { ...defaultOssTransferSettings };
      throw new Error(transferSettingsStorageError);
    }
  }
  async function write(settings: OssTransferSettings) {
    const checked = decodeOssTransferSettings(settings),
      base = await directory(),
      file = join(base, 'oss-transfer-settings.json'),
      tmp = join(base, '.oss-settings-' + randomUUID());
    let handle: FileHandle | undefined, stat: BigIntStats | undefined;
    try {
      let replace = false;
      try {
        assertPrivatePathSync(file, 'file');
        replace = true;
      } catch (error) {
        if (!missing(error)) throw error;
      }
      handle = await open(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0), 0o600);
      stat = await handle.stat({ bigint: true });
      await handle.writeFile(JSON.stringify({ version: 1, settings: checked }));
      await handle.sync();
      await handle.close();
      handle = undefined;
      await directory();
      ensurePrivatePathSync(tmp, 'file');
      await publishPrivateFile(tmp, file, { replace });
    } catch {
      throw new Error(transferSettingsStorageError);
    } finally {
      await handle?.close().catch(() => {});
      if (stat) {
        const actual = await lstat(tmp, { bigint: true }).catch(() => undefined);
        if (actual?.dev === stat.dev && actual.ino === stat.ino) await unlink(tmp).catch(() => {});
      }
    }
  }
  return { read, write };
}
