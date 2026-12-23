import { useCallback, useEffect, useState } from 'react';
import { Button, FormDialog } from '../toolPageHost.js';
import { officialWorkbench, useOfficialWorkbench } from '../toolPageHost.js';

type Workbench = 'git' | 'source';
export type WorkbenchChannel = 'preview' | 'stable';

export function channelLabel(channel: WorkbenchChannel, zh: boolean) {
  return channel === 'preview' ? (zh ? '预览版' : 'Preview') : zh ? '正式版' : 'Stable';
}

export function ChannelTag({ channel, zh }: { channel: WorkbenchChannel; zh: boolean }) {
  return (
    <span className="extension-channel-tag" data-channel={channel}>
      {channelLabel(channel, zh)}
    </span>
  );
}

type Release = { channel?: WorkbenchChannel; version?: string; bytes?: number; sequence?: number };
type Listing = { release?: Release; failed?: boolean; needsUpdate?: boolean };
export type WorkbenchCatalog = Partial<Record<Workbench, Listing>>;

// 同一窗口切换列表和详情时共用在途请求，两个插件独立显示加载结果。
const pending = new Map<Workbench, Promise<Listing>>();
function discover(id: Workbench) {
  const existing = pending.get(id);
  if (existing) return existing;
  const request = officialWorkbench!
    .request('discover', undefined, id === 'git' ? 'astra-git' : 'astra-source')
    .then(
      (release) => ({ release }),
      (error: unknown) => ({ failed: true, needsUpdate: String(error).includes('请先更新 Astra') || String(error).includes('请更新 Astra') }),
    )
    .finally(() => pending.delete(id));
  pending.set(id, request);
  return request;
}

export function useWorkbenchCatalog(open: boolean) {
  const [catalog, setCatalog] = useState<WorkbenchCatalog>({});
  const refresh = useCallback(() => {
    if (!officialWorkbench || !open) return;
    setCatalog({});
    for (const id of ['git', 'source'] as const) {
      void discover(id).then((listing) => setCatalog((current) => ({ ...current, [id]: listing })));
    }
  }, [open]);
  useEffect(refresh, [refresh]);
  return { catalog, refresh };
}

export function OfficialWorkbenches({ zh, only, catalog }: { zh: boolean; only?: Workbench; catalog?: WorkbenchCatalog }) {
  return (
    <>
      {(!only || only === 'git') && <WorkbenchCard zh={zh} market={!!catalog} source={false} listing={catalog?.git} />}
      {(!only || only === 'source') && <WorkbenchCard zh={zh} market={!!catalog} source listing={catalog?.source} />}
    </>
  );
}

function WorkbenchCard({ zh, market, source, listing }: { zh: boolean; market: boolean; source: boolean; listing?: Listing }) {
  const installed = useOfficialWorkbench();
  const state = source ? (installed.source ?? {}) : installed;
  const name = source ? (zh ? 'Astra 源码' : 'Astra Source') : 'Astra Git';
  const summary = source ? (zh ? '项目文件读写 · 文件树、搜索和编辑器' : 'Project file access, tree, search and editor') : zh ? '分支、提交、暂存、贮藏、冲突处理和代码评审' : 'Branches, commits, staging, stash, conflicts and review';
  const release = listing?.release;
  const channel = market ? release?.channel : state.channel;
  const version = market ? release?.version : state.version;
  const [busy, setBusy] = useState(false);
  const [authorization, authorize] = useState(false);
  const [rollback, setRollback] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  if (!officialWorkbench || (!market && !state.version && !state.broken)) return null;
  async function run(action: 'rollback' | 'install' | 'disable' | 'enable' | 'remove') {
    setBusy(true);
    setError('');
    try {
      await officialWorkbench!.request(action, action === 'install' ? release?.sequence : action === 'rollback' ? installed.sequence : undefined, source ? 'astra-source' : 'astra-git');
    } catch (reason) {
      setError((zh ? '操作失败，请重试。' : 'Operation failed. Try again. ') + String(reason).replace(/^Error: Error invoking remote method .*?: Error: /, ''));
    } finally {
      setBusy(false);
      setConfirm(false);
      setRollback(false);
      authorize(false);
    }
  }
  return (
    <article className="extension-marketplace-source">
      <header>
        <span>
          <strong>
            {name}
            {version ? ' · ' + version : ''}
            {channel && <ChannelTag channel={channel} zh={zh} />}
          </strong>
          <small>
            {market
              ? [zh ? '官方' : 'Official', release?.bytes ? Math.ceil(release.bytes / 1024) + ' KiB' : null, summary].filter(Boolean).join(' · ')
              : source
                ? zh
                  ? '左侧整页入口'
                  : 'Left navigation'
                : zh
                  ? '使用当前项目的仓库'
                  : 'Current project repositories'}
          </small>
        </span>
        {market && release ? (
          <Button size="compact" variant="primary" disabled={busy || state.version === release.version || state.broken} onClick={() => authorize(true)}>
            {state.version === release.version ? (zh ? '已安装' : 'Installed') : state.version ? (zh ? '更新' : 'Update') : zh ? '安装' : 'Install'}
          </Button>
        ) : null}
      </header>
      {market && !listing ? <small role="status">{zh ? '正在获取版本…' : 'Loading version…'}</small> : null}
      {market && listing?.failed ? (
        <p className="skills-inline-error" role="alert">
          {listing.needsUpdate ? (zh ? '当前 Astra 不支持此插件版本，请先更新 Astra。' : 'Update Astra to use this plugin version.') : zh ? '无法获取插件版本，请刷新重试。' : 'Could not load the plugin version. Refresh to retry.'}
        </p>
      ) : null}
      {busy ? (
        <div role="status" className="extension-component-row">
          {zh ? '正在处理…' : 'Working…'}
        </div>
      ) : null}
      {error ? (
        <p className="skills-inline-error" role="alert">
          {error}
        </p>
      ) : null}
      {state.broken ? <p role="alert">{zh ? '安装包校验失败，请卸载后重新安装。' : 'Verification failed. Remove and reinstall.'}</p> : null}
      {!market ? (
        <div className="extension-component-row">
          <span>
            <strong>{state.entry ? (zh ? '已启用 · ' : 'Enabled · ') + name : zh ? '已停用' : 'Disabled'}</strong>
            <small>
              {source ? summary : installed.apiVersion === 2 ? (zh ? '读写与远端操作' : 'Read, write and remotes') : 'git.read'} · {zh ? '官方' : 'Official'}
            </small>
          </span>
          {!source && installed.previousVersion ? (
            <Button size="compact" variant="secondary" disabled={busy} onClick={() => setRollback(true)}>
              {zh ? '回退到 ' : 'Roll back to '}
              {installed.previousVersion}
            </Button>
          ) : null}
          {state.version ? (
            <Button size="compact" variant="secondary" disabled={busy} onClick={() => run(state.entry ? 'disable' : 'enable')}>
              {state.entry ? (zh ? '停用' : 'Disable') : zh ? '启用' : 'Enable'}
            </Button>
          ) : null}
          <Button size="compact" variant="secondary" disabled={busy} onClick={() => setConfirm(true)}>
            {zh ? '卸载' : 'Uninstall'}
          </Button>
        </div>
      ) : null}
      {rollback && !source && installed.previousVersion ? (
        <FormDialog
          title={zh ? `回退到 Astra Git ${installed.previousVersion}？` : `Roll back to Astra Git ${installed.previousVersion}?`}
          description={zh ? '将关闭当前 Git 工作台并恢复上一个已安装的插件版本。不会回退仓库内容。' : 'Close the Git workbench and restore the previous plugin. Repository contents will not change.'}
          zh={zh}
          submitLabel={zh ? '回退' : 'Roll back'}
          busy={busy}
          onClose={() => setRollback(false)}
          onSubmit={(e) => {
            e.preventDefault();
            return run('rollback');
          }}
        />
      ) : null}
      {authorization ? (
        <FormDialog
          title={source ? (zh ? '允许 Astra 源码读写项目文件？' : 'Allow Astra Source to edit project files?') : zh ? '允许 Astra Git 访问项目仓库？' : 'Allow Astra Git to access project repositories?'}
          description={
            source
              ? zh
                ? '允许查看、搜索、新建、编辑、移动和移除当前工作区中的文件。启用后可从左侧菜单或 ⌘/Ctrl+3 打开。'
                : 'Read, search, create, edit, move and remove workspace files. Open from the left menu or Ctrl/Cmd+3.'
              : zh
                ? '安装后，Astra 将以当前用户权限在独立进程中运行插件自带的 Git 服务。此服务可读取和修改文件、暂存、提交、切换分支、操作远端、调用 Git 工具和打开文件。使用 AI 生成提交说明或评审时，会将选定内容发送给配置的模型。权限适用于启用插件的所有项目。'
                : 'Astra will run the bundled Git service in a separate process with your user privileges. It can read and change files, stage, commit, switch branches, access remotes, invoke Git tools and open files. AI messages and reviews send selected content to your configured model. Applies across projects.'
          }
          zh={zh}
          busy={busy}
          submitLabel={zh ? '允许并安装' : 'Allow and install'}
          onClose={() => authorize(false)}
          onSubmit={(e) => {
            e.preventDefault();
            return run('install');
          }}
        />
      ) : null}
      {confirm ? (
        <FormDialog
          title={zh ? '卸载 ' + name + '？' : 'Uninstall ' + name + '?'}
          description={zh ? '将移除工作台及其本地安装包，项目文件不受影响。' : 'Remove the workbench and package. Project files are unchanged.'}
          zh={zh}
          busy={busy}
          danger
          submitLabel={zh ? '卸载' : 'Uninstall'}
          onClose={() => setConfirm(false)}
          onSubmit={(e) => {
            e.preventDefault();
            return run('remove');
          }}
        />
      ) : null}
    </article>
  );
}

/** 沿用 Git 工作台在下次挂载时读取的原偏好键，不启动或重新加载 Git 服务。 */
export function OfficialGitSettings({ zh }: { zh: boolean }) {
  const key = 'astra.git.auto-fetch';
  const [autoFetch, setAutoFetch] = useState(() => localStorage.getItem(key) !== 'false');
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === key || event.key === null) setAutoFetch(localStorage.getItem(key) !== 'false');
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  return (
    <div className="extension-component-row official-git-setting">
      <span>
        <strong>{zh ? '自动抓取远程更新' : 'Automatically fetch remote changes'}</strong>
        <small>{zh ? '下次打开 Git 工作台生效。' : 'Applies the next time the Git workbench opens.'}</small>
      </span>
      <label>
        <input
          type="checkbox"
          aria-label={zh ? '自动抓取远程更新' : 'Automatically fetch remote changes'}
          checked={autoFetch}
          onChange={(event) => {
            const enabled = event.currentTarget.checked;
            localStorage.setItem(key, String(enabled));
            setAutoFetch(enabled);
          }}
        />
        {autoFetch ? (zh ? '已开启' : 'On') : zh ? '已关闭' : 'Off'}
      </label>
    </div>
  );
}
