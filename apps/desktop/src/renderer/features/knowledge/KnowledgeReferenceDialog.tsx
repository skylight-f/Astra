import { useEffect, useState } from 'react';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';
import { FormDialog } from '../../ui/FormDialog.js';
import { AstraSelect } from '../../AstraSelect.js';
import type { KnowledgeCitation, KnowledgeCitationRef } from '@astra/shared';
import { Button } from '../../ui/Button.js';
import { ModalPortal } from '../../ui/ModalPortal.js';
import { VisibleApplicationError } from '../../ui/ApplicationErrorDialog.js';
import type { KnowledgeApiClient } from './knowledgeApiClient.js';
import { knowledgeReferenceMarkdown } from './knowledgeReferenceLink.js';
import './knowledge-reference.css';

export type KnowledgeReferenceDestination = 'conversation' | 'task';
type ReferenceProject = { id: string; name: string };
type ReferenceTask = { id: string; title: string; archived?: boolean };

function ReferenceBody({ citation, zh }: { citation: KnowledgeCitation; zh: boolean }) {
  return (
    <section className="knowledge-reference-source" aria-label={zh ? '已核验来源' : 'Verified source'}>
      <strong>{citation.title}</strong>
      <small>{zh ? `${citation.libraryName} · 版本 ${citation.revision} · 片段 ${citation.passage}` : `${citation.libraryName} · Revision ${citation.revision} · Passage ${citation.passage}`}</small>
      <blockquote>{citation.excerpt}</blockquote>
    </section>
  );
}

/** 点开任务或会话里的旧链接时重新核验，不回退到未经确认的新正文。 */
export function KnowledgeReferenceViewer(props: { reference: KnowledgeCitationRef; client?: KnowledgeApiClient; zh: boolean; onClose(): void; onBrowse(citation?: KnowledgeCitation): void }) {
  const [result, setResult] = useState<{ citation?: KnowledgeCitation; error?: unknown }>();
  const { reference, client, zh } = props;
  useEffect(() => {
    let active = true;
    if (!client) return;
    void client.createCitation(reference).then(
      (citation) => {
        if (active) setResult({ citation });
      },
      (error: unknown) => {
        if (active) setResult({ error });
      },
    );
    return () => {
      active = false;
    };
  }, [client, reference]);
  return (
    <ModalPortal role="dialog" aria-label={zh ? '知识引用' : 'Knowledge reference'} onDismiss={props.onClose}>
      <section className="astra-form-dialog knowledge-reference-dialog knowledge-reference-viewer astra-solid-form-surface" data-modal-surface="dialog">
        <header>
          <h2>{zh ? '知识引用' : 'Knowledge reference'}</h2>
          <Button className="astra-form-dialog-close" aria-label={zh ? '关闭' : 'Close'} onClick={props.onClose}>
            <XIcon aria-hidden="true" size={16} />
          </Button>
        </header>
        <div className="astra-form-fields">
          {result?.citation ? (
            <ReferenceBody citation={result.citation} zh={zh} />
          ) : !client || result?.error ? (
            <div role="alert">
              <p>{zh ? '无法确认这份原文。资料可能已更新、移除，或不再可读。' : 'This exact source could not be verified. It may be updated, removed or no longer readable.'}</p>
              {result?.error ? <VisibleApplicationError error={result.error} language={zh ? 'zh-CN' : 'en'} /> : null}
            </div>
          ) : (
            <p role="status">{zh ? '正在核验原文…' : 'Verifying the source…'}</p>
          )}
        </div>
        <footer>
          <Button onClick={() => props.onBrowse(result?.citation)}>{result?.citation ? (zh ? '打开原文' : 'Open document') : zh ? '打开知识库' : 'Open knowledge base'}</Button>
          <Button variant="primary" onClick={props.onClose}>
            {zh ? '关闭' : 'Close'}
          </Button>
        </footer>
      </section>
    </ModalPortal>
  );
}

/** 只有显式选择目标和确认后才填草稿或保存任务备注。 */
export function KnowledgeReferenceDialog(props: {
  citation: KnowledgeCitation;
  destination: KnowledgeReferenceDestination;
  client: KnowledgeApiClient;
  zh: boolean;
  projects: readonly ReferenceProject[];
  initialProjectId?: string;
  loadTasks?: (input: { projectId: string }) => Promise<ReferenceTask[]>;
  onConversation(projectId: string, markdown: string): Promise<boolean>;
  onNewTask(projectId: string, markdown: string): void;
  onTask(projectId: string, taskId: string, markdown: string): Promise<void>;
  onClose(): void;
}) {
  const { zh } = props;
  const title = props.destination === 'conversation' ? (zh ? '引用到新会话草稿' : 'Reference in a new conversation draft') : zh ? '引用到任务' : 'Reference in a task';
  const [projectId, setProjectId] = useState(() => props.projects.find((item) => item.id === props.initialProjectId)?.id ?? props.projects[0]?.id ?? '');
  const [taskMode, setTaskMode] = useState<'new' | 'existing'>('new');
  const [taskId, setTaskId] = useState('');
  const [includeExcerpt, setIncludeExcerpt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [reloading, reload] = useState(0);
  const [listing, setListing] = useState<{ projectId: string; tasks?: ReferenceTask[]; error?: unknown }>();
  const existingTask = props.destination === 'task' && taskMode === 'existing';
  const activeListing = listing?.projectId === projectId ? listing : undefined;
  useEffect(() => {
    if (!existingTask || !projectId || !props.loadTasks) return;
    let active = true;
    void props.loadTasks({ projectId }).then(
      (tasks) => {
        if (active) setListing({ projectId, tasks: tasks.filter((item) => !item.archived) });
      },
      (error: unknown) => {
        if (active) setListing({ projectId, error });
      },
    );
    return () => {
      active = false;
    };
  }, [existingTask, projectId, props.loadTasks, reloading]);

  const taskCanBeSaved = !existingTask || Boolean(activeListing?.tasks?.some((item) => item.id === taskId));
  const targetAvailable = (props.destination === 'conversation' && !projectId) || props.projects.some((item) => item.id === projectId);
  async function confirm(): Promise<void> {
    if (busy || !taskCanBeSaved || !targetAvailable) return;
    setBusy(true);
    setError(null);
    try {
      // 选择目标期间原资料可能变化；保存或插入之前重新按四个身份字段核验。
      const fresh = await props.client.createCitation(props.citation);
      const markdown = knowledgeReferenceMarkdown(fresh, includeExcerpt);
      if (props.destination === 'conversation') {
        if (!(await props.onConversation(projectId, markdown))) return;
      } else if (existingTask) {
        await props.onTask(projectId, taskId, markdown);
      } else {
        props.onNewTask(projectId, markdown);
      }
      props.onClose();
    } catch (error) {
      setError(error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <FormDialog
      className="knowledge-reference-dialog"
      title={title}
      zh={zh}
      busy={busy}
      submitLabel={existingTask ? (zh ? '保存到备注' : 'Save to note') : zh ? '放入草稿' : 'Add to draft'}
      submitDisabled={!targetAvailable || !taskCanBeSaved}
      onClose={props.onClose}
      onSubmit={(event) => {
        event.preventDefault();
        void confirm();
      }}
    >
      <ReferenceBody citation={props.citation} zh={zh} />
      <label>
        <span>{zh ? '项目' : 'Project'}</span>
        <AstraSelect
          size="regular"
          ariaLabel={zh ? '引用所在项目' : 'Reference project'}
          value={projectId}
          disabled={busy}
          searchable
          options={[
            ...(props.destination === 'conversation' ? [{ value: '', label: zh ? '临时会话' : 'Temporary conversation' }] : [{ value: '', label: zh ? '选择项目' : 'Select a project', disabled: true }]),
            ...props.projects.map((project) => ({ value: project.id, label: project.name })),
          ]}
          onChange={(value) => {
            setProjectId(value);
            setTaskId('');
          }}
        />
      </label>
      {props.destination === 'task' ? (
        <label>
          <span>{zh ? '目标' : 'Destination'}</span>
          <AstraSelect
            size="regular"
            ariaLabel={zh ? '引用目标' : 'Reference destination'}
            value={taskMode}
            disabled={busy}
            options={[
              { value: 'new', label: zh ? '新建任务草稿' : 'New task draft' },
              { value: 'existing', label: zh ? '添加到已有任务备注' : 'Append to an existing task note', disabled: !props.loadTasks },
            ]}
            onChange={(value) => {
              setTaskMode(value === 'existing' ? 'existing' : 'new');
              setTaskId('');
            }}
          />
        </label>
      ) : null}
      {existingTask && projectId ? (
        <label>
          <span>{zh ? '任务' : 'Task'}</span>
          <AstraSelect
            size="regular"
            ariaLabel={zh ? '现有任务' : 'Existing task'}
            value={taskId}
            disabled={busy || !activeListing?.tasks?.length}
            searchable
            options={[
              { value: '', label: activeListing?.tasks ? (activeListing.tasks.length ? (zh ? '选择任务' : 'Select a task') : zh ? '此项目暂无任务' : 'No tasks in this project') : zh ? '正在读取任务…' : 'Loading tasks…' },
              ...(activeListing?.tasks ?? []).map((task) => ({ value: task.id, label: task.title })),
            ]}
            onChange={setTaskId}
          />
        </label>
      ) : null}
      {activeListing?.error && existingTask ? (
        <div role="alert">
          <VisibleApplicationError error={activeListing.error} language={zh ? 'zh-CN' : 'en'} />
          <Button
            type="button"
            size="compact"
            onClick={() => {
              setListing(undefined);
              reload((value) => value + 1);
            }}
          >
            {zh ? '重试' : 'Retry'}
          </Button>
        </div>
      ) : null}
      <label className="knowledge-reference-checkbox">
        <input type="checkbox" disabled={busy} checked={includeExcerpt} onChange={(event) => setIncludeExcerpt(event.currentTarget.checked)} />
        <span>{zh ? '同时附上这段摘录' : 'Include this excerpt'}</span>
      </label>
      <p className="astra-form-description">
        {includeExcerpt
          ? zh
            ? '摘录会成为普通文本；日后发送消息或执行任务时，可能作为模型输入。此操作不会启动模型。'
            : 'The excerpt becomes plain text and may be included when you later send or run this work. This does not start a model.'
          : zh
            ? '默认只带来源链接，不附正文，不发送消息，也不启动员工。'
            : 'Only the source link is included by default. No message or employee run is started.'}
      </p>
      {error ? <VisibleApplicationError error={error} language={zh ? 'zh-CN' : 'en'} /> : null}
    </FormDialog>
  );
}
