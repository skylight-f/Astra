import type { CodexAccountProfile, CodexProfileUsage } from '../features/codex/codexApiClient.js';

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
