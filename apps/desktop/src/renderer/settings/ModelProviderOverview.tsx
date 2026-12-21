import { ChartBarIcon as ChartBar } from '@phosphor-icons/react/dist/csr/ChartBar';
import { CubeIcon as Cube } from '@phosphor-icons/react/dist/csr/Cube';
import { PlugsConnectedIcon as PlugsConnected } from '@phosphor-icons/react/dist/csr/PlugsConnected';
import { SlidersHorizontalIcon as SlidersHorizontal } from '@phosphor-icons/react/dist/csr/SlidersHorizontal';
import { WarningCircleIcon as WarningCircle } from '@phosphor-icons/react/dist/csr/WarningCircle';
import type { ModelProviderSummaryId, ModelProviderSummaries } from './modelProviderSummary.js';

const subscriptionOrder: ModelProviderSummaryId[] = ['codex', 'copilot', 'antigravity', 'codebuddy', 'doubao'];

/** 页面顶部概览沿用用量看板的紧凑指标卡；全部数值来自各供应商当前状态。 */
export function ModelProviderOverviewCards({ summaries, zh }: { summaries: ModelProviderSummaries; zh: boolean }) {
  const subscriptions = subscriptionOrder.filter((id) => summaries[id]).map((id) => ({ id, ...summaries[id]! }));
  const connectedSubscriptions = subscriptions.filter((item) => item.connected);
  const pendingSubscriptions = subscriptions.filter((item) => !item.connected && item.pending);
  const subscriptionModels = connectedSubscriptions.reduce((sum, item) => sum + item.models, 0);
  const custom = summaries.custom;
  const customConnected = custom?.connected ? custom.models : 0;
  const totalModels = subscriptionModels + customConnected;
  const hasSummary = subscriptions.length > 0 || Boolean(custom);
  const issues = (Object.entries(summaries) as Array<[ModelProviderSummaryId, NonNullable<(typeof summaries)[ModelProviderSummaryId]>]>).map(([, item]) => item.attention).filter((item): item is string => Boolean(item));
  const providerNames: Record<ModelProviderSummaryId, string> = {
    codex: 'Codex',
    copilot: 'GitHub Copilot',
    antigravity: 'Google Antigravity',
    codebuddy: 'WorkBuddy / CodeBuddy',
    doubao: zh ? '豆包' : 'Doubao',
    custom: zh ? '自定义供应商' : 'Custom providers',
  };
  const connectedNames = connectedSubscriptions.length
    ? connectedSubscriptions.map((item) => providerNames[item.id]).join('、')
    : pendingSubscriptions.length
      ? zh
        ? '正在读取账号状态…'
        : 'Reading account status…'
      : zh
        ? '尚未连接订阅账号'
        : 'No subscription accounts connected';
  const customCount = custom?.connections ?? 0;
  const customConfigured = custom?.configured ?? 0;
  const customRatio = customCount > 0 ? customConfigured / customCount : 0;
  const attentionCount = issues.length;
  const displayedIssues = issues.slice(0, 2).join(zh ? '；' : '; ');
  const issueDetail = attentionCount > 2 ? `${displayedIssues}${zh ? ` 等 ${attentionCount} 项` : ` +${attentionCount - 2} more`}` : displayedIssues || (zh ? '全部连接正常' : 'All connections healthy');
  return (
    <section className="model-provider-overview" aria-label={zh ? '模型供应商概览' : 'Model provider overview'}>
      <article className="model-provider-overview-card" data-tone={connectedSubscriptions.length === subscriptionOrder.length ? 'good' : undefined}>
        <header>
          <span className="model-provider-overview-title">
            <span className="model-provider-overview-icon">
              <PlugsConnected size={14} weight="fill" aria-hidden="true" />
            </span>
            <strong>{zh ? '订阅账号' : 'Subscriptions'}</strong>
          </span>
          <span className="model-provider-overview-meta">
            {connectedSubscriptions.length}/{subscriptionOrder.length}
          </span>
        </header>
        <div className="model-provider-overview-value">
          <strong>{hasSummary ? `${connectedSubscriptions.length} / ${subscriptionOrder.length}` : '—'}</strong>
        </div>
        <div className="model-provider-overview-track is-segments" aria-hidden="true">
          {subscriptionOrder.map((id) => (
            <i key={id} data-provider={id} data-connected={summaries[id]?.connected ? 'true' : 'false'} title={providerNames[id]} />
          ))}
        </div>
        <p>{connectedNames}</p>
      </article>
      <article className="model-provider-overview-card">
        <header>
          <span className="model-provider-overview-title">
            <span className="model-provider-overview-icon">
              <Cube size={14} weight="fill" aria-hidden="true" />
            </span>
            <strong>{zh ? '可用模型' : 'Available models'}</strong>
          </span>
          <span className="model-provider-overview-meta">{zh ? '已连接' : 'Connected'}</span>
        </header>
        <div className="model-provider-overview-value">
          <strong>{hasSummary ? totalModels : '—'}</strong>
        </div>
        <p>{zh ? `${subscriptionModels} 个订阅模型 · ${customConnected} 个自定义模型` : `${subscriptionModels} subscription · ${customConnected} custom`}</p>
      </article>
      <article className="model-provider-overview-card">
        <header>
          <span className="model-provider-overview-title">
            <span className="model-provider-overview-icon">
              <SlidersHorizontal size={14} weight="fill" aria-hidden="true" />
            </span>
            <strong>{zh ? '自定义供应商' : 'Custom providers'}</strong>
          </span>
          <span className="model-provider-overview-meta">{zh ? '连接' : 'Connections'}</span>
        </header>
        <div className="model-provider-overview-value">
          <strong>{custom ? customCount : '—'}</strong>
        </div>
        <div className="model-provider-overview-track" aria-hidden="true">
          <i style={{ width: `${Math.round(customRatio * 100)}%` }} />
        </div>
        <p>{zh ? `${customConfigured} / ${customCount} 个已保存密钥 · ${customConnected} 个模型` : `${customConfigured} / ${customCount} keys saved · ${customConnected} models`}</p>
      </article>
      <article className="model-provider-overview-card" data-tone={attentionCount > 0 ? 'warn' : 'good'}>
        <header>
          <span className="model-provider-overview-title">
            <span className="model-provider-overview-icon">{attentionCount > 0 ? <WarningCircle size={14} weight="fill" aria-hidden="true" /> : <ChartBar size={14} weight="fill" aria-hidden="true" />}</span>
            <strong>{zh ? '待处理' : 'Needs attention'}</strong>
          </span>
          <span className="model-provider-overview-meta">{attentionCount > 0 ? (zh ? '待处理' : 'Action') : zh ? '正常' : 'OK'}</span>
        </header>
        <div className="model-provider-overview-value">
          <strong>{hasSummary ? attentionCount : '—'}</strong>
        </div>
        <p>{hasSummary ? issueDetail : zh ? '正在读取供应商状态…' : 'Reading provider status…'}</p>
      </article>
    </section>
  );
}
