import type { FastifyInstance, FastifyReply } from 'fastify';
import type { CodeHostAccount, CodeHostBindInput, CodeHostKind, SaveCodeHostAccount } from '@astra/shared';
import type { AppendAuditLogInput } from '@astra/storage';
import { hostError } from './codeHostApi.js';
import type { CodeHostingService } from './codeHostingService.js';
import { integrationCommandTypes as types, type IntegrationCommandApplication } from './integrationCommandApplication.js';
import { sendIntegrationError } from './integrationCommandRoutes.js';

type Account = { accountId: string };
type Project = { projectId: string };
type Binding = Project & { bindingId: string };
type TargetQuery = Partial<CodeHostBindInput> & { bindingId?: string };

/** 列表和详情共用定位方式。绑定只能按 ID 读取，预览路径须由平台确认仓库身份。 */
function target({ bindingId, path, accountId, repositoryId }: TargetQuery) {
  if (typeof bindingId === 'string' && bindingId && path === undefined && accountId === undefined && repositoryId === undefined) return bindingId;
  if (bindingId === undefined && typeof accountId === 'string' && typeof path === 'string' && typeof repositoryId === 'string') return { accountId, path, repositoryId };
  throw hostError('BINDING_INVALID', '请选择有效的远程仓库。');
}
type Empty = Record<string, never>;

function exact(input: object, fields: string[]) {
  if (Object.keys(input).length !== fields.length || !fields.every((field) => Object.hasOwn(input, field))) throw hostError('INPUT', '代码托管请求字段不正确。');
}

function positive(value: string | undefined): number {
  if (!value || !/^[1-9]\d{0,14}$/u.test(value)) throw hostError('NUMBER', '页码或事项编号无效。');
  return Number(value);
}

function kind(value: string): CodeHostKind {
  if (value !== 'issue' && value !== 'review') throw hostError('KIND', '事项类型无效。');
  return value;
}

export function registerCodeHostingCommandRoutes(options: {
  server: FastifyInstance;
  application: IntegrationCommandApplication;
  service: CodeHostingService;
  appendAuditLog(input: Omit<AppendAuditLogInput, 'createdAt'>): void;
  redactSensitiveText(value: string): { text: string };
}) {
  const { server, application, service } = options;
  async function respond<T>(reply: FastifyReply, run: () => T | Promise<T>) {
    reply.header('Cache-Control', 'no-store');
    try {
      return await run();
    } catch (error) {
      return sendIntegrationError(reply, error, options.redactSensitiveText, '代码托管操作失败。');
    }
  }

  server.get('/api/code-hosting/accounts', (_, reply) => respond(reply, () => service.accounts()));
  server.get<{ Querystring: { projectId?: string; url: string } }>('/api/code-hosting/issue', (request, reply) => respond(reply, async () => ({ draft: await service.issueFromLink(request.query.projectId, request.query.url) })));

  async function saveAccount(body: unknown, id?: string) {
    const parsed = application.parse<SaveCodeHostAccount>({
      value: body,
      commandType: id ? types.codeHostAccountUpdate : types.codeHostAccountCreate,
      scopeKind: 'integration_account',
      expectedScopeId: ({ operationIdentity }) => id ?? operationIdentity,
    });
    exact(parsed.input, ['provider', 'baseUrl', 'label', 'token']);
    const accountId = id ?? parsed.operationIdentity;
    return service.changeAccount(accountId, async () => {
      let account: CodeHostAccount;
      const mutation = await application.executeExternal({
        parsed,
        destinationId: 'code_host_account',
        resourceId: accountId,
        externalOperationId: `${parsed.command.commandType}:${parsed.operationIdentity}`,
        sensitiveValues: typeof parsed.input.token === 'string' ? [parsed.input.token, parsed.input.token.trim()].filter(Boolean) : [],
        beforeWrite: async () => {
          account = await service.prepareAccount(accountId, parsed.input, !id);
        },
        invoke: () => service.setToken(account, parsed.input.token),
        mutateAcceptedBusinessState: (record) => {
          service.commitAccount(accountId, record);
          options.appendAuditLog({
            actorType: 'local_api',
            action: id ? 'code_host.account.updated' : 'code_host.account.created',
            resourceType: 'code_host_account',
            resourceId: accountId,
            payload: { provider: record.provider },
          });
        },
      });
      return mutation.result;
    });
  }

  server.post('/api/code-hosting/accounts', (request, reply) => respond(reply, () => saveAccount(request.body)));
  server.put<{ Params: Account }>('/api/code-hosting/accounts/:accountId', (request, reply) => respond(reply, () => saveAccount(request.body, request.params.accountId)));

  server.delete<{ Params: Account }>('/api/code-hosting/accounts/:accountId', (request, reply) =>
    respond(reply, async () => {
      const id = request.params.accountId;
      const parsed = application.parse<Empty>({ value: request.body, commandType: types.codeHostAccountDelete, scopeKind: 'integration_account', expectedScopeId: () => id });
      exact(parsed.input, []);
      return service.changeAccount(id, async () => {
        let account: CodeHostAccount;
        const result = await application.executeExternal({
          parsed,
          destinationId: 'code_host_account',
          resourceId: id,
          externalOperationId: `${parsed.command.commandType}:${parsed.operationIdentity}`,
          beforeWrite: async () => {
            account = service.account(id);
          },
          invoke: () => service.deleteToken(account),
          mutateAcceptedBusinessState: () => {
            service.commitAccount(id);
            options.appendAuditLog({ actorType: 'local_api', action: 'code_host.account.deleted', resourceType: 'code_host_account', resourceId: id, payload: {} });
          },
        });
        return result.result;
      });
    }),
  );

  server.post<{ Params: Account }>('/api/code-hosting/accounts/:accountId/verify', (request, reply) =>
    respond(reply, async () => {
      const id = request.params.accountId;
      const parsed = application.parse<Empty>({ value: request.body, commandType: types.codeHostAccountVerify, scopeKind: 'integration_account', expectedScopeId: () => id });
      exact(parsed.input, []);
      return (await application.executeReadOnlyProbe({ parsed, invoke: () => service.verify(id) })).result;
    }),
  );

  server.get<{ Params: Account; Querystring: { page?: string } }>('/api/code-hosting/accounts/:accountId/repositories', (request, reply) =>
    respond(reply, () => service.repositories(request.params.accountId, positive(request.query.page ?? '1'))),
  );
  server.get<{ Params: Account; Querystring: { path: string } }>('/api/code-hosting/accounts/:accountId/repository', (request, reply) => respond(reply, () => service.resolve(request.params.accountId, request.query.path)));
  server.get<{ Params: Project }>('/api/code-hosting/projects/:projectId/repositories', (request, reply) => respond(reply, () => service.bindings(request.params.projectId)));

  server.post<{ Params: Project }>('/api/code-hosting/projects/:projectId/repositories', (request, reply) =>
    respond(reply, async () => {
      const projectId = request.params.projectId;
      const parsed = application.parse<CodeHostBindInput>({ value: request.body, commandType: types.codeHostRepositoryBind, scopeKind: 'project', expectedScopeId: () => projectId });
      exact(parsed.input, ['accountId', 'path', 'repositoryId']);
      const command = { parsed, destinationId: 'code_host_binding', resourceId: projectId };
      const replay = application.replayAcceptedCore(command);
      if (replay) return replay.result;
      const resolved = await service.prepareBinding(projectId, parsed.input);
      return application.executeCore({
        ...command,
        mutateBusinessState: () => {
          const binding = service.bind(resolved);
          options.appendAuditLog({ actorType: 'local_api', action: 'code_host.repository.bound', resourceType: 'project', resourceId: projectId, payload: { bindingId: binding.id, accountId: binding.accountId } });
          return binding;
        },
      }).result;
    }),
  );

  server.delete<{ Params: Binding }>('/api/code-hosting/projects/:projectId/repositories/:bindingId', (request, reply) =>
    respond(reply, () => {
      const { projectId, bindingId } = request.params;
      const parsed = application.parse<{ bindingId: string }>({ value: request.body, commandType: types.codeHostRepositoryUnbind, scopeKind: 'project', expectedScopeId: () => projectId });
      exact(parsed.input, ['bindingId']);
      if (parsed.input.bindingId !== bindingId) throw hostError('BINDING_INVALID', '仓库绑定不匹配。');
      return application.executeCore({
        parsed,
        destinationId: 'code_host_binding',
        resourceId: projectId,
        mutateBusinessState: () => {
          const result = service.unbind(projectId, bindingId);
          options.appendAuditLog({ actorType: 'local_api', action: 'code_host.repository.unbound', resourceType: 'project', resourceId: projectId, payload: { bindingId } });
          return result;
        },
      }).result;
    }),
  );

  server.get<{ Params: Project; Querystring: TargetQuery & { kind: string; state: string; page?: string } }>('/api/code-hosting/projects/:projectId/items', (request, reply) =>
    respond(reply, () => {
      const { state, page } = request.query;
      if (state !== 'all' && state !== 'open' && state !== 'closed' && state !== 'merged') throw hostError('STATE', '筛选状态无效。');
      return service.items(request.params.projectId, target(request.query), kind(request.query.kind), state, positive(page ?? '1'));
    }),
  );

  server.get<{ Params: Project & { kind: string; number: string }; Querystring: TargetQuery }>('/api/code-hosting/projects/:projectId/items/:kind/:number', (request, reply) =>
    respond(reply, () => {
      return service.detail(request.params.projectId, target(request.query), kind(request.params.kind), positive(request.params.number));
    }),
  );
}
