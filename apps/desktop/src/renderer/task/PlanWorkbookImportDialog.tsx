import { useId, useMemo, useRef, useState } from 'react';
import { Button } from '../ui/Button.js';
import { FormDialog } from '../ui/FormDialog.js';
import { PlanSelect } from './PlanOperationControls.js';
import { mapPlanWorkbookSheet, readPlanWorkbook, type PlanWorkbook, type PlanWorkbookGroup, type PlanWorkbookMapping, type PlanWorkbookSheet } from './planWorkbookImport.js';
import { normalizePlanStaffingPersonName, planStaffingLimits } from './planStaffingModel.js';
import './planStaffing.css';

export type WorkbookStaffingImport = { groups: PlanWorkbookGroup[]; projectId?: string; allowNewNames: boolean };
type OptionalColumn = 'groupColumn' | 'roleColumn' | 'ownerColumn' | 'priorityColumn' | 'releaseColumn' | 'riskColumn' | 'projectColumn';
const mappingFields: readonly [OptionalColumn, string, string, RegExp][] = [
  ['groupColumn', '组别', 'Group', /^(分组|组别|小组|group)$/iu],
  ['roleColumn', '岗位', 'Role', /^(岗位|角色|role)$/iu],
  ['ownerColumn', '产品负责人', 'Owner', /^(产品负责人|负责人|owner)$/iu],
  ['priorityColumn', '优先级', 'Priority', /^(优先级|priority)$/iu],
  ['releaseColumn', '计划上线日', 'Release date', /^(计划上线日(?:期)?|上线日期|发布日期|release date)$/iu],
  ['riskColumn', '风险说明', 'Risk', /^(延期风险(?:说明)?|风险(?:说明)?|risk)$/iu],
  ['projectColumn', '表格项目', 'Workbook project', /^(项目(?:名称)?|project)$/iu],
];
function excelColumn(index: number) {
  let label = '';
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) label = String.fromCharCode(65 + ((value - 1) % 26)) + label;
  return label;
}
function headerLabel(sheet: PlanWorkbookSheet, row: number, column: number) {
  const cell = sheet.rows[row]?.[column];
  return cell && !cell.formula && !cell.invalid ? String(cell.date || cell.value || '').trim() : '';
}
function defaultHeader(sheet: PlanWorkbookSheet) {
  const header = sheet.rows.slice(0, 30).findIndex((row) => row.some((cell) => !cell.formula && !cell.invalid && /^(事项|标题|需求(?:名称|标题)?|任务(?:名称)?|title|item|requirement)$/iu.test(String(cell.value ?? '').trim())));
  return Math.max(0, header);
}
function defaultMapping(sheet: PlanWorkbookSheet, header: number): PlanWorkbookMapping {
  const labels = (sheet.rows[header] ?? []).map((_, column) => headerLabel(sheet, header, column));
  const unique = (regex: RegExp) => {
    const matches = labels.flatMap((label, index) => (regex.test(label) ? [index] : []));
    return matches.length === 1 ? matches[0] : undefined;
  };
  return {
    headerRow: header,
    titleColumn: unique(/^(事项|标题|需求(?:名称|标题)?|任务(?:名称)?|title|item|requirement)$/iu) ?? -1,
    ...Object.fromEntries(
      mappingFields.flatMap(([id, , , aliases]) => {
        const column = unique(aliases);
        return column === undefined ? [] : [[id, column]];
      }),
    ),
  };
}

export function PlanWorkbookImportDialog({
  zh,
  projects,
  roster,
  defaultProject,
  onClose,
  onCommit,
}: {
  zh: boolean;
  projects: readonly { id: string; name: string }[];
  roster: readonly string[];
  defaultProject?: string;
  onClose(): void;
  onCommit(value: WorkbookStaffingImport): Promise<string | null>;
}) {
  const [workbook, setWorkbook] = useState<PlanWorkbook | null>(null);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [mapping, setMapping] = useState<PlanWorkbookMapping>({ headerRow: 0, titleColumn: -1 });
  const [fileName, setFileName] = useState('');
  const [projectId, setProjectId] = useState(defaultProject ?? '');
  const [readConfirmed, setReadConfirmed] = useState(false);
  const [allowNewNames, setAllowNewNames] = useState(false);
  const [excludedNames, setExcludedNames] = useState<string[]>([]);
  const [candidateSearch, setCandidateSearch] = useState('');
  const [candidateLimit, setCandidateLimit] = useState(60);
  const [operation, setOperation] = useState<'reading' | 'importing' | null>(null);
  const operationInFlight = useRef(false);
  // 旧渲染的确认处理器可能晚于重新选文件或调整映射；在事件发生时立即作废旧草稿版本。
  const draftGeneration = useRef(0);
  const [visibleGeneration, setVisibleGeneration] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const fileStatusId = useId();
  const [error, setError] = useState('');
  const busy = operation !== null;
  const t = (a: string, b: string) => (zh ? a : b);
  const sheet = workbook?.sheets[sheetIndex];
  const columns = useMemo(
    () =>
      (sheet?.rows[mapping.headerRow] ?? []).flatMap((_, index) => {
        const label = headerLabel(sheet!, mapping.headerRow, index);
        return label ? [{ index, label: `${excelColumn(index)} · ${label}` }] : [];
      }),
    [mapping.headerRow, sheet],
  );
  const preview = useMemo(() => (sheet && mapping.titleColumn >= 0 ? mapPlanWorkbookSheet(sheet, mapping, excludedNames) : null), [sheet, mapping, excludedNames]);
  const roles = preview?.groups.reduce((count, group) => count + group.children.length, 0) ?? 0;
  const assignments = preview?.groups.reduce((count, group) => count + group.children.reduce((sum, role) => sum + role.assignments.length, 0), 0) ?? 0;
  const importedNames = [...new Set(preview?.groups.flatMap((group) => group.children.flatMap((role) => role.assignments.flatMap((entry) => entry.people.map((name) => name.normalize('NFC'))))) ?? [])];
  const rosterNames = new Set(roster.map((name) => name.normalize('NFC')));
  const newNames = importedNames.filter((name) => !rosterNames.has(name));
  const candidates = (preview?.candidateNames ?? []).filter((name) => name.toLocaleLowerCase().includes(candidateSearch.trim().toLocaleLowerCase()));
  const rosterCapacityExceeded = rosterNames.size + newNames.length > planStaffingLimits.people;
  const mappingErrors = preview?.errors.length ?? 0;
  const pendingConfirmations = [
    ...(preview?.warnings.length && !readConfirmed ? [t(`核对 ${preview.warnings.length} 项提示`, `review ${preview.warnings.length} notes`)] : []),
    ...(newNames.length && !allowNewNames ? [t(`确认新增 ${newNames.length} 名本地人员`, `confirm ${newNames.length} new local people`)] : []),
  ];
  const blocked = !workbook
    ? error
      ? t('请重新选择可读取的 .xlsx 文件。', 'Choose a readable .xlsx file.')
      : t('先选择一个 .xlsx 文件。', 'Choose an .xlsx file first.')
    : !preview
      ? t('请选择需求标题列。', 'Choose the requirement title column.')
      : mappingErrors
        ? t(`请先修正 ${mappingErrors} 项映射问题。`, `Resolve ${mappingErrors} mapping issues first.`)
        : !preview.groups.length
          ? t('当前映射没有可导入的事项。', 'The current mapping has no importable items.')
          : rosterCapacityExceeded
            ? t(`本机名单最多 ${planStaffingLimits.people} 人，请排除不需要导入的名字。`, `The local roster supports ${planStaffingLimits.people} people; exclude unwanted names.`)
            : pendingConfirmations.length
              ? t(`还需${pendingConfirmations.join('、')}。`, `Before importing, ${pendingConfirmations.join(' and ')}.`)
              : null;
  const footerHint =
    operation === 'reading'
      ? t('正在读取工作簿，未写入计划。', 'Reading the workbook. Nothing has been saved.')
      : operation === 'importing'
        ? t('正在保存本批计划。', 'Saving this batch.')
        : blocked || (preview && t(`将导入 ${preview.groups.length} 项需求、${roles} 个岗位行。`, `Ready to import ${preview.groups.length} items and ${roles} role rows.`));
  const fileStatus =
    operation === 'reading'
      ? t(`正在读取：${fileName}`, `Reading: ${fileName}`)
      : workbook
        ? t(`已读取：${fileName}`, `Loaded: ${fileName}`)
        : fileName
          ? t(`读取失败：${fileName}`, `Could not read: ${fileName}`)
          : t('尚未选择文件', 'No file selected');

  function markDraftChanged() {
    draftGeneration.current += 1;
    setVisibleGeneration(draftGeneration.current);
  }
  function resetNameReview() {
    setExcludedNames([]);
    setCandidateSearch('');
    setCandidateLimit(60);
  }
  function excludeName(name: string, excluded: boolean) {
    if (operationInFlight.current) return;
    markDraftChanged();
    setExcludedNames((current) => (excluded ? [...new Set([...current, name])] : current.filter((candidate) => candidate !== name)));
    setReadConfirmed(false);
    setAllowNewNames(false);
    setError('');
  }
  function changeSheet(index: number) {
    const next = workbook?.sheets[index];
    if (!next) return;
    markDraftChanged();
    resetNameReview();
    setSheetIndex(index);
    setMapping(defaultMapping(next, defaultHeader(next)));
    setReadConfirmed(false);
    setAllowNewNames(false);
    setError('');
  }
  function patchMapping(changes: Partial<PlanWorkbookMapping>) {
    markDraftChanged();
    resetNameReview();
    setMapping((current) => ({ ...current, ...changes }));
    setReadConfirmed(false);
    setAllowNewNames(false);
    setError('');
  }
  async function load(file: File | undefined) {
    if (!file || operationInFlight.current) return;
    operationInFlight.current = true;
    markDraftChanged();
    setOperation('reading');
    setError('');
    resetNameReview();
    setWorkbook(null);
    setFileName(file.name);
    setReadConfirmed(false);
    setAllowNewNames(false);
    try {
      const next = await readPlanWorkbook(file);
      if (!next.sheets.length) throw new Error(t('没有可读取的可见工作表。', 'No readable visible worksheet.'));
      setWorkbook(next);
      setSheetIndex(0);
      setMapping(defaultMapping(next.sheets[0], defaultHeader(next.sheets[0])));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('读取 Excel 失败。', 'Could not read the workbook.'));
    } finally {
      operationInFlight.current = false;
      setOperation(null);
    }
  }
  async function submit() {
    if (blocked || !preview || operationInFlight.current || visibleGeneration !== draftGeneration.current) return;
    operationInFlight.current = true;
    setOperation('importing');
    setError('');
    try {
      const message = await onCommit({ groups: structuredClone(preview.groups), projectId: projectId || undefined, allowNewNames });
      if (message) setError(message);
      else {
        markDraftChanged();
        onClose();
      }
    } catch {
      setError(t('导入未保存，原计划未变更。', 'Import was not saved. Existing plans are unchanged.'));
    } finally {
      operationInFlight.current = false;
      setOperation(null);
    }
  }
  return (
    <FormDialog
      className="plan-staffing-dialog plan-workbook-dialog"
      title={t('导入 Excel 排期', 'Import Excel staffing')}
      description={t('选择本地 .xlsx，核对表头、合并分组及日期。文件不上传，不执行公式或打开外部链接。', 'Choose a local .xlsx and verify headers, merged groups, and dates. Files stay local; formulas and links are not executed.')}
      zh={zh}
      busy={busy}
      submitLabel={t('确认导入', 'Confirm import')}
      submitBusyLabel={operation === 'reading' ? t('读取中…', 'Reading…') : t('导入中…', 'Importing…')}
      submitDisabled={Boolean(blocked)}
      footerHint={
        <span className="plan-workbook-footer-status" role="status" aria-atomic="true" data-blocked={Boolean(blocked) || undefined}>
          {footerHint}
        </span>
      }
      onClose={onClose}
      onSubmit={async (event) => {
        event.preventDefault();
        await submit();
      }}
    >
      <div className="plan-staffing-settings-content">
        <section className="plan-workbook-file" aria-label={t('本地工作簿', 'Local workbook')}>
          <input
            ref={fileInput}
            hidden
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              // 隐藏原生文件框，使同名文件可重选；界面只显示解析后的实际状态。
              event.currentTarget.value = '';
              void load(file);
            }}
          />
          <div className="plan-workbook-file-row">
            <Button size="compact" disabled={busy} aria-describedby={fileStatusId} onClick={() => fileInput.current?.click()}>
              {fileName ? t('更换文件', 'Change file') : t('选择本地 Excel', 'Choose local Excel')}
            </Button>
            <span id={fileStatusId} role="status" aria-atomic="true" data-file-state={operation === 'reading' ? 'reading' : workbook ? 'ready' : fileName ? 'failed' : 'empty'}>
              {fileStatus}
            </span>
          </div>
          {error && !workbook ? (
            <p role="alert" className="plan-staffing-error">
              {error}
            </p>
          ) : null}
        </section>
        {sheet && workbook ? (
          <>
            <div className="plan-workbook-mapping">
              <label>
                {t('工作表', 'Worksheet')}
                <PlanSelect
                  zh={zh}
                  label={t('工作表', 'Worksheet')}
                  disabled={busy}
                  value={String(sheetIndex)}
                  onChange={(value) => changeSheet(Number(value))}
                  options={workbook.sheets.map((entry, index) => ({ value: String(index), label: entry.name }))}
                />
              </label>
              <label>
                {t('表头行（实际日列所在行）', 'Header row containing daily dates')}
                <input
                  type="number"
                  disabled={busy}
                  min={1}
                  max={sheet.rows.length}
                  value={mapping.headerRow + 1}
                  onChange={(event) => {
                    const header = Number(event.target.value) - 1;
                    if (Number.isInteger(header) && header >= 0 && header < sheet.rows.length) {
                      markDraftChanged();
                      resetNameReview();
                      setMapping({ ...defaultMapping(sheet, header), year: mapping.year });
                      setReadConfirmed(false);
                      setAllowNewNames(false);
                      setError('');
                    }
                  }}
                />
              </label>
              <label>
                {t('月日缺少年份时使用', 'Year for month/day-only headers')}
                <input type="number" disabled={busy} min={1} max={9999} value={mapping.year ?? ''} onChange={(event) => patchMapping({ year: event.target.value ? Number(event.target.value) : undefined })} />
              </label>
              <label>
                {t('关联代码项目（可选）', 'Link an Astra project (optional)')}
                <PlanSelect
                  zh={zh}
                  label={t('关联代码项目（可选）', 'Link an Astra project (optional)')}
                  disabled={busy}
                  value={projectId}
                  onChange={(value) => {
                    markDraftChanged();
                    setProjectId(value);
                  }}
                  options={[{ value: '', label: t('不关联', 'No link') }, ...projects.map((project) => ({ value: project.id, label: project.name }))]}
                />
              </label>
              <label>
                {t('需求 / 事项标题（必填）', 'Requirement / item title (required)')}
                <PlanSelect
                  zh={zh}
                  label={t('需求 / 事项标题（必填）', 'Requirement / item title (required)')}
                  disabled={busy}
                  value={String(mapping.titleColumn)}
                  onChange={(value) => patchMapping({ titleColumn: Number(value) })}
                  options={[{ value: '-1', label: t('请选择', 'Choose a column') }, ...columns.map((column) => ({ value: String(column.index), label: column.label }))]}
                />
              </label>
              {mappingFields.map(([key, label, labelEn]) => (
                <label key={key}>
                  {t(label, labelEn)}
                  <PlanSelect
                    zh={zh}
                    label={t(label, labelEn)}
                    disabled={busy}
                    value={mapping[key] === undefined ? '' : String(mapping[key])}
                    onChange={(value) => patchMapping({ [key]: value === '' ? undefined : Number(value) })}
                    options={[{ value: '', label: t('不导入', 'Do not import') }, ...columns.map((column) => ({ value: String(column.index), label: column.label }))]}
                  />
                </label>
              ))}
            </div>
            <small>
              {t(
                '表里的项目名仅作为文本字段；不会按名称猜测代码项目。人员仅从非空文本日格读取，颜色及公式不作为排期。',
                'Workbook project names are preserved as text, not matched to code projects. Only nonempty text date cells supply staffing, never color or formulas.',
              )}
            </small>
            <section className="plan-staffing-settings-block" aria-label={t('导入预览', 'Import preview')}>
              <strong>{t('导入预览', 'Import preview')}</strong>
              {preview ? (
                <>
                  <div role="status" className="plan-workbook-summary">
                    {t(`${preview.groups.length} 项需求 · ${roles} 个岗位行 · ${assignments} 个非空日格`, `${preview.groups.length} items · ${roles} role rows · ${assignments} assigned days`)}
                  </div>
                  <small className="plan-workbook-resolved-dates" data-date-count={preview.resolvedDates.length}>
                    {t('识别日期：', 'Date columns: ')}
                    {preview.resolvedDates
                      .slice(0, 9)
                      .map(({ date }) => date)
                      .join(zh ? '、' : ', ') || t('未识别', 'None')}
                    {preview.resolvedDates.length > 9 ? t(`等 ${preview.resolvedDates.length} 列`, ` (${preview.resolvedDates.length} columns total)`) : null}
                  </small>
                  {preview.candidateNames.length ? (
                    <section className="plan-workbook-candidates" aria-label={t('核对日格人员', 'Review daily staffing names')}>
                      <strong>{t('核对日格人员', 'Review daily staffing names')}</strong>
                      <small>
                        {t(
                          '每个非空日格文本都可能是人员。勾选即从本次导入排除。休假、状态等标记请手动核对；只影响本次导入，不删除本机人员或修改 Excel。',
                          'Every nonempty daily text value could be a person. Tick a name to exclude it. Review leave or status markers manually; this affects only this import, not the local roster or workbook.',
                        )}
                      </small>
                      <small role="status">
                        {t(
                          `保留 ${importedNames.length} 人 · 排除 ${preview.excludedNames.length} 个名字（${preview.excludedOccurrences} 次）`,
                          `${importedNames.length} retained · ${preview.excludedNames.length} excluded (${preview.excludedOccurrences} occurrences)`,
                        )}
                      </small>
                      <input
                        type="search"
                        aria-label={t('搜索日格人员', 'Search daily staffing names')}
                        placeholder={t('搜索名字或标记', 'Search names or markers')}
                        value={candidateSearch}
                        disabled={busy}
                        onChange={(event) => {
                          setCandidateSearch(event.target.value);
                          setCandidateLimit(60);
                        }}
                      />
                      <div className="plan-workbook-candidate-list">
                        {candidates.slice(0, candidateLimit).map((name) => (
                          <label className="plan-staffing-check" key={name}>
                            <input
                              type="checkbox"
                              checked={excludedNames.includes(name)}
                              disabled={busy}
                              onChange={(event) => excludeName(name, event.target.checked)}
                              aria-label={t(`本次排除 ${name}`, `Exclude ${name} from this import`)}
                            />
                            <span>{name}</span>
                            <small>
                              {rosterNames.has(name)
                                ? t('已在本机名单', 'In local roster')
                                : !normalizePlanStaffingPersonName(name)
                                  ? t('名字格式无效', 'Invalid name')
                                  : /^(休|休假|请假|待定|—|-)$/u.test(name)
                                    ? t('可能是状态文字，请核对', 'Possible status marker; review')
                                    : t('新名字', 'New name')}
                            </small>
                          </label>
                        ))}
                      </div>
                      {candidates.length > candidateLimit ? (
                        <Button size="compact" disabled={busy} onClick={() => setCandidateLimit((current) => current + 60)}>
                          {t('显示更多', 'Show more')}
                        </Button>
                      ) : null}
                    </section>
                  ) : null}
                  {preview.errors.length || preview.warnings.length ? (
                    <ul className="plan-workbook-issues">
                      {[...preview.errors.map((issue) => ({ ...issue, error: true })), ...preview.warnings.map((issue) => ({ ...issue, error: false }))].map((issue, index) => (
                        <li key={index} data-error={issue.error || undefined}>
                          {t(`第 ${issue.row} 行`, `Row ${issue.row}`)}
                          {issue.column ? ` · ${excelColumn(issue.column - 1)}` : ''}: {issue.message}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {preview.errors.length ? <small role="alert">{t(`有 ${preview.errors.length} 项映射问题，请修正后再导入。`, `${preview.errors.length} mapping issues must be resolved before importing.`)}</small> : null}
                  {preview.warnings.length ? (
                    <label className="plan-staffing-check">
                      <input
                        type="checkbox"
                        checked={readConfirmed}
                        onChange={(event) => {
                          markDraftChanged();
                          setReadConfirmed(event.target.checked);
                        }}
                      />
                      {t(`已核对 ${preview.warnings.length} 项提示，继续`, `I reviewed ${preview.warnings.length} warnings`)}
                    </label>
                  ) : null}
                  {newNames.length ? (
                    <label className="plan-staffing-check">
                      <input
                        type="checkbox"
                        checked={allowNewNames}
                        onChange={(event) => {
                          markDraftChanged();
                          setAllowNewNames(event.target.checked);
                        }}
                      />
                      {t(
                        `将 ${newNames.length} 个新名字加入本机名单：${newNames.slice(0, 8).join('、')}${newNames.length > 8 ? '…' : ''}`,
                        `Add ${newNames.length} names to the local roster: ${newNames.slice(0, 8).join(', ')}${newNames.length > 8 ? '…' : ''}`,
                      )}
                    </label>
                  ) : null}
                  <ul className="plan-workbook-preview">
                    {preview.groups.map((group, index) => (
                      <li key={`${index}:${group.title}`}>
                        <strong>{group.title}</strong>
                        <span>{[group.group, group.project, group.owner, group.risk].filter(Boolean).join(' · ')}</span>
                        <span>{group.children.map((role) => `${role.role || t('未命名岗位', 'Unnamed role')} (${role.assignments.length})`).join(' · ')}</span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <small>{t('请选择需求标题列以生成预览。', 'Choose the title column to generate the preview.')}</small>
              )}
            </section>
          </>
        ) : null}
        {error && workbook ? (
          <p role="alert" className="plan-staffing-error">
            {error}
          </p>
        ) : null}
      </div>
    </FormDialog>
  );
}
