import { formatCodexCredits, hasPositiveCodexCredits, type CodexOfficialUsageSnapshot } from '@astra/shared';
import { GaugeIcon as Gauge } from '@phosphor-icons/react/dist/csr/Gauge';
import { buildUsageHeatmap } from './usageChartModel.js';
import { formatPercent, formatReset, formatWindow, type UsageLanguage } from './usageFormat.js';
import { UsageHeatmapCard } from './UsageTrendPanel.js';

/** Codex 官方账户额度与官方每日统计，保留旧版内容并使用 AgentDesk 卡片样式。 */
export function UsageOfficialOverview(props: { snapshot: CodexOfficialUsageSnapshot; language: UsageLanguage }) {
  const { snapshot, language } = props;
  const zh = language === 'zh-CN';
  if (snapshot.state === 'signed_out') return <p className="astra-usage-state">{zh ? '尚未登录 Codex ChatGPT 账户。' : 'No Codex ChatGPT account is signed in.'}</p>;
  if (snapshot.state === 'unsupported')
    return <p className="astra-usage-state">{zh ? '当前登录方式不提供 ChatGPT 官方账户统计；本地 Astra 明细仍可用。' : 'This sign-in method does not provide official ChatGPT account analytics. Astra-local detail remains available.'}</p>;
  if (snapshot.state === 'unavailable' && !snapshot.fetchedAt) {
    return <p className="astra-usage-state">{zh ? '官方账户统计暂不可用。' : 'Official account analytics are unavailable.'}</p>;
  }
  const heatmap = buildUsageHeatmap(
    (snapshot.dailyUsageBuckets ?? []).map((bucket) => ({ date: bucket.startDate, totalTokens: bucket.tokens })),
    [],
    new Date(),
    language,
  );
  return (
    <div className="astra-usage-official-content">
      {snapshot.stale ? <p className="astra-usage-state">{zh ? '本次刷新未完成，当前显示上次成功读取的数据。' : 'Refresh did not complete. Showing the last successful snapshot.'}</p> : null}
      <div className="astra-usage-official-grid">
        <section className="astra-usage-card astra-usage-quota-panel" aria-label={zh ? '官方额度剩余' : 'Official quota remaining'}>
          <header className="astra-usage-card-header">
            <span className="astra-usage-card-title">
              <Gauge size={18} weight="regular" aria-hidden="true" />
              <strong>{zh ? '额度剩余' : 'Quota remaining'}</strong>
            </span>
            <span className="astra-usage-info-chip">{snapshot.planType ?? (zh ? '官方' : 'Official')}</span>
          </header>
          {snapshot.rateLimitWindows.length > 0 ? (
            <div className="astra-usage-limit-list">
              {snapshot.rateLimitWindows.map((window, index) => (
                <div key={`${window.limitId ?? 'limit'}-${window.kind}-${index}`}>
                  <div className="astra-usage-limit-heading">
                    <strong>
                      {window.limitName ?? window.limitId ?? 'Codex'} · {formatWindow(window.windowDurationMins, language)}
                    </strong>
                    <b>{formatPercent(window.remainingPercent / 100, language)}</b>
                  </div>
                  <progress aria-label={`${window.limitName ?? 'Codex'} · ${formatWindow(window.windowDurationMins, language)}`} value={Math.max(0, Math.min(100, window.remainingPercent))} max={100} />
                  <small>{window.resetsAt ? formatReset(window.resetsAt, language) : null}</small>
                </div>
              ))}
            </div>
          ) : (
            <p className="astra-usage-note">{zh ? '官方暂未提供额度。' : 'Account limits are not available.'}</p>
          )}
          {snapshot.state === 'available' && !snapshot.creditsUnlimited && hasPositiveCodexCredits(snapshot.creditBalance) ? (
            <p className="astra-usage-note">
              {zh ? '剩余点数' : 'Remaining credits'} <strong>{formatCodexCredits(snapshot.creditBalance, language)}</strong>
            </p>
          ) : null}
        </section>
        {snapshot.dailyUsageBuckets?.length ? (
          <UsageHeatmapCard
            model={heatmap}
            days={new Map()}
            incompleteDates={[]}
            language={language}
            title={zh ? '全部 Codex 客户端' : 'All Codex clients'}
            sourceLabel={zh ? '官方统计' : 'Official'}
            sourceTitle={zh ? '全部 Codex 客户端的官方账户数据，不与 Astra 本地明细相加。' : 'Official account data across all Codex clients. It is never added to Astra-local usage.'}
            official
          />
        ) : (
          <p className="astra-usage-state">{zh ? '官方暂未提供每日统计。' : 'Daily account statistics are not available.'}</p>
        )}
      </div>
    </div>
  );
}
