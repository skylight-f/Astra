import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { GlobeIcon } from '@phosphor-icons/react/dist/csr/Globe';
import { Button, FormDialog } from '../toolPageHost.js';
import { ChannelTag } from './OfficialWorkbenches.js';
import './officialNetworkExtension.css';

export type OfficialNetworkState = { supported: boolean; demo: boolean; version?: string; enabled: boolean; entry?: string; broken: boolean; channel?: 'experimental' };
type Release = { version: string; sequence: number; bytes: number; coreVersion: string; channel: 'experimental' };
type Change = 'install' | 'enable' | 'disable' | 'remove';
declare global {
  interface Window {
    officialNetworkExtension?: {
      request: (action: string, input?: unknown) => Promise<unknown>;
      observe: (callback: (value: OfficialNetworkState) => void) => () => void;
    };
  }
}

const messageProtocol = 'astra-network-v1';
const workerMethods = new Set([
  'getState',
  'loadSubscription',
  'refreshSubscription',
  'renameSubscription',
  'deleteSubscription',
  'loadExample',
  'setRules',
  'setPort',
  'selectNode',
  'probeNodes',
  'cancelProbes',
  'setFailover',
  'setScope',
  'start',
  'apply',
  'stop',
  'diagnose',
  'explainRule',
  'testConnection',
]);
const releaseVersion = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/u;
const trustedEntry = /^astra-network-extension:\/\/[a-f0-9-]{36}\/index\.html$/u;
function visibleError(error: unknown, zh: boolean) {
  const value = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /u, '') : '';
  // 只转发宿主已整理的简短中文操作提示，不回显原始网络日志、路径、账号或密钥。
  return /^[\p{Script=Han}\s，。；：？！、（）「」–—0-9]{1,120}$/u.test(value) ? value : zh ? '网络管理操作失败，请检查状态后重试。' : 'The network operation failed. Check the status and try again.';
}

/** 官方状态在同一窗口共用；异步读取不能盖掉之后的观察事件。 */
export interface OfficialNetworkStatus {
  state?: OfficialNetworkState;
  loading: boolean;
  error?: 'unavailable';
  refresh(): void;
}
const listeners = new Set<() => void>();
let disposeObservation: (() => void) | undefined;
let generation = 0;
let observationEpoch = 0;
let snapshot: OfficialNetworkStatus = { loading: Boolean(window.officialNetworkExtension), refresh };
function publish(next: Omit<OfficialNetworkStatus, 'refresh'>) {
  snapshot = { ...next, refresh };
  for (const listener of listeners) listener();
}
function validatedState(value: unknown): OfficialNetworkState | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { supported, demo, version, enabled, entry, broken, channel } = value as Record<string, unknown>;
  if (
    typeof supported !== 'boolean' ||
    typeof demo !== 'boolean' ||
    typeof enabled !== 'boolean' ||
    typeof broken !== 'boolean' ||
    (version !== undefined && (typeof version !== 'string' || !releaseVersion.test(version))) ||
    (channel !== undefined && channel !== 'experimental') ||
    (supported && !demo && channel !== 'experimental') ||
    (entry !== undefined && typeof entry !== 'string')
  )
    return undefined;
  return { supported, demo, version, enabled, entry, broken, channel };
}
function validatedRelease(value: unknown, demo: boolean): Release | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { version, sequence, bytes, coreVersion, channel } = value as Record<string, unknown>;
  if (
    typeof version !== 'string' ||
    !releaseVersion.test(version) ||
    typeof sequence !== 'number' ||
    !Number.isSafeInteger(sequence) ||
    sequence <= 0 ||
    typeof bytes !== 'number' ||
    !Number.isSafeInteger(bytes) ||
    bytes <= 0 ||
    typeof coreVersion !== 'string' ||
    (!/^v?\d{1,5}\.\d{1,5}\.\d{1,5}$/u.test(coreVersion) && !(demo && coreVersion === 'DEMO')) ||
    (channel !== 'experimental' && !(demo && channel === undefined))
  )
    return undefined;
  return { version, sequence, bytes, coreVersion, channel: 'experimental' };
}
function refresh() {
  const bridge = window.officialNetworkExtension;
  if (!bridge || !listeners.size) return;
  const read = ++generation;
  const epoch = observationEpoch;
  publish({ state: snapshot.state, loading: true });
  void bridge.request('status').then(
    (value) => {
      if (read !== generation || epoch !== observationEpoch || !listeners.size) return;
      const state = validatedState(value);
      publish(state ? { state, loading: false } : { loading: false, error: 'unavailable' });
    },
    () => {
      if (read === generation && epoch === observationEpoch && listeners.size) publish({ loading: false, error: 'unavailable' });
    },
  );
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  const bridge = window.officialNetworkExtension;
  if (bridge && !disposeObservation) {
    // 重挂载须重读宿主，不把已停用的历史 endpoint 短暂复用。
    publish({ loading: true });
    disposeObservation = bridge.observe((value) => {
      if (!listeners.size) return;
      observationEpoch++;
      const state = validatedState(value);
      publish(state ? { state, loading: false } : { loading: false, error: 'unavailable' });
    });
    refresh();
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      generation++;
      disposeObservation?.();
      disposeObservation = undefined;
      snapshot = { loading: Boolean(window.officialNetworkExtension), refresh };
    }
  };
}
export function useOfficialNetworkExtension(): OfficialNetworkStatus {
  return useSyncExternalStore(subscribe, () => snapshot);
}

/** 市场列表和详情共用宿主验证过的候选信息；安装版本不能代替市场版本。 */
export interface OfficialNetworkCatalog {
  release?: Release;
  checking: boolean;
  refresh(): Promise<Release | undefined>;
  clear(): void;
}
export function useOfficialNetworkCatalog(open: boolean, state?: OfficialNetworkState): OfficialNetworkCatalog {
  const available = Boolean(open && state?.supported && (state.channel === 'experimental' || state.demo));
  const demo = state?.demo === true;
  const [release, setRelease] = useState<Release>();
  const [checking, setChecking] = useState(false);
  const generation = useRef(0);
  const pending = useRef<Promise<Release | undefined> | null>(null);
  const clear = useCallback(() => {
    generation.current++;
    pending.current = null;
    setRelease(undefined);
    setChecking(false);
  }, []);
  const refresh = useCallback((): Promise<Release | undefined> => {
    const bridge = window.officialNetworkExtension;
    if (!available || !bridge) return Promise.resolve(undefined);
    if (pending.current) return pending.current;
    const read = ++generation.current;
    setRelease(undefined);
    setChecking(true);
    const request = bridge
      .request('discover')
      .then(
        (value) => (read === generation.current ? validatedRelease(value, demo) : undefined),
        () => undefined,
      )
      .then((candidate) => {
        if (read === generation.current) setRelease(candidate);
        return candidate;
      })
      .finally(() => {
        if (read === generation.current) {
          pending.current = null;
          setChecking(false);
        }
      });
    pending.current = request;
    return request;
  }, [available, demo]);
  useEffect(() => {
    if (available) void refresh();
    else clear();
    return () => {
      generation.current++;
      pending.current = null;
    };
  }, [available, clear, refresh]);
  return { release, checking, refresh, clear };
}

/** 仅可信宿主签名安装并启用的狭义自定义协议入口可挂载。 */
export function officialNetworkEntry(state?: OfficialNetworkState): string | undefined {
  return state?.supported && (state.channel === 'experimental' || state.demo) && state.version && state.enabled && !state.broken && state.entry && trustedEntry.test(state.entry) ? state.entry : undefined;
}
export function OfficialNetworkExtension({
  zh,
  market,
  network,
  catalog,
  onOpenSettings,
  detail,
}: {
  zh: boolean;
  market: boolean;
  network: OfficialNetworkStatus;
  catalog: OfficialNetworkCatalog;
  onOpenSettings(): void;
  detail?: boolean;
}) {
  const bridge = window.officialNetworkExtension;
  const { state, loading } = network;
  const { release, checking } = catalog;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [action, setAction] = useState<Change>();
  if (!bridge || !state || !state.supported || (!market && !state.version && !state.broken)) return null;
  const canOperate = state.channel === 'experimental' || state.demo;
  const available = canOperate && !loading;
  const configured = Boolean(officialNetworkEntry(state));
  const canInstall = market && release && release.version !== state.version && !state.broken;
  const installLabel = state.version ? (zh ? '更新' : 'Update') : zh ? '安装' : 'Install';
  const installedLabel = state.broken ? (zh ? '校验失败' : 'Invalid package') : configured ? (zh ? '已启用' : 'Enabled') : zh ? '已停用' : 'Disabled';
  const releaseLabel = release
    ? [release.version, 'Mihomo ' + release.coreVersion, (release.bytes / 1024 ** 2).toFixed(1) + ' MiB'].join(' · ')
    : checking
      ? zh
        ? '正在核验版本…'
        : 'Verifying release…'
      : zh
        ? '暂未取得可核验版本'
        : 'No verified release available';

  async function discover() {
    if (!available || busy || checking) return;
    setBusy(true);
    setError('');
    try {
      const candidate = await catalog.refresh();
      if (!candidate) throw new Error('invalid release');
    } catch {
      setError(zh ? '暂未取得可核验的官方预览版，安装状态没有变更。请稍后重试。' : 'No verifiable official preview release was found. Installation state is unchanged. Try again later.');
    } finally {
      setBusy(false);
    }
  }
  async function confirm() {
    if (!action || !available || busy || (action === 'install' && !canInstall)) return;
    const operation = action;
    setBusy(true);
    setError('');
    try {
      await bridge!.request(operation, operation === 'install' ? release?.sequence : undefined);
      network.refresh();
      if (operation === 'install') {
        catalog.clear();
        void catalog.refresh();
      }
      setAction(undefined);
    } catch {
      setAction(undefined);
      network.refresh();
      catalog.clear();
      setError(
        operation === 'install'
          ? zh
            ? '预览版安装未确认。请检查网络及安装校验状态后重试。'
            : 'Preview installation was not confirmed. Check connectivity and verification status, then retry.'
          : zh
            ? '操作结果未确认，正在重新读取安装状态。'
            : 'The operation was not confirmed. Installation status is being refreshed.',
      );
    } finally {
      setBusy(false);
    }
  }
  const name = zh ? 'Astra 网络管理' : 'Astra Network Management';
  const title =
    action === 'install'
      ? zh
        ? `${installLabel}网络管理预览版 ${release?.version ?? ''}？`
        : `${installLabel} Network Management preview ${release?.version ?? ''}?`
      : action === 'remove'
        ? zh
          ? '卸载网络管理？'
          : 'Uninstall Network Management?'
        : action === 'disable'
          ? zh
            ? '停用网络管理？'
            : 'Disable Network Management?'
          : zh
            ? '启用网络管理？'
            : 'Enable Network Management?';
  return (
    <article className={detail ? 'network-extension network-extension-detail' : 'network-extension'} aria-label={name}>
      <header>
        <div className="network-extension-title">
          <GlobeIcon size={detail ? 36 : 28} weight="duotone" aria-hidden="true" />
          <div>
            <h2>
              {name} <ChannelTag channel="preview" zh={zh} />
            </h2>
            <small role="status">
              {market ? [zh ? '官方' : 'Official', releaseLabel].join(' · ') : [state.version, installedLabel].filter(Boolean).join(' · ')}
              {market && state.version ? ` · ${zh ? '已安装' : 'Installed'}${state.version === release?.version ? '' : ' ' + state.version} · ${installedLabel}` : null}
            </small>
          </div>
        </div>
        <div className="network-extension-actions">
          {market ? (
            <Button size="compact" disabled={busy || checking || !available} onClick={discover}>
              {checking ? (zh ? '正在核验…' : 'Verifying…') : release ? (zh ? '重新核验' : 'Check again') : zh ? '重试' : 'Retry'}
            </Button>
          ) : (
            <Button size="compact" disabled={busy || !available} onClick={() => setAction('remove')}>
              {zh ? '卸载' : 'Uninstall'}
            </Button>
          )}
          {state.version && !state.broken && (!market || !state.enabled) ? (
            <Button size="compact" disabled={busy || !available} onClick={() => setAction(state.enabled ? 'disable' : 'enable')}>
              {state.enabled ? (zh ? '停用' : 'Disable') : zh ? '启用' : 'Enable'}
            </Button>
          ) : null}
          {configured ? (
            <Button size="compact" variant={canInstall ? 'secondary' : 'primary'} disabled={busy || loading} onClick={onOpenSettings}>
              {zh ? '打开设置' : 'Open settings'}
            </Button>
          ) : null}
          {canInstall ? (
            <Button size="compact" variant="primary" disabled={busy || checking || !available} onClick={() => setAction('install')}>
              {installLabel}
            </Button>
          ) : null}
        </div>
      </header>
      {state.demo ? <p className="skills-inline-note">{zh ? '当前是隔离演示版，不读取真实订阅或外网。' : 'Isolated demo. No real subscriptions or internet access.'}</p> : null}
      {state.broken || (state.enabled && !configured) ? (
        <p role="alert" className="skills-inline-error">
          {zh ? '安装记录或入口无法核验，目前不可运行。请卸载后重新安装。' : 'Installation or entry could not be verified. Uninstall and reinstall the plugin.'}
        </p>
      ) : null}
      <p className="network-extension-intro">
        {zh
          ? '适用于 Apple 芯片 Mac 的本机 HTTP/SOCKS 代理。代理需手动启动，共享给系统前会请求确认。不会接管 TUN 或企业 VPN。'
          : 'Local HTTP/SOCKS proxy for Apple silicon Macs. Start manually and confirm before sharing with macOS. TUN and enterprise VPNs stay unchanged.'}
      </p>
      {detail ? (
        <details className="network-extension-guide">
          <summary>{zh ? '如何配置代理' : 'How to set up the proxy'}</summary>
          <ol>
            <li>{zh ? '安装并启用插件后，打开设置，在「订阅」中导入提供方的 HTTPS 订阅地址。' : 'Install and enable the plugin. Open settings and import your provider’s HTTPS URL in Subscriptions.'}</li>
            <li>{zh ? '在「节点」中选择一个节点，在「分流规则」中添加并保存允许代理的公网域名。' : 'Choose a node. Under Routing rules, add and save the public domains allowed through the proxy.'}</li>
            <li>
              {zh ? '确认使用范围和端口，点击「启动代理」。运行中切换节点或修改规则后，点击「应用更改」。' : 'Check the scope and port, then choose Start proxy. Use Apply changes after switching nodes or editing rules while running.'}
            </li>
          </ol>
        </details>
      ) : null}
      {error ? (
        <p className="skills-inline-error" role="alert">
          {error}
        </p>
      ) : null}
      {action ? (
        <FormDialog
          title={title}
          zh={zh}
          busy={busy}
          danger={action === 'remove'}
          submitLabel={action === 'install' ? installLabel : action === 'remove' ? (zh ? '卸载并清除配置' : 'Uninstall and clear settings') : zh ? '确认' : 'Confirm'}
          submitDisabled={!available || (action === 'install' && !canInstall)}
          description={
            action === 'install'
              ? state.version
                ? zh
                  ? '更新会停止当前代理并撤销本次系统共享，保留订阅和规则。更新后需手动启动代理。'
                  : 'Updating stops the current proxy and ends system sharing. Subscriptions and rules are retained. Restart the proxy manually after updating.'
                : zh
                  ? 'Astra 将单独下载并验证插件和 Mihomo 核心。安装后会启用插件，代理仍需手动启动。'
                  : 'Astra downloads and verifies the plugin and Mihomo core separately. Installation enables the plugin. Start the proxy manually when ready.'
              : action === 'enable'
                ? zh
                  ? '启用只开放插件设置，不会自动启动代理。'
                  : 'Enabling makes settings available. The proxy stays off until started manually.'
                : action === 'remove'
                  ? zh
                    ? '卸载会停止本机代理、撤销本次系统共享，并删除本机保存的订阅、节点和分流规则。若要保留配置，请改用「停用」。'
                    : 'Uninstalling stops the proxy, ends system sharing and removes local subscriptions, nodes and routing rules. Choose Disable to keep your settings.'
                  : zh
                    ? '停用会停止本机代理并撤销本次系统共享，保留订阅和分流规则。'
                    : 'Disabling stops the local proxy and ends system sharing. Subscriptions and rules are retained.'
          }
          onClose={() => setAction(undefined)}
          onSubmit={confirm}
        />
      ) : null}
    </article>
  );
}

/** 设置页由上层决定可见性，离开设置或停用时 React 会销毁该 iframe。 */
export function OfficialNetworkSettings({ zh, state }: { zh: boolean; state?: OfficialNetworkState }) {
  const entry = officialNetworkEntry(state);
  if (!entry) return <p className="skills-inline-note">{zh ? '仅启用并验证官方网络预览插件后，才可管理本机代理。' : 'Enable and verify the official preview network extension to manage the local proxy.'}</p>;
  return <NetworkExtensionFrame key={entry} entry={entry} zh={zh} demo={Boolean(state?.demo)} />;
}
function NetworkExtensionFrame({ entry, zh, demo }: { entry: string; zh: boolean; demo: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const title = zh ? 'Astra 网络管理' : 'Astra Network Management';
  function ready() {
    const shell = document.querySelector('.astra-shell');
    const theme = shell?.classList.contains('theme-dark') || (!shell?.classList.contains('theme-light') && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
    frame.current?.contentWindow?.postMessage({ protocol: messageProtocol, type: 'ready', language: zh ? 'zh-CN' : 'en-US', theme, demo }, '*');
  }
  useEffect(() => {
    let alive = true;
    const pending = new Set<number>();
    function onMessage(message: MessageEvent) {
      const child = frame.current?.contentWindow;
      // sandbox 不赋予同源身份，故必须同时绑定本 iframe 唯一的 WindowProxy 和消息协议。
      if (!child || message.source !== child || message.origin !== 'null' || !message.data || message.data.protocol !== messageProtocol) return;
      if (message.data.type === 'hello') {
        ready();
        return;
      }
      const { id, action, input, type } = message.data as Record<string, unknown>;
      if (!window.officialNetworkExtension || type !== 'request' || typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || pending.has(id) || pending.size >= 12 || typeof action !== 'string' || !workerMethods.has(action)) return;
      pending.add(id);
      const response = (result: { ok: boolean; value?: unknown; error?: string }) => {
        if (alive && frame.current?.contentWindow === child) child.postMessage({ protocol: messageProtocol, type: 'response', id, ...result }, '*');
      };
      void window.officialNetworkExtension
        .request('control', { entry, method: action, value: input })
        .then(
          (value) => response({ ok: true, value }),
          (error: unknown) => response({ ok: false, error: visibleError(error, zh) }),
        )
        .finally(() => pending.delete(id));
    }
    window.addEventListener('message', onMessage);
    const theme = window.matchMedia('(prefers-color-scheme: dark)');
    theme.addEventListener('change', ready);
    // 显式切换浅色/深色也即时同步到独立设置界面。
    const shell = document.querySelector('.astra-shell');
    const themeObserver = new MutationObserver(ready);
    if (shell) themeObserver.observe(shell, { attributes: true, attributeFilter: ['class'] });
    return () => {
      alive = false;
      window.removeEventListener('message', onMessage);
      theme.removeEventListener('change', ready);
      themeObserver.disconnect();
    };
  }, [entry, zh, demo]);
  return <iframe className="official-network-settings-frame" ref={frame} sandbox="allow-scripts" title={title} src={entry} onLoad={ready} />;
}
