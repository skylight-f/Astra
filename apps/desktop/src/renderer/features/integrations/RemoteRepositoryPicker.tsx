import { useMemo, useState } from 'react';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import { CheckCircleIcon } from '@phosphor-icons/react/dist/csr/CheckCircle';
import { codeHostNames, codeHostRepositoryPath, publicCodeHosts, type CodeHostAccount, type CodeHostBinding, type CodeHostRepository } from '@astra/shared';
import type { DashboardClient, ProjectGitWorkbenchSnapshot, ProjectRecord } from '../../apiClient.js';
import { Button } from '../../ui/Button.js';
import { FormDialog } from '../../ui/FormDialog.js';
import { SourceListRow } from '../../ui/SourceListRow.js';
import { HostIcon, HostPaging, hostMessage, useHostQuery } from './codeHostingUi.js';

type PickerProps = {
  client: Pick<DashboardClient, 'codeHosting' | 'loadProjectGitWorkbench'>;
  project: ProjectRecord;
  accounts: CodeHostAccount[];
  bindings: CodeHostBinding[];
  zh: boolean;
  onClose(): void;
  onBound(binding: CodeHostBinding): void;
  onPreview(account: CodeHostAccount, repo: CodeHostRepository): void;
  onSettings(): void;
};

/** 仅读取当前项目的 Git 快照，不把本地路径或完整的远端地址传到托管平台。 */
function suggestedPaths(account: CodeHostAccount, snapshot?: ProjectGitWorkbenchSnapshot) {
  const paths = new Set<string>();
  for (const repository of snapshot?.repositories ?? []) {
    for (const remote of repository.snapshot.remoteDetails ?? []) {
      for (const address of [remote.fetchUrl, remote.pushUrl]) {
        const path = codeHostRepositoryPath(account, address);
        if (path) paths.add(path);
      }
    }
  }
  return [...paths];
}

export function RemoteRepositoryPicker(props: PickerProps) {
  const { client, zh, project, bindings } = props;
  const accounts = [...props.accounts, ...publicCodeHosts];
  const [accountId, setAccountId] = useState(accounts[0].id);
  const account = accounts.find((site) => site.id === accountId) ?? accounts[0];
  const available = accounts.filter((site) => site.provider === account.provider);
  const [page, setPage] = useState(1);
  const [input, setInput] = useState('');
  const [selected, setSelected] = useState<CodeHostRepository>();
  const [busy, setBusy] = useState<'lookup' | 'bind'>();
  const [error, setError] = useState('');
  const local = useHostQuery(project.id, () => client.loadProjectGitWorkbench(project.id, false));
  const paths = useMemo(() => suggestedPaths(account, local.data), [account, local.data]);
  const repos = useHostQuery(account.userId ? `${account.id}:${page}` : null, (signal) => client.codeHosting.repositories(account.id, page, signal));
  const linked = (repo: CodeHostRepository) => bindings.some((row) => row.provider === account.provider && row.baseUrl === account.baseUrl && row.repository.id === repo.id);
  const placeholder = account.provider === 'github' ? 'owner/repository' : 'group/subgroup/project';

  function changeInput(text: string) {
    setInput(text);
    setError('');
    setSelected(undefined);
  }

  function chooseAccount(id: string) {
    if (id === account.id || busy) return;
    setAccountId(id);
    changeInput('');
    setPage(1);
  }

  async function lookup(value: string) {
    if (busy) return;
    changeInput(value);
    const path = codeHostRepositoryPath(account, value);
    if (!path) {
      setError(zh ? `请填写 ${account.baseUrl} 的仓库地址或 ${placeholder} 路径。` : `Use a repository URL on ${account.baseUrl} or a ${placeholder} path.`);
      return;
    }
    setBusy('lookup');
    try {
      setSelected(await client.codeHosting.resolve(account.id, path));
    } catch (reason) {
      setError(hostMessage(reason, zh));
    } finally {
      setBusy(undefined);
    }
  }

  async function submit() {
    if (busy) return;
    if (!selected) return lookup(input);
    if (linked(selected)) return;
    setBusy('bind');
    setError('');
    try {
      const result = await client.codeHosting.bind(project.id, { accountId: account.id, path: selected.path, repositoryId: selected.id });
      props.onBound(result);
    } catch (reason) {
      setError(hostMessage(reason, zh));
    } finally {
      setBusy(undefined);
    }
  }

  const alreadyLinked = selected && linked(selected);
  return (
    <FormDialog
      title={zh ? '绑定远程仓库' : 'Link repository'}
      titleHint={project.name}
      className="code-host-dialog code-host-picker"
      zh={zh}
      busy={!!busy}
      submitDisabled={!!alreadyLinked || (!input.trim() && !selected)}
      submitLabel={selected ? (zh ? '绑定仓库' : 'Link repository') : zh ? '查找仓库' : 'Find repository'}
      submitBusyLabel={busy === 'bind' ? (zh ? '绑定中…' : 'Linking…') : zh ? '查找中…' : 'Searching…'}
      onClose={props.onClose}
      onSubmit={submit}
      footerStatus={
        error ? (
          <span className="code-host-error" role="alert">
            {error}
          </span>
        ) : undefined
      }
      footerLeading={
        <Button size="compact" onClick={props.onSettings} disabled={!!busy}>
          {zh ? '管理账号' : 'Manage accounts'}
        </Button>
      }
    >
      <div className="code-host-platforms" role="group" aria-label={zh ? '代码托管平台' : 'Hosting provider'}>
        {publicCodeHosts.map((guest) => (
          <Button
            key={guest.provider}
            aria-pressed={account.provider === guest.provider}
            onClick={() => {
              if (account.provider !== guest.provider) chooseAccount(props.accounts.find((site) => site.provider === guest.provider)?.id ?? guest.id);
            }}
          >
            <HostIcon provider={guest.provider} />
            {codeHostNames[guest.provider]}
          </Button>
        ))}
      </div>
      {available.length > 1 ? (
        <label>
          <span>{zh ? '访问账号' : 'Account'}</span>
          <select value={account.id} onChange={(event) => chooseAccount(event.currentTarget.value)}>
            {available.map((site) => (
              <option key={site.id} value={site.id}>
                {site.userId ? `${site.label} · @${site.login} · ${site.baseUrl}` : `${site.baseUrl} · ${zh ? '公开仓库（免登录）' : 'Public repositories (guest)'}`}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <small className="code-host-help">{zh ? `可免登录预览和绑定 ${codeHostNames[account.provider]}.com 的公开仓库。` : `Preview and link public repositories on ${codeHostNames[account.provider]}.com without signing in.`}</small>
      )}
      <label>
        <span>{zh ? '仓库地址或路径' : 'Repository URL or path'}</span>
        <input value={input} placeholder={placeholder} autoComplete="off" spellCheck={false} maxLength={2048} onChange={(event) => changeInput(event.currentTarget.value)} />
        <small>{zh ? '可粘贴 HTTPS 或 SSH 地址。绑定不会克隆仓库或更改本地 Git 配置。' : 'Paste an HTTPS or SSH URL. Linking leaves local files and Git configuration unchanged.'}</small>
      </label>
      {selected ? (
        <div className="code-host-preview" role="status">
          <HostIcon provider={account.provider} size={24} />
          <div>
            <strong>{selected.path}</strong>
            <small>{alreadyLinked ? (zh ? '当前项目已绑定' : 'Already linked') : [account.baseUrl, selected.defaultBranch].filter(Boolean).join(' · ')}</small>
          </div>
          {alreadyLinked ? (
            <CheckCircleIcon size={20} />
          ) : (
            <Button size="compact" onClick={() => props.onPreview(account, selected)}>
              {zh ? '先预览' : 'Preview'}
            </Button>
          )}
        </div>
      ) : null}
      {paths.length ? (
        <div className="code-host-options">
          <strong>{zh ? '本地 Git 匹配' : 'Local Git matches'}</strong>
          {paths.map((path) => (
            <SourceListRow key={path} level="nested" surface="fill" icon={<MagnifyingGlassIcon size={16} />} label={path} buttonProps={{ type: 'button', title: path, onClick: () => lookup(path) }} />
          ))}
        </div>
      ) : local.error ? (
        <small className="code-host-help">{zh ? '未能读取本地 Git，可直接填写仓库路径。' : 'Local Git is unavailable. Enter a repository path instead.'}</small>
      ) : null}
      {account.userId ? (
        <div className="code-host-options" aria-busy={repos.loading}>
          <strong>{zh ? '账号下的仓库' : 'Account repositories'}</strong>
          {repos.loading ? <small role="status">{zh ? '读取中…' : 'Loading…'}</small> : null}
          {repos.error ? (
            <div role="alert" className="code-host-error">
              {hostMessage(repos.error, zh)}{' '}
              <Button size="compact" onClick={repos.refresh}>
                {zh ? '重试' : 'Retry'}
              </Button>
            </div>
          ) : null}
          {repos.data?.items.length === 0 ? <small>{zh ? '没有可列出的仓库，可以输入路径查找。' : 'No repositories listed. Try entering a path.'}</small> : null}
          {repos.data?.items.map((repo) => (
            <SourceListRow
              key={repo.id}
              level="nested"
              surface="fill"
              icon={<HostIcon provider={account.provider} size={16} />}
              label={repo.path}
              selected={selected?.id === repo.id}
              state={linked(repo) ? (zh ? '已绑定' : 'Linked') : undefined}
              buttonProps={{
                type: 'button',
                title: repo.path,
                disabled: linked(repo),
                onClick: () => {
                  changeInput(repo.path);
                  setSelected(repo);
                },
              }}
            />
          ))}
          <HostPaging page={page} hasNext={!!repos.data?.hasNext} busy={repos.loading || !!busy} zh={zh} onChange={setPage} />
        </div>
      ) : null}
    </FormDialog>
  );
}
