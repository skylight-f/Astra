import { useEffect, useEffectEvent, useState } from 'react';
import { GithubLogoIcon } from '@phosphor-icons/react/dist/csr/GithubLogo';
import { GitlabLogoIcon } from '@phosphor-icons/react/dist/csr/GitlabLogo';
import { ArrowSquareOutIcon } from '@phosphor-icons/react/dist/csr/ArrowSquareOut';
import type { CodeHostProvider } from '@astra/shared';
import { openExternalHttpsUrlInMain } from '../../appShellBridge.js';
import { Button } from '../../ui/Button.js';
import { formatVisibleApplicationError } from '../../ui/ApplicationErrorDialog.js';
import { AstraApiError } from '../../transport/localApiTransport.js';
import './codeHosting.css';

export function HostIcon({ provider, size = 18 }: { provider: CodeHostProvider; size?: number }) {
  const Icon = provider === 'github' ? GithubLogoIcon : GitlabLogoIcon;
  return <Icon size={size} weight="duotone" aria-hidden="true" />;
}

export function hostMessage(error: unknown, zh: boolean) {
  if (error instanceof AstraApiError && error.error?.startsWith('ASTRA_CODE_HOST_')) {
    if (zh) return error.message;
    const messages: Record<string, string> = {
      AUTH: 'The token is invalid or expired. Update it in Integrations.',
      FORBIDDEN: 'Check the repository permissions and token scopes.',
      NOT_FOUND: 'The repository or item is missing or inaccessible.',
      TOKEN_MISSING: 'Update the access token in Integrations.',
      USER_CHANGED: 'This token belongs to a different account.',
      RATE_LIMIT: 'Rate limit reached. Try again later.',
      REDIRECT: 'Check the instance URL or rebind the moved repository.',
      ALREADY_BOUND: 'This repository is already linked to this project.',
      REPOSITORY_CHANGED: 'The repository identity changed. Select it again.',
      NETWORK: 'Check your network, proxy and HTTPS certificate.',
      TIMEOUT: 'The request timed out. Refresh to retry.',
      INVALID_RESPONSE: 'Check the instance URL and repository permissions.',
    };
    return messages[error.error.slice('ASTRA_CODE_HOST_'.length)] ?? 'Could not complete this request. Refresh the account and repository details.';
  }
  return formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en');
}

/** 每次切换账号、项目或页码都取消旧读取，旧页记录不会出现在新目标上。 */
export function useHostQuery<T>(key: string | null, load: (signal: AbortSignal) => Promise<T>) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ key: string; revision: number; data?: T; error?: unknown }>();
  const request = useEffectEvent(load);
  useEffect(() => {
    if (key === null) return;
    const controller = new AbortController();
    void request(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setResult({ key, revision, data });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setResult({ key, revision, error });
      },
    );
    return () => controller.abort();
  }, [key, revision]);
  const current = result?.key === key ? result : undefined;
  return {
    data: current?.data,
    error: current?.revision === revision ? current?.error : undefined,
    loading: key !== null && current?.revision !== revision,
    refresh: () => setRevision((value) => value + 1),
  };
}

export function HostLink({ url, label, zh }: { url: string; label: string; zh: boolean }) {
  const [failed, setFailed] = useState(false);
  async function open() {
    try {
      const result = await openExternalHttpsUrlInMain({ astra: window.astra, url });
      setFailed(!result.opened);
    } catch {
      setFailed(true);
    }
  }
  return (
    <>
      <Button size="compact" title={url} onClick={open}>
        {label}
        <ArrowSquareOutIcon size={14} />
      </Button>
      {failed ? (
        <span className="code-host-error" role="alert">
          {zh ? '无法打开链接' : 'Could not open URL'}
        </span>
      ) : null}
    </>
  );
}

export function HostPaging(props: { page: number; hasNext: boolean; busy: boolean; zh: boolean; onChange(page: number): void }) {
  if (!props.hasNext && props.page === 1) return null;
  return (
    <div className="code-host-paging">
      <Button size="compact" disabled={props.busy || props.page === 1} onClick={() => props.onChange(props.page - 1)}>
        {props.zh ? '上一页' : 'Previous'}
      </Button>
      <span>{props.zh ? `第 ${props.page} 页` : `Page ${props.page}`}</span>
      <Button size="compact" disabled={props.busy || !props.hasNext} onClick={() => props.onChange(props.page + 1)}>
        {props.zh ? '下一页' : 'Next'}
      </Button>
    </div>
  );
}
