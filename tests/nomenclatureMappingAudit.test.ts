import * as XLSX from 'xlsx';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { db, getMock, setMock } = vi.hoisted(() => ({
  db: new Map<string, unknown>(),
  getMock: vi.fn(),
  setMock: vi.fn(),
}));

vi.mock('idb-keyval', () => ({ get: getMock, set: setMock }));

import { buildIndex, summarizeWarehouse } from '../src/domain/analytics';
import { adaptPositions } from '../src/domain/positionAdapter';
import { parseWorkbook } from '../src/features/import/parseWorkbook';
import { calculateReportCounts } from '../src/store/selectors';
import { deriveFrom } from '../src/store/derive';
import { loadLinks, loadWorkbook, saveLinks, saveWorkbook } from '../src/store/persistence';
import { useWarehouseStore } from '../src/store/warehouseStore';

function makeWorkbook(catalogRows: (string | number | null)[][]): ArrayBuffer {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    [null, 1, null, null, null],
    [null, 'Коробка', '№', 'Наименование', 'Кол'],
    ['A', null, 1, 'Нераспознанный складской материал', 3],
  ]), 'Sklad');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(catalogRows), 'Номенклатура');
  return XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

function parse(catalogRows: (string | number | null)[][]) {
  return parseWorkbook(makeWorkbook(catalogRows), 'audit.xlsx', 'upload');
}

beforeEach(() => {
  db.clear();
  getMock.mockReset();
  setMock.mockReset();
  getMock.mockImplementation(async (key: string) => db.get(key));
  setMock.mockImplementation(async (key: string, value: unknown) => { db.set(key, value); });
  useWarehouseStore.setState({
    parsed: null,
    links: {},
    matchByNameKey: {},
    staleLinkKeys: [],
    searchIndex: null,
  });
});

describe('nomenclature mapping audit', () => {
  it('persists a manual link in IndexedDB and removes it when the link is reset', async () => {
    const parsed = parse([
      ['Наименование материалов', 'Штрих-код'],
      ['Кабель оптический', '100001'],
    ]);
    useWarehouseStore.setState({ parsed, ...deriveFrom(parsed, {}) });
    const nameKey = parsed.positions[0]!.nameKey;

    useWarehouseStore.getState().confirmLink(nameKey, '100001');
    await Promise.resolve();

    expect(await loadLinks()).toMatchObject({
      [nameKey]: { nameKey, catalogId: '100001' },
    });
    expect(useWarehouseStore.getState().matchByNameKey[nameKey]?.status).toBe('confirmed');

    useWarehouseStore.getState().removeLink(nameKey);
    await Promise.resolve();

    expect(await loadLinks()).toEqual({});
    expect(useWarehouseStore.getState().matchByNameKey[nameKey]?.catalogId).toBeNull();
  });

  it('keeps a link across catalog renames with the same barcode and safely prunes a deleted row', async () => {
    const first = parse([
      ['Наименование материалов', 'Штрих-код'],
      ['Кабель оптический', '100001'],
    ]);
    const nameKey = first.positions[0]!.nameKey;
    const link = { [nameKey]: { nameKey, catalogId: '100001', confirmedAt: 10 } };
    await saveLinks(link);

    const renamedBuffer = makeWorkbook([
      ['Наименование материалов', 'Штрих-код'],
      ['Кабель оптический обновлённый', '100001'],
    ]);
    await saveWorkbook({ fileName: 'updated.xlsx', buffer: renamedBuffer, savedAt: 20 });
    const reloadedBook = await loadWorkbook();
    const reloadedLinks = await loadLinks();
    expect(reloadedBook?.fileName).toBe('updated.xlsx');
    const renamed = parseWorkbook(reloadedBook!.buffer, reloadedBook!.fileName, 'upload');
    const renamedDerived = deriveFrom(renamed, reloadedLinks);
    expect(renamedDerived.matchByNameKey[nameKey]).toMatchObject({ status: 'confirmed', catalogId: '100001' });
    expect(renamedDerived.staleLinkKeys).toEqual([]);

    const deleted = parse([
      ['Наименование материалов', 'Штрих-код'],
      ['Прочая позиция', '200002'],
    ]);
    useWarehouseStore.setState({ parsed: deleted, links: link, ...deriveFrom(deleted, link) });

    expect(useWarehouseStore.getState().staleLinkKeys).toEqual([nameKey]);
    expect(useWarehouseStore.getState().matchByNameKey[nameKey]?.catalogId).toBeNull();
    const adapted = adaptPositions(deleted.positions, useWarehouseStore.getState().matchByNameKey, deleted.catalog);
    expect(adapted[0]?.nomenclatureId).toBeNull();
    expect(summarizeWarehouse(buildIndex(adapted)).occupied).toBe(1);

    useWarehouseStore.getState().pruneStaleLinks();
    await Promise.resolve();
    expect(useWarehouseStore.getState().staleLinkKeys).toEqual([]);
    expect(await loadLinks()).toEqual({});
  });

  it('decrements warning and unresolved counts after confirming a previously missing match', () => {
    const parsed = parse([
      ['Наименование материалов', 'Штрих-код'],
      ['Молоток', '100001'],
    ]);
    const nameKey = parsed.positions[0]!.nameKey;
    useWarehouseStore.setState({ parsed, ...deriveFrom(parsed, {}) });

    expect(calculateReportCounts(parsed, useWarehouseStore.getState().matchByNameKey)).toMatchObject({
      warnings: 1,
      unresolved: 1,
    });

    useWarehouseStore.getState().confirmLink(nameKey, '100001');
    expect(calculateReportCounts(parsed, useWarehouseStore.getState().matchByNameKey)).toMatchObject({
      warnings: 0,
      unresolved: 0,
    });
  });
});
