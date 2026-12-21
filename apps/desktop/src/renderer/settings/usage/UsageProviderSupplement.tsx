import { isCodexSubscriptionUsage, type UsageProviderAnalytics, type UsageProviderSummary } from '@astra/shared';
import { TargetIcon as Target } from '@phosphor-icons/react/dist/csr/Target';
import { formatCostProfile, resolveCostProfile } from './usageChartModel.js';
import { formatReset, localDateKey, usageCostLabel, type UsageLanguage } from './usageFormat.js';

const milestoneLabels: Record<string, string[]> = {
  codex: ['Plus', 'Pro 100', 'Pro 200', 'Pro 500'],
  claude: ['Pro', 'Max', 'Ultra'],
  claudecode: ['Pro', 'Max', 'Ultra'],
  antigravity: ['AI Pro', 'Ultra 5x', 'Ultra 20x'],
};

/** 最新 AgentDesk 首页的羊毛进度 / 本月 API 估算卡。 */
export function UsageWoolProgressCard(props: { analytics: UsageProviderAnalytics; language: UsageLanguage }) {
  const { analytics, language } = props;
  const zh = language === 'zh-CN';
  const provider = analytics.provider;
  const isApi = provider.kind === 'api';
  const isSubscription = isCodexSubscriptionUsage(provider) || provider.kind === 'subscription';
  const history = analytics.local.history ?? { days: analytics.local.daily, byModel: [] };
  const costProfile = resolveCostProfile(history.days);
  const today = new Date();
  const monthStart = localDateKey(new Date(today.getFullYear(), today.getMonth(), 1));
  const monthDays = history.days.filter((day) => day.date >= monthStart);
  const monthCost = costProfile.available ? monthDays.reduce((sum, day) => sum + costProfile.value(day), 0) : null;
  const source = provider.sourceId.toLowerCase();
  const amounts = source === 'codex' ? [20, 100, 200, 500] : [20, 100, 200];
  const labels = milestoneLabels[source] ?? ['Plus', 'Pro', 'Max'];
  const maxAmount = amounts[amounts.length - 1] ?? 200;
  const title = isApi ? (zh ? '本月 API 估算' : 'Monthly API estimate') : zh ? '羊毛进度' : 'Value progress';
  const progress = monthCost !== null ? Math.max(0, Math.min(1, monthCost / maxAmount)) : 0;
  const nextMilestone = amounts.find((amount) => (monthCost ?? 0) < amount) ?? amounts[amounts.length - 1];
  return (
    <section className="astra-usage-card astra-usage-wool-card" aria-label={title}>
      <header className="astra-usage-card-header">
        <span className="astra-usage-card-title">
          <Target size={18} weight="regular" aria-hidden="true" />
          <strong>{title}</strong>
        </span>
        <span className="astra-usage-wool-value" title={zh ? '按本机记录的 API 等效价值估算，不代表实际账单或订阅扣费。' : 'API-equivalent value estimated from local records, not an actual bill or subscription charge.'}>
          {monthCost === null ? (zh ? '费用不可用' : 'Cost unavailable') : `${formatCostProfile(costProfile, monthCost, language)}`}
          {isSubscription ? <small> / {formatCostProfile(costProfile, maxAmount, language)}</small> : null}
        </span>
      </header>
      {isSubscription && !isApi ? (
        <>
          <div
            className="astra-usage-wool-scale"
            role="img"
            aria-label={zh ? `本月累计 ${monthCost === null ? '不可用' : formatCostProfile(costProfile, monthCost, language)}` : `Month-to-date ${monthCost === null ? 'unavailable' : formatCostProfile(costProfile, monthCost, language)}`}
          >
            <span className="astra-usage-wool-track">
              <i style={{ inlineSize: `${progress * 100}%` }} />
            </span>
            {amounts.map((amount, index) => (
              <span key={amount} className="astra-usage-wool-marker" style={{ insetInlineStart: `${(amount / maxAmount) * 100}%` }}>
                <i />
                <small>{labels[index] ?? `$${amount}`}</small>
              </span>
            ))}
          </div>
          <p className="astra-usage-wool-foot">
            {monthCost === null
              ? zh
                ? '缺少完整同币种价格，暂无法计算本月进度。'
                : 'Complete same-currency pricing is missing; value progress is unavailable.'
              : zh
                ? `本月累计 ${formatCostProfile(costProfile, monthCost, language)} · 距 ${labels[amounts.indexOf(nextMilestone)] ?? ''} 还差 ${formatCostProfile(costProfile, Math.max(0, nextMilestone - monthCost), language)}`
                : `Month-to-date ${formatCostProfile(costProfile, monthCost, language)} · ${formatCostProfile(costProfile, Math.max(0, nextMilestone - monthCost), language)} to ${labels[amounts.indexOf(nextMilestone)] ?? ''}`}
          </p>
        </>
      ) : (
        <p className="astra-usage-wool-foot">
          {zh
            ? `${usageCostLabel(provider, language)}按本机记录与公开单价估算，仅代表自然月累计，非实际账单。`
            : `${usageCostLabel(provider, language)} estimated from local records and public rates for the calendar month, not an actual bill.`}
        </p>
      )}
    </section>
  );
}

/** 单个供应商配额环下方的 7d 重置摘要卡。 */
export function UsageQuotaResetSummary(props: { provider: UsageProviderSummary; language: UsageLanguage }) {
  const { provider, language } = props;
  const zh = language === 'zh-CN';
  const windows = (provider.rateLimitWindows ?? []).slice().sort((left, right) => (left.windowDurationMins ?? 0) - (right.windowDurationMins ?? 0));
  const resetWindow = windows.find((window) => window.kind === 'secondary') ?? windows[windows.length - 1];
  const reset = resetWindow?.resetsAt ? formatReset(resetWindow.resetsAt, language).replace(zh ? /^重置于\s*/u : /^Resets\s*/u, '') : '—';
  const plan = provider.planType ?? (provider.kind === 'api' ? 'API' : zh ? '订阅账户' : 'Subscription');
  const minutes = resetWindow?.windowDurationMins ?? null;
  const windowName = minutes === null ? '' : minutes % 1440 === 0 ? `${minutes / 1440} 天` : minutes % 60 === 0 ? `${minutes / 60} 小时` : `${minutes} 分钟`;
  return (
    <section className="astra-usage-card astra-usage-quota-reset-summary" aria-label={zh ? '额度摘要' : 'Quota summary'}>
      <div>
        <small>{resetWindow ? `${windowName} ${zh ? '重置' : 'reset'}`.trim() : zh ? '重置时间' : 'Reset'}</small>
        <strong>{reset}</strong>
      </div>
      <div>
        <small>{zh ? '当前方案' : 'Plan'}</small>
        <strong>{plan}</strong>
      </div>
    </section>
  );
}
