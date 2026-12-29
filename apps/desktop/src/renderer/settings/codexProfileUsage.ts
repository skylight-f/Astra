import type { CodexAccountProfile, CodexProfileUsage } from '../features/codex/codexApiClient.js';

/** 托盘优先显示登录邮箱的用户名，重名时用工作区或账号昵称区分。 */
export function codexUsageProfiles(profiles: CodexAccountProfile[]) {
  const visible = profiles.filter((profile) => !profile.removedAt);
  const name = (profile: CodexAccountProfile) => profile.username || profile.maskedEmail || profile.label;
  return visible.map((profile, index) => {
    const displayName = name(profile);
    const others = visible.filter((entry) => entry.id !== profile.id && name(entry) === displayName);
    if (!others.length) return { ...profile, displayName };
    const detail = [profile.workspaceName, profile.label].find((value) => value && value !== displayName && others.every((entry) => entry.workspaceName !== value && entry.label !== value));
    return { ...profile, displayName: `${displayName} · ${detail ?? index + 1}` };
  });
}

/** 仅展示同一登录档、同一已确认官方身份的缓存；匿名或不匹配的旧缓存不显示。 */
export function verifiedProfileUsage(profile: CodexAccountProfile | null, usage: CodexProfileUsage | null): CodexProfileUsage | null {
  if (profile?.status !== 'ready' || !profile.accountScopeId || !usage || usage.profileId !== profile.id || usage.accountScopeId !== profile.accountScopeId || !Number.isFinite(Date.parse(usage.updatedAt))) return null;
  if (usage.limits && usage.usage && usage.limits.generationId !== usage.usage.generationId) return null;
  return usage;
}

/** 与官方额度 bucket 一致，不把不同额度池或点数相加。 */
export function profileUsageMetrics(usage: CodexProfileUsage | null) {
  const limits = usage?.limits;
  const all = Object.entries(limits?.rateLimitsByLimitId ?? {});
  const bucket = limits?.rateLimitsByLimitId?.codex ?? limits?.rateLimits;
  const buckets = all.length ? all : limits ? [[limits.rateLimits.limitId ?? 'default', limits.rateLimits] as const] : [];
  const windows = buckets.flatMap(([id, item]) =>
    [item.primary, item.secondary].flatMap((window) => {
      if (!window || !Number.isFinite(window.usedPercent) || window.usedPercent < 0 || window.usedPercent > 100) return [];
      return [{ ...window, limitId: item.limitId ?? id, limitName: item.limitName, remainingPercent: 100 - window.usedPercent }];
    }),
  );
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const tokens = usage?.usage?.dailyUsageBuckets?.find((entry) => entry.startDate === today)?.tokens;
  return { windows, credits: bucket?.credits ?? null, todayTokens: typeof tokens === 'number' && Number.isFinite(tokens) && tokens >= 0 ? tokens : null };
}
