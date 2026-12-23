import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button, FormDialog } from '../toolPageHost.js';
import './officialNetworkExtension.css';

export type OfficialNetworkState = { supported: boolean; demo: boolean; version?: string; enabled: boolean; entry?: string; broken: boolean };
type Release = { version: string; sequence: number; bytes: number; coreVersion: string };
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
  'getVpnStatus',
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
const trustedEntry = /^astra-network-extension:\/\/[a-f0-9-]{36}\/index\.html$/u;
function visibleError(error: unknown, zh: boolean) {
  const value = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /u, '') : '';
  return value && value.length < 150 && !/https?:\/\/|password|token|secret|\/Users\//iu.test(value) ? value : zh ? '网络管理操作失败，请重试。' : 'The network operation failed. Try again.';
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
  const { supported, demo, version, enabled, entry, broken } = value as Record<string, unknown>;
  if (
    typeof supported !== 'boolean' ||
    typeof demo !== 'boolean' ||
    typeof enabled !== 'boolean' ||
    typeof broken !== 'boolean' ||
    (version !== undefined && typeof version !== 'string') ||
    (entry !== undefined && typeof entry !== 'string')
  )
    return undefined;
  return { supported, demo, version, enabled, entry, broken };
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

/** 仅可信宿主签名安装并启用的狭义自定义协议入口可挂载。 */
export function officialNetworkEntry(state?: OfficialNetworkState): string | undefined {
  return state?.supported && state.version && state.enabled && !state.broken && state.entry && trustedEntry.test(state.entry) ? state.entry : undefined;
}
export function OfficialNetworkExtension({ zh, market, network }: { zh: boolean; market: boolean; network?: OfficialNetworkStatus }) {
  const bridge = window.officialNetworkExtension;
  const shared = useOfficialNetworkExtension();
  const { state } = network ?? shared;
  const [release, setRelease] = useState<Release>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [action, setAction] = useState<Change>();
  if (!bridge || !state || !state.supported || (!market && !state.version && !state.broken)) return null;

  async function discover() {
    setBusy(true);
    setError('');
    try {
      setRelease((await bridge!.request('discover')) as Release);
    } catch (reason) {
      setRelease(undefined);
      setError(visibleError(reason, zh));
    } finally {
      setBusy(false);
    }
  }
  async function confirm() {
    if (!action) return;
    const operation = action;
    setBusy(true);
    setError('');
    try {
      await bridge!.request(operation, operation === 'install' ? release?.sequence : undefined);
      (network ?? shared).refresh();
      if (operation === 'install') {
        setRelease(undefined);
      }
      setAction(undefined);
    } catch (reason) {
      setAction(undefined);
      setError(visibleError(reason, zh));
    } finally {
      setBusy(false);
    }
  }
  const name = zh ? 'Astra 网络管理' : 'Astra Network Management';
  const title =
    action === 'install'
      ? zh
        ? '安装官方网络插件？'
        : 'Install the official network extension?'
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
            {state.version ? ` · ${state.version}` : ''}
          </strong>
          <small>{zh ? '官方可选插件 · 本机代理、订阅及系统 VPN 状态' : 'Optional official extension · Local proxy, subscriptions, and system VPN status'}</small>
        </span>
        {market ? (
          <Button size="compact" disabled={busy} onClick={discover}>
            {zh ? '查看可安装版本' : 'Find available version'}
          </Button>
        ) : null}
      </header>
      {state.demo ? <p className="skills-inline-note">{zh ? '当前是隔离演示版，不读取系统 VPN 或真实订阅。' : 'Isolated demo; system VPN and real subscriptions are not used.'}</p> : null}
      {state.broken ? (
        <p role="alert" className="skills-inline-error">
          {zh ? '安装记录无法核验，卸载后可重新安装。' : 'Installation could not be verified. Uninstall and try again.'}
        </p>
      ) : null}
      {release ? (
        <div className="extension-component-row">
          <small>
            {release.version} · {Math.ceil(release.bytes / 1024)} KiB · Mihomo {release.coreVersion}
          </small>
          <Button size="compact" variant="primary" disabled={busy || release.version === state.version || state.broken} onClick={() => setAction('install')}>
            {release.version === state.version ? (zh ? '已安装' : 'Installed') : state.version ? (zh ? '更新' : 'Update') : zh ? '安装' : 'Install'}
          </Button>
        </div>
      ) : null}
      {!market && state.version && !state.broken ? <p className="skills-inline-note">{zh ? '在右上角「插件设置」中管理订阅和分流规则。' : 'Use Plugin settings in the upper-right to manage subscriptions and routing rules.'}</p> : null}
      {!market && (state.version || state.broken) ? (
        <div className="extension-component-row">
          {state.version && !state.broken ? (
            <Button size="compact" disabled={busy} onClick={() => setAction(state.enabled ? 'disable' : 'enable')}>
              {state.enabled ? (zh ? '停用' : 'Disable') : zh ? '启用' : 'Enable'}
            </Button>
          ) : null}
          <Button size="compact" disabled={busy} onClick={() => setAction('remove')}>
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
          submitLabel={action === 'install' ? (zh ? '安装' : 'Install') : zh ? '确认' : 'Confirm'}
          description={
            action === 'install'
              ? zh
                ? '安装包将单独下载并校验。不会自动连接、设置系统代理或修改企业 VPN。'
                : 'The signed extension is downloaded separately. It does not connect or modify the system proxy or enterprise VPN automatically.'
              : zh
                ? '停用或卸载会停止本机代理。不会断开企业 VPN 或修改公司网络设置。'
                : 'Disabling or uninstalling stops the local proxy. It does not disconnect enterprise VPN or change company network settings.'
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
  if (!entry) return <p className="skills-inline-note">{zh ? '启用并验证官方网络插件后，才可管理本机网络。' : 'Enable and verify the official network extension to manage the local network.'}</p>;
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
    return () => {
      alive = false;
      window.removeEventListener('message', onMessage);
      theme.removeEventListener('change', ready);
    };
  }, [entry, zh, demo]);
  return <iframe className="official-network-settings-frame" ref={frame} sandbox="allow-scripts" title={title} src={entry} onLoad={ready} />;
}
