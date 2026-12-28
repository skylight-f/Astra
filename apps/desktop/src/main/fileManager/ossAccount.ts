import OSS from 'ali-oss';
import { createRequire } from 'node:module';
import { isIP } from 'node:net';
import { randomUUID } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import type { FileManagerLocation, OssConnectionFields, OssGrantPermission } from '@astra/shared';

export type OssAccountConfig = OssConnectionFields & { region: string; endpoint?: string; bucket?: string; accessKeyId: string; accessKeySecret: string; stsToken?: string };
const invalid = () => new Error('OSS 账户或授权码格式无效。');
const regionPattern = /^oss-[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const bucketPattern = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/u;
export function ossRegion(value: unknown) {
  if (typeof value !== 'string') throw invalid();
  const normalized = value.startsWith('oss-') ? value : 'oss-' + value;
  if (normalized.length > 64 || !regionPattern.test(normalized) || normalized.endsWith('-internal')) throw invalid();
  return normalized;
}
export function ossPrefix(value: unknown): string | undefined {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string' || Buffer.byteLength(value) > 1023 || value.startsWith('/') || !value.endsWith('/') || /[?*\\]/u.test(value) || /\p{Cc}/u.test(value) || value.split('/').some((part) => part === '.' || part === '..'))
    throw invalid();
  return value;
}
export function ossExpiry(value: unknown): string | undefined {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u.test(value)) throw invalid();
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0, 19) !== value.slice(0, 19)) throw invalid();
  return parsed.toISOString();
}
export function assertOssCredentialCurrent(config: Pick<OssAccountConfig, 'stsToken' | 'expiresAt'>, now = Date.now()) {
  if (config.stsToken && (!config.expiresAt || Date.parse(config.expiresAt) <= now || !Number.isFinite(Date.parse(config.expiresAt)))) throw new Error('OSS STS 已过期或有效期未知，请重新配置临时凭据。');
}
export function ossEndpoint(config: Pick<OssAccountConfig, 'region' | 'endpoint' | 'endpointMode' | 'bucket'>) {
  const region = ossRegion(config.region);
  let host: string | undefined;
  if (config.endpoint) {
    try {
      const url = new URL(config.endpoint);
      if (url.protocol !== 'https:' || url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash || !url.hostname.includes('.') || isIP(url.hostname) || !/^[a-z0-9.-]+$/u.test(url.hostname)) throw invalid();
      host = url.hostname;
    } catch {
      throw invalid();
    }
  }
  const publicHost = region + '.aliyuncs.com',
    internalHost = region + '-internal.aliyuncs.com';
  const mode = config.endpointMode ?? (host === internalHost ? 'internal' : host && host !== publicHost ? 'cname' : 'public');
  if (
    (mode === 'public' && host && host !== publicHost) ||
    (mode === 'internal' && ((host && host !== internalHost) || !config.bucket)) ||
    (mode === 'cname' && (!host || !config.bucket || host.endsWith('.aliyuncs.com'))) ||
    !['public', 'internal', 'cname'].includes(mode)
  )
    throw invalid();
  return { mode, hostname: mode === 'public' ? publicHost : mode === 'internal' ? internalHost : host!, endpoint: host ? 'https://' + host + '/' : undefined };
}
function credential(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value || value.length > max || /\p{Cc}/u.test(value) || value.trim() !== value) throw invalid();
  return value;
}
export function decodeOssAuthorizationCode(code: string): OssAccountConfig {
  if (typeof code !== 'string' || code.length > 64 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(code) || Buffer.from(code, 'base64').toString('base64') !== code) throw invalid();
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(code, 'base64')));
  } catch {
    throw invalid();
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some((key) => !['id', 'secret', 'stoken', 'privilege', 'expiration', 'osspath', 'region', 'desc', 'eptpl'].includes(key))) throw invalid();
  const data = raw as Record<string, unknown>;
  if (typeof data.osspath !== 'string' || !data.osspath.startsWith('oss://') || data.osspath.length > 4096) throw invalid();
  const match = /^oss:\/\/([a-z0-9-]+)(?:\/(.*))?$/u.exec(data.osspath);
  if (!match || !bucketPattern.test(match[1])) throw invalid();
  const prefix = ossPrefix(match[2]); // 文件级旧授权码不扩大成其父目录。
  const accessKeyId = credential(data.id, 256),
    accessKeySecret = credential(data.secret, 2048);
  const stsToken = data.stoken === undefined || data.stoken === '' ? undefined : credential(data.stoken, 16384);
  const expiresAt = ossExpiry(data.expiration);
  if (Boolean(stsToken) !== Boolean(expiresAt) || Boolean(stsToken) !== accessKeyId.startsWith('STS.')) throw invalid();
  if (data.eptpl !== undefined && (typeof data.eptpl !== 'string' || data.eptpl.length > 2048 || /\p{Cc}/u.test(data.eptpl))) throw invalid();
  // 永远忽略导入代码的 endpoint 和权限描述；不向其传递凭据。
  const config: OssAccountConfig = { region: ossRegion(data.region), bucket: match[1], prefix, accessKeyId, accessKeySecret, stsToken, expiresAt, credentialKind: stsToken ? 'sts' : 'ak' };
  assertOssCredentialCurrent(config);
  return config;
}
export function buildOssGrantPolicy(location: FileManagerLocation, permission: OssGrantPermission) {
  const prefix = ossPrefix(location.path);
  if (!bucketPattern.test(location.container) || !prefix) throw invalid();
  if (!['read', 'read-write', 'read-write-delete'].includes(permission)) throw invalid();
  const resource = 'acs:oss:*:*:' + location.container;
  const actions = ['oss:GetObject', 'oss:GetObjectAcl', 'oss:GetObjectTagging'];
  if (permission !== 'read') actions.push('oss:PutObject', 'oss:AbortMultipartUpload', 'oss:ListParts');
  if (permission === 'read-write-delete') actions.push('oss:DeleteObject');
  return {
    Version: '1',
    Statement: [
      { Effect: 'Allow', Action: ['oss:ListObjects'], Resource: [resource], Condition: { StringLike: { 'oss:Prefix': prefix + '*' } } },
      { Effect: 'Allow', Action: ['oss:GetBucketInfo', 'oss:GetBucketVersioning'], Resource: [resource] },
      { Effect: 'Allow', Action: actions, Resource: [resource + '/' + prefix + '*'] },
    ],
  };
}
type StsRequest = { method: string; content: string; headers: Record<string, string> };
type StsTransport = (url: string, request: StsRequest, signal: AbortSignal) => Promise<{ status: number; data: Buffer; headers: Record<string, string>; res: object }>;
const stsTransport: StsTransport = (url, options, signal) =>
  new Promise((resolve, reject) => {
    if (url !== 'https://sts.aliyuncs.com' || options.method !== 'POST' || typeof options.content !== 'string' || options.content.length > 64 * 1024 || signal.aborted) {
      reject(invalid());
      return;
    }
    const req = httpsRequest(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(options.content) }, signal, rejectUnauthorized: true }, (res) => {
      const status = res.statusCode ?? 0;
      if (status < 200 || status >= 300) {
        res.destroy();
        reject(invalid());
        return;
      } // 不跟随重定向或回传错误正文
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 64 * 1024) {
          res.destroy();
          reject(invalid());
        } else chunks.push(chunk);
      });
      res.on('error', () => reject(invalid()));
      res.on('aborted', () => reject(invalid()));
      res.on('end', () => resolve({ status, data: Buffer.concat(chunks), headers: {}, res: {} }));
    });
    req.setTimeout(30000, () => req.destroy());
    req.on('error', () => reject(invalid()));
    req.end(options.content);
  });
export function createOssStsAssumer(config: OssAccountConfig, signal: AbortSignal, transport: StsTransport = stsTransport): Assume {
  // SDK v6.23.0 运行时支持 urllib/endpoint/timeout，旧 @types 未声明。
  const sdkOptions = {
    accessKeyId: config.accessKeyId,
    accessKeySecret: config.accessKeySecret,
    endpoint: 'https://sts.aliyuncs.com',
    timeout: '30s',
    urllib: { request: (url: string, options: StsRequest) => transport(url, options, signal) },
  };
  const sdk = new OSS.STS(sdkOptions as unknown as ConstructorParameters<typeof OSS.STS>[0]);
  return (role, policy, ttl, session) => sdk.assumeRole(role, policy, ttl, session);
}
type Assume = (role: string, policy: object, ttl: number, session: string) => Promise<{ credentials: unknown }>;
export async function createOssAuthorizationCode(config: OssAccountConfig, request: { roleArn: string; location: FileManagerLocation; ttlSeconds: number; permission: OssGrantPermission }, signal: AbortSignal, assume?: Assume) {
  if (signal.aborted) throw new Error('操作已取消。');
  if (config.stsToken || config.accessKeyId.startsWith('STS.')) throw new Error('当前仅支持 RAM AK 假定既有角色，不支持 STS 链式授权。');
  if (!/^acs:ram::\d{1,32}:role\/[A-Za-z0-9.-]{1,64}$/u.test(request.roleArn) || !Number.isInteger(request.ttlSeconds) || request.ttlSeconds < 900 || request.ttlSeconds > 3600) throw invalid();
  const prefix = ossPrefix(request.location.path);
  if (!prefix) throw invalid();
  if ((config.bucket && config.bucket !== request.location.container) || (config.prefix && !prefix.startsWith(config.prefix))) throw invalid();
  const policy = buildOssGrantPolicy(request.location, request.permission);
  if (JSON.stringify(policy).length > 2048) throw invalid();
  const sdkRequire = createRequire(createRequire(import.meta.url).resolve('ali-oss'));
  const debug = sdkRequire('debug') as { enabled(name: string): boolean };
  if (debug.enabled('ali-oss:sts')) throw new Error('请先关闭 OSS SDK 的敏感调试输出。');
  // 固定官方 STS HTTPS，绝不使用配置的 CNAME/自定义域或导入地址。
  const invoke = assume ?? createOssStsAssumer(config, signal);
  let raw: unknown;
  try {
    raw = (await invoke(request.roleArn, policy, request.ttlSeconds, 'astra-' + randomUUID())).credentials;
  } catch {
    throw new Error('OSS 临时授权未能确认，请核对既有 RAM 角色与 AssumeRole 权限。');
  }
  if (signal.aborted) throw new Error('授权请求已取消，未显示授权码。');
  if (!raw || typeof raw !== 'object') throw invalid();
  const c = raw as Record<string, unknown>;
  const expiresAt = ossExpiry(c.Expiration),
    id = credential(c.AccessKeyId, 256),
    secret = credential(c.AccessKeySecret, 2048),
    stoken = credential(c.SecurityToken, 16384);
  if (!id.startsWith('STS.') || !expiresAt || Date.parse(expiresAt) <= Date.now() || Date.parse(expiresAt) > Date.now() + request.ttlSeconds * 1000 + 120_000) throw invalid();
  const authorizationCode = Buffer.from(
    JSON.stringify({ id, secret, stoken, expiration: expiresAt, region: ossRegion(config.region), osspath: 'oss://' + request.location.container + '/' + prefix, privilege: request.permission === 'read' ? 'readOnly' : 'readWrite' }),
  ).toString('base64');
  return { kind: 'oss-grant' as const, authorizationCode, expiresAt };
}
