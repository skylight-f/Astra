import { type CommandEnvelope, type CommandScopeKind } from '@astra/shared';
import { buildRendererCommandRequest, randomIdentity, type RendererCommandPayload } from '../../commandRequest.js';

export const integrationClientCommandTypes = {
  modelConnectionCreate: 'integration.model_connection.create',
  modelConnectionUpdate: 'integration.model_connection.update',
  modelConnectionDelete: 'integration.model_connection.delete',
  modelConnectionApiKeyClear: 'integration.model_connection.api_key.clear',
  /** 整份价格清单的幂等刷新。 */
  modelConnectionPricingRefresh: 'integration.model_connection.pricing.refresh',
  modelConnectionModelsRefresh: 'integration.model_connection.models.refresh',
  modelConnectionModelsProbe: 'integration.model_connection.models.probe',
  modelConnectionDiagnose: 'integration.model_connection.diagnose',
  zentaoInstanceCreate: 'integration.zentao_instance.create',
  zentaoInstanceUpdate: 'integration.zentao_instance.update',
  zentaoInstanceDelete: 'integration.zentao_instance.delete',
  zentaoInstancePasswordClear: 'integration.zentao_instance.password.clear',
  zentaoInstanceVerify: 'integration.zentao_instance.verify',
  jenkinsInstanceCreate: 'integration.jenkins_instance.create',
  jenkinsInstanceUpdate: 'integration.jenkins_instance.update',
  jenkinsInstanceDelete: 'integration.jenkins_instance.delete',
  jenkinsInstanceTokenClear: 'integration.jenkins_instance.token.clear',
  jenkinsInstanceVerify: 'integration.jenkins_instance.verify',
  codeHostAccountCreate: 'integration.code_host_account.create',
  codeHostAccountUpdate: 'integration.code_host_account.update',
  codeHostAccountDelete: 'integration.code_host_account.delete',
  codeHostAccountVerify: 'integration.code_host_account.verify',
  codeHostRepositoryBind: 'integration.code_host_repository.bind',
  codeHostRepositoryUnbind: 'integration.code_host_repository.unbind',
  robotInstanceCreate: 'integration.robot_instance.create',
  robotInstanceUpdate: 'integration.robot_instance.update',
  robotInstanceDelete: 'integration.robot_instance.delete',
  robotInstanceSigningSecretClear: 'integration.robot_instance.signing_secret.clear',
  robotInstanceTestSend: 'integration.robot_instance.test_send',
  zentaoTaskSync: 'integration.zentao_task.sync',
  /** 仅创建禅道任务，不产生 Astra 本地任务。 */
  zentaoTaskCreate: 'integration.zentao_task.create',
  /** 当前账号手动登记禅道任务工时。 */
  zentaoTaskEffortRecord: 'integration.zentao_task.effort.record',
  /** 严格绑定源事项和已读取修订的禅道原单部分编辑。 */
  zentaoSourceEdit: 'integration.zentao_source.edit',
  externalApiKeyPut: 'integration.external_api_key.put',
  externalApiKeyDelete: 'integration.external_api_key.delete',
} as const;

type IntegrationClientCommandType = (typeof integrationClientCommandTypes)[keyof typeof integrationClientCommandTypes];
type IntegrationClientScopeKind = Extract<CommandScopeKind, 'settings' | 'integration_account' | 'project' | 'provider_configuration' | 'provider_account'>;

/** 每次 UI 操作只构造一次 Envelope；连接刷新与 HTTP 重试复用同一个序列化 Body。 */
export async function buildIntegrationCommandRequest<TInput extends object>(input: {
  commandType: IntegrationClientCommandType;
  scopeKind: IntegrationClientScopeKind;
  scopeId(operationIdentity: string): string;
  operationPrefix: string;
  value: TInput;
}): Promise<{ command: CommandEnvelope<RendererCommandPayload>; input: TInput }> {
  const operationIdentity = `${input.operationPrefix}_${randomIdentity()}`;
  return buildRendererCommandRequest({
    ...input,
    scopeId: input.scopeId(operationIdentity),
    operationIdentity,
    commandIdPrefix: 'command_integration_',
    actorId: 'astra-desktop-integrations',
    expectedRevision: null,
  });
}
