export type OssRestorePriority = 'Expedited' | 'Standard' | 'Bulk';
export const ossRestoreInvalid = 'OSS 归档解冻的保留天数或优先级无效。';
export function ossCrc64(raw: unknown): string | null {
  if (typeof raw !== 'string' || !/^\d{1,20}$/u.test(raw)) return null;
  const n = BigInt(raw);
  return n <= 18446744073709551615n ? n.toString(10) : null;
}
export function restoreParameters(storageClass: string | null, daysRaw: unknown, priorityRaw: unknown): { days: number; tier?: OssRestorePriority } {
  const cold = storageClass === 'ColdArchive',
    deep = storageClass === 'DeepColdArchive';
  if (storageClass !== 'Archive' && !cold && !deep) throw new Error(ossRestoreInvalid);
  const days = daysRaw === undefined ? 1 : daysRaw;
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > (cold || deep ? 365 : 7)) throw new Error(ossRestoreInvalid);
  if (!cold && !deep) {
    if (priorityRaw !== undefined) throw new Error(ossRestoreInvalid);
    return { days };
  }
  const tier = priorityRaw === undefined ? 'Standard' : priorityRaw;
  if (tier !== 'Standard' && tier !== 'Expedited' && !(cold && tier === 'Bulk')) throw new Error(ossRestoreInvalid);
  return { days, tier };
}
export type OssRestoreState = { state: 'not-restored' | 'restoring' | 'restored' | 'expired' | 'unknown'; expiresAt: string | null };
export function parseOssRestore(raw: unknown, now = Date.now()): OssRestoreState {
  if (raw === undefined || raw === null) return { state: 'not-restored', expiresAt: null };
  if (typeof raw !== 'string' || raw.length > 256) return { state: 'unknown', expiresAt: null };
  if (/^ongoing-request="true"$/u.test(raw.trim())) return { state: 'restoring', expiresAt: null };
  const match = /^ongoing-request="false",\s*expiry-date="([^"]+)"$/u.exec(raw.trim());
  if (!match) return { state: 'unknown', expiresAt: null };
  const expiry = Date.parse(match[1]!);
  if (!Number.isFinite(expiry)) return { state: 'unknown', expiresAt: null };
  return { state: expiry > now ? 'restored' : 'expired', expiresAt: new Date(expiry).toISOString() };
}
/** 仅已知可写元数据或明确的 HTTP/OSS 事实；未知自定义头不得静默丢失。 */
const metadataNames = new Set(['content-type', 'content-encoding', 'content-language', 'content-disposition', 'cache-control', 'expires']);
const responseFacts = new Set([
  'date',
  'server',
  'connection',
  'keep-alive',
  'etag',
  'last-modified',
  'content-length',
  'content-md5',
  'accept-ranges',
  'transfer-encoding',
  'vary',
  'x-oss-request-id',
  'x-oss-server-time',
  'x-oss-hash-crc64ecma',
  'x-oss-storage-class',
  'x-oss-object-type',
  'x-oss-version-id',
  'x-oss-server-side-encryption',
  'x-oss-server-side-encryption-key-id',
  'x-oss-next-append-position',
  'x-oss-sealed-time',
  'x-oss-transition-time',
  'x-oss-expiration',
  'x-oss-restore',
  'x-oss-process-status',
  'x-oss-request-charged',
  'x-oss-tagging-count',
  'x-oss-object-worm-mode',
  'x-oss-object-worm-retain-until-date',
  'x-oss-object-restore-priority',
  'access-control-allow-origin',
  'access-control-allow-methods',
  'access-control-allow-headers',
  'access-control-max-age',
  'access-control-expose-headers',
]);
export function ossMetadataPreservation(headers: Record<string, unknown>): { editable: Record<string, string>; unsupported: string[] } {
  const editable: Record<string, string> = Object.create(null),
    unsupported: string[] = [];
  for (const [raw, value] of Object.entries(headers)) {
    const key = raw.toLowerCase();
    if (metadataNames.has(key) || /^x-oss-meta-[a-z0-9_-]{1,128}$/u.test(key)) {
      if (typeof value !== 'string' || value.length > 2048 || Array.from(value).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) > 126) || Object.hasOwn(editable, key)) {
        unsupported.push(key);
        continue;
      }
      editable[key] = value;
    } else if (!responseFacts.has(key)) unsupported.push(key);
  }
  return { editable, unsupported };
}
