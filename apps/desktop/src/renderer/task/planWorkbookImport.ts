import { taskScheduleDay } from '@astra/shared';

export interface PlanWorkbookCell {
  value: string | number | boolean | null;
  /** Excel 日期格式单元格的实际年、月、日，不使用显示文字猜日期。 */
  date?: string;
  formula?: true;
  invalid?: true;
}
export interface PlanWorkbookMerge {
  startRow: number;
  startColumn: number;
  endRow: number;
  endColumn: number;
}
export interface PlanWorkbookSheet {
  name: string;
  rows: PlanWorkbookCell[][];
  merges: PlanWorkbookMerge[];
}
export interface PlanWorkbook {
  sha256: string;
  sheets: PlanWorkbookSheet[];
}
export interface PlanWorkbookMapping {
  headerRow: number;
  titleColumn: number;
  roleColumn?: number;
  releaseColumn?: number;
  priorityColumn?: number;
  ownerColumn?: number;
  riskColumn?: number;
  groupColumn?: number;
  projectColumn?: number;
  /** 年份缺失的日期只有在显式指定年份后才允许转换。 */
  year?: number;
  dateColumns?: number[];
}
export interface PlanWorkbookGroup {
  title: string;
  group?: string;
  project?: string;
  release?: string;
  priority?: string;
  owner?: string;
  risk?: string;
  children: { role: string; assignments: { date: string; people: string[] }[] }[];
}
export interface PlanWorkbookIssue {
  /** 人可读的 Excel 行号（从 1 开始）。 */
  row: number;
  /** 人可读的 Excel 列号（从 1 开始）。 */
  column?: number;
  message: string;
}
export interface PlanWorkbookMappingResult {
  /** 已解析且用于实际日格映射的日期；列下标从零开始。 */
  resolvedDates: { column: number; date: string }[];
  groups: PlanWorkbookGroup[];
  warnings: PlanWorkbookIssue[];
  errors: PlanWorkbookIssue[];
}

const fileLimit = 8 * 1024 * 1024;
const importTimeout = 20_000;
/** 每次由用户选中的本地文件独立解析，可终止；不向任何网络接口传输工作簿。 */
export async function readPlanWorkbook(file: File): Promise<PlanWorkbook> {
  if (!/\.xlsx$/iu.test(file.name) || file.size <= 0 || file.size > fileLimit) throw new Error('请选择不超过 8 MiB 的 .xlsx 文件。');
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength !== file.size) throw new Error('读取的工作簿大小发生变化。');
  const worker = new Worker(new URL('./planWorkbookImport.worker.ts', import.meta.url), { type: 'module' });
  return new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      worker.terminate();
    };
    const timer = setTimeout(() => {
      finish();
      reject(new Error('工作簿解析超时，请减少工作表或行列后重试。'));
    }, importTimeout);
    worker.onmessage = (event: MessageEvent<{ workbook?: PlanWorkbook; error?: string }>) => {
      finish();
      const { workbook, error } = event.data;
      if (workbook) resolve(workbook);
      else
        reject(
          new Error(
            error === 'limit'
              ? '工作簿超过安全导入上限，请拆分后重试。'
              : error === 'unsupported'
                ? '工作簿包含外部链接、宏或嵌入对象，请另存为普通 .xlsx。'
                : error === 'no-visible-sheet'
                  ? '没有可读取的可见工作表。'
                  : error === 'covered'
                    ? '合并单元格覆盖了非空数据，请在 Excel 中取消该合并并核对内容后重试。'
                    : '工作簿格式无效、已加密或存在不受支持的结构。',
          ),
        );
    };
    worker.onerror = () => {
      finish();
      reject(new Error('工作簿无法安全解析，请另存为普通 .xlsx。'));
    };
    try {
      worker.postMessage(bytes, [bytes]);
    } catch {
      finish();
      reject(new Error('无法启动工作簿解析。'));
    }
  });
}

function dateString(year: number, month: number, day: number): string | null {
  const iso = [String(year).padStart(4, '0'), String(month).padStart(2, '0'), String(day).padStart(2, '0')].join('-');
  return taskScheduleDay(iso) === null ? null : iso;
}

/** 仅识别明确的日期或由用户提供年份的月日，不将无格式数字解释为 Excel 日期。 */
export function planWorkbookDate(cell: PlanWorkbookCell | undefined, year?: number): string | null {
  if (!cell || cell.formula || cell.invalid) return null;
  if (cell.date && taskScheduleDay(cell.date) !== null) return cell.date;
  if (typeof cell.value !== 'string') return null;
  const value = cell.value.trim();
  const fullyQualified = /^(\d{4})(?:[-/.年])(\d{1,2})(?:[-/.月])(\d{1,2})日?$/u.exec(value);
  if (fullyQualified) return dateString(Number(fullyQualified[1]), Number(fullyQualified[2]), Number(fullyQualified[3]));
  const monthDay = /^(\d{1,2})(?:[-/.月])(\d{1,2})日?$/u.exec(value);
  if (monthDay && Number.isInteger(year) && year! >= 1 && year! <= 9999) return dateString(year!, Number(monthDay[1]), Number(monthDay[2]));
  return null;
}
const textFor = (cell?: PlanWorkbookCell) => (cell?.formula || cell?.invalid || cell?.value == null ? '' : String(cell.value).trim());
const hasValue = (cell?: PlanWorkbookCell) => Boolean(cell?.formula || cell?.invalid || textFor(cell));

/** 合并范围用于确认父需求归属，而不是盲目向下填充所有空单元格。 */
export function mapPlanWorkbookSheet(sheet: PlanWorkbookSheet, mapping: PlanWorkbookMapping): PlanWorkbookMappingResult {
  const result: PlanWorkbookMappingResult = { resolvedDates: [], groups: [], warnings: [], errors: [] };
  const addIssue = (type: 'warnings' | 'errors', row: number, message: string, column?: number) => {
    const issues = result[type];
    if (issues.length < 300) issues.push({ row: row + 1, ...(column === undefined ? {} : { column: column + 1 }), message });
    else if (issues.length === 300) issues.push({ row: row + 1, message: '另有更多类似问题，请缩小导入范围。' });
  };
  const width = sheet.rows[mapping.headerRow]?.length ?? 0;
  const mapped = [mapping.titleColumn, mapping.roleColumn, mapping.releaseColumn, mapping.priorityColumn, mapping.ownerColumn, mapping.riskColumn, mapping.groupColumn, mapping.projectColumn].filter(
    (value): value is number => value !== undefined,
  );
  if (
    !Number.isInteger(mapping.headerRow) ||
    mapping.headerRow < 0 ||
    mapping.headerRow >= sheet.rows.length ||
    width === 0 ||
    !mapped.every((column) => Number.isInteger(column) && column >= 0 && column < width) ||
    new Set(mapped).size !== mapped.length ||
    (mapping.year !== undefined && (!Number.isInteger(mapping.year) || mapping.year < 1 || mapping.year > 9999))
  ) {
    addIssue('errors', Math.max(0, mapping.headerRow || 0), '表头、字段或年份映射无效。');
    return result;
  }
  const header = sheet.rows[mapping.headerRow]!;
  const mergeByColumn = new Map<number, Map<number, PlanWorkbookMerge>>();
  for (const merge of sheet.merges) {
    if (merge.startColumn !== merge.endColumn || !mapped.includes(merge.startColumn)) continue;
    const index = mergeByColumn.get(merge.startColumn) ?? new Map<number, PlanWorkbookMerge>();
    for (let row = merge.startRow; row <= merge.endRow; row++) index.set(row, merge);
    mergeByColumn.set(merge.startColumn, index);
  }
  const verticalAnchor = (row: number, column: number): number => {
    const merge = mergeByColumn.get(column)?.get(row);
    return merge && merge.startRow > mapping.headerRow ? merge.startRow : row;
  };
  const cellAt = (row: number, column: number, inherited = true) => sheet.rows[inherited ? verticalAnchor(row, column) : row]?.[column];
  const mappedCell = (row: number, column?: number): PlanWorkbookCell | undefined => {
    if (column === undefined) return undefined;
    const cell = cellAt(row, column);
    if (cell?.formula) addIssue('warnings', row, '公式及其缓存结果未导入。', column);
    if (cell?.invalid) addIssue('errors', row, '单元格包含无效值。', column);
    return cell;
  };
  // 允许上行明确的月份标题与下行日数配对。跨列合并只用于读取这个真实标题，
  // 不将「第 N 周」或任意数字猜成日期；年份缺失时仍要求用户确认。
  const headerDate = (column: number): { date: string | null; candidate: boolean } => {
    const cell = header[column];
    const direct = planWorkbookDate(cell, mapping.year);
    if (direct) return { date: direct, candidate: true };
    const value = textFor(cell);
    if (cell?.date || /^\d{1,4}[-/.年月]\d{1,2}(?:[-/.月]\d{1,2})?日?$/u.test(value)) return { date: null, candidate: true };
    if (mapping.headerRow <= 0 || !/^\d{1,2}日?$/u.test(value)) return { date: null, candidate: false };
    const monthRow = mapping.headerRow - 1;
    const monthMerge = sheet.merges.find((merge) => merge.startRow === monthRow && merge.endRow === monthRow && column >= merge.startColumn && column <= merge.endColumn);
    const month = textFor(sheet.rows[monthRow]?.[monthMerge?.startColumn ?? column]);
    const match = /^(?:(\d{4})年)?(\d{1,2})月$/u.exec(month);
    if (!match) return { date: null, candidate: false };
    const year = match[1] ? Number(match[1]) : mapping.year;
    return { date: year ? dateString(year, Number(match[2]), Number(value.replace(/日$/u, ''))) : null, candidate: true };
  };
  const dates = new Map<number, string>();
  const seenDates = new Set<string>();
  const requested = mapping.dateColumns ?? Array.from({ length: width }, (_, column) => column).filter((column) => !mapped.includes(column) && headerDate(column).candidate);
  if (new Set(requested).size !== requested.length) addIssue('errors', mapping.headerRow, '日期列不能重复映射。');
  for (const column of requested) {
    if (!Number.isInteger(column) || column < 0 || column >= width || mapped.includes(column)) {
      addIssue('errors', mapping.headerRow, '日期列与其他字段映射冲突。');
      continue;
    }
    const { date } = headerDate(column);
    if (!date || seenDates.has(date)) {
      addIssue('errors', mapping.headerRow, date ? '日期表头重复，无法确认人员排期归属。' : '日期表头无法确认，请使用明确日期或指定年份。', column);
      continue;
    }
    dates.set(column, date);
    result.resolvedDates.push({ column, date });
    seenDates.add(date);
  }
  if (!dates.size) addIssue('warnings', mapping.headerRow, '未映射有效日期列，本次不会导入人员排期。');
  const staffingMerged = new Map<number, Map<number, PlanWorkbookCell>>();
  for (const merge of sheet.merges) {
    if (merge.startRow <= mapping.headerRow || (merge.startRow === merge.endRow && merge.startColumn === merge.endColumn)) continue;
    if (![...dates.keys()].some((column) => column >= merge.startColumn && column <= merge.endColumn)) continue;
    const anchor = sheet.rows[merge.startRow]?.[merge.startColumn];
    if (!hasValue(anchor)) continue;
    const coveredColumns = Array.from({ length: merge.endColumn - merge.startColumn + 1 }, (_, index) => merge.startColumn + index);
    const first = dates.get(merge.startColumn);
    const firstDay = first ? taskScheduleDay(first) : null;
    const safe =
      merge.startRow === merge.endRow &&
      mapping.roleColumn !== undefined &&
      Boolean(textFor(cellAt(merge.startRow, mapping.roleColumn))) &&
      firstDay !== null &&
      anchor &&
      typeof anchor.value === 'string' &&
      Boolean(textFor(anchor)) &&
      coveredColumns.every((column, index) => {
        const date = dates.get(column);
        return Boolean(date && taskScheduleDay(date) === firstDay + index && (index === 0 || !hasValue(sheet.rows[merge.startRow]?.[column])));
      });
    if (!safe || !anchor) {
      addIssue('errors', merge.startRow, '人员排期中的合并单元格无法确认具体日期或岗位，请取消合并、明确填写后重试。', merge.startColumn);
      continue;
    }
    const expanded = staffingMerged.get(merge.startRow) ?? new Map<number, PlanWorkbookCell>();
    for (const column of coveredColumns) expanded.set(column, anchor);
    staffingMerged.set(merge.startRow, expanded);
    addIssue('warnings', merge.startRow, `同一岗位的横向合并排期按实际相邻日期展开为 ${coveredColumns.length} 天，请核对。`, merge.startColumn);
  }
  const groupsByAnchor = new Map<number, PlanWorkbookGroup>();
  const seenTitles = new Set<string>();
  const rowSignatures = new Set<string>();
  for (let row = mapping.headerRow + 1; row < sheet.rows.length; row++) {
    const cells = sheet.rows[row]!;
    if (!cells.some(hasValue)) continue;
    if (groupsByAnchor.size >= 500 && !groupsByAnchor.has(verticalAnchor(row, mapping.titleColumn))) {
      addIssue('errors', row, '每次最多导入 500 项需求，请拆分工作簿。');
      break;
    }
    const title = textFor(mappedCell(row, mapping.titleColumn));
    if (!title || title.length > 240) {
      addIssue('errors', row, '事项标题为空或超过 240 字；空白行不会自动继承上一个需求。', mapping.titleColumn);
      continue;
    }
    const anchor = verticalAnchor(row, mapping.titleColumn);
    let group = groupsByAnchor.get(anchor);
    const groupText = textFor(mappedCell(row, mapping.groupColumn));
    const project = textFor(mappedCell(row, mapping.projectColumn));
    const owner = textFor(mappedCell(row, mapping.ownerColumn));
    const risk = textFor(mappedCell(row, mapping.riskColumn));
    const priority = textFor(mappedCell(row, mapping.priorityColumn)).toLowerCase();
    const releaseCell = mappedCell(row, mapping.releaseColumn);
    const release = planWorkbookDate(releaseCell, mapping.year);
    if (hasValue(releaseCell) && !release && !releaseCell?.formula) addIssue('errors', row, '计划上线日期无效或缺少年份。', mapping.releaseColumn);
    if (priority && !/^p[0-4]$/u.test(priority)) addIssue('errors', row, '优先级应为 P0–P4，请在原表或映射中确认。', mapping.priorityColumn);
    if (owner.length > 120 || groupText.length > 120 || project.length > 120 || risk.length > 1000) addIssue('errors', row, '分组、项目、负责人或风险说明超出本地字段长度限制。');
    const metadata = { ...(groupText ? { group: groupText } : {}), ...(project ? { project } : {}), ...(owner ? { owner } : {}), ...(risk ? { risk } : {}), ...(priority ? { priority } : {}), ...(release ? { release } : {}) };
    if (!group) {
      const key = title.normalize('NFKC').toLowerCase();
      if (seenTitles.has(key)) addIssue('warnings', row, '存在同名需求；不会自动合并不同原始行。', mapping.titleColumn);
      seenTitles.add(key);
      group = { title, ...metadata, children: [] };
      groupsByAnchor.set(anchor, group);
      result.groups.push(group);
    } else
      for (const key of ['group', 'project', 'owner', 'risk', 'priority', 'release'] as const) {
        const next = metadata[key];
        if (next && group[key] && next !== group[key]) addIssue('errors', row, '同一合并需求下的公共字段互相冲突，请确认原表。');
        else if (next && !group[key]) group[key] = next;
      }
    const role = textFor(mappedCell(row, mapping.roleColumn));
    if (role.length > 120) addIssue('errors', row, '岗位名称超过 120 字。', mapping.roleColumn);
    const assignments: PlanWorkbookGroup['children'][number]['assignments'] = [];
    for (const [column, date] of dates) {
      const cell = staffingMerged.get(row)?.get(column) ?? cellAt(row, column, false);
      if (cell?.formula) {
        addIssue('warnings', row, '人员排期中的公式及缓存结果未导入。', column);
        continue;
      }
      if (cell?.invalid || (cell?.value != null && typeof cell.value !== 'string')) {
        addIssue('errors', row, '人员排期单元格必须为文本姓名，不能将数值或错误值当成人员。', column);
        continue;
      }
      const value = textFor(cell);
      if (!value) continue;
      const entries = value
        .split(/[、,，;；\n\r]+/u)
        .map((name) => name.trim())
        .filter(Boolean);
      const people = [...new Set(entries)];
      if (people.length !== entries.length) addIssue('warnings', row, '同日重复姓名已去重，请核对。', column);
      if (people.length > 40 || people.some((name) => name.length > 120)) {
        addIssue('errors', row, '该日人员数量或姓名长度超出限制。', column);
        continue;
      }
      assignments.push({ date, people });
    }
    if (role || assignments.length) {
      if (!role) addIssue('warnings', row, '未填写岗位，人员排期仍保留在预览中，请确认。', mapping.roleColumn);
      const signature = JSON.stringify([anchor, role, assignments]);
      if (rowSignatures.has(signature)) addIssue('warnings', row, '同一需求中发现重复岗位排期行；不会自动覆盖。');
      rowSignatures.add(signature);
      group.children.push({ role, assignments });
    }
  }
  return result;
}
