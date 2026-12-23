import { Fragment, useEffect, useMemo, useState, type FormEvent } from 'react';
import { AstraSelect } from '../AstraSelect.js';
import { Button } from '../ui/Button.js';
import { copyText } from '../ui/clipboard.js';
import type { EvolutionApiClient } from '../features/evolution/evolutionApiClient.js';
import type { EvolutionEventKind, EvolutionEventListItem, EvolutionEventPage, EvolutionEventQuery, EvolutionEventSeverity, EvolutionEventSource } from '../features/evolution/evolutionContracts.js';

type Language = 'zh-CN' | 'en-US';
type Labels = Record<string, readonly [string, string]>;
export type EvolutionEventExplorerSeed = { kind: EvolutionEventKind | ''; range: '24h' | 'all' };
type TimeRange = '24h' | '7d' | '30d' | 'all' | 'custom';
const pageSize = 40;
const kinds = { error: ['错误', 'Error'], behavior: ['操作', 'Behavior'], performance: ['性能', 'Performance'] } as const;
const severityLabels = { info: ['信息', 'Info'], warning: ['警告', 'Warning'], error: ['错误', 'Error'], critical: ['严重', 'Critical'] } as const;
const sources = { renderer: ['桌面界面', 'Desktop UI'], server: ['本机服务', 'Local service'], unknown: ['未知来源', 'Unknown source'] } as const;
const eventNames: Labels = {
  'navigation.switch': ['切换功能页面', 'Navigate to workspace'],
  'settings.open': ['打开设置分类', 'Open settings section'],
  'skill.select': ['选择技能', 'Select skill'],
  'skill.install': ['安装技能', 'Install skill'],
  'skill.remove': ['移除技能', 'Remove skill'],
  'conversation.send': ['发送会话消息', 'Send conversation message'],
  'message_assistant.reply': ['消息助理回复', 'Message assistant reply'],
  'project.create': ['创建项目', 'Create project'],
  'ui.error': ['界面操作错误', 'UI operation error'],
  'server.http_error': ['本机服务请求错误', 'Local service request error'],
};
const categories: Labels = {
  navigation: ['导航', 'Navigation'],
  settings: ['设置', 'Settings'],
  skill: ['技能', 'Skill'],
  skills: ['技能', 'Skill'],
  conversation: ['会话', 'Conversation'],
  message_assistant: ['消息助理', 'Message assistant'],
  projects: ['项目', 'Projects'],
  ui: ['界面', 'UI'],
  network: ['网络', 'Network'],
  server: ['本机服务', 'Local service'],
};
const navigation: Labels = {
  projects: ['项目', 'Projects'],
  conversations: ['会话', 'Conversations'],
  plan: ['计划', 'Plan'],
  messages: ['消息', 'Messages'],
  schedule: ['日程', 'Schedule'],
  knowledge: ['知识库', 'Knowledge'],
  automations: ['自动化', 'Automations'],
  skills: ['扩展管理', 'Extensions'],
  'digital-collaboration': ['数字协作', 'Digital collaboration'],
  'digital-employees': ['数字员工', 'Digital employees'],
  'digital-teams': ['数字团队', 'Digital teams'],
  settings: ['设置', 'Settings'],
};
const settings: Labels = {
  general: ['通用', 'General'],
  projects: ['项目', 'Projects'],
  usage: ['用量', 'Usage'],
  memory: ['记忆', 'Memory'],
  agents: ['代理', 'Agents'],
  tasks: ['任务', 'Tasks'],
  runtime: ['运行时', 'Runtime'],
  network: ['网络', 'Network'],
  models: ['模型', 'Models'],
  browser: ['浏览器', 'Browser'],
  terminal: ['终端', 'Terminal'],
  im: ['即时消息', 'Messaging'],
  zentao: ['禅道', 'ZenTao'],
  commands: ['命令', 'Commands'],
  release: ['发布', 'Release'],
  evolution: ['自进化', 'Self-evolution'],
  data: ['数据', 'Data'],
};
const serviceAreas: Labels = {
  projects: ['项目', 'Projects'],
  tasks: ['任务', 'Tasks'],
  conversations: ['会话', 'Conversations'],
  runtime: ['运行时', 'Runtime'],
  models: ['模型', 'Models'],
  knowledge: ['知识库', 'Knowledge'],
  automations: ['自动化', 'Automations'],
  notifications: ['通知', 'Notifications'],
  'message-assistant': ['消息助理', 'Message assistant'],
  'personal-schedule': ['日程', 'Schedule'],
  settings: ['设置', 'Settings'],
  'command-runs': ['命令执行', 'Command runs'],
  plugins: ['插件', 'Extensions'],
  git: ['源码与 Git', 'Source and Git'],
  skills: ['技能', 'Skills'],
  memory: ['记忆', 'Memory'],
  browser: ['浏览器', 'Browser'],
  im: ['即时消息', 'Messaging'],
  'digital-employees': ['数字员工', 'Digital employees'],
  'digital-team-runs': ['数字团队执行', 'Digital team runs'],
  'digital-team-templates': ['数字团队模板', 'Digital team templates'],
  'model-connections': ['模型连接', 'Model connections'],
  'provider-runtimes': ['供应商运行时', 'Provider runtimes'],
  data: ['数据', 'Data'],
};
const outcomes: Labels = { success: ['成功', 'Success'], failed: ['失败', 'Failed'] };
const delivery: Labels = { queue: ['排队发送', 'Queue'], steer_now: ['引导当前会话', 'Steer current conversation'] };
const actions: Labels = { local: ['本机记录', 'Record locally'], learn: ['学习回复风格', 'Learn reply style'], send: ['发送回复', 'Send reply'] };
const stages: Labels = { prepare: ['准备与核验', 'Prepare and verify'], send: ['发送阶段', 'Send phase'] };
const methods: Labels = Object.fromEntries(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].map((method) => [method, [method, method]]));
function mapped(labels: Labels, value: unknown, language: Language): string | undefined {
  return typeof value === 'string' && Object.hasOwn(labels, value) ? labels[value][language === 'zh-CN' ? 0 : 1] : undefined;
}
function nameOf(event: EvolutionEventListItem, language: Language): string {
  return mapped(eventNames, event.name, language) ?? (language === 'zh-CN' ? '其他事件' : 'Other event');
}
function categoryOf(event: EvolutionEventListItem, language: Language): string {
  return mapped(categories, event.category, language) ?? (language === 'zh-CN' ? '其他分类' : 'Other category');
}
function kindOf(event: EvolutionEventListItem, language: Language): string {
  return mapped(kinds, event.kind, language) ?? (language === 'zh-CN' ? '其他' : 'Other');
}
function sourceOf(event: EvolutionEventListItem, language: Language): string {
  return mapped(sources, event.source, language) ?? (language === 'zh-CN' ? '未知来源' : 'Unknown source');
}
function severityOf(event: EvolutionEventListItem, language: Language): string {
  return mapped(severityLabels, event.severity, language) ?? (language === 'zh-CN' ? '未知' : 'Unknown');
}
function timeOf(value: string, language: Language): string {
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toLocaleString(language, { hour12: false }) : '—';
}
function visibleDetails(event: EvolutionEventListItem, language: Language): { label: string; value: string }[] {
  const detail = event.detail ?? {};
  const zh = language === 'zh-CN';
  const fields: { label: string; value: string }[] = [];
  function add(label: string, value: string | undefined) {
    if (value !== undefined) fields.push({ label, value });
  }
  add(zh ? '操作结果' : 'Outcome', mapped(outcomes, detail.outcome, language));
  if (typeof detail.durationMs === 'number' && Number.isSafeInteger(detail.durationMs) && detail.durationMs >= 0 && detail.durationMs <= 86_400_000) add(zh ? '耗时' : 'Duration', detail.durationMs.toLocaleString(language) + ' ms');
  if (typeof detail.statusCode === 'number' && Number.isInteger(detail.statusCode) && detail.statusCode >= 100 && detail.statusCode <= 599) add(zh ? 'HTTP 状态' : 'HTTP status', String(detail.statusCode));
  add(zh ? '功能域' : 'Service area', mapped(serviceAreas, detail.area, language));
  add(zh ? '请求方法' : 'Method', mapped(methods, detail.method, language));
  add(zh ? '目标页面' : 'Workspace', mapped(navigation, detail.target, language));
  add(zh ? '设置分类' : 'Settings section', mapped(settings, detail.category, language));
  add(zh ? '发送方式' : 'Delivery', mapped(delivery, detail.delivery, language));
  add(zh ? '操作' : 'Action', mapped(actions, detail.action, language));
  add(zh ? '操作阶段' : 'Stage', mapped(stages, detail.stage, language));
  return fields;
}
function options(labels: Labels, language: Language, allLabel: string) {
  return [{ value: '', label: allLabel }, ...Object.entries(labels).map(([value, entry]) => ({ value, label: entry[language === 'zh-CN' ? 0 : 1] }))];
}
type Filters = { kind: EvolutionEventKind | ''; range: TimeRange; source: EvolutionEventSource | ''; severity: EvolutionEventSeverity | ''; projectId: string; q: string; from: string; to: string; anchor: number };
function dateBounds(filters: Filters): Pick<EvolutionEventQuery, 'from' | 'to'> | null {
  if (filters.range === 'all') return {};
  if (filters.range === 'custom') {
    const from = Date.parse(filters.from);
    const to = Date.parse(filters.to);
    return Number.isFinite(from) && Number.isFinite(to) && from < to ? { from: new Date(from).toISOString(), to: new Date(to).toISOString() } : null;
  }
  const hours = filters.range === '24h' ? 24 : filters.range === '7d' ? 168 : 720;
  return { from: new Date(filters.anchor - hours * 3_600_000).toISOString(), to: new Date(filters.anchor).toISOString() };
}
type Loaded = { client: EvolutionApiClient; key: string; revision: number; page: EvolutionEventPage };
function validPage(value: EvolutionEventPage): boolean {
  return Boolean(
    value &&
    Array.isArray(value.items) &&
    Number.isSafeInteger(value.total) &&
    value.total >= 0 &&
    (value.nextCursor === null || (typeof value.nextCursor === 'string' && value.nextCursor.length > 0)) &&
    value.items.every(
      (item) =>
        item &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        item.id.length > 0 &&
        typeof item.occurredAt === 'string' &&
        typeof item.name === 'string' &&
        typeof item.category === 'string' &&
        typeof item.kind === 'string' &&
        typeof item.severity === 'string' &&
        typeof item.source === 'string' &&
        (item.projectId === null || typeof item.projectId === 'string') &&
        item.detail &&
        typeof item.detail === 'object' &&
        !Array.isArray(item.detail),
    ),
  );
}

export function EvolutionEventExplorer({ client, language, projects, seed, onBack }: { client: EvolutionApiClient; language: Language; projects: { id: string; name: string }[]; seed: EvolutionEventExplorerSeed; onBack(): void }) {
  const zh = language === 'zh-CN';
  const [filters, setFilters] = useState<Filters>({ kind: seed.kind, range: seed.range, source: '', severity: '', projectId: '', q: '', from: '', to: '', anchor: Date.now() });
  const [search, setSearch] = useState('');
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [pageIndex, setPageIndex] = useState(0);
  const [revision, setRevision] = useState(0);
  const [loaded, setLoaded] = useState<Loaded>();
  const [failed, setFailed] = useState<{ client: EvolutionApiClient; key: string; revision: number }>();
  const [selectedId, setSelectedId] = useState('');
  const [copyStatus, setCopyStatus] = useState<'copied' | 'failed' | ''>('');
  const bounds = useMemo(() => dateBounds(filters), [filters]);
  const query = useMemo<EvolutionEventQuery | null>(
    () =>
      bounds
        ? {
            ...bounds,
            kind: filters.kind || undefined,
            source: filters.source || undefined,
            severity: filters.severity || undefined,
            q: filters.q || undefined,
            projectId: filters.projectId || undefined,
            cursor: cursors[pageIndex] || undefined,
            limit: pageSize,
          }
        : null,
    [bounds, filters, cursors, pageIndex],
  );
  const key = JSON.stringify(query);
  const page = loaded?.client === client && loaded.key === key && loaded.revision === revision ? loaded.page : undefined;
  const readFailed = failed?.client === client && failed.key === key && failed.revision === revision;
  const loading = Boolean(query && !page && !readFailed);
  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    void client
      .loadEvents(query, controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) {
          if (!validPage(next)) throw new Error('Invalid event page');
          setLoaded({ client, key, revision, page: next });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed({ client, key, revision });
      });
    return () => controller.abort();
  }, [client, query, key, revision]);
  useEffect(() => {
    if (filters.projectId && filters.projectId !== '__none__' && !projects.some((project) => project.id === filters.projectId)) {
      changeFilters({ projectId: '' });
    }
  }, [filters.projectId, projects]);
  function changeFilters(patch: Partial<Filters>) {
    setFilters((previous) => ({ ...previous, ...patch }));
    setCursors([null]);
    setPageIndex(0);
    setRevision((value) => value + 1);
    setSelectedId('');
    setCopyStatus('');
  }
  function refresh() {
    // 滚动时段更新到当前时间；游标由服务端绑定事件位置，保留本页与已选事件。
    if (filters.range !== 'all' && filters.range !== 'custom') setFilters((previous) => ({ ...previous, anchor: Date.now() }));
    setCopyStatus('');
    setRevision((value) => value + 1);
  }
  function move(next: number) {
    if (next > pageIndex) {
      if (!page?.nextCursor) return;
      setCursors((previous) => [...previous.slice(0, pageIndex + 1), page.nextCursor]);
    }
    if (next < 0) return;
    setPageIndex(next);
    setRevision((value) => value + 1);
    setSelectedId('');
    setCopyStatus('');
  }
  function submitSearch(event: FormEvent) {
    event.preventDefault();
    const q = search.trim();
    const matchingName = Object.entries(eventNames).find(([, labels]) => labels.includes(q))?.[0];
    changeFilters({ q: matchingName ?? q });
  }
  function projectName(event: EvolutionEventListItem): string {
    return event.projectId ? (projects.find((project) => project.id === event.projectId)?.name ?? (zh ? '已关联项目' : 'Linked project')) : zh ? '未记录项目' : 'No project recorded';
  }
  async function copyPage() {
    if (!page?.items.length) return;
    const lines = page.items.map((event) =>
      [
        timeOf(event.occurredAt, language),
        kindOf(event, language),
        nameOf(event, language),
        categoryOf(event, language),
        sourceOf(event, language),
        severityOf(event, language),
        event.projectId ? (zh ? '已关联项目' : 'Linked project') : zh ? '未记录项目' : 'No project recorded',
        ...visibleDetails(event, language).map((field) => field.label + ': ' + field.value),
      ].join(' · '),
    );
    try {
      const confirmed = await copyText([zh ? '自进化事件脱敏摘要（仅当前页）' : 'Redacted evolution events (current page only)', ...lines].join('\n'));
      setCopyStatus(confirmed ? 'copied' : 'failed');
    } catch {
      setCopyStatus('failed');
    }
  }
  const selected = page?.items.find((item) => item.id === selectedId);
  const rangeOptions = [
    { value: '24h', label: zh ? '近 24 小时' : 'Last 24 hours' },
    { value: '7d', label: zh ? '近 7 天' : 'Last 7 days' },
    { value: '30d', label: zh ? '近 30 天' : 'Last 30 days' },
    { value: 'all', label: zh ? '全部保留记录' : 'All retained events' },
    { value: 'custom', label: zh ? '自定义时间' : 'Custom range' },
  ] as const;
  return (
    <section className="settings-product-pane evolution-pane evolution-event-explorer" aria-label={zh ? '事件明细' : 'Event details'}>
      <header className="evolution-pane-header">
        <div>
          <Button size="compact" variant="secondary" onClick={onBack}>
            {zh ? '‹ 返回自进化洞察' : '‹ Back to insights'}
          </Button>
          <h2 className="settings-page-title">{zh ? '事件明细' : 'Event details'}</h2>
          <p className="evolution-pane-description">
            {zh
              ? '查看本机已记录的错误、操作与性能事件，手工筛选并核对原因。不是每条事件都会生成优化提案；这里只展示脱敏结构化信息，不自动调用模型或创建任务。'
              : 'Inspect local error, behavior and performance events. Not every event becomes an optimization proposal. Only redacted structured information is shown; no model call or task is created automatically.'}
          </p>
        </div>
        <div className="evolution-pane-actions">
          <Button onClick={refresh} disabled={loading || !query}>
            {zh ? '刷新事件' : 'Refresh events'}
          </Button>
          <Button onClick={() => void copyPage()} disabled={!page?.items.length}>
            {zh ? '复制本页脱敏摘要' : 'Copy redacted page summary'}
          </Button>
        </div>
      </header>
      <div className="evolution-event-filters">
        <label>
          <span>{zh ? '事件类型' : 'Event type'}</span>
          <AstraSelect
            size="regular"
            ariaLabel={zh ? '事件类型' : 'Event type'}
            value={filters.kind}
            options={options(kinds, language, zh ? '全部类型' : 'All types')}
            onChange={(value) => changeFilters({ kind: value as Filters['kind'] })}
          />
        </label>
        <label>
          <span>{zh ? '时间范围' : 'Time range'}</span>
          <AstraSelect size="regular" ariaLabel={zh ? '时间范围' : 'Time range'} value={filters.range} options={rangeOptions} onChange={(value) => changeFilters({ range: value as TimeRange, anchor: Date.now() })} />
        </label>
        <label>
          <span>{zh ? '来源' : 'Source'}</span>
          <AstraSelect
            size="regular"
            ariaLabel={zh ? '来源' : 'Source'}
            value={filters.source}
            options={options(sources, language, zh ? '全部来源' : 'All sources')}
            onChange={(value) => changeFilters({ source: value as Filters['source'] })}
          />
        </label>
        <label>
          <span>{zh ? '严重程度' : 'Severity'}</span>
          <AstraSelect
            size="regular"
            ariaLabel={zh ? '严重程度' : 'Severity'}
            value={filters.severity}
            options={options(severityLabels, language, zh ? '全部级别' : 'All levels')}
            onChange={(value) => changeFilters({ severity: value as Filters['severity'] })}
          />
        </label>
        <label>
          <span>{zh ? '项目关联' : 'Project association'}</span>
          <AstraSelect
            size="regular"
            ariaLabel={zh ? '项目关联' : 'Project association'}
            value={filters.projectId}
            searchable
            options={[{ value: '', label: zh ? '全部项目关联' : 'All associations' }, { value: '__none__', label: zh ? '未记录项目' : 'No project recorded' }, ...projects.map((project) => ({ value: project.id, label: project.name }))]}
            onChange={(value) => changeFilters({ projectId: value })}
          />
        </label>
        {filters.range === 'custom' ? (
          <div className="evolution-event-dates">
            <label>
              <span>{zh ? '开始时间' : 'Start time'}</span>
              <input type="datetime-local" value={filters.from} onChange={(event) => changeFilters({ from: event.target.value })} />
            </label>
            <label>
              <span>{zh ? '结束时间' : 'End time'}</span>
              <input type="datetime-local" value={filters.to} onChange={(event) => changeFilters({ to: event.target.value })} />
            </label>
          </div>
        ) : null}
        <form className="evolution-event-search" onSubmit={submitSearch}>
          <input
            type="search"
            aria-label={zh ? '搜索脱敏事件' : 'Search redacted events'}
            value={search}
            maxLength={100}
            placeholder={zh ? '事件名或安全字段' : 'Event name or safe fields'}
            onChange={(event) => setSearch(event.target.value)}
          />
          <Button type="submit">{zh ? '搜索' : 'Search'}</Button>
          <Button
            type="button"
            onClick={() => {
              setSearch('');
              changeFilters({ kind: '', range: 'all', source: '', severity: '', projectId: '', q: '', from: '', to: '', anchor: Date.now() });
            }}
          >
            {zh ? '重置筛选' : 'Reset filters'}
          </Button>
        </form>
      </div>
      {bounds?.from && bounds.to ? (
        <small className="evolution-event-scope">
          {zh ? '时间范围' : 'Range'}：{timeOf(bounds.from, language)} → {timeOf(bounds.to, language)}
        </small>
      ) : null}
      {!query ? (
        <p className="evolution-empty" role="status">
          {zh ? '请选择有效的起止时间，结束时间必须晚于开始时间。' : 'Select a valid range with end after start.'}
        </p>
      ) : null}
      {loading ? <p role="status">{zh ? '正在读取事件…' : 'Loading events…'}</p> : null}
      {readFailed ? (
        <div className="evolution-error" role="alert">
          {zh ? '无法读取事件。请重试。' : 'Could not load events. Retry.'}{' '}
          <Button size="compact" onClick={refresh}>
            {zh ? '重试' : 'Retry'}
          </Button>
        </div>
      ) : null}
      {copyStatus ? (
        <p role="status" className={copyStatus === 'copied' ? 'evolution-status' : 'evolution-error'}>
          {copyStatus === 'copied' ? (zh ? '已复制当前页脱敏摘要（不含原始日志、项目名或正文）。' : 'Copied the redacted page summary (no raw logs, project names or message text).') : zh ? '复制失败，请重试。' : 'Copy failed. Try again.'}
        </p>
      ) : null}
      {page ? (
        <div className="evolution-event-results">
          <div className="evolution-section-heading">
            <strong>{zh ? '事件列表' : 'Events'}</strong>
            <small>{zh ? `共 ${page.total.toLocaleString(language)} 条匹配` : `${page.total.toLocaleString(language)} matches`}</small>
          </div>
          {!page.items.length ? (
            <p className="evolution-empty">
              {zh ? '没有符合筛选条件的事件。可扩大时间范围或清除筛选；历史中未记录的项目关联不会被推断。' : 'No matching events. Expand the time range or reset filters. Missing historical project associations are not inferred.'}
            </p>
          ) : (
            <div className="evolution-event-table-wrap">
              <table className="evolution-event-table">
                <thead>
                  <tr>
                    <th>{zh ? '时间' : 'Time'}</th>
                    <th>{zh ? '事件' : 'Event'}</th>
                    <th>{zh ? '级别 / 来源' : 'Severity / source'}</th>
                    <th>{zh ? '项目' : 'Project'}</th>
                  </tr>
                </thead>
                <tbody>
                  {page.items.map((event) => (
                    <Fragment key={event.id}>
                      <tr data-selected={selectedId === event.id || undefined}>
                        <td>{timeOf(event.occurredAt, language)}</td>
                        <td>
                          <button
                            type="button"
                            className="evolution-event-name"
                            aria-expanded={selectedId === event.id}
                            onClick={() => {
                              setSelectedId(selectedId === event.id ? '' : event.id);
                            }}
                          >
                            <strong>{nameOf(event, language)}</strong>
                            <small>
                              {kindOf(event, language)} · {categoryOf(event, language)}
                            </small>
                          </button>
                        </td>
                        <td>
                          <span className="evolution-event-severity" data-level={Object.hasOwn(severityLabels, event.severity) ? event.severity : 'unknown'}>
                            {severityOf(event, language)}
                          </span>
                          <small>{sourceOf(event, language)}</small>
                        </td>
                        <td>{projectName(event)}</td>
                      </tr>
                      {selected?.id === event.id ? (
                        <tr className="evolution-event-expanded-row">
                          <td colSpan={4}>
                            <section className="evolution-event-detail" aria-label={zh ? '所选事件详情' : 'Selected event detail'}>
                              <header className="evolution-section-heading">
                                <strong>{nameOf(selected, language)}</strong>
                                <Button size="compact" onClick={() => setSelectedId('')}>
                                  {zh ? '关闭详情' : 'Close detail'}
                                </Button>
                              </header>
                              <dl>
                                {[
                                  { label: zh ? '事件时间' : 'Timestamp', value: timeOf(selected.occurredAt, language) },
                                  { label: zh ? '事件类型' : 'Event type', value: kindOf(selected, language) },
                                  { label: zh ? '来源' : 'Source', value: sourceOf(selected, language) },
                                  { label: zh ? '严重程度' : 'Severity', value: severityOf(selected, language) },
                                  { label: zh ? '项目关联' : 'Project association', value: projectName(selected) },
                                  ...visibleDetails(selected, language),
                                ].map((field) => (
                                  <div key={field.label}>
                                    <dt>{field.label}</dt>
                                    <dd>{field.value}</dd>
                                  </div>
                                ))}
                              </dl>
                              <small>{zh ? '仅展示已记录且允许的安全字段。原始错误消息、会话正文和地址不展示。' : 'Only recorded, permitted safe fields are shown. Raw errors, message text and addresses are excluded.'}</small>
                            </section>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <footer className="evolution-event-paging">
            <small>{zh ? `第 ${pageIndex + 1} 页 · 本页 ${page.items.length} 条` : `Page ${pageIndex + 1} · ${page.items.length} events`}</small>
            <Button onClick={() => move(pageIndex - 1)} disabled={pageIndex === 0}>
              {zh ? '上一页' : 'Previous'}
            </Button>
            <Button onClick={() => move(pageIndex + 1)} disabled={!page.nextCursor}>
              {zh ? '下一页' : 'Next'}
            </Button>
          </footer>
        </div>
      ) : null}
    </section>
  );
}
