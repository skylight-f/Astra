import { useEffect, useState } from 'react';
import { longGenerationTokenThreshold } from '@astra/shared';
import type { CodexLocalUsageGroup, CodexLocalUsageTotals, UsageModelOutputRateBreakdown, UsageProviderAnalytics, UsageProviderHistory } from '@astra/shared';
import { GaugeIcon as Gauge } from '@phosphor-icons/react/dist/csr/Gauge';
import { endToEndRateHint, formatOutputRate, generationRate, generationRateHint, isMeasuredOutputRate } from '../../outputRate.js';
import { sumUsageTotals, type UsageLanguage } from './usageFormat.js';

type InferencePeriod = 'today' | '7d' | '30d' | 'all';
type OutputRateEntry = UsageModelOutputRateBreakdown & { providerId?: string; providerName?: string };

export type InferencePerformanceData = {
  periods: Record<InferencePeriod, OutputRateEntry[]>;
  models: CodexLocalUsageGroup[];
  totals: CodexLocalUsageTotals;
};

const periodOrder: InferencePeriod[] = ['today', '7d', '30d', 'all'];

/** 从单个供应商的概览与模型汇总生成推理诊断数据。 */
export function buildInferenceData(analytics: UsageProviderAnalytics): InferencePerformanceData {
  const mapRange = (range: 'today' | '7d' | '30d' | 'all') =>
    analytics.provider.overviewRanges[range].outputRateBreakdown.map((entry) => ({
      providerId: analytics.provider.providerId,
      ...entry,
    }));
  return {
    periods: { today: mapRange('today'), '7d': mapRange('7d'), '30d': mapRange('30d'), all: mapRange('all') },
    models: analytics.local.byModel,
    totals: analytics.local.totals,
  };
}

/** 合并多个供应商的推理诊断数据，模型列表使用已合并的累计分组。 */
export function mergeInferenceData(providers: UsageProviderAnalytics[], mergedModels: CodexLocalUsageGroup[]): InferencePerformanceData {
  const mapRange = (range: 'today' | '7d' | '30d' | 'all') =>
    providers.flatMap((entry) =>
      entry.provider.overviewRanges[range].outputRateBreakdown.map((breakdown) => ({
        ...breakdown,
        providerId: entry.provider.providerId,
        providerName: entry.provider.name,
      })),
    );
  const totals = sumUsageTotals(providers.map((entry) => entry.local.totals));
  return {
    periods: { today: mapRange('today'), '7d': mapRange('7d'), '30d': mapRange('30d'), all: mapRange('all') },
    models: mergedModels,
    totals,
  };
}

type InferenceCombo = { key: string; period: InferencePeriod; entry: OutputRateEntry };
const inferenceFocusEvent = 'astra:usage-inference-focus';

function combinationLabel(entry: OutputRateEntry, zh: boolean) {
  const tier = entry.serviceTier ?? (zh ? '未知速度档位' : 'Unknown speed tier');
  return [entry.providerName, entry.model, tier].filter(Boolean).join(' · ');
}

function combinationKey(entry: OutputRateEntry) {
  return JSON.stringify([entry.providerId ?? entry.providerName ?? null, entry.model, entry.serviceTier]);
}

function periodLabel(period: InferencePeriod, zh: boolean) {
  return period === 'today' ? (zh ? '今日' : 'Today') : period === '7d' ? (zh ? '近 7 天' : 'Last 7 days') : period === '30d' ? (zh ? '近 30 天' : 'Last 30 days') : zh ? '累计' : 'All';
}

function measuredEntries(entries: readonly OutputRateEntry[]): OutputRateEntry[] {
  return entries.filter((entry) => isMeasuredOutputRate(entry.outputTokensPerSecond));
}

/** 优先当日有效样本，其次最近历史。每个组合只保留最新有数据的周期。 */
export function recentInferenceCombos(data: InferencePerformanceData): InferenceCombo[] {
  const combos = new Map<string, InferenceCombo>();
  for (const period of periodOrder) {
    for (const entry of measuredEntries(data.periods[period])) {
      const key = combinationKey(entry);
      if (!combos.has(key)) combos.set(key, { key, period, entry });
    }
  }
  return [...combos.values()];
}

function dispatchInferenceTab(combo: InferenceCombo) {
  window.dispatchEvent(new CustomEvent(inferenceFocusEvent, { detail: { key: combo.key, period: combo.period } }));
  window.dispatchEvent(new CustomEvent('astra:usage-tab', { detail: 'inference' }));
}

/** 首页显示最新有真实观测的组合；没有延迟基线时不模拟推理健康状态。 */
export function UsageInferencePulse(props: { data: InferencePerformanceData; history?: UsageProviderHistory; language: UsageLanguage }) {
  const { language } = props;
  const zh = language === 'zh-CN';
  const combos = recentInferenceCombos(props.data);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const selected = combos.find((combo) => combo.key === selectedKey) ?? combos.find((combo) => combo.period === combos[0]?.period && combo.entry.generation?.sampleCount) ?? combos[0];
  if (!selected) return null;
  return (
    <section className="astra-usage-inference-pulse" aria-label={zh ? '生成速率' : 'Generation rate'}>
      <span className="astra-usage-inference-pulse-status">{zh ? '生成速率' : 'Generation'}</span>
      <span className="astra-usage-inference-pulse-model">
        <select className="astra-usage-inference-combo-select" aria-label={zh ? '选择模型与速度档位' : 'Select model and speed tier'} value={selected.key} onChange={(event) => setSelectedKey(event.target.value)}>
          {combos.map((combo) => (
            <option value={combo.key} key={combo.key}>
              {combinationLabel(combo.entry, zh)} · {periodLabel(combo.period, zh)}
            </option>
          ))}
        </select>
        <small>
          {periodLabel(selected.period, zh)} · {zh ? '模型 × 请求速度档位' : 'Model × request speed tier'}
        </small>
      </span>
      <span className="astra-usage-inference-pulse-metric">
        <strong title={generationRateHint(language, selected.entry)}>{formatOutputRate(generationRate(selected.entry.generation), language)}</strong>
        <small title={endToEndRateHint(language)}>
          {zh ? '端到端' : 'End-to-end'} {formatOutputRate(selected.entry.outputTokensPerSecond, language)}
        </small>
      </span>
      <button
        type="button"
        className="astra-usage-inference-pulse-detail astra-usage-card-button"
        aria-label={zh ? '查看所选组合的推理性能' : 'View inference performance for selected combination'}
        onClick={() => dispatchInferenceTab(selected)}
      >
        {zh ? '详情' : 'Details'} <span aria-hidden="true">→</span>
      </button>
    </section>
  );
}

/** 按实际模型请求与选中周期展示可验证的时长加权吞吐，不混入累计 Token。 */
export function UsageInferencePerformancePanel(props: { data: InferencePerformanceData; language: UsageLanguage }) {
  const { data, language } = props;
  const zh = language === 'zh-CN';
  const [period, setPeriod] = useState<InferencePeriod>('today');
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  useEffect(() => {
    const handleFocus = (event: Event) => {
      const detail = (event as CustomEvent<{ key?: string; period?: InferencePeriod }>).detail;
      if (detail?.key && detail.period && periodOrder.includes(detail.period)) {
        setPeriod(detail.period);
        setFocusedKey(detail.key);
      }
    };
    window.addEventListener(inferenceFocusEvent, handleFocus);
    return () => window.removeEventListener(inferenceFocusEvent, handleFocus);
  }, []);
  const periodEntries = measuredEntries(data.periods[period]);
  const focusedEntry = periodEntries.find((entry) => combinationKey(entry) === focusedKey);
  const entries = [...periodEntries].sort((left, right) => (generationRate(right.generation) ?? 0) - (generationRate(left.generation) ?? 0) || combinationKey(left).localeCompare(combinationKey(right)));
  const visibleEntries = focusedEntry ? [focusedEntry] : entries;
  const maxSpeed = Math.max(1, ...visibleEntries.map((entry) => generationRate(entry.generation) ?? 0));

  return (
    <div className="astra-usage-inference-panel">
      <header className="astra-usage-inference-header">
        <span className="astra-usage-card-title">
          <Gauge size={18} weight="regular" aria-hidden="true" />
          <strong>{zh ? '推理性能' : 'Inference performance'}</strong>
        </span>
        <div className="astra-usage-inference-controls">
          <small>
            {periodEntries.length} {zh ? '个组合' : 'combinations'} · {periodLabel(period, zh)}
          </small>
          <span className="astra-usage-metric-control" role="group" aria-label={zh ? '推理统计周期' : 'Inference period'}>
            {periodOrder.map((option) => (
              <button className="astra-usage-segmented-button" key={option} type="button" aria-pressed={period === option} onClick={() => setPeriod(option)}>
                {periodLabel(option, zh)}
              </button>
            ))}
          </span>
        </div>
      </header>
      <section className="astra-usage-card astra-usage-inference-card" aria-label={zh ? '生成速率' : 'Generation rate'}>
        <header className="astra-usage-card-header">
          <span className="astra-usage-card-title">
            <strong>{zh ? '生成速率' : 'Generation rate'}</strong>
          </span>
          {entries.length > 0 ? (
            <select
              className="astra-usage-inference-combo-select"
              aria-label={zh ? '筛选模型与速度档位' : 'Filter model and speed tier'}
              value={focusedEntry ? combinationKey(focusedEntry) : ''}
              onChange={(event) => setFocusedKey(event.target.value || null)}
            >
              <option value="">{zh ? '全部组合' : 'All combinations'}</option>
              {entries.map((entry) => (
                <option key={combinationKey(entry)} value={combinationKey(entry)}>
                  {combinationLabel(entry, zh)}
                </option>
              ))}
            </select>
          ) : null}
        </header>
        {visibleEntries.length === 0 ? (
          <p className="astra-usage-state">{zh ? '当前周期暂无请求计时。' : 'No request timing in this period.'}</p>
        ) : (
          <div className="astra-usage-inference-rows">
            {visibleEntries.map((entry) => {
              const { generation } = entry;
              const speed = generationRate(generation);
              const latency = generation?.meanFirstTextMs;
              return (
                <div className="astra-usage-inference-row" key={combinationKey(entry)}>
                  <span className="astra-usage-inference-row-label" title={combinationLabel(entry, zh)}>
                    {combinationLabel(entry, zh)}
                  </span>
                  <span className="astra-usage-inference-row-bar" aria-hidden="true">
                    {speed !== null && <i style={{ inlineSize: String((speed / maxSpeed) * 100) + '%' }} />}
                  </span>
                  <strong title={generationRateHint(language, entry)}>{formatOutputRate(speed, language)}</strong>
                  <div className="astra-usage-inference-stats">
                    {generation && generation.sampleCount > 0 ? (
                      <>
                        <span>
                          {zh ? '有效样本' : 'Samples'} <b>{generation.sampleCount}</b>
                        </span>
                        <span title={zh ? '从请求开始到首段正文的平均等待时间，含正文前的思考。' : 'Mean wait for first text, including prior reasoning.'}>
                          {zh ? '首字延迟' : 'First text'} <b>{latency == null ? '—' : `${(latency / 1000).toFixed(2)} s`}</b>
                        </span>
                        <span>
                          P50 <b>{formatOutputRate(generation.p50, language)}</b>
                        </span>
                        <span>
                          P90 <b>{formatOutputRate(generation.p90, language)}</b>
                        </span>
                        <span>
                          &lt; {longGenerationTokenThreshold} tok <b>{formatOutputRate(generationRate(generation.short), language)}</b>
                        </span>
                        <span>
                          ≥ {longGenerationTokenThreshold} tok <b>{formatOutputRate(generationRate(generation.long), language)}</b>
                        </span>
                      </>
                    ) : (
                      <span>{zh ? '暂无完整的正文流计时' : 'No complete text stream timing'}</span>
                    )}
                    <span title={endToEndRateHint(language)}>
                      {zh ? '端到端速率' : 'End-to-end'} <b>{formatOutputRate(entry.outputTokensPerSecond, language)}</b>
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <p className="astra-usage-wool-foot">
          {zh ? '按实际模型和请求速度档位分组。' : 'Grouped by model and request speed tier. '}
          {generationRateHint(language)}
          {zh ? '只计入正文生成至少 100 毫秒的请求。P50 和 P90 按单次请求计算。' : 'Includes text streams lasting at least 100 ms. P50 and P90 use per-request rates.'}
        </p>
      </section>
      <details className="astra-usage-card astra-usage-inference-card">
        <summary>{zh ? '尚未采集的推理诊断指标' : 'Inference diagnostics not yet measured'}</summary>
        <p className="astra-usage-state">
          {zh
            ? '调用级 P50/P90 耗时、按推理强度区分的思考指标、跨日/小时级降智监测与上下文负载分档尚无足够样本。不会使用累计 Token、任意流速阈值或不同周期样本代替。'
            : 'Call-level P50/P90 latency, reasoning metrics by effort, daily/hourly degradation monitoring and context-load buckets are not tracked with sufficient detail. Lifetime tokens, arbitrary throughput thresholds and other periods are not substitutes.'}
        </p>
      </details>
    </div>
  );
}
