import type { UsageProviderAnalytics } from '@astra/shared';
import { SquaresFourIcon as SquaresFour } from '@phosphor-icons/react/dist/csr/SquaresFour';
import { ModelProviderBadge } from '../../modelProviderAppearance.js';
import type { UsageLanguage } from './usageFormat.js';

const sourceTints: Record<string, number> = {
  codex: 2,
  codebuddy: 1,
  mimocode: 5,
  claude: 5,
  claudecode: 5,
  doubao: 4,
  antigravity: 3,
  copilot: 7,
};

/** 顶部供应商切换器沿用 AgentDesk 的幽灵按钮轨道：全部 + 各供应商图标、名称与方案标签。 */
export function UsageProviderSwitcher(props: { providers: UsageProviderAnalytics[]; selectedProviderId: string; onSelect: (providerId: string) => void; language: UsageLanguage }) {
  const zh = props.language === 'zh-CN';
  return (
    <div className="astra-usage-provider-switcher" role="group" aria-label={zh ? '切换供应商' : 'Switch provider'}>
      <button type="button" className="astra-usage-provider-switch astra-usage-provider-switch-all" aria-pressed={props.selectedProviderId === 'all'} onClick={() => props.onSelect('all')}>
        <SquaresFour size={15} weight={props.selectedProviderId === 'all' ? 'fill' : 'regular'} aria-hidden="true" />
        <span>{zh ? '全部' : 'All'}</span>
      </button>
      {props.providers.length > 0 ? <span className="astra-usage-provider-switch-divider" aria-hidden="true" /> : null}
      {props.providers.map((entry, index) => {
        const provider = entry.provider;
        const plan = provider.planType?.trim();
        const selected = props.selectedProviderId === provider.providerId;
        const tint = sourceTints[provider.sourceId.toLowerCase()] ?? (index % 8) + 1;
        return (
          <button
            key={provider.providerId}
            type="button"
            className="astra-usage-provider-switch"
            data-tint={tint}
            aria-pressed={selected}
            title={`${provider.name}${plan ? ` · ${plan}` : ''}`}
            onClick={() => props.onSelect(provider.providerId)}
          >
            <ModelProviderBadge sourceId={provider.sourceId} sourceName={provider.name} />
            <span className="astra-usage-provider-switch-name">{provider.name}</span>
            {plan ? <span className="astra-usage-provider-switch-plan">{plan}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
