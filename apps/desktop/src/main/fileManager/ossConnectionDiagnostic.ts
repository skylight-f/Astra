import type { OssConnectionCode } from '@astra/shared';

/** 只传固定分类；不接受 SDK 原始消息、请求、响应或身份。 */
export class OssConnectionFailure extends Error {
  constructor(readonly diagnostic: OssConnectionCode) {
    super('OSS connection diagnostic');
  }
}
export function checkedConnection<T>(code: OssConnectionCode, check: () => T): T {
  try {
    return check();
  } catch {
    throw new OssConnectionFailure(code);
  }
}
export function connectionConfigCode(error: unknown): OssConnectionCode {
  if (error instanceof OssConnectionFailure) return error.diagnostic;
  if (!(error instanceof Error)) return 'unknown';
  if (['EACCES', 'EPERM', 'EROFS', 'ENOSPC', 'EDQUOT'].includes(String((error as NodeJS.ErrnoException).code))) return 'storage';
  if (error.message === '系统安全凭据存储不可用，现有来源未更改。') return 'storage';
  if (error.message === '旧连接凭据需要重新授权，原资料已保留。') return 'credentials';
  if (error.message === '当前有文件操作正在进行，请等待完成或取消传输后再修改来源。') return 'busy';
  if (error.message === 'OSS STS 已过期或有效期未知，请重新配置临时凭据。') return 'sts';
  if (error.message === '更改 OSS 访问范围或费用设置时，请重新填写访问凭据。') return 'credentials';
  if (
    [
      '文件来源配置无效或无法核验。',
      '文件工作台请求无效。',
      'OSS 账户或授权码格式无效。',
      '导入授权码前请选择并确认 OSS HTTPS 连接方式；不会自动信任授权码中的地址。',
      '启用请求者付费前请明确确认相关费用。',
      '使用自定义域名前请确认其为你授权的 OSS HTTPS 端点。',
    ].includes(error.message)
  )
    return 'configuration';
  return 'unknown';
}
export function connectionNetworkCode(error: unknown): OssConnectionCode {
  if (error instanceof OssConnectionFailure) return error.diagnostic;
  if (!error || typeof error !== 'object') return 'unknown';
  const item = error as { code?: unknown; status?: unknown; name?: unknown; message?: unknown };
  if (item.message === 'OSS 请求首响应或传输空闲超时。' || ['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'RequestTimeout'].includes(String(item.code))) return 'timeout';
  if (['ENOTFOUND', 'EAI_AGAIN'].includes(String(item.code))) return 'dns';
  if (
    ['CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_NOT_YET_VALID'].includes(String(item.code))
  )
    return 'tls';
  if (['ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'EHOSTUNREACH', 'EPIPE'].includes(String(item.code))) return 'network';
  if (['InvalidAccessKeyId', 'InvalidSecurityToken', 'SecurityTokenExpired', 'ExpiredToken'].includes(String(item.code))) return item.code === 'InvalidAccessKeyId' ? 'credentials' : 'sts';
  if (['SignatureDoesNotMatch', 'RequestTimeTooSkewed', 'AuthorizationHeaderMalformed'].includes(String(item.code))) return 'signature';
  if (item.code === 'NoSuchBucket') return 'bucket_missing';
  if (typeof item.status === 'number') {
    if (item.status >= 300 && item.status < 400) return 'redirect';
    if (item.status === 401 || item.status === 403) return 'access_denied';
    if (item.status === 404) return 'bucket_missing';
    if (item.status >= 500) return 'service';
  }
  return 'unknown';
}
