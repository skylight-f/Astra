import { useMemo, useState, type CSSProperties } from 'react';
import type { CodexLocalUsageGroup, UsageProviderAnalytics, UsageProviderHistory } from '@astra/shared';
import { CpuIcon as Cpu } from '@phosphor-icons/react/dist/csr/Cpu';
import { MagnifyingGlassIcon as MagnifyingGlass } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import { XIcon as X } from '@phosphor-icons/react/dist/csr/X';
import { assignModelColorSlots } from './usageChartModel.js';
import { addLocalDays, formatOutputRate, formatPercent, formatTokens, formatUsageCost, localDateKey, sumUsageDays, usageTokenSplit, type UsageLanguage } from './usageFormat.js';

type ModelPeriod = '24h' | 'today' | '7d' | '30d' | 'all';

const periodOrder: ModelPeriod[] = ['24h', 'today', '7d', '30d', 'all'];

/** 模型用量表沿用 AgentDesk：周期切换、搜索、相对用量条和完整 Token/费用列。 */
export function UsageModelUsagePanel(props: { history?: UsageProviderHistory; lifetimeGroups?: CodexLocalUsageGroup[]; last24h?: UsageProviderAnalytics['local']['last24h']; providerName?: string; language: UsageLanguage }) {
  const { language } = props;
  const zh = language === 'zh-CN';
  const [requestedPeriod, setPeriod] = useState<ModelPeriod>('today');
  const period = requestedPeriod === '24h' && !props.last24h ? 'today' : requestedPeriod;
  const complete = period !== '24h' || props.last24h?.complete !== false;
  const [query, setQuery] = useState('');
  const today = new Date();
  const todayKey = localDateKey(today);
  const periodStart = period === 'today' ? todayKey : period === '7d' ? localDateKey(addLocalDays(today, -6)) : period === '30d' ? localDateKey(addLocalDays(today, -29)) : null;
  const periodLabel = (option: ModelPeriod) =>
    option === '24h' ? (zh ? '24小时' : '24h') : option === 'today' ? (zh ? '今日' : 'Today') : option === '7d' ? (zh ? '7天' : '7d') : option === '30d' ? (zh ? '30天' : '30d') : zh ? '累计' : 'All';

  const rows = useMemo(() => {
    const sourceGroups =
      period === '24h'
        ? (props.last24h?.byModel ?? [])
        : period === 'all' && props.lifetimeGroups
          ? props.lifetimeGroups
          : (props.history?.byModel ?? []).flatMap<CodexLocalUsageGroup>((model) => {
              const days = model.days.filter((day) => (period === 'today' ? day.date === todayKey : periodStart ? day.date >= periodStart && day.date <= todayKey : day.date <= todayKey));
              if (days.length === 0) return [];
              // 单日已有实测时长加权值；跨日缺少权重，不用累计速率或日速率算术平均代替。
              const totals = days.length === 1 ? days[0]! : sumUsageDays(days);
              if (totals.totalTokens <= 0 && totals.turnCount <= 0) return [];
              return [{ id: model.id, label: model.label || model.id || (zh ? '未记录模型' : 'Unrecorded model'), deleted: false, ...totals }];
            });
    const needle = query.trim().toLowerCase();
    const filtered = needle ? sourceGroups.filter((row) => row.label.toLowerCase().includes(needle) || (props.providerName ?? '').toLowerCase().includes(needle)) : [...sourceGroups];
    return filtered.sort((left, right) => right.totalTokens - left.totalTokens || left.label.localeCompare(right.label));
  }, [period, periodStart, props.history, props.lifetimeGroups, props.last24h, props.providerName, query, todayKey, zh]);

  const colorSlots = useMemo(() => assignModelColorSlots(rows.map((row) => row.id)), [rows]);
  const maximum = rows[0]?.totalTokens || 1;
  const emptyText =
    period === '24h'
      ? zh
        ? '最近 24 小时暂无模型使用数据'
        : 'No model usage in the last 24 hours'
      : period === 'today'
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
          <span className="astra-usage-metric-control astra-usage-model-periods" role="group" aria-label={zh ? '模型统计周期' : 'Model usage period'}>
            {periodOrder
              .filter((option) => option !== '24h' || props.last24h !== undefined)
              .map((option) => (
                <button className="astra-usage-segmented-button" key={option} type="button" aria-pressed={period === option} onClick={() => setPeriod(option)}>
                  {periodLabel(option)}
                </button>
              ))}
          </span>
        </div>
      </header>

      {!complete ? (
        <p className="astra-usage-state" role="status">
          {zh ? '统计不完整：消耗及已计价费用为已记录下限（≥），吞吐与缓存率仅反映已有样本。' : 'Incomplete records: usage and priced costs are known lower bounds (≥); throughput and cache rate cover recorded samples only.'}
        </p>
      ) : null}
      <div className="astra-usage-model-usage-scroll" role="region" tabIndex={0} aria-label={zh ? '模型统计表' : 'Model statistics table'}>
        <div className="astra-usage-model-usage-table" role="table" aria-label={zh ? '模型用量' : 'Model usage'}>
          <div className="astra-usage-model-usage-row is-header" role="row">
            <span role="columnheader">{zh ? '模型与相对用量' : 'Model & relative usage'}</span>
            <span role="columnheader">{zh ? '速度' : 'TPS'}</span>
            <span role="columnheader">
              <i data-segment="input" aria-hidden="true" />
              {zh ? '未缓存' : 'Unc'}
            </span>
            <span role="columnheader">
              <i data-segment="cached" aria-hidden="true" />
              {zh ? '缓存' : 'Cache'}
            </span>
            <span role="columnheader">
              <i data-segment="output" aria-hidden="true" />
              {zh ? '输出' : 'Out'}
            </span>
            <span role="columnheader">{zh ? '总消耗' : 'Total'}</span>
            <span role="columnheader">{zh ? '缓存率' : 'Hit'}</span>
            <span role="columnheader">{zh ? '费用' : 'Cost'}</span>
          </div>
          {rows.length === 0 ? (
            <div className="astra-usage-state astra-usage-model-usage-empty" role="row">
              <span role="cell" aria-colspan={8}>
                {query.trim() ? (zh ? '无匹配结果' : 'No matches') : !complete ? (zh ? '记录尚未补齐，无法确认当前用量。' : 'Records are incomplete; current usage cannot be confirmed.') : emptyText}
              </span>
            </div>
          ) : (
            rows.map((row) => {
              const split = usageTokenSplit(row);
              const color = { '--usage-model-color': `var(--astra-usage-series-${colorSlots.get(row.id) ?? 1})` } as CSSProperties;
              const rate = row.outputTokensPerSecond;
              const hasRate = rate !== null && Number.isFinite(rate) && rate >= 0;
              const hasCost = (row.costs?.length ?? (row.apiEquivalentUsd !== null ? 1 : 0)) > 0 && row.turnCount > 0;
              const relativeUsage = Math.max(0, Math.min(100, (row.totalTokens / maximum) * 100));
              return (
                <div className="astra-usage-model-usage-row" key={row.id} role="row" style={color}>
                  <span className="astra-usage-model-usage-name" role="rowheader">
                    <strong title={row.label}>{row.label}</strong>
                    {props.providerName ? (
                      <small className="astra-usage-model-provider" title={props.providerName}>
                        {props.providerName}
                      </small>
                    ) : null}
                    <span className="astra-usage-rank-bar astra-usage-model-progress" aria-hidden="true">
                      <i style={{ inlineSize: `${relativeUsage}%` }} />
                    </span>
                  </span>
                  <span role="cell" data-field="speed" title={zh ? '有效吞吐：全部输出 ÷ 完整耗时' : 'Effective throughput: all output ÷ full duration'}>
                    {hasRate ? formatOutputRate(rate, language) : '—'}
                  </span>
                  <span role="cell" data-field="input">
                    {formatTokens(split.uncached, language, complete)}
                  </span>
                  <span role="cell" data-field="cached">
                    {formatTokens(split.cached, language, complete)}
                  </span>
                  <span role="cell" data-field="output">
                    {formatTokens(split.output, language, complete)}
                  </span>
                  <strong role="cell">{formatTokens(row.totalTokens, language, complete)}</strong>
                  <span role="cell" data-field={row.cacheHitRate === null ? undefined : 'hit'}>
                    {row.cacheHitRate === null ? '—' : formatPercent(row.cacheHitRate, language)}
                  </span>
                  <span role="cell" data-field={hasCost ? 'cost' : undefined}>
                    {!complete && hasCost ? '≥ ' : ''}
                    {formatUsageCost(row, language)}
                  </span>
                </div>
              );
            })
          )}
        </div>
      </div>
    </section>
  );
}
