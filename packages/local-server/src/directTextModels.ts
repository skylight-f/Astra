import { generateConfiguredModelText, modelRef, parseModelRef, type AntigravityRuntimeDriver, type AgentImageInput } from '@astra/ai-runtime';
import type { InputSuggestionModelOption } from '@astra/shared';
import type { FastifyInstance } from 'fastify';
import type { ModelConnectionService } from './modelConnectionService.js';
import type { CodexTextGenerationOptions, createCodexTextPool } from './gitCommitCodexGeneration.js';

/** 独立文本通路只消费已配置的凭据与当前授权目录，不从普通会话能力推断。 */
export type DirectCodeBuddy = Pick<AntigravityRuntimeDriver, 'readAccount' | 'readAvailableModels' | 'generateCodeBuddyText'>;
export type DirectTextModelOption = InputSuggestionModelOption & { sourceId: string; sourceName: string; model: string; displayName: string };
export function codeBuddyDirectTextModels(driver: DirectCodeBuddy | null, selectedRef?: string): DirectTextModelOption[] {
  if (driver?.readAccount().status !== 'ready') return [];
  const seen = new Set<string>();
  return driver.readAvailableModels().flatMap((model) => {
    const id = modelRef('codebuddy', model.id);
    if (!model.id || seen.has(id) || (selectedRef && id !== selectedRef)) return [];
    seen.add(id);
    return [{ id, model: model.id, label: `CodeBuddy · ${model.name || model.id}（当前授权账号）`, sourceId: 'codebuddy', accountScope: 'active-runtime' as const, sourceName: 'CodeBuddy', displayName: model.name || model.id }];
  });
}

export type DirectTextCatalog = { items: Array<DirectTextModelOption & { defaultReasoningEffort?: string }>; warning: string; codexLoginRequired?: boolean };
type LoadBaseCatalog = (ref?: string, purpose?: 'agent' | 'text', source?: 'codex' | 'custom') => Promise<DirectTextCatalog>;
export function createDirectTextCatalog(options: { loadBase: LoadBaseCatalog; codeBuddy: () => DirectCodeBuddy | null; readOnly: () => boolean }) {
  return async (selectedModelRef?: string): Promise<DirectTextCatalog> => {
    if (options.readOnly()) return { items: [], warning: '只读模式下无法连接模型。' };
    if (selectedModelRef && parseModelRef(selectedModelRef)?.sourceId === 'codebuddy') return { items: codeBuddyDirectTextModels(options.codeBuddy(), selectedModelRef), warning: '' };
    const base = await options.loadBase(selectedModelRef, 'text');
    return { ...base, items: [...base.items, ...(!selectedModelRef ? codeBuddyDirectTextModels(options.codeBuddy()) : [])] };
  };
}

/** 不改变已保存的自动策略：自进化只接受原有 API 文本；操作模型仍要求现有 agent 能力、不允许纯生图。 */
export function registerDirectTextPurposeRoutes(options: { server: FastifyInstance; loadBase: LoadBaseCatalog; readOnly: () => boolean }): void {
  options.server.get('/api/evolution/models', async () => (options.readOnly() ? { items: [], warning: '只读模式下无法连接模型。' } : options.loadBase(undefined, 'text', 'custom')));
  options.server.get('/api/operation-models', async () => {
    if (options.readOnly()) return { items: [], warning: '只读模式下无法连接模型。' };
    const [agent, apiText] = await Promise.all([options.loadBase(undefined, 'agent'), options.loadBase(undefined, 'text', 'custom')]);
    const ids = new Set(apiText.items.map((item) => item.id));
    return { ...agent, items: agent.items.filter((item) => item.sourceId === 'codex' || ids.has(item.id)) };
  });
}

/** 配置连接必须包含完整 connectionId:modelId；只读选中的密钥，且不将生图模型用于文本。 */
export async function resolveConfiguredDirectTextModel(service: Pick<ModelConnectionService, 'loadRuntimeConnections'>, ref: string) {
  const parsed = parseModelRef(ref);
  if (!parsed || ['codebuddy', 'codex'].includes(parsed.sourceId)) return undefined;
  const connections = await service.loadRuntimeConnections(ref);
  const connection = connections.find((entry) => entry.enabled && entry.apiKey && entry.id === parsed.sourceId);
  const model = connection?.models.find((entry) => entry.enabled && entry.protocolFamily !== 'openai_images' && modelRef(connection.id, entry.id) === ref);
  return connection?.apiKey && model ? { connection, model, apiKey: connection.apiKey } : undefined;
}

/** 为一个有界请求（含多个图谱批次）固定当前授权身份，切换后不将余下资料发送给新账号。 */
export function pinCodeBuddyTextAccount(ref: string, getDriver: () => DirectCodeBuddy | null): () => DirectCodeBuddy | null {
  if (parseModelRef(ref)?.sourceId !== 'codebuddy') return getDriver;
  const driver = getDriver();
  const id = driver?.readAccount().account?.id ?? null;
  return () => (driver && getDriver() === driver && (driver.readAccount().account?.id ?? null) === id && driver.readAccount().status === 'ready' ? driver : null);
}

/** 对当前已授权模型进行一次显式生成。准备资料时与返回时重新核对授权账号，不切账号、不重试。 */
export async function generateCodeBuddyDirectText(options: {
  codeBuddy(): DirectCodeBuddy | null;
  ref: string;
  system: string;
  prepare: (supportsImages: boolean) => Promise<{ prompt: string; images: AgentImageInput[] }>;
  signal: AbortSignal;
  onUsage?: Parameters<DirectCodeBuddy['generateCodeBuddyText']>[0]['onUsage'];
  unavailable(): Error;
}): Promise<string> {
  const driver = options.codeBuddy();
  const model = codeBuddyDirectTextModels(driver, options.ref)[0];
  if (!driver || !model) throw options.unavailable();
  const accountId = driver.readAccount().account?.id ?? null;
  const assertCurrent = () => {
    options.signal.throwIfAborted();
    if (options.codeBuddy() !== driver || (driver.readAccount().account?.id ?? null) !== accountId || !codeBuddyDirectTextModels(driver, options.ref).length) throw options.unavailable();
  };
  const text = await driver.generateCodeBuddyText({
    model: model.model,
    system: options.system,
    signal: options.signal,
    onUsage: options.onUsage,
    prepare: async (supportsImages) => {
      assertCurrent();
      const input = await options.prepare(supportsImages);
      assertCurrent();
      return input;
    },
  });
  assertCurrent();
  return text;
}

/** 共享老板分析和本机知识问答/图谱的精确选择和执行，保持各入口独立线程池与资料复验。 */
export async function generateDirectText(options: {
  modelId: string;
  loadModels(ref: string): Promise<readonly InputSuggestionModelOption[]>;
  modelConnections: Pick<ModelConnectionService, 'loadRuntimeConnections'>;
  codeBuddy(): DirectCodeBuddy | null;
  codexPool: Pick<ReturnType<typeof createCodexTextPool>, 'generate'>;
  codexOptions(): CodexTextGenerationOptions;
  system: string;
  text: string;
  signal: AbortSignal;
  codexTimeoutMs: number;
  apiTimeoutMs: number;
  maxTokens: number;
  chooseLowestEffort?: boolean;
  verifySources?: () => void;
  unavailable(): Error;
}): Promise<string> {
  const isCodeBuddy = parseModelRef(options.modelId)?.sourceId === 'codebuddy';
  const initialDriver = isCodeBuddy ? options.codeBuddy() : null;
  const initialAccount = initialDriver?.readAccount().account?.id ?? null;
  const selected = (await options.loadModels(options.modelId)).find(({ id }) => id === options.modelId);
  if (isCodeBuddy && (!initialDriver || options.codeBuddy() !== initialDriver || (initialDriver.readAccount().account?.id ?? null) !== initialAccount)) throw options.unavailable();
  if (!selected) throw options.unavailable();
  options.signal.throwIfAborted();
  const check = () => {
    options.signal.throwIfAborted();
    options.verifySources?.();
  };
  const effort = options.chooseLowestEffort ? ['none', 'off', 'minimal', 'low', 'medium', 'high'].find((level) => selected.supportedReasoningEfforts?.includes(level)) : undefined;
  if (options.modelId.startsWith('codex:')) {
    check();
    return (await options.codexPool.generate({ modelRef: options.modelId, system: options.system, prompt: options.text, effort }, { ...options.codexOptions(), signal: options.signal, timeoutMs: options.codexTimeoutMs, stopOnRetry: true }))
      .text;
  }
  if (isCodeBuddy) {
    return generateCodeBuddyDirectText({
      codeBuddy: options.codeBuddy,
      ref: options.modelId,
      system: options.system,
      signal: options.signal,
      unavailable: options.unavailable,
      prepare: async () => {
        check();
        return { prompt: options.text, images: [] };
      },
    });
  }
  const resolved = await resolveConfiguredDirectTextModel(options.modelConnections, options.modelId);
  if (!resolved) throw options.unavailable();
  check();
  return generateConfiguredModelText({
    ...resolved,
    system: options.system,
    text: options.text,
    effort,
    maxTokens: Math.min(resolved.model.maxTokens, options.maxTokens),
    timeoutMs: options.apiTimeoutMs,
    maxRetries: 0,
    signal: options.signal,
  });
}
