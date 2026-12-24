// 仅主进程使用；调用方签名前核验已签发对象和当前 OSS 授权范围。
export const officePreviewProcess = 'doc/preview,copy_0,print_0,export_0';
export const officePreviewTtlSeconds = 120;
export const maxOfficePreviewBytes = 200_000_000;
const supported = new Set('doc dot wps wpt docx dotx docm dotm rtf ppt pptx pptm ppsx ppsm pps potx potm dpt dps xls xlt et xlsx xltx csv xlsm xltm pdf'.split(' '));
const signedNames = ['x-oss-signature', 'x-oss-credential', 'x-oss-security-token', 'signature', 'ossaccesskeyid', 'security-token'];
const denied = () => new Error('OSS Office preview unavailable or not authorized.');
export const isOfficePreviewObject = (key: string) => supported.has(key.split('.').at(-1)?.toLowerCase() ?? '');

export interface OfficePreviewInput {
  endpoint: string;
  region: string;
  key: string;
  // 只接收已核验的不可变版本。
  versionId?: string;
  identity: string;
}
export type SignOffice = (method: 'GET', ttl: number, options: { headers: Record<string, string>; queries: Record<string, string> }, key: string, additionalHeaders: string[]) => Promise<string>;

export async function signOfficePreview(input: OfficePreviewInput, sign: SignOffice): Promise<string> {
  const endpoint = new URL(input.endpoint);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.hash || endpoint.search || endpoint.pathname !== '/' || endpoint.port || !isOfficePreviewObject(input.key) || !input.key) throw denied();
  const queries: Record<string, string> = { 'x-oss-process': officePreviewProcess };
  if (input.versionId) queries.versionId = input.versionId;
  // 沿用 ali-oss V4 主进程签名并绑定 Host 和 If-Match。
  if (!input.identity || /[\r\n]/u.test(input.identity)) throw denied();
  const url = await sign('GET', officePreviewTtlSeconds, { headers: { host: endpoint.hostname, 'if-match': input.identity }, queries }, input.key, ['host', 'if-match']);
  const actual = new URL(url);
  if (
    actual.origin !== endpoint.origin ||
    actual.username ||
    actual.password ||
    actual.hash ||
    decodeURIComponent(actual.pathname.slice(1)) !== input.key ||
    actual.searchParams.getAll('x-oss-process').length !== 1 ||
    actual.searchParams.get('x-oss-process') !== officePreviewProcess ||
    actual.searchParams.get('x-oss-signature-version') !== 'OSS4-HMAC-SHA256' ||
    actual.searchParams.get('x-oss-expires') !== String(officePreviewTtlSeconds) ||
    !actual.searchParams.get('x-oss-signature') ||
    actual.searchParams.getAll('x-oss-additional-headers').length !== 1 ||
    !actual.searchParams.get('x-oss-additional-headers')?.toLowerCase().split(';').includes('if-match') ||
    actual.searchParams.get('versionId') !== (input.versionId ?? null)
  )
    throw denied();
  return actual.href;
}

export interface ViewerRequest {
  url: string;
  method: string;
  resourceType: string;
  uploadData?: Array<{ bytes?: Uint8Array; file?: string; blobUUID?: string }>;
}
export function previewPolicy(initialUrl: string, regionalId: string) {
  const initial = new URL(initialUrl);
  if (initial.protocol !== 'https:' || initial.username || initial.password || initial.hash || !initial.searchParams.get('x-oss-signature') || initial.searchParams.get('x-oss-process') !== officePreviewProcess) throw denied();
  const region = regionalId.replace(/^oss-/u, '');
  if (!/^[a-z]{2}(?:-[a-z0-9]+){1,4}$/u.test(region)) throw denied();
  // 官方文档给出 office-<region>.imm.aliyuncs.com 及 g.alicdn.com/IMM/office-js/...，未知域名拒绝。
  const officeHost = 'office-' + region + '.imm.aliyuncs.com';
  const values = [...initial.searchParams]
    .filter(([k]) => signedNames.includes(k.toLowerCase()))
    .map(([, v]) => v)
    .filter((v) => v.length > 0);
  const accessKeyId = initial.searchParams.get('x-oss-credential')?.split('/')[0];
  if (accessKeyId) values.push(accessKeyId);
  const containsSigned = (raw: string) => {
    let value = raw;
    for (let i = 0; i < 3; i++) {
      if (values.some((v) => value.includes(v)) || signedNames.some((k) => value.toLowerCase().includes(k + '='))) return true;
      try {
        const next = decodeURIComponent(value);
        if (next === value) break;
        value = next;
      } catch {
        break;
      }
    }
    return false;
  };
  function allowRequest(details: ViewerRequest): boolean {
    let url: URL;
    try {
      url = new URL(details.url);
    } catch {
      return false;
    }
    if (url.username || url.password || url.port) return false;
    const method = details.method.toUpperCase();
    if (url.href === initial.href) return method === 'GET' && details.resourceType === 'mainFrame' && !details.uploadData?.length;
    if (containsSigned(url.href)) return false;
    // 仅允许文档确认的同地域 WebOffice 服务和 SDK 静态路径。
    const office = url.hostname === officeHost && url.protocol === 'https:';
    const cdn = url.protocol === 'https:' && url.hostname === 'g.alicdn.com' && url.pathname.startsWith('/IMM/office-js/');
    const ws = url.protocol === 'wss:' && url.hostname === officeHost && details.resourceType === 'webSocket';
    if (!office && !cdn && !ws) return false;
    if (!['GET', 'HEAD', 'POST', 'OPTIONS'].includes(method)) return false;
    if (cdn && (!['GET', 'HEAD'].includes(method) || ['mainFrame', 'subFrame'].includes(details.resourceType))) return false;
    if (details.resourceType === 'mainFrame' && (!office || !url.pathname.startsWith('/office/'))) return false;
    // 不允许将初始 OSS 签名/凭据送往其他域，也不接受文件、Blob 或无法检查的上传内容。
    if (details.uploadData?.some((part) => Boolean(part.file || part.blobUUID || !part.bytes || containsSigned(new TextDecoder().decode(part.bytes))))) return false;
    return true;
  }
  const allowRedirect = (url: string) => allowRequest({ url, method: 'GET', resourceType: 'mainFrame' });
  return { allowRequest, allowRedirect, containsSigned };
}
