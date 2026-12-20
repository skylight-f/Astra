/**
 * 非枚举启动失败元数据：表示新 local-server 已取得并尝试完成 Codex finalization。
 * Desktop 只能依据该结构化信号决定 owner，不能依赖错误文案。
 */
export const codexFinalizationOwnershipClaimSymbol = Symbol.for('@astra/local-server/codex-finalization-ownership-claimed');
const codexFinalizationOwnershipClaims = new WeakSet<object>();

function isObjectLike(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}

export function hasCodexFinalizationOwnershipClaim(error: unknown): boolean {
  if (!isObjectLike(error)) return false;
  if (codexFinalizationOwnershipClaims.has(error)) return true;
  try {
    return Reflect.get(error, codexFinalizationOwnershipClaimSymbol) === true;
  } catch {
    return false;
  }
}

export function claimCodexFinalizationOwnership(error: unknown): unknown {
  const claimedError = isObjectLike(error) ? error : new Error('Local-server startup failed after Codex finalization ownership was claimed.', { cause: error });
  codexFinalizationOwnershipClaims.add(claimedError);
  try {
    Object.defineProperty(claimedError, codexFinalizationOwnershipClaimSymbol, {
      configurable: false,
      enumerable: false,
      value: true,
      writable: false,
    });
  } catch {
    // Frozen errors still retain their identity and are recognized by this module's WeakSet.
  }
  return claimedError;
}
