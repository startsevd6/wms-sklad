import { describe, expect, it } from 'vitest';
import { applyEvents, newItemRef, type DerivedPosition, type WarehouseEvent } from '../src/domain/events';
import type { PositionLike } from '../src/domain/analytics';
import { filterEvents, eventsForCell, eventsForItem, lastCheckMap } from '../src/domain/history';
import { planPicking, resolveItem } from '../src/domain/picking';
import { computeOperationalKpis } from '../src/domain/reports';
import { submitEvent } from '../src/store/effective';

const pos = (address: string, name: string, quantity: number, barcode = ''): PositionLike => {
  const [rack, shelf, slot] = address.split('-');
  return {
    id: `p-${address}`, address, rack: rack!, shelf: shelf!, slot: Number(slot), name, barcode,
    quantity, nomenclatureId: null, category: null,
  };
};

const derive = (list: PositionLike[]): DerivedPosition[] => applyEvents(list, []).positions;

const ev = <T extends WarehouseEvent>(value: T): T => value;
const issue = (id: string, at: string, itemKey: string, quantity: number, extra: object = {}) =>
  ev({ id, ts: 1, operator: 'Иванов', type: 'ISSUE', at, itemKey, itemName: 'Болт М6', quantity, ...extra } as WarehouseEvent);

describe('выдача (ISSUE)', () => {
  const base = [pos('04-A-01', 'Болт М6', 10), pos('04-A-02', 'Гайка М6', 0)];
  const key = derive(base).find((p) => p.address === '04-A-01')!.itemKey;
  const keyUnknown = derive(base).find((p) => p.address === '04-A-02')!.itemKey;

  it('частичная выдача уменьшает остаток', () => {
    const snap = applyEvents(base, [issue('i1', '04-A-01', key, 4)]);
    expect(snap.rejected).toHaveLength(0);
    expect(snap.byAddress.get('04-A-01')?.[0]?.quantity).toBe(6);
  });

  it('выдача всего остатка освобождает ячейку', () => {
    const snap = applyEvents(base, [issue('i1', '04-A-01', key, 10)]);
    expect(snap.byAddress.get('04-A-01') ?? []).toHaveLength(0);
  });

  it('нельзя выдать больше, чем есть', () => {
    const snap = applyEvents(base, [issue('i1', '04-A-01', key, 11)]);
    expect(snap.rejected).toHaveLength(1);
    expect(snap.rejected[0]!.reason).toMatch(/только 10/);
    expect(snap.byAddress.get('04-A-01')?.[0]?.quantity).toBe(10);
  });

  it('нельзя выдать из ячейки с неизвестным количеством — нужна инвентаризация', () => {
    const snap = applyEvents(base, [issue('i1', '04-A-02', keyUnknown, 1)]);
    expect(snap.rejected[0]?.reason).toMatch(/инвентаризац/i);
  });

  it('отклоняет нулевое количество и некорректный адрес', () => {
    const snap = applyEvents(base, [issue('i1', '04-A-01', key, 0), issue('i2', '99-Z-99', key, 1)]);
    expect(snap.rejected).toHaveLength(2);
  });
});

describe('оператор обязателен', () => {
  it('submitEvent не принимает операцию без оператора', () => {
    const res = submitEvent({
      type: 'RECEIVE', to: '04-A-01', item: newItemRef('Болт', ''), quantity: 1, operator: '   ',
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/оператор/i);
  });
});

describe('поиск товара для выдачи (resolveItem)', () => {
  const positions = derive([
    pos('04-A-01', 'Болт М6 оцинкованный', 10, '111'),
    pos('04-A-02', 'Болт М8 оцинкованный', 10, '222'),
    pos('04-A-03', 'Патч-корд 3м', 5, '333'),
  ]);

  it('по штрихкоду, точному названию и однозначной части названия', () => {
    expect(resolveItem(positions, '333')).toMatchObject({ ok: true, name: 'Патч-корд 3м' });
    expect(resolveItem(positions, 'болт м6 оцинкованный')).toMatchObject({ ok: true, name: 'Болт М6 оцинкованный' });
    expect(resolveItem(positions, 'патч')).toMatchObject({ ok: true, name: 'Патч-корд 3м' });
  });

  it('при неоднозначности просит уточнить, при отсутствии — сообщает', () => {
    const amb = resolveItem(positions, 'болт');
    expect(amb.ok).toBe(false);
    if (!amb.ok) expect(amb.error).toMatch(/уточните/i);
    const none = resolveItem(positions, 'ножницы');
    expect(none.ok).toBe(false);
    if (!none.ok) expect(none.error).toMatch(/не найден/i);
  });
});

describe('комплектация (planPicking)', () => {
  const line = (positions: DerivedPosition[], name: string, quantity: number) => {
    const p = positions.find((x) => x.name === name)!;
    return { itemKey: p.itemKey, itemName: name, quantity };
  };

  it('одна ячейка покрывает всё — берём ту, где товара меньше всего', () => {
    const positions = derive([pos('03-A-05', 'Болт', 50), pos('03-A-01', 'Болт', 8), pos('04-B-01', 'Болт', 20)]);
    const plan = planPicking(positions, [line(positions, 'Болт', 7)]);
    expect(plan.tasks).toHaveLength(1);
    expect(plan.tasks[0]).toMatchObject({ address: '03-A-01', take: 7, remainder: 1 });
    expect(plan.shortages).toEqual([]);
  });

  it('если одной ячейки мало — берём из самых полных и сортируем задания по обходу', () => {
    const positions = derive([pos('05-A-01', 'Болт', 5), pos('03-A-09', 'Болт', 8), pos('04-A-02', 'Болт', 3)]);
    const plan = planPicking(positions, [line(positions, 'Болт', 12)]);
    expect(plan.tasks.map((t) => [t.address, t.take])).toEqual([['03-A-09', 8], ['05-A-01', 4]]);
  });

  it('недостаток: отбирает, что есть, и подсказывает ячейки без количества', () => {
    const positions = derive([pos('03-A-01', 'Болт', 4), pos('03-A-02', 'Болт', 0)]);
    const plan = planPicking(positions, [line(positions, 'Болт', 10)]);
    expect(plan.tasks.map((t) => t.take)).toEqual([4]);
    expect(plan.shortages).toEqual([
      expect.objectContaining({ requested: 10, found: 4, unknownQtyAddresses: ['03-A-02'] }),
    ]);
  });

  it('одинаковые строки заказа объединяются', () => {
    const positions = derive([pos('03-A-01', 'Болт', 10)]);
    const l = line(positions, 'Болт', 3);
    const plan = planPicking(positions, [l, l]);
    expect(plan.tasks).toHaveLength(1);
    expect(plan.tasks[0]!.take).toBe(6);
  });

  it('ячейки вне физической схемы идут в конце обхода', () => {
    const positions = derive([pos('03-G-01', 'Болт', 5), pos('04-A-01', 'Гайка', 5), pos('09-A-01', 'Шайба', 5)]);
    const lines = ['Болт', 'Гайка', 'Шайба'].map((n) => line(positions, n, 1));
    const plan = planPicking(positions, lines, { isPhysical: (a) => !a.includes('-G-') });
    expect(plan.tasks.map((t) => t.address)).toEqual(['04-A-01', '09-A-01', '03-G-01']);
  });
});

describe('история и отчёты', () => {
  const DAY = 86_400_000;
  const events: WarehouseEvent[] = [
    ev({ id: 'a', ts: Date.parse('2026-12-01T10:00:00'), operator: 'Иванов', type: 'RECEIVE', to: '04-A-01', item: newItemRef('Болт', '111'), quantity: 10, docRef: 'ПН-7' }),
    ev({ id: 'b', ts: Date.parse('2026-12-02T10:00:00'), operator: 'Петров', type: 'MOVE', from: '04-A-01', to: '04-A-02', itemKey: 'k1', itemName: 'Болт', quantity: 4 }),
    ev({ id: 'c', ts: Date.parse('2026-12-03T10:00:00'), operator: 'Петров', type: 'INVENTORY', at: '04-A-02', itemKey: 'k1', itemName: 'Болт', plan: 4, fact: 4 }),
    ev({ id: 'd', ts: Date.parse('2026-12-03T11:00:00'), operator: 'Иванов', type: 'INVENTORY', at: '04-A-01', itemKey: 'k1', itemName: 'Болт', plan: 6, fact: 5 }),
  ];
  const k1 = (e: WarehouseEvent) => e.id; // читаем id для краткости проверок

  it('история ячейки и товара: от новых к старым', () => {
    expect(eventsForCell(events, '04-A-01').map(k1)).toEqual(['d', 'b', 'a']);
    expect(eventsForCell(events, '04-A-02').map(k1)).toEqual(['c', 'b']);
    expect(eventsForItem(events, 'k1').map(k1)).toEqual(['d', 'c', 'b']);
  });

  it('фильтр журнала по типу, периоду и тексту', () => {
    expect(filterEvents(events, { type: 'INVENTORY' }).map(k1)).toEqual(['c', 'd']);
    expect(filterEvents(events, { from: '2026-12-02', to: '2026-12-02' }).map(k1)).toEqual(['b']);
    expect(filterEvents(events, { text: 'петров' }).map(k1)).toEqual(['b', 'c']);
    expect(filterEvents(events, { text: 'ПН-7' }).map(k1)).toEqual(['a']);
    expect(filterEvents(events, {})).toHaveLength(4);
  });

  it('последняя проверка по паре «ячейка + товар»', () => {
    const map = lastCheckMap(events);
    expect(map.get('04-A-02|k1')).toBe(events[2]!.ts);
    expect(map.has('04-A-03|k1')).toBe(false);
  });

  it('показатели: точность инвентаризации и доля проверенных позиций', () => {
    const positions = [
      { address: '04-A-01', itemKey: 'k1', quantity: 5 },
      { address: '04-A-02', itemKey: 'k1', quantity: 4 },
      { address: '04-A-03', itemKey: 'k2', quantity: 0 },
    ] as DerivedPosition[];
    const kpis = computeOperationalKpis(events, positions, Date.parse('2026-12-04T00:00:00'));
    expect(kpis.inventoryChecks).toBe(2);
    expect(kpis.inventoryAccuracy).toBe(50);
    expect(kpis.checkedPositions).toBe(2);
    expect(kpis.checkedShare).toBeCloseTo(66.67, 1);
    expect(kpis.unknownQtyPositions).toBe(1);
    expect(kpis.last7Days.INVENTORY).toBe(2);
    expect(kpis.avgPickSecondsPerLine).toBeNull();
  });

  it('без данных показатели равны null, а не нулю', () => {
    const kpis = computeOperationalKpis([], [], 0);
    expect(kpis.inventoryAccuracy).toBeNull();
    expect(kpis.checkedShare).toBeNull();
    expect(kpis.avgPickSecondsPerLine).toBeNull();
  });

  it('время отбора: считается только по сессиям с разными отметками времени', () => {
    const t0 = Date.parse('2026-12-03T09:00:00');
    const session: WarehouseEvent[] = [
      issue('x1', '04-A-01', 'k1', 1, { ts: t0, sessionId: 'S1' }),
      issue('x2', '04-A-02', 'k1', 1, { ts: t0 + 60_000, sessionId: 'S1' }),
      issue('x3', '04-A-03', 'k1', 1, { ts: t0 + 120_000, sessionId: 'S1' }),
      // «отобрать всё» одним кликом: одинаковое время → не учитывается
      issue('y1', '04-A-01', 'k1', 1, { ts: t0, sessionId: 'S2' }),
      issue('y2', '04-A-02', 'k1', 1, { ts: t0, sessionId: 'S2' }),
    ];
    const kpis = computeOperationalKpis(session, [], t0 + DAY);
    expect(kpis.avgPickSecondsPerLine).toBe(60);
    expect(kpis.issuedUnits30Days).toBe(5);
  });
});
