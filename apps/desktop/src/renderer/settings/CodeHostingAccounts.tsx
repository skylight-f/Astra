import { useState } from 'react';
import { codeHostBaseUrl, codeHostNames, codeHostOrigins, type CodeHostAccount, type CodeHostProvider } from '@astra/shared';
import { Button } from '../ui/Button.js';
import { ConfirmPopconfirm } from '../ui/ConfirmPopconfirm.js';
import { FormDialog } from '../ui/FormDialog.js';
import type { CodeHostingClient } from '../features/integrations/codeHostingClient.js';
import { HostIcon, hostMessage, useHostQuery } from '../features/integrations/codeHostingUi.js';

type Editor = { provider: CodeHostProvider; account?: CodeHostAccount };

function AccountEditor(props: Editor & { zh: boolean; client: CodeHostingClient; onClose(): void; onSaved(account: CodeHostAccount): void }) {
  const { provider, account, zh } = props;
  const [baseUrl, setBaseUrl] = useState(account?.baseUrl ?? codeHostOrigins[provider]);
  const [label, setLabel] = useState(account?.label ?? '');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const site = codeHostBaseUrl(provider, baseUrl.trim());
  const name = codeHostNames[provider];
  async function save() {
    if (!site || busy || !token.trim()) return;
    setBusy(true);
    setError('');
    try {
      const saved = await props.client.saveAccount({ provider, baseUrl: site, label: label.trim(), token: token.trim() }, account?.id);
      setToken('');
      props.onSaved(saved);
    } catch (reason) {
      setError(hostMessage(reason, zh));
    } finally {
      setBusy(false);
    }
  }
  return (
    <FormDialog
      zh={zh}
      title={account ? (zh ? `更新 ${name} 令牌` : `Update ${name} token`) : zh ? `添加 ${name} 账号` : `Add ${name} account`}
      className="code-host-dialog"
      busy={busy}
      submitDisabled={!site || !token.trim()}
      submitLabel={zh ? '验证并保存' : 'Verify and save'}
      submitBusyLabel={zh ? '正在验证…' : 'Verifying…'}
      onClose={props.onClose}
      onSubmit={save}
      footerStatus={
        error ? (
          <span role="alert" className="code-host-error">
            {error}
          </span>
        ) : undefined
      }
    >
      {provider === 'gitlab' && !account ? (
        <label>
          <span>{zh ? 'GitLab 站点地址' : 'GitLab instance URL'}</span>
          <input
            type="url"
            value={baseUrl}
            aria-invalid={!site}
            placeholder="https://gitlab.example.com"
            required
            onChange={(event) => {
              setBaseUrl(event.currentTarget.value);
              setToken('');
              setError('');
            }}
          />
          <small>{site ? (zh ? '支持自托管实例，填写站点根地址。' : 'Self-managed instances are supported. Use the site root.') : zh ? '请输入 HTTPS 站点地址，不要包含 /api/v4。' : 'Enter an HTTPS site URL without /api/v4.'}</small>
        </label>
      ) : (
        <div className="code-host-identity">
          <HostIcon provider={provider} />
          {account ? `@${account.login} · ` : ''}
          {site}
        </div>
      )}
      <label>
        <span>{zh ? '账号备注（可选）' : 'Account label (optional)'}</span>
        <input value={label} maxLength={100} autoComplete="off" placeholder={zh ? '默认使用平台用户名' : 'Defaults to your username'} onChange={(event) => setLabel(event.currentTarget.value)} />
      </label>
      <label>
        <span>{zh ? '个人访问令牌' : 'Personal access token'}</span>
        <input
          type="password"
          autoComplete="new-password"
          value={token}
          required
          maxLength={4096}
          spellCheck={false}
          onChange={(event) => {
            setToken(event.currentTarget.value);
            setError('');
          }}
        />
        <small>
          {provider === 'github'
            ? zh
              ? '选择要访问的仓库，授予 Metadata、Issues、Pull requests 只读权限。'
              : 'Select repositories and allow read access to Metadata, Issues and Pull requests.'
            : zh
              ? '使用具有 read_api 权限的个人令牌。'
              : 'Use a personal token with the read_api scope.'}
        </small>
      </label>
      <p className="astra-form-description">{zh ? '令牌仅保存在本机系统凭据库，不用于 Git 推送。' : 'The token is stored in the system credential store and is not used for Git pushes.'}</p>
    </FormDialog>
  );
}

export function CodeHostingAccounts({ client, zh }: { client: CodeHostingClient; zh: boolean }) {
  const query = useHostQuery('accounts', (signal) => client.accounts(signal));
  const [editor, setEditor] = useState<Editor | null>(null);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState<{ text: string; failed?: boolean } | null>(null);
  async function run(account: CodeHostAccount, remove: boolean) {
    setBusy(account.id);
    setMessage(null);
    try {
      if (remove) {
        await client.deleteAccount(account.id);
        setMessage({ text: zh ? '已移除账号和对应的仓库绑定。' : 'Account and repository links removed.' });
        query.refresh();
      } else {
        const result = await client.verify(account.id);
        setMessage({ text: zh ? `已验证 ${account.label} · @${result.login}` : `Verified ${account.label} · @${result.login}` });
      }
    } catch (error) {
      setMessage({ text: hostMessage(error, zh), failed: true });
    } finally {
      setBusy('');
    }
  }
  return (
    <section className="third-party-instance-section code-host-accounts" aria-label="GitHub / GitLab">
      <header className="settings-section-heading model-connections-heading">
        <span>
          <strong>GitHub / GitLab</strong>
        </span>
        <div className="code-host-actions">
          {(['github', 'gitlab'] as const).map((provider) => (
            <Button key={provider} size="compact" disabled={!!busy || query.loading} onClick={() => setEditor({ provider })}>
              <HostIcon provider={provider} size={16} />
              {zh ? '添加' : 'Add'} {codeHostNames[provider]}
            </Button>
          ))}
        </div>
      </header>
      {query.error ? (
        <div role="alert" className="code-host-error">
          {hostMessage(query.error, zh)}{' '}
          <Button size="compact" onClick={query.refresh}>
            {zh ? '重试' : 'Retry'}
          </Button>
        </div>
      ) : null}
      {query.data?.length === 0 ? (
        <p className="code-host-help">{zh ? '连接账号后，可在项目的「远程仓库」中查看私有仓库、导入 Issue 和跟踪合并请求。' : 'Connect an account to view private repositories, import issues and follow reviews in Remote repositories.'}</p>
      ) : null}
      {query.data?.map((item) => (
        <div key={item.id} className="code-host-account-row">
          <HostIcon provider={item.provider} size={22} />
          <div>
            <strong>{item.label}</strong>
            <small>
              @{item.login} · {item.baseUrl}
            </small>
          </div>
          <div className="code-host-actions">
            <Button size="compact" disabled={!!busy} busy={busy === item.id} onClick={() => run(item, false)}>
              {zh ? '验证' : 'Verify'}
            </Button>
            <Button size="compact" disabled={!!busy} onClick={() => setEditor({ provider: item.provider, account: item })}>
              {zh ? '更新令牌' : 'Update token'}
            </Button>
            <ConfirmPopconfirm
              title={zh ? `移除账号「${item.label}」？` : `Remove ${item.label}?`}
              description={
                zh ? '将删除本机保存的令牌和所有项目中使用该账号的绑定。已导入任务、远端仓库和本地文件都会保留。' : 'Removes the saved token and links across projects. Imported tasks, remote repositories and local files are kept.'
              }
              okText={zh ? '移除' : 'Remove'}
              cancelText={zh ? '取消' : 'Cancel'}
              disabled={!!busy}
              onConfirm={() => run(item, true)}
            >
              <Button size="compact" disabled={!!busy}>
                {zh ? '移除' : 'Remove'}
              </Button>
            </ConfirmPopconfirm>
          </div>
        </div>
      ))}
      {message ? (
        <div className={message.failed ? 'code-host-error' : 'code-host-help'} role="status">
          {message.text}
        </div>
      ) : null}
      {editor ? (
        <AccountEditor
          {...editor}
          zh={zh}
          client={client}
          onClose={() => setEditor(null)}
          onSaved={(item) => {
            setEditor(null);
            setMessage({ text: zh ? `已验证并保存 ${item.label} · @${item.login}` : `Verified and saved ${item.label} · @${item.login}` });
            query.refresh();
          }}
        />
      ) : null}
    </section>
  );
}
