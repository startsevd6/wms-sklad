import type { CatalogItem, CatalogSection, Issue } from '../domain/model';
import { makeIssue } from './issues';
import type { CellValue, SheetGrid } from './readWorkbook';
import { collapseWhitespace } from '../shared/lib/normalize';

/**
 * Структура листа «Номенклатура» (по файлу):
 *   строки 1–2: двухстрочный заголовок (A1:A2 «Наименование материалов», «Штих-код» [sic], «Количество в упаковке»,
 *               «Цена с 01.11.19», «Цена за единицу» = формула H/I);
 *   строка 3:   раздел «Офисная техника и мебель» (без штрихкода);
 *   дальше:     позиции; разделы «Инструменты…», «Материалы…» — строки без цены, часть из них объединена H:J;
 *   в конце:    «ИТОГО».
 * Особенности: штрихкоды (6 цифр, с ведущими нулями, ТЕКСТОМ) напечатаны заранее на 400 строк, названия есть только у ~130;
 * в строках 75–96 остались цены без названий (след переноса данных).
 */

const HEADER_SCAN_ROWS = 10;
const RE_NAME = /^наименование/i;
const RE_BARCODE = /^ш[а-яё]{1,3}х\W?код/i; // «Штрих-код» и опечатка «Штих-код»
const RE_PACK = /^количество в упаковке/i;
const RE_PRICE = /^цена\s*с\b/i;
const RE_UNIT_PRICE = /^цена за единицу/i;
const RE_SECTION = /^(инструменты|материалы|офисная техника)/i;
const RE_TOTAL = /^итого/i;
const RE_BARCODE_OK = /^\d{6}$/;

export interface ParseCatalogResult {
  readonly items: CatalogItem[];
  readonly sections: CatalogSection[];
  /** Заранее напечатанные штрихкоды без названия и цены (резерв под будущие позиции). */
  readonly reservedBarcodes: number;
  readonly issues: Issue[];
}

const text = (value: CellValue): string | null => {
  if (value === null) return null;
  const s = collapseWhitespace(String(value));
  return s === '' ? null : s;
};

const num = (value: CellValue): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

interface Columns {
  readonly headerRow: number;
  readonly name: number;
  readonly barcode: number;
  readonly pack: number | null;
  readonly price: number | null;
  readonly unitPrice: number | null;
}

function findColumns(grid: SheetGrid): Columns | null {
  const scan = Math.min(grid.rowCount, HEADER_SCAN_ROWS);
  for (let r = 0; r < scan; r++) {
    let name = -1;
    let barcode = -1;
    let pack = -1;
    let price = -1;
    let unitPrice = -1;
    for (let c = 0; c < grid.colCount; c++) {
      const t = text(grid.get(r, c)) ?? '';
      if (name < 0 && RE_NAME.test(t)) name = c;
      else if (barcode < 0 && RE_BARCODE.test(t)) barcode = c;
      else if (pack < 0 && RE_PACK.test(t)) pack = c; // первая из двух одноимённых колонок (F)
      else if (price < 0 && RE_PRICE.test(t)) price = c;
      else if (unitPrice < 0 && RE_UNIT_PRICE.test(t)) unitPrice = c;
    }
    if (name >= 0 && barcode >= 0) {
      return {
        headerRow: r,
        name,
        barcode,
        pack: pack >= 0 ? pack : null,
        price: price >= 0 ? price : null,
        unitPrice: unitPrice >= 0 ? unitPrice : null,
      };
    }
  }
  return null;
}

export function parseCatalog(grid: SheetGrid): ParseCatalogResult {
  const sheet = grid.name;
  const issues: Issue[] = [];
  const items: CatalogItem[] = [];
  const sections: CatalogSection[] = [];
  let reservedBarcodes = 0;

  const cols = findColumns(grid);
  if (!cols) {
    issues.push(makeIssue('HEADER_NOT_FOUND', 'error', `На листе «${sheet}» не найден заголовок «Наименование материалов | Штрих-код»`, { sheet }));
    return { items, sections, reservedBarcodes, issues };
  }

  // Заголовок двухстрочный (A1:A2) — данные начинаются после нижней границы объединения.
  const headerMerge = grid.mergeAt(cols.headerRow, cols.name);
  const firstDataRow = (headerMerge?.r1 ?? cols.headerRow) + 1;

  const seenBarcodes = new Map<string, string>();
  let currentSection: string | null = null;

  for (let r = firstDataRow; r < grid.rowCount; r++) {
    const name = text(grid.get(r, cols.name));
    const barcodeRaw = grid.get(r, cols.barcode);
    const pack = cols.pack === null ? null : num(grid.get(r, cols.pack));
    const price = cols.price === null ? null : num(grid.get(r, cols.price));
    const unitPrice = cols.unitPrice === null ? null : num(grid.get(r, cols.unitPrice));
    const cell = grid.a1(r, cols.name);
    const hasBarcode = text(barcodeRaw) !== null || typeof barcodeRaw === 'number';

    if (name && RE_TOTAL.test(name)) break;

    if (!name) {
      if (price !== null || pack !== null) {
        issues.push(
          makeIssue('CATALOG_ROW_NO_NAME', 'warning', `Строка ${r + 1}: есть цена${price !== null ? ` ${price}` : ''}, но нет названия — позиция пропущена`, {
            sheet,
            cell: grid.a1(r, cols.price ?? cols.name),
          }),
        );
      } else if (hasBarcode) {
        reservedBarcodes++;
      }
      continue;
    }

    // Штрихкод: строка из 6 цифр. Если Excel превратил его в число — теряются ведущие нули, дополняем и предупреждаем.
    let barcode: string | null = null;
    if (typeof barcodeRaw === 'number') {
      barcode = String(Math.trunc(barcodeRaw)).padStart(6, '0');
      issues.push(makeIssue('CATALOG_BARCODE_INVALID', 'warning', `Строка ${r + 1}: штрихкод хранится числом, ведущие нули восстановлены (${barcode})`, { sheet, cell: grid.a1(r, cols.barcode) }));
    } else {
      const t = text(barcodeRaw);
      if (t === null) {
        // допустимо только для строки-раздела
      } else if (RE_BARCODE_OK.test(t)) {
        barcode = t;
      } else {
        barcode = t;
        issues.push(makeIssue('CATALOG_BARCODE_INVALID', 'warning', `Строка ${r + 1}: штрихкод «${t}» не из 6 цифр`, { sheet, cell: grid.a1(r, cols.barcode) }));
      }
    }

    // Раздел: нет количества/цен и (объединено H:J, либо название похоже на раздел, либо нет штрихкода).
    const priceMerge = cols.price === null ? undefined : grid.mergeAt(r, cols.price);
    const mergedAcross = priceMerge !== undefined && priceMerge.c1 > priceMerge.c0;
    const noNumbers = pack === null && price === null && unitPrice === null;
    if (noNumbers && (mergedAcross || RE_SECTION.test(name) || barcode === null)) {
      currentSection = name;
      sections.push({ id: `sec:r${r + 1}`, name, barcode, row: r + 1 });
      continue;
    }

    let duplicateBarcode = false;
    if (barcode === null) {
      issues.push(makeIssue('CATALOG_BARCODE_INVALID', 'warning', `Строка ${r + 1}: у позиции «${name}» нет штрихкода`, { sheet, cell: grid.a1(r, cols.barcode) }));
    } else {
      const first = seenBarcodes.get(barcode);
      if (first) {
        duplicateBarcode = true;
        issues.push(
          makeIssue('CATALOG_BARCODE_DUPLICATE', 'error', `Штрихкод ${barcode} повторяется (${first} и ${grid.a1(r, cols.barcode)})`, { sheet, cell: grid.a1(r, cols.barcode) }),
        );
      } else {
        seenBarcodes.set(barcode, grid.a1(r, cols.barcode));
      }
    }

    items.push({
      id: barcode && !duplicateBarcode ? `cat:${barcode}` : `cat:r${r + 1}`,
      barcode,
      name,
      section: currentSection,
      packSize: pack,
      price,
      unitPrice: unitPrice ?? (price !== null && pack !== null && pack > 0 ? price / pack : null),
      source: { sheet, cell, row: r + 1 },
    });
  }

  return { items, sections, reservedBarcodes, issues };
}
