import { readFileSync } from 'node:fs';
import * as XLSX from 'xlsx';
import { describe, expect, it } from 'vitest';
import { checkAddress } from '../src/domain/events';
import { RACK_COUNT, SHELF_LETTERS, SLOTS_PER_SHELF } from '../src/domain/constants';
import type { PositionLike } from '../src/domain/analytics';
import type { ParsedWorkbook } from '../src/domain/types';
import { parseWorkbook } from '../src/features/import/parseWorkbook';
import { createPositionIndex } from '../src/features/search/searchIndex';

/**
 * Учётная модель = полная сетка заказчика: стеллажи 01–14 × полки A–M × позиции 1–32.
 * Физическая 3D-геометрия (9 стеллажей × 6 уровней) к парсеру и поиску отношения не имеет.
 */

const addr = (rack: number, shelf: string, slot: number) =>
  `${String(rack).padStart(2, '0')}-${shelf}-${String(slot).padStart(2, '0')}`;

/** Собирает минимальную книгу в формате заказчика: блоки по 4 колонки «Коробка | № | Наименование | Кол». */
function buildWorkbook(racks: number[], shelves: readonly string[]): ArrayBuffer {
  const rackRow: (string | number | null)[] = [null];
  const header: (string | number | null)[] = ['Полка'];
  for (const rack of racks) {
    rackRow.push(rack, null, null, null);
    header.push('Коробка', '№', 'Наименование', 'Кол');
  }
  const rows: (string | number | null)[][] = [rackRow, header];
  for (const shelf of shelves) {
    for (let slot = 1; slot <= SLOTS_PER_SHELF; slot++) {
      const row: (string | number | null)[] = [slot === 1 ? shelf : null];
      for (const rack of racks) row.push(null, slot, `Тест ${addr(rack, shelf, slot)}`, `${slot}шт`);
      rows.push(row);
    }
  }

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Sklad');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([
      ['Наименование материалов', 'Штрих-код'],
      ['Кабель тестовый', '000001'],
      ['Патч-корд тестовый', '000002'],
    ]),
    'Номенклатура',
  );
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

describe('учётная сетка 01–14 × A–M × 1–32', () => {
  it('константы описывают полную сетку заказчика', () => {
    expect(RACK_COUNT).toBe(14);
    expect(SHELF_LETTERS.join('')).toBe('ABCDEFGHIJKLM');
    expect(SLOTS_PER_SHELF).toBe(32);
  });

  it('разбирает все 14 × 13 × 32 = 5824 позиции листа Sklad без потерь', () => {
    const racks = Array.from({ length: RACK_COUNT }, (_, i) => i + 1);
    const parsed = parseWorkbook(buildWorkbook(racks, SHELF_LETTERS), 'grid.xlsx', 'upload');

    expect(parsed.positions).toHaveLength(RACK_COUNT * SHELF_LETTERS.length * SLOTS_PER_SHELF);
    expect(parsed.issues.filter((i) => i.kind === 'unknown_shelf')).toEqual([]);

    const expected = new Set(
      racks.flatMap((r) => SHELF_LETTERS.flatMap((s) => Array.from({ length: SLOTS_PER_SHELF }, (_, i) => addr(r, s, i + 1)))),
    );
    expect(new Set(parsed.positions.map((p) => p.address))).toEqual(expected);

    // Крайние ячейки сетки: виртуальные уровни и стеллажи, которых нет в 3D
    expect(parsed.byAddress['01-G-01']?.name).toBe('Тест 01-G-01');
    expect(parsed.byAddress['09-M-32']?.name).toBe('Тест 09-M-32');
    expect(parsed.byAddress['14-M-32']?.name).toBe('Тест 14-M-32');
  });

  it('букву полки за пределами A–M по-прежнему отклоняет с ошибкой unknown_shelf', () => {
    const parsed = parseWorkbook(buildWorkbook([1], ['A', 'N']), 'bad-shelf.xlsx', 'upload');
    expect(parsed.positions).toHaveLength(SLOTS_PER_SHELF);
    expect(parsed.issues.some((i) => i.kind === 'unknown_shelf' && i.subject === 'Полка N')).toBe(true);
  });

  it('реальный файл заказчика: ни одна непустая ячейка «Наименование» не потеряна', () => {
    const raw = readFileSync(new URL('./fixtures/sklad.xlsx', import.meta.url));
    const buffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    const parsed = parseWorkbook(buffer, 'sklad.xlsx', 'default');

    // Независимый подсчёт непустых наименований прямо из листа, в обход парсера
    const sheet = XLSX.read(new Uint8Array(buffer), { type: 'array' }).Sheets['Sklad']!;
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null, blankrows: true });
    const headerIdx = rows.findIndex((r) => r.some((c) => c === 'Наименование'));
    const nameCols = rows[headerIdx]!.flatMap((c, j) => (c === 'Наименование' ? [j] : []));
    let shelf: string | null = null;
    let named = 0;
    for (let i = headerIdx + 1; i < rows.length; i++) {
      const first = rows[i]![0];
      if (typeof first === 'string' && /^[A-Za-z]$/.test(first.trim())) shelf = first.trim();
      if (!shelf) continue;
      for (const col of nameCols) {
        const v = rows[i]![col];
        if ((typeof v === 'string' && v.trim()) || typeof v === 'number') named++;
      }
    }

    expect(parsed.positions).toHaveLength(named);
    expect(parsed.issues.filter((i) => i.kind === 'unknown_shelf')).toEqual([]);
  });

  it('операции принимают адреса виртуальных уровней G–M и отклоняют буквы за пределами сетки', () => {
    expect(checkAddress('04-G-01')).not.toBeNull();
    expect(checkAddress('14-M-32')).not.toBeNull();
    expect(checkAddress('04-N-01')).toBeNull();
  });

  it('поиск находит позиции на полках G–M и на стеллажах 10–14 по адресу и названию', () => {
    const positions: PositionLike[] = [
      { id: 'a', address: '04-G-01', rack: '04', shelf: 'G', slot: 1, name: 'Кабель виртуальный', barcode: '', quantity: 1, nomenclatureId: null, category: null },
      { id: 'b', address: '14-M-32', rack: '14', shelf: 'M', slot: 32, name: 'Муфта запасная', barcode: '', quantity: 2, nomenclatureId: null, category: null },
    ];
    const index = createPositionIndex({ positions: [], catalogById: {} } as unknown as ParsedWorkbook, {}, positions);

    expect(index.search('04-G-01').map((h) => h.address)).toEqual(['04-G-01']);
    expect(index.search('14-M-32').map((h) => h.address)).toEqual(['14-M-32']);
    expect(index.search('Муфта').map((h) => h.address)).toEqual(['14-M-32']);
  });
});
