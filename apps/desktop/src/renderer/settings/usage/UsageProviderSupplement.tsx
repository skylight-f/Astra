import { formatCodexCredits, hasPositiveCodexCredits, type CodexLocalUsageDay, type UsageProviderAnalytics, type UsageProviderSummary } from '@astra/shared';
import { TargetIcon as Target } from '@phosphor-icons/react/dist/csr/Target';
import { addLocalDays, formatPercent, formatReset, formatTokens, formatWindow, localDateKey, usageTokenSplit, type UsageLanguage } from './usageFormat.js';

const milestones: Record<string, Array<{ name: string; amount: number }>> = {
  codex: [
    { name: 'Plus', amount: 20 },
    { name: 'Pro 100', amount: 100 },
    { name: 'Pro 200', amount: 200 },
    { name: 'Pro 500', amount: 500 },
  ],
  claudecode: [
    { name: 'Pro', amount: 20 },
    { name: 'Max', amount: 100 },
    { name: 'Ultra', amount: 200 },
  ],
  antigravity: [
    { name: 'AI Pro', amount: 20 },
    { name: 'Ultra 5×', amount: 100 },
    { name: 'Ultra 20×', amount: 200 },
  ],
};

function estimatedDayCosts(day: CodexLocalUsageDay) {
  return (day.costs?.length ? day.costs : day.apiEquivalentUsd === null ? [] : [{ currency: 'USD', amount: day.apiEquivalentUsd }]).filter((cost) => typeof cost.currency === 'string' && Number.isFinite(cost.amount) && cost.amount >= 0);
}

function estimatePeriod(days: readonly CodexLocalUsageDay[], incomplete: boolean) {
  const costs = new Map<string, number>();
  let used = false;
  let backfilled = false;
  for (const day of days) {
    const amounts = estimatedDayCosts(day);
    if (day.turnCount === 0 && day.totalTokens === 0 && !amounts.length) continue;
    used = true;
    incomplete ||= !amounts.length || (day.priceCoverage !== null && day.priceCoverage < 1);
    backfilled ||= Boolean(day.hasBackfilledPricing);
    for (const { currency, amount } of amounts) costs.set(currency, (costs.get(currency) ?? 0) + amount);
  }
  return { costs, incomplete, used, backfilled };
}

const steppedCaps = [10_000, 30_000, 100_000, 300_000, 1_000_000];

function scaleCap(amount: number) {
  if (amount <= 10_000) return 10_000;
  const headroom = amount * 1.15;
  return steppedCaps.find((cap) => cap >= headroom) ?? Math.ceil(headroom / 1_000_000) * 1_000_000;
}

function money(currency: string, amount: number, language: UsageLanguage) {
  return `${currency} ${amount > 0 && amount < 0.0001 ? '<0.0001' : new Intl.NumberFormat(language, { maximumFractionDigits: amount > 0 && amount < 0.01 ? 4 : 2 }).format(amount)}`;
}

/** 按本机自然月累计。只有可比较的同币种且计价完整数据才用于预测或订阅标尺。 */
export function UsageWoolProgressCard(props: { analytics: UsageProviderAnalytics; language: UsageLanguage; referenceDate: string }) {
  const { analytics, language } = props;
  const zh = language === 'zh-CN';
  const provider = analytics.provider;
  const observed = new Date(props.referenceDate);
  const today = Number.isNaN(observed.getTime()) ? new Date() : observed;
  const todayKey = localDateKey(today);
  const monthStart = localDateKey(new Date(today.getFullYear(), today.getMonth(), 1));
  const rollingStart = localDateKey(addLocalDays(today, -29));
  const history = analytics.local.history?.days ?? analytics.local.daily;
  const missingDates = analytics.local.incompleteDates ?? provider.incompleteLocalDates ?? [];
  const monthDays = history.filter((day) => day.date >= monthStart && day.date <= todayKey);
  const month = estimatePeriod(
    monthDays,
    missingDates.some((day) => day >= monthStart && day <= todayKey),
  );
  const monthlyCosts = [...month.costs];
  const oneCost = monthlyCosts.length === 1 ? monthlyCosts[0] : undefined;
  const monthLength = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
  const collectionStartedAt = analytics.local.collectionStartedAt ?? provider.collectionStartedAt;
  const began = collectionStartedAt ? new Date(collectionStartedAt) : null;
  const collectionDay = began && !Number.isNaN(began.getTime()) ? localDateKey(began) : null;
  const apiAccount = provider.kind === 'api' || /^(?:apikey|api_key|amazonbedrock|gcp)$/i.test(analytics.official?.accountType ?? '') || /usage[_-]based/i.test(analytics.official?.planType ?? provider.planType ?? '');
  const source = provider.sourceId === 'claude' ? 'claudecode' : provider.sourceId;
  const benchmark = !apiAccount && provider.planType ? (milestones[source] ?? []) : [];
  const comparable = !month.incomplete && oneCost && oneCost[0] === 'USD' && benchmark.length > 0;
  const cap = comparable ? scaleCap(oneCost[1]) : 10_000;
  const fraction = (value: number) => (Math.log1p(Math.min(cap, Math.max(0, value)) / 40) / Math.log1p(cap / 40)) * 100;
  const title = comparable ? (zh ? '订阅价值进度' : 'Subscription value') : apiAccount ? (zh ? '本月 API 估算' : 'Monthly API estimate') : zh ? '本月用量估值' : 'Monthly local estimate';
  const totalText = monthlyCosts.length
    ? `${month.incomplete ? '≥ ' : month.backfilled ? '≈ ' : ''}${monthlyCosts.map(([currency, amount]) => money(currency, amount, language)).join(' + ')}`
    : month.incomplete || month.used
      ? zh
        ? '价格未覆盖'
        : 'Pricing incomplete'
      : zh
        ? '暂无计费用量'
        : 'No billable usage';
  let projection: { label: string; amount: string } | undefined;
  if (oneCost && oneCost[1] > 0 && !month.incomplete) {
    const [currency, amount] = oneCost;
    if (today.getDate() > 2 && collectionDay && collectionDay <= monthStart) {
      projection = { label: zh ? '预计月末 · 本月日均' : 'Month-end · MTD pace', amount: money(currency, (amount / today.getDate()) * monthLength, language) };
    } else if (today.getDate() <= 2 && collectionDay && collectionDay <= rollingStart) {
      const rolling = estimatePeriod(
        history.filter((day) => day.date >= rollingStart && day.date <= todayKey),
        missingDates.some((day) => day >= rollingStart && day <= todayKey),
      );
      const rollingValue = rolling.costs.get(currency);
      if (!rolling.incomplete && rolling.costs.size === 1 && rollingValue !== undefined) {
        projection = { label: zh ? '预计月末 · 近 30 日节奏' : 'Month-end · 30-day pace', amount: money(currency, (rollingValue / 30) * monthLength, language) };
      }
    }
  }
  const coverageText = month.incomplete
    ? zh
      ? '含未计价或缺报记录，只显示已取得的估算。'
      : 'Some usage or pricing is missing; the estimate covers known records only.'
    : month.backfilled
      ? zh
        ? '含历史补价，不代表实际账单。'
        : 'Includes historically backfilled prices; not an actual bill.'
      : zh
        ? '仅按本机自然月记录估算，不是实际账单。'
        : 'Astra-local calendar month estimate, not an actual bill.';
  const monthlyTokens = monthDays.reduce(
    (sum, day) => ({
      inputTokens: sum.inputTokens + day.inputTokens,
      cachedInputTokens: sum.cachedInputTokens + day.cachedInputTokens,
      cacheWriteInputTokens: sum.cacheWriteInputTokens + day.cacheWriteInputTokens,
      outputTokens: sum.outputTokens + day.outputTokens,
    }),
    { inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0 },
  );
  const split = usageTokenSplit(monthlyTokens);
  const breakdown = zh
    ? `本月 Token：未缓存 ${formatTokens(split.uncached, language)} · 缓存读 ${formatTokens(split.cached, language)} · 缓存写 ${formatTokens(monthlyTokens.cacheWriteInputTokens, language)} · 输出 ${formatTokens(split.output, language)}`
    : `Month tokens: uncached ${formatTokens(split.uncached, language)} · cache read ${formatTokens(split.cached, language)} · cache write ${formatTokens(monthlyTokens.cacheWriteInputTokens, language)} · output ${formatTokens(split.output, language)}`;
  return (
    <section className="astra-usage-card astra-usage-wool-card" aria-label={title}>
      <header className="astra-usage-card-header">
        <span className="astra-usage-card-title">
          <Target size={16} weight="regular" aria-hidden="true" />
          <strong>{title}</strong>
        </span>
        <span className="astra-usage-wool-value" title={`${coverageText}\n${breakdown}`}>
          {totalText}
        </span>
      </header>
      {comparable ? (
        <>
          <div className="astra-usage-wool-scale" aria-hidden="true">
            <span className="astra-usage-wool-track">
              <i style={{ inlineSize: `${fraction(oneCost[1])}%` }} />
            </span>
            {benchmark.map(({ name, amount }) => (
              <span className="astra-usage-wool-marker" key={name} data-reached={oneCost[1] >= amount} style={{ insetInlineStart: `${fraction(amount)}%` }}>
                <i />
              </span>
            ))}
          </div>
          <div className="astra-usage-wool-legend" aria-label={zh ? '订阅参考标尺' : 'Subscription reference scale'}>
            {benchmark.map(({ name, amount }) => (
              <span key={name} data-reached={oneCost[1] >= amount}>
                {name} <small>${amount}</small>
              </span>
            ))}
            <small title={zh ? '对数标尺，仅作参考' : 'Logarithmic reference scale'}>
              {zh ? '标尺上限' : 'Scale cap'} {money('USD', cap, language)}
            </small>
          </div>
        </>
      ) : null}
      <div className="astra-usage-wool-footer">
        <p className="astra-usage-wool-foot">{coverageText}</p>
        {projection ? (
          <span className="astra-usage-wool-projection" title={zh ? '按目前节奏推算，仅供参考。' : 'Projected at the observed pace; informational only.'}>
            <small>{projection.label}</small>
            <strong>{projection.amount}</strong>
          </span>
        ) : null}
      </div>
    </section>
  );
}

/** 重置时间、订阅与余额是不同数据；官方未返回重置次数时，不用其他值替代。 */
export function UsageQuotaResetSummary(props: { provider: UsageProviderSummary; language: UsageLanguage }) {
  const { provider, language } = props;
  const zh = language === 'zh-CN';
  const windows = provider.rateLimitWindows.filter((window) => Number.isFinite(window.remainingPercent));
  const resetWindow = windows.find((window) => window.windowDurationMins === 7 * 1440 && window.resetsAt) ?? windows.find((window) => window.resetsAt);
  const resetLabel = resetWindow?.windowDurationMins ? formatWindow(resetWindow.windowDurationMins, language) : '';
  const findReset = (resetsAt: number | null) => (resetsAt ? formatReset(resetsAt, language).replace(zh ? /^重置于\s*/u : /^Resets\s*/u, '') : '—');
  const hasOfficialCredits = provider.officialState === 'available' && (provider.officialCreditsUnlimited || hasPositiveCodexCredits(provider.officialCreditBalance));
  const plan = provider.planType ?? (provider.kind === 'api' ? 'API' : zh ? '订阅账户' : 'Subscription');
  const kilo = provider.kiloAccount;
  const showKiloBalance = kilo?.balanceUsd !== null && kilo?.balanceUsd !== undefined;
  const pass = kilo?.pass;
  const nextBill = pass?.nextBillingAt ? new Date(pass.nextBillingAt) : null;
  const nextBillLabel = nextBill && !Number.isNaN(nextBill.getTime()) ? new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric' }).format(nextBill) : null;
  return (
    <section className="astra-usage-card astra-usage-quota-reset-summary" aria-label={zh ? '官方额度摘要' : 'Official quota summary'}>
      {resetWindow ? (
        <div>
          <small>
            {resetLabel} {zh ? '重置' : 'reset'}
          </small>
          <strong title={findReset(resetWindow.resetsAt)}>{findReset(resetWindow.resetsAt)}</strong>
        </div>
      ) : null}
      <div>
        <small>{zh ? '当前方案' : 'Plan'}</small>
        <strong title={plan}>{plan}</strong>
      </div>
      {hasOfficialCredits ? (
        <div>
          <small>{zh ? '官方点数' : 'Official credits'}</small>
          <strong>{provider.officialCreditsUnlimited ? (zh ? '无限' : 'Unlimited') : formatCodexCredits(provider.officialCreditBalance, language)}</strong>
        </div>
      ) : null}
      {showKiloBalance ? (
        <div>
          <small>{zh ? '可用余额' : 'Balance'}</small>
          <strong>{money('USD', kilo.balanceUsd!, language)}</strong>
        </div>
      ) : null}
      {windows.length || pass ? (
        <details className="astra-usage-quota-details">
          <summary>{zh ? '全部额度窗口' : 'All quota windows'}</summary>
          {windows.length ? (
            <ul>
              {windows.map((window, index) => {
                const label =
                  [window.limitName ?? (window.limitId && window.limitId !== provider.providerId ? window.limitId : null), window.windowDurationMins ? formatWindow(window.windowDurationMins, language) : null].filter(Boolean).join(' · ') ||
                  (zh ? '官方额度' : 'Official quota');
                return (
                  <li key={`${window.limitId ?? ''}-${window.kind}-${index}`}>
                    <span>{label}</span>
                    <strong>{formatPercent(window.remainingPercent / 100, language)}</strong>
                    <small>{findReset(window.resetsAt)}</small>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {pass ? (
            <p className="astra-usage-wool-foot">
              {zh ? 'Pass 本周期' : 'Pass this cycle'} {money('USD', pass.currentPeriodUsageUsd, language)} / {money('USD', pass.currentPeriodBaseCreditsUsd + pass.currentPeriodBonusCreditsUsd, language)}
              {nextBillLabel ? ` · ${nextBillLabel}` : ''}
            </p>
          ) : null}
        </details>
      ) : null}
    </section>
  );
}
