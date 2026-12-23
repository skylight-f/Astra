import type { KnowledgeGraphEdge, KnowledgeGraphStatus, KnowledgeIndexProgress, KnowledgeVectorStatus } from '@astra/shared';
import { Background, Controls, MarkerType, ReactFlow, type Edge, type Node } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './knowledge-content.css';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button } from '../../ui/Button.js';
import { AstraSelect } from '../../AstraSelect.js';
import { SettingsModelSelect } from '../../settings/SettingsModelSelect.js';
import { useTextModelCatalog } from '../integrations/useTextModelCatalog.js';
import type { DocumentTarget } from './KnowledgeDialogs.js';
import type { KnowledgeApiClient } from './knowledgeApiClient.js';

function useIndex<T extends KnowledgeIndexProgress>(read: () => Promise<T>, start: (model: string) => Promise<unknown>, fallback: string) {
  const [snapshot, setSnapshot] = useState<T>();
  const [generation, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const result = await read();
        if (!active) return;
        setSnapshot(result);
        setError('');
        if (result.running) timer = setTimeout(() => void load(), 1600);
      } catch (failure) {
        if (active) setError(failure instanceof Error ? failure.message : fallback);
      }
    }
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [fallback, generation, read]);

  async function run(model: string) {
    setBusy(true);
    setError('');
    try {
      await start(model);
      refresh((value) => value + 1);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : fallback);
    } finally {
      setBusy(false);
    }
  }
  return { snapshot, busy: busy || snapshot?.running, error: error || snapshot?.error, run, retry: () => refresh((value) => value + 1), readFailed: Boolean(error) };
}

function IndexStatus({ zh, progress, busy, error }: { zh: boolean; progress?: KnowledgeIndexProgress; busy?: boolean; error?: string }) {
  return (
    <div className="knowledge-index-status">
      {error ? (
        <p className="knowledge-error" role="alert">
          {error}
        </p>
      ) : null}
      {progress ? (
        <p className="knowledge-hint" role="status">
          {busy ? (zh ? '正在处理 · ' : 'Processing · ') : null}
          {zh ? `${progress.indexed} / ${progress.total} 个片段已索引` : `${progress.indexed} / ${progress.total} passages indexed`}
        </p>
      ) : null}
    </div>
  );
}

/** Ollama 目录与文本模型完全分开，刷新只读取本机可用向量模型。 */
function useEmbeddingModels(load: () => Promise<string[]>) {
  const [revision, refresh] = useState(0);
  const [catalog, setCatalog] = useState<{ load: typeof load; revision: number; models: string[]; failed: boolean }>();
  const current = catalog?.load === load && catalog.revision === revision;
  useEffect(() => {
    let active = true;
    void load()
      .then((models) => {
        if (active) setCatalog({ load, revision, models, failed: false });
      })
      .catch(() => {
        if (active) setCatalog({ load, revision, models: [], failed: true });
      });
    return () => {
      active = false;
    };
  }, [load, revision]);
  return { models: current ? catalog.models : [], loading: !current, failed: current && catalog.failed, refresh: () => refresh((value) => value + 1) };
}

export function KnowledgeVectorIndex({ client, libraryId, zh, expanded = false }: { client: KnowledgeApiClient; libraryId: string; zh: boolean; expanded?: boolean }) {
  const load = useCallback(() => client.getVectorStatus(libraryId), [client, libraryId]);
  const start = useCallback((model: string) => client.startVectorIndex(libraryId, model), [client, libraryId]);
  const { snapshot, busy, error, run, retry, readFailed } = useIndex<KnowledgeVectorStatus>(load, start, zh ? '无法读取向量索引。' : 'Could not load vector index.');
  const { models, loading, failed, refresh } = useEmbeddingModels(client.listEmbeddingModels);
  const [selection, setSelection] = useState<{ client: KnowledgeApiClient; libraryId: string; model: string }>();
  const model = selection?.client === client && selection.libraryId === libraryId ? selection.model : (snapshot?.model ?? '');
  const available = !loading && !failed && Boolean(model && models.includes(model));
  const ready = available && !busy && !readFailed && Boolean(snapshot?.total);
  return (
    <details className="knowledge-index" open={expanded}>
      <summary>
        {zh ? '向量索引' : 'Vector index'}
        {snapshot?.indexed ? ` · ${snapshot.indexed}/${snapshot.total}` : null}
      </summary>
      <form
        className="knowledge-query-row"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) void run(model);
        }}
      >
        <div className="knowledge-model">
          <span>{zh ? '本机 Ollama 模型' : 'Local Ollama model'}</span>
          <AstraSelect
            size="regular"
            ariaLabel={zh ? '本机 Ollama 模型' : 'Local Ollama model'}
            value={model}
            options={[
              { value: '', label: zh ? '选择本机向量模型' : 'Choose a local embedding model' },
              ...models.map((entry) => ({ value: entry, label: entry })),
              ...(model && !models.includes(model) ? [{ value: model, label: `${model} · ${loading ? (zh ? '正在读取' : 'Loading') : zh ? '不可用' : 'Unavailable'}`, disabled: true }] : []),
            ]}
            disabled={Boolean(busy) || loading || failed || !models.length}
            searchable
            onChange={(value) => {
              if (!value || (!loading && !failed && models.includes(value))) setSelection({ client, libraryId, model: value });
            }}
          />
        </div>
        <Button type="button" disabled={loading} onClick={refresh}>
          {zh ? '刷新模型' : 'Refresh models'}
        </Button>
        <Button type="submit" busy={busy} disabled={!ready}>
          {zh ? '更新向量索引' : 'Update vector index'}
        </Button>
      </form>
      <p className="knowledge-hint" role="status">
        {loading
          ? zh
            ? '正在读取本机向量模型…'
            : 'Loading local embedding models…'
          : failed
            ? zh
              ? '无法读取本机 Ollama 模型，请检查服务后刷新。'
              : 'Could not read local Ollama models. Check the service and refresh.'
            : model && !available
              ? zh
                ? '已选向量模型不可用，原索引不变。请刷新或显式选择可用模型。'
                : 'The selected embedding model is unavailable. The existing index is unchanged. Refresh or explicitly choose an available model.'
              : !models.length
                ? zh
                  ? '请启动本机 Ollama 并安装支持向量嵌入的模型。'
                  : 'Start local Ollama with a model that supports embeddings.'
                : zh
                  ? '这里只列本机支持向量嵌入的模型。'
                  : 'Only local models supporting embeddings are listed.'}
      </p>
      {snapshot?.model ? (
        <p className="knowledge-hint">
          {zh ? '当前索引模型' : 'Current index model'}：{snapshot.model}
        </p>
      ) : null}
      <IndexStatus zh={zh} progress={snapshot} busy={busy} error={error} />
      {readFailed ? (
        <Button size="compact" onClick={retry}>
          {zh ? '重试读取索引状态' : 'Retry reading index status'}
        </Button>
      ) : null}
    </details>
  );
}

function projectGraph(relations: KnowledgeGraphEdge[]): { nodes: Node[]; edges: Edge[] } {
  const pairs = new Map<string, KnowledgeGraphEdge>();
  const names = new Set<string>();
  for (const edge of relations) {
    if (names.size > 22) break;
    const key = JSON.stringify([edge.subject, edge.relation, edge.object]);
    names.add(edge.subject);
    names.add(edge.object);
    pairs.set(key, edge);
  }
  const entities = [...names];
  const radius = Math.max(180, entities.length * 28);
  const nodes: Node[] = entities.map((name, index) => {
    const angle = (2 * Math.PI * index) / entities.length;
    return { id: name, position: { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius * 0.72 }, data: { label: name }, draggable: false };
  });
  const edges: Edge[] = [...pairs].map(([key, item]) => ({ id: key, source: item.subject, target: item.object, label: item.relation, markerEnd: { type: MarkerType.ArrowClosed }, type: 'straight' }));
  return { nodes, edges };
}

export function KnowledgeGraph({
  client,
  libraryId,
  zh,
  openDocument,
  renderReference,
}: {
  client: KnowledgeApiClient;
  libraryId: string;
  zh: boolean;
  openDocument(target: DocumentTarget): void;
  renderReference?(edge: KnowledgeGraphEdge): ReactNode;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const [modelSelection, setModelSelection] = useState({ client, id: '' });
  const model = modelSelection.client === client ? modelSelection.id : '';
  const load = useCallback(() => client.getGraph(libraryId, filter), [client, filter, libraryId]);
  const start = useCallback((id: string) => client.startGraphIndex(libraryId, id), [client, libraryId]);
  const { snapshot, busy, error, run, retry, readFailed } = useIndex<KnowledgeGraphStatus>(load, start, zh ? '无法读取知识图谱。' : 'Could not load knowledge graph.');
  const { models, loading: modelLoading, failed, isAvailable: isExtractionModelAvailable } = useTextModelCatalog(client.listModels);
  const modelReady = isExtractionModelAvailable(model);
  const relations = snapshot?.edges;
  const diagram = useMemo(() => projectGraph(relations ?? []), [relations]);
  return (
    <section className="knowledge-query knowledge-query--graph" aria-label={zh ? '知识图谱' : 'Knowledge graph'}>
      <form
        className="knowledge-query-row knowledge-graph-controls"
        onSubmit={(event) => {
          event.preventDefault();
          if (isExtractionModelAvailable(model) && !busy && snapshot?.total && snapshot.total !== snapshot.indexed) void run(model);
        }}
      >
        <div className="knowledge-model">
          <span>{zh ? '提取模型' : 'Extraction model'}</span>
          <SettingsModelSelect
            zh={zh}
            ariaLabel={zh ? '提取模型' : 'Extraction model'}
            placeholder={zh ? '选择模型' : 'Choose a model'}
            models={models}
            loading={modelLoading}
            value={model}
            disabled={busy || modelLoading || failed || !models.length}
            onChange={(id) => {
              if (!id || isExtractionModelAvailable(id)) setModelSelection({ client, id });
            }}
          />
        </div>
        <Button type="submit" variant="primary" busy={busy} disabled={!modelReady || !snapshot?.total || snapshot.total === snapshot.indexed}>
          {zh ? (snapshot?.indexed ? '继续提取关系' : '提取实体关系') : snapshot?.indexed ? 'Continue extraction' : 'Extract relationships'}
        </Button>
      </form>
      <p className="knowledge-hint" role="status">
        {modelLoading
          ? zh
            ? '正在读取可用提取模型…'
            : 'Loading available extraction models…'
          : failed || !models.length || (model && !modelReady)
            ? zh
              ? '提取模型当前不可用。请另选可用模型或检查文本模型配置。'
              : 'The extraction model is unavailable. Choose another model or check text model settings.'
            : zh
              ? '提取时，资料片段会发送给所选模型。每条关系都可以查看出处。'
              : 'Excerpts are sent to the selected model. Each relationship links to its source.'}
      </p>
      <IndexStatus zh={zh} progress={snapshot} busy={busy} error={error} />
      {readFailed ? (
        <Button size="compact" onClick={retry}>
          {zh ? '重试读取索引状态' : 'Retry reading index status'}
        </Button>
      ) : null}
      {snapshot?.indexed ? (
        <form
          className="knowledge-query-row"
          onSubmit={(event) => {
            event.preventDefault();
            setFilter(query.trim());
          }}
        >
          <input
            type="search"
            aria-label={zh ? '实体或关系' : 'Entity or relationship'}
            placeholder={zh ? '查找实体或关系' : 'Find an entity or relationship'}
            value={query}
            maxLength={100}
            onChange={(event) => setQuery(event.target.value)}
          />
          <Button type="submit">{zh ? '筛选图谱' : 'Filter graph'}</Button>
        </form>
      ) : null}
      {diagram.nodes.length ? (
        <div className="knowledge-graph-canvas">
          <ReactFlow
            key={filter}
            nodes={diagram.nodes}
            edges={diagram.edges}
            fitView
            minZoom={0.1}
            nodesConnectable={false}
            nodesDraggable={false}
            onNodeClick={(_event, node) => {
              setQuery(node.id);
              setFilter(node.id);
            }}
          >
            <Background />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>
      ) : null}
      {relations?.length ? (
        <ul className="knowledge-relations">
          {relations.map((edge, index) => (
            <li key={`${edge.documentId}:${edge.passage}:${index}`}>
              <strong>
                {edge.subject} → {edge.relation} → {edge.object}
              </strong>
              <p>{edge.evidence}</p>
              <Button size="compact" onClick={() => openDocument({ id: edge.documentId, libraryId: edge.libraryId, title: edge.title, excerpt: edge.evidence })}>
                {edge.title}
              </Button>
              {renderReference?.(edge)}
            </li>
          ))}
        </ul>
      ) : snapshot?.indexed ? (
        <p role="status">{zh ? '未找到匹配的实体关系。' : 'No matching relationships.'}</p>
      ) : null}
    </section>
  );
}
