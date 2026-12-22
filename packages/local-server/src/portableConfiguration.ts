import { normalizeStoredModelConnections } from '@astra/ai-runtime';
import { parseJenkinsInstanceBaseUrl, parseZentaoInstanceBaseUrl } from '@astra/shared';
import { normalizeAutomationDefinition, type AutomationTaskRepository, type CreateAutomationTaskInput, type SettingRepository } from '@astra/storage';
import { jenkinsInstancesSettingKey, normalizeStoredJenkinsInstances } from './jenkinsCredentialService.js';
import { modelConnectionsSettingKey } from './modelConnectionService.js';
import { normalizeStoredRobotInstances, robotInstancesSettingKey } from './robotCredentialService.js';
import { normalizeStoredZentaoInstances, zentaoInstancesSettingKey } from './zentaoCredentialService.js';

function portableModels(value: unknown, encrypted = false) {
  return normalizeStoredModelConnections(value).map((model) => {
    delete model.pricingCredentialId;
    if (!encrypted && model.pricingUrl && new URL(model.pricingUrl).search) delete model.pricingUrl;
    model.apiKeyConfigured = false;
    return model;
  });
}

export function exportConfiguration(settings: SettingRepository, tasks: AutomationTaskRepository, encrypted = false) {
  return {
    connections: portableModels(settings.getJson(modelConnectionsSettingKey), encrypted),
    jenkins: normalizeStoredJenkinsInstances(settings.getJson(jenkinsInstancesSettingKey)),
    zentao: normalizeStoredZentaoInstances(settings.getJson(zentaoInstancesSettingKey)),
    robots: normalizeStoredRobotInstances(settings.getJson(robotInstancesSettingKey)),
    automations: tasks.list().map((task) => ({
      id: task.id,
      ...normalizeAutomationDefinition({ ...task, projectIds: [] }),
    })),
  };
}

function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new Error('配置文件中的连接、实例或自动化无效。');
}

/** 先验证整份配置。提交时重新检查本机记录，避免异步写入期间覆盖并发编辑。 */
export function planConfigurationImport(value: unknown, settings: SettingRepository, tasks: AutomationTaskRepository, encrypted = false) {
  requireValid(value && typeof value === 'object' && !Array.isArray(value));
  const source = value as Record<string, unknown>;
  const writes: Array<() => void> = [];
  let added = 0;
  let skipped = 0;

  function merge<T extends { id: string }>(field: string, key: string, normalize: (raw: unknown) => T[], identity: (item: T) => string) {
    const raw = source[field];
    requireValid(Array.isArray(raw));
    const items = normalize(raw);
    requireValid(items.length === raw.length);
    const current = settings.getJson<unknown[]>(key) ?? [];
    const existing = normalize(current);
    const ids = new Set(existing.map((item) => item.id));
    const names = new Set(existing.map(identity));
    const additions: T[] = [];
    for (const item of items) {
      requireValid(/^[a-zA-Z0-9_.:-]{1,200}$/u.test(item.id));
      const name = identity(item);
      if (ids.has(item.id) || names.has(name)) {
        skipped++;
        continue;
      }
      ids.add(item.id);
      names.add(name);
      additions.push(item);
    }
    if (!additions.length) return additions;
    added += additions.length;
    writes.push(() => {
      requireValid(JSON.stringify(settings.getJson(key) ?? []) === JSON.stringify(current));
      settings.setJson(key, [...current, ...additions]);
    });
    return additions;
  }

  // 同名供应商可分别连接不同账号，模型引用以连接 ID 为准。
  const connections = merge(
    'connections',
    modelConnectionsSettingKey,
    (raw) => portableModels(raw, encrypted),
    (item) => item.id,
  );
  const jenkins = merge('jenkins', jenkinsInstancesSettingKey, normalizeStoredJenkinsInstances, (item) => {
    requireValid(parseJenkinsInstanceBaseUrl(item.baseUrl) === item.baseUrl);
    return item.baseUrl;
  });
  const zentao = merge('zentao', zentaoInstancesSettingKey, normalizeStoredZentaoInstances, (item) => {
    const parsed = parseZentaoInstanceBaseUrl(item.host + item.basePath);
    requireValid(parsed?.host === item.host && parsed.basePath === item.basePath);
    return item.host;
  });
  const robots = merge('robots', robotInstancesSettingKey, normalizeStoredRobotInstances, (item) => {
    requireValid(!item.webhookOrigin || new URL(item.webhookOrigin).origin === item.webhookOrigin);
    return item.name.toLowerCase();
  });

  requireValid(Array.isArray(source.automations));
  const ids = new Set<string>();
  for (const entry of source.automations) {
    const input = entry as CreateAutomationTaskInput;
    const id = input?.id;
    requireValid(typeof id === 'string' && /^[a-zA-Z0-9_.:-]{1,200}$/u.test(id));
    const definition = normalizeAutomationDefinition(input);
    if (ids.has(id) || tasks.hasIdentity(id)) {
      skipped++;
      continue;
    }
    ids.add(id);
    writes.push(() => tasks.importPausedDefinition({ ...definition, id, projectIds: [] }));
  }
  return { additions: { connections, jenkins, robots, zentao }, added, paused: ids.size, skipped, apply: () => writes.forEach((write) => write()) };
}
