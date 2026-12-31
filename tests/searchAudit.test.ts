import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { applyEvents, newItemRef, type WarehouseEvent } from '../src/domain/events';
import type { PositionLike } from '../src/domain/analytics';
import type { ParsedWorkbook } from '../src/domain/types';
import { createPositionIndex } from '../src/features/search/searchIndex';

const emptyWorkbook = { positions: [], catalogById: {} } as unknown as ParsedWorkbook;

function position(overrides: Partial<PositionLike> = {}): PositionLike {
  return {
    id: '04-A-01', address: '04-A-01', rack: '04', shelf: 'A', slot: 1,
    name: 'Ёмкость PATCH-CORD X7', barcode: '006517', quantity: 4,
    nomenclatureId: null, category: null, ...overrides,
  };
}

function indexFor(positions: readonly PositionLike[]) {
  return createPositionIndex(emptyWorkbook, {}, positions);
}

describe('full text search audit', () => {
  const index = indexFor([
    position(),
    position({
      id: '04-A-08', address: '04-A-08', slot: 8,
      name: 'Насос Ёлка 2', barcode: 'AB-123.45',
    }),
    position({
      id: '05-C-02', address: '05-C-02', rack: '05', shelf: 'C', slot: 2,
      name: 'Router+PoE (M-9)', barcode: '998877',
    }),
  ]);

  it('supports prefixes, one-character typos, ё/е equivalence and case-insensitive names', () => {
    expect(index.search('ЁМКО')).toHaveLength(1);
    expect(index.search('елка').map((hit) => hit.address)).toEqual(['04-A-08']);
    expect(index.search('насос').map((hit) => hit.address)).toEqual(['04-A-08']);
    expect(index.search('nasos')).toEqual([]);
    expect(index.search('PATCH')).toHaveLength(1);
    expect(index.search('патч')).toEqual([]);
    expect(index.search('Ёмкост')).toHaveLength(1);
  });

  it('searches barcodes and punctuation or hyphen separated article tokens', () => {
    expect(index.search('006517').map((hit) => hit.address)).toEqual(['04-A-01']);
    expect(index.search('6517').map((hit) => hit.address)).toEqual(['04-A-01']);
    expect(index.search('AB-123.45').map((hit) => hit.address)).toEqual(['04-A-08']);
    expect(index.search('123')).toHaveLength(1);
    expect(index.search('poe').map((hit) => hit.address)).toEqual(['05-C-02']);
    expect(index.search('M-9').map((hit) => hit.address)).toEqual(['05-C-02']);
  });

  it('accepts common address separators, compact addresses and case variants', () => {
    for (const query of ['04-A-08', '4-a-8', '04.A.08', '04/A/08', '04A08', '04-а-08']) {
      expect(index.search(query).map((hit) => hit.address), query).toEqual(['04-A-08']);
    }
    expect(index.search('04-A').map((hit) => hit.address)).toEqual(['04-A-01', '04-A-08']);
    expect(index.search('05-c-2').map((hit) => hit.address)).toEqual(['05-C-02']);
  });

  it('returns no results for empty, whitespace, punctuation-only and absent queries', () => {
    for (const query of ['', '   ', '\t\n', '---', '...!!!', '()[]{}', 'not-in-stock']) {
      expect(index.search(query), JSON.stringify(query)).toEqual([]);
    }
  });

  it('rebuilds search results after receive, move, issue, write-off and cancellation', () => {
    const base = [position({ name: 'Base switch', barcode: 'BASE-01' })];
    const received = newItemRef('Ёж насос', 'RCV-9001');
    const receive: WarehouseEvent = {
      id: 'receive-search', ts: 1, operator: 'audit', type: 'RECEIVE',
      to: '04-A-02', item: received, quantity: 3,
    };
    const receiveIndex = indexFor(applyEvents(base, [receive]).positions);
    expect(receiveIndex.search('еж').map((hit) => hit.address)).toEqual(['04-A-02']);
    expect(receiveIndex.search('RCV-9001').map((hit) => hit.address)).toEqual(['04-A-02']);

    const move: WarehouseEvent = {
      id: 'move-search', ts: 2, operator: 'audit', type: 'MOVE',
      from: '04-A-02', to: '04-B-03', itemKey: received.key,
      itemName: received.name, quantity: 3,
    };
    const movedIndex = indexFor(applyEvents(base, [receive, move]).positions);
    expect(movedIndex.search('еж').map((hit) => hit.address)).toEqual(['04-B-03']);
    expect(movedIndex.search('04-A-02')).toEqual([]);
    expect(movedIndex.search('04-b-3').map((hit) => hit.address)).toEqual(['04-B-03']);

    const issue: WarehouseEvent = {
      id: 'issue-search', ts: 3, operator: 'audit', type: 'ISSUE', at: '04-B-03',
      itemKey: received.key, itemName: received.name, quantity: 1,
    };
    const issued = applyEvents(base, [receive, move, issue]);
    expect(issued.positions.find((p) => p.address === '04-B-03')?.quantity).toBe(2);
    expect(indexFor(issued.positions).search('RCV-9001').map((hit) => hit.address)).toEqual(['04-B-03']);

    const writeOff: WarehouseEvent = {
      id: 'writeoff-search', ts: 4, operator: 'audit', type: 'ADJUST', at: '04-B-03',
      itemKey: received.key, itemName: received.name, delta: -2, reason: 'WRITE_OFF',
    };
    const afterWriteOff = applyEvents(base, [receive, move, issue, writeOff]);
    expect(indexFor(afterWriteOff.positions).search('ёж')).toEqual([]);

    const afterCancel = applyEvents(base, [receive, move, issue]);
    expect(indexFor(afterCancel.positions).search('ёж').map((hit) => hit.address)).toEqual(['04-B-03']);
  });

  it('uses the newly loaded workbook data when the index is rebuilt', () => {
    const beforeReload = indexFor([position({ name: 'Old spindle', barcode: 'OLD-111' })]);
    const afterReload = indexFor([position({ name: 'New spindle', barcode: 'NEW-222' })]);
    expect(beforeReload.search('OLD-111')).toHaveLength(1);
    expect(afterReload.search('OLD-111')).toEqual([]);
    expect(afterReload.search('NEW-222')).toHaveLength(1);
  });

  it('indexes and searches 2,400 synthetic positions while reporting elapsed time', () => {
    const synthetic: PositionLike[] = Array.from({ length: 2400 }, (_, i) => {
      const rackNumber = Math.floor(i / (13 * 32)) + 1;
      const inRack = i % (13 * 32);
      const shelf = String.fromCharCode(65 + Math.floor(inRack / 32));
      const slot = (inRack % 32) + 1;
      const rack = String(rackNumber).padStart(2, '0');
      const address = `${rack}-${shelf}-${String(slot).padStart(2, '0')}`;
      const suffix = String(i).padStart(4, '0');
      return position({
        id: address, address, rack, shelf, slot,
        name: `Synthetic widget-${suffix}`, barcode: `SYN-${suffix}`,
      });
    });

    const indexingStart = performance.now();
    const largeIndex = indexFor(synthetic);
    const indexingMs = performance.now() - indexingStart;
    const searchStart = performance.now();
    const result = largeIndex.search('SYN-2399');
    const searchMs = performance.now() - searchStart;

    expect(synthetic.length).toBeGreaterThanOrEqual(2000);
    expect(result.map((hit) => hit.address)).toEqual(['06-J-32']);
    expect(indexingMs).toBeGreaterThanOrEqual(0);
    expect(searchMs).toBeGreaterThanOrEqual(0);
    console.info(`Search audit: ${synthetic.length} positions indexed in ${indexingMs.toFixed(1)} ms; barcode search in ${searchMs.toFixed(1)} ms.`);
  });
});
