import { createHash, verify } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { gunzip } from 'node:zlib';
import { promisify } from 'node:util';

export const networkExtensionId = 'astra-network';
export const networkExtensionScheme = 'astra-network-extension';
export const networkAssetLimit = 8 * 1024 * 1024;
const maxCoreBytes = 64 * 1024 * 1024;
const maxCompressedCoreBytes = 32 * 1024 * 1024;
const pinnedCore = {
  url: 'https://github.com/MetaCubeX/mihomo/releases/download/v1.19.35/mihomo-darwin-arm64-v1.19.35.gz',
  version: '1.19.35',
  bytes: 56_733_090,
  sha256: '059cdc6ea7b10b4fdbf61be6541160a833a095f53ba1618aec3363a8c37c0f05',
  compressedBytes: 20_665_854,
  compressedSha256: '82964a173f0c8741e22cf361dd9b78da1e8840c02ec0a1af6b5aa849a684aed7',
} as const;
const unpackCore = promisify(gunzip);
const catalogLimit = 48 * 1024;
const names = ['index.html', 'plugin.js', 'plugin.css', 'worker.cjs'] as const;
export type NetworkArchitecture = 'arm64' | 'x64';
export type NetworkAssets = Record<(typeof names)[number], string>;
type Artifact = { url: string; sha256: string; bytes: number };
export type OfficialNetworkRelease = {
  id: typeof networkExtensionId;
  version: string;
  apiVersion: 3 | 4;
  channel: 'experimental';
  minHostVersion: string;
  platform: 'darwin';
  arch: NetworkArchitecture;
  sequence: number;
  expiresAt: string;
  artifact: Artifact;
  core: Artifact & { version: string; compressedBytes: number; compressedSha256: string; license: 'GPL-3.0-only' };
};

const officialReleaseRoot = 'https://github.com/skylight-f/AstraPlugins/releases/download/';
const safeDownloadHosts = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com', 'raw.githubusercontent.com']);
const sha = /^[a-f0-9]{64}$/u;
const version = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/u;

export function networkCatalogUrl(arch: NetworkArchitecture): string {
  return `https://raw.githubusercontent.com/skylight-f/AstraPlugins/main/catalog/astra-network-experimental-darwin-${arch}.index.json`;
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('网络插件的签名、版本或内容校验失败。');
}

function object(value: unknown): Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}

function string(value: unknown): string {
  check(typeof value === 'string');
  return value;
}

function compatible(current: string, minimum: string): boolean {
  const left = current.split('-')[0]?.split('.').map(Number);
  const right = minimum.split('.').map(Number);
  if (!left || left.length !== 3 || left.some((value) => !Number.isSafeInteger(value))) return false;
  for (let offset = 0; offset < 3; offset += 1) {
    if (left[offset] !== right[offset]) return left[offset]! > right[offset]!;
  }
  return true;
}

function artifact(value: unknown, expected: string, limit: number): Artifact {
  const raw = object(value);
  check(raw.url === expected && typeof raw.sha256 === 'string' && sha.test(raw.sha256));
  check(typeof raw.bytes === 'number' && Number.isSafeInteger(raw.bytes) && raw.bytes > 0 && raw.bytes <= limit);
  return { url: expected, sha256: raw.sha256, bytes: raw.bytes };
}

/** 只有独立官方目录签名和明确的平台、版本、产物身份都通过才接受。已装版本离线重新验签。 */
export function verifyNetworkRelease(index: Uint8Array, key: string, options: { architecture: NetworkArchitecture; hostVersion: string; online: boolean; demo?: boolean }): OfficialNetworkRelease {
  check(index.length > 0 && index.length <= catalogLimit);
  const envelope = object(JSON.parse(Buffer.from(index).toString('utf8')));
  const payload = string(envelope.payload);
  const signature = string(envelope.signature);
  const payloadBytes = Buffer.from(payload, 'base64');
  const signatureBytes = Buffer.from(signature, 'base64');
  check(payloadBytes.length > 0 && payloadBytes.length <= catalogLimit && payloadBytes.toString('base64') === payload && signatureBytes.length === 64 && signatureBytes.toString('base64') === signature);
  check(verify(null, payloadBytes, { format: 'der', type: 'spki', key: Buffer.from(key, 'base64') }, signatureBytes));
  const value = object(JSON.parse(payloadBytes.toString('utf8')));
  const pluginVersion = string(value.version);
  const minHostVersion = string(value.minHostVersion);
  const apiVersion = value.apiVersion;
  check(value.id === networkExtensionId && (apiVersion === 3 || apiVersion === 4) && value.channel === 'experimental' && value.platform === 'darwin' && value.arch === options.architecture);
  check(version.test(pluginVersion) && version.test(minHostVersion) && compatible(options.hostVersion, minHostVersion));
  check(typeof value.sequence === 'number' && Number.isSafeInteger(value.sequence) && value.sequence > 0);
  const expiresAt = string(value.expiresAt);
  const expires = Date.parse(expiresAt);
  check(Number.isFinite(expires) && (!options.online || expires > Date.now()));
  const coreInfo = object(value.core);
  const coreVersion = string(coreInfo.version);
  check(/^v?\d{1,5}\.\d{1,5}\.\d{1,5}$/u.test(coreVersion) && coreInfo.license === 'GPL-3.0-only');
  const prefix = `${officialReleaseRoot}astra-network-v${pluginVersion}/`;
  const coreUrl = options.demo ? string(coreInfo.url) : pinnedCore.url;
  const core = artifact(coreInfo, coreUrl, maxCoreBytes);
  const { compressedBytes, compressedSha256 } = coreInfo;
  check(typeof compressedBytes === 'number' && Number.isSafeInteger(compressedBytes) && compressedBytes > 0 && compressedBytes <= maxCompressedCoreBytes);
  check(typeof compressedSha256 === 'string' && sha.test(compressedSha256));
  if (!options.demo) {
    check(options.architecture === 'arm64' && coreVersion.replace(/^v/u, '') === pinnedCore.version);
    check(core.bytes === pinnedCore.bytes && core.sha256 === pinnedCore.sha256 && compressedBytes === pinnedCore.compressedBytes && compressedSha256 === pinnedCore.compressedSha256);
  }
  return {
    id: networkExtensionId,
    version: pluginVersion,
    apiVersion,
    channel: 'experimental',
    minHostVersion,
    platform: 'darwin',
    arch: options.architecture,
    sequence: value.sequence,
    expiresAt,
    artifact: artifact(value.artifact, `${prefix}astra-network-${pluginVersion}-darwin-${options.architecture}.astraplugin`, networkAssetLimit),
    core: {
      ...core,
      compressedBytes,
      compressedSha256,
      version: coreVersion,
      license: 'GPL-3.0-only',
    },
  };
}

export function verifyNetworkBytes(bytes: Uint8Array, expected: Artifact): void {
  check(bytes.length === expected.bytes && createHash('sha256').update(bytes).digest('hex') === expected.sha256);
}

/** 正式运行时从上游直接下载。签名绑定压缩和执行两份摘要；限量解压再核验 Mach-O。 */
export async function openNetworkCore(compressed: Uint8Array, release: OfficialNetworkRelease): Promise<Buffer> {
  verifyNetworkBytes(compressed, { ...release.core, bytes: release.core.compressedBytes, sha256: release.core.compressedSha256 });
  const bytes = await unpackCore(compressed, { maxOutputLength: release.core.bytes });
  verifyNetworkBytes(bytes, release.core);
  check(['feedface', 'cefaedfe', 'feedfacf', 'cffaedfe', 'cafebabe', 'bebafeca', 'cafebabf', 'bfbafeca'].includes(bytes.subarray(0, 4).toString('hex')));
  return bytes;
}

export function openNetworkBundle(bytes: Uint8Array, release: OfficialNetworkRelease): NetworkAssets {
  verifyNetworkBytes(bytes, release.artifact);
  const bundle = object(JSON.parse(Buffer.from(bytes).toString('utf8')));
  const manifest = object(bundle.manifest);
  check(manifest.id === release.id && manifest.version === release.version && manifest.apiVersion === release.apiVersion && manifest.minHostVersion === release.minHostVersion);
  check(manifest.platform === release.platform && manifest.arch === release.arch && manifest.entry === 'index.html' && manifest.worker === 'worker.cjs');
  const capabilities = release.apiVersion === 4 ? ['proxy.local', 'proxy.astra', 'proxy.system'] : ['proxy.local'];
  check(manifest.channel === release.channel && JSON.stringify(manifest.capabilities) === JSON.stringify(capabilities));
  const files = object(bundle.files);
  check(Object.keys(files).length === names.length && names.every((name) => typeof files[name] === 'string' && files[name].length > 0));
  return Object.fromEntries(names.map((name) => [name, files[name]])) as NetworkAssets;
}

export async function readNetworkFile(path: string, max: number): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    check(info.isFile() && info.size > 0 && info.size <= max);
    const contents = await file.readFile();
    check(contents.length <= max);
    return contents;
  } finally {
    await file.close();
  }
}

/** 仅官方允许列表中的 HTTPS 发行地址。协议、跳转和体积都重复核验。 */
export async function downloadNetworkArtifact(address: string, max = catalogLimit): Promise<Buffer> {
  let target = new URL(address);
  const signal = AbortSignal.timeout(25_000);
  for (let redirects = 0; redirects <= 3; redirects += 1) {
    check(target.protocol === 'https:' && !target.port && !target.username && !target.password && safeDownloadHosts.has(target.hostname));
    const response = await fetch(target, { signal, redirect: 'manual', credentials: 'omit', cache: 'no-store', headers: { 'user-agent': 'Astra-Official-Network' } });
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel();
      target = new URL(location, target);
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(response.status === 404 ? '当前没有可安装的官方网络插件。' : '无法下载官方网络插件。');
    }
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        check(total <= max);
        chunks.push(Buffer.from(value));
      }
      return Buffer.concat(chunks, total);
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }
  throw new Error('网络插件的下载地址无效。');
}
