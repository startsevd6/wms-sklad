import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { PositionLike } from '../src/domain/analytics';
import {
  adjustmentDelta,
  applyEvents,
  itemRefOf,
  newItemRef,
  validateEvent,
  type DerivedPosition,
  type WarehouseEvent,
} from '../src/domain/events';
import { filterEvents } from '../src/domain/history';
import { InventoryPanel } from '../src/features/operations/InventoryPanel';
import { inventoryDeviceMismatch } from '../src/features/operations/inventoryValidation';

const inventoryDevices = vi.hoisted(() => [
  { address: '03-A-01', catalogId: null },
  { address: '03-A-01', catalogId: null },
]);

vi.mock('../src/store/equipmentStore', () => ({
  useEquipmentStore: (selector: (state: { devices: typeof inventoryDevices }) => unknown) =>
    selector({ devices: inventoryDevices }),
}));

const position = (address: string, name: string, quantity: number): PositionLike => {
  const [rack, shelf, slot] = address.split('-');
  return {
    id: `p-${address}`,
    address,
    rack: rack!,
    shelf: shelf!,
    slot: Number(slot),
    name,
    barcode: '',
    quantity,
    nomenclatureId: null,
    category: null,
  };
};

const event = <T extends WarehouseEvent,>(value: T): T => value;

describe('journal filters', () => {
  const start = new Date('2026-12-30T00:00:00').getTime();
  const end = new Date('2026-12-30T23:59:59.999').getTime();
  const events: WarehouseEvent[] = [
    event({
      id: 'before', ts: start - 1, operator: 'Иванов', type: 'ADJUST',
      at: '03-A-01', itemKey: 'item', itemName: 'Кабель', delta: 1, reason: 'CORRECTION',
    }),
    event({
      id: 'start', ts: start, operator: 'Ёлкин', type: 'RECEIVE',
      to: '03-A-01', item: newItemRef('Берёза', ''), quantity: 1,
    }),
    event({
      id: 'end', ts: end, operator: 'Петров', type: 'ISSUE',
      at: '03-A-01', itemKey: 'item', itemName: 'Кабель', quantity: 1,
    }),
    event({
      id: 'after', ts: end + 1, operator: 'Иванов', type: 'INVENTORY',
      at: '03-A-01', itemKey: 'item', itemName: 'Кабель', plan: 1, fact: 1,
    }),
  ];

  it('includes both ends of a date range and excludes events just outside it', () => {
    expect(filterEvents(events, { from: '2026-12-30', to: '2026-12-30' }).map((e) => e.id))
      .toEqual(['start', 'end']);
    expect(filterEvents(events, { from: '2026-12-30' }).map((e) => e.id))
      .toEqual(['start', 'end', 'after']);
    expect(filterEvents(events, { to: '2026-12-30' }).map((e) => e.id))
      .toEqual(['before', 'start', 'end']);
  });

  it('returns no matches for an inverted range and keeps empty filters unrestricted', () => {
    expect(filterEvents(events, { from: '2026-12-31', to: '2026-12-30' })).toEqual([]);
    expect(filterEvents(events, { type: '', text: '  ', from: '', to: '' })).toEqual(events);
    expect(filterEvents(events, {})).toEqual(events);
  });

  it('combines type and text filters and treats ё and е as equivalent', () => {
    expect(filterEvents(events, { type: 'RECEIVE', text: 'елкин' }).map((e) => e.id)).toEqual(['start']);
    expect(filterEvents(events, { text: 'береза' }).map((e) => e.id)).toEqual(['start']);
    expect(filterEvents(events, { text: 'берёза' }).map((e) => e.id)).toEqual(['start']);
  });
});

describe('operation form validation', () => {
  const snapshot = applyEvents([position('03-A-01', 'Коммутатор', 10)], []);
  const item = itemRefOf(snapshot.positions[0]!);
  const base = { id: 'test', ts: 1, operator: 'Оператор' };
  const receive = (quantity: number) => event<WarehouseEvent>({
    ...base, type: 'RECEIVE', to: '03-A-02', item: newItemRef('Коммутатор', ''), quantity,
  });
  const issue = (quantity: number) => event<WarehouseEvent>({
    ...base, type: 'ISSUE', at: '03-A-01', itemKey: item.key, itemName: item.name, quantity,
  });
  const adjust = (delta: number) => event<WarehouseEvent>({
    ...base, type: 'ADJUST', at: '03-A-01', itemKey: item.key, itemName: item.name,
    delta, reason: delta < 0 ? 'WRITE_OFF' : 'CORRECTION',
  });
  const inventory = (fact: number) => event<WarehouseEvent>({
    ...base, type: 'INVENTORY', at: '03-A-01', itemKey: item.key, itemName: item.name,
    plan: 10, fact,
  });
  const valid = (candidate: WarehouseEvent, positions: readonly DerivedPosition[] = snapshot.positions) =>
    validateEvent(positions, candidate) === null;

  it('rejects zero and negative receive quantities while allowing fractional stock units', () => {
    expect(valid(receive(0), [])).toBe(false);
    expect(valid(receive(-1), [])).toBe(false);
    expect(valid(receive(0.5), [])).toBe(true);
  });

  it('rejects nonpositive or overstock issues and permits a fractional partial issue', () => {
    expect(valid(issue(0))).toBe(false);
    expect(valid(issue(-1))).toBe(false);
    expect(valid(issue(10.01))).toBe(false);
    expect(valid(issue(0.5))).toBe(true);
  });

  it('requires positive write-off input, prevents overdraw, and allows signed corrections', () => {
    expect(adjustmentDelta('WRITE_OFF', 0)).toBeNull();
    expect(adjustmentDelta('WRITE_OFF', -1)).toBeNull();
    expect(adjustmentDelta('WRITE_OFF', 0.5)).toBe(-0.5);
    expect(valid(adjust(-10.01))).toBe(false);
    expect(valid(adjust(-0.5))).toBe(true);
    expect(valid(adjust(0.5))).toBe(true);
  });

  it('allows a zero or fractional inventory count, and rejects a negative count', () => {
    expect(valid(inventory(0))).toBe(true);
    expect(valid(inventory(-0.1))).toBe(false);
    expect(valid(inventory(2.5))).toBe(true);
  });
});

describe('inventory device count hint', () => {
  it('flags a mismatch and leaves matching or unknown stock unflagged', () => {
    expect(inventoryDeviceMismatch(2, 3)).toBe(true);
    expect(inventoryDeviceMismatch(3, 3)).toBe(false);
    expect(inventoryDeviceMismatch(2, 0)).toBe(false);
    expect(inventoryDeviceMismatch(0, 3)).toBe(false);
  });

  it('renders the mismatch hint in InventoryPanel for linked devices', () => {
    const snapshot = applyEvents([position('03-A-01', 'Коммутатор', 3)], []);
    const markup = renderToStaticMarkup(createElement(InventoryPanel, {
      snapshot,
      operator: 'Тест',
      notify: () => {},
    }));

    expect(markup).toContain('class="tone-warn op-dev-count"');
    expect(markup).toContain('устройств: 2 ≠ остаток');
    expect(markup).toContain('Инвентаризация их не меняет');
  });
});
