import { readFileSync } from 'node:fs';
import * as XLSX from 'xlsx';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { applyEvents, getUnappliedEvents, itemRefOf, newItemRef, type InventoryEvent, type WarehouseEvent } from '../src/domain/events';
import { adaptPositions } from '../src/domain/positionAdapter';
import { buildUpdatedWorkbook } from '../src/domain/exportXlsx';
import { parseWorkbook } from '../src/features/import/parseWorkbook';
import { applyOperationToDevices, type EquipmentDevice } from '../src/domain/equipment';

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

/** Подменяет одну ячейку inline-string в OOXML, сохраняя остальные части ZIP без XLSX-пересборки. */
function replaceSheetCellXml(buffer: ArrayBuffer, sheetName: string, cellRef: string, value: string): ArrayBuffer {
  const files = unzipSync(new Uint8Array(buffer));
  const workbookXml = strFromU8(files['xl/workbook.xml']!);
  const relationshipsXml = strFromU8(files['xl/_rels/workbook.xml.rels']!);
  const sheet = [...workbookXml.matchAll(/<sheet\b[^>]*>/g)].map((match) => match[0])
    .find((entry) => new RegExp(`\\bname="${sheetName}"`).test(entry));
  const rid = sheet ? /\br:id="([^"]+)"/.exec(sheet)?.[1] : null;
  const relationship = rid
    ? [...relationshipsXml.matchAll(/<Relationship\b[^>]*\/>/g)].map((match) => match[0])
      .find((entry) => new RegExp(`\\bId="${rid}"`).test(entry))
    : null;
  const target = relationship ? /\bTarget="([^"]+)"/.exec(relationship)?.[1] : null;
  if (!target) throw new Error(`Missing sheet ${sheetName}`);
  const path = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
  let xml = strFromU8(files[path]!);
  const escapedRef = cellRef.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const cell = new RegExp(`<c\\b(?=[^>]*\\br="${escapedRef}")[^>]*>[\\s\\S]*?<\\/c>`);
  const escapedValue = value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  if (!cell.test(xml)) throw new Error(`Missing cell ${cellRef} in ${sheetName}`);
  xml = xml.replace(cell, `<c r="${cellRef}" t="inlineStr"><is><t xml:space="preserve">${escapedValue}</t></is></c>`);
  files[path] = strToU8(xml);
  const output = zipSync(files, { level: 6 });
  return output.buffer.slice(output.byteOffset, output.byteOffset + output.byteLength) as ArrayBuffer;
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
  }, 15_000);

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

describe('экспорт и импорт реестра оборудования (WMS_EQUIPMENT)', () => {
  const sampleDevice: EquipmentDevice = {
    id: 'dev-e2e-1', name: 'Коммутатор', manufacturer: 'Eltex', model: 'MES-2324',
    serialNumber: 'SN-RT-1', state: 'working', address: '01-A-01', catalogId: null,
    issuedTo: null, notes: 'round-trip', createdAt: 10, updatedAt: 10, history: [],
  };

  function setup() {
    const source = smallWorkbook('2шт');
    const parsed = parseWorkbook(source, 'small.xlsx', 'upload');
    const base = applyEvents(adaptPositions(parsed.positions, undefined, parsed.catalog), []);
    return { source, parsed, base };
  }

  it('сохраняет карточки с историей и восстанавливает их при повторном импорте, не меняя WMS_EXPORT_V2', () => {
    const { source, parsed, base } = setup();
    const item = base.positions[0]!;
    const move: WarehouseEvent = {
      id: 'eq-move', ts: 1_800_000_000_000, operator: 'Тест', type: 'MOVE',
      from: '01-A-01', to: '01-A-02', itemKey: item.itemKey, itemName: item.name,
      quantity: 2, deviceIds: [sampleDevice.id],
    };
    const devices = applyOperationToDevices([sampleDevice], move, 1_800_000_000_000);
    const updated = applyEvents(base.positions, [move]);
    const output = buildUpdatedWorkbook(source, parsed.positions, updated.positions, [move], parsed.fingerprint, devices);

    const book = XLSX.read(new Uint8Array(output), { type: 'array' });
    expect(book.SheetNames).toContain('WMS_EQUIPMENT');
    expect(book.Workbook?.Sheets?.find((sheet) => sheet.name === 'WMS_EQUIPMENT')?.Hidden).toBe(2);
    const equipmentRows = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets.WMS_EQUIPMENT!, { header: 1, defval: null });
    expect(equipmentRows[0]).toEqual(['WMS_EQUIPMENT_V1', parsed.fingerprint]);
    // Формат WMS_META остаётся прежним: заголовок V2 + по одному событию в строке.
    const metaRows = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets.WMS_META!, { header: 1, defval: null });
    expect(metaRows[0]?.[0]).toBe('WMS_EXPORT_V2');
    expect(metaRows).toHaveLength(2);

    const imported = parseWorkbook(output, 'with-equipment.xlsx', 'upload');
    expect(imported.hasEmbeddedEquipment).toBe(true);
    expect(imported.embeddedEquipment).toEqual(devices);
    expect(imported.embeddedEquipment[0].history).toHaveLength(1);
    expect(imported.embeddedEquipment[0].history[0]).toMatchObject({ action: 'move', eventId: 'eq-move' });
    expect(imported.fingerprint).toBe(parsed.fingerprint);
    expect(imported.embeddedEvents).toEqual([move]);
  });

  it('пустой реестр пишется заголовком и не воскрешает удалённые карточки при повторном экспорте', () => {
    const { source, parsed, base } = setup();
    const first = buildUpdatedWorkbook(source, parsed.positions, base.positions, [], parsed.fingerprint, [sampleDevice]);
    const imported = parseWorkbook(first, 'first.xlsx', 'upload');
    expect(imported.embeddedEquipment).toEqual([sampleDevice]);

    // Реестр очистили и экспортировали снова из той же книги-источника.
    const second = buildUpdatedWorkbook(imported.sourceBuffer, imported.positions, base.positions, [], imported.fingerprint, []);
    const book = XLSX.read(new Uint8Array(second), { type: 'array' });
    const rows = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets.WMS_EQUIPMENT!, { header: 1, defval: null });
    expect(rows).toEqual([['WMS_EQUIPMENT_V1', parsed.fingerprint]]);
    const reimported = parseWorkbook(second, 'second.xlsx', 'upload');
    expect(reimported.hasEmbeddedEquipment).toBe(true);
    expect(reimported.embeddedEquipment).toEqual([]);
  });

  it('старая книга WMS_EXPORT_V2 без листа оборудования импортируется как раньше', () => {
    const { source, parsed, base } = setup();
    const output = buildUpdatedWorkbook(source, parsed.positions, base.positions, [], parsed.fingerprint);
    const book = XLSX.read(new Uint8Array(output), { type: 'array' });
    expect(book.SheetNames).not.toContain('WMS_EQUIPMENT');
    const imported = parseWorkbook(output, 'legacy-v2.xlsx', 'upload');
    expect(imported.hasEmbeddedEquipment).toBe(false);
    expect(imported.embeddedEquipment).toEqual([]);
    expect(imported.fingerprint).toBe(parsed.fingerprint);
  });

  it('fingerprint исходной книги не зависит от реестра оборудования', () => {
    const { source, parsed, base } = setup();
    const withDevices = buildUpdatedWorkbook(source, parsed.positions, base.positions, [], parsed.fingerprint, [sampleDevice]);
    const withoutDevices = buildUpdatedWorkbook(source, parsed.positions, base.positions, [], parsed.fingerprint, []);
    const a = parseWorkbook(withDevices, 'a.xlsx', 'upload');
    const b = parseWorkbook(withoutDevices, 'b.xlsx', 'upload');
    expect(a.fingerprint).toBe(parsed.fingerprint);
    expect(b.fingerprint).toBe(parsed.fingerprint);
  });

  it('legacy-вызов без devices не трогает лист оборудования книги-источника', () => {
    const { source, parsed, base } = setup();
    const first = buildUpdatedWorkbook(source, parsed.positions, base.positions, [], parsed.fingerprint, [sampleDevice]);
    const imported = parseWorkbook(first, 'first.xlsx', 'upload');
    const second = buildUpdatedWorkbook(imported.sourceBuffer, imported.positions, base.positions, [], imported.fingerprint);
    const reimported = parseWorkbook(second, 'second.xlsx', 'upload');
    expect(reimported.embeddedEquipment).toEqual([sampleDevice]);
  });

  it('повреждённая запись реестра прерывает импорт с понятной ошибкой', () => {
    const { source, parsed, base } = setup();
    const output = buildUpdatedWorkbook(source, parsed.positions, base.positions, [], parsed.fingerprint, [sampleDevice]);
    const broken = replaceSheetCellXml(output, 'WMS_EQUIPMENT', 'A2', '{битый json');
    expect(() => parseWorkbook(broken, 'broken.xlsx', 'upload')).toThrow('реестр оборудования WMS_EQUIPMENT');
  });

  it('повреждённая запись истории WMS_META целиком отклоняет импорт', () => {
    const { source, parsed, base } = setup();
    const event: WarehouseEvent = {
      id: 'damaged-meta-test', ts: 1, operator: 'Тест', type: 'RECEIVE',
      to: '01-A-02', item: itemRefOf(base.positions[0]!), quantity: 1,
    };
    const output = buildUpdatedWorkbook(source, parsed.positions, applyEvents(base.positions, [event]).positions,
      [event], parsed.fingerprint);
    const broken = replaceSheetCellXml(output, 'WMS_META', 'A2', '{битый json');

    expect(() => parseWorkbook(broken, 'broken-meta.xlsx', 'upload')).toThrow('историю WMS_META');
  });

  it('отклоняет валидный JSON с неполной структурой события WMS_META', () => {
    const { source, parsed, base } = setup();
    const event: WarehouseEvent = {
      id: 'damaged-shape-test', ts: 1, operator: 'Тест', type: 'RECEIVE',
      to: '01-A-02', item: itemRefOf(base.positions[0]!), quantity: 1,
    };
    const output = buildUpdatedWorkbook(source, parsed.positions, applyEvents(base.positions, [event]).positions,
      [event], parsed.fingerprint);
    const broken = replaceSheetCellXml(output, 'WMS_META', 'A2', JSON.stringify({
      id: 'damaged-shape-test', ts: 1, operator: 'Тест', type: 'MOVE',
    }));

    expect(() => parseWorkbook(broken, 'broken-meta-shape.xlsx', 'upload')).toThrow('историю WMS_META');
  });

  it('не принимает встроенный реестр оборудования, привязанный к другому fingerprint', () => {
    const { source, parsed, base } = setup();
    const output = buildUpdatedWorkbook(source, parsed.positions, base.positions, [], parsed.fingerprint, [sampleDevice]);
    const mismatched = replaceSheetCellXml(output, 'WMS_EQUIPMENT', 'B1', 'foreign-book');
    const imported = parseWorkbook(mismatched, 'foreign-equipment.xlsx', 'upload');

    expect(imported.fingerprint).toBe(parsed.fingerprint);
    expect(imported.embeddedEquipmentFingerprint).toBe('foreign-book');
    expect(imported.embeddedEquipment).toEqual([sampleDevice]);
  });
});
