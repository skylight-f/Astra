// 从独立固定的市场公钥校验后端描述。相同内容不改动宿主，也不触发发行。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, verify } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { prepareAutomaticCandidate } from './prepare-automatic-release.mjs';

const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8' }).trim();
const git = (...args) => run('git', ...args);
const gh = (...args) => run('gh', ...args);
const config = 'apps/desktop/src/main/workbenchRelease.json';
const desktop = 'apps/desktop/package.json';
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const write = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
const pinned = read(config);

function unpack({ payload, signature }, key) {
  assert(verify(null, Buffer.from(payload), { key: Buffer.from(key, 'base64'), type: 'spki', format: 'der' }, Buffer.from(signature, 'base64')));
  return JSON.parse(Buffer.from(payload, 'base64'));
}

const readIndex = () => unpack(JSON.parse(gh('api', '-H', 'Accept: application/vnd.github.raw+json', 'repos/skylight-f/AstraPlugins/contents/catalog/workbench-v2-auto.json?ref=main')), pinned.market);

const waitTagIndex = process.argv.indexOf('--wait-for-tag');
const waitTag = waitTagIndex === -1 ? null : process.argv[waitTagIndex + 1];

if (waitTag !== null) {
  // 官方市场按自身节奏签名目录；发行事件先等待目录收录对应后端，最多等待 25 分钟。
  assert.match(waitTag ?? '', /^v0\.1\.\d+$/u);
  const deadline = Date.now() + 25 * 60 * 1000;
  while (Date.now() < deadline) {
    try {
      if (readIndex().host?.tag === waitTag) {
        console.log(`签名目录已收录 ${waitTag}`);
        process.exit(0);
      }
    } catch (error) {
      console.warn(`读取签名目录失败：${error instanceof Error ? error.message : String(error)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 30000));
  }
  throw new Error(`等待签名目录收录 ${waitTag} 超时。`);
}

if (process.argv.includes('--publish')) {
  assert.equal(process.env.GITHUB_REPOSITORY, 'skylight-f/Astra');
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  const releases = JSON.parse(gh('api', 'repos/skylight-f/Astra/releases?per_page=100', '--paginate', '--slurp')).flat();
  const result = prepareAutomaticCandidate({ root: process.cwd(), sourceSha: git('rev-parse', 'HEAD'), releases });
  if (result.ready) {
    git('push', 'origin', result.commit_sha + ':refs/heads/main');
    gh(
      'workflow',
      'run',
      'release.yml',
      '--ref',
      'develop',
      '-f',
      'publish_release=true',
      '-f',
      'commit_sha=' + result.commit_sha,
      '-f',
      'tag=' + result.tag,
      '-f',
      'require_apple_distribution=' + (process.env.REQUIRE_APPLE_DISTRIBUTION === 'true'),
    );
  }
} else {
  const index = readIndex();
  const release = unpack(index.release, pinned.publisher);
  assert.equal(release.repository, 'skylight-f/AstraGit');
  assert.equal(release.id, 'astra-git');
  assert.equal(index.channel, 'preview');
  assert(index.expires > Date.now() && index.sequence <= Date.now() + 300000);
  assert(!index.revoked.some((item) => (item.id === release.id && item.version === release.version) || item.sha256 === release.artifact.sha256));
  const { tag, digest, sha256 } = index.host;
  assert.match(tag, /^v0\.1\.\d+$/);
  assert.match(digest, /^[a-f0-9]{64}$/);
  if (digest === pinned.digest) {
    console.log('工作台后端未变化，跳过宿主发行');
  } else {
    assert(Number(tag.split('.')[2]) > Number(pinned.tag.split('.')[2]));
    assert.equal(JSON.parse(gh('api', 'repos/skylight-f/AstraGit/commits/' + tag)).sha, release.sourceCommit);
    const name = 'workbench-host-' + tag.slice(1) + '-host.1.tgz';
    const bytes = execFileSync('gh', ['release', 'download', tag, '-R', release.repository, '-p', name, '-O', '-'], { maxBuffer: 32 * 1024 * 1024 });
    assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256);
    const pkg = read(desktop);
    pkg.dependencies['@astragit/workbench-host'] = 'https://github.com/skylight-f/AstraGit/releases/download/' + tag + '/' + name;
    write(desktop, pkg);
    write(config, { ...pinned, digest, tag });
    run('pnpm', 'install', '--lockfile-only', '--ignore-scripts', '--no-frozen-lockfile');
    assert(readFileSync('pnpm-lock.yaml', 'utf8').includes('sha512-' + createHash('sha512').update(bytes).digest('base64')));
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'changed=true\n');
  }
}
