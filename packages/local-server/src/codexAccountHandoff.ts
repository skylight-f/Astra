import { createHash } from 'node:crypto';
import type { CodexAppServerManager, CodexRuntimeActivationInput } from '@astra/ai-runtime';
import type { ConversationExecutionRepository } from '@astra/storage';
import { CodexAccountProfileError, validProfileId, type CodexAccountProfileRegistry, type CodexThreadOwner } from './codexAccountProfiles.js';

/** 只保存本机加盐的用户与工作区指纹。授权仅适用于确认时的来源分段。 */
export interface CodexSubmissionAccount extends CodexThreadOwner {
  approvedSourceSegmentId?: string;
}

export function accountChangedError(): CodexAccountProfileError {
  return new CodexAccountProfileError('ASTRA_CODEX_PROFILE_ACCOUNT_CHANGED', '无法核对提交时的 Codex 账号和工作区，请核验账号后重新选择发送目标。', 403);
}

export function handoffRequiredError(): CodexAccountProfileError {
  return new CodexAccountProfileError('ASTRA_CODEX_HANDOFF_REQUIRED', '当前会话或接收工作区已变化，请确认历史交接后重发或为暂停的消息重新选择目标。', 403);
}

/** 登录档和身份必须一起核对。原始账号可以重新登录其他工作区，不能只比对登录档。 */
export function codexHandoffSource(execution: ConversationExecutionRepository, profiles: CodexAccountProfileRegistry, conversationId: string, profileId: string, scopeId?: string): string | null {
  const current = execution.currentSegment(conversationId);
  const source =
    current?.runtimeKind === 'codex'
      ? current
      : execution
          .listSegments(conversationId)
          .sort((left, right) => (right.sealedAt ?? '').localeCompare(left.sealedAt ?? ''))
          .find((segment) => segment.runtimeKind === 'codex' && segment.state === 'sealed');
  if (!source) return null;
  const from = current?.id ?? source.id;
  const owner = source.nativeSessionId ? profiles.lookupThreadOwner(source.nativeSessionId) : null;
  // 多账号下无法证明旧官方线程的归属，即使选中原始登录档也只允许确认后另开线程。
  if (!owner) return profiles.hasAdditionalProfiles() || profileId !== profiles.defaultProfileId ? from : null;
  return owner.profileId !== profileId || (scopeId && scopeId !== owner.accountScopeId) ? from : null;
}

/** 只读预览与接纳分别核验，确认值不能转用于其他消息、来源分段、账号或工作区。 */
export async function readCodexSubmissionTarget(input: {
  profiles: CodexAccountProfileRegistry;
  manager: CodexAppServerManager;
  execution: ConversationExecutionRepository;
  conversationId?: string;
  operationId?: string;
  activation?: () => CodexRuntimeActivationInput;
}) {
  const { profiles, manager, execution, conversationId, operationId } = input;
  const profileId = profiles.getActiveProfileId();
  const profile = profiles.requireProfile(profileId);
  const account = (await manager.inspectProfile?.(profileId, { refresh: true })) ?? (input.activation && profiles.hasAdditionalProfiles() ? await manager.checkProfileAccount?.(profileId, input.activation()) : null);
  if (profiles.getActiveProfileId() !== profileId) throw accountChangedError();
  const scope = account?.signedIn && account.accountType === 'chatgpt' && account.identityVerified ? account.verifiedAccountScopeId : undefined;
  if (!scope && (profiles.hasAdditionalProfiles() || !profile.isDefault)) throw accountChangedError();
  if (!profile.isDefault && profile.expectedAccountScopeId !== scope) throw accountChangedError();
  const pin = scope ? { profileId, accountScopeId: scope } : undefined;
  const source = conversationId ? codexHandoffSource(execution, profiles, conversationId, profileId, scope) : null;
  if (!source) return { profileId, pin, handoff: null };
  if (!pin || !operationId) throw handoffRequiredError();
  const approval = createHash('sha256')
    .update(JSON.stringify([conversationId, source, operationId, profileId, scope]))
    .digest('hex');
  const target = [profile.label, account?.maskedEmail, account?.workspaceName || '工作区标识 ' + pin.accountScopeId.slice(0, 8)].filter(Boolean).join(' · ');
  return { profileId, pin, handoff: { source, target, approval } };
}

export function confirmCodexSubmissionTarget(target: Awaited<ReturnType<typeof readCodexSubmissionTarget>>, approval?: string): CodexSubmissionAccount | undefined {
  if (!target.handoff) {
    if (approval) throw handoffRequiredError();
    return target.pin;
  }
  if (!target.pin || !approval || approval !== target.handoff.approval) throw handoffRequiredError();
  return { ...target.pin, approvedSourceSegmentId: target.handoff.source };
}

export function readCodexSubmissionAccount(value: unknown): CodexSubmissionAccount | undefined {
  if (value === undefined) return undefined;
  const pin = value as Partial<CodexSubmissionAccount> | null;
  if (!pin || !validProfileId(pin.profileId) || typeof pin.accountScopeId !== 'string' || !/^[\da-f]{64}$/u.test(pin.accountScopeId) || (pin.approvedSourceSegmentId !== undefined && typeof pin.approvedSourceSegmentId !== 'string'))
    throw accountChangedError();
  return { profileId: pin.profileId, accountScopeId: pin.accountScopeId, ...(pin.approvedSourceSegmentId ? { approvedSourceSegmentId: pin.approvedSourceSegmentId } : {}) };
}
