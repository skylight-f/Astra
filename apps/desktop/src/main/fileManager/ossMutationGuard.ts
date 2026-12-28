import { AsyncLocalStorage } from 'node:async_hooks';
import type { FileManagerLocation, OssManagementRequest } from '@astra/shared';
import type { FileManagerAdapter } from './adapter.js';

export const ossMutationBusy = '同一 OSS 对象已有写入正在进行，请稍后重试。';
export const ossMutationPending = '此对象存在尚未核对的 OSS 版本操作，禁止再次写入。';
export const ossMutationCheckpoint = '此 OSS 对象存在未结束的传输或移动确认，请先处理对应任务。';
/** 仅用于写入前拦截或服务端明确拒绝写入的情况，不能用于结果未知的请求。 */
export class OssMutationBlocked extends Error {}
export type OssMutationTarget = { sourceId: string; location: FileManagerLocation };
export function ossManagementWriteLocations(operation: OssManagementRequest): FileManagerLocation[] {
  if (operation.kind === 'copy') return [operation.destination];
  if (operation.kind === 'symlink') return [operation.location];
  if ('entry' in operation && ['metadata', 'object-acl', 'delete', 'hide-versioned', 'delete-version'].includes(operation.kind)) return [operation.entry.location];
  return [];
}
/** 在任何 await 前预留全部精确 key；外层移动核验可再入同一 owner，并在每次实际写前重查持久锁。 */
export function createOssMutationGuard(assertClear: (sourceId: string, location: FileManagerLocation) => Promise<void>) {
  const ownership = new Map<string, symbol>();
  const local = new AsyncLocalStorage<symbol>();
  const identity = (target: OssMutationTarget) => JSON.stringify([target.sourceId, target.location.container, target.location.path]);
  async function run<T>(targets: readonly OssMutationTarget[], operation: () => Promise<T>): Promise<T> {
    const unique = [...new Map(targets.map((target) => [identity(target), target])).entries()];
    if (!unique.length) return operation();
    const owner = local.getStore() ?? Symbol('oss-write'),
      acquired: string[] = [];
    for (const [id] of unique) {
      const current = ownership.get(id);
      if (current && current !== owner) throw new OssMutationBlocked(ossMutationBusy);
    }
    for (const [id] of unique)
      if (!ownership.has(id)) {
        ownership.set(id, owner);
        acquired.push(id);
      }
    try {
      return await local.run(owner, async () => {
        for (const [, target] of unique) {
          try {
            await assertClear(target.sourceId, target.location);
          } catch (error) {
            throw new OssMutationBlocked(error instanceof Error && error.message === ossMutationPending ? ossMutationPending : ossMutationBusy);
          }
        }
        return operation();
      });
    } finally {
      for (const id of acquired) if (ownership.get(id) === owner) ownership.delete(id);
    }
  }
  function adapter(sourceId: string, base: FileManagerAdapter): FileManagerAdapter {
    // 文件/WebDAV 原语及只读、已存在分片的查询与取消清理均不受版本未知锁影响。
    if (!base.ossTransfer && !base.ossVersions) return base;
    const target = (loc: FileManagerLocation): OssMutationTarget[] => [{ sourceId, location: loc }];
    const port = base.ossTransfer;
    return {
      ...base,
      ...(base.manage
        ? {
            manage: (operation, signal, review) =>
              run(
                ossManagementWriteLocations(operation).map((location) => ({ sourceId, location })),
                () => base.manage!(operation, signal, review),
              ),
          }
        : {}),
      write: (loc, input) => run(target(loc), () => base.write(loc, input)),
      mkdir: (parent, name, signal) => run(target(base.child(parent, name, 'directory')), () => base.mkdir(parent, name, signal)),
      ...(base.ossWriteText ? { ossWriteText: (entry, loc, bytes, signal, check) => run(target(loc), () => base.ossWriteText!(entry, loc, bytes, signal, check)) } : {}),
      ...(port
        ? {
            ossTransfer: {
              ...port,
              beginUpload: (loc, signal, check) => run(target(loc), () => port.beginUpload(loc, signal, check)),
              uploadPart: (loc, id, no, bytes, size, signal) => run(target(loc), () => port.uploadPart(loc, id, no, bytes, size, signal)),
              completeUpload: (loc, id, parts, signal, check) => run(target(loc), () => port.completeUpload(loc, id, parts, signal, check)),
            },
          }
        : {}),
    };
  }
  return { run, adapter };
}
