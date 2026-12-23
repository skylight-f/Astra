import { WorkspaceHeaderTabs, useWorkspaceTab } from '../../features/workspace/WorkspaceHeaderTabs.js';
import type {
  KnowledgeAnswer,
  KnowledgeCitation,
  KnowledgeCitationRef,
  KnowledgeDirectoryProgress,
  KnowledgeDocument,
  KnowledgeDocumentInput,
  KnowledgeDocumentSummary,
  KnowledgeLibrary,
  KnowledgeMatch,
  KnowledgeSearchMode,
} from '@astra/shared';
import { ChatCircleTextIcon } from '@phosphor-icons/react/dist/csr/ChatCircleText';
import { GraphIcon } from '@phosphor-icons/react/dist/csr/Graph';
import { BookOpenIcon } from '@phosphor-icons/react/dist/csr/BookOpen';
import { InfoIcon } from '@phosphor-icons/react/dist/csr/Info';
import { FileTextIcon } from '@phosphor-icons/react/dist/csr/FileText';
import { FolderOpenIcon } from '@phosphor-icons/react/dist/csr/FolderOpen';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { UploadSimpleIcon } from '@phosphor-icons/react/dist/csr/UploadSimple';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { AstraSelect } from '../../AstraSelect.js';
import { SettingsModelSelect } from '../../settings/SettingsModelSelect.js';
import { useTextModelCatalog } from '../integrations/useTextModelCatalog.js';
import { ModalPortal } from '../../ui/ModalPortal.js';
import { KnowledgeDocumentTree } from './KnowledgeDocumentTree.js';
import { Button } from '../../ui/Button.js';
import { ConfirmKnowledgeRemoval, DocumentEditor, DocumentPreview, type DocumentTarget as BaseDocumentTarget, ImportDocuments, LibraryEditor } from './KnowledgeDialogs.js';
import { KnowledgeGraph, KnowledgeVectorIndex } from './KnowledgeIndexes.js';
import { KnowledgeTeamsDialog } from './KnowledgeTeamsDialog.js';
import type { KnowledgeApiClient } from './knowledgeApiClient.js';
import { knowledgeTextMatches } from './knowledgeFileText.js';
import './knowledge.css';

type View = 'documents' | 'search' | 'ask' | 'graph' | 'sources';
type ReferenceHandler = (citation: KnowledgeCitation, destination: 'conversation' | 'task') => void | Promise<void>;
type DocumentTarget = BaseDocumentTarget & { revision?: number; passage?: number };
type ReferenceOpening = { openReference?: KnowledgeCitation; onOpenedReference?: () => void };
type Dialog =
  | { kind: 'library'; library?: KnowledgeLibrary }
  | { kind: 'teams' }
  | { kind: 'info' }
  | { kind: 'remove-library'; library: KnowledgeLibrary }
  | { kind: 'import'; libraryId: string }
  | { kind: 'document'; libraryId: string; document?: KnowledgeDocument }
  | { kind: 'remove-document'; document: KnowledgeDocument }
  | { kind: 'preview'; target: DocumentTarget };

function message(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function KnowledgeWorkspace({ client, language, onReference, openReference, onOpenedReference }: { client?: KnowledgeApiClient; language: 'zh-CN' | 'en-US'; onReference?: ReferenceHandler } & ReferenceOpening) {
  if (client) return <KnowledgePanel client={client} language={language} onReference={onReference} openReference={openReference} onOpenedReference={onOpenedReference} />;
  return (
    <section className="knowledge-workspace">
      <header className="knowledge-heading">
        <h1>{language === 'zh-CN' ? '知识库' : 'Knowledge base'}</h1>
      </header>
      <div className="knowledge-empty knowledge-empty-page" role="status">
        <BookOpenIcon size={32} aria-hidden="true" />
        <p>{language === 'zh-CN' ? '正在打开知识库…' : 'Opening the knowledge base…'}</p>
      </div>
    </section>
  );
}

function DirectoryStatus({ progress, zh }: { progress: KnowledgeDirectoryProgress; zh: boolean }) {
  const { running, stage, indexed = 0, skipped = 0, total, error } = progress;
  if (!running && !error && progress.indexed === undefined) return null;
  const label = stage === 'scans' ? (zh ? '正在识别图片和 PDF' : 'Reading images and PDFs') : zh ? '正在索引文档' : 'Indexing documents';
  return (
    <div className="knowledge-directory-status knowledge-hint" role={error ? 'alert' : 'status'}>
      {error ? <span className="knowledge-error">{error}</span> : null}
      {running ? (
        <div className="knowledge-directory-progress">
          <span>{total ? label : zh ? '正在扫描目录…' : 'Scanning folder…'}</span>
          <progress aria-label={zh ? '目录索引进度' : 'Folder indexing progress'} value={total ? indexed + skipped : undefined} max={total || 1} />
          {total ? (
            <span>
              {indexed + skipped} / {total}
            </span>
          ) : null}
        </div>
      ) : null}
      {total || !running ? (
        <span>
          {zh ? `已索引 ${indexed} 份文件` : `${indexed} files indexed`}
          {skipped ? (zh ? `，跳过 ${skipped} 份空文件或无法提取的文件，已有索引保留。` : `. Skipped ${skipped} empty or unreadable files and kept their existing entries.`) : null}
        </span>
      ) : null}
    </div>
  );
}

function KnowledgePanel({ client, language, onReference, openReference, onOpenedReference }: { client: KnowledgeApiClient; language: 'zh-CN' | 'en-US'; onReference?: ReferenceHandler } & ReferenceOpening) {
  const zh = language === 'zh-CN';
  const title = zh ? '知识库' : 'Knowledge base';
  const [revision, refresh] = useState(0);
  const [libraries, setLibraries] = useState<KnowledgeLibrary[]>();
  const [libraryId, setLibraryId] = useState('');
  const [listing, setListing] = useState<{ key: string; documents?: KnowledgeDocumentSummary[]; error?: string }>();
  const [view, setView] = useWorkspaceTab<View>('knowledge', 'documents');
  const [kind, setKind] = useState<'all' | KnowledgeDocumentSummary['kind']>('all');
  const [tag, setTag] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [documentFilter, setDocumentFilter] = useState('');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [listError, setListError] = useState('');
  const [directoryGeneration, checkDirectory] = useState(0);
  const [directoryProgress, setDirectoryProgress] = useState<{ key: string; progress?: KnowledgeDirectoryProgress; error?: string }>();
  const [librariesRevision, setLibrariesRevision] = useState(-1);
  const library = libraries?.find((entry) => entry.id === libraryId);
  /** 首次没有任何知识库时用全页空态承担创建入口，不再同时显示空侧栏和空正文。 */
  const librariesEmpty = !library && !listError && libraries?.length === 0;
  const directoryId = library?.directoryPath ? library.id : undefined;
  const directoryKey = `${directoryId}:${directoryGeneration}`;
  const directoryState = directoryProgress?.key === directoryKey ? directoryProgress : undefined;
  const progress = directoryState?.progress;
  const directoryBusy = progress?.running === true;
  const batchRevision = directoryBusy ? progress.revision : undefined;
  const libraryActionsDisabled = directoryBusy || librariesRevision !== revision || Boolean(directoryId && !directoryState);
  const docKey = `${libraryId}:${revision}`;
  const documentListing = listing?.key === docKey ? listing : undefined;
  const documents = documentListing?.documents;
  const tags = useMemo(() => [...new Set(documents?.flatMap((document) => document.tags) ?? [])].sort((left, right) => left.localeCompare(right, language)), [documents, language]);
  const activeTag = tags.includes(tag) ? tag : '';
  const filterText = documentFilter.trim().toLocaleLowerCase(language);
  const hasFilters = Boolean(filterText || activeTag || kind !== 'all');
  const visibleDocuments = useMemo(
    () =>
      documents?.filter(
        (document) =>
          (kind === 'all' || kind === document.kind) &&
          (!activeTag || document.tags.includes(activeTag)) &&
          (!filterText || [document.title, document.sourceName, ...document.tags].some((value) => value?.toLocaleLowerCase(language).includes(filterText))),
      ),
    [documents, kind, activeTag, filterText, language],
  );
  const selected = visibleDocuments?.find((document) => document.id === selectedId) ?? visibleDocuments?.[0];
  const dateFormat = new Intl.DateTimeFormat(language, { dateStyle: 'medium' });

  useEffect(() => {
    let active = true;
    void client
      .listLibraries()
      .then((rows) => {
        if (!active) return;
        setLibraries(rows);
        setLibrariesRevision(revision);
        setLibraryId((current) => (rows.some((entry) => entry.id === current) ? current : (rows[0]?.id ?? '')));
      })
      .catch((error: unknown) => {
        if (active) setListError(message(error, zh ? '无法读取知识库。' : 'Could not load libraries.'));
      });
    return () => {
      active = false;
    };
  }, [client, revision, zh]);

  useEffect(() => {
    if (!libraryId) return;
    let active = true;
    void client
      .listDocuments(libraryId)
      .then((rows) => {
        if (active) setListing({ key: docKey, documents: rows });
      })
      .catch((error: unknown) => {
        if (active) setListing({ key: docKey, error: message(error, zh ? '无法读取资料。' : 'Could not load documents.') });
      });
    return () => {
      active = false;
    };
  }, [batchRevision, client, docKey, libraryId, zh]);

  useEffect(() => {
    if (!directoryId) return;
    const id = directoryId;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const next = await client.getDirectoryProgress(id);
        if (!active) return;
        setDirectoryProgress({ key: directoryKey, progress: next });
        if (next.running) timer = setTimeout(() => void load(), 1600);
        else if (next.indexed !== undefined) refresh((value) => value + 1);
      } catch (error) {
        if (!active) return;
        setDirectoryProgress({ key: directoryKey, error: message(error, zh ? '无法读取索引进度。' : 'Could not read indexing progress.') });
      }
    }
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [client, directoryId, directoryKey, zh]);

  const handledReference = useRef<KnowledgeCitation | undefined>(undefined);
  useEffect(() => {
    if (!openReference) {
      handledReference.current = undefined;
      return;
    }
    if (!libraries || handledReference.current === openReference) return;
    handledReference.current = openReference;
    if (libraries.some(({ id }) => id === openReference.libraryId)) {
      setLibraryId(openReference.libraryId);
      setSelectedId(openReference.documentId);
      setView('documents');
      setKind('all');
      setTag('');
      setDocumentFilter('');
      setListError('');
    }
    // 即使库已被删除也打开错误态，避免静默落到其他资料。
    setDialog({ kind: 'preview', target: { id: openReference.documentId, libraryId: openReference.libraryId, title: openReference.title, excerpt: openReference.excerpt, revision: openReference.revision, passage: openReference.passage } });
    onOpenedReference?.();
  }, [libraries, openReference, onOpenedReference, setView]);

  function reload() {
    setListError('');
    refresh((value) => value + 1);
  }

  function clearDocumentFilters() {
    setDocumentFilter('');
    setKind('all');
    setTag('');
  }

  function selectLibrary(id: string) {
    if (id === libraryId) return;
    setLibraryId(id);
    setSelectedId('');
    setView('documents');
    clearDocumentFilters();
    setListError('');
  }

  function openDocument(target: DocumentTarget) {
    setDialog({ kind: 'preview', target });
  }

  async function saveLibrary(input: Parameters<KnowledgeApiClient['createLibrary']>[0], directoryPath: string, editing?: KnowledgeLibrary) {
    if (directoryPath) {
      const created = await client.createDirectoryLibrary(input, directoryPath);
      selectLibrary(created.id);
      reload();
      return;
    }
    const saved = editing ? await client.updateLibrary(editing.id, editing.revision, input) : await client.createLibrary(input);
    selectLibrary(saved.id);
    reload();
  }

  async function refreshDirectory(library: KnowledgeLibrary) {
    setListError('');
    try {
      const accepted = await client.refreshDirectory(library.id, library.revision);
      setDirectoryProgress({ key: `${library.id}:${directoryGeneration + 1}`, progress: accepted });
      checkDirectory((value) => value + 1);
    } catch (error) {
      setListError(message(error, zh ? '无法刷新目录。' : 'Could not refresh the folder.'));
      checkDirectory((value) => value + 1);
    }
  }

  async function saveDocuments(id: string, inputs: KnowledgeDocumentInput[]) {
    await client.addDocuments(id, inputs);
    setView('documents');
    setSelectedId('');
    clearDocumentFilters();
    reload();
  }

  const closeDialog = () => setDialog(null);
  const viewLabels: Record<View, string> = zh
    ? { documents: '资料', search: '检索', ask: '问答', graph: '知识图谱', sources: '来源与索引' }
    : { documents: 'Documents', search: 'Search', ask: 'Ask', graph: 'Knowledge graph', sources: 'Sources & indexes' };
  const toolsLabel = zh ? '知识库工具' : 'Library tools';
  const tools = [
    { value: 'search', label: viewLabels.search, icon: <MagnifyingGlassIcon size={16} /> },
    { value: 'ask', label: viewLabels.ask, icon: <ChatCircleTextIcon size={16} /> },
    { value: 'graph', label: viewLabels.graph, icon: <GraphIcon size={16} /> },
    { value: 'sources', label: viewLabels.sources, icon: <FolderOpenIcon size={16} /> },
  ] as const;
  const documentPath = [library?.name, selected?.sourceName?.split('/').join(' / ') ?? selected?.title].filter(Boolean).join(' / ');
  return (
    <section className="knowledge-workspace" aria-label={title}>
      <header className="knowledge-heading">
        <h1>{title}</h1>
        {library ? (
          <div className="knowledge-actions">
            <Button size="regular" onClick={() => setDialog({ kind: 'import', libraryId })}>
              <UploadSimpleIcon size={16} aria-hidden="true" />
              {zh ? '导入文件' : 'Import files'}
            </Button>
            <Button size="regular" variant="primary" onClick={() => setDialog({ kind: 'document', libraryId })}>
              <PlusIcon size={16} aria-hidden="true" />
              {zh ? '新增资料' : 'Add document'}
            </Button>
          </div>
        ) : null}
      </header>
      {library ? <WorkspaceHeaderTabs<View> menu="knowledge" label={toolsLabel} value={view} options={[{ value: 'documents', label: viewLabels.documents, icon: <FileTextIcon size={16} /> }, ...tools]} onChange={setView} /> : null}
      {listError ? (
        <div className="knowledge-feedback" role="alert">
          <span>{listError}</span>
          <Button size="compact" onClick={reload}>
            {zh ? '重试' : 'Retry'}
          </Button>
        </div>
      ) : null}
      {librariesEmpty ? (
        <div className="knowledge-empty knowledge-empty-page" role="status">
          <BookOpenIcon size={35} aria-hidden="true" />
          <h2>{zh ? '还没有知识库' : 'No libraries yet'}</h2>
          <p>{zh ? '新建一个库，然后添加文档或常见问答。' : 'Create a library, then add documents or FAQs.'}</p>
          <div className="knowledge-actions">
            <Button variant="primary" size="regular" onClick={() => setDialog({ kind: 'library' })}>
              {zh ? '新建知识库' : 'New library'}
            </Button>
            <Button size="regular" onClick={() => setDialog({ kind: 'teams' })}>
              {zh ? '访问团队共享' : 'Access shared libraries'}
            </Button>
          </div>
        </div>
      ) : (
        <div className="knowledge-layout">
          <nav className="knowledge-sidebar" aria-label={zh ? '文档目录' : 'Document explorer'}>
            <div className="knowledge-library-section">
              <div className="knowledge-library-caption">
                <span>{zh ? '本地知识库' : 'Local libraries'}</span>
                <span>{libraries?.length ?? 0}</span>
              </div>
              <div className="knowledge-library-switch">
                {library ? (
                  <>
                    <AstraSelect
                      size="regular"
                      ariaLabel={zh ? '切换知识库' : 'Switch library'}
                      value={libraryId}
                      triggerTitle={library.name}
                      searchable={(libraries?.length ?? 0) > 6}
                      options={(libraries ?? []).map((entry) => ({
                        value: entry.id,
                        label: entry.name,
                        icon: entry.directoryPath ? <FolderOpenIcon size={16} /> : <BookOpenIcon size={16} />,
                        showIconInTrigger: true,
                      }))}
                      onChange={selectLibrary}
                    />
                    <Button size="compact" aria-label={zh ? '知识库信息' : 'Library information'} title={zh ? '知识库信息' : 'Library information'} onClick={() => setDialog({ kind: 'info' })}>
                      <InfoIcon size={17} aria-hidden="true" />
                    </Button>
                  </>
                ) : null}
                <Button size="compact" aria-label={zh ? '新建知识库' : 'New library'} title={zh ? '新建知识库' : 'New library'} onClick={() => setDialog({ kind: 'library' })}>
                  <PlusIcon size={16} aria-hidden="true" />
                  {!library ? (zh ? '新建知识库' : 'New library') : null}
                </Button>
              </div>
              <Button className="knowledge-shared-access" size="compact" onClick={() => setDialog({ kind: 'teams' })}>
                {zh ? '团队共享知识库' : 'Shared team libraries'}
              </Button>
            </div>
            {view === 'documents' && library ? (
              <div className="knowledge-list-heading">
                <strong>{zh ? '资料目录' : 'Documents'}</strong>
                <span>{documents?.length ?? library.documentCount}</span>
              </div>
            ) : null}
            {view === 'documents' && documents?.length ? (
              <div className="knowledge-filters">
                <label className="knowledge-filter-search">
                  <MagnifyingGlassIcon size={16} aria-hidden="true" />
                  <input
                    type="search"
                    aria-label={zh ? '筛选资料列表' : 'Filter document list'}
                    placeholder={zh ? '筛选标题、路径或标签…' : 'Filter title, path or tag…'}
                    value={documentFilter}
                    onChange={(event) => setDocumentFilter(event.target.value)}
                  />
                </label>
                <div className="knowledge-filter-options">
                  <AstraSelect<'all' | KnowledgeDocumentSummary['kind']>
                    size="compact"
                    ariaLabel={zh ? '资料类型' : 'Document type'}
                    value={kind}
                    onChange={setKind}
                    options={[
                      { value: 'all', label: zh ? '全部类型' : 'All types' },
                      { value: 'document', label: zh ? '文档' : 'Document' },
                      { value: 'faq', label: 'FAQ' },
                    ]}
                  />
                  {tags.length ? (
                    <AstraSelect<string>
                      size="compact"
                      ariaLabel={zh ? '标签' : 'Tag'}
                      value={activeTag}
                      onChange={setTag}
                      options={[{ value: '', label: zh ? '全部标签' : 'All tags' }, ...tags.map((entry) => ({ value: entry, label: entry }))]}
                    />
                  ) : null}
                </div>
                <div className="knowledge-filter-summary">
                  <span className="knowledge-filter-count" role="status">
                    {zh ? `匹配 ${visibleDocuments?.length} / ${documents.length} 份资料` : `${visibleDocuments?.length} of ${documents.length} documents`}
                  </span>
                  {hasFilters ? (
                    <Button size="compact" onClick={clearDocumentFilters}>
                      {zh ? '清除筛选' : 'Clear filters'}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : null}

            <div className="knowledge-tree" key={libraryId}>
              {view === 'documents' && selected && visibleDocuments ? (
                <KnowledgeDocumentTree
                  key={hasFilters ? 'filtered' : 'all'}
                  documents={visibleDocuments}
                  selected={selected}
                  filtered={hasFilters}
                  zh={zh}
                  onSelect={(id) => {
                    setSelectedId(id);
                    setView('documents');
                  }}
                />
              ) : view !== 'documents' && library ? (
                <div className="knowledge-library-context">
                  <strong>{library.name}</strong>
                  <span>{zh ? `${library.documentCount} 份资料` : `${library.documentCount} documents`}</span>
                  {library.description ? <p>{library.description}</p> : null}
                  <Button size="compact" onClick={() => setView('documents')}>
                    {zh ? '浏览资料' : 'Browse documents'}
                  </Button>
                </div>
              ) : null}
            </div>
          </nav>
          <div className="knowledge-main">
            <div className="knowledge-toolbar">
              {library && view !== 'documents' ? (
                <div className="knowledge-actions">
                  <strong>{viewLabels[view]}</strong>
                </div>
              ) : (
                <span className="knowledge-path" title={documentPath}>
                  {documentPath}
                </span>
              )}
              <div className="knowledge-actions">
                {library?.directoryPath ? (
                  <Button size="compact" disabled={libraryActionsDisabled} busyLabel={zh ? '正在提交…' : 'Starting…'} onClick={() => refreshDirectory(library)}>
                    {directoryBusy ? (zh ? '正在索引…' : 'Indexing…') : zh ? '刷新目录' : 'Refresh folder'}
                  </Button>
                ) : null}
                {library && view === 'documents' ? (
                  <Button size="compact" onClick={() => setView('sources')}>
                    {zh ? '来源与索引' : 'Sources & indexes'}
                  </Button>
                ) : null}
              </div>
            </div>
            {!library ? (
              <div className="knowledge-empty" role="status">
                <BookOpenIcon size={35} aria-hidden="true" />
                <h2>{listError ? (zh ? '知识库暂时无法读取' : 'Libraries unavailable') : libraries?.length === 0 ? (zh ? '还没有知识库' : 'No libraries yet') : zh ? '正在读取知识库…' : 'Loading libraries…'}</h2>
                {libraries?.length === 0 ? <p>{zh ? '新建一个库，然后添加文档或常见问答。' : 'Create a library, then add documents or FAQs.'}</p> : null}
              </div>
            ) : (
              <>
                {directoryState?.error ? (
                  <div className="knowledge-feedback" role="alert">
                    <span>{directoryState.error}</span>
                    <Button size="compact" onClick={() => checkDirectory((value) => value + 1)}>
                      {zh ? '重试读取进度' : 'Retry progress check'}
                    </Button>
                  </div>
                ) : progress ? (
                  <DirectoryStatus progress={progress} zh={zh} />
                ) : null}

                {/* 使用工具时保留正文的滚动位置和查找状态。 */}
                <section className="knowledge-documents" hidden={view !== 'documents'} aria-label={viewLabels.documents}>
                  {selected ? (
                    <OpenDocument
                      key={`${libraryId}:${selected.id}:${selected.revision}`}
                      client={client}
                      zh={zh}
                      target={selected}
                      inline
                      onClose={closeDialog}
                      onReference={onReference}
                      onEdit={(document) => setDialog({ kind: 'document', libraryId, document })}
                      onRemove={(document) => setDialog({ kind: 'remove-document', document })}
                    />
                  ) : documentListing?.error ? (
                    <div className="knowledge-empty" role="alert">
                      <p>{documentListing.error}</p>
                      <Button onClick={reload}>{zh ? '重试' : 'Retry'}</Button>
                    </div>
                  ) : !documents || (directoryBusy && !documents.length) ? (
                    <div className="knowledge-empty" role="status">
                      <p>{directoryBusy ? (zh ? '资料会分批显示，已完成的资料可以立即检索。' : 'Documents appear in batches and can be searched immediately.') : zh ? '正在读取资料…' : 'Loading documents…'}</p>
                    </div>
                  ) : documents.length ? (
                    <div className="knowledge-empty">
                      <p>{zh ? '没有匹配的资料。' : 'No matching documents.'}</p>
                    </div>
                  ) : (
                    <div className="knowledge-empty">
                      <FileTextIcon size={32} aria-hidden="true" />
                      <h2>{zh ? '暂无资料' : 'No documents yet'}</h2>
                      <p>
                        {library.directoryPath
                          ? zh
                            ? '将文件放入关联目录后刷新，也可以直接导入文件或新增资料。'
                            : 'Add files to the linked folder and refresh, or add documents directly.'
                          : zh
                            ? '导入本地文件，或新增文档与常见问答。'
                            : 'Import local files or add a document or FAQ.'}
                      </p>
                    </div>
                  )}
                </section>
                {view === 'sources' ? (
                  <section className="knowledge-source-workspace" aria-label={viewLabels.sources}>
                    <div className="knowledge-source-summary">
                      <header>
                        <div>
                          <h2>{library.name}</h2>
                          <p>{library.description || (zh ? '本地知识库' : 'Local library')}</p>
                        </div>
                        <Button size="compact" onClick={() => setDialog({ kind: 'info' })}>
                          {zh ? '管理知识库' : 'Manage library'}
                        </Button>
                      </header>
                      <div className="knowledge-source-metrics">
                        <div>
                          <span>{zh ? '资料数量' : 'Documents'}</span>
                          <strong>{documents?.length ?? library.documentCount}</strong>
                        </div>
                        <div>
                          <span>{zh ? '最近更新' : 'Last updated'}</span>
                          <strong>{dateFormat.format(new Date(library.updatedAt))}</strong>
                        </div>
                      </div>
                    </div>
                    <div className="knowledge-source-list">
                      <div className="knowledge-source-row">
                        <header>
                          <h3>{zh ? '资料来源' : 'Content sources'}</h3>
                          <span className="knowledge-source-badge">{library.directoryPath ? (zh ? '关联目录' : 'Linked folder') : zh ? '本地资料' : 'Local documents'}</span>
                        </header>
                        {library.directoryPath ? (
                          <>
                            <p className="knowledge-source-path">{library.directoryPath}</p>
                            <p>{zh ? '源文件保留在本地；文件发生变化后请刷新目录。' : 'Original files stay local. Refresh the folder after files change.'}</p>
                            <Button size="compact" disabled={libraryActionsDisabled} onClick={() => refreshDirectory(library)}>
                              {directoryBusy ? (zh ? '正在索引…' : 'Indexing…') : zh ? '刷新目录' : 'Refresh folder'}
                            </Button>
                          </>
                        ) : (
                          <p>{zh ? '此库由手动新增和导入的资料组成。' : 'This library contains documents added or imported directly.'}</p>
                        )}
                        <div className="knowledge-actions">
                          <Button size="compact" onClick={() => setDialog({ kind: 'import', libraryId })}>
                            {zh ? '导入文件' : 'Import files'}
                          </Button>
                          <Button size="compact" onClick={() => setDialog({ kind: 'document', libraryId })}>
                            {zh ? '新增资料' : 'Add document'}
                          </Button>
                        </div>
                      </div>
                      <div className="knowledge-source-row">
                        <header>
                          <h3>{zh ? '关键词索引' : 'Keyword index'}</h3>
                          <span className="knowledge-source-badge">{zh ? '随资料更新' : 'Updates with documents'}</span>
                        </header>
                        <p>{zh ? '资料保存时建立全文索引，支持标题、标签及正文检索。' : 'Full-text indexing runs when documents are saved. Search titles, tags and text.'}</p>
                        <Button size="compact" onClick={() => setView('search')}>
                          {zh ? '检索资料' : 'Search documents'}
                        </Button>
                      </div>
                      <KnowledgeVectorIndex key={docKey} client={client} libraryId={libraryId} zh={zh} expanded />
                      <div className="knowledge-source-row">
                        <header>
                          <h3>{zh ? '知识图谱' : 'Knowledge graph'}</h3>
                          <Button size="compact" onClick={() => setView('graph')}>
                            {zh ? '管理图谱' : 'Manage graph'}
                          </Button>
                        </header>
                        <p>{zh ? '使用选定文本模型提取实体与关系，并保留资料出处。' : 'Extract entities and relationships with a selected text model, with links to sources.'}</p>
                      </div>
                    </div>
                  </section>
                ) : null}
                {view === 'graph' ? (
                  <KnowledgeGraph
                    key={docKey}
                    client={client}
                    libraryId={libraryId}
                    zh={zh}
                    openDocument={openDocument}
                    renderReference={
                      onReference
                        ? (edge) => <ReferenceActions client={client} zh={zh} reference={{ libraryId: edge.libraryId, documentId: edge.documentId, revision: edge.revision, passage: edge.passage }} onReference={onReference} />
                        : undefined
                    }
                  />
                ) : null}
                {/* 同一库内保留两个视图各自的草稿和结果，切库时一并清空。 */}
                {(['search', 'ask'] as const).map((mode) => (
                  <KnowledgeQuery
                    key={`${libraryId}:${mode}`}
                    active={view === mode}
                    client={client}
                    libraries={libraries ?? []}
                    libraryId={libraryId}
                    revision={revision}
                    mode={mode}
                    zh={zh}
                    openDocument={openDocument}
                    onReference={onReference}
                  >
                    <div className="knowledge-index-link">
                      <Button size="compact" onClick={() => setView('sources')}>
                        {zh ? '查看检索索引状态' : 'View search indexes'}
                      </Button>
                    </div>
                  </KnowledgeQuery>
                ))}
              </>
            )}
          </div>
        </div>
      )}
      {dialog?.kind === 'info' && library ? (
        <ModalPortal onDismiss={closeDialog} role="dialog" aria-label={zh ? '知识库信息' : 'Library information'}>
          <section className="astra-form-dialog knowledge-info astra-solid-form-surface" data-modal-surface="dialog">
            <header>
              <h2>{zh ? '知识库信息' : 'Library information'}</h2>
              <Button className="astra-form-dialog-close" aria-label={zh ? '关闭' : 'Close'} onClick={closeDialog}>
                <XIcon size={16} aria-hidden="true" />
              </Button>
            </header>
            <div className="astra-form-fields knowledge-info-body">
              <h3>{library.name}</h3>
              {library.description ? <p>{library.description}</p> : null}
              {library.directoryPath ? <p className="knowledge-hint">{library.directoryPath}</p> : null}
              <p className="knowledge-hint">
                {zh
                  ? `${documents?.length ?? library.documentCount} 份资料 · 更新于 ${dateFormat.format(new Date(library.updatedAt))}`
                  : `${documents?.length ?? library.documentCount} documents · Updated ${dateFormat.format(new Date(library.updatedAt))}`}
              </p>
            </div>
            <footer>
              <Button variant="danger" disabled={libraryActionsDisabled} onClick={() => setDialog({ kind: 'remove-library', library })}>
                {zh ? '删除知识库' : 'Delete library'}
              </Button>
              <Button disabled={libraryActionsDisabled} onClick={() => setDialog({ kind: 'library', library })}>
                {zh ? '编辑知识库' : 'Edit library'}
              </Button>
            </footer>
          </section>
        </ModalPortal>
      ) : null}
      {dialog?.kind === 'library' ? <LibraryEditor zh={zh} library={dialog.library} onClose={closeDialog} onSave={(input, directoryPath) => saveLibrary(input, directoryPath, dialog.library)} /> : null}
      {dialog?.kind === 'teams' ? <KnowledgeTeamsDialog client={client} libraries={libraries ?? []} selectedLibrary={libraryId} zh={zh} close={closeDialog} /> : null}
      {dialog?.kind === 'import' ? <ImportDocuments zh={zh} client={client} onClose={closeDialog} onSave={(inputs) => saveDocuments(dialog.libraryId, inputs)} /> : null}
      {dialog?.kind === 'document' ? (
        <DocumentEditor
          zh={zh}
          document={dialog.document}
          onClose={closeDialog}
          onSave={async (input) => {
            if (dialog.document) {
              await client.updateDocument(dialog.libraryId, dialog.document.id, dialog.document.revision, input);
              reload();
            } else await saveDocuments(dialog.libraryId, [input]);
          }}
        />
      ) : null}
      {dialog?.kind === 'preview' ? (
        <OpenDocument
          key={`${dialog.target.libraryId}:${dialog.target.id}:${dialog.target.revision ?? 'latest'}:${dialog.target.passage ?? 0}`}
          client={client}
          zh={zh}
          target={dialog.target}
          libraryName={libraries?.find((entry) => entry.id === dialog.target.libraryId)?.name}
          onClose={closeDialog}
          onReference={onReference}
          onEdit={(document) => setDialog({ kind: 'document', libraryId: document.libraryId, document })}
          onRemove={(document) => setDialog({ kind: 'remove-document', document })}
        />
      ) : null}
      {dialog?.kind === 'remove-library' ? (
        <ConfirmKnowledgeRemoval
          zh={zh}
          title={zh ? '删除知识库' : 'Delete library'}
          description={
            dialog.library.directoryPath
              ? zh
                ? `删除「${dialog.library.name}」及 Astra 中的资料和索引？源目录和文件会保留。`
                : `Delete “${dialog.library.name}” and its Astra documents and index? Files in the source folder are kept.`
              : zh
                ? `删除「${dialog.library.name}」及其中所有资料？`
                : `Delete “${dialog.library.name}” and all its documents?`
          }
          onClose={closeDialog}
          onRemove={async () => {
            await client.deleteLibrary(dialog.library.id, dialog.library.revision);
            selectLibrary('');
            reload();
          }}
        />
      ) : null}
      {dialog?.kind === 'remove-document' ? (
        <ConfirmKnowledgeRemoval
          zh={zh}
          title={zh ? '删除资料' : 'Delete document'}
          description={zh ? `删除「${dialog.document.title}」？` : `Delete “${dialog.document.title}”?`}
          onClose={closeDialog}
          onRemove={async () => {
            await client.deleteDocument(dialog.document.libraryId, dialog.document.id, dialog.document.revision);
            reload();
          }}
        />
      ) : null}
    </section>
  );
}

function OpenDocument({
  client,
  zh,
  target,
  inline,
  libraryName,
  onClose,
  onEdit,
  onRemove,
  onReference,
}: {
  client: KnowledgeApiClient;
  zh: boolean;
  target: DocumentTarget;
  inline?: boolean;
  libraryName?: string;
  onClose(): void;
  onEdit(document: KnowledgeDocument): void;
  onRemove(document: KnowledgeDocument): void;
  onReference?: ReferenceHandler;
}) {
  const [document, setDocument] = useState<KnowledgeDocument>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void client
      .getDocument(target.libraryId, target.id)
      .then((record) => {
        if (!active) return;
        if (record.id !== target.id || record.libraryId !== target.libraryId || (target.revision !== undefined && record.revision !== target.revision)) {
          setDocument(undefined);
          setError(zh ? '原文版本已更新或不可用。请重新检索并引用最新资料。' : 'The original revision has changed or is unavailable. Search and reference the latest document again.');
          return;
        }
        setError('');
        setDocument(record);
      })
      .catch((reason: unknown) => {
        if (active) setError(message(reason, zh ? '无法读取资料。' : 'Could not load document.'));
      });
    return () => {
      active = false;
    };
  }, [client, target.id, target.libraryId, target.revision, zh]);
  return (
    <DocumentPreview
      inline={inline}
      zh={zh}
      title={document?.title ?? target.title}
      excerpt={target.excerpt}
      verifiedPassage={
        document && typeof target.revision === 'number' && document.revision === target.revision && typeof target.passage === 'number' && Number.isSafeInteger(target.passage) && target.passage > 0 ? target.passage : undefined
      }
      libraryName={libraryName}
      document={document}
      referenceAction={
        document && onReference ? (
          <ReferenceActions client={client} zh={zh} reference={{ libraryId: document.libraryId, documentId: document.id, revision: document.revision, passage: 1 }} onReference={onReference} firstPassage />
        ) : undefined
      }
      message={<p role={error ? 'alert' : 'status'}>{error || (zh ? '正在读取资料…' : 'Loading document…')}</p>}
      onClose={onClose}
      onEdit={() => {
        if (document) onEdit(document);
      }}
      onRemove={() => {
        if (document) onRemove(document);
      }}
    />
  );
}

function KnowledgeQuery({
  active,
  libraries,
  revision,
  client,
  libraryId,
  mode,
  zh,
  openDocument,
  onReference,
  children,
}: {
  active: boolean;
  libraries: KnowledgeLibrary[];
  revision: number;
  client: KnowledgeApiClient;
  libraryId: string;
  mode: 'search' | 'ask';
  zh: boolean;
  openDocument(target: DocumentTarget): void;
  onReference?: ReferenceHandler;
  children?: ReactNode;
}) {
  const ask = mode === 'ask';
  const [query, setQuery] = useState('');
  const [all, setAll] = useState(false);
  const [searchMode, setSearchMode] = useState<KnowledgeSearchMode>('hybrid');
  const [modelSelection, setModelSelection] = useState({ client, id: '' });
  const modelId = modelSelection.client === client ? modelSelection.id : '';
  const { models, loading: modelLoading, failed: modelError, isAvailable: isAnswerModelAvailable } = useTextModelCatalog(client.listModels, ask && active);
  const modelReady = isAnswerModelAvailable(modelId);
  const [result, setResult] = useState<KnowledgeAnswer & { query: string; all: boolean; revision: number; searchMode: KnowledgeSearchMode; modelId: string }>();
  const [busy, setBusy] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [error, setError] = useState('');
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => abort.current?.abort(), [active]);

  if (!active) return null;
  const changed = result && (result.query !== query.trim() || result.all !== all || result.searchMode !== searchMode || result.modelId !== modelId);

  async function submit() {
    if (abort.current || !query.trim() || (ask && !isAnswerModelAvailable(modelId))) return;
    const controller = new AbortController();
    abort.current = controller;
    setBusy(true);
    setCancelled(false);
    setError('');
    setResult(undefined);
    try {
      const scope = all ? null : libraryId;
      const response = ask ? await client.ask(query, scope, modelId, searchMode, controller.signal) : { answer: null, sources: await client.search(query, scope, searchMode, controller.signal) };
      if (!controller.signal.aborted) setResult({ ...response, query: query.trim(), all, revision, searchMode, modelId });
    } catch (failure) {
      if (!controller.signal.aborted) setError(message(failure, zh ? '操作失败，请重试。' : 'Could not complete the request.'));
    } finally {
      if (abort.current === controller) {
        if (controller.signal.aborted) setCancelled(true);
        abort.current = null;
        setBusy(false);
      }
    }
  }

  function cancel() {
    abort.current?.abort();
    abort.current = null;
    setBusy(false);
    setCancelled(true);
  }

  function openSource(source: KnowledgeMatch) {
    openDocument({ id: source.documentId, libraryId: source.libraryId, title: source.title, excerpt: source.excerpt, revision: source.revision, passage: source.passage });
  }

  return (
    <section className={`knowledge-query knowledge-query--${ask ? 'ask' : 'search'}`} aria-label={ask ? (zh ? '问答' : 'Ask') : zh ? '检索' : 'Search'}>
      <form
        className="knowledge-query-controls"
        onChange={() => {
          setCancelled(false);
          setError('');
        }}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {ask ? (
          <>
            <div className="knowledge-model">
              <span>{zh ? '回答模型' : 'Answer model'}</span>
              <SettingsModelSelect
                zh={zh}
                ariaLabel={zh ? '回答模型' : 'Answer model'}
                placeholder={zh ? '选择模型' : 'Choose a model'}
                models={models}
                loading={modelLoading}
                value={modelId}
                disabled={busy || modelLoading || modelError || !models.length}
                onChange={(value) => {
                  if (value && !isAnswerModelAvailable(value)) return;
                  setModelSelection({ client, id: value });
                  setCancelled(false);
                  setError('');
                }}
              />
            </div>
            <p className="knowledge-hint" role="status">
              {modelLoading
                ? zh
                  ? '正在读取可用回答模型…'
                  : 'Loading available answer models…'
                : modelError || !models.length || (modelId && !modelReady)
                  ? zh
                    ? '回答模型当前不可用。请另选可用模型或在「设置 → 模型」检查配置。'
                    : 'The answer model is unavailable. Choose another model or check Settings → Models.'
                  : zh
                    ? '提问时，问题和匹配的资料片段会发送给所选模型。'
                    : 'Your question and matching excerpts are sent to the selected model.'}
            </p>
          </>
        ) : null}
        <div className="knowledge-query-row">
          <input
            type={ask ? 'text' : 'search'}
            maxLength={ask ? 600 : 300}
            value={query}
            disabled={busy}
            aria-label={ask ? (zh ? '问题' : 'Question') : zh ? '检索词' : 'Search terms'}
            placeholder={ask ? (zh ? '根据资料提问…' : 'Ask about your documents…') : zh ? '检索标题、标签或正文…' : 'Search titles, tags, or text…'}
            onChange={(event) => setQuery(event.target.value)}
          />
          <Button type="submit" variant="primary" busy={busy} disabled={!query.trim() || (ask && !modelReady)}>
            <MagnifyingGlassIcon size={15} aria-hidden="true" />
            {ask ? (zh ? '提问' : 'Ask') : zh ? '检索' : 'Search'}
          </Button>
          {busy ? <Button onClick={cancel}>{zh ? '取消' : 'Cancel'}</Button> : null}
        </div>
        <div className="knowledge-actions knowledge-search-options">
          <AstraSelect<KnowledgeSearchMode>
            size="regular"
            ariaLabel={zh ? '检索方式' : 'Retrieval method'}
            value={searchMode}
            disabled={busy}
            options={[
              { value: 'hybrid', label: zh ? '混合检索' : 'Hybrid search' },
              { value: 'semantic', label: zh ? '向量检索' : 'Vector search' },
              { value: 'keyword', label: zh ? '关键词检索' : 'Keyword search' },
            ]}
            onChange={(value) => {
              setSearchMode(value);
              setCancelled(false);
              setError('');
            }}
          />
          <label className="knowledge-scope">
            <input type="checkbox" checked={all} disabled={busy} onChange={(event) => setAll(event.target.checked)} />
            {zh ? '检索全部知识库' : 'Search all libraries'}
          </label>
        </div>
      </form>
      {children}
      {busy ? <p role="status">{ask ? (zh ? '正在生成答案…' : 'Generating an answer…') : zh ? '正在检索…' : 'Searching…'}</p> : null}
      {cancelled ? <p role="status">{zh ? '已取消，可以修改后重新提交。' : 'Cancelled. You can edit and submit again.'}</p> : null}
      {error ? (
        <p className="knowledge-error" role="alert">
          {error}
        </p>
      ) : null}
      {changed && result ? (
        <p role="status" className="knowledge-hint knowledge-text">
          {zh ? `条件已更改，下方仍是「${result.query}」的上次结果。` : `Inputs changed. Showing previous results for “${result.query}”.`}
        </p>
      ) : result && result.revision !== revision ? (
        <p role="status" className="knowledge-hint">
          {zh ? '资料已更新，重新提交可获取最新结果。' : 'Documents changed. Submit again to refresh these results.'}
        </p>
      ) : null}
      {result && !result.sources.length ? <p role="status">{zh ? '未找到相关资料。' : 'No relevant documents found.'}</p> : null}
      {result?.answer ? (
        <div className="knowledge-text knowledge-answer" aria-label={zh ? '答案' : 'Answer'}>
          {result.answer.split(/(\[\d+\])/u).map((part, index) => {
            const citation = /^\[(\d+)\]$/u.exec(part);
            const source = citation ? result.sources[Number(citation[1]) - 1] : undefined;
            return source ? (
              <Button unstyled className="knowledge-citation" key={index} title={source.title} aria-haspopup="dialog" onClick={() => openSource(source)}>
                {part}
              </Button>
            ) : (
              part
            );
          })}
        </div>
      ) : null}
      {result?.sources.length ? (
        <section className="knowledge-results" aria-label={ask ? (zh ? '引用资料' : 'Sources') : zh ? '检索结果' : 'Search results'}>
          <h3>
            {ask ? (zh ? '引用资料' : 'Sources') : zh ? '检索结果' : 'Search results'} · {result.sources.length}
          </h3>
          {result.sources.map((source, index) => (
            <article key={`${source.documentId}:${source.passage}`}>
              <Button unstyled className="knowledge-result-title" aria-haspopup="dialog" onClick={() => openSource(source)}>
                {ask ? `[${index + 1}] ` : ''}
                {source.title}
              </Button>
              {onReference ? (
                <ReferenceActions
                  key={`${source.documentId}:${source.revision}:${source.passage}`}
                  client={client}
                  zh={zh}
                  reference={{ libraryId: source.libraryId, documentId: source.documentId, revision: source.revision, passage: source.passage }}
                  onReference={onReference}
                />
              ) : null}
              <div className="knowledge-result-meta">
                {result.all && <span>{libraries.find((entry) => entry.id === source.libraryId)?.name ?? (zh ? '未知知识库' : 'Unknown library')}</span>}
                <span>{zh ? `片段 ${source.passage}` : `Passage ${source.passage}`}</span>
              </div>
              <p className="knowledge-text">
                <ResultExcerpt text={source.excerpt} query={result.query} />
              </p>
            </article>
          ))}
        </section>
      ) : null}
    </section>
  );
}

/** 引用仅传递服务端按版本重新读取的资料片段，不把缓存内容当作权威原文。 */
function ReferenceActions({ client, zh, reference, firstPassage = false, onReference }: { client: KnowledgeApiClient; zh: boolean; reference: KnowledgeCitationRef; firstPassage?: boolean; onReference: ReferenceHandler }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const menu = useRef<HTMLDetailsElement>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function choose(destination: 'conversation' | 'task') {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const citation = await client.createCitation(reference);
      if (!mounted.current) return;
      await onReference(citation, destination);
      if (menu.current) menu.current.open = false;
    } catch (failure) {
      if (mounted.current) setError(message(failure, zh ? '引用失败，请重新读取资料后再试。' : 'Reference failed. Refresh the document and try again.'));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <div className="knowledge-reference">
      <details ref={menu}>
        <summary>{firstPassage ? (zh ? '引用首段' : 'Reference first passage') : zh ? '引用片段' : 'Reference passage'}</summary>
        <div className="knowledge-reference-options">
          <Button size="compact" disabled={busy} onClick={() => void choose('conversation')}>
            {zh ? '引用到会话' : 'Reference in conversation'}
          </Button>
          <Button size="compact" disabled={busy} onClick={() => void choose('task')}>
            {zh ? '引用到任务' : 'Reference in task'}
          </Button>
        </div>
      </details>
      {busy ? <small role="status">{zh ? '正在校验来源…' : 'Validating source…'}</small> : null}
      {error ? (
        <small role="alert" className="knowledge-error">
          {error}
        </small>
      ) : null}
    </div>
  );
}

/** 很长的片段从命中处附近开始展示，语义命中则保留片段开头。 */
function ResultExcerpt({ text, query }: { text: string; query: string }) {
  const hit = knowledgeTextMatches(text, query).next().value;
  if (!hit) return text;
  const before = Array.from(text.slice(0, hit.index).replace(/\s+/gu, ' '));
  return (
    <>
      {before.length > 40 ? '…' : ''}
      {before.slice(-40).join('')}
      <mark>{hit[0]}</mark>
      {text.slice(hit.index + hit[0].length)}
    </>
  );
}
