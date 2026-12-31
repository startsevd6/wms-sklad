import { describe, expect, it } from 'vitest';
import type { WarehouseEvent } from '../src/domain/events';
import type { ParsedWorkbook, Position } from '../src/domain/types';
import { calculateReportCounts } from '../src/store/selectors';
import { deriveFrom } from '../src/store/derive';
import { getEffectiveSnapshot } from '../src/store/effective';
import { useOperationsStore } from '../src/store/operationsStore';
import { useWarehouseStore } from '../src/store/warehouseStore';

function makePositions(count: number): Position[] {
  return Array.from({ length: count }, (_, index) => {
    const rack = Math.floor(index / (13 * 32)) + 1;
    const shelfIndex = Math.floor((index % (13 * 32)) / 32);
    const slot = (index % 32) + 1;
    const rackText = String(rack).padStart(2, '0');
    const shelf = String.fromCharCode(65 + shelfIndex) as Position['shelf'];
    const address = `${rackText}-${shelf}-${String(slot).padStart(2, '0')}`;
    return {
      address,
      rack,
      shelf,
      slot,
      boxLabel: null,
      name: 'Test item',
      nameKey: 'test item',
      qtyRaw: '10',
      qtyMin: 10,
      qtyMax: 10,
      unit: null,
      src: { sheet: 'Positions', nameCell: 'A1', qtyCell: 'B1', slotCell: 'C1', boxCell: null },
    };
  });
}

function makeIssue(index: number) {
  return {
    id: `issue-${index}`,
    kind: index % 2 === 0 ? 'no_match' as const : 'qty_missing' as const,
    severity: (['error', 'warning', 'info'] as const)[index % 3]!,
    subject: `Item ${index}`,
    message: 'Test issue',
    nameKey: null,
    addresses: [],
    cells: [],
  };
}

describe('store immutability and scale', () => {
  it('keeps 3,000 source positions and 1,000 journal events unchanged across derived calculations', () => {
    const positions = makePositions(3_000).map((position) => Object.freeze({
      ...position,
      src: Object.freeze(position.src),
    }));
    const issues = Array.from({ length: 1_000 }, (_, index) => {
      const issue = makeIssue(index);
      return Object.freeze({
        ...issue,
        addresses: Object.freeze(issue.addresses),
        cells: Object.freeze(issue.cells),
      });
    });
    const parsed = Object.freeze({
      positions: Object.freeze(positions),
      catalog: Object.freeze([]),
      catalogById: Object.freeze({}),
      baseMatches: Object.freeze({}),
      issues: Object.freeze(issues),
      embeddedEvents: Object.freeze([]),
    }) as unknown as ParsedWorkbook;
    const links = Object.freeze({});
    const events = positions.slice(0, 1_000).map((position, index) => Object.freeze({
      id: `issue-event-${index}`,
      ts: index,
      operator: 'test',
      type: 'ISSUE' as const,
      at: position.address,
      itemKey: 't:test item',
      itemName: position.name,
      quantity: 1,
    }));
    const frozenEvents = Object.freeze(events) as unknown as WarehouseEvent[];

    const derived = deriveFrom(parsed, links);
    expect(derived.searchIndex.search('01-A-01')).toContainEqual({ address: '01-A-01', score: 1 });
    expect(derived.staleLinkKeys).toEqual([]);
    expect(calculateReportCounts(parsed, {})).toEqual({ errors: 334, warnings: 333, infos: 333, unresolved: 500 });

    useWarehouseStore.setState({ parsed, matchByNameKey: derived.matchByNameKey });
    useOperationsStore.setState({ events: frozenEvents, journalBlocked: false });
    const snapshot = getEffectiveSnapshot();
    const cachedSnapshot = getEffectiveSnapshot();

    expect(cachedSnapshot).toBe(snapshot);
    expect(snapshot.rejected).toEqual([]);
    expect(snapshot.positions).toHaveLength(3_000);
    expect(snapshot.positions.slice(0, 1_000).every((position) => position.quantity === 9)).toBe(true);
    expect(snapshot.positions.slice(1_000).every((position) => position.quantity === 10)).toBe(true);
    expect(positions.every((position) => position.qtyMin === 10)).toBe(true);
    expect(frozenEvents).toHaveLength(1_000);
  });
});
