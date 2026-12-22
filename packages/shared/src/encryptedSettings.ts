/** 第二版文件固定使用 scrypt 和 AES-256-GCM，文件不能指定计算成本。 */
export interface EncryptedSettingsFile {
  app: 'Astra';
  schemaVersion: 2;
  salt: string;
  iv: string;
  tag: string;
  ciphertext: string;
}

export function isEncryptedSettingsFile(value: unknown): value is EncryptedSettingsFile {
  if (!value || typeof value !== 'object') return false;
  const file = value as Record<string, unknown>;
  return (
    file.app === 'Astra' &&
    file.schemaVersion === 2 &&
    Object.keys(file).length === 6 &&
    typeof file.salt === 'string' &&
    file.salt.length === 24 &&
    typeof file.iv === 'string' &&
    file.iv.length === 16 &&
    typeof file.tag === 'string' &&
    file.tag.length === 24 &&
    typeof file.ciphertext === 'string' &&
    file.ciphertext.length > 0 &&
    file.ciphertext.length <= 32 * 1024 * 1024
  );
}
