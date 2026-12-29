import type {
  SaveJenkinsInstanceRequest,
  JenkinsInstanceRecord,
  JenkinsInstanceVerifyResult,
  JenkinsImportableView,
  JenkinsJobParameterSchema,
  SaveRobotInstanceRequest,
  RobotInstanceRecord,
  RobotMessageSendResult,
  SaveZentaoInstanceRequest,
  ZentaoInstanceRecord,
  ZentaoInstanceVerifyResult,
  ZentaoPlanItemsRequest,
  ZentaoPlanItemsResult,
  ZentaoLinkKind,
  ZentaoSourceEditSnapshot,
  ZentaoSourceEditRequest,
  ZentaoSourceEditResult,
  ZentaoRemoteKind,
  ZentaoStoryDetail,
  ZentaoTaskSyncRequest,
  ZentaoTaskCreateRequest,
  ZentaoTaskEffortRequest,
  ZentaoTaskEffortsResult,
} from '@astra/shared';
import type {
  ModelCapabilityProbeSummary,
  ModelReasoningAuditResult,
  ModelReasoningOverrideOption,
  ModelConnectionDiagnostic,
  ModelConnectionRecord,
  ModelConnectionWebsiteIcon,
  SaveModelConnectionRequest,
  SecuritySecretsSnapshot,
  SelectablePiModel,
  ZentaoRemoteExecutionSummary,
  ZentaoRemoteItemDetail,
  ZentaoRemoteListResult,
  ZentaoRemoteProductSummary,
  ZentaoRemoteProjectSummary,
  ZentaoTaskSyncResult,
  ZentaoTaskCreateResult,
} from './integrationContracts.js';
import { jsonRequest, AstraApiError, type LocalApiTransport } from '../../transport/localApiTransport.js';
import { buildIntegrationCommandRequest, integrationClientCommandTypes } from './integrationCommandClient.js';
import { createCodeHostingClient, type CodeHostingClient } from './codeHostingClient.js';
import { codexCapabilitiesChangedEvent, notifyModelProviderAppearanceChanged } from './modelCatalogEvents.js';

/** 禅道配置或认证结果变化后，工作区重新读取同一服务端状态。 */
export const zentaoInstancesChangedEvent = 'astra-zentao-instances-changed';
/** Jenkins 实例配置变化后通知相关入口重新读取；命令执行由服务端按实例 ID 解析凭据。 */
export const jenkinsInstancesChangedEvent = 'astra-jenkins-instances-changed';
/** 机器人实例配置变化后通知相关入口重新读取；自动化执行只按实例身份使用凭据。 */
export const robotInstancesChangedEvent = 'astra-robot-instances-changed';

export interface IntegrationApiClient {
  codeHosting: CodeHostingClient;
  /** 自动识别整份价格页面，返回只读结果。 */
  refreshModelConnectionPricing: (connectionId: string) => Promise<ModelConnectionRecord>;
  loadModelConnections: () => Promise<ModelConnectionRecord[]>;
  /** 读取供应商外观摘要，不触发凭据或用量查询。 */
  loadModelConnectionAppearances: () => Promise<import('./integrationContracts.js').ModelConnectionAppearance[]>;
  /** 读取保存地址的公开标签图标，由调用方在后台解码。 */
  loadModelConnectionWebsiteIcon: (connectionId: string, faviconOnly?: boolean) => Promise<ModelConnectionWebsiteIcon | null>;
  createModelConnection: (input: SaveModelConnectionRequest) => Promise<ModelConnectionRecord>;
  updateModelConnection: (connectionId: string, input: SaveModelConnectionRequest) => Promise<ModelConnectionRecord>;
  deleteModelConnection: (connectionId: string) => Promise<void>;
  clearModelConnectionApiKey: (connectionId: string) => Promise<ModelConnectionRecord>;
  /** 用户主动查看当前连接的 API Key；不得用于列表加载或预取。 */
  revealModelConnectionApiKey: (connectionId: string) => Promise<{ apiKey: string | null }>;
  /** 该模型最近一次真实下发过的档位；没有记录时返回 null，不猜。 */
  loadModelConnectionLastSent: (connectionId: string, modelId: string) => Promise<{ effort: string | null; observedAt: string | null }>;
  /** 手工覆盖档位；传 null 表示恢复自动判定。 */
  saveModelConnectionReasoningOptions: (connectionId: string, modelId: string, input: { options: ModelReasoningOverrideOption[]; defaultId: string | null } | null) => Promise<ModelConnectionRecord>;
  /** 逐档体检：每个档位一次真实请求，只出证据不写配置。 */
  auditModelConnectionReasoningLevels: (connectionId: string, modelId: string) => Promise<ModelReasoningAuditResult>;
  refreshModelConnectionModels: (connectionId: string) => Promise<{ connection: ModelConnectionRecord; discoveredModelIds: string[]; addedModelIds: string[]; removedModelIds: string[]; checkedAt: string }>;
  probeModelConnectionModels: (connectionId: string) => Promise<ModelCapabilityProbeSummary>;
  diagnoseModelConnection: (connectionId: string) => Promise<ModelConnectionDiagnostic>;
  loadZentaoInstances: () => Promise<ZentaoInstanceRecord[]>;
  createZentaoInstance: (input: SaveZentaoInstanceRequest) => Promise<ZentaoInstanceRecord>;
  updateZentaoInstance: (instanceId: string, input: SaveZentaoInstanceRequest) => Promise<ZentaoInstanceRecord>;
  deleteZentaoInstance: (instanceId: string) => Promise<void>;
  clearZentaoInstancePassword: (instanceId: string) => Promise<ZentaoInstanceRecord>;
  /** 用户主动查看当前实例密码；不得用于列表加载或预取。 */
  revealZentaoInstancePassword: (instanceId: string) => Promise<{ password: string | null }>;
  verifyZentaoInstance: (instanceId: string) => Promise<ZentaoInstanceVerifyResult>;
  loadJenkinsInstances: () => Promise<JenkinsInstanceRecord[]>;
  createJenkinsInstance: (input: SaveJenkinsInstanceRequest) => Promise<JenkinsInstanceRecord>;
  updateJenkinsInstance: (instanceId: string, input: SaveJenkinsInstanceRequest) => Promise<JenkinsInstanceRecord>;
  deleteJenkinsInstance: (instanceId: string) => Promise<void>;
  clearJenkinsInstanceToken: (instanceId: string) => Promise<JenkinsInstanceRecord>;
  /** 用户主动查看当前实例 API Token；不得用于列表加载或预取。 */
  revealJenkinsInstanceToken: (instanceId: string) => Promise<{ token: string | null }>;
  verifyJenkinsInstance: (instanceId: string) => Promise<JenkinsInstanceVerifyResult>;
  /** 解析 Jenkins Job 链接，读取参数定义与可选值；凭据只在本地服务使用。 */
  inspectJenkinsJobParameters: (url: string) => Promise<JenkinsJobParameterSchema>;
  /** 读取 Jenkins View 下可导入的流水线列表；凭据只在本地服务使用。 */
  loadJenkinsViewJobs: (url: string) => Promise<JenkinsImportableView>;
  loadRobotInstances: () => Promise<RobotInstanceRecord[]>;
  createRobotInstance: (input: SaveRobotInstanceRequest) => Promise<RobotInstanceRecord>;
  updateRobotInstance: (instanceId: string, input: SaveRobotInstanceRequest) => Promise<RobotInstanceRecord>;
  deleteRobotInstance: (instanceId: string) => Promise<void>;
  clearRobotInstanceSigningSecret: (instanceId: string) => Promise<RobotInstanceRecord>;
  /** 用户主动查看当前实例 Webhook 地址；不得用于列表加载或预取。 */
  revealRobotInstanceWebhookUrl: (instanceId: string) => Promise<{ webhookUrl: string | null }>;
  /** 用户主动查看当前实例签名密钥；不得用于列表加载或预取。 */
  revealRobotInstanceSigningSecret: (instanceId: string) => Promise<{ signingSecret: string | null }>;
  testRobotInstance: (instanceId: string) => Promise<RobotMessageSendResult>;
  loadZentaoProjects: (instanceId: string, scope?: 'taskCreate' | 'doing') => Promise<ZentaoRemoteProjectSummary[]>;
  loadZentaoExecutions: (instanceId: string, projectId: string) => Promise<ZentaoRemoteExecutionSummary[]>;
  loadZentaoProducts: (instanceId: string) => Promise<ZentaoRemoteProductSummary[]>;
  loadZentaoItems: (instanceId: string, input: { kind: ZentaoRemoteKind; projectId: string; executionId?: string; productId?: string; query?: string; offset?: number; limit?: number }) => Promise<ZentaoRemoteListResult>;
  loadZentaoPlanItems: (instanceId: string, input: ZentaoPlanItemsRequest) => Promise<ZentaoPlanItemsResult>;
  loadZentaoMyItems: (instanceId: string, input: { kind?: ZentaoRemoteKind; query?: string; offset?: number; limit?: number }) => Promise<ZentaoRemoteListResult>;
  loadZentaoItem: (instanceId: string, kind: ZentaoRemoteKind, objectId: string) => Promise<ZentaoRemoteItemDetail>;
  loadZentaoStory: (instanceId: string, objectId: string) => Promise<ZentaoStoryDetail>;
  /** 读取可验证的原单可编辑字段，不使用本机镜像内容作为提交基准。 */
  loadZentaoSourceEdit: (instanceId: string, kind: ZentaoLinkKind, objectId: string, signal?: AbortSignal) => Promise<ZentaoSourceEditSnapshot>;
  editZentaoSource: (instanceId: string, kind: ZentaoLinkKind, objectId: string, input: ZentaoSourceEditRequest) => Promise<ZentaoSourceEditResult>;
  syncTaskToZentao: (instanceId: string, input: ZentaoTaskSyncRequest) => Promise<ZentaoTaskSyncResult>;
  /** 从表单直建禅道任务；requestId 是本次提交的稳定去重身份。 */
  createZentaoTask: (instanceId: string, input: ZentaoTaskCreateRequest, requestId: string) => Promise<ZentaoTaskCreateResult>;
  /** 读取已关联任务的禅道工时，不传任意远端身份。 */
  loadZentaoTaskEfforts: (instanceId: string, taskId: string) => Promise<ZentaoTaskEffortsResult>;
  /** 当前账号显式提交一次工时登记。 */
  recordZentaoTaskEffort: (instanceId: string, input: ZentaoTaskEffortRequest) => Promise<Pick<ZentaoTaskEffortsResult, 'task'>>;
  loadSelectablePiModels: () => Promise<SelectablePiModel[]>;
  loadSecuritySecrets: () => Promise<SecuritySecretsSnapshot>;
  saveExternalApiKey: (key: string) => Promise<SecuritySecretsSnapshot>;
  clearExternalApiKey: () => Promise<SecuritySecretsSnapshot>;
}

export function createIntegrationApiClient(transport: LocalApiTransport): IntegrationApiClient {
  /** 远端写入保留原 Envelope，结果未知时不生成第二次操作。 */
  // ponytail: 此缓存限定在客户端生命周期；跨重启恢复原命令时应读取既有耐久回执，不新增重试队列。
  const pendingIntegrationWrites = new Map<string, { signature: string; body: Promise<object> }>();
  /**
   * 保留结果未知的命令身份；只允许同一内容核对回执，不自动重放外部副作用。
   * retainOnFailure 关闭时（幂等的背景目录操作），失败即释放保留身份，
   * 下一次用户点击会构造全新命令，不再被 REPLAY_BLOCKED 卡到重启。
   */
  async function retainedCommand(key: string | null, value: object, prepare: () => Promise<object>, path: string, method: 'POST' | 'PUT' | 'DELETE', waitForLateReceipt = false, retainOnFailure = true): Promise<unknown> {
    const signature = JSON.stringify(value);
    const previous = key ? pendingIntegrationWrites.get(key) : undefined;
    if (previous && previous.signature !== signature) throw new AstraApiError({ status: 409, error: 'ASTRA_INTEGRATION_COMMAND_OUTCOME_UNKNOWN', recoveryRequired: true, message: '前次操作结果尚未确认，请先核对状态，勿重复提交。' });
    const pending = previous ?? { signature, body: prepare() };
    if (key) pendingIntegrationWrites.set(key, pending);
    let sent = false;
    try {
      const body = await pending.body;
      sent = true;
      const result = await transport.request(path, { ...jsonRequest(method, body), waitForLateReceipt });
      if (key && pendingIntegrationWrites.get(key) === pending) pendingIntegrationWrites.delete(key);
      return result;
    } catch (error) {
      const conclusive = !sent || (error instanceof AstraApiError && error.status < 500 && !error.recoveryRequired && error.error !== 'ASTRA_INTEGRATION_COMMAND_OUTCOME_UNKNOWN');
      if (key && pendingIntegrationWrites.get(key) === pending && (conclusive || !retainOnFailure)) pendingIntegrationWrites.delete(key);
      throw error;
    }
  }

  const modelConnectionCommand = async <TInput extends object>(
    connectionId: string,
    commandType: Parameters<typeof buildIntegrationCommandRequest>[0]['commandType'],
    operation: string,
    method: 'POST' | 'PUT' | 'DELETE',
    suffix: string,
    value: TInput,
  ) => {
    const background = ['models_refresh', 'models_probe', 'pricing_refresh', 'diagnose'].includes(operation);
    const result = await retainedCommand(
      background ? `model:${connectionId}:${operation}` : null,
      value,
      () =>
        buildIntegrationCommandRequest({
          commandType,
          scopeKind: commandType === integrationClientCommandTypes.modelConnectionApiKeyClear ? 'provider_account' : 'provider_configuration',
          scopeId: () => (commandType === integrationClientCommandTypes.modelConnectionApiKeyClear ? `model_connection:${connectionId}:api_key` : connectionId),
          operationPrefix: `model_connection_${operation}`,
          value,
        }),
      `${modelConnectionPath(connectionId)}${suffix}`,
      method,
      background,
      // 目录同步与探测是幂等或显式点击授权的背景操作，失败后允许用新命令身份重试。
      !background,
    );
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(codexCapabilitiesChangedEvent));
    if (operation === 'update' || operation === 'delete') notifyModelProviderAppearanceChanged();
    return result;
  };

  const zentaoCommand = async <TInput extends object>(
    instanceId: string,
    commandType: Parameters<typeof buildIntegrationCommandRequest>[0]['commandType'],
    operation: string,
    method: 'POST' | 'PUT' | 'DELETE',
    suffix: string,
    value: TInput,
    retentionKey?: string,
  ) => {
    const key = retentionKey ?? ('taskId' in value ? `zentao:${instanceId}:${operation}:${String(value.taskId)}` : null);
    try {
      return await retainedCommand(
        key,
        value,
        () =>
          buildIntegrationCommandRequest({
            commandType,
            scopeKind: 'integration_account',
            scopeId: () => instanceId,
            operationPrefix: `zentao_${operation}`,
            value,
          }),
        `${zentaoInstancePath(instanceId)}${suffix}`,
        method,
      );
    } finally {
      if (typeof window !== 'undefined') window.dispatchEvent(new Event(zentaoInstancesChangedEvent));
    }
  };

  const jenkinsCommand = async <TInput extends object>(
    instanceId: string,
    commandType: Parameters<typeof buildIntegrationCommandRequest>[0]['commandType'],
    operation: string,
    method: 'POST' | 'PUT' | 'DELETE',
    suffix: string,
    value: TInput,
  ) => {
    try {
      return await retainedCommand(
        null,
        value,
        () =>
          buildIntegrationCommandRequest({
            commandType,
            scopeKind: 'integration_account',
            scopeId: () => instanceId,
            operationPrefix: `jenkins_${operation}`,
            value,
          }),
        `${jenkinsInstancePath(instanceId)}${suffix}`,
        method,
      );
    } finally {
      if (typeof window !== 'undefined') window.dispatchEvent(new Event(jenkinsInstancesChangedEvent));
    }
  };

  const robotCommand = async <TInput extends object>(
    instanceId: string,
    commandType: Parameters<typeof buildIntegrationCommandRequest>[0]['commandType'],
    operation: string,
    method: 'POST' | 'PUT' | 'DELETE',
    suffix: string,
    value: TInput,
  ) => {
    try {
      return await retainedCommand(
        null,
        value,
        () =>
          buildIntegrationCommandRequest({
            commandType,
            scopeKind: 'integration_account',
            scopeId: () => instanceId,
            operationPrefix: `robot_instance_${operation}`,
            value,
          }),
        `${robotInstancePath(instanceId)}${suffix}`,
        method,
      );
    } finally {
      if (typeof window !== 'undefined') window.dispatchEvent(new Event(robotInstancesChangedEvent));
    }
  };

  const secretCommand = async <TInput extends object>(
    account: 'external.apiKey',
    commandType: Parameters<typeof buildIntegrationCommandRequest>[0]['commandType'],
    operation: string,
    method: 'PUT' | 'DELETE',
    path: string,
    value: TInput,
  ) => {
    const body = await buildIntegrationCommandRequest({ commandType, scopeKind: 'provider_account', scopeId: () => account, operationPrefix: `provider_account_${operation}`, value });
    return transport.request(path, jsonRequest(method, body));
  };

  /** 读取时发现认证失效也通知所有入口重新核对服务端状态。 */
  async function zentaoRead<T>(path: string, signal?: AbortSignal): Promise<T> {
    try {
      return await transport.request<T>(path, { signal });
    } catch (error) {
      if (!signal?.aborted && typeof window !== 'undefined') window.dispatchEvent(new Event(zentaoInstancesChangedEvent));
      throw error;
    }
  }

  return {
    codeHosting: createCodeHostingClient(transport),
    refreshModelConnectionPricing: (connectionId) =>
      modelConnectionCommand(connectionId, integrationClientCommandTypes.modelConnectionPricingRefresh, 'pricing_refresh', 'POST', '/pricing/refresh', {}) as ReturnType<IntegrationApiClient['refreshModelConnectionPricing']>,
    loadModelConnections: async () => (await transport.request<{ items: Awaited<ReturnType<IntegrationApiClient['loadModelConnections']>> }>('/api/model-connections')).items,
    loadModelConnectionAppearances: async () => (await transport.request<{ items: Awaited<ReturnType<IntegrationApiClient['loadModelConnectionAppearances']>> }>('/api/model-connections?view=appearance')).items,
    loadModelConnectionWebsiteIcon: (connectionId, faviconOnly) => transport.request<ModelConnectionWebsiteIcon | null>(modelConnectionPath(connectionId) + '/website-icon' + (faviconOnly ? '?faviconOnly=true' : '')),
    createModelConnection: async (input) => {
      const body = await buildIntegrationCommandRequest({
        commandType: integrationClientCommandTypes.modelConnectionCreate,
        scopeKind: 'provider_configuration',
        scopeId: (operationIdentity) => operationIdentity,
        operationPrefix: 'model_connection',
        value: input,
      });
      const connection = await transport.request<ModelConnectionRecord>('/api/model-connections', jsonRequest('POST', body));
      if (typeof window !== 'undefined') window.dispatchEvent(new Event(codexCapabilitiesChangedEvent));
      notifyModelProviderAppearanceChanged();
      return connection;
    },
    updateModelConnection: (connectionId, input) => modelConnectionCommand(connectionId, integrationClientCommandTypes.modelConnectionUpdate, 'update', 'PUT', '', input) as ReturnType<IntegrationApiClient['updateModelConnection']>,
    deleteModelConnection: (connectionId) => modelConnectionCommand(connectionId, integrationClientCommandTypes.modelConnectionDelete, 'delete', 'DELETE', '', {}) as ReturnType<IntegrationApiClient['deleteModelConnection']>,
    revealModelConnectionApiKey: (connectionId) => transport.request<{ apiKey: string | null }>(`${modelConnectionPath(connectionId)}/api-key`),
    loadModelConnectionLastSent: (connectionId, modelId) => transport.request<{ effort: string | null; observedAt: string | null }>(`${modelConnectionPath(connectionId)}/models/${encodeURIComponent(modelId)}/last-sent`),
    saveModelConnectionReasoningOptions: async (connectionId, modelId, input) => {
      const updated = await transport.request<ModelConnectionRecord>(`${modelConnectionPath(connectionId)}/models/${encodeURIComponent(modelId)}/reasoning-options`, jsonRequest('PUT', input === null ? { reset: true } : input));
      if (typeof window !== 'undefined') window.dispatchEvent(new Event(codexCapabilitiesChangedEvent));
      return updated;
    },
    auditModelConnectionReasoningLevels: (connectionId, modelId) => transport.request<ModelReasoningAuditResult>(`${modelConnectionPath(connectionId)}/models/${encodeURIComponent(modelId)}/reasoning-audit`, jsonRequest('POST', {})),
    clearModelConnectionApiKey: (connectionId) =>
      modelConnectionCommand(connectionId, integrationClientCommandTypes.modelConnectionApiKeyClear, 'api_key_clear', 'DELETE', '/api-key', {}) as ReturnType<IntegrationApiClient['clearModelConnectionApiKey']>,
    refreshModelConnectionModels: (connectionId) =>
      modelConnectionCommand(connectionId, integrationClientCommandTypes.modelConnectionModelsRefresh, 'models_refresh', 'POST', '/models/refresh', {}) as ReturnType<IntegrationApiClient['refreshModelConnectionModels']>,
    probeModelConnectionModels: (connectionId) =>
      modelConnectionCommand(connectionId, integrationClientCommandTypes.modelConnectionModelsProbe, 'models_probe', 'POST', '/models/probe', {}) as ReturnType<IntegrationApiClient['probeModelConnectionModels']>,
    diagnoseModelConnection: (connectionId) => modelConnectionCommand(connectionId, integrationClientCommandTypes.modelConnectionDiagnose, 'diagnose', 'POST', '/diagnose', {}) as ReturnType<IntegrationApiClient['diagnoseModelConnection']>,
    loadZentaoInstances: async () => (await transport.request<{ items: Awaited<ReturnType<IntegrationApiClient['loadZentaoInstances']>> }>('/api/zentao-instances')).items,
    // 密码响应由服务端禁止缓存，前端只在当前编辑器内短暂保留。
    revealZentaoInstancePassword: (instanceId) => transport.request(`${zentaoInstancePath(instanceId)}/password`),
    createZentaoInstance: async (input) => {
      const body = await buildIntegrationCommandRequest({
        commandType: integrationClientCommandTypes.zentaoInstanceCreate,
        scopeKind: 'integration_account',
        scopeId: (operationIdentity) => operationIdentity,
        operationPrefix: 'zentao_instance',
        value: input,
      });
      return transport.request('/api/zentao-instances', jsonRequest('POST', body));
    },
    updateZentaoInstance: (instanceId, input) => zentaoCommand(instanceId, integrationClientCommandTypes.zentaoInstanceUpdate, 'instance_update', 'PUT', '', input) as ReturnType<IntegrationApiClient['updateZentaoInstance']>,
    deleteZentaoInstance: (instanceId) => zentaoCommand(instanceId, integrationClientCommandTypes.zentaoInstanceDelete, 'instance_delete', 'DELETE', '', {}) as ReturnType<IntegrationApiClient['deleteZentaoInstance']>,
    clearZentaoInstancePassword: (instanceId) =>
      zentaoCommand(instanceId, integrationClientCommandTypes.zentaoInstancePasswordClear, 'password_clear', 'DELETE', '/password', {}) as ReturnType<IntegrationApiClient['clearZentaoInstancePassword']>,
    verifyZentaoInstance: (instanceId) => zentaoCommand(instanceId, integrationClientCommandTypes.zentaoInstanceVerify, 'verify', 'POST', '/verify', {}) as ReturnType<IntegrationApiClient['verifyZentaoInstance']>,
    loadJenkinsInstances: async () => (await transport.request<{ items: Awaited<ReturnType<IntegrationApiClient['loadJenkinsInstances']>> }>('/api/jenkins-instances')).items,
    // API Token 响应由服务端禁止缓存，前端只在当前编辑器内短暂保留。
    revealJenkinsInstanceToken: (instanceId) => transport.request(`${jenkinsInstancePath(instanceId)}/token`),
    createJenkinsInstance: async (input) => {
      const body = await buildIntegrationCommandRequest({
        commandType: integrationClientCommandTypes.jenkinsInstanceCreate,
        scopeKind: 'integration_account',
        scopeId: (operationIdentity) => operationIdentity,
        operationPrefix: 'jenkins_instance',
        value: input,
      });
      try {
        return await transport.request('/api/jenkins-instances', jsonRequest('POST', body));
      } finally {
        if (typeof window !== 'undefined') window.dispatchEvent(new Event(jenkinsInstancesChangedEvent));
      }
    },
    updateJenkinsInstance: (instanceId, input) => jenkinsCommand(instanceId, integrationClientCommandTypes.jenkinsInstanceUpdate, 'instance_update', 'PUT', '', input) as ReturnType<IntegrationApiClient['updateJenkinsInstance']>,
    deleteJenkinsInstance: (instanceId) => jenkinsCommand(instanceId, integrationClientCommandTypes.jenkinsInstanceDelete, 'instance_delete', 'DELETE', '', {}) as ReturnType<IntegrationApiClient['deleteJenkinsInstance']>,
    clearJenkinsInstanceToken: (instanceId) => jenkinsCommand(instanceId, integrationClientCommandTypes.jenkinsInstanceTokenClear, 'token_clear', 'DELETE', '/token', {}) as ReturnType<IntegrationApiClient['clearJenkinsInstanceToken']>,
    verifyJenkinsInstance: (instanceId) => jenkinsCommand(instanceId, integrationClientCommandTypes.jenkinsInstanceVerify, 'verify', 'POST', '/verify', {}) as ReturnType<IntegrationApiClient['verifyJenkinsInstance']>,
    inspectJenkinsJobParameters: (url) => transport.request<JenkinsJobParameterSchema>(`/api/jenkins-instances/job-parameters?url=${encodeURIComponent(url)}`),
    loadJenkinsViewJobs: (url) => transport.request<JenkinsImportableView>(`/api/jenkins-instances/view-jobs?url=${encodeURIComponent(url)}`),
    loadRobotInstances: async () => (await transport.request<{ items: Awaited<ReturnType<IntegrationApiClient['loadRobotInstances']>> }>('/api/robot-instances')).items,
    // Webhook 地址与签名密钥响应由服务端禁止缓存，前端只在当前编辑器内短暂保留。
    revealRobotInstanceWebhookUrl: (instanceId) => transport.request(`${robotInstancePath(instanceId)}/webhook`),
    revealRobotInstanceSigningSecret: (instanceId) => transport.request(`${robotInstancePath(instanceId)}/signing-secret`),
    createRobotInstance: async (input) => {
      const body = await buildIntegrationCommandRequest({
        commandType: integrationClientCommandTypes.robotInstanceCreate,
        scopeKind: 'integration_account',
        scopeId: (operationIdentity) => operationIdentity,
        operationPrefix: 'robot_instance',
        value: input,
      });
      try {
        return await transport.request('/api/robot-instances', jsonRequest('POST', body));
      } finally {
        if (typeof window !== 'undefined') window.dispatchEvent(new Event(robotInstancesChangedEvent));
      }
    },
    updateRobotInstance: (instanceId, input) => robotCommand(instanceId, integrationClientCommandTypes.robotInstanceUpdate, 'update', 'PUT', '', input) as ReturnType<IntegrationApiClient['updateRobotInstance']>,
    deleteRobotInstance: (instanceId) => robotCommand(instanceId, integrationClientCommandTypes.robotInstanceDelete, 'delete', 'DELETE', '', {}) as ReturnType<IntegrationApiClient['deleteRobotInstance']>,
    clearRobotInstanceSigningSecret: (instanceId) =>
      robotCommand(instanceId, integrationClientCommandTypes.robotInstanceSigningSecretClear, 'signing_secret_clear', 'DELETE', '/signing-secret', {}) as ReturnType<IntegrationApiClient['clearRobotInstanceSigningSecret']>,
    testRobotInstance: (instanceId) => robotCommand(instanceId, integrationClientCommandTypes.robotInstanceTestSend, 'test', 'POST', '/test', {}) as ReturnType<IntegrationApiClient['testRobotInstance']>,
    loadZentaoProjects: async (instanceId, scope) => (await zentaoRead<{ items: ZentaoRemoteProjectSummary[] }>(`${zentaoInstancePath(instanceId)}/projects${scope === 'taskCreate' ? '?scope=taskCreate' : ''}`)).items,
    loadZentaoExecutions: async (instanceId, projectId) => (await zentaoRead<{ items: ZentaoRemoteExecutionSummary[] }>(`${zentaoInstancePath(instanceId)}/projects/${encodeURIComponent(projectId)}/executions`)).items,
    loadZentaoProducts: async (instanceId) => (await zentaoRead<{ items: ZentaoRemoteProductSummary[] }>(`${zentaoInstancePath(instanceId)}/products`)).items,
    loadZentaoItems: (instanceId, input) => {
      const query = new URLSearchParams({ kind: input.kind, projectId: input.projectId });
      if (input.executionId) query.set('executionId', input.executionId);
      if (input.productId) query.set('productId', input.productId);
      if (input.query?.trim()) query.set('query', input.query.trim());
      if (input.offset !== undefined) query.set('offset', String(input.offset));
      if (input.limit !== undefined) query.set('limit', String(input.limit));
      return zentaoRead<ZentaoRemoteListResult>(`${zentaoInstancePath(instanceId)}/items?${query.toString()}`);
    },
    loadZentaoPlanItems: (instanceId, input) => {
      const query = new URLSearchParams({ kind: input.kind, scope: input.scope });
      if (input.scope === 'project') {
        query.set('projectId', input.projectId);
        if (input.executionId) query.set('executionId', input.executionId);
      }
      return zentaoRead<ZentaoPlanItemsResult>(`${zentaoInstancePath(instanceId)}/plan-items?${query}`);
    },
    loadZentaoMyItems: (instanceId, input) => {
      const query = new URLSearchParams();
      if (input.kind) query.set('kind', input.kind);
      if (input.query?.trim()) query.set('query', input.query.trim());
      if (input.offset !== undefined) query.set('offset', String(input.offset));
      if (input.limit !== undefined) query.set('limit', String(input.limit));
      return zentaoRead<ZentaoRemoteListResult>(`${zentaoInstancePath(instanceId)}/my-items?${query.toString()}`);
    },
    loadZentaoItem: (instanceId, kind, objectId) => zentaoRead(`${zentaoInstancePath(instanceId)}/items/${encodeURIComponent(kind)}/${encodeURIComponent(objectId)}`),
    loadZentaoStory: (instanceId, objectId) => zentaoRead(`${zentaoInstancePath(instanceId)}/stories/${encodeURIComponent(objectId)}`),
    loadZentaoSourceEdit: (instanceId, kind, objectId, signal) => zentaoRead<ZentaoSourceEditSnapshot>(`${zentaoInstancePath(instanceId)}/plan-items/${encodeURIComponent(kind)}/${encodeURIComponent(objectId)}/edit`, signal),
    editZentaoSource: (instanceId, kind, objectId, input) => {
      if (input.kind !== kind || input.objectId !== objectId) return Promise.reject(new AstraApiError({ status: 400, error: 'ASTRA_ZENTAO_SOURCE_EDIT_INPUT_INVALID', message: '源事项编号或类型不匹配。' }));
      // 同一真实账号、事项和确认修订的未知回执保留原 Envelope；不同正文不得占用该身份。
      const key = 'zentao:source_edit:' + JSON.stringify([instanceId, kind, objectId, input.expectedRevision]);
      return zentaoCommand(instanceId, integrationClientCommandTypes.zentaoSourceEdit, 'source_edit', 'POST', `/plan-items/${encodeURIComponent(kind)}/${encodeURIComponent(objectId)}/edit`, input, key) as Promise<ZentaoSourceEditResult>;
    },
    syncTaskToZentao: (instanceId, input) => zentaoCommand(instanceId, integrationClientCommandTypes.zentaoTaskSync, 'task_sync', 'POST', '/sync-task', input) as ReturnType<IntegrationApiClient['syncTaskToZentao']>,
    createZentaoTask: (instanceId, input, requestId) =>
      zentaoCommand(instanceId, integrationClientCommandTypes.zentaoTaskCreate, 'task_create', 'POST', '/create-task', input, `zentao:${instanceId}:task_create:${requestId}`) as ReturnType<IntegrationApiClient['createZentaoTask']>,
    loadZentaoTaskEfforts: (instanceId, taskId) => zentaoRead(`${zentaoInstancePath(instanceId)}/tasks/${encodeURIComponent(taskId)}/efforts`),
    recordZentaoTaskEffort: (instanceId, input) =>
      zentaoCommand(instanceId, integrationClientCommandTypes.zentaoTaskEffortRecord, 'task_effort_record', 'POST', `/tasks/${encodeURIComponent(input.taskId)}/efforts`, input) as ReturnType<IntegrationApiClient['recordZentaoTaskEffort']>,
    loadSelectablePiModels: async () => (await transport.request<{ items: Awaited<ReturnType<IntegrationApiClient['loadSelectablePiModels']>> }>('/api/models/catalog')).items,
    loadSecuritySecrets: () => transport.request('/api/security/secrets'),
    saveExternalApiKey: (key) =>
      secretCommand('external.apiKey', integrationClientCommandTypes.externalApiKeyPut, 'external_api_key_put', 'PUT', '/api/security/secrets/external-api-key', { key }) as ReturnType<IntegrationApiClient['saveExternalApiKey']>,
    clearExternalApiKey: () =>
      secretCommand('external.apiKey', integrationClientCommandTypes.externalApiKeyDelete, 'external_api_key_delete', 'DELETE', '/api/security/secrets/external-api-key', {}) as ReturnType<IntegrationApiClient['clearExternalApiKey']>,
  };
}

function modelConnectionPath(connectionId: string): string {
  return `/api/model-connections/${encodeURIComponent(connectionId)}`;
}

function zentaoInstancePath(instanceId: string): string {
  return `/api/zentao-instances/${encodeURIComponent(instanceId)}`;
}

function jenkinsInstancePath(instanceId: string): string {
  return `/api/jenkins-instances/${encodeURIComponent(instanceId)}`;
}

function robotInstancePath(instanceId: string): string {
  return `/api/robot-instances/${encodeURIComponent(instanceId)}`;
}
