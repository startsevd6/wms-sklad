import { readFileSync } from 'node:fs';
import * as XLSX from 'xlsx';
import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { applyEvents, getUnappliedEvents, itemRefOf, newItemRef, type InventoryEvent, type WarehouseEvent } from '../src/domain/events';
import { adaptPositions } from '../src/domain/positionAdapter';
import { buildUpdatedWorkbook } from '../src/domain/exportXlsx';
import { parseWorkbook } from '../src/features/import/parseWorkbook';

const sourceBytes = readFileSync(new URL('./fixtures/sklad.xlsx', import.meta.url));
const sourceBuffer = sourceBytes.buffer.slice(
  sourceBytes.byteOffset,
  sourceBytes.byteOffset + sourceBytes.byteLength,
) as ArrayBuffer;

function smallWorkbook(quantity: string): ArrayBuffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    [null, 1, null, null, null],
    ['Полка', 'Коробка', '№', 'Наименование', 'Кол'],
    ['A', null, 1, 'Тестовый маршрутизатор', quantity],
    [null, null, 2, null, null],
    [null, null, 3, null, null],
  ]), 'Sklad');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['Наименование материалов', 'Штрих-код'],
    ['Тестовый маршрутизатор', '000001'],
  ]), 'Номенклатура');
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

describe('экспорт обновлённой книги заказчика', () => {
  it('обновляет остатки в исходной сетке и повторно импортирует их без повторного применения событий', () => {
    const parsed = parseWorkbook(sourceBuffer, 'sklad.xlsx', 'upload');
    const base = applyEvents(adaptPositions(parsed.positions, undefined, parsed.catalog), []);
    const sourcePosition = parsed.positions.find((position) => position.qtyMin !== null);
    expect(sourcePosition).toBeDefined();
    const position = base.positions.find((item) => item.address === sourcePosition!.address)!;

    const event: InventoryEvent = {
      id: 'export-test-inventory',
      ts: 1_800_000_000_000,
      operator: 'Тест',
      type: 'INVENTORY',
      at: position.address,
      itemKey: position.itemKey,
      itemName: position.name,
      plan: position.quantity,
      fact: position.quantity + 1,
    };
    const updated = applyEvents(base.positions, [event]);
    const output = buildUpdatedWorkbook(sourceBuffer, parsed.positions, updated.positions, [event], parsed.fingerprint);

    const workbook = XLSX.read(new Uint8Array(output), { type: 'array' });
    expect(workbook.SheetNames).toContain('Sklad');
    expect(workbook.SheetNames).toContain('Журнал_операций');
    expect(workbook.SheetNames).toContain('WMS_META');
    expect(workbook.Workbook?.Sheets?.find((sheet) => sheet.name === 'WMS_META')?.Hidden).toBe(2);

    const imported = parseWorkbook(output, 'sklad-obnovlennyy.xlsx', 'upload');
    expect(imported.hasEmbeddedHistory).toBe(true);
    expect(imported.fingerprint).toBe(parsed.fingerprint);
    expect(imported.embeddedEvents).toEqual([event]);
    expect(imported.byAddress[position.address]?.qtyMin).toBeCloseTo(position.quantity + 1);

    const legacyBook = XLSX.read(new Uint8Array(output), { type: 'array' });
    legacyBook.Sheets.WMS_META.A1 = { t: 's', v: 'WMS_EXPORT_V1' };
    delete legacyBook.Sheets.WMS_META.B1;
    const legacyBuffer = XLSX.write(legacyBook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
    const legacyImport = parseWorkbook(legacyBuffer, 'legacy.xlsx', 'upload');
    expect(legacyImport.hasEmbeddedHistory).toBe(true);
    expect(legacyImport.embeddedEvents).toEqual([event]);
    expect(legacyImport.fingerprint).not.toBe('');

    expect(getUnappliedEvents(imported.embeddedEvents, imported.embeddedEvents)).toEqual([]);
    const nextEvent: InventoryEvent = { ...event, id: 'new-event', fact: position.quantity + 2 };
    expect(getUnappliedEvents([...imported.embeddedEvents, nextEvent], imported.embeddedEvents)).toEqual([nextEvent]);

    const secondBase = applyEvents(adaptPositions(imported.positions, undefined, imported.catalog), []);
    const secondOutput = buildUpdatedWorkbook(imported.sourceBuffer, imported.positions, secondBase.positions, imported.embeddedEvents, imported.fingerprint);
    const secondImport = parseWorkbook(secondOutput, 'second-export.xlsx', 'upload');
    const secondBook = XLSX.read(new Uint8Array(secondOutput), { type: 'array' });
    expect(secondBook.SheetNames.filter((name) => name === 'Журнал_операций')).toHaveLength(1);
    expect(secondBook.SheetNames.filter((name) => name === 'WMS_META')).toHaveLength(1);
    expect(secondImport.byAddress[position.address]?.qtyMin).toBeCloseTo(position.quantity + 1);
    expect(secondImport.embeddedEvents).toEqual([event]);
  });

  it('отличает разные исходные книги и сохраняет fingerprint при round-trip', () => {
    const first = parseWorkbook(smallWorkbook('2шт'), 'first.xlsx', 'upload');
    const second = parseWorkbook(smallWorkbook('3шт'), 'second.xlsx', 'upload');
    expect(first.fingerprint).not.toBe(second.fingerprint);

    const base = applyEvents(adaptPositions(first.positions, undefined, first.catalog), []);
    const output = buildUpdatedWorkbook(smallWorkbook('2шт'), first.positions, base.positions, [], first.fingerprint);
    const restored = parseWorkbook(output, 'restored.xlsx', 'upload');
    expect(restored.fingerprint).toBe(first.fingerprint);
  });

  it('экспортирует приёмку, перемещение, выдачу, корректировку и инвентаризацию', () => {
    const source = smallWorkbook('2шт');
    const parsed = parseWorkbook(source, 'small.xlsx', 'upload');
    const base = applyEvents(adaptPositions(parsed.positions, undefined, parsed.catalog), []);
    const item = base.positions[0]!;
    const events: WarehouseEvent[] = [
      {
        id: 'receive', ts: 1, operator: 'Тест', type: 'RECEIVE',
        to: '01-A-03', item: itemRefOf(item), quantity: 3,
      },
      {
        id: 'move', ts: 2, operator: 'Тест', type: 'MOVE',
        from: '01-A-01', to: '01-A-02', itemKey: item.itemKey, itemName: item.name, quantity: 1,
      },
      {
        id: 'issue', ts: 3, operator: 'Тест', type: 'ISSUE',
        at: '01-A-02', itemKey: item.itemKey, itemName: item.name, quantity: 0.5,
      },
      {
        id: 'adjust', ts: 4, operator: 'Тест', type: 'ADJUST',
        at: '01-A-01', itemKey: item.itemKey, itemName: item.name, delta: -0.5, reason: 'WRITE_OFF',
      },
      {
        id: 'inventory', ts: 5, operator: 'Тест', type: 'INVENTORY',
        at: '01-A-01', itemKey: item.itemKey, itemName: item.name, plan: 0.5, fact: 2,
      },
    ];
    const updated = applyEvents(base.positions, events);
    expect(updated.rejected).toEqual([]);

    const output = buildUpdatedWorkbook(source, parsed.positions, updated.positions, events);
    const imported = parseWorkbook(output, 'updated.xlsx', 'upload');
    expect(imported.byAddress['01-A-01']?.qtyMin).toBe(2);
    expect(imported.byAddress['01-A-02']?.qtyMin).toBe(0.5);
    expect(imported.byAddress['01-A-02']?.qtyRaw).toBe('0.5шт');
    expect(imported.byAddress['01-A-03']?.qtyMin).toBe(3);
    expect(imported.byAddress['01-A-03']?.qtyRaw).toBe('3шт');
    expect(imported.embeddedEvents).toEqual(events);
  });

  it('не переписывает неизменённые диапазоны количества', () => {
    const source = smallWorkbook('5-6шт');
    const parsed = parseWorkbook(source, 'range.xlsx', 'upload');
    const base = applyEvents(adaptPositions(parsed.positions, undefined, parsed.catalog), []);
    const output = buildUpdatedWorkbook(source, parsed.positions, base.positions, []);
    const imported = parseWorkbook(output, 'range-export.xlsx', 'upload');

    expect(imported.byAddress['01-A-01']?.qtyRaw).toBe('5-6шт');
    expect(imported.byAddress['01-A-01']?.qtyMin).toBe(5);
    expect(imported.byAddress['01-A-01']?.qtyMax).toBe(6);
  });

  it('записывает новые позиции в правильные ячейки книги с ненулевым началом диапазона', () => {
    const bytes = readFileSync(new URL('../public/sklad.xlsx', import.meta.url));
    const source = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const parsed = parseWorkbook(source, 'public-sklad.xlsx', 'upload');
    const base = applyEvents(adaptPositions(parsed.positions, undefined, parsed.catalog), []);
    const event: WarehouseEvent = {
      id: 'export-origin-offset', ts: 1_800_000_000_100, operator: 'Тест', type: 'RECEIVE',
      to: '14-A-01', item: newItemRef('Тестовая новая позиция', '900099'), quantity: 3,
    };
    const updated = applyEvents(base.positions, [event]);
    expect(updated.rejected).toEqual([]);
    const output = buildUpdatedWorkbook(source, parsed.positions, updated.positions, [event]);
    const exportedBook = XLSX.read(new Uint8Array(output), { type: 'array' });
    expect(exportedBook.Sheets.Sklad?.['BD4']?.v).toBe('Тестовая новая позиция');
    expect(exportedBook.Sheets.Sklad?.['BE4']?.v).toBe(3);
    const imported = parseWorkbook(output, 'roundtrip.xlsx', 'upload');
    expect(imported.stats.positions).toBe(parsed.stats.positions + 1);
    expect(imported.byAddress['14-A-01']?.name).toBe('Тестовая новая позиция');
    expect(imported.byAddress['14-A-01']?.qtyMin).toBe(3);
  });

  it('сохраняет изображения, стили и остальные исходные части книги', () => {
    const parsed = parseWorkbook(sourceBuffer, 'sklad.xlsx', 'upload');
    const base = applyEvents(adaptPositions(parsed.positions, undefined, parsed.catalog), []);
    const output = buildUpdatedWorkbook(sourceBuffer, parsed.positions, base.positions, []);
    const originalZip = unzipSync(new Uint8Array(sourceBuffer));
    const outputZip = unzipSync(new Uint8Array(output));

    const preserved = Object.keys(originalZip).filter((path) =>
      path.startsWith('xl/media/') || path.startsWith('xl/drawings/') || path === 'xl/styles.xml',
    );
    expect(preserved.length).toBeGreaterThan(0);
    for (const path of preserved) {
      expect(outputZip[path]).toBeDefined();
      expect(Array.from(outputZip[path]!)).toEqual(Array.from(originalZip[path]!));
    }
  });
});
