import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { SettingRepository, type AstraDatabase } from '@astra/storage';
import { assertPrivatePathSync, ensurePrivatePathSync } from '@astra/storage/platform-security';

const registryKey = 'codex.account-profiles.v1';
const maxLiveProfiles = 12;
const maxRegistryProfiles = 1024;
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const defaultId = 'default';
export class CodexAccountProfileError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode = 409,
  ) {
    super(message);
  }
}
const invalid = (message: string) => new CodexAccountProfileError('ASTRA_CODEX_PROFILE_INVALID', message, 400);
const unavailable = () => new CodexAccountProfileError('ASTRA_CODEX_PROFILE_STORAGE_INVALID', 'Codex 账号配置无法安全读取，已停止操作。', 503);
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function exact(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}
export function validProfileId(id: unknown): id is string {
  return typeof id === 'string' && (id === defaultId || idPattern.test(id));
}
// 保留原账号的旧指纹，新增账号只在执行快照中保存本地标识，不存凭据。
const managedSlot = 'codex-managed-account';
export function codexCredentialSlot(profileId = defaultId): string {
  if (!validProfileId(profileId)) throw invalid('账号标识无效。');
  return profileId === defaultId ? managedSlot : managedSlot + ':' + profileId;
}

export function codexProfileForSlot(slot: string | null, queuedProfileId?: string): string {
  // 早期快照统一使用 managedSlot，附加账号仅记录在已接纳消息的上下文中。
  const id = slot === managedSlot ? (queuedProfileId ?? defaultId) : slot?.startsWith(managedSlot + ':') ? slot.slice(managedSlot.length + 1) : null;
  if (!validProfileId(id) || (queuedProfileId !== undefined && queuedProfileId !== id)) throw invalid('无法确认这条消息的 Codex 账号，请核对发送设置。');
  return id;
}

export function normalizeProfileLabel(value: unknown): string {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cf}]/u.test(value)) throw invalid('账号名称无效。');
  const label = value.trim().normalize('NFC');
  if (!label || [...label].length > 60) throw invalid('账号名称须为 1–60 个字符。');
  return label;
}
export interface CodexAccountProfileMetadata {
  id: string;
  label: string;
  isDefault: boolean;
  createdAt: string | null;
  updatedAt: string | null;
  removedAt: string | null;
  expectedAccountScopeId: string | null;
  /** 只标记显式授权尝试，崩溃后也必须先退出才能移除。 */
  logoutRequired: boolean;
}
export interface CodexManagedProfile {
  id: string;
  home: string;
  expectedAccountScopeId: string | null;
}
export interface CodexThreadOwner {
  profileId: string;
  accountScopeId: string;
}
interface AccountRegistry {
  version: 1;
  activeProfileId: string;
  profiles: CodexAccountProfileMetadata[];
}
function isDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
function isScope(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 && /^[a-zA-Z0-9:_-]+$/u.test(value);
}
function scope(value: unknown): string {
  if (!isScope(value)) throw unavailable();
  return value;
}
function validateState(value: unknown): AccountRegistry {
  if (!record(value) || !exact(value, ['version', 'activeProfileId', 'profiles']) || value.version !== 1 || !validProfileId(value.activeProfileId) || !Array.isArray(value.profiles) || value.profiles.length > maxRegistryProfiles)
    throw unavailable();
  const ids = new Set<string>();
  let count = 0;
  for (const p of value.profiles) {
    if (
      !record(p) ||
      !exact(p, ['id', 'label', 'isDefault', 'createdAt', 'updatedAt', 'removedAt', 'expectedAccountScopeId', 'logoutRequired']) ||
      !validProfileId(p.id) ||
      p.id === defaultId ||
      p.isDefault !== false ||
      typeof p.label !== 'string' ||
      normalizeProfileLabel(p.label) !== p.label ||
      !isDate(p.createdAt) ||
      !isDate(p.updatedAt) ||
      (p.removedAt !== null && !isDate(p.removedAt)) ||
      (p.expectedAccountScopeId !== null && !isScope(p.expectedAccountScopeId)) ||
      typeof p.logoutRequired !== 'boolean' ||
      ids.has(p.id)
    )
      throw unavailable();
    ids.add(p.id);
    if (!p.removedAt) count++;
  }
  if (count >= maxLiveProfiles || (value.activeProfileId !== defaultId && !value.profiles.some((p) => p.id === value.activeProfileId && p.removedAt === null))) throw unavailable();
  return value as unknown as AccountRegistry;
}
function threadOwnerKey(threadId: string): string {
  if (!threadId || threadId.length > 256 || /[\p{Cc}\p{Cf}]/u.test(threadId)) throw invalid('会话标识无效。');
  return 'codex.account-profile-thread.v1:' + createHash('sha256').update(threadId).digest('hex');
}

/** 持久化账号元数据与会话归属，不接触 Codex 凭据。默认目录及已移除账号历史原样保留。 */
export class CodexAccountProfileRegistry {
  readonly defaultProfileId = defaultId;
  private readonly settings: SettingRepository;
  constructor(private readonly options: { db: AstraDatabase; defaultHome: string; profilesRoot: string; now(): Date }) {
    if (!isAbsolute(options.defaultHome) || !isAbsolute(options.profilesRoot) || resolve(options.defaultHome) === resolve(options.profilesRoot)) throw unavailable();
    this.settings = new SettingRepository(options.db);
  }
  private readRaw(key: string): unknown {
    // 区分不存在与损坏 JSON；后者不得静默回退默认身份。
    const row = this.options.db.get<{ value_json: string }>('SELECT value_json FROM settings WHERE key = ?', [key]);
    if (!row) return undefined;
    try {
      return JSON.parse(row.value_json);
    } catch {
      throw unavailable();
    }
  }
  private state(): AccountRegistry {
    const raw = this.readRaw(registryKey);
    return raw === undefined ? { version: 1, activeProfileId: defaultId, profiles: [] } : validateState(raw);
  }
  private store(state: AccountRegistry): void {
    this.settings.setJson(registryKey, validateState(state));
  }
  private defaultMetadata(): CodexAccountProfileMetadata {
    return { id: defaultId, label: 'Codex 账号 1', isDefault: true, createdAt: null, updatedAt: null, removedAt: null, expectedAccountScopeId: null, logoutRequired: false };
  }
  list(): CodexAccountProfileMetadata[] {
    return [this.defaultMetadata(), ...this.state().profiles];
  }
  /** 已移除配置的历史归属依然存在，不能重新打开共享历史回退。 */
  hasAdditionalProfiles(): boolean {
    // 未绑定的授权草稿不能改变既有会话的可用性。已移除但曾绑定的档仍需隔离。
    return this.state().profiles.some((profile) => profile.expectedAccountScopeId !== null);
  }
  getActiveProfileId(): string {
    return this.state().activeProfileId;
  }
  requireProfile(id: string, includeRemoved = false): CodexAccountProfileMetadata {
    if (!validProfileId(id)) throw invalid('账号标识无效。');
    const profile = this.list().find((item) => item.id === id);
    if (!profile || (!includeRemoved && profile.removedAt !== null)) throw new CodexAccountProfileError('ASTRA_CODEX_PROFILE_NOT_FOUND', 'Codex 账号配置不存在或已移除。', 404);
    return profile;
  }
  private trustedDirectory(path: string): boolean {
    const stat = lstatSync(path);
    if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(path) !== resolve(path)) return false;
    assertPrivatePathSync(path, 'directory');
    return true;
  }
  private ensurePrivateRoot(): void {
    const root = resolve(this.options.profilesRoot);
    // 父目录由 Core 数据布局决定；拒绝链接重定向。目录仅在显式添加时创建。
    if (realpathSync(dirname(root)) !== dirname(root)) throw unavailable();
    let created = false;
    try {
      mkdirSync(root, { mode: 0o700 });
      created = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw unavailable();
    }
    if (created) ensurePrivatePathSync(root, 'directory');
    if (!this.trustedDirectory(root)) throw unavailable();
  }
  resolveProfile(id: string): CodexManagedProfile | null {
    if (!validProfileId(id)) return null;
    const p = this.list().find((item) => item.id === id && item.removedAt === null);
    if (!p) return null;
    if (p.isDefault) return { id, home: this.options.defaultHome, expectedAccountScopeId: null };
    const root = resolve(this.options.profilesRoot);
    const home = join(root, id);
    try {
      if (!this.trustedDirectory(root) || !this.trustedDirectory(home)) return null;
    } catch {
      return null;
    }
    return { id, home, expectedAccountScopeId: p.expectedAccountScopeId };
  }
  create(labelInput: unknown): CodexAccountProfileMetadata {
    const label = normalizeProfileLabel(labelInput);
    const state = this.state();
    if (state.profiles.length >= maxRegistryProfiles || state.profiles.filter((item) => !item.removedAt).length >= maxLiveProfiles - 1) throw new CodexAccountProfileError('ASTRA_CODEX_PROFILE_LIMIT', '已达到 Codex 账号配置数量上限。');
    const id = randomUUID();
    try {
      this.ensurePrivateRoot();
      const home = join(resolve(this.options.profilesRoot), id);
      mkdirSync(home, { mode: 0o700 });
      ensurePrivatePathSync(home, 'directory');
      if (!this.trustedDirectory(home)) throw unavailable();
    } catch {
      throw unavailable();
    }
    const at = this.options.now().toISOString();
    const profile: CodexAccountProfileMetadata = { id, label, isDefault: false, createdAt: at, updatedAt: at, removedAt: null, expectedAccountScopeId: null, logoutRequired: false };
    // 若落库失败，空目录不能被解析为有效账号；不删除未知内容。
    this.options.db.commitCriticalFactSync(() => this.store({ ...state, profiles: [...state.profiles, profile] }));
    return profile;
  }
  rename(id: string, labelInput: unknown): void {
    const label = normalizeProfileLabel(labelInput);
    const p = this.requireProfile(id);
    if (p.isDefault) throw new CodexAccountProfileError('ASTRA_CODEX_PROFILE_DEFAULT', '该账号名称不能修改。');
    this.update(id, { label });
  }
  private update(id: string, patch: Partial<Pick<CodexAccountProfileMetadata, 'label' | 'removedAt' | 'expectedAccountScopeId' | 'logoutRequired'>>): void {
    this.options.db.commitCriticalFactSync(() => {
      this.requireProfile(id);
      const state = this.state();
      this.store({ ...state, profiles: state.profiles.map((p) => (p.id === id ? { ...p, ...patch, updatedAt: this.options.now().toISOString() } : p)) });
    });
  }
  activate(id: string): void {
    this.options.db.commitCriticalFactSync(() => {
      this.requireProfile(id);
      if (!this.resolveProfile(id)) throw unavailable();
      this.store({ ...this.state(), activeProfileId: id });
    });
  }
  remove(id: string): void {
    this.options.db.commitCriticalFactSync(() => {
      const p = this.requireProfile(id);
      if (p.isDefault || this.getActiveProfileId() === id) throw new CodexAccountProfileError('ASTRA_CODEX_PROFILE_ACTIVE', '不能移除内置或当前使用的账号配置。');
      if (p.logoutRequired) throw new CodexAccountProfileError('ASTRA_CODEX_PROFILE_LOGOUT_REQUIRED', '请先明确退出此账号，再移除配置。');
      const state = this.state();
      const at = this.options.now().toISOString();
      this.store({ ...state, profiles: state.profiles.map((item) => (item.id === id ? { ...item, removedAt: at, updatedAt: at } : item)) });
    });
  }
  markLoginStarted(id: string): void {
    if (!this.requireProfile(id).isDefault) this.update(id, { logoutRequired: true });
  }
  markLoggedOut(id: string): void {
    if (!this.requireProfile(id).isDefault) this.update(id, { logoutRequired: false });
  }
  recordAccountScope(id: string, accountScopeId: string): void {
    const p = this.requireProfile(id);
    const next = scope(accountScopeId);
    if (p.isDefault) return;
    if (p.expectedAccountScopeId !== null && p.expectedAccountScopeId !== next) throw new CodexAccountProfileError('ASTRA_CODEX_PROFILE_IDENTITY_CHANGED', '此配置已绑定其他身份，请为另一账号创建独立配置。');
    if (p.expectedAccountScopeId === null) {
      if (this.list().some((item) => !item.removedAt && item.id !== id && item.expectedAccountScopeId === next)) throw new CodexAccountProfileError('ASTRA_CODEX_PROFILE_DUPLICATE', '此 ChatGPT 账号和工作区已添加，请使用已有账号。');
      this.update(id, { expectedAccountScopeId: next });
    }
  }
  lookupThreadOwner(threadId: string): CodexThreadOwner | null {
    const raw = this.readRaw(threadOwnerKey(threadId));
    if (raw === undefined) return null;
    if (!record(raw) || !exact(raw, ['threadId', 'profileId', 'accountScopeId']) || raw.threadId !== threadId || !validProfileId(raw.profileId) || !isScope(raw.accountScopeId)) throw unavailable();
    this.requireProfile(raw.profileId, true);
    return { profileId: raw.profileId, accountScopeId: raw.accountScopeId };
  }
  rememberThreadOwner(threadId: string, owner: CodexThreadOwner): void {
    this.options.db.commitCriticalFactSync(() => {
      const p = this.requireProfile(owner.profileId);
      const expected = scope(owner.accountScopeId);
      if (!p.isDefault && p.expectedAccountScopeId !== expected) throw unavailable();
      const prior = this.lookupThreadOwner(threadId);
      if (prior) {
        if (prior.profileId !== owner.profileId || prior.accountScopeId !== expected) throw new CodexAccountProfileError('ASTRA_CODEX_PROFILE_THREAD_OWNER_CONFLICT', '会话已归属另一账号，不能改变其运行身份。');
        return;
      }
      this.settings.setJson(threadOwnerKey(threadId), { threadId, profileId: owner.profileId, accountScopeId: expected });
    });
  }
}
