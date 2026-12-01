import { describe, expect, it } from 'vitest';
import {
  applyEvents,
  itemRefOf,
  newItemRef,
  type WarehouseEvent,
} from '../src/domain/events';
import type { PositionLike } from '../src/domain/analytics';

const basePosition = (overrides: Partial<PositionLike> = {}): PositionLike => ({
  id: 'base-1',
  rack: '04',
  shelf: 'A',
  slot: 1,
  name: 'Коммутатор',
  barcode: '4600001',
  quantity: 10,
  nomenclatureId: null,
  category: 'Сетевое оборудование',
  ...overrides,
});

const event = <T extends WarehouseEvent>(value: T): T => value;

const receive = (id: string, to: string, quantity: number, name = 'Коммутатор') =>
  event({
    id, ts: 1, operator: 'test', type: 'RECEIVE',
    to, item: newItemRef(name, '4600001'), quantity,
  });

const move = (
  id: string,
  from: string,
  to: string,
  itemKey: string,
  quantity: number,
) =>
  event({
    id, ts: 1, operator: 'test', type: 'MOVE',
    from, to, itemKey, itemName: 'Коммутатор', quantity,
  });

const adjust = (id: string, at: string, itemKey: string, delta: number) =>
  event({
    id, ts: 1, operator: 'test', type: 'ADJUST',
    at, itemKey, itemName: 'Коммутатор', delta,
    reason: delta < 0 ? 'WRITE_OFF' : 'CORRECTION',
  });

const inventory = (id: string, at: string, itemKey: string, plan: number, fact: number) =>
  event({
    id, ts: 1, operator: 'test', type: 'INVENTORY',
    at, itemKey, itemName: 'Коммутатор', plan, fact,
  });

describe('Event Sourcing: applyEvents()', () => {
  it('принимает новый товар в свободную ячейку', () => {
    const snap = applyEvents([], [receive('r1', '04-A-02', 5)]);
    expect(snap.rejected).toHaveLength(0);
    expect(snap.positions).toHaveLength(1);
    expect(snap.positions[0]).toMatchObject({
      address: '04-A-02', quantity: 5, origin: 'event', touchedBy: 'r1',
    });
  });

  it('увеличивает остаток при приёмке того же товара в ту же ячейку', () => {
    const snap = applyEvents([basePosition()], [receive('r1', '04-A-01', 5)]);
    expect(snap.positions).toHaveLength(1);
    expect(snap.positions[0]?.quantity).toBe(15);
    expect(snap.positions[0]?.touchedBy).toBe('r1');
  });

  it('отклоняет приёмку другого товара в занятую ячейку', () => {
    const snap = applyEvents([basePosition()], [receive('r1', '04-A-01', 2, 'Маршрутизатор')]);
    expect(snap.rejected).toHaveLength(1);
    expect(snap.positions[0]?.quantity).toBe(10);
  });

  it('отклоняет неверный адрес и неположительное количество приёмки', () => {
    const snap = applyEvents([], [
      receive('r1', '15-A-01', 2),
      receive('r2', '04-A-02', 0),
      receive('r3', '04-A-03', Number.NaN),
    ]);
    expect(snap.rejected).toHaveLength(3);
    expect(snap.positions).toHaveLength(0);
  });

  it('перемещает часть остатка, сохраняя исходную позицию', () => {
    const base = basePosition();
    const snap = applyEvents([base], [move('m1', '04-A-01', '04-A-02', itemRefOf(base).key, 4)]);
    expect(snap.rejected).toHaveLength(0);
    expect(snap.byAddress.get('04-A-01')?.[0]?.quantity).toBe(6);
    expect(snap.byAddress.get('04-A-02')?.[0]).toMatchObject({
      quantity: 4, origin: 'event', touchedBy: 'm1',
    });
  });

  it('перемещает весь остаток и сохраняет идентификатор позиции', () => {
    const base = basePosition();
    const snap = applyEvents([base], [move('m1', '04-A-01', '04-A-02', itemRefOf(base).key, 10)]);
    expect(snap.positions).toHaveLength(1);
    expect(snap.positions[0]).toMatchObject({
      id: 'base-1', address: '04-A-02', quantity: 10, origin: 'excel', touchedBy: 'm1',
    });
  });

  it('объединяет перемещаемое количество с таким же товаром в целевой ячейке', () => {
    const source = basePosition({ slot: 1, quantity: 10 });
    const target = basePosition({ id: 'base-2', slot: 2, quantity: 3 });
    const snap = applyEvents([source, target], [
      move('m1', '04-A-01', '04-A-02', itemRefOf(source).key, 10),
    ]);
    expect(snap.positions).toHaveLength(1);
    expect(snap.positions[0]).toMatchObject({ address: '04-A-02', quantity: 13 });
  });

  it('отклоняет перемещение сверх остатка, в занятую ячейку и в ту же ячейку', () => {
    const base = basePosition();
    const key = itemRefOf(base).key;
    const occupied = basePosition({ id: 'other', slot: 2, name: 'Маршрутизатор' });
    const snap = applyEvents([base, occupied], [
      move('m1', '04-A-01', '04-A-03', key, 11),
      move('m2', '04-A-01', '04-A-02', key, 2),
      move('m3', '04-A-01', '04-A-01', key, 2),
    ]);
    expect(snap.rejected).toHaveLength(3);
    expect(snap.positions.find((p) => p.address === '04-A-01')?.quantity).toBe(10);
    expect(snap.positions.find((p) => p.address === '04-A-02')?.name).toBe('Маршрутизатор');
  });

  it('списывает часть остатка и удаляет позицию при списании в ноль', () => {
    const base = basePosition();
    const key = itemRefOf(base).key;
    const snap = applyEvents([base], [
      adjust('a1', '04-A-01', key, -4),
      adjust('a2', '04-A-01', key, -6),
    ]);
    expect(snap.rejected).toHaveLength(0);
    expect(snap.positions).toHaveLength(0);
  });

  it('применяет положительную корректировку и отклоняет списание сверх остатка', () => {
    const base = basePosition();
    const key = itemRefOf(base).key;
    const snap = applyEvents([base], [
      adjust('a1', '04-A-01', key, 2),
      adjust('a2', '04-A-01', key, -20),
    ]);
    expect(snap.positions[0]?.quantity).toBe(12);
    expect(snap.positions[0]?.touchedBy).toBe('a1');
    expect(snap.rejected).toHaveLength(1);
  });

  it('инвентаризация фиксирует совпадение, корректирует расхождение и удаляет нулевой остаток', () => {
    const base = basePosition();
    const key = itemRefOf(base).key;
    const snap = applyEvents([base], [
      inventory('i1', '04-A-01', key, 10, 10),
      inventory('i2', '04-A-01', key, 10, 7),
    ]);
    expect(snap.positions[0]).toMatchObject({ quantity: 7, touchedBy: 'i2' });

    const zero = applyEvents(snap.positions, [inventory('i3', '04-A-01', key, 7, 0)]);
    expect(zero.positions).toHaveLength(0);
  });

  it('отклоняет отрицательный фактический остаток и не меняет базовые данные', () => {
    const base = basePosition();
    const key = itemRefOf(base).key;
    const snap = applyEvents([base], [inventory('i1', '04-A-01', key, 10, -1)]);
    expect(snap.rejected).toHaveLength(1);
    expect(snap.positions[0]?.quantity).toBe(10);
    expect(base.quantity).toBe(10);
  });

  it('не применяет ошибочное событие и продолжает воспроизведение следующих событий', () => {
    const base = basePosition();
    const key = itemRefOf(base).key;
    const snap = applyEvents([base], [
      adjust('bad', '04-A-01', key, -100),
      adjust('good', '04-A-01', key, -2),
    ]);
    expect(snap.rejected.map((r) => r.event.id)).toEqual(['bad']);
    expect(snap.positions[0]?.quantity).toBe(8);
  });
});
