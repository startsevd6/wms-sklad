import { describe, expect, it } from 'vitest';
import { compareAddresses, formatAddress, parseAddress } from '../src/domain/address';
import { slotBox, standingPoint } from '../src/domain/geometry';
import { computeRoute } from '../src/domain/route';
import { defaultLayout as layout } from '../src/config/layout';
import { ingestGrids } from '../src/ingest';
import { parseQuantity } from '../src/ingest/parseSklad';
import { createGrid } from '../src/ingest/readWorkbook';

describe('address', () => {
  it('форматирует и разбирает 04-A-07 в разных написаниях', () => {
    expect(formatAddress({ rack: 4, shelf: 'A', position: 7 })).toBe('04-A-07');
    for (const s of ['04-A-07', '4-a-7', '04 A 07', '04A07', '04.А.07' /* кириллическая А */]) {
      const r = parseAddress(s);
      expect(r.ok && formatAddress(r.value)).toBe('04-A-07');
    }
  });
  it('отклоняет выход за диапазон', () => {
    expect(parseAddress('15-A-01')).toMatchObject({ ok: false, error: { code: 'RACK_RANGE' } });
    expect(parseAddress('01-N-01')).toMatchObject({ ok: false, error: { code: 'SHELF_RANGE' } });
    expect(parseAddress('01-A-33')).toMatchObject({ ok: false, error: { code: 'POSITION_RANGE' } });
    expect(parseAddress('мусор')).toMatchObject({ ok: false, error: { code: 'FORMAT' } });
  });
  it('сортирует: стеллаж → полка сверху вниз → позиция', () => {
    const a = { rack: 1, shelf: 'B', position: 1 } as const;
    const b = { rack: 1, shelf: 'A', position: 9 } as const;
    expect(compareAddresses(b, a)).toBeLessThan(0);
  });
});

describe('parseQuantity', () => {
  it.each([
    ['160шт', 160, 160, 'шт'],
    ['5-6шт', 5, 6, 'шт'],
    ['5–6 шт.', 5, 6, 'шт'],
    ['1 000 шт', 1000, 1000, 'шт'],
    ['2,5м', 2.5, 2.5, 'м'],
  ])('%s', (raw, min, max, unit) => {
    expect(parseQuantity(raw).quantity).toMatchObject({ min, max, unit });
  });
  it('число без единицы и мусор', () => {
    expect(parseQuantity(65).problems[0]?.code).toBe('QTY_NO_UNIT');
    expect(parseQuantity('много')).toMatchObject({ quantity: null, problems: [{ code: 'QTY_UNPARSEABLE' }] });
    expect(parseQuantity('6-5шт').problems[0]?.code).toBe('QTY_RANGE');
  });
});

describe('parseSklad на синтетической таблице с merge', () => {
  const grid = createGrid(
    'Sklad',
    [
      [],
      [null, 1, null, null, null],
      ['Полка', 'Коробка', '№', 'Наименование', 'Кол'],
      ['A', null, 1, 'Болт М6', '100шт'],
      [null, null, 2, 'Болт М4', '5–6 шт.'],
      [null, null, 3, 'Шайба', 'много'],
    ],
    [
      { r0: 1, c0: 1, r1: 1, c1: 4 },
      { r0: 3, c0: 0, r1: 5, c1: 0 },
    ],
  );
  const result = ingestGrids({ sklad: grid, catalog: undefined });
  it('разворачивает объединения и собирает замечания', () => {
    expect(result.stock.map((e) => e.address)).toEqual(['01-A-01', '01-A-02', '01-A-03']);
    expect(result.stock[1]?.quantity).toMatchObject({ min: 5, max: 6 });
    expect(result.stock[2]?.quantity).toBeNull();
    expect(result.issues.map((i) => i.code)).toEqual(expect.arrayContaining(['QTY_UNPARSEABLE', 'SHEET_MISSING']));
  });
});

describe('geometry и route', () => {
  it('позиции идут слева направо, 32 слота по 3,125 см', () => {
    const first = slotBox(layout, { rack: 1, shelf: 'A', position: 1 });
    const last = slotBox(layout, { rack: 1, shelf: 'A', position: 32 });
    expect(first.ok && first.value.min.x).toBeCloseTo(0);
    expect(first.ok && first.value.max.x).toBeCloseTo(3.125);
    expect(last.ok && last.value.max.x).toBeCloseTo(100);
    expect(first.ok && first.value.max.z).toBeCloseTo(200); // полка A — верхняя
  });
  it('на правой стене позиции растут к входу (взгляд на стеллаж изменился)', () => {
    const p1 = slotBox(layout, { rack: 13, shelf: 'M', position: 1 });
    expect(p1.ok && p1.value.max.x).toBeCloseTo(4400);
    expect(p1.ok && p1.value.min.z).toBeCloseTo(0);
  });
  it('маршрут от входа к 04-A-07', () => {
    const r = computeRoute(layout, { rack: 4, shelf: 'A', position: 7 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.waypoints).toEqual([
      { x: 0, y: 125 },
      { x: 320.3125, y: 125 },
      { x: 320.3125, y: 137 },
    ]);
    expect(r.value.lengthCm).toBeCloseTo(332.3125);
    expect(r.value.steps.map((s) => s.text)).toEqual(['Пройдите 3,2 м', 'Поверните налево — стеллаж 04, полка A, позиция 7']);
  });
  it('маршрут к дальней стене и правой стене существует; точка стояния внутри зала', () => {
    for (const rack of [1, 9, 11, 12, 13, 14]) {
      for (const position of [1, 32]) {
        const addr = { rack, shelf: 'M', position } as const;
        const route = computeRoute(layout, addr);
        const stand = standingPoint(layout, addr);
        expect(route.ok).toBe(true);
        expect(stand.ok && stand.value.x >= 0 && stand.value.x <= 4500 && stand.value.y >= 0 && stand.value.y <= 250).toBe(true);
      }
    }
    const right = computeRoute(layout, { rack: 13, shelf: 'A', position: 1 });
    expect(right.ok && right.value.steps.at(-1)?.text).toContain('Поверните направо');
  });
  it('неизвестный стеллаж — ошибка, а не исключение', () => {
    expect(computeRoute(layout, { rack: 99, shelf: 'A', position: 1 })).toMatchObject({ ok: false });
  });
});
