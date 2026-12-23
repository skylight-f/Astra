import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { lstat, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SecretStore } from '@astra/local-server/security-core';
import { ensurePrivatePathSync, publishFile, readPrivateFileSync } from '@astra/storage/platform-security';

const limit = 4 * 1024 * 1024;
const header = Buffer.from('ASTRANP1');
const keyAccount = 'official.network.profile.key';
const ivLength = 12;
const tagLength = 16;

function validate(value: unknown, demo: boolean): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('网络配置格式无法核验。');
  const { version, subscriptions } = value as Record<string, unknown>;
  if (version !== 1 || !Array.isArray(subscriptions) || subscriptions.length > 32) throw new Error('网络配置版本或订阅数量无效。');
  if (demo) {
    for (const entry of subscriptions) {
      if (!entry || typeof entry !== 'object') throw new Error('隔离网络配置无效。');
      const { url } = entry as Record<string, unknown>;
      if (url === null || url === undefined) continue;
      if (typeof url !== 'string' || !/^https:\/\/subscription\.astra-demo\.invalid\/[a-z0-9-]{1,40}\.yaml$/u.test(url)) throw new Error('隔离网络配置不接受真实订阅。');
    }
  }
}

/** 按 Astra 资料根隔离。正式密钥沿用平台 Keychain；隔离演示只持有私有目录里的演示密钥，不接触系统凭据。 */
export function createNetworkExtensionProfile(options: { root: string; demo: boolean; keychain(): SecretStore }) {
  const file = join(options.root, options.demo ? 'profile-demo.v1.enc' : 'profile.v1.enc');
  const fixtureKeyPath = join(options.root, '.isolated-demo-profile-key.v1');
  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(operation: () => Promise<T>): Promise<T> {
    const latest = queue.then(operation);
    queue = latest.catch(() => undefined);
    return latest;
  }
  function read(path: string, maximum: number): Buffer | undefined {
    try {
      return readPrivateFileSync(path, maximum);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }
  async function atomicWrite(path: string, bytes: Buffer) {
    ensurePrivatePathSync(options.root, 'directory');
    const temp = join(options.root, `.network-profile-${randomUUID()}.tmp`);
    try {
      await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
      ensurePrivatePathSync(temp, 'file');
      await publishFile(temp, path, { replace: true });
    } finally {
      await rm(temp, { force: true }).catch(() => undefined);
    }
  }
  async function getKey(create: boolean): Promise<Buffer> {
    if (options.demo) {
      const existing = read(fixtureKeyPath, 32);
      if (existing?.length === 32) return existing;
      if (existing || !create) throw new Error('隔离演示配置密钥无法核验。');
      const key = randomBytes(32);
      try {
        await atomicWrite(fixtureKeyPath, key);
        return key;
      } catch (error) {
        key.fill(0);
        throw error;
      }
    }
    try {
      const store = options.keychain();
      const encoded = await store.getSecret(keyAccount);
      if (!encoded && create) {
        const key = randomBytes(32);
        try {
          await store.setSecret(keyAccount, key.toString('base64'));
          return key;
        } catch (error) {
          key.fill(0);
          throw error;
        }
      }
      const key = Buffer.from(encoded ?? '', 'base64');
      if (key.length !== 32 || key.toString('base64') !== encoded) {
        key.fill(0);
        throw new Error();
      }
      return key;
    } catch {
      throw new Error('系统凭据存储不可用，原有订阅和规则未改动。');
    }
  }
  return {
    load() {
      return serial(async () => {
        let bytes: Buffer | undefined;
        try {
          bytes = read(file, limit);
        } catch {
          throw new Error('无法读取已保存的网络配置，原有配置未改动。');
        }
        if (!bytes) return null;
        const key = await getKey(false);
        const offset = header.length + ivLength + tagLength;
        let plain: Buffer | undefined;
        try {
          if (bytes.length <= offset || !bytes.subarray(0, header.length).equals(header)) throw new Error();
          const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(header.length, header.length + ivLength));
          decipher.setAAD(header);
          decipher.setAuthTag(bytes.subarray(header.length + ivLength, offset));
          plain = Buffer.concat([decipher.update(bytes.subarray(offset)), decipher.final()]);
          const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain));
          validate(parsed, options.demo);
          return parsed;
        } catch {
          throw new Error('已保存的网络配置无法核验，原有配置未改动。');
        } finally {
          plain?.fill(0);
          key.fill(0);
        }
      });
    },
    save(value: unknown) {
      return serial(async () => {
        validate(value, options.demo);
        const plain = Buffer.from(JSON.stringify(value));
        let key: Buffer | undefined;
        try {
          if (plain.length > limit - header.length - ivLength - tagLength) throw new Error('订阅和规则超过本机存储上限。');
          // 现存文件缺失密钥不能创建替代密钥，否则会把不可读配置静默覆盖。
          const exists = await lstat(file).then(
            () => true,
            (error: unknown) => {
              if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
              throw error;
            },
          );
          key = await getKey(!exists);
          const iv = randomBytes(ivLength);
          const cipher = createCipheriv('aes-256-gcm', key, iv);
          cipher.setAAD(header);
          const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
          await atomicWrite(file, Buffer.concat([header, iv, cipher.getAuthTag(), ciphertext]));
        } finally {
          plain.fill(0);
          key?.fill(0);
        }
      });
    },
    clear() {
      return serial(async () => {
        const hadSavedProfile = await lstat(file).then(
          () => true,
          (error: unknown) => {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
            throw error;
          },
        );
        await rm(file, { force: true });
        if (options.demo) await rm(fixtureKeyPath, { force: true });
        else if (hadSavedProfile) {
          try {
            await options.keychain().deleteSecret(keyAccount);
          } catch {
            throw new Error('加密网络配置已移除，但系统凭据清理未确认。');
          }
        }
      });
    },
  };
}
