import { read, SSF, utils, type CellObject } from 'xlsx';
import { taskScheduleDay } from '@astra/shared';
import type { PlanWorkbook, PlanWorkbookCell, PlanWorkbookSheet } from './planWorkbookImport.js';
import { planWorkbookFileLimit, sanitizePlanWorkbookZip } from './planWorkbookZip.js';

const maxRows = 1000;
const maxColumns = 400;
const maxCells = 200_000;
const maxSheets = 16;
const maxText = 4 * 1024 * 1024;

export async function parsePlanWorkbook(bytes: ArrayBuffer): Promise<PlanWorkbook> {
  if (!bytes.byteLength || bytes.byteLength > planWorkbookFileLimit) throw new Error('limit');
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (part) => part.toString(16).padStart(2, '0')).join('');
  const sanitized = await sanitizePlanWorkbookZip(new Uint8Array(bytes));
  // 先让 SheetJS 读取真实工作簿目录（不解析任何工作表的单元格），再只解析可见工作表。
  const catalog = read(sanitized, { type: 'array', sheets: [] });
  if (!catalog.SheetNames.length || catalog.SheetNames.length > maxSheets) throw new Error('limit');
  const descriptors = catalog.Workbook?.Sheets;
  if (!descriptors || descriptors.length !== catalog.SheetNames.length || new Set(catalog.SheetNames).size !== catalog.SheetNames.length) throw new Error('invalid');
  const visible = catalog.SheetNames.filter((name, index) => {
    const descriptor = descriptors[index];
    if (descriptor?.name !== name || (descriptor.Hidden !== undefined && descriptor.Hidden !== 0 && descriptor.Hidden !== 1 && descriptor.Hidden !== 2)) throw new Error('invalid');
    return descriptor.Hidden === undefined || descriptor.Hidden === 0;
  });
  if (!visible.length) throw new Error('no-visible-sheet');
  const book = read(sanitized, { type: 'array', sheets: visible, dense: true, cellHTML: false, cellFormula: true, cellNF: true, cellDates: false, cellStyles: false, sheetRows: maxRows + 1 });
  let cells = 0,
    textSize = 0;
  const date1904 = book.Workbook?.WBProps?.date1904 === true;
  const sheets: PlanWorkbookSheet[] = visible.map((name) => {
    const sheet = Object.hasOwn(book.Sheets, name) ? book.Sheets[name] : undefined;
    if (!sheet) throw new Error('invalid');
    const result: PlanWorkbookSheet = { name, rows: [], merges: [] };
    const ref = sheet?.['!fullref'] ?? sheet?.['!ref'];
    if (!ref) return result;
    const range = utils.decode_range(ref);
    const rows = range.e.r + 1,
      columns = range.e.c + 1;
    if (!Number.isInteger(rows) || !Number.isInteger(columns) || rows < 1 || columns < 1 || rows > maxRows || columns > maxColumns || (cells += rows * columns) > maxCells) throw new Error('limit');
    const data = sheet['!data'] as CellObject[][] | undefined;
    result.rows = Array.from({ length: rows }, (_, row) =>
      Array.from({ length: columns }, (_, column): PlanWorkbookCell => {
        const cell = data?.[row]?.[column];
        if (!cell) return { value: null };
        if (cell.f !== undefined || cell.F !== undefined) return { value: null, formula: true };
        if (cell.t === 'e') return { value: null, invalid: true };
        if (typeof cell.v === 'number' && Number.isFinite(cell.v)) {
          if (cell.z && SSF.is_date(cell.z)) {
            const date = SSF.parse_date_code(cell.v, { date1904 });
            const iso = date ? [String(date.y).padStart(4, '0'), String(date.m).padStart(2, '0'), String(date.d).padStart(2, '0')].join('-') : '';
            return taskScheduleDay(iso) === null ? { value: cell.v, invalid: true } : { value: cell.v, date: iso };
          }
          return { value: cell.v };
        }
        if (typeof cell.v === 'boolean') return { value: cell.v };
        if (typeof cell.v === 'string') {
          textSize += cell.v.length;
          if (cell.v.length > 12000 || textSize > maxText) throw new Error('limit');
          return { value: cell.v };
        }
        return { value: null };
      }),
    );
    const merges = sheet['!merges'] ?? [];
    if (merges.length > maxCells) throw new Error('limit');
    const occupied = new Set<number>();
    for (const merge of merges) {
      if (![merge.s.r, merge.s.c, merge.e.r, merge.e.c].every(Number.isInteger) || merge.s.r < 0 || merge.s.c < 0 || merge.e.r < merge.s.r || merge.e.c < merge.s.c || merge.e.r >= rows || merge.e.c >= columns) throw new Error('invalid');
      for (let row = merge.s.r; row <= merge.e.r; row++)
        for (let column = merge.s.c; column <= merge.e.c; column++) {
          const key = row * columns + column;
          if (occupied.has(key)) throw new Error('invalid');
          occupied.add(key);
          if ((row !== merge.s.r || column !== merge.s.c) && (result.rows[row]?.[column]?.value != null || result.rows[row]?.[column]?.formula || result.rows[row]?.[column]?.invalid)) throw new Error('covered');
        }
      result.merges.push({ startRow: merge.s.r, startColumn: merge.s.c, endRow: merge.e.r, endColumn: merge.e.c });
    }
    return result;
  });
  return { sha256, sheets };
}

if (typeof globalThis.postMessage === 'function' && typeof document === 'undefined')
  globalThis.onmessage = async (event: MessageEvent<ArrayBuffer>) => {
    try {
      globalThis.postMessage({ workbook: await parsePlanWorkbook(event.data) });
    } catch (error) {
      const reason = error instanceof Error && ['limit', 'unsupported', 'covered', 'no-visible-sheet'].includes(error.message) ? error.message : 'invalid';
      globalThis.postMessage({ error: reason });
    }
  };
