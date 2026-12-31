import * as XLSX from 'xlsx';
import { describe, expect, it } from 'vitest';
import { applyEvents } from '../src/domain/events';
import { adaptPositions } from '../src/domain/positionAdapter';
import { buildUpdatedWorkbook } from '../src/domain/exportXlsx';
import { DEFAULT_RACK_DEPTH_MM, DEFAULT_RACK_WIDTH_MM, SHEET } from '../src/domain/constants';
import { parseWorkbook } from '../src/features/import/parseWorkbook';

function workbook(
  stockRows: unknown[][],
  catalogRows: unknown[][] = [['Наименование материалов', 'Штрих-код'], ['Позиция', '000001']],
  descriptionRows?: unknown[][],
): ArrayBuffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(stockRows), SHEET.stock);
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(catalogRows), SHEET.catalog);
  if (descriptionRows) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(descriptionRows), SHEET.description);
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

const stockHead = [
  [null, 1, null, null, null, null],
  ['Полка', 'Коробка', 'Кол', 'Наименование', '№', null],
];

describe('граничные случаи импорта и экспорта Excel', () => {
  it('находит поля после перестановки и пустых колонок, очищает whitespace в адресе и штрихкоде', () => {
    const source = workbook(
      [...stockHead, ['\u00a0 A \u00a0', 'Коробка 1', 1, 'Товар', 7, null]],
      [[' Штрих-код ', null, ' Наименование материалов '], ['  000 123  ', null, 'Товар']],
    );

    const parsed = parseWorkbook(source, 'columns.xlsx', 'upload');

    expect(parsed.byAddress['01-A-07']?.name).toBe('Товар');
    expect(parsed.catalog[0]?.barcode).toBe('000123');

    const base = applyEvents(adaptPositions(parsed.positions, undefined, parsed.catalog), []).positions;
    const updated = base.map((position) => ({
      ...position,
      ...(position.address === '01-A-07' ? { name: 'Изменённый товар', touchedBy: 'edge-case' } : {}),
    }));
    const roundTrip = parseWorkbook(
      buildUpdatedWorkbook(source, parsed.positions, updated, [], parsed.fingerprint),
      'reordered-columns-export.xlsx',
      'upload',
    );
    expect(roundTrip.byAddress['01-A-07']?.name).toBe('Изменённый товар');
  });

  it('сохраняет дробные, отрицательные и строковые остатки', () => {
    const source = workbook([
      ...stockHead,
      ['A', 'Коробка', 1.25, 'Дробный остаток', 1],
      [null, 'Коробка', -2, 'Отрицательное число', 2],
      [null, 'Коробка', '-2', 'Отрицательная строка', 3],
      [null, 'Коробка', '1,5шт', 'Строковый остаток', 4],
    ]);

    const parsed = parseWorkbook(source, 'quantities.xlsx', 'upload');

    expect(parsed.byAddress['01-A-01']?.qtyMin).toBe(1.25);
    expect(parsed.byAddress['01-A-02']?.qtyMin).toBe(-2);
    expect(parsed.byAddress['01-A-03']?.qtyMin).toBe(-2);
    expect(parsed.byAddress['01-A-04']).toMatchObject({ qtyMin: 1.5, qtyMax: 1.5, unit: 'шт' });
    expect(parsed.issues.some((issue) => issue.kind === 'qty_unparsed')).toBe(false);
  });

  it('принимает отсутствие описания склада и применяет размеры нестандартного стеллажа', () => {
    const baseStock = [...stockHead, ['A', 'Коробка', 1, 'Позиция', 1]];
    const withoutDescription = parseWorkbook(workbook(baseStock), 'no-description.xlsx', 'upload');
    expect(withoutDescription.racks[0]).toMatchObject({
      depthMm: DEFAULT_RACK_DEPTH_MM,
      widthMm: DEFAULT_RACK_WIDTH_MM,
      described: false,
    });

    const described = parseWorkbook(
      workbook(baseStock, undefined, [[1, 'Стеллаж Custom', '450 × 1250']]),
      'custom-rack.xlsx',
      'upload',
    );
    expect(described.racks[0]).toMatchObject({ model: 'Custom', depthMm: 450, widthMm: 1250, described: true });
  });

  it('обратно экспортирует длинное наименование с XML спецсимволами', () => {
    const source = workbook([...stockHead, ['A', 'Коробка', 1, 'Исходное имя', 1]]);
    const parsed = parseWorkbook(source, 'long-name.xlsx', 'upload');
    const base = applyEvents(adaptPositions(parsed.positions, undefined, parsed.catalog), []).positions;
    const name = `${'Длинное&<"\' имя '.repeat(400)}&< >"'`;
    const updated = base.map((position) => ({ ...position, name, touchedBy: 'edge-case' }));

    const exported = buildUpdatedWorkbook(source, parsed.positions, updated, [], parsed.fingerprint);
    const restored = parseWorkbook(exported, 'long-name-export.xlsx', 'upload');

    expect(restored.byAddress['01-A-01']?.name).toBe(name);
  });
});
