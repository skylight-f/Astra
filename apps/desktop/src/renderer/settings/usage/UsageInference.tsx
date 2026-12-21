import { useState } from 'react';
import type { CodexLocalUsageGroup, CodexLocalUsageTotals, UsageProviderAnalytics, UsageProviderHistory } from '@astra/shared';
import { GaugeIcon as Gauge } from '@phosphor-icons/react/dist/csr/Gauge';
import { addLocalDays, formatPercent, formatTokens, localDateKey, sumUsageTotals, usageTokenSplit, type UsageLanguage } from './usageFormat.js';

type InferencePeriod = 'today' | '7d' | '30d' | 'all';
type OutputRateEntry = { model: string; serviceTier: string | null; outputTokensPerSecond: number; visibleOutputTokensPerSecond?: number | null; providerName?: string };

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
      model: entry.model,
      serviceTier: entry.serviceTier,
      outputTokensPerSecond: entry.outputTokensPerSecond,
      visibleOutputTokensPerSecond: entry.visibleOutputTokensPerSecond,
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
        model: breakdown.model,
        serviceTier: breakdown.serviceTier,
        outputTokensPerSecond: breakdown.outputTokensPerSecond,
        visibleOutputTokensPerSecond: breakdown.visibleOutputTokensPerSecond,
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

function combinationLabel(entry: OutputRateEntry, zh: boolean) {
  const tier = entry.serviceTier ? ` · ${entry.serviceTier}` : '';
  return `${entry.providerName ? `${entry.providerName} · ` : ''}${entry.model}${tier}${zh ? '' : ''}`;
}

function dispatchInferenceTab() {
  window.dispatchEvent(new CustomEvent('astra:usage-tab', { detail: 'inference' }));
}

/** 首页常驻的推理脉搏条：有实测输出速率样本时展示。 */
export function UsageInferencePulse(props: { data: InferencePerformanceData; history?: UsageProviderHistory; language: UsageLanguage }) {
  const { language } = props;
  const zh = language === 'zh-CN';
  const entries = [...props.data.periods.all].filter((entry) => Number.isFinite(entry.outputTokensPerSecond) && entry.outputTokensPerSecond > 0).sort((left, right) => right.outputTokensPerSecond - left.outputTokensPerSecond);
  if (entries.length === 0) return null;
  const selected = entries[0]!;
  const today = new Date();
  const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const dayIndex = new Map((props.history?.days ?? []).map((day) => [day.date, day.totalTokens]));
  const bars = Array.from({ length: 14 }, (_, index) => dayIndex.get(localDateKey(addLocalDays(todayStart, -(13 - index)))) ?? 0);
  const maxBar = Math.max(1, ...bars);
  const output = props.data.totals.outputTokens;
  const thinkingShare = output > 0 ? props.data.totals.reasoningOutputTokens / output : null;
  return (
    <button type="button" className="astra-usage-inference-pulse astra-usage-card-button" aria-label={zh ? '实测推理表现，点击查看推理性能' : 'Inference performance, click for details'} onClick={dispatchInferenceTab}>
      <span className="astra-usage-inference-pulse-status" data-tone={selected.outputTokensPerSecond >= 12 ? 'good' : 'warn'}>
        {selected.outputTokensPerSecond >= 12 ? (zh ? '流速正常' : 'Normal') : zh ? '关注' : 'Watch'}
      </span>
      <span className="astra-usage-inference-pulse-model">
        <strong>{combinationLabel(selected, zh)}</strong>
        <small>{zh ? '实测推理表现' : 'Measured inference'}</small>
      </span>
      <span className="astra-usage-inference-pulse-bars-wrap">
        <span className="astra-usage-inference-pulse-bars-caption" aria-hidden="true">
          <small>{zh ? '思考律动' : 'Think EQ'}</small>
          <small>{zh ? '28 日基线' : '28d baseline'}</small>
        </span>
        <span className="astra-usage-inference-pulse-bars" aria-hidden="true">
          {bars.map((value, index) => (
            <i key={index} style={{ blockSize: `${Math.max(8, (value / maxBar) * 100)}%` }} />
          ))}
        </span>
      </span>
      <span className="astra-usage-inference-pulse-metric">
        <small>{zh ? '流速' : 'Speed'}</small>
        <strong>{`${new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(selected.outputTokensPerSecond)} tok/s`}</strong>
      </span>
      <span className="astra-usage-inference-pulse-metric">
        <small>P50</small>
        <strong>—</strong>
      </span>
      <span className="astra-usage-inference-pulse-metric">
        <small>{zh ? '思考占比' : 'Thinking'}</small>
        <strong>{thinkingShare === null ? '—' : formatPercent(thinkingShare, language)}</strong>
      </span>
      <span className="astra-usage-inference-pulse-arrow" aria-hidden="true">
        →
      </span>
    </button>
  );
}

/** 推理性能页：按最新 AgentDesk 的四卡纵向诊断结构，使用 Astra 可得的吞吐/Token 结构数据。 */
export function UsageInferencePerformancePanel(props: { data: InferencePerformanceData; language: UsageLanguage }) {
  const { data, language } = props;
  const zh = language === 'zh-CN';
  const [period, setPeriod] = useState<InferencePeriod>('today');
  const entries = [...data.periods[period]].sort((left, right) => right.outputTokensPerSecond - left.outputTokensPerSecond);
  const maxSpeed = Math.max(1, ...entries.map((entry) => entry.outputTokensPerSecond));
  const models = data.models;
  const outputModels = models.filter((model) => model.outputTokens > 0).sort((left, right) => right.outputTokens - left.outputTokens);
  const inputModels = models.filter((model) => model.inputTokens > 0).sort((left, right) => right.inputTokens - left.inputTokens);
  const periodLabel = (option: InferencePeriod) => (option === 'today' ? (zh ? '今日' : 'Today') : option === '7d' ? (zh ? '7 日均' : '7d avg') : option === '30d' ? (zh ? '30 日均' : '30d avg') : zh ? '累计' : 'All');

  return (
    <div className="astra-usage-inference-panel">
      <header className="astra-usage-inference-header">
        <span className="astra-usage-card-title">
          <Gauge size={18} weight="regular" aria-hidden="true" />
          <strong>{zh ? '推理性能' : 'Inference performance'}</strong>
        </span>
        <div className="astra-usage-inference-controls">
          <small>{zh ? `${entries.length} 个组合 · ${periodLabel(period)}` : `${entries.length} combinations · ${periodLabel(period)}`}</small>
          <span className="astra-usage-metric-control" role="group" aria-label={zh ? '推理统计周期' : 'Inference period'}>
            {periodOrder.map((option) => (
              <button className="astra-usage-segmented-button" key={option} type="button" aria-pressed={period === option} onClick={() => setPeriod(option)}>
                {periodLabel(option)}
              </button>
            ))}
          </span>
        </div>
      </header>

      <section className="astra-usage-card astra-usage-inference-card" aria-label={zh ? '推理耗时与流速' : 'Latency and throughput'}>
        <header className="astra-usage-card-header">
          <span className="astra-usage-card-title">
            <strong>{zh ? '推理耗时与流速' : 'Latency & throughput'}</strong>
          </span>
          <span className="astra-usage-info-chip">
            <small>{zh ? '口径' : 'Source'}</small>
            <span>{zh ? '有效吞吐' : 'Effective TPS'}</span>
          </span>
        </header>
        {entries.length === 0 ? (
          <p className="astra-usage-state">{zh ? '当前周期暂无实测输出速率样本。' : 'No measured output-rate samples in this period.'}</p>
        ) : (
          <div className="astra-usage-inference-rows">
            {entries.slice(0, 12).map((entry) => (
              <div className="astra-usage-inference-row" key={`${entry.providerName ?? ''}:${entry.model}:${entry.serviceTier ?? 'default'}`}>
                <span className="astra-usage-inference-row-label" title={combinationLabel(entry, zh)}>
                  {combinationLabel(entry, zh)}
                </span>
                <span className="astra-usage-inference-row-bar" aria-hidden="true">
                  <i style={{ inlineSize: `${Math.max(2, (entry.outputTokensPerSecond / maxSpeed) * 100)}%` }} />
                </span>
                <strong
                  title={
                    zh
                      ? `有效吞吐：全部输出 ÷ 完整耗时；可见输出 ${entry.visibleOutputTokensPerSecond == null ? '—' : `${new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(entry.visibleOutputTokensPerSecond)} tok/s`}`
                      : `Effective throughput: all output ÷ full duration; visible ${entry.visibleOutputTokensPerSecond == null ? '—' : `${new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(entry.visibleOutputTokensPerSecond)} tok/s`}`
                  }
                >{`${new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(entry.outputTokensPerSecond)} tok/s`}</strong>
              </div>
            ))}
          </div>
        )}
        <p className="astra-usage-wool-foot">
          {zh
            ? '按模型调用加权有效吞吐展示（全部输出 ÷ 完整耗时，含思考与首字等待，工具调用请求同样计入）；Astra 暂未记录调用级 P50/P90 耗时样本，尾部延迟暂不可用。'
            : 'Shows weighted effective throughput per model call (all output ÷ full duration, including reasoning and time to first token, including tool-calling calls); call-level P50/P90 latency samples are not recorded yet.'}
        </p>
      </section>

      <section className="astra-usage-card astra-usage-inference-card" aria-label={zh ? '思考 Token 占比' : 'Thought token share'}>
        <header className="astra-usage-card-header">
          <span className="astra-usage-card-title">
            <strong>{zh ? '思考 Token 占比' : 'Thought token share'}</strong>
          </span>
          <span className="astra-usage-info-chip">
            <small>Token</small>
            <span>{zh ? '推理输出 / 输出总量' : 'Reasoning / output'}</span>
          </span>
        </header>
        {outputModels.length === 0 ? (
          <p className="astra-usage-state">{zh ? '暂无输出 Token 记录。' : 'No output token records.'}</p>
        ) : (
          <div className="astra-usage-inference-rows">
            {outputModels.map((model) => {
              const share = model.reasoningOutputTokens / model.outputTokens;
              return (
                <div className="astra-usage-inference-row" key={model.id}>
                  <span className="astra-usage-inference-row-label" title={model.label}>
                    {model.label}
                  </span>
                  <span className="astra-usage-inference-row-bar" aria-hidden="true">
                    <i style={{ inlineSize: `${Math.max(2, Math.min(100, share * 100))}%` }} data-tone="thinking" />
                  </span>
                  <strong>{`${formatPercent(share, language)} · ${formatTokens(model.reasoningOutputTokens, language)}`}</strong>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="astra-usage-card astra-usage-inference-card" aria-label={zh ? '时段表现与降智监测' : 'Time-of-day and degradation monitor'}>
        <header className="astra-usage-card-header">
          <span className="astra-usage-card-title">
            <strong>{zh ? '时段表现与降智监测' : 'Time-of-day & degradation'}</strong>
          </span>
          <span className="astra-usage-info-chip" data-tone="muted">
            <small>{zh ? '状态' : 'Status'}</small>
            <span>{zh ? '记录不足' : 'Insufficient'}</span>
          </span>
        </header>
        <p className="astra-usage-state">{zh ? '样本不足：Astra 尚未记录按时段的推理样本与降智标记，无法评估拥堵或降智风险。' : 'Insufficient samples: time-of-day inference samples and degradation markers are not recorded yet.'}</p>
      </section>

      <section className="astra-usage-card astra-usage-inference-card" aria-label={zh ? '上下文负载与缓存' : 'Context load and cache'}>
        <header className="astra-usage-card-header">
          <span className="astra-usage-card-title">
            <strong>{zh ? '上下文负载与缓存' : 'Context load & cache'}</strong>
          </span>
          <span className="astra-usage-info-chip">
            <small>{zh ? '缓存' : 'Cache'}</small>
            <span>{zh ? '缓存输入 / 输入总量' : 'Cached / total input'}</span>
          </span>
        </header>
        {inputModels.length === 0 ? (
          <p className="astra-usage-state">{zh ? '暂无输入 Token 记录。' : 'No input token records.'}</p>
        ) : (
          <div className="astra-usage-inference-rows">
            {inputModels.map((model) => {
              const split = usageTokenSplit(model);
              const uncached = model.inputTokens > 0 ? split.uncached / model.inputTokens : 0;
              const cachedShare = model.inputTokens > 0 ? model.cachedInputTokens / model.inputTokens : 0;
              return (
                <div className="astra-usage-inference-row" key={model.id}>
                  <span className="astra-usage-inference-row-label" title={model.label}>
                    {model.label}
                  </span>
                  <span className="astra-usage-inference-row-bar astra-usage-inference-row-split" aria-hidden="true">
                    <i data-segment="cached" style={{ inlineSize: `${Math.max(0, Math.min(100, cachedShare * 100))}%` }} />
                    <i data-segment="input" style={{ inlineSize: `${Math.max(0, Math.min(100, uncached * 100))}%` }} />
                  </span>
                  <strong>{model.cacheHitRate === null ? '—' : formatPercent(model.cacheHitRate, language)}</strong>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
