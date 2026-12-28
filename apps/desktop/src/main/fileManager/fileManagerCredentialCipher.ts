import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { SecretStore } from '@astra/local-server/security-core';
import { assertPrivatePathSync, ensurePrivatePathSync, readPrivateFileSync } from '@astra/storage/platform-security';

const magic = Buffer.from('ASTRA-FM2\0');
const error = () => new Error('系统安全凭据存储不可用，现有来源未更改。');
const match = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);
const markerName = '.credential-key-v2';
export const isSecureFileManagerCiphertext = (value: Buffer): boolean => value.subarray(0, magic.length).equals(magic);

/** 独立资料根随机密钥，禁止 Chromium safeStorage / mock 后端。 */
export function createFileManagerCredentialCipher(root: string, secrets?: SecretStore) {
  async function context(allowInitialize: boolean) {
    if (allowInitialize) ensurePrivatePathSync(root, 'directory');
    else assertPrivatePathSync(root, 'directory');
    const canonical = await realpath(root);
    const namespace = createHash('sha256').update(canonical).digest('hex');
    return { canonical, account: `file-manager.credentials.v2.${namespace}`, aad: Buffer.from(`astra:file-manager:v2:${namespace}`) };
  }
  async function readMarker(base: string): Promise<Buffer | undefined> {
    const path = join(base, markerName);
    try {
      await lstat(path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw e;
    }
    const value = readPrivateFileSync(path, 32);
    if (value.length !== 32) throw error();
    return value;
  }
  async function writeMarker(base: string, value: Buffer) {
    const fd = await open(join(base, markerName), 'wx', 0o600);
    try {
      ensurePrivatePathSync(join(base, markerName), 'file');
      await fd.writeFile(value);
      await fd.sync();
    } finally {
      await fd.close();
    }
  }
  async function existingMaterial(base: string) {
    let legacy = false;
    async function inspect(dir: string, suffix: RegExp, read: (bytes: Buffer) => Buffer | undefined) {
      let files;
      try {
        await lstat(dir);
        assertPrivatePathSync(dir, 'directory');
        files = await readdir(dir, { withFileTypes: true });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw e;
      }
      for (const file of files) {
        if (!suffix.test(file.name)) continue;
        if (!file.isFile()) throw error();
        const bytes = read(readPrivateFileSync(join(dir, file.name), 4 * 1024 * 1024));
        if (!bytes) continue;
        if (isSecureFileManagerCiphertext(bytes)) throw error();
        legacy = true;
      }
    }
    await inspect(base, /^[0-9a-f-]{36}\.json$/, (bytes) => {
      const row = JSON.parse(bytes.toString('utf8'));
      if (row.source?.kind === 'local' && !row.encrypted) return undefined;
      if (typeof row.encrypted !== 'string') throw error();
      return Buffer.from(row.encrypted, 'base64');
    });
    await inspect(base, /^\.legacy-profile-[0-9a-f-]{36}-[0-9a-f-]{36}\.bak$/, (bytes) => bytes);
    await inspect(join(base, 'oss-checkpoints'), /\.json$/, (bytes) => {
      const row = JSON.parse(bytes.toString('utf8'));
      if (typeof row.ciphertext !== 'string') throw error();
      return Buffer.from(row.ciphertext, 'base64');
    });
    await inspect(join(base, 'oss-version-operations'), /\.(pending|receipt)$/, (bytes) => bytes);
    return legacy;
  }
  async function readKey(allowInitialize = false, allowLegacy = false) {
    if (!secrets) throw error();
    const c = await context(allowInitialize);
    const marker = await readMarker(c.canonical);
    if (!marker && !allowInitialize) throw error();
    let stored = await secrets.getSecret(c.account);
    if (!marker && (await existingMaterial(c.canonical)) && !allowLegacy) throw error();
    if (!stored) {
      if (!allowInitialize || marker) throw error();
      const generated = randomBytes(32);
      try {
        await secrets.setSecret(c.account, generated.toString('base64'));
        stored = await secrets.getSecret(c.account);
        if (stored !== generated.toString('base64')) throw error();
      } finally {
        generated.fill(0);
      }
    }
    const key = Buffer.from(stored, 'base64');
    if (key.length !== 32 || key.toString('base64') !== stored) {
      key.fill(0);
      throw error();
    }
    const digest = createHash('sha256').update(key).digest();
    if (marker && !match(marker, digest)) {
      key.fill(0);
      throw error();
    }
    if (!marker && allowInitialize) {
      try {
        await writeMarker(c.canonical, digest);
      } catch (e) {
        key.fill(0);
        throw e;
      }
    }
    return { key, aad: c.aad };
  }
  function seal(plain: string, key: Buffer, aad: Buffer) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(aad);
    const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return Buffer.concat([magic, nonce, cipher.getAuthTag(), encrypted]);
  }
  return {
    async available() {
      return Boolean(secrets);
    },
    /** 只有明确保存来源才允许建立新密钥；旧格式需另行确认。 */
    async initialize(allowLegacy: boolean) {
      const result = await readKey(true, allowLegacy);
      result.key.fill(0);
    },
    async encrypt(plain: string) {
      const { key, aad } = await readKey();
      try {
        return seal(plain, key, aad);
      } finally {
        key.fill(0);
      }
    },
    async decrypt(bytes: Buffer) {
      if (!isSecureFileManagerCiphertext(bytes) || bytes.length < magic.length + 28) throw error();
      const { key, aad } = await readKey();
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(magic.length, magic.length + 12));
        decipher.setAAD(aad);
        decipher.setAuthTag(bytes.subarray(magic.length + 12, magic.length + 28));
        return new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat([decipher.update(bytes.subarray(magic.length + 28)), decipher.final()]));
      } finally {
        key.fill(0);
      }
    },
  };
}
