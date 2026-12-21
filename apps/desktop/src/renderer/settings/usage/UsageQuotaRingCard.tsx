import type { UsageProviderSummary } from '@astra/shared';
import { ModelProviderBadge } from '../../modelProviderAppearance.js';
import { formatPercent, type UsageLanguage } from './usageFormat.js';

function ringWindowLabel(minutes: number | null, zh: boolean): string {
  if (minutes === null) return zh ? '额度' : 'Quota';
  if (minutes >= 28 * 24 * 60) return zh ? '月' : 'mo';
  if (minutes % (24 * 60) === 0) return `${minutes / (24 * 60)}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

/** AgentDesk 的 Runtime 配额环卡；无额度时保留占位和供应商身份，仍可点击下钻。 */
export function ProviderQuotaRingCard(props: { provider: UsageProviderSummary; language: UsageLanguage; onSelect?: () => void }) {
  const zh = props.language === 'zh-CN';
  const provider = props.provider;
  const windows = (provider.rateLimitWindows ?? []).slice().sort((left, right) => (left.windowDurationMins ?? 0) - (right.windowDurationMins ?? 0));
  const center = windows.find((window) => window.kind === 'secondary') ?? windows[windows.length - 1] ?? windows[0];
  const hasQuota = windows.length > 0 && center !== undefined;
  const emptyLabel = provider.officialState === 'signed_out' ? (zh ? '未登录' : 'Signed out') : provider.officialState === 'unsupported' ? (zh ? '不支持额度' : 'No quota source') : zh ? '暂无额度数据' : 'No quota data';
  const description = hasQuota
    ? windows
        .slice(0, 2)
        .map((window) => `${ringWindowLabel(window.windowDurationMins, zh)} ${zh ? '剩余' : 'left'} ${formatPercent(window.remainingPercent / 100, props.language)}`)
        .join('，')
    : emptyLabel;
  const badge = provider.planType ?? (provider.kind === 'api' ? 'API' : zh ? '订阅' : 'Subscription');
  const rings = windows.slice(0, 2);
  return (
    <button
      type="button"
      className="astra-usage-quota-ring-card astra-usage-card-button"
      data-empty={hasQuota ? undefined : 'true'}
      title={`${provider.name} · ${description}`}
      aria-label={`${provider.name}，${description}${props.onSelect ? (zh ? '，点击查看该供应商' : ', click to view provider') : ''}`}
      onClick={props.onSelect}
      tabIndex={props.onSelect ? undefined : -1}
    >
      <span className="astra-usage-ring-provider">
        <ModelProviderBadge sourceId={provider.sourceId} sourceName={provider.name} />
        <strong>{provider.name}</strong>
        {badge ? <small>{badge}</small> : null}
      </span>
      <span className="astra-usage-ring-visual" aria-hidden="true">
        {hasQuota ? (
          <>
            <svg viewBox="0 0 120 120">
              {rings.map((window, index) => {
                const radius = index === 0 ? 46 : 36;
                const remaining = Math.max(0, Math.min(100, window.remainingPercent));
                return (
                  <g key={`${window.limitId ?? 'limit'}-${window.kind}-${index}`}>
                    <circle cx="60" cy="60" r={radius} fill="none" stroke="var(--astra-usage-track)" strokeWidth={index === 0 ? 7 : 6} />
                    <circle
                      cx="60"
                      cy="60"
                      r={radius}
                      fill="none"
                      stroke={index === 0 ? 'var(--astra-product-accent)' : 'var(--astra-brand-highlight, var(--astra-product-accent))'}
                      strokeWidth={index === 0 ? 7 : 6}
                      strokeLinecap="round"
                      pathLength={100}
                      strokeDasharray={`${remaining} ${100 - remaining}`}
                      transform="rotate(-90 60 60)"
                    />
                  </g>
                );
              })}
            </svg>
            <span className="astra-usage-ring-center">
              <strong>{formatPercent(center.remainingPercent / 100, props.language)}</strong>
              <small>
                {rings.length > 1
                  ? rings.map((window) => `${ringWindowLabel(window.windowDurationMins, zh)} ${Math.round(window.remainingPercent)}%`).join(' · ')
                  : `${ringWindowLabel(center.windowDurationMins, zh)} ${zh ? '剩余' : 'left'}`}
              </small>
            </span>
          </>
        ) : (
          <span className="astra-usage-quota-placeholder">
            <i>%</i>
            <small>{emptyLabel}</small>
          </span>
        )}
      </span>
    </button>
  );
}
