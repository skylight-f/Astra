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

export function trackEvolutionEvent(name: string, detail: Record<string, unknown> = {}, options: { category?: string; kind?: EvolutionEventDraft['kind']; outcome?: 'success' | 'failed'; durationMs?: number; message?: string } = {}): void {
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
  };
  if (options.message) event.message = options.message;
  queue.push(event);
  if (queue.length >= maxBatchSize) void flushEvolutionTelemetry();
  else scheduleFlush();
}

/** 用户可见错误进入自进化错误聚类，只保留错误码和操作身份，不含错误正文。 */
export function trackEvolutionUiError(input: { code?: string | null; operation?: string | null; title?: string | null; category?: string }): void {
  if (!sink) return;
  const code = input.code?.trim() || 'unknown';
  const operation = input.operation?.trim() || 'unknown';
  const event: EvolutionEventDraft = {
    kind: 'error',
    category: input.category ?? 'ui',
    name: 'ui.error',
    severity: 'error',
    source: 'renderer',
    message: `${code}: ${operation}`,
    detail: {
      code,
      operation,
      ...(input.title ? { title: input.title.slice(0, 80) } : {}),
    },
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
