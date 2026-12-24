import { createHash, randomUUID } from 'node:crypto';

export const maxOssEditableBytes = 5 * 1024 ** 2;
export const ossTextEditUnavailable = 'OSS 文本不是可完整核验的 5MiB 以内 UTF-8 文件。';
export const ossTextEditExpired = '文本编辑凭据已失效，请重新读取原文件；不会自动覆盖或重试。';
export interface OssTextEditBinding {
  sourceId: string;
  profileRevision: string | number;
  credentialEpoch: string | number;
  container: string;
  path: string;
  identity: string;
  size: number;
}
export interface OssTextDraft {
  editId: string;
  text: string;
  size: number;
  identity: string;
  encoding: 'utf-8';
  canOverwrite: false;
}
interface EditRecord {
  binding: Readonly<OssTextEditBinding>;
  digest: string;
  expires: number;
  claim?: string;
}
export interface OssTextClaim {
  editId: string;
  claimId: string;
  bytes: Buffer;
  sourceDigest: string;
  binding: Readonly<OssTextEditBinding>;
  digest: string;
}
const invalid = (): never => {
  throw new Error(ossTextEditUnavailable);
};
const expired = (): never => {
  throw new Error(ossTextEditExpired);
};
const validSize = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= maxOssEditableBytes;
function safeText(text: string): boolean {
  // 纯文本只允许常用制表和换行控制符；二进制和隐藏控制字符不进入编辑器。
  return Array.from(text).every((c) => !/\p{Cc}/u.test(c) || c === '\t' || c === '\n' || c === '\r');
}
export function ossTextDigest(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}
export function decodeOssEditableText(bytes: Uint8Array): string {
  if (!validSize(bytes.byteLength)) invalid();
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return invalid();
  }
  if (!safeText(text) || !Buffer.from(text, 'utf8').equals(Buffer.from(bytes))) invalid();
  return text;
}
export function encodeOssEditableText(value: unknown): Buffer {
  if (typeof value !== 'string' || value.length > maxOssEditableBytes || !safeText(value)) return invalid();
  if (!validSize(Buffer.byteLength(value, 'utf8'))) return invalid();
  const bytes = Buffer.from(value, 'utf8');
  // Node 的 UTF-8 编码会替换孤立 surrogate；不允许静默修复。
  if (decodeOssEditableText(bytes) !== value) return invalid();
  return bytes;
}
/** 调用者必须提供已按来源/对象 ETag 核验的读流；按声明大小和上限逐段验证。 */
export async function collectOssEditableText(stream: AsyncIterable<Uint8Array>, expected: number, signal: AbortSignal): Promise<Buffer> {
  if (!validSize(expected) || signal.aborted) return invalid();
  let count = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    if (signal.aborted || !(chunk instanceof Uint8Array)) return invalid();
    count += chunk.byteLength;
    if (count > expected || count > maxOssEditableBytes) return invalid();
    chunks.push(Buffer.from(chunk));
  }
  if (signal.aborted || count !== expected) return invalid();
  const bytes = Buffer.concat(chunks, count);
  decodeOssEditableText(bytes);
  return bytes;
}
function checkedBinding(value: OssTextEditBinding): Readonly<OssTextEditBinding> {
  if (!validSize(value.size) || !value.sourceId || !value.container || !value.path || !value.identity || !['string', 'number'].includes(typeof value.profileRevision) || !['string', 'number'].includes(typeof value.credentialEpoch))
    return invalid();
  return Object.freeze({ ...value });
}
function sameBinding(a: ReadOnlyBinding, b: ReadOnlyBinding): boolean {
  return a.sourceId === b.sourceId && a.profileRevision === b.profileRevision && a.credentialEpoch === b.credentialEpoch && a.container === b.container && a.path === b.path && a.identity === b.identity && a.size === b.size;
}
type ReadOnlyBinding = Readonly<OssTextEditBinding>;
/** 本机只保留精确对象和原文摘要，不持久化文本、签名链接或认证信息。 */
export function createOssTextEditVault(now: () => number = Date.now, ttl = 10 * 60_000, limit = 32) {
  const drafts = new Map<string, EditRecord>();
  function expire() {
    for (const [id, record] of drafts) if (!record.claim && record.expires <= now()) drafts.delete(id);
  }
  function open(binding: OssTextEditBinding, bytes: Uint8Array): OssTextDraft {
    const checked = checkedBinding(binding);
    if (bytes.byteLength !== checked.size) return invalid();
    const text = decodeOssEditableText(bytes);
    expire();
    if (drafts.size >= limit) return expired();
    const editId = randomUUID();
    drafts.set(editId, { binding: checked, digest: ossTextDigest(bytes), expires: now() + ttl });
    return { editId, text, size: checked.size, identity: checked.identity, encoding: 'utf-8', canOverwrite: false };
  }
  function readBinding(editId: string, sourceId: string): ReadOnlyBinding {
    expire();
    const draft = drafts.get(editId);
    if (!draft || draft.claim || draft.binding.sourceId !== sourceId) return expired();
    return draft.binding;
  }
  function claim(editId: string, current: OssTextEditBinding, text: unknown): OssTextClaim {
    expire();
    const draft = drafts.get(editId);
    if (!draft || draft.claim || !sameBinding(draft.binding, checkedBinding(current))) return expired();
    const bytes = encodeOssEditableText(text);
    const claimId = randomUUID();
    draft.claim = claimId;
    return { editId, claimId, bytes, binding: draft.binding, sourceDigest: draft.digest, digest: ossTextDigest(bytes) };
  }
  function verifyOriginal(claim: OssTextClaim, bytes: Uint8Array): void {
    const draft = drafts.get(claim.editId);
    if (!draft || draft.claim !== claim.claimId || bytes.byteLength !== draft.binding.size || ossTextDigest(bytes) !== draft.digest) return expired();
    decodeOssEditableText(bytes);
  }
  /** 只有已确定未发送写请求的校验失败可释放。写入已请求/结果未知，销毁旧凭据不重发。 */
  function finish(claim: OssTextClaim, disposition: 'not-sent' | 'write-attempted'): void {
    const draft = drafts.get(claim.editId);
    if (!draft || draft.claim !== claim.claimId) return;
    if (disposition === 'write-attempted' || draft.expires <= now()) drafts.delete(claim.editId);
    else delete draft.claim;
  }
  function invalidateSource(sourceId: string) {
    for (const [id, record] of drafts) if (record.binding.sourceId === sourceId) drafts.delete(id);
  }
  return { open, readBinding, claim, verifyOriginal, finish, invalidateSource };
}
