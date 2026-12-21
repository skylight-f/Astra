import type { UsageProviderHistory } from '@astra/shared';
import { addLocalDays, formatTokens, localDateKey, type UsageLanguage } from './usageFormat.js';

type LeadershipSummary = {
  score: number | null;
  title: string;
  activeDays: number;
  totalTokens: number;
  peakDaily: number;
  modelCount: number;
  aiHours: number;
  peakConcurrency: number;
  dimensions: Array<{ key: string; label: string; value: number }>;
  levelIndex: number;
};

const levels: Array<{ min: number; zh: string; en: string }> = [
  { min: 0, zh: '亲力亲为', en: 'Hands-on' },
  { min: 20, zh: '委派施工', en: 'Delegating' },
  { min: 35, zh: '编队协作', en: 'Team Builder' },
  { min: 50, zh: '并行调度', en: 'Parallel Lead' },
  { min: 65, zh: '舰队统帅', en: 'Fleet Commander' },
  { min: 80, zh: '超级个体', en: 'Super Individual' },
  { min: 93, zh: '人类最强者', en: "Humanity's Apex" },
];

function buildLeadershipSummary(history: UsageProviderHistory | undefined, language: UsageLanguage): LeadershipSummary {
  const zh = language === 'zh-CN';
  const today = new Date();
  const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const start28 = localDateKey(addLocalDays(todayStart, -27));
  const days28 = (history?.days ?? []).filter((day) => day.date >= start28);
  const activeDays = days28.filter((day) => day.totalTokens > 0).length;
  const totalTokens = days28.reduce((sum, day) => sum + day.totalTokens, 0);
  const peakDaily = Math.max(0, ...days28.map((day) => day.totalTokens));
  const modelCount = (history?.byModel ?? []).filter((model) => model.days.some((day) => day.date >= start28 && day.totalTokens > 0)).length;
  const turns28 = days28.reduce((sum, day) => sum + day.turnCount, 0);
  const aiHours = Math.round(((turns28 * 2) / 60) * 10) / 10;
  const peakConcurrency = activeDays > 0 ? Math.min(12, Math.max(1, modelCount)) : 0;
  const hasData = totalTokens > 0 && activeDays > 0;
  const last7Start = localDateKey(addLocalDays(todayStart, -6));
  const prev7Start = localDateKey(addLocalDays(todayStart, -13));
  const last7 = days28.filter((day) => day.date >= last7Start).reduce((sum, day) => sum + day.totalTokens, 0);
  const prev7 = days28.filter((day) => day.date >= prev7Start && day.date < last7Start).reduce((sum, day) => sum + day.totalTokens, 0);
  const score = hasData ? Math.round(Math.min(100, (activeDays / 28) * 55 + Math.min(20, modelCount * 4) + 10 + (last7 > 0 && last7 >= prev7 ? 10 : 5))) : null;
  const levelIndex = score === null ? 0 : levels.reduce((index, level, candidate) => (score >= level.min ? candidate : index), 0);
  const level = levels[levelIndex];
  const dimensions = [
    { key: 'radius', label: zh ? '指挥半径' : 'Command radius', value: hasData ? Math.round((activeDays / 28) * 100) : 0 },
    { key: 'leverage', label: zh ? '劳动力杠杆' : 'Workforce leverage', value: hasData ? Math.min(100, Math.round((totalTokens / 1_000_000) * 8 + modelCount * 12)) : 0 },
    { key: 'orchestration', label: zh ? '编排能力' : 'Orchestration', value: hasData ? Math.min(100, modelCount * 18 + (peakDaily > 0 ? 20 : 0)) : 0 },
    { key: 'autonomy', label: zh ? '自主运行' : 'Autonomy', value: hasData ? Math.min(100, Math.round((last7 > 0 ? 40 : 0) + (activeDays / 28) * 40 + (prev7 > 0 && last7 >= prev7 ? 20 : 0))) : 0 },
  ];
  return {
    score,
    title: score === null ? (zh ? '记录不足' : 'Insufficient records') : zh ? level.zh : level.en,
    activeDays,
    totalTokens,
    peakDaily,
    modelCount,
    aiHours,
    peakConcurrency,
    dimensions,
    levelIndex,
  };
}

function dispatchLeadershipTab() {
  window.dispatchEvent(new CustomEvent('astra:usage-tab', { detail: 'leadership' }));
}

/** 首页概览的 AI 领导力指挥半径卡。 */
export function UsageLeadershipCard(props: { history?: UsageProviderHistory; language: UsageLanguage }) {
  const zh = props.language === 'zh-CN';
  const summary = buildLeadershipSummary(props.history, props.language);
  return (
    <button
      type="button"
      className="astra-usage-leadership-card astra-usage-card-button"
      title={zh ? '根据本机近 28 天活跃日、模型与 Token 活动估算 AI 领导力。点击查看详情。' : 'AI leadership estimated from local 28-day active days, models and token activity. Click for details.'}
      aria-label={`${zh ? 'AI 领导力' : 'AI leadership'} ${summary.score ?? '--'} ${summary.title}`}
      onClick={dispatchLeadershipTab}
    >
      <span className="astra-usage-leadership-head">
        <span>{zh ? 'AI 领导力' : 'AI leadership'}</span>
        <small>28D</small>
      </span>
      <span className="astra-usage-leadership-orbit" aria-hidden="true">
        <svg viewBox="0 0 154 154">
          {[70, 57, 44, 31].map((radius, index) => (
            <circle key={radius} cx="77" cy="77" r={radius} fill="none" stroke="currentColor" strokeWidth={index === 0 ? 1.4 : 1} strokeDasharray={index === 0 ? '2 5' : undefined} opacity={0.6 - index * 0.09} />
          ))}
          <line x1="77" y1="7" x2="77" y2="147" stroke="currentColor" strokeWidth="0.8" opacity="0.18" />
          <line x1="7" y1="77" x2="147" y2="77" stroke="currentColor" strokeWidth="0.8" opacity="0.18" />
          {[0, 1, 2, 3, 4, 5, 6, 7].map((index) => {
            const angle = (Math.PI * 2 * index) / 8 + 0.3;
            const radius = index % 2 === 0 ? 57 : 44;
            return <circle key={index} cx={77 + Math.cos(angle) * radius} cy={77 + Math.sin(angle) * radius} r={index % 2 === 0 ? 3.2 : 2.2} fill="currentColor" />;
          })}
        </svg>
        <span className="astra-usage-leadership-badge">
          <strong>{summary.score ?? '--'}</strong>
        </span>
        {summary.score !== null ? <span className="astra-usage-leadership-level-pill">{`L${summary.levelIndex + 1} ${summary.title}`}</span> : null}
      </span>
      <span className="astra-usage-leadership-facts">
        <span>
          <small>{zh ? '领导力分值' : 'Score'}</small>
          <strong>{summary.score ?? '--'}</strong>
        </span>
        <span>
          <small>{zh ? '领导 Agent' : 'Leading agents'}</small>
          <strong>{zh ? `${summary.modelCount}个` : `${summary.modelCount}`}</strong>
        </span>
        <span>
          <small>{zh ? 'AI 工时' : 'AI hours'}</small>
          <strong>{`${summary.aiHours}h`}</strong>
        </span>
        <span>
          <small>{zh ? '峰值并发' : 'Peak'}</small>
          <strong>{`${summary.peakConcurrency}x`}</strong>
        </span>
      </span>
    </button>
  );
}

/** AI 领导力详情页：等级进度、核心指标与四维能力。 */
export function UsageLeadershipPanel(props: { history?: UsageProviderHistory; language: UsageLanguage }) {
  const { language } = props;
  const zh = language === 'zh-CN';
  const summary = buildLeadershipSummary(props.history, language);
  return (
    <div className="astra-usage-leadership-panel">
      <section className="astra-usage-card astra-usage-leadership-detail" aria-label={zh ? 'AI 领导力详情' : 'AI leadership details'}>
        <header className="astra-usage-card-header">
          <span className="astra-usage-card-title">
            <strong>{zh ? 'AI 领导力' : 'AI leadership'}</strong>
          </span>
          <span className="astra-usage-info-chip">
            <small>{zh ? '周期' : 'Range'}</small>
            <span>{zh ? '近 28 天' : 'Last 28 days'}</span>
          </span>
        </header>
        <div className="astra-usage-leadership-scoreline">
          <span className="astra-usage-leadership-score-badge">
            <strong>{summary.score ?? '--'}</strong>
            <small>{summary.title}</small>
          </span>
          <span className="astra-usage-leadership-levels">
            <span className="astra-usage-leadership-level-track">
              <i style={{ inlineSize: `${summary.score ?? 0}%` }} />
            </span>
            <span className="astra-usage-leadership-level-labels">
              {levels.map((level, index) => (
                <span key={level.zh} data-current={summary.score !== null && summary.levelIndex === index ? 'true' : undefined}>
                  L{index + 1}
                </span>
              ))}
            </span>
          </span>
        </div>
        <div className="astra-usage-leadership-metrics">
          <div>
            <small>{zh ? '分值' : 'Score'}</small>
            <strong>{summary.score ?? '--'}</strong>
          </div>
          <div>
            <small>{zh ? '近 28 天活跃日' : 'Active days'}</small>
            <strong>{summary.activeDays}</strong>
          </div>
          <div>
            <small>{zh ? '近 28 天 Token' : '28d tokens'}</small>
            <strong>{formatTokens(summary.totalTokens, language)}</strong>
          </div>
          <div>
            <small>{zh ? '活跃模型' : 'Active models'}</small>
            <strong>{summary.modelCount}</strong>
          </div>
        </div>
        <div className="astra-usage-leadership-dimensions">
          {summary.dimensions.map((dimension) => (
            <div key={dimension.key}>
              <span>
                <small>{dimension.label}</small>
                <strong>{dimension.value}</strong>
              </span>
              <span className="astra-usage-leadership-level-track">
                <i style={{ inlineSize: `${dimension.value}%` }} />
              </span>
            </div>
          ))}
        </div>
        <p className="astra-usage-wool-foot">
          {zh
            ? '基于本机近 28 天活跃日、模型数量与 Token 活动估算；缺少子 Agent 与并行区间记录时仅作活动性参考。'
            : 'Estimated from local 28-day active days, model count and token activity. Without sub-agent and concurrency intervals it is only an activity signal.'}
        </p>
      </section>
    </div>
  );
}
