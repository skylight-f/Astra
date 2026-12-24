import { OssMutationBlocked } from './ossMutationGuard.js';
import { randomUUID } from 'node:crypto';
import type { FileManagerEntry, FileManagerLocation, OssBatchAction, OssBatchItemView, OssBatchRequest, OssBatchView, OssManagementRequest, OssManagementResponse, OssVersioning } from '@astra/shared';

const ttl = 10 * 60_000;
const maxPlans = 20;
const maxObjects = 1000;
const maxPages = 100;
export const ossBatchInvalid = 'OSS 批量操作范围或复核凭据无效、已使用或已过期，请重新预检。';
export const ossBatchLimit = 'OSS 批量预检超过安全上限，请缩小选择范围后重试。';
type ObjectEvidence = Extract<OssManagementResponse, { kind: 'object-info' }>;
type BucketEvidence = Extract<OssManagementResponse, { kind: 'bucket-info' }>;
type Mutation = Extract<OssManagementResponse, { kind: 'mutation' }>;
type Item = { entry: FileManagerEntry; destination?: FileManagerLocation; source?: ObjectEvidence; target?: ObjectEvidence; view: OssBatchItemView };
type Plan = {
  sourceId: string;
  binding: string;
  action: OssBatchAction;
  selected: number;
  id: string;
  state: OssBatchView['state'];
  expires: number;
  warnings: string[];
  items: Item[];
  buckets: Map<string, BucketEvidence>;
  move?: { id: string; expires: number; eligible: ReadonlySet<string> };
  abort?: AbortController;
};
export interface OssBatchContext {
  /** 当前来源的私有代身份；禁止返回到渲染端。 */
  binding: string;
  authorizeBucket(bucket: string): void;
  trusted(input: FileManagerEntry): FileManagerEntry;
  manage(operation: OssManagementRequest, signal: AbortSignal): Promise<OssManagementResponse>;
  withMutation?<T>(locations: FileManagerLocation[], work: () => Promise<T>): Promise<T>;
  remember(entry: FileManagerEntry): void;
  invalidate(location: FileManagerLocation): void;
}
function reject(message = ossBatchInvalid): never {
  throw new Error(message);
}
function key(location: FileManagerLocation): string {
  return JSON.stringify([location.container, location.path]);
}
function rawValid(path: string, root = false): boolean {
  return (
    (root && path === '') ||
    Boolean(
      path &&
      Buffer.byteLength(path) <= 1023 &&
      !path.startsWith('/') &&
      !path.split('/').some((part) => part === '.' || part === '..') &&
      !Array.from(path).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127),
    )
  );
}
function sameEntry(left: FileManagerEntry, right: FileManagerEntry): boolean {
  return (
    key(left.location) === key(right.location) &&
    Boolean(left.identity && left.modifiedAt) &&
    left.identity === right.identity &&
    left.size !== null &&
    left.size === right.size &&
    left.modifiedAt === right.modifiedAt &&
    (left.versionId ?? null) === (right.versionId ?? null)
  );
}
function sameObject(left: ObjectEvidence, right: ObjectEvidence): boolean {
  const headers = (x: ObjectEvidence) => JSON.stringify(Object.entries(x.headers).sort(([a], [b]) => a.localeCompare(b)));
  return sameEntry(left.entry, right.entry) && left.versionId === right.versionId && left.acl === right.acl && left.storageClass === right.storageClass && headers(left) === headers(right);
}
function sameListed(entry: FileManagerEntry, evidence: ObjectEvidence): boolean {
  return sameEntry({ ...entry, versionId: evidence.versionId ?? undefined }, evidence.entry) && (!entry.versionId || entry.versionId === evidence.versionId);
}
function assertSignal(signal: AbortSignal) {
  if (signal.aborted) reject('操作已取消。');
}
function mutation(response: OssManagementResponse, kind: OssManagementRequest['kind']): Mutation {
  if (response.kind !== 'mutation' || response.operation !== kind) reject();
  return response;
}
function view(plan: Plan): OssBatchView {
  const items = plan.items.map((item) => structuredClone(item.view));
  const bytes = items.reduce<number | null>((sum, item) => (sum === null || item.size === null || !Number.isSafeInteger(sum + item.size) ? null : sum + item.size), 0);
  return {
    kind: 'oss-batch',
    planId: plan.id,
    action: plan.action,
    state: plan.state,
    expiresAt: new Date(plan.expires).toISOString(),
    items,
    summary: {
      selected: plan.selected,
      objects: items.length,
      markers: items.filter((x) => x.marker).length,
      bytes,
      copied: items.filter((x) => x.copyStatus === 'completed').length,
      deleted: items.filter((x) => x.deleteStatus === 'completed').length,
      skipped: items.filter((x) => x.copyStatus === 'skipped' || x.deleteStatus === 'skipped').length,
      failed: items.filter((x) => x.copyStatus === 'failed' || x.deleteStatus === 'failed').length,
      unknown: items.filter((x) => x.copyStatus === 'unknown' || x.deleteStatus === 'unknown').length,
    },
    warnings: [...plan.warnings],
    ...(plan.move
      ? {
          moveReview: {
            moveReviewId: plan.move.id,
            expiresAt: new Date(plan.move.expires).toISOString(),
            eligibleItemIds: [...plan.move.eligible],
            message: '复制已核验，原对象仍保留。再次确认仅删除本次已核验且复核未变化的源对象；非原子删除存在远端并发风险。',
          },
        }
      : {}),
  };
}
/** 批量与目录下载共用同一受限前缀分页核验。 */
async function scanOssPrefix(ctx: OssBatchContext, location: FileManagerLocation, signal: AbortSignal, budget: { pages: number }): Promise<FileManagerEntry[]> {
  let cursor: string | null = null;
  const seen = new Set<string>(),
    keys = new Set<string>(),
    result: FileManagerEntry[] = [];
  do {
    if (++budget.pages > maxPages) reject(ossBatchLimit);
    assertSignal(signal);
    const page = await ctx.manage({ kind: 'search', location, cursor }, signal);
    if (page.kind !== 'search' || page.entries.some((item) => item.location.container !== location.container || !item.location.path.startsWith(location.path))) reject();
    for (const entry of page.entries) {
      const id = key(entry.location);
      if (keys.has(id)) reject();
      keys.add(id);
      result.push(entry);
      if (result.length > maxObjects) reject(ossBatchLimit);
    }
    cursor = page.nextCursor;
    if (cursor) {
      if (seen.has(cursor)) reject();
      seen.add(cursor);
    }
  } while (cursor !== null);
  return result;
}
export async function enumerateOssDownload(ctx: OssBatchContext, entries: FileManagerEntry[], signal: AbortSignal): Promise<{ entry: FileManagerEntry; relative: string }[]> {
  if (!entries.length || entries.length > 100) reject();
  const selected = entries
    .map((item) => ctx.trusted(item))
    .sort((a, b) => a.location.path.length - b.location.path.length)
    .filter(
      (item, index, all) =>
        !all
          .slice(0, index)
          .some((earlier) => earlier.location.container === item.location.container && (key(earlier.location) === key(item.location) || (earlier.kind === 'directory' && item.location.path.startsWith(earlier.location.path)))),
    );
  const result: { entry: FileManagerEntry; relative: string }[] = [],
    budget = { pages: 0 };
  for (const selection of selected) {
    ctx.authorizeBucket(selection.location.container);
    const raw = selection.location.path,
      folder = selection.kind === 'directory';
    if (!rawValid(raw) || !['directory', 'file'].includes(selection.kind) || (folder && !raw.endsWith('/'))) reject();
    const marker = raw.endsWith('/') && selection.size === 0,
      base = (folder || marker ? raw.slice(0, -1) : raw).split('/').at(-1)!;
    const objects = folder ? await scanOssPrefix(ctx, selection.location, signal, budget) : [selection];
    if (!objects.length) reject();
    for (const entry of objects) {
      if (entry.kind !== 'file' || !entry.canRead || !entry.identity || entry.size === null || !rawValid(entry.location.path)) reject();
      ctx.remember(entry);
      result.push({ entry, relative: folder ? base + '/' + entry.location.path.slice(raw.length) : base + (marker ? '/' : '') });
      if (result.length > 100) reject(ossBatchLimit);
    }
  }
  return result;
}
export function createOssBatchManager(clock: () => number = Date.now) {
  const plans = new Map<string, Plan>();
  let preparing = false;
  function expire(plan: Plan) {
    if ((plan.state === 'review' || plan.state === 'move-review') && plan.expires <= clock()) {
      plan.state = 'expired';
      plan.move = undefined;
      cancelPending(plan);
    }
  }
  function get(sourceId: string, id: string) {
    const plan = plans.get(id);
    if (!plan || plan.sourceId !== sourceId) reject();
    expire(plan);
    return plan;
  }
  async function getBucket(ctx: OssBatchContext, bucket: string, signal: AbortSignal): Promise<BucketEvidence> {
    ctx.authorizeBucket(bucket);
    const result = await ctx.manage({ kind: 'bucket-info', bucket }, signal);
    if (result.kind !== 'bucket-info' || result.bucket !== bucket || !result.region || result.versioning === 'unknown') reject();
    return result;
  }
  async function inspection(ctx: OssBatchContext, entry: FileManagerEntry, signal: AbortSignal): Promise<ObjectEvidence> {
    const response = await ctx.manage({ kind: 'object-info', entry }, signal);
    if (response.kind !== 'object-info' || !sameListed(entry, response)) reject();
    return structuredClone(response);
  }
  async function query(ctx: OssBatchContext, location: FileManagerLocation, cursor: string | null, signal: AbortSignal) {
    const response = await ctx.manage({ kind: 'search', location, cursor }, signal);
    if (response.kind !== 'search' || response.entries.some((item) => item.location.container !== location.container || !item.location.path.startsWith(location.path))) reject();
    return response;
  }
  async function prepare(sourceId: string, request: Extract<OssBatchRequest, { kind: 'plan' }>, ctx: OssBatchContext, signal: AbortSignal): Promise<OssBatchView> {
    for (const plan of plans.values()) expire(plan);
    while (plans.size >= maxPlans) {
      const prior = [...plans.values()].find((p) => ['finished', 'cancelled', 'expired'].includes(p.state));
      if (!prior) reject(ossBatchLimit);
      plans.delete(prior.id);
    }
    if (!request.entries.length || request.entries.length > 100 || (request.action === 'delete' ? Boolean(request.destination || request.renameTo) : !request.destination) || (request.renameTo && request.entries.length !== 1)) reject();
    const validated = request.entries.map((item) => ctx.trusted(item));
    const selected = validated
      .sort((a, b) => a.location.path.length - b.location.path.length)
      .filter(
        (item, index, all) =>
          !all
            .slice(0, index)
            .some((earlier) => earlier.location.container === item.location.container && ((earlier.kind === 'directory' && item.location.path.startsWith(earlier.location.path)) || key(earlier.location) === key(item.location))),
      );
    for (const item of selected) {
      ctx.authorizeBucket(item.location.container);
      if (!rawValid(item.location.path) || !['file', 'link', 'directory'].includes(item.kind) || (item.kind === 'directory' && !item.location.path.endsWith('/'))) reject();
    }
    const destination = request.destination;
    if (destination) {
      ctx.authorizeBucket(destination.container);
      if (!rawValid(destination.path, true) || (destination.path && !destination.path.endsWith('/'))) reject();
    }
    const plan: Plan = { sourceId, binding: ctx.binding, id: randomUUID(), action: request.action, selected: request.entries.length, state: 'review', expires: clock() + ttl, warnings: [], items: [], buckets: new Map() };
    for (const bucket of new Set(selected.map((x) => x.location.container).concat(destination?.container ?? []))) plan.buckets.set(bucket, await getBucket(ctx, bucket, signal));
    const targetBucket = destination && plan.buckets.get(destination.container);
    if (targetBucket && targetBucket.versioning !== 'disabled') reject();
    if (request.action !== 'copy' && [...new Set(selected.map((x) => x.location.container))].some((bucket) => !['disabled', 'enabled'].includes(plan.buckets.get(bucket)!.versioning))) reject();
    plan.warnings.push('批量复核仅在本次应用运行内有效；如退出或中断，请刷新实际对象核对，系统不会自动重放写入。');
    if (request.action !== 'copy') plan.warnings.push('OSS 当前对象的删除不是原子条件删除。版本已启用时仅创建删除标记，不删除历史版本；版本未启用时不可恢复。');
    if (request.action === 'move') plan.warnings.push('移动分两次确认：第一次只复制，第二次才删除已确认复制且仍未变化的源对象。');
    const objects = new Map<string, { entry: FileManagerEntry; target?: FileManagerLocation }>();
    const targets = new Map<string, string>();
    const budget = { pages: 0 };
    for (const selection of selected) {
      assertSignal(signal);
      const folder = selection.kind === 'directory';
      const raw = selection.location.path;
      const markerSelection = !folder && raw.endsWith('/') && selection.size === 0;
      const base = request.renameTo ?? (folder || markerSelection ? raw.slice(0, -1) : raw).split('/').at(-1)!;
      const destRoot = destination ? destination.path + base + (folder || markerSelection ? '/' : '') : undefined;
      if (destination && targetBucket?.region !== plan.buckets.get(selection.location.container)?.region) reject();
      if (folder && destination && selection.location.container === destination.container && destRoot?.startsWith(raw)) reject();
      const add = (entry: FileManagerEntry) => {
        const target = destination ? { container: destination.container, path: destRoot! + (folder ? entry.location.path.slice(raw.length) : '') } : undefined;
        if (target && (!rawValid(target.path) || key(target) === key(entry.location))) reject();
        const id = key(entry.location);
        const prior = objects.get(id);
        if (prior) {
          // 同一源被多个选区涵盖时只处理最外层选区（由下面排序保证）。
          if (prior.entry.identity !== entry.identity || prior.entry.size !== entry.size) reject();
          return;
        }
        if (target) {
          const other = targets.get(key(target));
          if (other && other !== id) reject();
          targets.set(key(target), id);
        }
        objects.set(id, { entry: structuredClone(entry), target });
        if (objects.size > maxObjects) reject(ossBatchLimit);
      };
      if (folder) for (const entry of await scanOssPrefix(ctx, selection.location, signal, budget)) add(entry);
      else add(selection);
    }
    if (!objects.size) reject();
    for (const { entry, target } of objects.values()) {
      assertSignal(signal);
      const item: Item = {
        entry,
        destination: target,
        view: {
          id: randomUUID(),
          source: entry.location,
          ...(target ? { destination: target, copyStatus: 'pending' } : {}),
          ...(request.action !== 'copy' ? { deleteStatus: 'pending' } : {}),
          marker: entry.location.path.endsWith('/') && entry.size === 0,
          size: entry.size,
        },
      };
      plan.items.push(item);
      const skip = (message: string) => {
        if (target) item.view.copyStatus = 'skipped';
        if (request.action !== 'copy') item.view.deleteStatus = 'skipped';
        item.view.message = message;
      };
      if (!rawValid(entry.location.path) || !entry.identity || !entry.modifiedAt || entry.size === null || !['file', 'link'].includes(entry.kind) || (target && (!entry.canCopy || entry.kind !== 'file'))) {
        skip('对象类型或版本不可核验，本次保留。');
        continue;
      }
      try {
        item.source = await inspection(ctx, entry, signal);
      } catch {
        assertSignal(signal);
        skip('源对象已变化或不可核验，本次保留。');
        continue;
      }
      if (target) {
        // 精确键前缀检查为预检提示；执行仍依赖 OSS 原生禁止覆盖。
        try {
          const page = await query(ctx, target, null, signal);
          if (page.entries.some((candidate) => key(candidate.location) === key(target)) || page.nextCursor) {
            skip('目标已存在或无法证明目标不存在，未覆盖。');
          }
        } catch {
          assertSignal(signal);
          skip('目标无法核验，未复制。');
        }
      }
    }
    plan.expires = clock() + ttl;
    plans.set(plan.id, plan);
    return view(plan);
  }
  async function checkBindings(plan: Plan, ctx: OssBatchContext, signal: AbortSignal) {
    if (plan.binding !== ctx.binding) reject();
    for (const [bucket, before] of plan.buckets) {
      const current = await getBucket(ctx, bucket, signal);
      if (current.region !== before.region || current.versioning !== before.versioning) reject();
    }
  }
  async function remove(plan: Plan, item: Item, ctx: OssBatchContext, signal: AbortSignal) {
    if (!item.source || signal.aborted) {
      item.view.deleteStatus = signal.aborted ? 'cancelled' : 'skipped';
      return;
    }
    try {
      if (plan.action === 'move') {
        if (!item.target || !sameObject(item.target, await inspection(ctx, item.target.entry, signal))) reject();
      }
      const current = await inspection(ctx, item.source.entry, signal);
      if (!sameObject(item.source, current)) reject();
    } catch {
      item.view.deleteStatus = signal.aborted ? 'cancelled' : 'skipped';
      item.view.message = '源或目标已变化，或无法重新核验；源对象保留。';
      return;
    }
    if (signal.aborted) {
      item.view.deleteStatus = 'cancelled';
      return;
    }
    const mode: OssVersioning = plan.buckets.get(item.entry.location.container)!.versioning;
    const kind = mode === 'enabled' ? 'hide-versioned' : 'delete';
    item.view.deleteStatus = 'running';
    try {
      const result = mutation(await ctx.manage({ kind, entry: item.source.entry, confirmed: true, acceptNonAtomic: true }, signal), kind);
      item.view.deleteStatus = result.status;
      item.view.message = result.status === 'completed' ? 'OSS 已确认删除或隐藏当前对象。' : result.status === 'unknown' ? '删除结果未知，请核对；不会自动重试。' : 'OSS 拒绝删除，源对象未确认移除。';
      if (result.status !== 'failed') ctx.invalidate(item.entry.location);
    } catch (error) {
      if (error instanceof OssMutationBlocked) {
        item.view.deleteStatus = 'skipped';
        item.view.message = error.message;
        return;
      }
      item.view.deleteStatus = 'unknown';
      item.view.message = '删除结果未知，请核对；不会自动重试。';
      ctx.invalidate(item.entry.location);
    }
  }
  async function copy(plan: Plan, item: Item, ctx: OssBatchContext, signal: AbortSignal) {
    if (!item.source || !item.destination || signal.aborted) {
      item.view.copyStatus = signal.aborted ? 'cancelled' : 'skipped';
      return;
    }
    try {
      if (!sameObject(item.source, await inspection(ctx, item.source.entry, signal))) reject();
    } catch {
      item.view.copyStatus = signal.aborted ? 'cancelled' : 'skipped';
      item.view.message = '源对象已变化，未复制。';
      return;
    }
    if (signal.aborted) {
      item.view.copyStatus = 'cancelled';
      return;
    }
    item.view.copyStatus = 'running';
    try {
      const result = mutation(await ctx.manage({ kind: 'copy', entry: item.source.entry, destination: item.destination, confirmed: true }, signal), 'copy');
      if (result.status !== 'completed') {
        item.view.copyStatus = result.status;
        if (result.status === 'unknown') ctx.invalidate(item.destination);
        item.view.message = result.status === 'unknown' ? '复制结果未知，源对象保留且不会重试。' : '复制被拒绝，源对象保留。';
        return;
      }
      if (!result.copiedEntry || key(result.copiedEntry.location) !== key(item.destination) || result.copiedEntry.size !== item.source.entry.size) reject();
      item.target = await inspection(ctx, result.copiedEntry, signal);
      item.view.copyStatus = 'completed';
      item.view.message = '复制并核验完成，源对象仍保留。';
      ctx.remember(item.target.entry);
      if (plan.action === 'move') {
        try {
          if (!sameObject(item.source, await inspection(ctx, item.source.entry, signal))) reject();
        } catch {
          item.view.deleteStatus = 'skipped';
          item.view.message = '复制已确认，但原对象已变化或无法核验；源对象保留。';
        }
      }
    } catch (error) {
      if (error instanceof OssMutationBlocked) {
        item.view.copyStatus = 'skipped';
        item.view.message = error.message;
        return;
      }
      item.view.copyStatus = 'unknown';
      ctx.invalidate(item.destination);
      item.view.message = '复制结果无法核验，源对象保留且不会自动重试。';
    }
  }
  function cancelPending(plan: Plan) {
    for (const item of plan.items) {
      if (item.view.copyStatus === 'pending') item.view.copyStatus = 'cancelled';
      if (item.view.deleteStatus === 'pending') item.view.deleteStatus = 'cancelled';
    }
  }
  async function run(plan: Plan, ctx: OssBatchContext, outer: AbortSignal, deleting: boolean, eligible?: ReadonlySet<string>) {
    const controller = new AbortController();
    plan.abort = controller;
    const signal = AbortSignal.any([outer, controller.signal]);
    try {
      await checkBindings(plan, ctx, signal);
      const perform = async () => {
        for (const item of plan.items) {
          if (signal.aborted) break;
          if (deleting) {
            if (item.view.deleteStatus === 'pending' && (!eligible || eligible.has(item.view.id))) await remove(plan, item, ctx, signal);
          } else if (item.view.copyStatus === 'pending') await copy(plan, item, ctx, signal);
        }
      };
      if (deleting && plan.action === 'move' && ctx.withMutation) {
        const targets = plan.items.filter((item) => item.view.deleteStatus === 'pending' && (!eligible || eligible.has(item.view.id))).flatMap((item) => [item.entry.location, ...(item.destination ? [item.destination] : [])]);
        // 二次确认前取得全部源/目标对象预留，任何未核对项均不删除。
        await ctx.withMutation(targets, perform);
      } else await perform();
      if (signal.aborted) {
        cancelPending(plan);
        plan.state = 'cancelled';
      } else if (plan.action === 'move' && !deleting) {
        const ids = new Set(plan.items.filter((item) => item.view.copyStatus === 'completed' && item.target && item.view.deleteStatus === 'pending').map((item) => item.view.id));
        for (const item of plan.items) if (!ids.has(item.view.id) && item.view.deleteStatus === 'pending') item.view.deleteStatus = 'skipped';
        if (ids.size) {
          plan.state = 'move-review';
          plan.expires = clock() + ttl;
          plan.move = { id: randomUUID(), expires: plan.expires, eligible: ids };
        } else plan.state = 'finished';
      } else plan.state = 'finished';
    } catch (error) {
      const blocked = error instanceof OssMutationBlocked ? error.message : undefined;
      for (const item of plan.items) {
        if (deleting && item.view.deleteStatus === 'pending') {
          item.view.deleteStatus = 'skipped';
          item.view.message = blocked ?? '来源已变化、失效或无法复核，未删除。';
        }
        if (!deleting && item.view.copyStatus === 'pending') {
          item.view.copyStatus = 'skipped';
          item.view.message = blocked ?? '来源已变化或无法复核，未复制。';
        }
      }
      if (plan.action === 'move' && !deleting) for (const item of plan.items) if (item.view.deleteStatus === 'pending') item.view.deleteStatus = 'skipped';
      plan.state = signal.aborted ? 'cancelled' : 'finished';
    } finally {
      plan.abort = undefined;
    }
    return view(plan);
  }
  return {
    async prepare(sourceId: string, request: Extract<OssBatchRequest, { kind: 'plan' }>, ctx: OssBatchContext, signal: AbortSignal) {
      if (preparing) reject(ossBatchLimit);
      preparing = true;
      try {
        return await prepare(sourceId, request, ctx, signal);
      } finally {
        preparing = false;
      }
    },
    status(sourceId: string, id: string) {
      return view(get(sourceId, id));
    },
    cancel(sourceId: string, id: string) {
      const plan = get(sourceId, id);
      plan.abort?.abort();
      if (plan.state === 'review' || plan.state === 'move-review') {
        plan.move = undefined;
        cancelPending(plan);
        plan.state = 'cancelled';
      }
      return view(plan);
    },
    async execute(sourceId: string, request: Extract<OssBatchRequest, { kind: 'execute' }>, ctx: OssBatchContext, signal: AbortSignal) {
      const plan = get(sourceId, request.planId);
      if (plan.state !== 'review' || !request.confirmed || plan.binding !== ctx.binding || (plan.action === 'delete' && request.acceptNonAtomicRisk !== true)) reject();
      const deleting = plan.action === 'delete';
      plan.state = deleting ? 'deleting' : 'copying';
      return run(plan, ctx, signal, deleting);
    },
    async confirmMoveDelete(sourceId: string, request: Extract<OssBatchRequest, { kind: 'confirm-move-delete' }>, ctx: OssBatchContext, signal: AbortSignal) {
      const plan = [...plans.values()].find((p) => p.sourceId === sourceId && p.move?.id === request.moveReviewId);
      if (!plan) reject();
      expire(plan);
      if (plan.state !== 'move-review' || !plan.move || !request.confirmed || request.acceptNonAtomicRisk !== true || plan.binding !== ctx.binding) reject();
      const eligible = plan.move.eligible;
      plan.move = undefined;
      plan.state = 'deleting';
      return run(plan, ctx, signal, true, eligible);
    },
  };
}
