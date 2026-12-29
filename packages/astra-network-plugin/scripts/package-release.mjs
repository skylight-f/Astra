import { createHash, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { isBuiltin, createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';
import { build, version as esbuildVersion } from 'esbuild';

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const repoRoot = resolve(packageRoot, '../..');
const require = createRequire(import.meta.url);
const coreVersion = 'v1.19.35';
const maxArtifactBytes = 8 * 1024 * 1024;
const maxCoreBytes = 64 * 1024 * 1024;
const maxCompressedBytes = 32 * 1024 * 1024;
const officialCore = {
  url: 'https://github.com/MetaCubeX/mihomo/releases/download/v1.19.35/mihomo-darwin-arm64-v1.19.35.gz',
  bytes: 56733090,
  sha256: '059cdc6ea7b10b4fdbf61be6541160a833a095f53ba1618aec3363a8c37c0f05',
  compressedBytes: 20665854,
  compressedSha256: '82964a173f0c8741e22cf361dd9b78da1e8840c02ec0a1af6b5aa849a684aed7',
};
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function fail(message) {
  throw new Error(message);
}

function inside(root, path) {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel));
}

async function readBoundedFile(path, maxBytes) {
  const canonical = await realpath(path);
  const info = await stat(canonical);
  if (!info.isFile() || info.size < 1 || info.size > maxBytes) fail('输入必须为指定容量内的普通文件。');
  const data = await readFile(canonical);
  if (data.byteLength !== info.size) fail('读取输入时文件大小发生变化。');
  return { canonical, data };
}

function text(data) {
  return new TextDecoder('utf-8', { fatal: true }).decode(data);
}

function checkMachO(data, arch) {
  // 官方发布仅接受与 manifest 一致的单架构 64 位 Darwin 原始执行文件。
  if (data.length < 32 || data.readUInt32LE(0) !== 0xfeedfacf || data.readUInt32LE(4) !== (arch === 'arm64' ? 0x0100000c : 0x01000007) || data.readUInt32LE(12) !== 2)
    fail('core 必须是与目标架构相同的 64 位 Mach-O 可执行文件。离线演示仅接受隔离编译的 synthetic Mach-O。');
}

function describe(data, url) {
  return { url, sha256: createHash('sha256').update(data).digest('hex'), bytes: data.byteLength };
}

/** 供宿主离线核对插件资源。组装在内存中完成，不依赖发布密钥和核心二进制。 */
export async function assembleArtifact(arch) {
  if (arch !== 'arm64') fail('当前插件仅支持 Apple Silicon。');
  if (esbuildVersion !== '0.28.1') fail('插件构建须使用锁定的 esbuild 0.28.1。');
  const base = JSON.parse(await readFile(join(packageRoot, 'manifest.json'), 'utf8'));
  if (
    base.id !== 'astra-network' ||
    base.version !== '0.1.5' ||
    base.apiVersion !== 4 ||
    base.minHostVersion !== '0.1.162' ||
    base.platform !== 'darwin' ||
    base.channel !== 'experimental' ||
    base.entry !== 'index.html' ||
    base.worker !== 'worker.cjs' ||
    JSON.stringify(base.capabilities) !== JSON.stringify(['proxy.local', 'proxy.astra', 'proxy.system'])
  )
    fail('manifest 与官方插件宿主协议不一致。');
  // 将 YAML 依赖的 ISC 许可原文随单文件 worker 保留，而不是额外加入插件入口。
  const yamlEntry = require.resolve('yaml');
  const yamlLicense = text((await readBoundedFile(resolve(dirname(yamlEntry), '../LICENSE'), 64 * 1024)).data);
  const built = await build({
    absWorkingDir: packageRoot,
    entryPoints: ['src/runtime/worker.ts'],
    outfile: 'worker.cjs',
    platform: 'node',
    format: 'cjs',
    target: 'es2022',
    bundle: true,
    write: false,
    metafile: true,
    legalComments: 'inline',
    banner: { js: '/* YAML 依赖许可：\n' + yamlLicense.replaceAll('*/', '* /') + '\n*/' },
    logLevel: 'silent',
  });
  // 只允许 Node 内置模块留在运行时的外部依赖中；Electron utility process 不安装任何 npm 包。
  const outputs = Object.values(built.metafile.outputs);
  if (built.outputFiles.length !== 1 || outputs.length !== 1 || outputs[0].imports.some((item) => item.external && !isBuiltin(item.path))) fail('worker 构建必须是只依赖 Node builtins 的单一 CJS 文件。');
  const manifest = {
    id: base.id,
    version: base.version,
    apiVersion: base.apiVersion,
    channel: base.channel,
    minHostVersion: base.minHostVersion,
    platform: base.platform,
    arch,
    entry: base.entry,
    worker: base.worker,
    capabilities: base.capabilities,
  };
  const files = {};
  for (const file of ['index.html', 'plugin.js', 'plugin.css']) {
    files[file] = text((await readBoundedFile(join(packageRoot, 'src/ui', file), maxArtifactBytes)).data);
  }
  files['worker.cjs'] = text(built.outputFiles[0].contents);
  const artifact = Buffer.from(JSON.stringify({ manifest, files }), 'utf8');
  if (artifact.byteLength > maxArtifactBytes) fail('插件已超过产物容量上限。');
  return { manifest, artifact };
}

function inspectCore(input, demo) {
  // 正式只使用固定官方 gzip；演示允许已有受控合成 Mach-O，临时压缩、不发布。
  const compressed = demo && !(input[0] === 0x1f && input[1] === 0x8b) ? gzipSync(input) : input;
  if (compressed.length > maxCompressedBytes || compressed[0] !== 0x1f || compressed[1] !== 0x8b) fail('核心输入必须为有界 gzip 文件。');
  const compressedSha256 = sha256(compressed);
  if (!demo && (compressed.length !== officialCore.compressedBytes || compressedSha256 !== officialCore.compressedSha256)) fail('官方核心压缩资产摘要或长度不一致。');
  const raw = gunzipSync(compressed, { maxOutputLength: maxCoreBytes });
  checkMachO(raw, 'arm64');
  const rawSha = sha256(raw);
  if (!demo && (raw.length !== officialCore.bytes || rawSha !== officialCore.sha256)) fail('官方核心解压后摘要或长度不一致。');
  return { compressed, metadata: { url: officialCore.url, sha256: rawSha, bytes: raw.length, compressedSha256, compressedBytes: compressed.length, version: coreVersion, license: 'GPL-3.0-only' } };
}

async function main() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2).filter((arg, index) => index !== 0 || arg !== '--'),
    options: {
      arch: { type: 'string' },
      core: { type: 'string' },
      'core-sha256': { type: 'string' },
      'out-dir': { type: 'string' },
      sequence: { type: 'string' },
      'expires-at': { type: 'string' },
      unsigned: { type: 'boolean' },
      demo: { type: 'boolean' },
    },
    allowPositionals: false,
    strict: true,
  });
  if (positionals.length || values.arch !== 'arm64' || !values.core || !values['out-dir'] || !values.sequence || !values['expires-at'] || Boolean(values.demo) === Boolean(values.unsigned)) {
    fail('参数：--arch arm64 --core <已核官方gzip或演示文件> --out-dir <新目录> --sequence <正整数> --expires-at <ISO UTC> --unsigned 或 --demo');
  }
  if (!/^\d+$/u.test(values.sequence)) fail('sequence 必须是十进制正整数。');
  const sequence = Number(values.sequence);
  if (!Number.isSafeInteger(sequence) || sequence < 1) fail('sequence 必须是安全正整数。');
  const expiration = new Date(values['expires-at']);
  if (!Number.isFinite(expiration.valueOf()) || expiration.toISOString() !== values['expires-at'] || expiration.valueOf() <= Date.now() || expiration.valueOf() > Date.now() + 30 * 86400000)
    fail('expiresAt 必须为未来 30 天内的 ISO UTC 时间（含毫秒和 Z）。');
  const output = resolve(values['out-dir']);
  const parent = await realpath(dirname(output));
  const outputPath = join(parent, output.split(sep).at(-1));
  if (inside(await realpath(repoRoot), outputPath)) fail('发行产物和示例签名只能写入 Astra 仓库外的新目录。');
  const core = await readBoundedFile(values.core, values.demo ? maxCoreBytes : maxCompressedBytes);
  if (inside(await realpath(repoRoot), core.canonical)) fail('core 输入不得位于 Astra 源码仓库内。');
  const checkedCore = inspectCore(core.data, Boolean(values.demo));
  if (values['core-sha256'] && values['core-sha256'] !== checkedCore.metadata.sha256) fail('核心与已审核的 SHA-256 不一致。');
  const privateKey = values.demo ? generateKeyPairSync('ed25519').privateKey : null;
  const { manifest, artifact } = await assembleArtifact(values.arch);
  const { id, version, apiVersion, channel, minHostVersion, platform, arch } = manifest;
  const releaseBase = `https://github.com/skylight-f/AstraPlugins/releases/download/${id}-v${version}`;
  const artifactName = `${id}-${version}-${platform}-${arch}.astraplugin`;
  const demoCoreName = 'mihomo-darwin-arm64-v1.19.35.gz';
  const indexName = `${id}-${platform}-${arch}.index.json`;
  const payload = Buffer.from(
    JSON.stringify({
      id,
      version,
      apiVersion,
      channel,
      minHostVersion,
      platform,
      arch,
      sequence,
      expiresAt: expiration.toISOString(),
      artifact: describe(artifact, `${releaseBase}/${artifactName}`),
      core: checkedCore.metadata,
    }),
    'utf8',
  );
  const envelope = privateKey ? JSON.stringify({ payload: payload.toString('base64'), signature: sign(null, payload, privateKey).toString('base64') }) : null;
  // 先全部校验与签名，再创建独占产物目录；从不覆盖既有发行文件。
  await mkdir(outputPath, { mode: 0o700 });
  try {
    await writeFile(join(outputPath, artifactName), artifact, { flag: 'wx', mode: 0o600 });
    if (privateKey && envelope) {
      await writeFile(join(outputPath, demoCoreName), checkedCore.compressed, { flag: 'wx', mode: 0o600 });
      await writeFile(join(outputPath, indexName), envelope + '\n', { flag: 'wx', mode: 0o600 });
      const publicKey = createPublicKey(privateKey).export({ type: 'spki', format: 'pem' });
      await writeFile(join(outputPath, 'DEMO-public-key.pem'), publicKey, { flag: 'wx', mode: 0o600 });
      await writeFile(join(outputPath, 'DEMO-NOT-FOR-RELEASE.txt'), '离线演示签名，不是官方发布密钥，禁止上传或发布。\n', { flag: 'wx', mode: 0o600 });
    } else {
      // 正式密钥只在独立可信市场签名环境内出现。构建输出无签名，且不复制官方核心。
      await writeFile(join(outputPath, 'unsigned-network-release.json'), payload, { flag: 'wx', mode: 0o600 });
    }
  } catch (error) {
    await rm(outputPath, { recursive: true, force: true });
    throw error;
  }
  process.stdout.write((values.demo ? '离线演示产物（不得发布）：' : '未签名待审核产物（禁止发布）：') + outputPath + '\n');
}

if (import.meta.main ?? (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : '插件打包失败。');
    process.exitCode = 1;
  }
}
