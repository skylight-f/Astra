import {
  knowledgeDocumentTextLimit,
  locateKnowledgePassage,
  knowledgeFileByteLimit,
  knowledgeImageExtensions,
  knowledgeScanByteLimit,
  knowledgeImportBatchLimit,
  knowledgeFileExtensions,
  type KnowledgeDocument,
  type KnowledgeDocumentInput,
  type KnowledgeDocumentSummary,
  type KnowledgeDocumentKind,
  type KnowledgeLibrary,
  type KnowledgeLibraryInput,
} from '@astra/shared';
import { CaretDownIcon } from '@phosphor-icons/react/dist/csr/CaretDown';
import { CaretUpIcon } from '@phosphor-icons/react/dist/csr/CaretUp';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';
import { useId, useLayoutEffect, useMemo, useRef, useState, type RefObject, type ReactNode } from 'react';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import { ConversationMarkdown } from '../../session/ConversationMarkdown.js';
import { Button } from '../../ui/Button.js';
import { FormDialog } from '../../ui/FormDialog.js';
import { ModalPortal } from '../../ui/ModalPortal.js';
import { knowledgeTextMatches, parseKnowledgeFrontmatter, readKnowledgeFile } from './knowledgeFileText.js';
import type { KnowledgeApiClient } from './knowledgeApiClient.js';

type ActionProps = { zh: boolean; onClose(): void };

function useSave(zh: boolean, onClose: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  async function submit(action: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await action();
      onClose();
    } catch (reason) {
      setError(reason instanceof Error && reason.message ? reason.message : zh ? '保存失败，请重试。' : 'Could not save. Try again.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return { busy, error, submit };
}

function ErrorMessage({ error }: { error: string }) {
  return error ? (
    <p className="knowledge-error" role="alert">
      {error}
    </p>
  ) : null;
}

export function LibraryEditor({ zh, library, onClose, onSave }: ActionProps & { library?: KnowledgeLibrary; onSave(input: KnowledgeLibraryInput, directoryPath: string): Promise<void> }) {
  const [name, setName] = useState(library?.name ?? '');
  const [description, setDescription] = useState(library?.description ?? '');
  const [directoryPath, setDirectoryPath] = useState('');
  const [choosing, setChoosing] = useState(false);
  const [pickerError, setPickerError] = useState('');
  const { busy, error, submit } = useSave(zh, onClose);

  async function chooseDirectory() {
    setChoosing(true);
    setPickerError('');
    try {
      const path = await window.astra?.chooseKnowledgeDirectory();
      if (!path) return;
      setDirectoryPath(path);
      setName((current) => (current.trim() ? current : (path.split(/[\\/]/u).filter(Boolean).at(-1) ?? '').trim().slice(0, 100)));
    } catch {
      setPickerError(zh ? '无法打开目录选择器。' : 'Could not open the folder picker.');
    } finally {
      setChoosing(false);
    }
  }

  return (
    <FormDialog
      zh={zh}
      title={library ? (zh ? '编辑知识库' : 'Edit library') : zh ? '新建知识库' : 'New library'}
      busy={busy}
      submitLabel={directoryPath ? (zh ? '创建并后台索引' : 'Create and index in background') : zh ? '保存' : 'Save'}
      submitDisabled={!name.trim() || choosing}
      onClose={onClose}
      onSubmit={(event) => {
        event.preventDefault();
        if (!choosing) void submit(() => onSave({ name, description }, directoryPath));
      }}
    >
      {!library && window.astra?.chooseKnowledgeDirectory ? (
        <div className="knowledge-folder-field">
          <div className="knowledge-actions">
            <Button disabled={busy || choosing} onClick={() => void chooseDirectory()}>
              {directoryPath ? (zh ? '更换目录' : 'Change folder') : zh ? '选择本地目录' : 'Choose local folder'}
            </Button>
            {directoryPath ? (
              <Button disabled={busy} onClick={() => setDirectoryPath('')}>
                {zh ? '取消关联' : 'Clear folder'}
              </Button>
            ) : null}
          </div>
          {directoryPath ? <p>{directoryPath}</p> : null}
          <p className="knowledge-hint">
            {zh
              ? '可用现有目录及其子目录创建知识库，索引会在后台进行。文件变化后，点击「刷新目录」更新索引。'
              : 'Create a library from a folder and its subfolders. Indexing runs in the background. Select “Refresh folder” to update the index after files change.'}
          </p>
          <ErrorMessage error={pickerError} />
        </div>
      ) : null}
      <label>
        <span>{zh ? '名称' : 'Name'}</span>
        <input autoFocus required value={name} maxLength={100} onChange={(event) => setName(event.target.value)} />
      </label>
      <label>
        <span>{zh ? '简介' : 'Description'}</span>
        <textarea value={description} rows={3} maxLength={800} onChange={(event) => setDescription(event.target.value)} />
      </label>
      <ErrorMessage error={error} />
    </FormDialog>
  );
}

export function DocumentEditor({ zh, document, onClose, onSave }: ActionProps & { document?: KnowledgeDocument; onSave(input: KnowledgeDocumentInput): Promise<void> }) {
  const [title, setTitle] = useState(document?.title ?? '');
  const [kind, setKind] = useState<KnowledgeDocumentKind>(document?.kind ?? 'document');
  const [content, setContent] = useState(document?.content ?? '');
  const [tagsInput, setTags] = useState(document?.tags.join(', ') ?? '');
  const tags = tagsInput
    .split(/[,，]/u)
    .map((tag) => tag.trim())
    .filter(Boolean);
  const { busy, error, submit } = useSave(zh, onClose);
  const formValid = Boolean(title.trim() && content.trim() && tags.length <= 12 && tags.every((tag) => tag.length <= 30));
  return (
    <FormDialog
      zh={zh}
      className="knowledge-document-editor"
      title={document ? (zh ? '编辑资料' : 'Edit document') : zh ? '新增资料' : 'Add document'}
      busy={busy}
      submitLabel={zh ? '保存' : 'Save'}
      submitDisabled={!formValid}
      onClose={onClose}
      onSubmit={(event) => {
        event.preventDefault();
        if (formValid) void submit(() => onSave({ title, kind, content, tags, sourceName: document?.sourceName ?? null }));
      }}
    >
      <label>
        <span>{zh ? '类型' : 'Type'}</span>
        <select value={kind} onChange={(event) => setKind(event.target.value === 'faq' ? 'faq' : 'document')}>
          <option value="document">{zh ? '文档' : 'Document'}</option>
          <option value="faq">FAQ</option>
        </select>
      </label>
      <label>
        <span>{kind === 'faq' ? (zh ? '问题' : 'Question') : zh ? '标题' : 'Title'}</span>
        <input autoFocus required value={title} maxLength={160} onChange={(event) => setTitle(event.target.value)} />
      </label>
      <label>
        <span>{kind === 'faq' ? (zh ? '答案' : 'Answer') : zh ? '正文' : 'Content'}</span>
        <textarea required rows={10} value={content} maxLength={knowledgeDocumentTextLimit} onChange={(event) => setContent(event.target.value)} />
      </label>
      <label>
        <span>{zh ? '标签（逗号分隔）' : 'Tags (comma-separated)'}</span>
        <input value={tagsInput} maxLength={420} onChange={(event) => setTags(event.target.value)} />
      </label>
      <ErrorMessage error={error} />
    </FormDialog>
  );
}

const fileExtensions = new Set<string>(knowledgeFileExtensions);
const scanExtensions = new Set<string>(['pdf', ...knowledgeImageExtensions]);

function fileExtension(file: File) {
  return file.name.split('.').at(-1)?.toLowerCase() ?? '';
}

type ImportFileState = { file: File; status: 'pending' | 'reading' | 'done' | 'failed' | 'uncertain'; error?: string };

export function ImportDocuments({ zh, client, onClose, onSave }: ActionProps & { client: KnowledgeApiClient; onSave(inputs: KnowledgeDocumentInput[]): Promise<void> }) {
  const [files, setFiles] = useState<ImportFileState[]>([]);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const totalBytes = files.reduce((bytes, item) => bytes + item.file.size, 0);
  const validBatch = files.length <= knowledgeImportBatchLimit && totalBytes <= knowledgeScanByteLimit;
  const retryable = files.some(({ status }) => status === 'pending' || status === 'failed');
  const done = files.filter(({ status }) => status === 'done').length;
  const committedOrUncertain = files.some(({ status }) => status === 'done' || status === 'uncertain');
  function update(index: number, status: ImportFileState['status'], error?: string) {
    setFiles((current) => current.map((item, i) => (i === index ? { ...item, status, error } : item)));
  }

  async function importFiles(indexes: number[]) {
    if (running.current || !validBatch) return;
    running.current = true;
    setBusy(true);
    try {
      for (const index of indexes) {
        const item = files[index];
        if (!item || (item.status !== 'pending' && item.status !== 'failed')) continue;
        const file = item.file;
        update(index, 'reading');
        let input: KnowledgeDocumentInput;
        try {
          if (!fileExtensions.has(fileExtension(file)) || file.size > (scanExtensions.has(fileExtension(file)) ? knowledgeScanByteLimit : knowledgeFileByteLimit)) {
            throw new Error(zh ? '格式不支持或文件过大。' : 'Unsupported format or file too large.');
          }
          const content = (await readKnowledgeFile(file, client)).trim();
          if (!content || content.length > knowledgeDocumentTextLimit || content.includes('\0')) {
            throw new Error(zh ? '没有可提取的文字，或正文超过限制。' : 'No extractable text or text limit exceeded.');
          }
          input = { title: (file.name.replace(/\.[^.]+$/u, '') || file.name).slice(0, 160), kind: 'document', content, tags: [], sourceName: file.name.slice(0, 300) };
        } catch (error) {
          update(index, 'failed', error instanceof Error ? error.message : zh ? '无法提取文字。' : 'Could not extract text.');
          continue;
        }
        try {
          await onSave([input]);
          update(index, 'done');
        } catch (error) {
          // 回执丢失时不能确认是否已写入，禁止自动重试可能已成功的资料。
          update(index, 'uncertain', error instanceof Error ? error.message : zh ? '无法确认保存。' : 'Could not confirm save.');
        }
      }
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return (
    <FormDialog
      zh={zh}
      title={zh ? '导入本地文件' : 'Import files'}
      busy={busy}
      submitLabel={files.some(({ status }) => status === 'failed') ? (zh ? '重试未完成项' : 'Retry unfinished files') : zh ? '导入' : 'Import'}
      submitDisabled={!files.length || !validBatch || !retryable}
      footerHint={committedOrUncertain ? (zh ? '已保存的资料不会因关闭而撤销。' : 'Closing does not undo imported documents.') : undefined}
      onClose={onClose}
      onSubmit={(event) => {
        event.preventDefault();
        void importFiles(files.flatMap(({ status }, index) => (status === 'pending' || status === 'failed' ? [index] : [])));
      }}
    >
      <label>
        <span>{zh ? '选择 PDF、扫描图片、Word 或文本文件' : 'Select PDF, scanned images, Word, or text files'}</span>
        <input
          type="file"
          multiple
          disabled={committedOrUncertain}
          accept={knowledgeFileExtensions.map((extension) => '.' + extension).join(',')}
          onChange={(event) => setFiles(Array.from(event.target.files ?? [], (file) => ({ file, status: 'pending' })))}
        />
      </label>
      {!validBatch ? (
        <ErrorMessage error={zh ? '每次最多 10 份文件，合计不超过 20 MB。' : 'Select up to 10 files (20 MB total).'} />
      ) : (
        <>
          {files.length ? (
            <p className="knowledge-hint" role="status">
              {zh ? `成功导入 ${done} / ${files.length} 份` : `${done} of ${files.length} imported`}
            </p>
          ) : null}
          <ul className="knowledge-import-files">
            {files.map(({ file, status, error }, index) => (
              <li key={`${file.name}:${index}`} className="knowledge-import-row" data-import-status={status}>
                <div>
                  <strong>{file.name}</strong>
                  <small>
                    {status === 'done'
                      ? zh
                        ? '已导入'
                        : 'Imported'
                      : status === 'failed'
                        ? zh
                          ? '提取失败'
                          : 'Extraction failed'
                        : status === 'uncertain'
                          ? zh
                            ? '保存结果待确认，请先检查资料列表'
                            : 'Save unconfirmed; check the document list first'
                          : status === 'reading'
                            ? zh
                              ? '正在处理…'
                              : 'Processing…'
                            : zh
                              ? '等待导入'
                              : 'Pending'}
                  </small>
                  {error ? <small className="knowledge-error">{error}</small> : null}
                </div>
                {status === 'failed' ? (
                  <Button size="compact" disabled={busy} onClick={() => void importFiles([index])}>
                    {zh ? '重试' : 'Retry'}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      )}
    </FormDialog>
  );
}

export type DocumentTarget = Pick<KnowledgeDocumentSummary, 'id' | 'libraryId' | 'title'> & { excerpt?: string };

/** 阅读页标题与正文开头完全相同才去掉渲染副本；原文、检索及引用仍使用未修改的内容。 */
function readerMarkdown(markdown: string, heading?: string): string {
  const firstHeading = /^(?:[ \t]*\r?\n)* {0,3}#[ \t]+([^\r\n]+)(?:\r?\n|$)/u.exec(markdown);
  if (!heading || !firstHeading || firstHeading[1]?.replace(/[ \t]+#+[ \t]*$/u, '').trim() !== heading.trim()) return markdown;
  return markdown.slice(firstHeading[0].length).replace(/^(?:[ \t]*\r?\n)+/u, '');
}

/** 长文只标记当前位置，避免高频词产生大量 DOM 节点。 */
function PreviewText({
  text,
  excerpt,
  verifiedPassage,
  zh,
  markdownId,
  heading,
  showFind,
  inputRef,
}: {
  text: string;
  excerpt?: string;
  verifiedPassage?: number;
  zh: boolean;
  markdownId?: string;
  heading?: string;
  showFind: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const mark = useRef<HTMLElement>(null);
  const needle = showFind ? query || excerpt || '' : '';
  const note = useMemo(() => (markdownId ? parseKnowledgeFrontmatter(text) : undefined), [markdownId, text]);
  const exact = useMemo(() => (verifiedPassage && excerpt ? locateKnowledgePassage(text, verifiedPassage, excerpt) : undefined), [text, verifiedPassage, excerpt]);
  // 有引用身份但偏移不一致时不把相同文本的首个命中误标为指定片段。
  const offsets = useMemo(() => (!needle ? [] : !query && verifiedPassage !== undefined ? (exact ? [exact.start] : []) : Array.from(knowledgeTextMatches(text, needle), (hit) => hit.index)), [text, needle, query, verifiedPassage, exact]);
  const offset = offsets[cursor];
  const noMatch = query
    ? zh
      ? '未找到'
      : 'No matches'
    : verifiedPassage !== undefined
      ? zh
        ? '未能确认指定原文片段位置，可使用查找。'
        : 'The exact cited passage location could not be confirmed. Use Find.'
      : zh
        ? '未定位到摘录'
        : 'Excerpt not found';
  const matchLabel = !query && excerpt ? (exact ? (zh ? `原文片段 ${verifiedPassage} · ` : `Passage ${verifiedPassage} · `) : zh ? '摘录文本匹配 · ' : 'Excerpt text match · ') : '';
  const previous = zh ? '上一处' : 'Previous match';
  const next = zh ? '下一处' : 'Next match';

  useLayoutEffect(() => {
    mark.current?.scrollIntoView({ block: query ? 'center' : 'start', inline: 'nearest' });
  }, [offset, needle, query]);

  function move(delta: number) {
    if (offsets.length > 1) setCursor((index) => (index + delta + offsets.length) % offsets.length);
  }

  return (
    <>
      {showFind ? (
        <div className="knowledge-preview-find">
          <input
            ref={inputRef}
            type="search"
            aria-label={zh ? '在资料中查找' : 'Find in document'}
            placeholder={zh ? '在资料中查找…' : 'Find in document…'}
            value={query}
            maxLength={300}
            onChange={(event) => {
              setQuery(event.target.value);
              setCursor(0);
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
              event.preventDefault();
              move(event.shiftKey ? -1 : 1);
            }}
          />
          <span role="status" className="knowledge-hint">
            {needle && (offsets.length ? `${matchLabel}${cursor + 1} / ${offsets.length}` : noMatch)}
          </span>
          <Button size="compact" aria-label={previous} title={previous} disabled={offsets.length < 2} onClick={() => move(-1)}>
            <CaretUpIcon size={14} aria-hidden="true" />
          </Button>
          <Button size="compact" aria-label={next} title={next} disabled={offsets.length < 2} onClick={() => move(1)}>
            <CaretDownIcon size={14} aria-hidden="true" />
          </Button>
        </div>
      ) : null}
      {markdownId && !needle ? (
        <div className="knowledge-preview-content" tabIndex={0}>
          {note && (
            <section className="knowledge-note-properties">
              <h3>{zh ? '笔记属性' : 'Properties'}</h3>
              <dl>
                {note.properties.map(({ name, values }) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>
                      {values.map((value, index) => (
                        <span key={index} className={name === 'tags' ? 'knowledge-note-tag' : undefined}>
                          {value || '—'}
                        </span>
                      ))}
                      {!values.length && '—'}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
          <ConversationMarkdown text={readerMarkdown(note?.body ?? text, heading)} streamId={markdownId} phase="final" language={zh ? 'zh-CN' : 'en-US'} documentMode showDocumentOutline={false} />
        </div>
      ) : (
        <div className="knowledge-text knowledge-preview-content" tabIndex={0}>
          {offset === undefined ? (
            text
          ) : (
            <>
              {text.slice(0, offset)}
              <mark ref={mark}>{text.slice(offset, offset + needle.length)}</mark>
              {text.slice(offset + needle.length)}
            </>
          )}
        </div>
      )}
    </>
  );
}

export function DocumentPreview({
  inline,
  zh,
  document,
  title,
  excerpt,
  verifiedPassage,
  libraryName,
  message,
  onClose,
  onEdit,
  onRemove,
  referenceAction,
}: ActionProps & {
  inline?: boolean;
  document?: KnowledgeDocument;
  title: string;
  excerpt?: string;
  verifiedPassage?: number;
  libraryName?: string;
  message: ReactNode;
  onEdit(): void;
  onRemove(): void;
  referenceAction?: ReactNode;
}) {
  const titleId = useId();
  const [finding, setFinding] = useState(false);
  const findInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (finding) findInput.current?.select();
  }, [finding]);
  const documentBody = document ? (
    <>
      {!inline && referenceAction ? <div className="knowledge-preview-reference-actions">{referenceAction}</div> : null}
      {inline ? (
        <p className="knowledge-preview-meta knowledge-reader-meta">{[document.kind === 'faq' ? 'FAQ' : null, ...document.tags, new Date(document.updatedAt).toLocaleDateString(zh ? 'zh-CN' : 'en-US')].filter(Boolean).join(' · ')}</p>
      ) : libraryName || document.sourceName || document.tags.length ? (
        <p className="knowledge-preview-meta">{[libraryName, document.sourceName, ...document.tags].filter(Boolean).join(' · ')}</p>
      ) : null}
      <div className="knowledge-reader-body">
        <PreviewText
          inputRef={findInput}
          showFind={!inline || finding}
          text={document.content}
          excerpt={excerpt}
          verifiedPassage={verifiedPassage}
          zh={zh}
          markdownId={inline && (!document.sourceName || /\.(md|markdown)$/iu.test(document.sourceName)) ? document.id : undefined}
          heading={inline ? title : undefined}
        />
      </div>
    </>
  ) : (
    message
  );
  const preview = (
    <section
      className={inline ? 'knowledge-reader' : 'astra-form-dialog knowledge-preview knowledge-document-preview astra-solid-form-surface'}
      data-modal-surface={inline ? undefined : 'dialog'}
      onKeyDown={(event) => {
        if (inline && event.key === 'Escape' && finding) {
          event.stopPropagation();
          setFinding(false);
          return;
        }
        if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'f' || event.altKey || event.shiftKey) return;
        if (!document) return;
        event.preventDefault();
        event.stopPropagation();
        if (inline && !finding) setFinding(true);
        else findInput.current?.select();
      }}
    >
      <header className={inline ? 'knowledge-reader-title' : undefined}>
        <h2 id={titleId}>{title}</h2>
        <div className="knowledge-reader-actions">
          {inline ? referenceAction : null}
          {inline ? (
            <Button size="compact" aria-label={zh ? '在资料中查找' : 'Find in document'} aria-pressed={finding} disabled={!document} onClick={() => setFinding(!finding)}>
              <MagnifyingGlassIcon size={15} aria-hidden="true" />
            </Button>
          ) : (
            <Button className="astra-form-dialog-close" aria-label={zh ? '关闭' : 'Close'} onClick={onClose}>
              <XIcon size={16} aria-hidden="true" />
            </Button>
          )}
        </div>
      </header>
      {inline ? documentBody : <div className="astra-form-fields knowledge-document-preview-body">{documentBody}</div>}
      {document ? (
        document.directoryFile ? (
          inline ? (
            <p className="knowledge-hint">{zh ? '编辑源文件后刷新目录即可更新这份资料。' : 'Edit the original file, then refresh the folder to update this document.'}</p>
          ) : (
            <footer>
              <p className="knowledge-hint">{zh ? '编辑源文件后刷新目录即可更新这份资料。' : 'Edit the original file, then refresh the folder to update this document.'}</p>
            </footer>
          )
        ) : (
          <footer>
            <Button variant="danger" onClick={onRemove}>
              {zh ? '删除资料' : 'Delete document'}
            </Button>
            <Button onClick={onEdit}>{zh ? '编辑' : 'Edit'}</Button>
          </footer>
        )
      ) : !inline ? (
        <footer>
          <Button onClick={onClose}>{zh ? '关闭' : 'Close'}</Button>
        </footer>
      ) : null}
    </section>
  );
  return inline ? (
    preview
  ) : (
    <ModalPortal onDismiss={onClose} role="dialog" aria-labelledby={titleId}>
      {preview}
    </ModalPortal>
  );
}

export function ConfirmKnowledgeRemoval({ zh, title, description, onRemove, onClose }: ActionProps & { title: string; description: string; onRemove(): Promise<void> }) {
  const { busy, error, submit } = useSave(zh, onClose);
  return (
    <FormDialog
      zh={zh}
      danger
      title={title}
      description={description}
      busy={busy}
      submitLabel={zh ? '确认删除' : 'Delete'}
      onClose={onClose}
      onSubmit={(event) => {
        event.preventDefault();
        void submit(onRemove);
      }}
    >
      <ErrorMessage error={error} />
    </FormDialog>
  );
}
