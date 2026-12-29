import {
  ossTransferEntryLimit,
  ossBatchEntryLimit,
  type FileManagerEntry,
  type FileManagerListing,
  type FileManagerRequest,
  type FileManagerLocation,
  type FileManagerTransfer,
  type FileManagerSource,
  type FileManagerResponse,
  type OssConnectionCode,
} from '@astra/shared';

export function bytes(value: number | null) {
  if (value === null || !Number.isFinite(value) || value < 0) return '—';
  if (value < 1024) return value + ' B';
  const unit = Math.min(4, Math.floor(Math.log(value) / Math.log(1024)));
  return (value / 1024 ** unit).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][unit];
}
export type PrefixQuery = { prefix: string; recursive: boolean };
export type PageOptions = { query?: PrefixQuery | null; cursor?: string };
export async function readListing(
  request: (input: FileManagerRequest) => Promise<FileManagerResponse>,
  visit: { sourceId: string; location: FileManagerLocation; browseScope?: string },
  { query = null, cursor }: PageOptions = {},
): Promise<FileManagerListing> {
  const scope = { sourceId: visit.sourceId, expectedBrowseScope: visit.browseScope };
  const response = await request(
    query === null
      ? { ...scope, action: 'list', location: visit.location, cursor }
      : { ...scope, action: 'oss-manage', operation: { kind: 'search', location: { container: visit.location.container, path: query.prefix }, delimiter: query.recursive ? undefined : '/', cursor } },
  );
  if (response && !Array.isArray(response)) {
    if ('kind' in response && response.kind === 'browse-failure') throw new BrowseFailure(response.code);
    if (query !== null && 'kind' in response && response.kind === 'search') return { entries: response.entries, nextCursor: response.nextCursor, canCreateDirectory: false, canUpload: false, browseScope: visit.browseScope };
    if (query === null && 'canUpload' in response && Array.isArray(response.entries)) {
      if (visit.browseScope && response.browseScope !== visit.browseScope) throw new BrowseFailure('location_changed');
      return response;
    }
  }
  throw new BrowseFailure('unknown');
}
export function confirmOssTransfer(location: FileManagerLocation, zh: boolean) {
  return window.confirm(
    zh
      ? '确认传输到 ' + ossAddress(location) + '？跨连接或跨地域复制会经由本机，可能产生出网流量、请求和存储费用。只复制文件内容，不保留 ACL、标签和元数据。移动后需另行确认删除源文件。'
      : 'Transfer to ' +
          ossAddress(location) +
          '? Cross-connection or cross-region copies stream via this computer and may incur egress, request and storage costs. Only file contents are copied. Deleting the originals requires separate confirmation.',
  );
}

export const transferNeedsReview = (job: FileManagerTransfer) => job.moveReview || job.status === 'interrupted' || job.status === 'failed' || (job.status === 'paused' && !!job.error);
export const canTransferOss = (entries: FileManagerEntry[]) => entries.length > 0 && entries.length <= ossTransferEntryLimit && entries.every((item) => item.kind === 'directory' || (item.kind === 'file' && item.canRead && item.canCopy));
export const canEditOssHeaders = (entries: FileManagerEntry[]) =>
  entries.length > 0 && entries.length <= 100 && entries.every((entry) => entry.kind === 'file' && entry.identity && (!entry.storageClass || ['Standard', 'IA'].includes(entry.storageClass)));
export const canDeleteOss = (entries: FileManagerEntry[]) => entries.length > 0 && entries.length <= ossBatchEntryLimit && entries.every((item) => ['directory', 'file', 'link'].includes(item.kind));

export type OssPathEntry = { location: FileManagerLocation; label: string };

// 只生成授权根以内的真实祖先。保留连续斜线、空格和百分号，避免 URL 解析改变原始对象键。
export function ossAncestors(source: FileManagerSource, { container, path }: FileManagerLocation): OssPathEntry[] {
  const root = { container: source.bucket ?? '', path: source.prefix ?? '' };
  const result = [{ location: root, label: source.bucket ? source.bucket + (root.path ? '/' + root.path : '') : source.name }];
  if (!container || !path.startsWith(root.path) || (root.container && root.container !== container)) return result;
  if (!root.container) result.push({ location: { container, path: '' }, label: container });
  for (let offset = root.path.length; offset < path.length;) {
    const slash = path.indexOf('/', offset);
    if (slash < 0) break;
    result.push({ location: { container, path: path.slice(0, slash + 1) }, label: path.slice(offset, slash) || '/' });
    offset = slash + 1;
  }
  return result;
}

export function ossFolderAt(address: string, source: Pick<FileManagerSource, 'name' | 'bucket' | 'prefix'>): OssPathEntry | null {
  if (address === 'oss://' && !source.bucket) return { location: { container: '', path: '' }, label: source.name };
  const parts = /^oss:\/\/([a-z0-9][a-z0-9-]{1,61}[a-z0-9])(?:\/(.*))?$/u.exec(address);
  if (!parts || (source.bucket && parts[1] !== source.bucket)) return null;
  const container = parts[1];
  const path = parts[2] && !parts[2].endsWith('/') ? parts[2] + '/' : (parts[2] ?? '');
  if (!path.startsWith(source.prefix ?? '') || /\p{Cc}/u.test(path) || new TextEncoder().encode(path).length > 1023) return null;
  return { location: { container, path }, label: path.split('/').at(-2) || container };
}

export function ossAddress(location: FileManagerLocation) {
  return location.container ? 'oss://' + location.container + '/' + location.path : 'oss://';
}

export const ossConnectionMessages: Record<OssConnectionCode, [string, string]> = {
  ok: ['只读列表请求成功。连接与对应读取权限已验证；未保存配置，未验证写权限。', 'Read-only list request succeeded. Configuration was not saved; write permission was not tested.'],
  configuration: ['连接配置无法核验，请检查授权码、连接方式及确认项。', 'Check the grant code, connection mode and confirmations.'],
  region: ['地域格式不正确，请填写 OSS 地域，如 oss-cn-hangzhou；内网由连接方式选择。', 'Use an OSS region such as oss-cn-hangzhou; select Internal separately.'],
  endpoint: ['Endpoint 与地域或连接方式不匹配。公网可留空（自动选择地域地址）；内网或 CNAME 需指定 Bucket。', 'Endpoint must match region and mode. Leave public endpoint blank for the region default; Internal/CNAME require a bucket.'],
  bucket: ['Bucket 名称格式不正确，请检查小写字母、数字与连字符。', 'Check the bucket name (lowercase letters, digits and hyphens).'],
  prefix: ['授权前缀必须指定 Bucket，以 / 结尾且不以前导 / 开头。', 'A prefix needs a bucket, a trailing slash and no leading slash.'],
  credentials: ['访问密钥无效、含首尾空格或需要重新填写。', 'Access keys are invalid, have surrounding spaces, or must be re-entered.'],
  sts: ['未提供有效的 STS Token 或过期时间，或与永久密钥混用。', 'STS token or expiry is missing/invalid, or mixed with permanent keys.'],
  storage: ['本机安全存储不可用，请检查系统钥匙串和 Astra 数据目录权限。', 'Secure local storage unavailable. Check system keychain and Astra data-directory permissions.'],
  busy: ['该来源正在使用，或存在尚未核对的旧传输；请先处理传输记录，系统不会自动重发。', 'The source is busy or has unresolved transfers. Review the transfer history first; operations are not replayed automatically.'],
  save_unknown: ['本机配置写入结果未确认。请关闭弹窗后刷新来源核对，不要直接重复保存。', 'Local save result is unconfirmed. Close and refresh sources before trying again.'],
  dns: ['DNS 无法解析端点，请检查网络和连接方式。', 'DNS lookup failed. Check networking and connection mode.'],
  tls: ['HTTPS 证书未通过校验；检查端点和系统信任，不要关闭证书校验。', 'HTTPS certificate verification failed. Check endpoint and system trust; do not disable verification.'],
  network: ['无法建立或维持网络连接；内网端点需要可达的授权网络。', 'Network connection failed. Internal endpoints require an authorized reachable network.'],
  timeout: ['连接测试超时，未确认连接成功。', 'Connection test timed out; success is unconfirmed.'],
  redirect: ['端点返回重定向，已停止请求。请检查地域与连接方式。', 'Endpoint redirected. Request stopped; check region and mode.'],
  access_denied: ['OSS 拒绝当前读取操作。', 'OSS denied the requested read operation.'],
  signature: ['OSS 签名不匹配或系统时间异常，请核对密钥、地域和系统时间。', 'OSS signature mismatch or clock skew. Check keys, region and system time.'],
  bucket_missing: ['指定 Bucket 不存在或未能访问，请核对名称与地域。', 'Bucket missing or inaccessible. Check bucket and region.'],
  service: ['OSS 服务暂未完成请求，请稍后手动测试。', 'OSS service could not finish the request. Test again later.'],
  unknown: ['结果未确认，请核对配置或本机权限。未自动重复请求。', 'Result unconfirmed. Check configuration or local permissions. No automatic retry.'],
};

type PlanCode = Extract<FileManagerResponse, { kind: 'oss-plan-failure' }>['code'];
const planMessages: Record<PlanCode, [string, string]> = {
  cancelled: ['已取消本次操作，未复制或删除文件。', 'Cancelled. No files were copied or deleted.'],
  transfer_limit: ['每次最多传输 10,000 个对象，请分目录选择。', 'Select up to 10,000 objects per transfer. Split the selection by folder.'],
  batch_limit: ['同地域操作每批最多 1,000 个对象，请缩小范围或关闭未完成的操作。', 'Select up to 1,000 objects per batch or close pending reviews.'],
  queue_full: ['传输队列空间不足，请清理已结束的记录或减少选择。', 'The queue is full. Clear finished transfers or select fewer items.'],
  name_conflict: ['所选文件包含重名或仅大小写不同的目标，请分别上传。', 'Some names are identical or differ only in case. Upload them separately.'],
  changed: ['来源或目标已变化，请刷新目录后重新选择。', 'Source or destination changed. Refresh and select the items again.'],
  busy: ['所选对象有未完成的操作，请先核对传输队列和版本记录。', 'Resolve pending transfers and version operations for the selected objects first.'],
  attributes: ['无法核验对象属性，不能移动源文件。可以改为复制。', 'Could not verify object attributes for a move. Try copying instead.'],
  storage: ['无法安全保存传输断点，请检查系统钥匙串和本机存储权限。', 'Cannot save a secure checkpoint. Check the keychain and local permissions.'],
  unverified: ['无法核验目标对象，请检查读取权限和网络。', 'Could not verify the destination. Check read permissions and network access.'],
};
export function planFailureText(code: PlanCode, zh: boolean) {
  return planMessages[code][zh ? 0 : 1];
}

type BrowseCode = Extract<FileManagerResponse, { kind: 'browse-failure' }>['code'];

/** 只翻译宿主的白名单分类，IPC 异常和 SDK 原文不用于页面反馈。 */
export class BrowseFailure extends Error {
  constructor(readonly code: BrowseCode) {
    super('browse-failure');
  }
}

export function browseFailureText(code: BrowseCode, zh: boolean, permission?: 'ListBuckets' | 'ListObjects') {
  switch (code) {
    case 'location_changed':
      return zh ? '来源或位置已变更，请从左侧重新打开。' : 'The source or location changed. Reopen it from Sources.';
    case 'page_changed':
      return zh ? '分页范围或设置已变更，请重新加载第一页。' : 'The listing or page settings changed. Reload the first page.';
    case 'access_denied':
      if (permission === 'ListBuckets') return zh ? '缺少列出 Bucket 的权限，请检查 oss:ListBuckets 或在连接中指定已授权的 Bucket。' : 'Check oss:ListBuckets or specify an authorized bucket in the connection.';
      if (permission === 'ListObjects') return zh ? 'OSS 拒绝读取对象列表，请检查该 Bucket 和前缀的 oss:ListObjects 权限。' : 'Check oss:ListObjects for this bucket and prefix.';
      return zh ? 'OSS 拒绝读取，请检查此操作的 RAM 权限。' : 'Access denied. Check RAM permissions for this operation.';
    case 'timeout':
      return zh ? '读取超时，请检查网络或调整传输设置中的超时时间。' : 'Read timed out. Check the network or adjust the timeout in transfer settings.';
    case 'sts':
      return zh ? '临时凭据已过期或无效，请更新 STS 凭据。' : 'Temporary credentials are expired or invalid. Update the STS credentials.';
    case 'service':
      return zh ? 'OSS 服务暂时不可用，请稍后重试。' : 'OSS is temporarily unavailable. Try again later.';
    case 'unknown':
      return zh ? '无法读取此位置，请检查连接和访问权限。' : 'Cannot read this location. Check your connection and permissions.';
    default:
      return ossConnectionMessages[code][zh ? 0 : 1];
  }
}

const storageNames: Record<string, string> = { Standard: '标准', IA: '低频访问', Archive: '归档', ColdArchive: '冷归档', DeepColdArchive: '深度冷归档' };
export function storageName(value: string | null | undefined, zh: boolean) {
  if (!value) return '—';
  return zh && Object.hasOwn(storageNames, value) ? storageNames[value] : value;
}
