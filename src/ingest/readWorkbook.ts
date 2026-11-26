import * as XLSX from 'xlsx';

/**
 * Слой чтения Excel. Единственное место проекта, которое знает про SheetJS.
 * Всё остальное (parseSklad, parseCatalog) работает с интерфейсом `SheetGrid` —
 * простой таблицей значений, — поэтому парсеры тестируются без файлов и без библиотеки.
 */

export type CellValue = string | number | boolean | null;

/** Диапазон ячеек, индексы с нуля, границы включительно. */
export interface CellRange {
  readonly r0: number;
  readonly c0: number;
  readonly r1: number;
  readonly c1: number;
}

export interface SheetGrid {
  readonly name: string;
  readonly rowCount: number;
  readonly colCount: number;
  readonly merges: readonly CellRange[];
  /** Значение ячейки С РАЗВЁРНУТЫМИ объединениями: внутри merge возвращается значение верхней левой ячейки. */
  get(row: number, col: number): CellValue;
  /** «Сырое» значение: внутри merge везде null, кроме верхней левой ячейки. */
  getRaw(row: number, col: number): CellValue;
  /** Объединение, в которое входит ячейка (если есть). */
  mergeAt(row: number, col: number): CellRange | undefined;
  /** Адрес ячейки в нотации A1 (`P4`) — для отчёта об ошибках. */
  a1(row: number, col: number): string;
}

export interface Workbook {
  readonly sheetNames: readonly string[];
  /** Поиск листа без учёта регистра и крайних пробелов. */
  sheet(name: string): SheetGrid | undefined;
}

/** Ошибка, после которой продолжать бессмысленно (файл нечитаем). «Грязные» данные — это issues, а не исключения. */
export class IngestError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'IngestError';
  }
}

// ───────────────────────── A1-нотация ─────────────────────────

export function columnName(col: number): string {
  let n = col + 1;
  let name = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

// ───────────────────────── Сетка ─────────────────────────

/**
 * Собирает `SheetGrid` из массива строк. Объединённые ячейки разворачиваются один раз при создании:
 * в Excel значение лежит только в верхней левой ячейке (например, буква полки «A» в A4:A35 и номер стеллажа в B2:E2),
 * а парсеру удобно, чтобы значение было «видно» из любой ячейки диапазона.
 */
export function createGrid(
  name: string,
  rows: readonly (readonly CellValue[])[],
  merges: readonly CellRange[] = [],
): SheetGrid {
  const rowCount = rows.length;
  const colCount = rows.reduce((max, r) => Math.max(max, r.length), 0);
  const raw = (r: number, c: number): CellValue => rows[r]?.[c] ?? null;

  const expanded = new Map<number, CellValue>();
  const mergeIndex = new Map<number, CellRange>();
  const key = (r: number, c: number) => r * 100_000 + c;

  for (const m of merges) {
    const anchor = raw(m.r0, m.c0);
    for (let r = m.r0; r <= m.r1; r++) {
      for (let c = m.c0; c <= m.c1; c++) {
        mergeIndex.set(key(r, c), m);
        expanded.set(key(r, c), anchor);
      }
    }
  }

  return {
    name,
    rowCount,
    colCount,
    merges,
    get: (r, c) => (expanded.has(key(r, c)) ? (expanded.get(key(r, c)) ?? null) : raw(r, c)),
    getRaw: raw,
    mergeAt: (r, c) => mergeIndex.get(key(r, c)),
    a1: (r, c) => `${columnName(c)}${r + 1}`,
  };
}

// ───────────────────────── Чтение книги ─────────────────────────

function cellToValue(cell: XLSX.CellObject | undefined): CellValue {
  if (!cell) return null;
  switch (cell.t) {
    case 'n':
      return typeof cell.v === 'number' ? cell.v : null;
    case 's': {
      const text = typeof cell.v === 'string' ? cell.v : '';
      return text === '' ? null : text;
    }
    case 'b':
      return typeof cell.v === 'boolean' ? cell.v : null;
    default:
      // 'e' (ошибка формулы), 'd' (дата), 'z' (заглушка) — в наших листах значимых данных не несут.
      return null;
  }
}

function sheetToGrid(name: string, ws: XLSX.WorkSheet): SheetGrid {
  const ref = ws['!ref'];
  if (!ref) return createGrid(name, []);

  // Берём строки/столбцы от A1 (а не от начала !ref): лист «Схема хранения» начинается с C3,
  // а индексы в нашем коде всегда абсолютные.
  const range = XLSX.utils.decode_range(ref);
  const rows: CellValue[][] = [];
  for (let r = 0; r <= range.e.r; r++) {
    const row: CellValue[] = [];
    for (let c = 0; c <= range.e.c; c++) {
      row.push(cellToValue(ws[XLSX.utils.encode_cell({ r, c })]));
    }
    rows.push(row);
  }

  const merges: CellRange[] = (ws['!merges'] ?? []).map((m) => ({
    r0: m.s.r,
    c0: m.s.c,
    r1: m.e.r,
    c1: m.e.c,
  }));
  return createGrid(name, rows, merges);
}

const normalizeSheetName = (name: string) => name.trim().toLowerCase();

/**
 * Читает .xlsx из памяти браузера (`await file.arrayBuffer()`) или Node (`fs.readFileSync`).
 * Формулы не вычисляются — берутся значения, которые Excel сохранил в файле при последнем сохранении.
 */
export function readWorkbook(data: ArrayBuffer | Uint8Array): Workbook {
  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(data, { type: 'array', cellDates: false, cellText: false, cellNF: false });
  } catch (cause) {
    throw new IngestError('Не удалось прочитать файл: это не .xlsx или он повреждён', { cause });
  }

  const grids = new Map<string, SheetGrid>();
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    if (ws) grids.set(normalizeSheetName(name), sheetToGrid(name, ws));
  }

  return {
    sheetNames: wb.SheetNames,
    sheet: (name) => grids.get(normalizeSheetName(name)),
  };
}
