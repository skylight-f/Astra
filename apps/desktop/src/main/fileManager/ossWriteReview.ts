import type { FileManagerLocation, OssVersioning } from '@astra/shared';
import type { OssTransferPort } from './adapter.js';
import { OssMutationBlocked } from './ossMutationGuard.js';

/** 只由主进程观察，不接收渲染进程传入的覆盖许可，也不随断点持久化。 */
export interface OssWriteCheck {
  location: FileManagerLocation;
  versioning: OssVersioning;
  existing: { etag: string; version: string | null; size: number; modified: string } | null;
}

export type OssMutationReview = { write?: OssWriteCheck; deletion?: OssVersioning };
export type WriteChoice = 'skip' | 'replace' | 'keep-both' | 'proceed' | 'pause';
export type WriteQuestion = {
  target: string;
  mode: OssVersioning | 'local';
  exists: boolean;
  canRename: boolean;
  canReplace: boolean;
  size?: number;
  modified?: string;
};
export type AskWrite = (question: WriteQuestion & { resumable: boolean }) => Promise<{ choice: WriteChoice; applyToAll: boolean }>;
export type WriteReview = (question: WriteQuestion) => Promise<WriteChoice>;
export const targetChanged = '目标对象或版本控制状态发生变化，请重新确认后继续。';
export const writeUnverified = '无法核验目标对象，请检查读取权限和网络后再继续。';
export const writePaused = '已暂停，继续时将重新核对同名文件。';
export const writeSkipped = '已跳过同名文件，原文件保留。';

export function createWriteReview(ask?: AskWrite, resumable = false): WriteReview {
  let pending = Promise.resolve();
  const choices = new Map<string, WriteChoice>();
  return (question) => {
    const key = JSON.stringify([question.mode, question.exists, question.canRename, question.canReplace]);
    const result = pending.then(async (): Promise<WriteChoice> => {
      const prior = choices.get(key);
      if (prior) return prior;
      if (!ask) return 'pause';
      const { choice, applyToAll } = await ask({ ...question, resumable });
      if (choice !== 'pause' && applyToAll) choices.set(key, choice);
      return choice;
    });
    pending = result.then(
      () => {},
      () => {},
    );
    return result;
  };
}

export function numberedName(name: string, n: number) {
  const dot = name.lastIndexOf('.');
  const end = dot > name.lastIndexOf('/') + 1 ? dot : name.length;
  return name.slice(0, end) + ' (' + n + ')' + name.slice(end);
}

export async function reviewNewOssWrite(port: OssTransferPort, location: FileManagerLocation, signal: AbortSignal, review: WriteReview) {
  const check = await port.inspectWrite(location, signal);
  if (check.existing) throw new OssMutationBlocked('同名文件或目录已存在，未覆盖。');
  if (check.versioning === 'suspended' || check.versioning === 'unknown') {
    const choice = await review({ target: 'oss://' + location.container + '/' + location.path, mode: check.versioning, exists: false, canRename: false, canReplace: false });
    if (choice !== 'proceed') throw new OssMutationBlocked(writePaused);
  }
  return check;
}

export async function reviewOssWrite(port: OssTransferPort, location: FileManagerLocation, signal: AbortSignal, review: WriteReview, allowRename: boolean, reserved?: Set<string>): Promise<OssWriteCheck | null> {
  let check = await port.inspectWrite(location, signal);
  const dir = location.path.endsWith('/');
  if (check.existing && dir) {
    if (check.existing.size !== 0) throw new OssMutationBlocked(targetChanged);
    return null;
  }
  const question = (value: OssWriteCheck) =>
    review({
      target: 'oss://' + value.location.container + '/' + value.location.path,
      mode: value.versioning,
      exists: Boolean(value.existing),
      canRename: Boolean(value.existing && allowRename),
      canReplace: Boolean(value.existing),
      size: value.existing?.size,
      modified: value.existing?.modified,
    });
  if (check.existing) {
    const choice = await question(check);
    if (choice === 'skip') return null;
    if (choice === 'replace') return check;
    if (choice !== 'keep-both' || !allowRename) throw new OssMutationBlocked(writePaused);
    for (let n = 1; n <= 1000; n++) {
      const path = numberedName(location.path, n);
      if (reserved?.has(path)) continue;
      const candidate = await port.inspectWrite({ ...location, path }, signal);
      if (candidate.existing || reserved?.has(path)) continue;
      reserved?.add(path);
      check = candidate;
      break;
    }
    if (check.existing) throw new OssMutationBlocked(targetChanged);
  }
  if (check.versioning !== 'disabled' && check.versioning !== 'enabled' && (await question(check)) !== 'proceed') throw new OssMutationBlocked(writePaused);
  return check;
}
