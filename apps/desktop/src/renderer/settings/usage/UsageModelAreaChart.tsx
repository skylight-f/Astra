import { useId, useMemo, useState } from 'react';
import { ChartLineUpIcon as ChartLineUp } from '@phosphor-icons/react/dist/csr/ChartLineUp';
import { assignModelColorSlots, formatCostProfile, type UsageMetric, type UsageModelSeries, type UsageModelTrend, type UsageTrendWindow } from './usageChartModel.js';
import { formatCalendarDate, formatShortDate, formatSignedPercent, formatTokens, type UsageLanguage } from './usageFormat.js';
import { WindowControl } from './UsageTrendPanel.js';

const chartWidth = 1000;
const chartHeight = 300;
const plotLeft = 58;
const plotRight = 18;
const plotTop = 16;
const plotBottom = 30;
const plotWidth = chartWidth - plotLeft - plotRight;
const plotHeight = chartHeight - plotTop - plotBottom;
const baselineY = plotTop + plotHeight;

/** 模型用量面积图：非堆叠半透明面积 + 描边 + 中性总用量虚线。 */
export function UsageModelAreaChart(props: {
  trend: UsageModelTrend;
  /** 全部供应商模式下的「按供应商」序列，只在存在可展示序列时显示维度切换。 */
  alternateTrend?: UsageModelTrend;
  windowDays: UsageTrendWindow;
  windows: readonly UsageTrendWindow[];
  onWindowChange: (window: UsageTrendWindow) => void;
  hasHistory: boolean;
  language: UsageLanguage;
  sourceLabel?: string;
}) {
  const { language } = props;
  const zh = language === 'zh-CN';
  const [dimension, setDimension] = useState<'model' | 'provider'>('model');
  const [metricChoice, setMetricChoice] = useState<UsageMetric>('tokens');
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const tooltipId = useId();
  const canSwitchDimension = Boolean(props.alternateTrend && props.alternateTrend.series.length > 0);
  const effectiveDimension = dimension === 'provider' && canSwitchDimension ? 'provider' : 'model';
  const trend = effectiveDimension === 'provider' && props.alternateTrend ? props.alternateTrend : props.trend;
  const costAvailable = trend.costProfile.available;
  const metric: UsageMetric = metricChoice === 'estimatedCost' && costAvailable ? 'estimatedCost' : 'tokens';
  const colorSlots = useMemo(() => assignModelColorSlots(trend.series.map((series) => series.id)), [trend.series]);
  const valueOf = (series: UsageModelSeries, index: number) => (metric === 'tokens' ? series.tokens[index] : series.costs[index]);
  const totalValue = (index: number) => (metric === 'tokens' ? trend.totalTokens[index] : trend.totalCosts[index]);
  const rawMaximum = Math.max(...trend.series.flatMap((series) => series.tokens.map((_, index) => valueOf(series, index))), ...trend.totalTokens.map((_, index) => totalValue(index)));
  const maximum = rawMaximum > 0 ? rawMaximum : 1;
  const pointCount = trend.dates.length;
  const xAt = (index: number) => plotLeft + (plotWidth * index) / Math.max(pointCount - 1, 1);
  const yAt = (value: number) => baselineY - plotHeight * Math.max(0, Math.min(1, value / maximum));
  const linePath = (values: number[]) => values.map((value, index) => `${index === 0 ? 'M' : 'L'}${xAt(index).toFixed(1)} ${yAt(value).toFixed(1)}`).join(' ');
  const areaPath = (values: number[]) => {
    if (values.length === 0) return '';
    const line = linePath(values);
    return `${line} L${xAt(values.length - 1).toFixed(1)} ${baselineY} L${xAt(0).toFixed(1)} ${baselineY} Z`;
  };
  const formatValue = (value: number) => (metric === 'tokens' ? formatTokens(value, language) : formatCostProfile(trend.costProfile, value, language));
  const formatAxisValue = (value: number) => {
    if (metric === 'tokens') return formatTokens(value, language);
    if (!trend.costProfile.available) return '';
    const digits = maximum >= 100 ? 0 : maximum >= 1 ? 2 : maximum >= 0.1 ? 3 : 4;
    return `${trend.costProfile.currency} ${new Intl.NumberFormat(language, { maximumFractionDigits: digits }).format(value)}`;
  };
  const metricLabel = (value: UsageMetric) => (value === 'tokens' ? 'Token' : zh ? '费用估算' : 'Est. cost');
  const sourceLabel = props.sourceLabel ?? (zh ? '本地记录' : 'Local');
  const seriesLabel = (series: UsageModelSeries) => (series.isOther ? (effectiveDimension === 'provider' ? (zh ? '其他' : 'Other') : zh ? '其他模型' : 'Other models') : series.label);
  const chartTitle = effectiveDimension === 'provider' ? (zh ? '供应商用量趋势' : 'Provider usage trend') : zh ? '模型用量趋势' : 'Model usage trend';

  const summary = useMemo(() => {
    const lastSeven = trend.dates.map((_, index) => index).slice(-7);
    const previousSeven = trend.dates.map((_, index) => index).slice(-14, -7);
    const sum = (indices: number[]) => indices.reduce((total, index) => total + (metric === 'tokens' ? trend.totalTokens[index] : trend.totalCosts[index]), 0);
    const current = sum(lastSeven);
    const previous = sum(previousSeven);
    return {
      current,
      average: sum(trend.dates.map((_, index) => index)) / Math.max(trend.windowDays, 1),
      changePercent: previous > 0 ? (current - previous) / previous : null,
      isNewActivity: previous === 0 && current > 0,
      hasComparison: previousSeven.length > 0,
    };
  }, [metric, trend]);

  const updateHover = (clientX: number, element: Element) => {
    if (pointCount === 0) return;
    const rect = element.getBoundingClientRect();
    const svgX = ((clientX - rect.left) / Math.max(rect.width, 1)) * chartWidth;
    const ratio = (svgX - plotLeft) / plotWidth;
    const index = Math.round(Math.max(0, Math.min(1, ratio)) * Math.max(pointCount - 1, 0));
    setHoverIndex(Math.max(0, Math.min(pointCount - 1, index)));
  };

  const axisIndices = pointCount === 0 ? [] : [...new Set([0, Math.floor(pointCount / 4), Math.floor(pointCount / 2), Math.floor((pointCount * 3) / 4), pointCount - 1])];
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const changeTone = summary.isNewActivity ? 'good' : summary.changePercent === null ? 'neutral' : summary.changePercent >= 0 ? 'good' : 'warn';
  const changeText = summary.isNewActivity ? (zh ? '新增' : 'New') : summary.changePercent === null ? '--' : formatSignedPercent(summary.changePercent);

  return (
    <section className="astra-usage-card astra-usage-model-chart-card" aria-label={chartTitle}>
      <header className="astra-usage-card-header astra-usage-model-chart-header">
        <span className="astra-usage-card-title">
          <ChartLineUp size={18} weight="regular" aria-hidden="true" />
          <strong>{chartTitle}</strong>
        </span>
        <div className="astra-usage-chart-controls">
          {canSwitchDimension ? (
            <span className="astra-usage-metric-control astra-usage-dimension-control" role="group" aria-label={zh ? '趋势维度' : 'Trend dimension'}>
              {(['model', 'provider'] as const).map((option) => (
                <button className="astra-usage-segmented-button" key={option} type="button" aria-pressed={effectiveDimension === option} onClick={() => setDimension(option)}>
                  {option === 'model' ? (zh ? '按模型' : 'By model') : zh ? '按供应商' : 'By provider'}
                </button>
              ))}
            </span>
          ) : null}
          <span className="astra-usage-info-chip" title={zh ? 'Top 8 序列其余合并为其他；总用量使用虚线叠加。' : 'Top 8 series with the rest grouped as other; total usage is dashed.'}>
            <small>{zh ? '口径' : 'Source'}</small>
            <span>{sourceLabel}</span>
          </span>
          <WindowControl windowDays={props.windowDays} windows={props.windows} onChange={props.onWindowChange} language={language} />
          <span className="astra-usage-metric-control" role="group" aria-label={zh ? '图表口径' : 'Chart metric'}>
            {(['tokens', 'estimatedCost'] as const).map((option) => {
              const disabled = option === 'estimatedCost' && !costAvailable;
              return (
                <button
                  className="astra-usage-segmented-button"
                  key={option}
                  type="button"
                  aria-pressed={metric === option}
                  disabled={disabled}
                  title={disabled ? (zh ? '当前范围费用口径不可用：缺少完整且同币种的价格记录。' : 'Cost is unavailable: complete same-currency pricing is missing.') : undefined}
                  onClick={() => setMetricChoice(option)}
                >
                  {metricLabel(option)}
                </button>
              );
            })}
          </span>
        </div>
      </header>

      <div className="astra-usage-summary-strip" aria-label={zh ? '近 7 日摘要' : 'Last 7 days summary'}>
        <span>
          <small>{zh ? '近 7 日总量' : 'Last 7 days'}</small>
          <strong>{formatValue(summary.current)}</strong>
        </span>
        <span>
          <small>{zh ? '日均' : 'Daily avg'}</small>
          <strong>{formatValue(summary.average)}</strong>
        </span>
        <span>
          <small>{zh ? '较前 7 日' : 'vs prior 7 days'}</small>
          <strong className="astra-usage-change-value" data-tone={changeTone}>
            {summary.hasComparison ? changeText : '--'}
          </strong>
        </span>
      </div>

      {trend.series.length === 0 ? (
        <div className="astra-usage-chart-empty" role="status">
          <ChartLineUp size={22} weight="regular" aria-hidden="true" />
          <strong>{zh ? '暂无模型记录' : 'No model records'}</strong>
          <small>
            {props.hasHistory
              ? zh
                ? '当前范围和筛选条件下还没有可归因的模型用量。'
                : 'No attributable model usage in the current range and filters.'
              : zh
                ? '完成一次会话后，这里会显示不同模型的每日用量。'
                : 'Daily model usage appears after a session records tokens.'}
          </small>
        </div>
      ) : (
        <>
          <div className="astra-usage-chart-stage">
            <svg
              viewBox={`0 0 ${chartWidth} ${chartHeight}`}
              className="astra-usage-chart-svg"
              role="img"
              tabIndex={0}
              aria-label={
                zh ? `按${effectiveDimension === 'provider' ? '供应商' : '模型'}显示最近 ${props.windowDays} 天用量的面积图` : `Area chart by ${effectiveDimension === 'provider' ? 'provider' : 'model'} for the last ${props.windowDays} days`
              }
              onPointerMove={(event) => updateHover(event.clientX, event.currentTarget)}
              onPointerLeave={() => setHoverIndex(null)}
              onKeyDown={(event) => {
                if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
                  event.preventDefault();
                  setHoverIndex((current) => {
                    const base = current ?? (event.key === 'ArrowRight' ? -1 : pointCount);
                    return Math.max(0, Math.min(pointCount - 1, base + (event.key === 'ArrowRight' ? 1 : -1)));
                  });
                } else if (event.key === 'Escape') {
                  setHoverIndex(null);
                }
              }}
              onFocus={() => {
                if (hoverIndex === null && pointCount > 0) setHoverIndex(pointCount - 1);
              }}
              onBlur={() => setHoverIndex(null)}
            >
              {ticks.map((fraction) => {
                const y = plotTop + plotHeight * fraction;
                return (
                  <g key={fraction}>
                    <line x1={plotLeft} x2={chartWidth - plotRight} y1={y} y2={y} className="astra-usage-chart-gridline" />
                    <text x={plotLeft - 8} y={y + 4} textAnchor="end" className="astra-usage-chart-axis-label">
                      {formatAxisValue(maximum * (1 - fraction))}
                    </text>
                  </g>
                );
              })}
              {axisIndices.map((index) => (
                <text
                  key={index}
                  x={Math.max(plotLeft + 14, Math.min(chartWidth - plotRight - 14, xAt(index)))}
                  y={chartHeight - 8}
                  textAnchor={index === 0 ? 'start' : index === pointCount - 1 ? 'end' : 'middle'}
                  className="astra-usage-chart-axis-label"
                >
                  {formatShortDate(trend.displayDates[index], language)}
                </text>
              ))}
              {trend.series.map((series) => {
                const values = series.tokens.map((_, index) => valueOf(series, index));
                const color = series.isOther ? 'var(--astra-usage-series-other)' : `var(--astra-usage-series-${colorSlots.get(series.id) ?? 1})`;
                return (
                  <g key={series.id} data-series={series.id}>
                    <path d={areaPath(values)} fill={color} fillOpacity={0.11} />
                    <path d={linePath(values)} fill="none" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
                  </g>
                );
              })}
              <path d={linePath(trend.totalTokens.map((_, index) => totalValue(index)))} fill="none" className="astra-usage-chart-total-line" strokeWidth={2} strokeDasharray="5 4" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
              {hoverIndex !== null ? (
                <>
                  <line x1={xAt(hoverIndex)} x2={xAt(hoverIndex)} y1={plotTop} y2={baselineY} className="astra-usage-chart-guide" />
                  {trend.series.map((series) => {
                    const color = series.isOther ? 'var(--astra-usage-series-other)' : `var(--astra-usage-series-${colorSlots.get(series.id) ?? 1})`;
                    return <circle key={series.id} cx={xAt(hoverIndex)} cy={yAt(valueOf(series, hoverIndex))} r={4} fill={color} stroke="var(--astra-product-panel)" strokeWidth={1.5} />;
                  })}
                  <circle cx={xAt(hoverIndex)} cy={yAt(totalValue(hoverIndex))} r={4} fill="var(--astra-product-muted)" stroke="var(--astra-product-panel)" strokeWidth={1.5} />
                </>
              ) : null}
              <rect x={plotLeft} y={plotTop} width={plotWidth} height={plotHeight} fill="transparent" />
            </svg>
            {hoverIndex !== null ? (
              <div id={tooltipId} className="astra-usage-chart-tooltip" data-side={hoverIndex > pointCount * 0.62 ? 'left' : 'right'} style={{ left: `${(xAt(hoverIndex) / chartWidth) * 100}%`, top: '24px' }} role="status">
                <strong>{formatCalendarDate(trend.displayDates[hoverIndex], language)}</strong>
                <dl>
                  <div className="astra-usage-chart-tooltip-total">
                    <dt>{zh ? '总用量' : 'Total usage'}</dt>
                    <dd>{formatValue(totalValue(hoverIndex))}</dd>
                  </div>
                  {trend.series.map((series) => {
                    const color = series.isOther ? 'var(--astra-usage-series-other)' : `var(--astra-usage-series-${colorSlots.get(series.id) ?? 1})`;
                    return (
                      <div key={series.id}>
                        <dt>
                          <i style={{ background: color }} aria-hidden="true" />
                          {seriesLabel(series)}
                        </dt>
                        <dd>{formatValue(valueOf(series, hoverIndex))}</dd>
                      </div>
                    );
                  })}
                </dl>
              </div>
            ) : null}
          </div>
          <div className="astra-usage-chart-legend" aria-label={zh ? '图例' : 'Legend'}>
            {trend.series.map((series) => {
              const color = series.isOther ? 'var(--astra-usage-series-other)' : `var(--astra-usage-series-${colorSlots.get(series.id) ?? 1})`;
              return (
                <span key={series.id}>
                  <i style={{ background: color }} aria-hidden="true" />
                  {seriesLabel(series)}
                </span>
              );
            })}
            <span>
              <i className="astra-usage-legend-dashed" aria-hidden="true" />
              {zh ? '总用量' : 'Total'}
            </span>
          </div>
        </>
      )}
    </section>
  );
}
