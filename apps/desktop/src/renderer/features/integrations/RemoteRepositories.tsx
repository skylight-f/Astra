import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import { ArrowsClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowsClockwise';
import { CircleIcon } from '@phosphor-icons/react/dist/csr/Circle';
import { GitForkIcon } from '@phosphor-icons/react/dist/csr/GitFork';
import { GitPullRequestIcon } from '@phosphor-icons/react/dist/csr/GitPullRequest';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import {
  codeHostIssueDraft,
  codeHostNames,
  formatAstraDateTime,
  parseCodeHostIssueSource,
  publicCodeHosts,
  type CodeHostAccount,
  type CodeHostBinding,
  type CodeHostTarget,
  type CodeHostFilter,
  type CodeHostItem,
  type CodeHostKind,
  type ThirdPartyTaskExtract,
} from '@astra/shared';
import type { DashboardClient, ProjectRecord, TaskRecord } from '../../apiClient.js';
import { parseTaskSourceContextJson } from '../../task/taskAttachments.js';
import { Button } from '../../ui/Button.js';
import { ConfirmPopconfirm } from '../../ui/ConfirmPopconfirm.js';
import { SourceListRow } from '../../ui/SourceListRow.js';
import { WorkspaceDrawer } from '../../ui/WorkspaceDrawer.js';
import { HostIcon, HostLink, HostPaging, hostMessage, useHostQuery } from './codeHostingUi.js';
import { RemoteRepositoryPicker } from './RemoteRepositoryPicker.js';

type Props = {
  client: Pick<DashboardClient, 'codeHosting' | 'loadProjectGitWorkbench'>;
  project: ProjectRecord;
  tasks: TaskRecord[];
  zh: boolean;
  onSettings(): void;
  onImport(draft: ThirdPartyTaskExtract): void;
  onOpenTask(id: string): Promise<void>;
};

type FeedProps = Pick<Props, 'client' | 'zh' | 'tasks' | 'onImport' | 'onOpenTask'> & {
  binding: CodeHostTarget;
  account: CodeHostAccount;
  onUnbind?: () => Promise<void>;
};

function itemNumber(item: CodeHostItem, binding: CodeHostTarget) {
  return `${item.kind === 'review' && binding.provider === 'gitlab' ? '!' : '#'}${item.number}`;
}

function Metadata({ item, binding, zh }: { item: CodeHostItem; binding: CodeHostTarget; zh: boolean }) {
  const state = item.state === 'merged' ? (zh ? '已合并' : 'Merged') : item.state === 'closed' ? (zh ? '已关闭' : 'Closed') : item.draft ? (zh ? '草稿' : 'Draft') : zh ? '开放中' : 'Open';
  return (
    <span className="code-host-meta">
      <span data-state={item.state}>{state}</span>
      <span>{itemNumber(item, binding)}</span>
      {item.author ? <span>@{item.author}</span> : null}
      {item.updatedAt && Number.isFinite(Date.parse(item.updatedAt)) ? <time dateTime={item.updatedAt}>{formatAstraDateTime(item.updatedAt, zh ? 'zh-CN' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' })}</time> : null}
    </span>
  );
}

function RemoteItemDrawer({ client, zh, binding, row, onClose, onImport, onOpenTask }: Pick<FeedProps, 'client' | 'zh' | 'binding' | 'onImport' | 'onOpenTask'> & { row: CodeHostItem; onClose(): void }) {
  const detail = useHostQuery(`${row.kind}:${row.number}`, (signal) => client.codeHosting.detail(binding, row.kind, row.number, signal));
  const item = detail.data;
  const taskId = item ? item.taskId : row.taskId;
  const name = row.kind === 'issue' ? 'Issue' : binding.provider === 'github' ? 'PR' : 'MR';
  return (
    <WorkspaceDrawer
      className="code-host-drawer"
      label={`${name} ${itemNumber(row, binding)}`}
      backdropLabel={zh ? '关闭详情' : 'Close details'}
      closeLabel={zh ? '关闭' : 'Close'}
      presentation="sheet"
      backdrop="dimmed"
      size="wide"
      onClose={onClose}
      headerAction={<HostLink zh={zh} url={row.url} label={zh ? '查看原文' : 'Open on site'} />}
    >
      <article className="code-host-article">
        <small>
          {codeHostNames[binding.provider]} · {binding.repository.path}
        </small>
        <h2>{item?.title ?? row.title}</h2>
        <Metadata item={item ?? row} binding={binding} zh={zh} />
        {item?.sourceBranch && item.targetBranch ? (
          <code>
            {item.sourceBranch} → {item.targetBranch}
          </code>
        ) : null}
        {item?.labels.length ? (
          <div className="code-host-labels">
            {item.labels.map((label, index) => (
              <span key={index}>{label}</span>
            ))}
          </div>
        ) : null}
        {row.kind === 'issue' ? (
          <div className="code-host-actions">
            {taskId ? (
              <Button
                variant="primary"
                onClick={() => {
                  onClose();
                  return onOpenTask(taskId);
                }}
              >
                {zh ? '打开关联任务' : 'Open linked task'}
              </Button>
            ) : (
              <Button
                variant="primary"
                disabled={!item}
                onClick={() => {
                  if (!item) return;
                  onClose();
                  onImport(codeHostIssueDraft(binding, binding.repository, item));
                }}
              >
                {zh ? '导入为任务' : 'Import as task'}
              </Button>
            )}
          </div>
        ) : null}
        {detail.loading ? <p role="status">{zh ? '正在读取详情…' : 'Loading details…'}</p> : null}
        {detail.error ? (
          <p role="alert" className="code-host-error">
            {hostMessage(detail.error, zh)}{' '}
            <Button size="compact" onClick={detail.refresh}>
              {zh ? '重试' : 'Retry'}
            </Button>
          </p>
        ) : null}
        {/* 远端正文只呈现文本，不自动加载私有图片、执行 HTML 或向模型发送数据。 */}
        {item ? <div className="code-host-body">{item.body || (zh ? '暂无描述' : 'No description')}</div> : null}
      </article>
    </WorkspaceDrawer>
  );
}

function RepositoryFeed(props: FeedProps) {
  const { binding, client, account, zh, tasks } = props;
  const { repository } = binding;
  const github = binding.provider === 'github';
  const [kind, setKind] = useState<CodeHostKind>('issue');
  const [state, setState] = useState<CodeHostFilter>('open');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<CodeHostItem>();
  const list = useHostQuery(`${kind}:${state}:${page}`, (signal) => client.codeHosting.items(binding, kind, state, page, signal));
  // 新建后的任务先从当前快照回填。完整的跨页查重由本地服务执行。
  const taskIds = useMemo(() => {
    const ids = new Map<number, string>();
    for (const task of tasks) {
      if (task.projectId !== binding.projectId || !task.sourceContextJson?.includes('"codeHostIssue"')) continue;
      const source = parseCodeHostIssueSource(parseTaskSourceContextJson(task.sourceContextJson).codeHostIssue);
      if (source && source.provider === binding.provider && source.baseUrl === binding.baseUrl && source.repositoryId === repository.id) ids.set(source.number, task.id);
    }
    return ids;
  }, [tasks, binding, repository.id]);
  const typeLabel = (type: CodeHostKind) => (type === 'issue' ? 'Issues' : github ? 'Pull Requests' : 'Merge Requests');
  const ItemIcon = kind === 'issue' ? CircleIcon : GitPullRequestIcon;
  return (
    <section className="code-host-feed" aria-label={repository.path}>
      <header className="code-host-toolbar">
        <div className="code-host-name">
          <h2>{repository.path}</h2>
          <small>{[account.userId ? account.label : zh ? '公开访问' : 'Guest', binding.baseUrl, repository.defaultBranch].filter(Boolean).join(' · ')}</small>
        </div>
        <div className="code-host-actions">
          <HostLink zh={zh} url={`${binding.baseUrl}/${repository.path}`} label={codeHostNames[binding.provider]} />
          {props.onUnbind ? (
            <ConfirmPopconfirm
              title={zh ? '解除仓库绑定？' : 'Unlink repository?'}
              description={zh ? '仅解除本项目的关联。远端仓库、本地文件和已导入任务都会保留。' : 'Keeps remote data, local files and imported tasks.'}
              okText={zh ? '解除绑定' : 'Unlink'}
              cancelText={zh ? '取消' : 'Cancel'}
              onConfirm={props.onUnbind}
            >
              <Button size="compact">{zh ? '解除绑定' : 'Unlink'}</Button>
            </ConfirmPopconfirm>
          ) : null}
        </div>
      </header>
      <div className="code-host-toolbar code-host-filters">
        <div className="code-host-tabs" role="group" aria-label={zh ? '事项类型' : 'Item type'}>
          {(['issue', 'review'] as const).map((type) => (
            <Button
              key={type}
              type="button"
              unstyled
              aria-pressed={kind === type}
              onClick={() => {
                if (type === kind) return;
                setKind(type);
                setPage(1);
                setState('open');
              }}
            >
              {type === 'issue' ? <CircleIcon size={16} /> : <GitPullRequestIcon size={16} />}
              {typeLabel(type)}
            </Button>
          ))}
        </div>
        <div className="code-host-actions">
          <select
            aria-label={zh ? '状态' : 'Status'}
            value={state}
            onChange={(event) => {
              setState(event.currentTarget.value as CodeHostFilter);
              setPage(1);
            }}
          >
            <option value="open">{zh ? '开放中' : 'Open'}</option>
            <option value="closed">{github && kind === 'review' ? (zh ? '已关闭或合并' : 'Closed or merged') : zh ? '已关闭' : 'Closed'}</option>
            {kind === 'review' && !github ? <option value="merged">{zh ? '已合并' : 'Merged'}</option> : null}
            <option value="all">{zh ? '全部' : 'All'}</option>
          </select>
          <Button size="compact" busy={list.loading} aria-label={zh ? '刷新列表' : 'Refresh list'} title={zh ? '刷新列表' : 'Refresh list'} onClick={list.refresh}>
            <ArrowsClockwiseIcon size={16} />
          </Button>
        </div>
      </div>
      <div className="code-host-list" aria-busy={list.loading} key={`${kind}:${page}:${state}`}>
        {list.loading && !list.data ? (
          <p role="status" className="code-host-help">
            {zh ? '正在读取…' : 'Loading…'}
          </p>
        ) : null}
        {list.error ? (
          <p role="alert" className="code-host-error">
            {hostMessage(list.error, zh)}{' '}
            <Button size="compact" onClick={list.refresh}>
              {zh ? '重试' : 'Retry'}
            </Button>
          </p>
        ) : null}
        {list.data?.items.length === 0 ? (
          <div className="code-host-empty">
            <ItemIcon size={30} weight="duotone" />
            <strong>{zh ? `本页暂无匹配的 ${typeLabel(kind)}` : `No matching ${typeLabel(kind)} on this page`}</strong>
            {list.data.hasNext ? <small>{zh ? '可以继续查看下一页。' : 'More results are available on the next page.'}</small> : null}
          </div>
        ) : null}
        {list.data?.items.map((item) => {
          const taskId = item.kind === 'issue' ? (taskIds.get(item.number) ?? item.taskId) : undefined;
          return (
            <Button key={item.number} type="button" unstyled className="code-host-row" onClick={() => setSelected({ ...item, taskId })}>
              <ItemIcon size={18} weight="duotone" data-state={item.state} />
              <span className="code-host-name">
                <strong>{item.title}</strong>
                <Metadata item={item} binding={binding} zh={zh} />
              </span>
              {taskId ? <small>{zh ? '已关联任务' : 'Linked task'}</small> : null}
            </Button>
          );
        })}
      </div>
      <HostPaging page={page} hasNext={!!list.data?.hasNext} busy={list.loading} zh={zh} onChange={setPage} />
      {selected ? <RemoteItemDrawer {...props} row={selected} onClose={() => setSelected(undefined)} /> : null}
    </section>
  );
}

export function RemoteRepositories(props: Props) {
  const { client, zh, project } = props;
  const [picker, setPicker] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [preview, setPreview] = useState<CodeHostTarget>();
  const [linking, setLinking] = useState(false);
  const [error, setError] = useState('');
  const query = useHostQuery(project.id, async (signal) => {
    const [accounts, bindings] = await Promise.all([client.codeHosting.accounts(signal), client.codeHosting.bindings(project.id, signal)]);
    return { accounts, bindings };
  });
  // 独立设置窗口可能修改账号；仅重读本地元数据，不在窗口获焦时轮询远端。
  const reload = useEffectEvent(query.refresh);
  useEffect(() => {
    const onFocus = () => reload();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);
  const accounts = query.data?.accounts ?? [];
  const bindings = query.data?.bindings ?? [];
  const selected = bindings.find((item) => item.id === selectedId) ?? bindings[0];
  const account = [...accounts, ...publicCodeHosts].find((site) => site.id === selected?.accountId);
  const previewAccount = [...accounts, ...publicCodeHosts].find((site) => site.id === preview?.accountId);
  function bound(row: CodeHostBinding) {
    setPicker(false);
    setPreview(undefined);
    setError('');
    setSelectedId(row.id);
    query.refresh();
  }
  async function bindPreview() {
    if (!preview || linking) return;
    setLinking(true);
    try {
      const { accountId, repository } = preview;
      bound(await client.codeHosting.bind(project.id, { accountId, path: repository.path, repositoryId: repository.id }));
    } catch (reason) {
      setError(hostMessage(reason, zh));
    } finally {
      setLinking(false);
    }
  }
  const settings = () => {
    setPicker(false);
    props.onSettings();
  };
  async function unbind() {
    if (!selected) return;
    setError('');
    try {
      await client.codeHosting.unbind(project.id, selected.id);
      setSelectedId('');
      query.refresh();
    } catch (reason) {
      setError(hostMessage(reason, zh));
    }
  }
  const add = (
    <Button variant="primary" disabled={!query.data || query.loading} onClick={() => setPicker(true)}>
      <PlusIcon size={16} />
      {zh ? '绑定仓库' : 'Link repository'}
    </Button>
  );
  const manage = <Button onClick={settings}>{zh ? '管理账号' : 'Manage accounts'}</Button>;
  return (
    <section className="workspace-view code-host-workspace" aria-label={zh ? '远程仓库' : 'Remote repositories'}>
      <header className="code-host-toolbar">
        <div className="code-host-name">
          <h1>{preview ? (zh ? '仓库预览' : 'Repository preview') : zh ? '远程仓库' : 'Remote repositories'}</h1>
          <small>{project.name}</small>
        </div>
        {preview ? (
          <div className="code-host-actions">
            <Button
              disabled={linking}
              onClick={() => {
                setError('');
                setPreview(undefined);
              }}
            >
              {zh ? '结束预览' : 'Close preview'}
            </Button>
            <Button variant="primary" busy={linking} disabled={!previewAccount} onClick={bindPreview}>
              {zh ? '绑定仓库' : 'Link repository'}
            </Button>
          </div>
        ) : bindings.length ? (
          <div className="code-host-actions">
            {manage}
            {add}
          </div>
        ) : null}
      </header>
      {query.error || error ? (
        <div role="alert" className="code-host-error">
          {error || hostMessage(query.error, zh)}{' '}
          <Button
            size="compact"
            onClick={() => {
              setError('');
              query.refresh();
            }}
          >
            {zh ? '刷新' : 'Refresh'}
          </Button>
        </div>
      ) : null}
      {!query.data ? (
        query.loading ? (
          <p className="code-host-help" role="status">
            {zh ? '读取仓库绑定中…' : 'Loading repository links…'}
          </p>
        ) : null
      ) : preview ? (
        previewAccount ? (
          <RepositoryFeed key={`${preview.accountId}:${preview.repository.id}`} {...props} account={previewAccount} binding={preview} />
        ) : (
          <p className="code-host-error">{zh ? '账号已移除。' : 'Account removed.'}</p>
        )
      ) : selected ? (
        <div className="code-host-columns">
          <nav aria-label={zh ? '已绑定仓库' : 'Linked repositories'}>
            {bindings.map((row) => (
              <SourceListRow
                key={row.id}
                level="nested"
                surface="fill"
                selected={row.id === selected.id}
                icon={<HostIcon provider={row.provider} />}
                label={row.repository.path}
                buttonProps={{
                  title: `${row.baseUrl}/${row.repository.path}`,
                  'aria-current': row.id === selected.id,
                  onClick: () => {
                    setError('');
                    setSelectedId(row.id);
                  },
                }}
              />
            ))}
          </nav>
          {account ? (
            <RepositoryFeed key={selected.id} {...props} account={account} binding={selected} onUnbind={unbind} />
          ) : (
            <p className="code-host-error">{zh ? '账号不可用，请检查第三方接入。' : 'Check your account in Integrations.'}</p>
          )}
        </div>
      ) : (
        <div className="code-host-empty">
          <GitForkIcon size={38} weight="duotone" />
          <h2>{zh ? '为这个项目绑定远程仓库' : 'Link a repository to this project'}</h2>
          <p>{zh ? '从 GitHub 或 GitLab 导入 Issue，查看 PR 和 MR。' : 'Import issues from GitHub or GitLab and follow pull and merge requests.'}</p>
          <div className="code-host-actions">
            {add}
            {manage}
          </div>
        </div>
      )}
      {picker ? (
        <RemoteRepositoryPicker
          key={accounts.map((site) => site.id).join(':')}
          {...props}
          accounts={accounts}
          bindings={bindings}
          onSettings={settings}
          onClose={() => setPicker(false)}
          onBound={bound}
          onPreview={(site, repository) => {
            setPicker(false);
            setError('');
            setPreview({ projectId: project.id, accountId: site.id, provider: site.provider, baseUrl: site.baseUrl, repository });
          }}
        />
      ) : null}
    </section>
  );
}
