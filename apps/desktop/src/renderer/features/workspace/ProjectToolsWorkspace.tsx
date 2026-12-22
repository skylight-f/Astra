import type { ReadOnlyGitClient } from '../git/readOnlyGitBridge.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { ProjectRecord } from '../../apiClient.js';
import type { ProjectGitWorkbenchSnapshot } from '../git/gitContracts.js';
import { developmentGitEntry, useOfficialWorkbench } from '../git/officialWorkbench.js';
import { GitWorkbenchFrame } from '../git/GitWorkbenchFrame.js';
import { observeProjectGitStatus } from '../git/observeProjectGitStatus.js';
import { ProjectToolContext } from './projectToolContext.js';
import './projectToolsWorkspace.css';

/** 工具和底层页面共用当前项目身份，不保存任务工作区的替代身份。 */
interface ProjectToolsWorkspaceProps {
  /** 原会话、任务或全局页面保持挂载。 */
  children: ReactNode;
  /** 页面导航仍滚动主内容，不滚动项目工具。 */
  mainRef: RefObject<HTMLElement | null>;
  /** 当前选中的真实项目；临时会话不提供项目工具。 */
  project?: ProjectRecord;
  /** Git 面板是否可见。 */
  open: boolean;
  /** 源码可见时按需读取项目状态。 */
  sourceVisible: boolean;
  /** 全文搜索与源码共用项目状态，不依赖工具面板。 */
  fileSearchOpen: boolean;
  /** Git 能力复用现有项目工作台接口。 */
  gitClient?: ReadOnlyGitClient;
  /** 源码文件状态继续读取同一 Git 快照。 */
  onSnapshot(snapshot: ProjectGitWorkbenchSnapshot | null): void;
  /** 终端与 Git 共用底部覆盖区域，避免原生网页遮挡面板。 */
  terminalOpen: boolean;
  /** 会话内容主动打开时收起底部工具。 */
  onRevealSessionContext(): void;
}

export function ProjectToolsWorkspace(props: ProjectToolsWorkspaceProps) {
  const projectId = props.project?.id;
  const { gitClient, onSnapshot } = props;
  const needsStatus = props.sourceVisible || props.fileSearchOpen;
  useEffect(() => {
    if (!projectId || !gitClient || !needsStatus) {
      onSnapshot(null);
      return;
    }
    return observeProjectGitStatus(gitClient, projectId, onSnapshot);
  }, [gitClient, projectId, needsStatus, onSnapshot]);
  const open = props.open || props.terminalOpen;
  const context = useMemo(() => ({ open, revealSessionContext: props.onRevealSessionContext }), [open, props.onRevealSessionContext]);
  return (
    <ProjectToolContext.Provider value={context}>
      <div className="project-tools-layout" data-tool-covered={open}>
        <section ref={props.mainRef} className="project-main-content">
          {props.children}
        </section>
      </div>
    </ProjectToolContext.Provider>
  );
}

export function ProjectGitPanel(props: { project: ProjectRecord; gitClient: ReadOnlyGitClient; language: 'zh-CN' | 'en-US'; appearance: 'system' | 'light' | 'dark'; open: boolean; onClose(): void }) {
  const panelRef = useRef<HTMLElement>(null);
  const installed = useOfficialWorkbench();
  const entry = installed.entry ?? developmentGitEntry;
  const open = props.open;
  const [visited, setVisited] = useState(false);
  useEffect(() => {
    if (open) setVisited(true);
  }, [open]);
  useLayoutEffect(() => {
    if (!open) return;
    // 项目工具接管焦点后，原生关闭网页快捷键不再指向被覆盖的会话网页。
    window.astra?.notifySessionContextActivity?.({ active: false, kind: 'none' });
    panelRef.current?.focus({ preventScroll: true });
  }, [open]);
  return (
    <aside
      id="project-tool-panel"
      ref={panelRef}
      className="project-tools-panel"
      role="region"
      aria-label={`${props.project.name} · Git`}
      hidden={!open}
      inert={!open}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (!event.currentTarget.contains(event.target as Node) || event.key !== 'Escape' || event.defaultPrevented || document.querySelector('[aria-modal="true"]:not([aria-hidden="true"])')) return;
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
      }}
    >
      {(open || visited) && entry ? (
        <GitWorkbenchFrame
          version={installed.apiVersion ?? 1}
          onMinimize={props.onClose}
          entry={entry}
          key={`${entry}:${props.project.id}`}
          client={props.gitClient}
          projectId={props.project.id}
          language={props.language}
          appearance={props.appearance}
        />
      ) : null}
    </aside>
  );
}
