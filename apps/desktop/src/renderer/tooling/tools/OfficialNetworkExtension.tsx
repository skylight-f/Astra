import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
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
export function OfficialNetworkExtension({ zh, market, network, catalog }: { zh: boolean; market: boolean; network?: OfficialNetworkStatus; catalog: OfficialNetworkCatalog }) {
  const bridge = window.officialNetworkExtension;
  const shared = useOfficialNetworkExtension();
  const { state, loading } = network ?? shared;
  const { release, checking } = catalog;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [action, setAction] = useState<Change>();
  if (!bridge || !state || !state.supported || (!market && !state.version && !state.broken)) return null;
  const canOperate = state.channel === 'experimental' || state.demo;
  const available = canOperate && !loading;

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
    if (!action || !available || busy || (action === 'install' && (!release || state!.broken))) return;
    const operation = action;
    setBusy(true);
    setError('');
    try {
      await bridge!.request(operation, operation === 'install' ? release?.sequence : undefined);
      (network ?? shared).refresh();
      if (operation === 'install') {
        catalog.clear();
        void catalog.refresh();
      }
      setAction(undefined);
    } catch {
      setAction(undefined);
      (network ?? shared).refresh();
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
        ? '安装官方网络插件预览版？'
        : 'Install the official preview network extension?'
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
    <article className="extension-marketplace-source">
      <header>
        <span>
          <strong>
            {name}
            <ChannelTag channel="preview" zh={zh} />
          </strong>
          <small>{zh ? 'Apple 芯片 Mac 本机 HTTP/SOCKS 代理、订阅和分流' : 'Local HTTP/SOCKS proxy, subscriptions and routing for Apple silicon Macs'}</small>
          <small>
            {market
              ? [zh ? '官方' : 'Official', release?.version ?? (checking ? (zh ? '正在核验…' : 'Verifying…') : zh ? '待核验' : 'Pending verification')].join(' · ')
              : state.broken
                ? zh
                  ? '校验失败'
                  : 'Invalid package'
                : [state.version, officialNetworkEntry(state) ? (zh ? '已启用' : 'Enabled') : zh ? '已停用' : 'Disabled'].filter(Boolean).join(' · ')}
          </small>
        </span>
        {market ? (
          <Button size="compact" disabled={busy || checking || !available} onClick={discover}>
            {zh ? '查看可安装版本' : 'Find available version'}
          </Button>
        ) : null}
      </header>
      {state.demo ? <p className="skills-inline-note">{zh ? '当前是隔离演示版，不读取真实订阅或外网。' : 'Isolated demo; no real subscriptions or internet access.'}</p> : null}
      <p className="skills-inline-note">
        {zh ? '其他应用须手动配置本机代理。不会自动启动或接管系统代理、TUN、企业 VPN。' : 'Other apps must configure the local proxy manually. No automatic startup or system proxy, TUN, or enterprise VPN takeover.'}
      </p>
      {state.broken || (state.enabled && !officialNetworkEntry(state)) ? (
        <p role="alert" className="skills-inline-error">
          {zh ? '安装记录或入口无法核验，目前不可运行。请卸载后重新安装。' : 'Installation or entry could not be verified and cannot run. Uninstall and try again.'}
        </p>
      ) : null}
      {market && release ? (
        <div className="extension-component-row">
          <small>
            {release.version} · {Math.ceil(release.bytes / 1024)} KiB · Mihomo {release.coreVersion}
          </small>
          <Button size="compact" variant="primary" disabled={busy || !available || release.version === state.version || state.broken} onClick={() => setAction('install')}>
            {release.version === state.version ? (zh ? '已安装' : 'Installed') : state.version ? (zh ? '更新' : 'Update') : zh ? '安装' : 'Install'}
          </Button>
        </div>
      ) : null}
      {!market && state.version && !state.broken ? <p className="skills-inline-note">{zh ? '在右上角「插件设置」中管理订阅和分流规则。' : 'Use Plugin settings in the upper-right to manage subscriptions and routing rules.'}</p> : null}
      {!market && (state.version || state.broken) ? (
        <div className="extension-component-row">
          {state.version && !state.broken ? (
            <Button size="compact" disabled={busy || !available} onClick={() => setAction(state.enabled ? 'disable' : 'enable')}>
              {state.enabled ? (zh ? '停用' : 'Disable') : zh ? '启用' : 'Enable'}
            </Button>
          ) : null}
          <Button size="compact" disabled={busy || !available} onClick={() => setAction('remove')}>
            {zh ? '卸载' : 'Uninstall'}
          </Button>
        </div>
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
          submitLabel={action === 'install' ? (zh ? '安装预览版' : 'Install preview version') : zh ? '确认' : 'Confirm'}
          submitDisabled={!available || (action === 'install' && !release)}
          description={
            action === 'install'
              ? zh
                ? '这是官方可选预览版。安装包单独下载并校验签名，只提供本机 HTTP/SOCKS 代理，其他应用须手动配置。不会自动启动，不接管系统代理、TUN 或企业 VPN。 本插件不是企业网络隔离方案，仅放行明确公开且获准的目标。'
                : 'This optional official preview downloads and verifies a signed package. It provides only a local HTTP/SOCKS proxy which other apps must configure manually. It never starts automatically or takes over the system proxy, TUN, or enterprise VPN. It is not an enterprise network isolation solution. Allow only explicitly public and authorized destinations.'
              : action === 'enable'
                ? zh
                  ? '启用只开放插件设置，不会自动启动代理。'
                  : 'Enabling opens plugin settings without automatically starting the proxy.'
                : zh
                  ? '停用或卸载会停止本机代理，不修改系统或企业网络。'
                  : 'Disabling or uninstalling stops the local proxy without modifying system or enterprise networking.'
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
