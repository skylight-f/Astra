import type { EvolutionEventDraft } from './evolutionContracts.js';

/**
 * Renderer 行为埋点只发送离散、语义化的操作结果；不采集正文、路径或键盘内容。
 * 队列批量发送并使用匿名窗口会话 ID，关闭开关时服务端直接丢弃。
 */
let sink: ((events: EvolutionEventDraft[]) => Promise<unknown>) | null = null;
let queue: EvolutionEventDraft[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let sessionIdentity: string | null = null;

const flushDelayMs = 5_000;
const maxBatchSize = 20;

function sessionId(): string {
  if (sessionIdentity) return sessionIdentity;
  const random = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  sessionIdentity = `renderer_${random}`;
  return sessionIdentity;
}

function scheduleFlush(): void {
  if (flushTimer !== null) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushEvolutionTelemetry();
  }, flushDelayMs);
}

export function setEvolutionTelemetrySink(next: ((events: EvolutionEventDraft[]) => Promise<unknown>) | null): void {
  sink = next;
  if (sink && queue.length > 0) void flushEvolutionTelemetry();
}

export async function flushEvolutionTelemetry(): Promise<void> {
  if (!sink || queue.length === 0) return;
  const batch = queue.slice(0, maxBatchSize);
  queue = queue.slice(batch.length);
  try {
    await sink(batch);
  } catch {
    // 埋点失败不影响业务，也不做无限重试；下个批次继续。
  }
  if (queue.length > 0) scheduleFlush();
}

export function trackEvolutionEvent(
  name: string,
  detail: Record<string, unknown> = {},
  options: { category?: string; kind?: EvolutionEventDraft['kind']; outcome?: 'success' | 'failed'; durationMs?: number; message?: string; projectId?: string } = {},
): void {
  if (!sink) return;
  const payload: Record<string, unknown> = { ...detail };
  if (options.outcome) payload.outcome = options.outcome;
  if (options.durationMs !== undefined && Number.isFinite(options.durationMs) && options.durationMs >= 0) payload.durationMs = Math.round(options.durationMs);
  const event: EvolutionEventDraft = {
    kind: options.kind ?? 'behavior',
    category: options.category ?? name.split('.')[0] ?? 'general',
    name,
    severity: options.outcome === 'failed' ? 'warning' : 'info',
    source: 'renderer',
    detail: payload,
    sessionId: sessionId(),
    occurredAt: new Date().toISOString(),
    ...(options.projectId ? { projectId: options.projectId } : {}),
  };
  if (options.message) event.message = options.message;
  queue.push(event);
  if (queue.length >= maxBatchSize) void flushEvolutionTelemetry();
  else scheduleFlush();
}

/** 仅保留可聚类的错误码和 API 类别，不记录标题、对象 ID、查询参数或错误正文。 */
export function trackEvolutionUiError(input: { code?: string | null; operation?: string | null; category?: 'network' | 'ui' }): void {
  if (!sink) return;
  const structuredCode = input.code?.trim() ?? '';
  const code = /^[A-Z][A-Z0-9_]{1,63}$/u.test(structuredCode) ? structuredCode : 'unknown';
  const structuredOperation = input.operation?.trim() ?? '';
  const api = /^(?:(GET|POST|PUT|PATCH|DELETE|HEAD)\s+)?(\/api\/[a-z][a-z-]{0,39})(?:[/?]|$)/u.exec(structuredOperation);
  const operation = api ? [api[1], api[2]].filter(Boolean).join(' ') : /^[a-zA-Z][\w.-]{0,63}$/u.test(structuredOperation) ? structuredOperation : 'unknown';
  const event: EvolutionEventDraft = {
    kind: 'error',
    category: input.category ?? 'ui',
    name: 'ui.error',
    severity: 'error',
    source: 'renderer',
    message: `${code}: ${operation}`,
    detail: { code, operation },
    sessionId: sessionId(),
    occurredAt: new Date().toISOString(),
  };
  queue.push(event);
  if (queue.length >= maxBatchSize) void flushEvolutionTelemetry();
  else scheduleFlush();
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    void flushEvolutionTelemetry();
  });
}
