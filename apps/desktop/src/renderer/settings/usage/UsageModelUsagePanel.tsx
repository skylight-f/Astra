import { useMemo, useState } from 'react';
import type { CodexLocalUsageGroup, UsageProviderHistory } from '@astra/shared';
import { CpuIcon as Cpu } from '@phosphor-icons/react/dist/csr/Cpu';
import { MagnifyingGlassIcon as MagnifyingGlass } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import { XIcon as X } from '@phosphor-icons/react/dist/csr/X';
import { assignModelColorSlots } from './usageChartModel.js';
import { addLocalDays, formatOutputRate, formatPercent, formatTokens, formatUsageCost, localDateKey, sumUsageDays, usageTokenSplit, type UsageLanguage } from './usageFormat.js';

type ModelPeriod = 'today' | '7d' | '30d' | 'all';

const periodOrder: ModelPeriod[] = ['today', '7d', '30d', 'all'];

/** 模型用量表沿用 AgentDesk：周期切换、搜索、相对用量条和完整 Token/费用列。 */
export function UsageModelUsagePanel(props: { history?: UsageProviderHistory; lifetimeGroups?: CodexLocalUsageGroup[]; providerName?: string; language: UsageLanguage }) {
  const { language } = props;
  const zh = language === 'zh-CN';
  const [period, setPeriod] = useState<ModelPeriod>('today');
  const [query, setQuery] = useState('');
  const today = new Date();
  const todayKey = localDateKey(today);
  const periodStart = period === 'today' ? todayKey : period === '7d' ? localDateKey(addLocalDays(today, -6)) : period === '30d' ? localDateKey(addLocalDays(today, -29)) : null;
  const periodLabel = (option: ModelPeriod) => (option === 'today' ? (zh ? '今日' : 'Today') : option === '7d' ? (zh ? '7天' : '7d') : option === '30d' ? (zh ? '30天' : '30d') : zh ? '累计' : 'All');

  const rows = useMemo(() => {
    const speedByLabel = new Map((props.lifetimeGroups ?? []).map((group) => [group.label, group.outputTokensPerSecond]));
    const sourceGroups =
      period === 'all' && props.lifetimeGroups?.length
        ? props.lifetimeGroups
        : (props.history?.byModel ?? []).flatMap<CodexLocalUsageGroup>((model) => {
            const days = model.days.filter((day) => (period === 'today' ? day.date === todayKey : periodStart ? day.date >= periodStart : true));
            if (days.length === 0) return [];
            const totals = sumUsageDays(days);
            if (totals.totalTokens <= 0 && totals.turnCount <= 0) return [];
            return [{ id: model.id, label: model.label || model.id || (zh ? '未记录模型' : 'Unrecorded model'), deleted: false, ...totals }];
          });
    const normalized = sourceGroups.map((row) => ({
      ...row,
      outputTokensPerSecond: row.outputTokensPerSecond ?? speedByLabel.get(row.label) ?? null,
    }));
    const needle = query.trim().toLowerCase();
    const filtered = needle ? normalized.filter((row) => row.label.toLowerCase().includes(needle) || (props.providerName ?? '').toLowerCase().includes(needle)) : normalized;
    return filtered.sort((left, right) => right.totalTokens - left.totalTokens || left.label.localeCompare(right.label));
  }, [period, periodStart, props.history, props.lifetimeGroups, props.providerName, query, todayKey, zh]);

  const colorSlots = useMemo(() => assignModelColorSlots(rows.map((row) => row.id)), [rows]);
  const maximum = rows[0]?.totalTokens || 1;
  const emptyText =
    period === 'today'
      ? zh
        ? '今天暂时还没有模型使用数据'
        : 'No model usage yet today'
      : period === '7d'
        ? zh
          ? '最近 7 天暂无模型使用数据'
          : 'No model usage in the last 7 days'
        : period === '30d'
          ? zh
            ? '最近 30 天暂无模型使用数据'
            : 'No model usage in the last 30 days'
          : zh
            ? '暂无模型使用数据'
            : 'No model usage data';

  return (
    <section className="astra-usage-card astra-usage-model-usage-card" aria-label={zh ? '模型用量' : 'Model usage'}>
      <header className="astra-usage-card-header astra-usage-model-usage-header">
        <span className="astra-usage-card-title">
          <Cpu size={18} weight="regular" aria-hidden="true" />
          <strong>{zh ? '模型用量' : 'Model usage'}</strong>
        </span>
        <div className="astra-usage-model-usage-controls">
          <label className="astra-usage-model-search">
            <MagnifyingGlass size={11} weight="bold" aria-hidden="true" />
            <input type="search" value={query} placeholder={zh ? '搜索' : 'Search'} aria-label={zh ? '搜索模型' : 'Search models'} onChange={(event) => setQuery(event.currentTarget.value)} />
            {query ? (
              <button type="button" className="astra-usage-model-search-clear astra-usage-card-button" aria-label={zh ? '清空搜索' : 'Clear search'} onClick={() => setQuery('')}>
                <X size={10} weight="bold" aria-hidden="true" />
              </button>
            ) : null}
          </label>
          <small>{zh ? `${rows.length} 个模型` : `${rows.length} models`}</small>
          <span className="astra-usage-metric-control" role="group" aria-label={zh ? '模型统计周期' : 'Model usage period'}>
            {periodOrder.map((option) => (
              <button className="astra-usage-segmented-button" key={option} type="button" aria-pressed={period === option} onClick={() => setPeriod(option)}>
                {periodLabel(option)}
              </button>
            ))}
          </span>
        </div>
      </header>

      <div className="astra-usage-model-usage-scroll">
        <div className="astra-usage-model-usage-table">
          <div className="astra-usage-model-usage-row is-header" aria-hidden="true">
            <span>{zh ? '模型与相对用量' : 'Model & relative usage'}</span>
            <span>{zh ? '速度' : 'TPS'}</span>
            <span>
              <i data-segment="input" />
              {zh ? '未缓存' : 'Unc'}
            </span>
            <span>
              <i data-segment="cached" />
              {zh ? '缓存' : 'Cache'}
            </span>
            <span>
              <i data-segment="output" />
              {zh ? '输出' : 'Out'}
            </span>
            <span>{zh ? '总消耗' : 'Total'}</span>
            <span>{zh ? '缓存率' : 'Hit'}</span>
            <span>{zh ? '费用' : 'Cost'}</span>
          </div>
          {rows.length === 0 ? (
            <p className="astra-usage-state astra-usage-model-usage-empty">{query.trim() ? (zh ? '无匹配结果' : 'No matches') : emptyText}</p>
          ) : (
            rows.map((row) => {
              const split = usageTokenSplit(row);
              const color = `var(--astra-usage-series-${colorSlots.get(row.id) ?? 1})`;
              return (
                <div className="astra-usage-model-usage-row" key={row.id}>
                  <span className="astra-usage-model-usage-name">
                    <i style={{ background: color }} aria-hidden="true" />
                    <span>
                      <strong title={row.label}>{row.label}</strong>
                      {props.providerName ? <small>{props.providerName}</small> : null}
                      <span className="astra-usage-rank-bar" aria-hidden="true">
                        <i style={{ inlineSize: `${Math.max(2, (row.totalTokens / maximum) * 100)}%` }} />
                      </span>
                    </span>
                  </span>
                  <span title={zh ? '有效吞吐：全部输出 ÷ 完整耗时' : 'Effective throughput: all output ÷ full duration'}>
                    {row.outputTokensPerSecond === null ? '—' : formatOutputRate(row.outputTokensPerSecond, language).replace(' tok/s', '')}
                  </span>
                  <span>{formatTokens(split.uncached, language)}</span>
                  <span>{formatTokens(split.cached, language)}</span>
                  <span>{formatTokens(split.output, language)}</span>
                  <strong>{formatTokens(row.totalTokens, language)}</strong>
                  <span>{row.cacheHitRate === null ? '—' : formatPercent(row.cacheHitRate, language)}</span>
                  <span>{formatUsageCost(row, language)}</span>
                </div>
              );
            })
          )}
        </div>
      </div>
    </section>
  );
}
