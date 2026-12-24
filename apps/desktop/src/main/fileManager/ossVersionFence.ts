import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, unlink, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { ensurePrivatePathSync, assertPrivatePathSync, publishPrivateFile, readPrivateFileSync } from '@astra/storage/platform-security';
import type { OssVersionScope, OssVersionWriteFence } from './ossVersions.js';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const message = '此对象存在尚未核对的 OSS 版本操作，禁止再次写入。';
/** 加密本地待核对记录跨重启保留；对象锁不包含凭据代次，换凭据不能绕过未知写入。 */
export function createOssVersionFence(root: string, cipher: { encryptCheckpoint(plain: string): Promise<Buffer>; decryptCheckpoint(bytes: Buffer): Promise<string> }): OssVersionWriteFence {
  const identity = (scope: OssVersionScope, key: string) => hash(JSON.stringify([scope.sourceId, scope.bucket, key]));
  const file = (scope: OssVersionScope, key: string) => join(root, identity(scope, key) + '.pending');
  const receipt = (operationId: string) => join(root, hash(operationId) + '.receipt');
  async function persist(path: string, value: object, replace = false) {
    ensurePrivatePathSync(root, 'directory');
    const temporary = join(root, '.' + randomUUID() + '.tmp');
    let handle;
    try {
      handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
      await handle.writeFile(await cipher.encryptCheckpoint(JSON.stringify(value)));
      await handle.sync();
      await handle.close();
      handle = undefined;
      assertPrivatePathSync(temporary, 'file');
      await publishPrivateFile(temporary, path, { replace });
    } finally {
      await handle?.close().catch(() => {});
      await unlink(temporary).catch(() => {});
    }
  }
  return {
    async begin(scope, key, operationId, plan) {
      const pending = file(scope, key);
      const record = { scope, key, operationId, plan, createdAt: new Date().toISOString() };
      try {
        await persist(receipt(operationId), record);
        await persist(pending, record);
      } catch {
        throw Error(message);
      }
    },
    async observe(scope, key, operationId, versionId) {
      const path = file(scope, key);
      const prior = JSON.parse(await cipher.decryptCheckpoint(readPrivateFileSync(path, 64 * 1024)));
      if (prior.operationId !== operationId || prior.key !== key || prior.scope.sourceId !== scope.sourceId || prior.scope.bucket !== scope.bucket) throw Error(message);
      await persist(path, { ...prior, observedVersionId: versionId }, true);
    },
    async pending(scope, key) {
      try {
        const path = file(scope, key);
        await lstat(path);
        const prior = JSON.parse(await cipher.decryptCheckpoint(readPrivateFileSync(path, 64 * 1024)));
        if (prior.key !== key || prior.scope.sourceId !== scope.sourceId || prior.scope.bucket !== scope.bucket) throw Error(message);
        if (prior.scope.configRevision !== scope.configRevision || prior.scope.credentialEpoch !== scope.credentialEpoch) return {};
        return { action: prior.plan?.action, versionId: prior.plan?.versionId, observedVersionId: prior.observedVersionId };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        return {};
      }
    },
    async finish(scope, key, operationId, outcome) {
      if (outcome === 'unknown') return; // 不确定/崩溃均保留 durable pending；不自动替换或重放。
      const path = file(scope, key);
      try {
        const prior = JSON.parse(await cipher.decryptCheckpoint(readPrivateFileSync(path, 64 * 1024)));
        if (prior.operationId !== operationId || prior.key !== key || prior.scope.sourceId !== scope.sourceId || prior.scope.bucket !== scope.bucket) throw Error(message);
        await unlink(path);
      } catch {
        throw Error(message);
      }
    },
  };
}
