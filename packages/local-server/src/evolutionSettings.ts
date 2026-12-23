/** 进化分析的本地策略，默认只在本机采集与聚合，不向外部服务上传。 */
export interface EvolutionSettings {
  enabled: boolean;
  errorCaptureEnabled: boolean;
  behaviorCaptureEnabled: boolean;
  /** 原始事件保留天数。 */
  retentionDays: number;
  /** 定时分析间隔小时数。 */
  analysisIntervalHours: number;
  /** 错误聚类生成修复建议所需的最小出现次数。 */
  minErrorCount: number;
  /** 单轮分析最多新增或更新多少条提案，避免建议疲劳。 */
  maxProposalsPerRun: number;
  /** 显式开启后才把新建提案的聚合证据发送给所选模型做根因归纳。 */
  aiEnrichmentEnabled: boolean;
  /** 与设置页模型选择器共用的模型引用；空值表示未选择。 */
  aiModelRef: string;
  lastAnalysisAt: string | null;
}

export const evolutionSettingsKey = 'evolution.settings';

export const defaultEvolutionSettings: EvolutionSettings = {
  enabled: true,
  errorCaptureEnabled: true,
  behaviorCaptureEnabled: true,
  retentionDays: 30,
  analysisIntervalHours: 24,
  minErrorCount: 3,
  maxProposalsPerRun: 8,
  aiEnrichmentEnabled: false,
  aiModelRef: '',
  lastAnalysisAt: null,
};

function boundedNumber(value: unknown, fallback: number, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(minimum, Math.min(maximum, Math.round(value)));
}

/** 读取旧版本或手工修改的设置时补齐默认值并限制范围。 */
export function normalizeEvolutionSettings(value: unknown): EvolutionSettings {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const lastAnalysisAt = typeof raw.lastAnalysisAt === 'string' && Number.isFinite(Date.parse(raw.lastAnalysisAt)) ? new Date(raw.lastAnalysisAt).toISOString() : null;
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : defaultEvolutionSettings.enabled,
    errorCaptureEnabled: typeof raw.errorCaptureEnabled === 'boolean' ? raw.errorCaptureEnabled : defaultEvolutionSettings.errorCaptureEnabled,
    behaviorCaptureEnabled: typeof raw.behaviorCaptureEnabled === 'boolean' ? raw.behaviorCaptureEnabled : defaultEvolutionSettings.behaviorCaptureEnabled,
    retentionDays: boundedNumber(raw.retentionDays, defaultEvolutionSettings.retentionDays, 1, 365),
    analysisIntervalHours: boundedNumber(raw.analysisIntervalHours, defaultEvolutionSettings.analysisIntervalHours, 1, 24 * 30),
    minErrorCount: boundedNumber(raw.minErrorCount, defaultEvolutionSettings.minErrorCount, 1, 1000),
    maxProposalsPerRun: boundedNumber(raw.maxProposalsPerRun, defaultEvolutionSettings.maxProposalsPerRun, 1, 50),
    aiEnrichmentEnabled: typeof raw.aiEnrichmentEnabled === 'boolean' ? raw.aiEnrichmentEnabled : defaultEvolutionSettings.aiEnrichmentEnabled,
    aiModelRef: typeof raw.aiModelRef === 'string' ? raw.aiModelRef.trim().slice(0, 300) : defaultEvolutionSettings.aiModelRef,
    lastAnalysisAt,
  };
}
