import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CodexLocalUsageDay, UsageProviderAnalytics, UsageProviderHistory } from '@astra/shared';
import { CalendarBlankIcon as CalendarBlank } from '@phosphor-icons/react/dist/csr/CalendarBlank';
import { ChartBarIcon as ChartBar } from '@phosphor-icons/react/dist/csr/ChartBar';
import { ChartLineUpIcon as ChartLineUp } from '@phosphor-icons/react/dist/csr/ChartLineUp';
import { useHoverIntent } from '../../ui/useHoverIntent.js';
import { buildModelActivity, buildModelTrend, buildSevenDayTrend, buildUsageHeatmap, type UsageHeatmapCell, type UsageHeatmapModel, type UsageSevenDayTrend, type UsageTrendWindow, usageTrendWindows } from './usageChartModel.js';
import { formatCalendarDate, formatShortDate, formatSignedPercent, formatTokens, formatUsageCost, indexUsageDays, type UsageLanguage } from './usageFormat.js';
import { UsageModelAreaChart } from './UsageModelAreaChart.js';

/** AgentDesk 用量趋势：6 个月热力图 + 模型活动概览/7 日摘要 + 模型面积图。 */
export function UsageTrendPanel(props: {
  analytics: UsageProviderAnalytics;
  language: UsageLanguage;
  /** 全部供应商模式传入合并后的历史，避免组件关心跨供应商聚合细节。 */
  historyOverride?: UsageProviderHistory;
  incompleteDates?: string[];
  alternateHistory?: UsageProviderHistory;
  heatmapTitle?: string;
  heatmapSourceLabel?: string;
  heatmapSourceTitle?: string;
  chartSourceLabel?: string;
  heatmapBreakdown?: (dateKey: string) => Array<{ label: string; tokens: number }>;
}) {
  const { analytics, language } = props;
  const zh = language === 'zh-CN';
  const [windowDays, setWindowDays] = useState<UsageTrendWindow>(30);
  const today = useMemo(() => new Date(), []);
  const local = analytics.local;
  const sourceHistory = props.historyOverride ?? local.history;
  const hasHistory = Boolean(sourceHistory);
  const history = sourceHistory ?? { days: local.daily, byModel: [] };
  const incompleteDates = props.incompleteDates ?? local.incompleteDates ?? [];
  const historyDays = history.days;
  const dayIndex = useMemo(() => indexUsageDays(historyDays), [historyDays]);
  const heatmap = useMemo(() => buildUsageHeatmap(historyDays, incompleteDates, today, language), [historyDays, incompleteDates, today, language]);
  const modelTrend = useMemo(() => buildModelTrend(history, windowDays, today), [history, windowDays, today]);
  const alternateTrend = useMemo(() => (props.alternateHistory ? buildModelTrend(props.alternateHistory, windowDays, today) : undefined), [props.alternateHistory, windowDays, today]);
  const activity = useMemo(() => buildModelActivity(modelTrend), [modelTrend]);
  const sevenDay = useMemo(() => buildSevenDayTrend(history, today), [history, today]);
  const hasModels = modelTrend.series.length > 0;

  return (
    <div className="astra-usage-trend-panel">
      <div className="astra-usage-trend-top">
        <UsageHeatmapCard
          model={heatmap}
          days={dayIndex}
          incompleteDates={incompleteDates}
          breakdown={props.heatmapBreakdown}
          language={language}
          title={props.heatmapTitle ?? (zh ? '最近半年用量' : 'Last 6 months')}
          sourceLabel={props.heatmapSourceLabel ?? (zh ? '本地记录' : 'Local records')}
          sourceTitle={props.heatmapSourceTitle ?? (zh ? '仅统计本机记录；热力图按非零日用量的 P25/P50/P75/P90 分档。' : 'Local records only; levels use P25/P50/P75/P90 of non-zero daily usage.')}
        />
        {hasModels ? <UsageActivityCard activity={activity} windowDays={windowDays} language={language} /> : <UsageSevenDayCard trend={sevenDay} language={language} />}
      </div>
      <UsageModelAreaChart
        trend={modelTrend}
        alternateTrend={alternateTrend}
        windowDays={windowDays}
        windows={usageTrendWindows}
        onWindowChange={setWindowDays}
        hasHistory={hasHistory}
        language={language}
        sourceLabel={props.chartSourceLabel}
      />
    </div>
  );
}

export function UsageHeatmapCard(props: {
  model: UsageHeatmapModel;
  days: Map<string, CodexLocalUsageDay>;
  incompleteDates: string[];
  language: UsageLanguage;
  title: string;
  sourceLabel: string;
  sourceTitle?: string;
  official?: boolean;
  breakdown?: (dateKey: string) => Array<{ label: string; tokens: number }>;
}) {
  const { model, language } = props;
  const zh = language === 'zh-CN';
  const [hover, setHover] = useState<{ cell: UsageHeatmapCell; left: number; top: number } | null>(null);
  const tooltipId = useId();
  const hoverIntent = useHoverIntent<UsageHeatmapCell>((cell, element) => show(cell, element));
  const hide = useCallback(() => {
    hoverIntent.cancel();
    setHover(null);
  }, [hoverIntent]);
  const show = (cell: UsageHeatmapCell, element: HTMLElement) => {
    hoverIntent.cancel();
    if (cell.future) return;
    const rect = element.getBoundingClientRect();
    setHover({
      cell,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 292)),
      top: Math.max(8, Math.min(rect.bottom + 8, window.innerHeight - 330)),
    });
  };
  useEffect(() => {
    if (!hover) return;
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [hide, hover]);

  const hoveredDay = hover ? props.days.get(hover.cell.dateKey) : undefined;
  const breakdownRows = hover ? (props.breakdown?.(hover.cell.dateKey) ?? []) : [];
  const rows = hover
    ? [
        [zh ? 'Token' : 'Tokens', formatTokens(hover.cell.tokens, language, hover.cell.complete)] as [string, string],
        ...(hoveredDay
          ? ([
              [zh ? '未缓存' : 'Uncached', formatTokens(Math.max(0, hoveredDay.inputTokens - hoveredDay.cachedInputTokens - hoveredDay.cacheWriteInputTokens), language, hover.cell.complete)],
              [zh ? '缓存读' : 'Cache read', formatTokens(hoveredDay.cachedInputTokens, language, hover.cell.complete)],
              ...(hoveredDay.cacheWriteInputTokens > 0 ? [[zh ? '缓存写' : 'Cache write', formatTokens(hoveredDay.cacheWriteInputTokens, language, hover.cell.complete)]] : []),
              [zh ? '输出' : 'Output', formatTokens(hoveredDay.outputTokens, language, hover.cell.complete)],
              [zh ? '估算费用' : 'Estimated cost', formatUsageCost(hoveredDay, language)],
            ] as Array<[string, string]>)
          : []),
        ...breakdownRows.map((entry) => [entry.label, formatTokens(entry.tokens, language, hover.cell.complete)] as [string, string]),
        [zh ? '来源' : 'Source', props.sourceLabel] as [string, string],
      ]
    : [];

  return (
    <section className="astra-usage-card astra-usage-heatmap-card" aria-label={`${props.title} · ${props.sourceLabel}`}>
      <header className="astra-usage-card-header">
        <span className="astra-usage-card-title">
          <CalendarBlank size={18} weight="regular" aria-hidden="true" />
          <strong>{props.title}</strong>
        </span>
        <span className="astra-usage-info-chip" title={props.sourceTitle ?? props.sourceLabel}>
          <small>{zh ? '口径' : 'Source'}</small>
          <span>{props.sourceLabel}</span>
        </span>
      </header>
      <div className="astra-usage-heatmap-scroll">
        <div className="astra-usage-heatmap" role="group" aria-label={zh ? '最近半年每日用量' : 'Daily usage over the last 6 months'}>
          <div className="astra-usage-heatmap-months" style={{ gridTemplateColumns: `repeat(${model.weekCount}, var(--astra-usage-heatmap-cell))` }} aria-hidden="true">
            {model.months.map((month, index) => (
              <span key={`${index}-${month ?? 'empty'}`}>{month}</span>
            ))}
          </div>
          <div className="astra-usage-heatmap-weekdays" aria-hidden="true">
            {model.weekdays.map((weekday, index) => (
              <span key={`${index}-${weekday}`}>{weekday}</span>
            ))}
          </div>
          <div className="astra-usage-heatmap-cells" style={{ gridTemplateColumns: `repeat(${model.weekCount}, var(--astra-usage-heatmap-cell))` }}>
            {model.cells.map((cell) => (
              <span
                key={cell.dateKey}
                data-level={cell.level}
                data-future={cell.future || undefined}
                data-incomplete={!cell.complete || undefined}
                tabIndex={cell.future ? undefined : 0}
                aria-label={cell.title}
                aria-describedby={hover?.cell.dateKey === cell.dateKey ? tooltipId : undefined}
                onPointerEnter={(event) => {
                  hide();
                  if (!cell.future && event.pointerType !== 'touch' && event.buttons === 0) hoverIntent.schedule(event.currentTarget, cell);
                }}
                onPointerLeave={hide}
                onFocus={(event) => {
                  hoverIntent.cancel();
                  if (event.currentTarget.matches(':focus-visible')) show(cell, event.currentTarget);
                }}
                onClick={(event) => show(cell, event.currentTarget)}
                onBlur={hide}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') hide();
                }}
              />
            ))}
          </div>
          <div className="astra-usage-heatmap-legend" aria-hidden="true">
            <span>{zh ? '少' : 'Less'}</span>
            {[0, 1, 2, 3, 4].map((level) => (
              <i key={level} data-level={level} />
            ))}
            <span>{zh ? '多' : 'More'}</span>
          </div>
        </div>
      </div>
      {hover &&
        hover.cell &&
        createPortal(
          <div className="macos-ai-app" style={{ display: 'contents' }}>
            <div id={tooltipId} role="tooltip" className="astra-usage-tooltip" style={{ left: hover.left, top: hover.top }}>
              <strong>{formatCalendarDate(hover.cell.date, language)}</strong>
              <dl>
                {rows.map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
              {!hover.cell.complete
                ? zh
                  ? '当天统计不完整，仅显示已记录的用量。'
                  : 'Usage for this day is incomplete. Only recorded usage is shown.'
                : props.official
                  ? zh
                    ? '官方每日统计不含缓存拆分和费用。'
                    : 'Daily account statistics do not include cache breakdown or costs.'
                  : null}
            </div>
          </div>,
          document.body,
        )}
    </section>
  );
}

function UsageActivityCard(props: { activity: ReturnType<typeof buildModelActivity>; windowDays: UsageTrendWindow; language: UsageLanguage }) {
  const { activity, language } = props;
  const zh = language === 'zh-CN';
  const rows: Array<{ title: string; value: string; detail: string }> = [
    {
      title: zh ? '用量最高模型' : 'Top model',
      value: activity.topModelLabel ?? (zh ? '暂无模型记录' : 'No model records'),
      detail: activity.topModelLabel ? `${formatTokens(activity.topModelTokens, language)} Token` : zh ? '暂无可用数据' : 'No data',
    },
    {
      title: zh ? '活跃日期' : 'Active days',
      value: `${activity.activeDays} / ${props.windowDays}`,
      detail: zh ? '有 Token 记录的日期' : 'Days with token activity',
    },
    {
      title: zh ? '活跃模型' : 'Active models',
      value: `${activity.activeModels}`,
      detail: zh ? '当前范围内有用量' : 'With usage in range',
    },
    {
      title: zh ? '范围日均' : 'Range avg',
      value: `${formatTokens(activity.dailyAverage, language)} Token`,
      detail: zh ? '按选定日期范围' : 'Across selected days',
    },
  ];
  return (
    <section className="astra-usage-card astra-usage-activity-card" aria-label={zh ? '模型活动概览' : 'Model activity'}>
      <header className="astra-usage-card-header">
        <span className="astra-usage-card-title">
          <ChartBar size={18} weight="regular" aria-hidden="true" />
          <strong>{zh ? '模型活动概览' : 'Model activity'}</strong>
        </span>
        <span className="astra-usage-info-chip" title={zh ? '当前统计范围跟随下方用量图的时间窗口。' : 'The range follows the time window of the usage chart below.'}>
          <small>{zh ? '范围' : 'Range'}</small>
          <span>{zh ? `最近 ${props.windowDays} 天` : `Last ${props.windowDays} days`}</span>
        </span>
      </header>
      <div className="astra-usage-activity-rows">
        {rows.map((row) => (
          <div key={row.title} className="astra-usage-activity-row">
            <span className="astra-usage-activity-label">{row.title}</span>
            <strong>{row.value}</strong>
            <small>{row.detail}</small>
          </div>
        ))}
      </div>
    </section>
  );
}

function UsageSevenDayCard(props: { trend: UsageSevenDayTrend; language: UsageLanguage }) {
  const { trend, language } = props;
  const zh = language === 'zh-CN';
  const max = Math.max(1, ...trend.points.map((point) => point.tokens));
  const points = trend.points;
  const width = 280;
  const height = 110;
  const padX = 6;
  const padY = 10;
  const coords = points.map((point, index) => ({
    x: padX + ((width - padX * 2) * index) / Math.max(points.length - 1, 1),
    y: padY + (height - padY * 2) * (1 - point.tokens / max),
  }));
  const line = coords.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(' ');
  const changeTone = trend.isNewActivity ? 'good' : trend.changePercent === null ? 'neutral' : trend.changePercent >= 0 ? 'good' : 'warn';
  const changeText = trend.isNewActivity ? (zh ? '新增' : 'New') : trend.changePercent === null ? '--' : formatSignedPercent(trend.changePercent);
  return (
    <section className="astra-usage-card astra-usage-seven-day-card" aria-label={zh ? '最近 7 日' : 'Last 7 days'}>
      <header className="astra-usage-card-header">
        <span className="astra-usage-card-title">
          <ChartLineUp size={18} weight="regular" aria-hidden="true" />
          <strong>{zh ? '最近 7 日' : 'Last 7 days'}</strong>
        </span>
        <span className="astra-usage-change-badge" data-tone={changeTone}>
          {changeText}
        </span>
      </header>
      <div className="astra-usage-seven-day-chart">
        <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={zh ? '最近 7 日 Token 折线图' : 'Token line chart for the last 7 days'} preserveAspectRatio="none">
          {[0.25, 0.5, 0.75].map((fraction) => (
            <line key={fraction} x1={padX} x2={width - padX} y1={padY + (height - padY * 2) * fraction} y2={padY + (height - padY * 2) * fraction} className="astra-usage-chart-gridline" vectorEffect="non-scaling-stroke" />
          ))}
          <path d={line} className="astra-usage-seven-day-line" fill="none" vectorEffect="non-scaling-stroke" />
          {coords.map((point, index) => (
            <circle key={points[index].dateKey} cx={point.x} cy={point.y} r={3} className={points[index].tokens > 0 ? 'astra-usage-seven-day-dot' : 'astra-usage-seven-day-dot is-zero'}>
              <title>{`${formatShortDate(points[index].date, language)} · ${formatTokens(points[index].tokens, language)} Token`}</title>
            </circle>
          ))}
        </svg>
        <div className="astra-usage-seven-day-dates" aria-hidden="true">
          {points.map((point) => (
            <span key={point.dateKey}>{formatShortDate(point.date, language)}</span>
          ))}
        </div>
      </div>
      <div className="astra-usage-seven-day-summary">
        <span>
          <strong>{formatTokens(trend.total, language)}</strong>
          <small>{zh ? '总量' : 'total'}</small>
        </span>
        <span>
          <small>{zh ? `日均 ${formatTokens(trend.average, language)}` : `avg ${formatTokens(trend.average, language)}`}</small>
        </span>
      </div>
    </section>
  );
}

export function WindowControl(props: { windowDays: UsageTrendWindow; windows: readonly UsageTrendWindow[]; onChange: (window: UsageTrendWindow) => void; language: UsageLanguage }) {
  const zh = props.language === 'zh-CN';
  return (
    <span className="astra-usage-window-control" role="group" aria-label={zh ? '趋势时间范围' : 'Trend time range'}>
      {props.windows.map((option) => (
        <button className="astra-usage-segmented-button" key={option} type="button" aria-pressed={props.windowDays === option} onClick={() => props.onChange(option)}>
          {zh ? `${option} 天` : `${option}d`}
        </button>
      ))}
    </span>
  );
}
