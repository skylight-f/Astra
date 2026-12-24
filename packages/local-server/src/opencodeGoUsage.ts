import { isOfficialOpenCodeGoConnection, type ModelConnectionRecord } from '@astra/ai-runtime';
import type { OpenCodeGoAccountUsage, OpenCodeGoUsageWindow } from '@astra/shared';

/** 官方额度接口与推理网关同源；只接受官方 HTTPS 地址，避免把订阅密钥发给第三方中转。 */
const opencodeGoUsageUrl = 'https://opencode.ai/inference/go/v1/usage';

/** 官方 JSON 对象字段的读取边界。 */
function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** 单个限额窗口：百分比必须在 0 到 100 之间，非法值不能冒充零额度。 */
function parseWindow(value: unknown): OpenCodeGoUsageWindow | null {
  const item = record(value);
  if (!item) return null;
  const percent = item.percent;
  if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0 || percent > 100) return null;
  const status = item.status === 'ok' || item.status === 'rate-limited' ? item.status : 'unknown';
  const resetsAt = typeof item.resetsAt === 'string' && Number.isFinite(Date.parse(item.resetsAt)) ? new Date(item.resetsAt).toISOString() : null;
  return { status, usedPercent: percent, resetsAt };
}

/** 响应必须至少包含一个合法窗口；缺失的窗口保持为空，不推断为 0。 */
function parseUsage(value: unknown): Pick<OpenCodeGoAccountUsage, 'rolling' | 'weekly' | 'monthly'> {
  const usage = record(record(value)?.usage);
  if (!usage) throw new Error('额度响应缺少 usage 字段。');
  const rolling = parseWindow(usage.rolling);
  const weekly = parseWindow(usage.weekly);
  const monthly = parseWindow(usage.monthly);
  if (!rolling && !weekly && !monthly) throw new Error('额度响应没有可读取的限额窗口。');
  return { rolling, weekly, monthly };
}

/** 官方用量查询共用缓存和在途请求；只读取订阅额度，不发起生成请求。 */
export function createOpenCodeGoUsageService(options: {
  /** 当前连接清单，删除或更换凭据后不沿用旧账户数据。 */
  connections(): ModelConnectionRecord[];
  /** 从现有 SecretStore 读取指定连接的密钥，不返回给界面。 */
  readApiKey(connectionId: string): Promise<string | null | undefined>;
  /** 使用宿主时钟记录刷新时间。 */
  now(): string;
  /** 沿用宿主网络实现。 */
  fetch?: typeof fetch;
}) {
  /** 缓存身份包含配置修订；密钥轮换会更新该修订。 */
  const cache = new Map<string, { revision: string; snapshot: OpenCodeGoAccountUsage }>();
  /** 相同配置的重复刷新合并，配置改变时等待旧请求退出。 */
  const active = new Map<string, Promise<void>>();
  /** 关闭宿主时中止网络并等待任务退出。 */
  const controller = new AbortController();
  /** 复用模型连接的网络实现。 */
  const fetcher = options.fetch ?? fetch;
  const emptySnapshot: OpenCodeGoAccountUsage = { rolling: null, weekly: null, monthly: null, checkedAt: null, stale: true, error: null };

  /** 被动读取仅访问内存，过期数据保留原值并标记陈旧。 */
  function read(connection: ModelConnectionRecord): OpenCodeGoAccountUsage | undefined {
    if (!connection.enabled || !isOfficialOpenCodeGoConnection(connection)) return undefined;
    const entry = cache.get(connection.id);
    const snapshot = entry?.revision === connection.updatedAt ? entry.snapshot : undefined;
    if (!snapshot) return { ...emptySnapshot };
    return { ...snapshot, stale: snapshot.stale || Date.parse(options.now()) - Date.parse(snapshot.checkedAt!) >= 10 * 60_000 };
  }

  /** 凭据仅发往固定官方来源；拒绝重定向和响应正文中的错误泄漏。 */
  async function request(apiKey: string): Promise<unknown> {
    const response = await fetcher(opencodeGoUsageUrl, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  /** 失败保留上次成功读取的窗口，只记录安全摘要和刷新时间。 */
  async function refresh(connection: ModelConnectionRecord): Promise<void> {
    const previous = read(connection)!;
    let snapshot: OpenCodeGoAccountUsage;
    try {
      const apiKey = await options.readApiKey(connection.id);
      if (!apiKey) throw new Error('未配置 OpenCode Go API Key');
      snapshot = { ...parseUsage(await request(apiKey)), checkedAt: options.now(), stale: false, error: null };
    } catch {
      snapshot = { ...previous, checkedAt: options.now(), stale: true, error: 'OpenCode Go 额度查询失败，请检查订阅密钥或稍后刷新。' };
    }
    if (!controller.signal.aborted && options.connections().some((current) => current.id === connection.id && current.enabled && current.updatedAt === connection.updatedAt && isOfficialOpenCodeGoConnection(current))) {
      cache.set(connection.id, { revision: connection.updatedAt, snapshot });
    }
  }

  return {
    read,
    /** 菜单栏主动刷新和后台周期刷新共用节流，不依赖 Codex 登录。 */
    async refreshDue(maxAgeMs = 10 * 60_000): Promise<void> {
      const connections = options.connections().filter((connection) => connection.enabled && isOfficialOpenCodeGoConnection(connection));
      for (const id of cache.keys()) if (!connections.some((connection) => connection.id === id)) cache.delete(id);
      await Promise.all(
        connections.map(async (connection) => {
          const pending = active.get(connection.id);
          if (pending) return pending;
          const snapshot = read(connection)!;
          if (controller.signal.aborted || (snapshot.checkedAt && Date.parse(options.now()) - Date.parse(snapshot.checkedAt) < maxAgeMs)) return;
          const job = refresh(connection).finally(() => active.delete(connection.id));
          active.set(connection.id, job);
          await job;
        }),
      );
    },
    /** 等待已发出的查询退出，关闭后不再更新缓存。 */
    async dispose(): Promise<void> {
      controller.abort();
      await Promise.allSettled(active.values());
    },
  };
}
