export type EvolutionEventKind = 'error' | 'behavior' | 'performance';
export type EvolutionProposalStatus = 'pending' | 'accepted' | 'rejected' | 'dismissed' | 'verified' | 'ineffective';
export type EvolutionProposalCategory = 'error_fix' | 'interaction' | 'performance' | 'memory' | 'skill' | 'workflow' | 'config';
export type EvolutionClusterStatus = 'active' | 'ignored' | 'resolved';

export interface EvolutionTaskTarget {
  id: string;
  projectId: string;
  destination: 'details' | 'development';
}

export interface EvolutionTaskOpenResult {
  opened: boolean;
  error?: string;
}

export interface EvolutionEventDraft {
  kind: EvolutionEventKind;
  category?: string;
  name: string;
  severity?: 'info' | 'warning' | 'error' | 'critical';
  source?: string;
  message?: string;
  detail?: Record<string, unknown>;
  sessionId?: string | null;
  projectId?: string | null;
  occurredAt?: string;
}

export interface EvolutionEventRecord {
  id: string;
  kind: EvolutionEventKind;
  category: string;
  name: string;
  fingerprint: string;
  severity: 'info' | 'warning' | 'error' | 'critical';
  source: string;
  message: string;
  detail: Record<string, unknown>;
  sessionId: string | null;
  occurredAt: string;
  createdAt: string;
}

/** 事件浏览使用服务端脱敏视图，不包含原始日志、会话身份或任意正文。 */
export type EvolutionEventSeverity = 'info' | 'warning' | 'error' | 'critical';
export type EvolutionEventSource = 'renderer' | 'server' | 'unknown';
export interface EvolutionEventListItem {
  id: string;
  kind: EvolutionEventKind;
  name: string;
  category: string;
  severity: EvolutionEventSeverity;
  source: EvolutionEventSource;
  occurredAt: string;
  projectId: string | null;
  detail: Record<string, string | number | boolean | null>;
}
export interface EvolutionEventQuery {
  kind?: EvolutionEventKind;
  from?: string;
  to?: string;
  source?: EvolutionEventSource;
  severity?: EvolutionEventSeverity;
  q?: string;
  projectId?: string;
  cursor?: string;
  limit?: number;
}
export interface EvolutionEventPage {
  items: EvolutionEventListItem[];
  nextCursor: string | null;
  total: number;
}

export interface EvolutionSettings {
  enabled: boolean;
  errorCaptureEnabled: boolean;
  behaviorCaptureEnabled: boolean;
  retentionDays: number;
  analysisIntervalHours: number;
  minErrorCount: number;
  maxProposalsPerRun: number;
  aiEnrichmentEnabled: boolean;
  aiModelRef: string;
  lastAnalysisAt: string | null;
}

export interface EvolutionStats {
  eventCounts: Record<EvolutionEventKind, number>;
  eventsLast24Hours: number;
  activeClusters: number;
  pendingProposals: number;
  totalProposals: number;
}

export interface EvolutionCluster {
  id: string;
  fingerprint: string;
  kind: EvolutionEventKind;
  category: string;
  name: string;
  severity: 'info' | 'warning' | 'error' | 'critical';
  summary: string;
  count: number;
  affectedSessions: number;
  firstSeenAt: string;
  lastSeenAt: string;
  status: EvolutionClusterStatus;
  firstAnalyzedAt: string;
  lastAnalyzedAt: string;
  createdAt: string;
  updatedAt: string;
}

export type EvolutionAppliedAction =
  | {
      kind: 'task';
      taskId: string;
      taskCode?: string;
      unavailable?: boolean;
      projectId: string;
      title: string;
      createdAt: string;
    }
  | {
      kind: 'memory';
      memoryId: string;
      memoryKey: string;
      scopeKind: 'global' | 'project';
      scopeId: string;
      content: string;
      createdAt: string;
    };

export interface EvolutionProposal {
  id: string;
  dedupeKey: string;
  category: EvolutionProposalCategory;
  title: string;
  summary: string;
  rationale: string;
  recommendation: string;
  evidence: unknown[];
  impactScore: number;
  confidence: number;
  status: EvolutionProposalStatus;
  revision: number;
  clusterId: string | null;
  createdAt: string;
  updatedAt: string;
  reviewedAt: string | null;
  reviewNote: string | null;
  implementedAt: string | null;
  canMarkImplemented: boolean;
  verificationDueAt: string | null;
  verificationResult: Record<string, unknown> | null;
  appliedAction: EvolutionAppliedAction | null;
}

export interface EvolutionAnalysisRun {
  id: string;
  trigger: 'scheduled' | 'manual';
  status: 'running' | 'completed' | 'failed';
  startedAt: string;
  completedAt: string | null;
  windowStart: string;
  eventsExamined: number;
  clustersUpdated: number;
  proposalsCreated: number;
  summary: string;
  errorMessage: string | null;
}

export interface EvolutionOverview {
  settings: EvolutionSettings;
  stats: EvolutionStats;
  clusters: EvolutionCluster[];
  proposals: EvolutionProposal[];
  /** 旧后端无分页元数据时仍使用已有列表。 */
  proposalPage?: { offset: number; limit: number; total: number };
  analysisRuns: EvolutionAnalysisRun[];
  captureEnabled: boolean;
  enrichment?: { pending: string[]; failed: string[] };
}
