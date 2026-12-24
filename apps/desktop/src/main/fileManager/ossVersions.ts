import { createHmac, timingSafeEqual } from 'node:crypto';

/** 历史版本 ID 是 OSS 不透明标识，不作为路径、URL 或数字解释。 */
export interface OssVersionEntry {
  key: string;
  versionId: string;
  kind: 'object' | 'delete-marker';
  isLatest: boolean;
  modifiedAt: string;
  etag?: string;
  size?: number;
}
export interface OssVersionScope {
  sourceId: string;
  bucket: string;
  prefix?: string;
  configRevision: string;
  credentialEpoch: string;
}
export interface OssVersionPage {
  entries: OssVersionEntry[];
  nextCursor: string | null;
}
type VersionMarker = { keyMarker: string; versionIdMarker: string };
export type RawVersionPage = { Version?: unknown; DeleteMarker?: unknown; IsTruncated?: unknown; NextKeyMarker?: unknown; NextVersionIdMarker?: unknown; Prefix?: unknown; EncodingType?: unknown };
type Headers = Record<string, string>;
export type VersionFacts = { versionId: string; etag: string; size: number; type: 'Normal' | 'Multipart'; metadata: Headers; acl: 'default' | 'private' | 'public-read' | 'public-read-write'; tags: Record<string, string> };
/** 必须提供账户重验、主进程签名 transport 和耐久写屏障；不能用 renderer 传入的元数据冒充已核验事实。 */
export interface OssVersionTransport {
  assertCurrent(scope: OssVersionScope): Promise<void>;
  listRaw(key: string, marker: VersionMarker | null, maxKeys: number): Promise<RawVersionPage>;
  versionStatus(): Promise<'Enabled' | 'Suspended' | 'Disabled'>;
  headVersion(key: string, versionId: string): Promise<VersionFacts>;
  getVersion(key: string, versionId: string, etag: string): Promise<{ bytes: Uint8Array; versionId: string; etag: string }>;
  removeVersion(key: string, versionId: string): Promise<{ versionId: string; deleteMarker: boolean }>;
  copyVersion(key: string, versionId: string, headers: Headers): Promise<{ versionId: string; etag: string }>;
  putVersion(key: string, bytes: Uint8Array, headers: Headers): Promise<{ versionId: string; etag: string }>;
}
export interface OssVersionWriteFence {
  /** 持久、原子保留针对 source/bucket/key 的 single-flight; 未知状态不得通过进程重启或重试绕过。 */
  begin(scope: OssVersionScope, key: string, operationId: string, plan?: { action: OssVersionAction; versionId: string; etag?: string }): Promise<void>;
  finish(scope: OssVersionScope, key: string, operationId: string, outcome: 'verified' | 'not-written' | 'unknown'): Promise<void>;
  observe?(scope: OssVersionScope, key: string, operationId: string, versionId: string): Promise<void>;
  pending?(scope: OssVersionScope, key: string): Promise<{ action?: OssVersionAction; versionId?: string; observedVersionId?: string } | null>;
}
export type OssVersionAction = 'permanent-delete' | 'restore-marker' | 'restore-version' | 'save-text';
type Proof = { scope: OssVersionScope; key: string; version: OssVersionEntry; action: OssVersionAction; expires: number; operationId: string };
type Cursor = { scope: OssVersionScope; key: string; marker: VersionMarker; expires: number };
function fail(value: string): never {
  throw new Error(value);
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('OSS 版本响应格式异常。');
  return value as Record<string, unknown>;
}
function clean(value: unknown, max = 4096): string {
  if (typeof value !== 'string' || !value || value.length > max || Array.from(value).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) return fail('OSS 版本身份无效。');
  return value;
}
function sameScope(a: OssVersionScope, b: OssVersionScope): boolean {
  return a.sourceId === b.sourceId && a.bucket === b.bucket && a.configRevision === b.configRevision && a.credentialEpoch === b.credentialEpoch && (a.prefix ?? '') === (b.prefix ?? '');
}
function bool(value: unknown): boolean {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return fail('OSS 未返回明确的当前版本标识。');
}
function list(value: unknown): unknown[] {
  return value === undefined || value === null ? [] : Array.isArray(value) ? value : [value];
}
function normalizeEntry(raw: unknown, kind: OssVersionEntry['kind']): OssVersionEntry {
  const row = record(raw);
  const modifiedAt = clean(row.LastModified, 80);
  if (!Number.isFinite(Date.parse(modifiedAt))) return fail('OSS 版本时间无效。');
  const entry: OssVersionEntry = { key: clean(row.Key), versionId: clean(row.VersionId, 1024), kind, isLatest: bool(row.IsLatest), modifiedAt };
  if (kind === 'object') {
    const size = typeof row.Size === 'number' ? row.Size : typeof row.Size === 'string' && /^\d+$/.test(row.Size) ? Number(row.Size) : NaN;
    if (!Number.isSafeInteger(size) || size < 0) return fail('OSS 版本大小无效。');
    entry.size = size;
    entry.etag = clean(row.ETag, 256);
  }
  return entry;
}
/** SDK 6.23 的 listObjectVersions 丢弃 DeleteMarker.IsLatest；必须读取签名请求的原始 XML 解析结果。 */
export function normalizeVersionPage(response: RawVersionPage, key: string): { entries: OssVersionEntry[]; next: VersionMarker | null } {
  if (response.EncodingType !== undefined && response.EncodingType !== null && response.EncodingType !== '') return fail('未经明确解码的 OSS 版本响应。');
  if (response.Prefix !== undefined && response.Prefix !== key) return fail('OSS 版本查询范围不一致。');
  const rows = [...list(response.Version).map((x) => normalizeEntry(x, 'object')), ...list(response.DeleteMarker).map((x) => normalizeEntry(x, 'delete-marker'))];
  if (rows.length > 1000) return fail('OSS 版本分页超限。');
  const entries = rows.filter((x) => x.key === key);
  const seen = new Set<string>();
  for (const x of entries) {
    if (seen.has(x.versionId)) return fail('OSS 版本身份重复。');
    seen.add(x.versionId);
  }
  if (entries.filter((x) => x.isLatest).length > 1) return fail('OSS 返回多个当前版本。');
  // 不猜官方 XML 中两个列表合并后的全序；时间相同的不同 opaque ID 保留服务端分页语义。
  entries.sort((a, b) => Number(b.isLatest) - Number(a.isLatest) || Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt));
  if (!bool(response.IsTruncated)) return { entries, next: null };
  const nextKey = clean(response.NextKeyMarker);
  // prefix 邻居不能继续作为本对象的历史页；服务按 key 字典序返回。
  if (nextKey !== key) return { entries, next: null };
  const nextVersion = clean(response.NextVersionIdMarker, 1024);
  return { entries, next: { keyMarker: nextKey, versionIdMarker: nextVersion } };
}
function equalVersion(a: OssVersionEntry, b: OssVersionEntry): boolean {
  return a.key === b.key && a.versionId === b.versionId && a.kind === b.kind && a.etag === b.etag && a.size === b.size;
}
function snapshotFacts(facts: VersionFacts): VersionFacts {
  return { ...facts, metadata: { ...facts.metadata }, tags: { ...facts.tags } };
}
function etag(value: string): string {
  return clean(value, 256).replace(/^"|"$/g, '');
}
function sameRecord(a: Record<string, string>, b: Record<string, string>): boolean {
  return (
    Object.keys(a)
      .sort()
      .every((k) => Object.prototype.hasOwnProperty.call(b, k) && a[k] === b[k]) && Object.keys(a).length === Object.keys(b).length
  );
}
const metadataKeys = new Set([
  'content-type',
  'content-encoding',
  'content-language',
  'content-disposition',
  'cache-control',
  'expires',
  'x-oss-storage-class',
  'x-oss-server-side-encryption',
  'x-oss-server-side-encryption-key-id',
  'x-oss-server-side-data-encryption',
]);
/** 仅投递给 PUT 的可保留元数据；原 HEAD 未识别的业务属性由 transport 拒绝，而非静默丢弃。 */
export function preserveVersionHeaders(facts: VersionFacts, forText: boolean): Headers {
  if (!['Normal', 'Multipart'].includes(facts.type) || !['default', 'private'].includes(facts.acl)) return fail('该对象类型或 ACL 无法完整保留。');
  const headers: Headers = {};
  let metaBytes = 0;
  for (const [raw, value] of Object.entries(facts.metadata)) {
    const key = raw.toLowerCase();
    if (!metadataKeys.has(key) && !/^x-oss-meta-[a-z0-9!#$%&'*+.^_`|~-]+$/i.test(key)) return fail('存在未支持的 OSS 元数据，不能安全覆盖。');
    if (typeof value !== 'string' || value.includes('\r') || value.includes('\n') || value.includes(String.fromCharCode(0)) || Object.prototype.hasOwnProperty.call(headers, key)) return fail('OSS 元数据无法安全写入。');
    if (key.startsWith('x-oss-meta-')) metaBytes += Buffer.byteLength(key + value);
    headers[key] = value;
  }
  if (metaBytes > 8192) return fail('OSS 用户元数据超限。');
  if (!headers['content-type'] || !headers['x-oss-storage-class']) return fail('对象内容类型或存储类型未完整核验。');
  const encryption = headers['x-oss-server-side-encryption'];
  if (encryption && encryption !== 'AES256' && encryption !== 'KMS') return fail('无法保留此对象加密策略。');
  if (encryption === 'KMS' && !headers['x-oss-server-side-encryption-key-id']) return fail('KMS 密钥身份未完整核验。');
  if (!encryption && (headers['x-oss-server-side-encryption-key-id'] || headers['x-oss-server-side-data-encryption'])) return fail('OSS 加密元数据不一致。');
  if (forText && (!/^text\/|^application\/(?:json|xml|javascript)(?:;|$)/i.test(headers['content-type']) || !['', 'identity'].includes(headers['content-encoding'] ?? '') || !['Standard', 'IA'].includes(headers['x-oss-storage-class'])))
    return fail('此对象不是可安全原位保存的普通文本。');
  const tags = Object.entries(facts.tags);
  if (tags.length > 10) return fail('OSS 标签超限。');
  headers['x-oss-object-acl'] = facts.acl;
  if (tags.length) headers['x-oss-tagging'] = tags.map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');
  return headers;
}

export class OssVersionSession {
  constructor(
    private readonly scope: OssVersionScope,
    private readonly transport: OssVersionTransport,
    private readonly fence: OssVersionWriteFence,
    private readonly secret: Buffer,
    private readonly now = () => Date.now(),
  ) {
    if (secret.length < 32) fail('版本凭证签名密钥不足。');
  }
  private check(key: string): void {
    clean(key);
    if (key.endsWith('/') || key.startsWith('/') || key.split('/').some((x) => x === '.' || x === '..') || (this.scope.prefix && !key.startsWith(this.scope.prefix))) fail('对象不在授权路径中。');
  }
  private sign<T extends object>(kind: string, value: T): string {
    const bytes = Buffer.from(JSON.stringify(value)).toString('base64url');
    return (
      bytes +
      '.' +
      createHmac('sha256', this.secret)
        .update(kind + '\0' + bytes)
        .digest('base64url')
    );
  }
  private verify<T>(kind: string, token: string): T {
    const parts = token.split('.');
    if (parts.length !== 2 || token.length > 32768) fail('版本凭证无效。');
    const actual = Buffer.from(parts[1]!, 'base64url');
    const expected = createHmac('sha256', this.secret)
      .update(kind + '\0' + parts[0])
      .digest();
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) fail('版本凭证无效。');
    return JSON.parse(Buffer.from(parts[0]!, 'base64url').toString('utf8')) as T;
  }
  private async current(): Promise<void> {
    await this.transport.assertCurrent(this.scope);
  }
  async pending(key: string) {
    this.check(key);
    return this.fence.pending?.(this.scope, key) ?? null;
  }
  async status() {
    await this.current();
    return this.transport.versionStatus();
  }
  async page(key: string, cursor?: string, limit = 100): Promise<OssVersionPage> {
    this.check(key);
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) fail('版本页大小无效。');
    let marker: VersionMarker | null = null;
    if (cursor) {
      const data = this.verify<Cursor>('cursor', cursor);
      if (!sameScope(data.scope, this.scope) || data.key !== key || data.expires < this.now()) fail('版本游标已失效。');
      marker = data.marker;
    }
    await this.current();
    const response = normalizeVersionPage(await this.transport.listRaw(key, marker, limit), key);
    await this.current();
    if (response.next && marker && response.next.keyMarker === marker.keyMarker && response.next.versionIdMarker === marker.versionIdMarker) fail('OSS 版本分页没有前进。');
    return { entries: response.entries, nextCursor: response.next ? this.sign('cursor', { scope: this.scope, key, marker: response.next, expires: this.now() + 5 * 60_000 }) : null };
  }
  async find(key: string, versionId: string): Promise<OssVersionEntry | null> {
    let cursor: string | undefined;
    for (let page = 0; page < 100; page++) {
      const result = await this.page(key, cursor, 1000);
      const match = result.entries.find((x) => x.versionId === versionId);
      if (match) return match;
      cursor = result.nextCursor ?? undefined;
      if (!cursor) return null;
    }
    return fail('版本历史超过核验范围，请刷新或缩小操作范围。');
  }
  private async facts(key: string, version: OssVersionEntry): Promise<VersionFacts> {
    if (version.kind !== 'object') return fail('删除标记没有可下载内容。');
    await this.current();
    const f = snapshotFacts(await this.transport.headVersion(key, version.versionId));
    await this.current();
    if (f.versionId !== version.versionId || etag(f.etag) !== etag(version.etag!) || f.size !== version.size) fail('历史版本已改变或未得到精确核验。');
    return f;
  }
  async inspect(key: string, versionId: string): Promise<VersionFacts> {
    this.check(key);
    const found = await this.find(key, clean(versionId, 1024));
    if (!found) return fail('该历史版本已经不存在。');
    return this.facts(key, found);
  }
  async download(key: string, versionId: string): Promise<Uint8Array> {
    const facts = await this.inspect(key, versionId);
    await this.current();
    const result = await this.transport.getVersion(key, versionId, facts.etag);
    await this.current();
    if (result.versionId !== versionId || etag(result.etag) !== etag(facts.etag) || result.bytes.byteLength !== facts.size) fail('下载的历史版本与核验身份不一致。');
    return result.bytes;
  }
  async prepare(key: string, versionId: string, action: OssVersionAction, operationId: string): Promise<{ token: string; entry: OssVersionEntry }> {
    this.check(key);
    clean(operationId, 128);
    const version = await this.find(key, clean(versionId, 1024));
    if (!version) return fail('历史版本不存在。');
    if (version.versionId === 'null' && ['permanent-delete', 'restore-marker'].includes(action)) fail('null 版本无法安全永久删除。');
    if (action === 'restore-marker' && (version.kind !== 'delete-marker' || !version.isLatest)) fail('仅当前删除标记可恢复。');
    if (action === 'permanent-delete' && version.kind !== 'object') fail('删除标记必须走明确恢复操作。');
    if ((action === 'save-text' || action === 'restore-version') && version.kind !== 'object') fail('无法复制删除标记。');
    if (action === 'save-text' && !version.isLatest) fail('原位编辑需要当前版本，请另存或重新打开。');
    if (action === 'save-text' || action === 'restore-version') {
      if ((await this.transport.versionStatus()) !== 'Enabled') fail('仅已开启版本控制的桶支持安全保留旧版本写入。');
      preserveVersionHeaders(await this.facts(key, version), action === 'save-text');
    }
    return { entry: version, token: this.sign('proof', { scope: this.scope, key, version, action, operationId, expires: this.now() + 2 * 60_000 }) };
  }
  async execute(token: string, confirmed: boolean, bytes?: Uint8Array, expectedKey?: string): Promise<{ result: 'deleted' | 'restored-marker' | 'new-version'; versionId: string; current: boolean }> {
    if (!confirmed) fail('需明确确认单项版本操作。');
    const plan = this.verify<Proof>('proof', token);
    if (!sameScope(plan.scope, this.scope) || plan.expires < this.now()) fail('版本操作凭证过期。');
    this.check(plan.key);
    if (expectedKey !== undefined && plan.key !== expectedKey) fail('版本操作范围不一致。');
    await this.fence.begin(this.scope, plan.key, plan.operationId, { action: plan.action, versionId: plan.version.versionId, etag: plan.version.etag });
    let writeStarted = false;
    try {
      const version = await this.find(plan.key, plan.version.versionId);
      if (!version || !equalVersion(version, plan.version) || version.isLatest !== plan.version.isLatest) fail('版本或当前状态已变化，请刷新确认。');
      if (plan.action === 'permanent-delete' || plan.action === 'restore-marker') {
        await this.current();
        writeStarted = true;
        const receipt = await this.transport.removeVersion(plan.key, version.versionId);
        if (receipt.versionId !== version.versionId || receipt.deleteMarker !== (version.kind === 'delete-marker')) fail('删除回执身份未核验。');
        if (await this.find(plan.key, version.versionId)) fail('删除后仍可见原版本，结果需要核对。');
        await this.fence.finish(this.scope, plan.key, plan.operationId, 'verified');
        return { result: plan.action === 'restore-marker' ? 'restored-marker' : 'deleted', versionId: version.versionId, current: false };
      }
      const old = await this.facts(plan.key, version);
      const headers = preserveVersionHeaders(old, plan.action === 'save-text');
      if (plan.action === 'save-text' && (!bytes || bytes.byteLength > 5 * 1024 * 1024)) fail('文本保存体积超限。');
      if ((await this.transport.versionStatus()) !== 'Enabled') fail('桶版本控制已变化，请另存。');
      await this.current();
      writeStarted = true;
      const receipt =
        plan.action === 'restore-version'
          ? await this.transport.copyVersion(plan.key, version.versionId, { ...headers, 'x-oss-metadata-directive': 'COPY', 'x-oss-tagging-directive': 'REPLACE', 'x-oss-copy-source-if-match': old.etag })
          : await this.transport.putVersion(plan.key, bytes!, headers);
      const newId = clean(receipt.versionId, 1024);
      if (newId === 'null' || newId === version.versionId) fail('写入未返回全新版本身份。');
      await this.fence.observe?.(this.scope, plan.key, plan.operationId, newId);
      const fresh = await this.find(plan.key, newId);
      const kept = await this.find(plan.key, version.versionId);
      if (!fresh || fresh.kind !== 'object' || !kept || !equalVersion(kept, version) || etag(fresh.etag!) !== etag(receipt.etag)) fail('新旧版本未完整回读。');
      const checked = await this.facts(plan.key, fresh);
      if (!sameRecord(old.metadata, checked.metadata) || old.acl !== checked.acl || !sameRecord(old.tags, checked.tags) || checked.size !== (plan.action === 'save-text' ? bytes!.byteLength : old.size))
        fail('新版本属性与预期不一致，请核对后再操作。');
      if (plan.action === 'save-text') {
        const reread = await this.transport.getVersion(plan.key, newId, checked.etag);
        if (reread.versionId !== newId || etag(reread.etag) !== etag(checked.etag) || !Buffer.from(reread.bytes).equals(Buffer.from(bytes!))) fail('新文本内容未能完整核验。');
      }
      await this.fence.finish(this.scope, plan.key, plan.operationId, 'verified');
      return { result: 'new-version', versionId: newId, current: fresh.isLatest };
    } catch (error) {
      await this.fence.finish(this.scope, plan.key, plan.operationId, writeStarted ? 'unknown' : 'not-written');
      if (writeStarted) throw new Error('OSS 版本操作结果待核对，已冻结自动重放。');
      throw error;
    }
  }
}
