import { DEFAULT_LIMITS, compareAddresses, formatAddress, normalizeShelf } from '../domain/address';
import { SHELF_LETTERS, type AddressLimits, type Issue, type IssueCode, type IssueSeverity, type Quantity, type StockEntry } from '../domain/model';
import { makeIssue } from './issues';
import type { CellValue, SheetGrid } from './readWorkbook';
import { collapseWhitespace } from '../shared/lib/normalize';

/**
 * Структура листа «Sklad» (проверено по файлу Sklad_RTK54.00.004):
 *
 *   строка 2:  «Полка» | 1 (B2:E2, объединено) | 2 (F2:I2) | … | 14 (BB2:BE2)   ← номера стеллажей
 *   строка 3:  «Полка» | Коробка | № | Наименование | Кол | Коробка | № | …      ← заголовок, блок из 4 столбцов на стеллаж
 *   строки 4–35:   A (A4:A35, объединено) — полка A, позиции № 1…32
 *   строки 36–67:  B (A36:A67) … и так до M (строки 388–419)
 *
 * Важно: «Коробка» — это ТЕКСТОВАЯ тара («Мешок»), а не номер; номер позиции 1–32 лежит в столбце «№».
 */

const HEADER_SCAN_ROWS = 15;

const RE_BOX = /^коробк/i;
const RE_NUM = /^(№|no\.?|n°)$/i;
const RE_NAME = /^наименован/i;
const RE_QTY = /^кол/i;
const RE_SHELF = /^полк/i;

interface Block {
  readonly box: number;
  readonly num: number;
  readonly name: number;
  readonly qty: number;
}

export interface ParseSkladOptions {
  readonly limits?: AddressLimits;
}

export interface ParseSkladResult {
  readonly entries: StockEntry[];
  readonly issues: Issue[];
}

// ───────────────────────── Разбор значений ─────────────────────────

const text = (value: CellValue): string | null => {
  if (value === null) return null;
  const s = collapseWhitespace(String(value));
  return s === '' ? null : s;
};

const toInt = (value: CellValue): number | null => {
  if (typeof value === 'number') return Number.isInteger(value) ? value : null;
  if (typeof value === 'string' && /^\s*\d+\s*$/.test(value)) return Number(value);
  return null;
};

const UNIT_ALIASES: Readonly<Record<string, string>> = {
  шт: 'шт',
  штук: 'шт',
  штуки: 'шт',
  штука: 'шт',
  м: 'м',
  метр: 'м',
  метра: 'м',
  метров: 'м',
  уп: 'уп',
  упак: 'уп',
  упаковка: 'уп',
  упаковки: 'уп',
  кг: 'кг',
  компл: 'компл',
  комплект: 'компл',
  комплекта: 'компл',
  рул: 'рул',
  рулон: 'рул',
  бух: 'бух',
  бухта: 'бух',
};

export interface QuantityProblem {
  readonly code: IssueCode;
  readonly severity: IssueSeverity;
  readonly message: string;
}

export interface QuantityParse {
  /** null — ячейка пуста либо текст не удалось разобрать (тогда в `problems` есть QTY_UNPARSEABLE). */
  readonly quantity: Quantity | null;
  readonly problems: readonly QuantityProblem[];
}

const RE_QTY_VALUE = /^(\d+(?:\.\d+)?)(?:-(\d+(?:\.\d+)?))?([a-zа-яё.]*)$/;

/**
 * Разбирает количество из ячейки.
 *   `160шт`   → min=max=160, unit «шт»
 *   `5-6шт`   → min=5, max=6
 *   `1 000 шт`, `65 шт.`, `5–6шт` (длинное тире), `2,5м` → тоже поддерживаются
 *   `65` (число без единицы) → 65 «шт» + предупреждение QTY_NO_UNIT
 */
export function parseQuantity(value: CellValue): QuantityParse {
  if (value === null) return { quantity: null, problems: [] };

  const problems: QuantityProblem[] = [];
  const raw = String(value);

  if (typeof value === 'boolean') {
    return {
      quantity: null,
      problems: [{ code: 'QTY_UNPARSEABLE', severity: 'error', message: `Количество «${raw}» не является числом` }],
    };
  }

  let min: number;
  let max: number;
  let unit: string;

  if (typeof value === 'number') {
    min = max = value;
    unit = 'шт';
    problems.push({ code: 'QTY_NO_UNIT', severity: 'warning', message: `У количества ${raw} не указана единица — принято «шт»` });
  } else {
    const compact = value
      .toLowerCase()
      .replace(/[\s\u00a0]+/g, '')
      .replace(/[–—−]/g, '-')
      .replace(/,/g, '.')
      .replace(/^[~≈]/, '');
    const m = RE_QTY_VALUE.exec(compact);
    if (!m) {
      return {
        quantity: null,
        problems: [
          { code: 'QTY_UNPARSEABLE', severity: 'error', message: `Не удалось разобрать количество «${raw.trim()}» (ожидается вид 160шт или 5-6шт)` },
        ],
      };
    }
    min = Number(m[1]);
    max = m[2] === undefined ? min : Number(m[2]);
    const rawUnit = (m[3] ?? '').replace(/\.+$/, '');
    if (rawUnit === '') {
      unit = 'шт';
      problems.push({ code: 'QTY_NO_UNIT', severity: 'warning', message: `У количества «${raw.trim()}» не указана единица — принято «шт»` });
    } else {
      unit = UNIT_ALIASES[rawUnit] ?? rawUnit;
    }
  }

  if (min > max) {
    [min, max] = [max, min];
    problems.push({ code: 'QTY_RANGE', severity: 'warning', message: `В диапазоне «${raw.trim()}» границы перепутаны — исправлено автоматически` });
  }
  if (max <= 0) {
    problems.push({ code: 'QTY_NONPOSITIVE', severity: 'warning', message: `Количество «${raw.trim()}» не положительное` });
  }

  return { quantity: { min, max, unit, raw: raw.trim() }, problems };
}

// ───────────────────────── Поиск структуры ─────────────────────────

interface Header {
  readonly row: number;
  readonly shelfCol: number;
  readonly blocks: Block[];
}

function findHeader(grid: SheetGrid): Header | null {
  const scan = Math.min(grid.rowCount, HEADER_SCAN_ROWS);
  for (let r = 0; r < scan; r++) {
    const blocks: Block[] = [];
    for (let c = 0; c + 3 < grid.colCount; c++) {
      const [a, b, d, e] = [0, 1, 2, 3].map((k) => text(grid.get(r, c + k)) ?? '');
      if (RE_BOX.test(a ?? '') && RE_NUM.test(b ?? '') && RE_NAME.test(d ?? '') && RE_QTY.test(e ?? '')) {
        blocks.push({ box: c, num: c + 1, name: c + 2, qty: c + 3 });
        c += 3;
      }
    }
    const first = blocks[0];
    if (!first) continue;
    let shelfCol = -1;
    for (let c = 0; c < first.box; c++) {
      if (RE_SHELF.test(text(grid.get(r, c)) ?? '')) shelfCol = c;
    }
    if (shelfCol >= 0) return { row: r, shelfCol, blocks };
  }
  return null;
}

// ───────────────────────── Основной разбор ─────────────────────────

export function parseSklad(grid: SheetGrid, options: ParseSkladOptions = {}): ParseSkladResult {
  const limits = options.limits ?? DEFAULT_LIMITS;
  const sheet = grid.name;
  const issues: Issue[] = [];
  const entries: StockEntry[] = [];

  const header = findHeader(grid);
  if (!header) {
    issues.push(
      makeIssue('HEADER_NOT_FOUND', 'error', `На листе «${sheet}» не найден заголовок «Полка | Коробка | № | Наименование | Кол»`, { sheet }),
    );
    return { entries, issues };
  }

  // 1. Номера стеллажей над блоками (значение «растекается» по объединению B2:E2 и т.п.).
  const racks = new Map<Block, number>();
  const seenRacks = new Map<number, string>();
  for (const block of header.blocks) {
    const cell = header.row > 0 ? grid.a1(header.row - 1, block.box) : grid.a1(0, block.box);
    const rack = header.row > 0 ? toInt(grid.get(header.row - 1, block.box)) : null;
    if (rack === null || rack < 1 || rack > limits.racks) {
      issues.push(
        makeIssue('RACK_HEADER_INVALID', 'error', `Над блоком столбцов ${grid.a1(header.row, block.box)} нет корректного номера стеллажа (1–${limits.racks})`, {
          sheet,
          cell,
        }),
      );
      continue;
    }
    const duplicate = seenRacks.get(rack);
    if (duplicate) {
      issues.push(
        makeIssue('RACK_HEADER_DUPLICATE', 'error', `Стеллаж ${rack} заявлен дважды (${duplicate} и ${cell}); второй блок пропущен`, { sheet, cell }),
      );
      continue;
    }
    seenRacks.set(rack, cell);
    racks.set(block, rack);
  }

  // 2. Построчный обход: на каждой строке — по одной позиции для каждого стеллажа.
  const seenAddresses = new Map<string, string>();
  for (let r = header.row + 1; r < grid.rowCount; r++) {
    const shelfRaw = grid.get(r, header.shelfCol);
    const shelf = normalizeShelf(shelfRaw, limits);
    const shelfMerge = grid.mergeAt(r, header.shelfCol);

    for (const [block, rack] of racks) {
      const nameValue = grid.get(r, block.name);
      const qtyValue = grid.get(r, block.qty);
      const container = text(grid.get(r, block.box));
      const hasName = text(nameValue) !== null;
      const hasQty = text(qtyValue) !== null;

      if (!hasName && !hasQty) {
        if (container !== null) {
          issues.push(
            makeIssue('ROW_INCOMPLETE', 'warning', `Указана тара «${container}», но нет ни названия, ни количества`, { sheet, cell: grid.a1(r, block.box) }),
          );
        }
        continue;
      }

      // Адрес: полка + позиция.
      if (shelf === null) {
        issues.push(
          makeIssue('SHELF_INVALID', 'error', `Строка ${r + 1}: не удалось определить полку (значение «${String(shelfRaw ?? '')}», ожидается A–${SHELF_LETTERS[limits.shelves - 1] ?? '?'})`, {
            sheet,
            cell: grid.a1(r, header.shelfCol),
            idSuffix: String(rack),
          }),
        );
        continue;
      }
      const printed = toInt(grid.get(r, block.num));
      const ordinal = shelfMerge ? r - shelfMerge.r0 + 1 : null;
      const position = printed ?? ordinal;
      if (position === null || position < 1 || position > limits.positions) {
        issues.push(
          makeIssue('POSITION_INVALID', 'error', `Строка ${r + 1}: позиция «${String(grid.get(r, block.num) ?? '')}» вне диапазона 1–${limits.positions}`, {
            sheet,
            cell: grid.a1(r, block.num),
          }),
        );
        continue;
      }
      const address = formatAddress({ rack, shelf, position });
      if (printed === null) {
        issues.push(
          makeIssue('POSITION_INFERRED', 'warning', `${address}: номер позиции не указан, определён по порядку строки`, { sheet, cell: grid.a1(r, block.num), address }),
        );
      } else if (ordinal !== null && printed !== ordinal) {
        issues.push(
          makeIssue('POSITION_MISMATCH', 'warning', `${address}: номер позиции в файле (${printed}) не совпадает с порядком строки на полке (${ordinal})`, {
            sheet,
            cell: grid.a1(r, block.num),
            address,
          }),
        );
      }

      const previous = seenAddresses.get(address);
      if (previous) {
        issues.push(
          makeIssue('ADDRESS_DUPLICATE', 'error', `Адрес ${address} встречается дважды (${previous} и ${grid.a1(r, block.name)}); вторая запись пропущена`, {
            sheet,
            cell: grid.a1(r, block.name),
            address,
          }),
        );
        continue;
      }
      seenAddresses.set(address, grid.a1(r, block.name));

      // Название и количество.
      const cell = grid.a1(r, block.name);
      if (!hasName) {
        issues.push(makeIssue('ROW_INCOMPLETE', 'warning', `${address}: указано количество «${String(qtyValue)}», но нет названия — запись пропущена`, { sheet, cell, address }));
        continue;
      }
      const rawName = String(nameValue);
      const name = text(nameValue) ?? rawName;
      if (rawName.trim() !== name) {
        issues.push(makeIssue('NAME_NORMALIZED', 'info', `${address}: в названии были переносы строк или двойные пробелы — они заменены одним пробелом`, { sheet, cell, address }));
      }

      const parsed = parseQuantity(qtyValue);
      if (!hasQty) {
        issues.push(makeIssue('ROW_INCOMPLETE', 'warning', `${address}: «${name}» — не указано количество`, { sheet, cell: grid.a1(r, block.qty), address }));
      }
      for (const p of parsed.problems) {
        issues.push(makeIssue(p.code, p.severity, `${address}: ${p.message}`, { sheet, cell: grid.a1(r, block.qty), address }));
      }

      entries.push({
        id: `stock:${address}`,
        address,
        location: { rack, shelf, position },
        container,
        rawName,
        name,
        quantity: parsed.quantity,
        source: { sheet, cell, row: r + 1 },
      });
    }
  }

  entries.sort((a, b) => compareAddresses(a.location, b.location));
  issues.push(...detectSeries(entries, sheet));
  return { entries, issues };
}

// ───────────────────────── Серии одинаковых позиций ─────────────────────────

/** Русское склонение: 2–4 позиции, 5–20 позиций, 21 позиция… */
function positionsWord(n: number): string {
  const mod100 = n % 100;
  const mod10 = n % 10;
  if (mod100 >= 11 && mod100 <= 14) return 'позиций';
  if (mod10 === 1) return 'позиция';
  if (mod10 >= 2 && mod10 <= 4) return 'позиции';
  return 'позиций';
}

const ellipsize = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/**
 * Подряд идущие позиции одной полки с одинаковым названием и количеством — «серия».
 * Это не ошибка, но на отчёте стоит показать: так видно, что партия размазана по нескольким ячейкам
 * и, возможно, её нужно объединить или проверить количества. Решение «каждая № — отдельная единица хранения» не меняется.
 */
function detectSeries(entries: readonly StockEntry[], sheet: string): Issue[] {
  const issues: Issue[] = [];
  let run: StockEntry[] = [];

  const keyOf = (e: StockEntry) => (e.quantity ? `${e.name.toLowerCase()}|${e.quantity.raw.toLowerCase()}` : null);
  const flush = () => {
    const first = run[0];
    const last = run[run.length - 1];
    if (first && last && run.length >= 2 && first.quantity) {
      const total = run.length * first.quantity.min;
      issues.push(
        makeIssue(
          'DUPLICATE_SERIES',
          'info',
          `${first.address}…${last.address}: «${ellipsize(first.name, 60)}» — ${run.length} ${positionsWord(run.length)} подряд по ${first.quantity.raw}`,
          {
            sheet,
            cell: first.source.cell,
            address: first.address,
            details: { from: first.address, to: last.address, count: run.length, quantityEach: first.quantity.raw, totalMin: total },
          },
        ),
      );
    }
    run = [];
  };

  for (const entry of entries) {
    const prev = run[run.length - 1];
    const sameShelf = prev && prev.location.rack === entry.location.rack && prev.location.shelf === entry.location.shelf;
    const consecutive = prev && sameShelf && entry.location.position === prev.location.position + 1;
    const sameContent = prev && keyOf(prev) !== null && keyOf(prev) === keyOf(entry);
    if (!(consecutive && sameContent)) flush();
    run.push(entry);
  }
  flush();
  return issues;
}
