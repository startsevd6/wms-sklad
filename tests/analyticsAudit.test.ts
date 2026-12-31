import * as XLSX from 'xlsx';
import { describe, expect, it } from 'vitest';
import {
  buildIndex,
  findFragmentation,
  summarizeWarehouse,
  suggestSlot,
  type PositionLike,
} from '../src/domain/analytics';
import { computeOperationalKpis } from '../src/domain/reports';
import type { DerivedPosition, WarehouseEvent } from '../src/domain/events';
import { parseWorkbook } from '../src/features/import/parseWorkbook';

const position = (id: string, rack: string, shelf: string, slot: number, name = 'Товар'): PositionLike => ({
  id,
  address: `${rack}-${shelf}-${String(slot).padStart(2, '0')}`,
  rack,
  shelf,
  slot,
  name,
  barcode: '',
  quantity: 1,
  nomenclatureId: null,
  category: null,
});

function parseCatalogRows(catalogRows: (string | number | null)[][]) {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    [null, 1, null, null, null],
    [null, 'Коробка', '№', 'Наименование', 'Кол'],
    ['A', null, 1, 'Ёлочный товар', 3],
  ]), 'Sklad');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(catalogRows), 'Номенклатура');
  const buffer = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  return parseWorkbook(buffer, 'audit.xlsx', 'upload');
}

describe('analytics audit boundaries', () => {
  it('empty warehouse has zero fill and no fragmentation or placement exception', () => {
    const index = buildIndex([]);
    const summary = summarizeWarehouse(index);
    expect(summary.occupied).toBe(0);
    expect(summary.fillPercent).toBe(0);
    expect(summary.totalSlots).toBeGreaterThan(0);
    expect(findFragmentation(index)).toEqual([]);
    expect(suggestSlot(index, 'Новый товар', { workRacks: ['01'], shelvesOf: () => ['A'] }).primary?.address)
      .toBe('01-A-01');
  });

  it('counts out-of-grid positions as unplaced and excludes them from occupancy and fragmentation', () => {
    const index = buildIndex([
      position('valid-1', '01', 'A', 1, 'Один товар'),
      position('valid-2', '01', 'A', 3, 'Один товар'),
      position('bad-rack', '15', 'A', 2, 'Один товар'),
      position('bad-slot', '01', 'A', 33, 'Один товар'),
    ]);
    expect(index.placedCount).toBe(2);
    expect(index.unplacedCount).toBe(2);
    expect(summarizeWarehouse(index).occupied).toBe(2);
    expect(findFragmentation(index)[0]).toMatchObject({ clusters: 2, severity: 'low' });
  });

  it('clamps invalid slot counts to a safe one-slot request', () => {
    const index = buildIndex([]);
    for (const slotsNeeded of [Number.NaN, Number.NEGATIVE_INFINITY]) {
      const result = suggestSlot(index, 'Новый товар', {
        slotsNeeded,
        workRacks: ['01'],
        shelvesOf: () => ['A'],
      });
      expect(result.primary?.addresses).toEqual(['01-A-01']);
    }
  });
});

describe('manager KPI audit', () => {
  const now = Date.parse('2026-12-31T12:00:00Z');
  const inventory = (id: string, ts: number, fact: number): WarehouseEvent => ({
    id, ts, operator: 'Оператор', type: 'INVENTORY', at: '04-A-01', itemKey: 'item-1',
    itemName: 'Товар', plan: 5, fact,
  });
  const issue = (id: string, ts: number): WarehouseEvent => ({
    id, ts, operator: 'Оператор', type: 'ISSUE', at: '04-A-01', itemKey: 'item-1',
    itemName: 'Товар', quantity: 1, sessionId: 'active-pick',
  });

  it('uses the newest check by timestamp and ignores future journal rows', () => {
    const events = [
      inventory('newest', now - 60_000, 4),
      inventory('older-but-later-in-array', now - 120_000, 5),
      inventory('future', now + 60_000, 5),
    ];
    const positions = [{ address: '04-A-01', itemKey: 'item-1', quantity: 5 }] as DerivedPosition[];
    const kpis = computeOperationalKpis(events, positions, now);
    expect(kpis.inventoryChecks).toBe(1);
    expect(kpis.inventoryAccuracy).toBe(0);
    expect(kpis.checkedPositions).toBe(1);
    expect(kpis.last7Days.INVENTORY).toBe(2);
  });

  it('calculates speed from active issue rows; an undone journal row is absent and cannot stretch the session', () => {
    const events = [issue('active-1', now - 120_000), issue('active-2', now - 60_000)];
    const kpis = computeOperationalKpis(events, [], now);
    expect(kpis.avgPickSecondsPerLine).toBe(60);
    expect(kpis.issuedUnits30Days).toBe(2);
    expect(kpis.last7Days.ISSUE).toBe(2);
  });
});

describe('source quality and catalog matching audit', () => {
  it('matches ё and е as the same name', () => {
    const parsed = parseCatalogRows([
      ['Наименование материалов', 'Штрих-код'],
      ['Елочный товар', '123456'],
    ]);
    expect(parsed.positions[0]?.nameKey).toBe('елочный товар');
    expect(parsed.baseMatches['елочный товар']?.status).toBe('auto');
    expect(parsed.baseMatches['елочный товар']?.candidates[0]?.catalogId).toBe('123456');
  });

  it('reports duplicate barcodes and leaves an equal catalog match for review', () => {
    const parsed = parseCatalogRows([
      ['Наименование материалов', 'Штрих-код'],
      ['Елочный товар', '123456'],
      ['Елочный товар', '123456'],
    ]);
    expect(parsed.issues.some((issue) => issue.kind === 'duplicate_barcode')).toBe(true);
    expect(parsed.baseMatches['елочный товар']?.status).toBe('suggested');
    expect(parsed.issues.some((issue) => issue.kind === 'weak_match' && issue.nameKey === 'елочный товар')).toBe(true);
  });
});
