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
  const windows = provider.rateLimitWindows.filter((window) => Number.isFinite(window.remainingPercent)).sort((left, right) => (left.windowDurationMins ?? 0) - (right.windowDurationMins ?? 0));
  const primaryBucket = windows.filter((window) => window.limitId === provider.providerId || !window.limitId);
  const preferred = primaryBucket.length ? primaryBucket : windows;
  const center = preferred.find((window) => window.windowDurationMins === 7 * 1440) ?? preferred.find((window) => window.kind === 'secondary') ?? preferred.at(-1);
  const hasQuota = windows.length > 0 && center !== undefined;
  const emptyLabel = provider.officialState === 'signed_out' ? (zh ? '未登录' : 'Signed out') : provider.officialState === 'unsupported' ? (zh ? '不支持额度' : 'No quota source') : zh ? '暂无额度数据' : 'No quota data';
  const description = hasQuota ? windows.map((window) => `${ringWindowLabel(window.windowDurationMins, zh)} ${zh ? '剩余' : 'left'} ${formatPercent(window.remainingPercent / 100, props.language)}`).join('，') : emptyLabel;
  const badge = provider.planType ?? (provider.kind === 'api' ? 'API' : zh ? '订阅' : 'Subscription');
  /** 确保中心窗口至少有一条匹配的环；额外套餐窗口可在摘要列表逐一查看。 */
  const rings = [...new Set([...preferred.filter((window) => window.kind === 'primary').slice(0, 1), ...(center ? [center] : []), ...windows])].slice(0, 3);
  const Root = props.onSelect ? 'button' : 'div';
  return (
    <Root
      type={props.onSelect ? 'button' : undefined}
      className="astra-usage-quota-ring-card astra-usage-card-button"
      data-empty={hasQuota ? undefined : 'true'}
      title={`${provider.name} · ${description}${provider.stale ? (zh ? ' · 上次结果' : ' · Cached') : ''}`}
      aria-label={`${provider.name}，${description}${props.onSelect ? (zh ? '，点击查看该供应商' : ', click to view provider') : ''}`}
      onClick={props.onSelect}
      data-stale={provider.stale || undefined}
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
                const radius = 46 - index * 8;
                const remaining = Math.max(0, Math.min(100, window.remainingPercent));
                return (
                  <g key={`${window.limitId ?? 'limit'}-${window.kind}-${index}`}>
                    <circle cx="60" cy="60" r={radius} fill="none" stroke="var(--astra-usage-track)" strokeWidth={index === 0 ? 7 : 6} />
                    <circle
                      cx="60"
                      cy="60"
                      r={radius}
                      fill="none"
                      stroke={index === 0 ? 'var(--astra-product-accent)' : index === 1 ? 'var(--astra-usage-series-2)' : 'var(--astra-usage-series-4)'}
                      strokeWidth={index === 0 ? 6 : 5}
                      strokeLinecap="round"
                      pathLength={100}
                      strokeDasharray={`${remaining} ${100 - remaining}`}
                      opacity={remaining > 0 ? 1 : 0}
                      transform="rotate(-90 60 60)"
                    />
                  </g>
                );
              })}
            </svg>
            <span className="astra-usage-ring-center">
              <strong>{formatPercent(center.remainingPercent / 100, props.language)}</strong>
              <small>
                {ringWindowLabel(center.windowDurationMins, zh)} {zh ? '剩余' : 'left'}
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
    </Root>
  );
}
