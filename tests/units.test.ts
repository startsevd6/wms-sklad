import { describe, expect, it } from 'vitest';
import layoutJson from '../src/config/layout.json';
import { formatAddress, parseAddress } from '../src/domain/address';
import { parseQty } from '../src/features/import/parseWorkbook';
import { matchStatus, rankCandidates } from '../src/features/import/matching';
import { createCellBox } from '../src/features/warehouse-3d/geometry';
import { buildRoute } from '../src/features/warehouse-3d/route';
import { tokenizeForMatch } from '../src/shared/lib/normalize';

describe('address (src/domain/address.ts)', () => {
  it('форматирует и разбирает адреса в разных написаниях', () => {
    expect(formatAddress({ rack: 4, shelf: 'A', position: 7 })).toBe('04-A-07');
    for (const s of ['04-A-07', '4-a-7', '04 A 07', '04A07', '04.А.07']) {
      const r = parseAddress(s);
      expect(r.ok && formatAddress(r.value)).toBe('04-A-07');
    }
  });

  it('отклоняет выход за диапазон и мусор', () => {
    expect(parseAddress('15-A-01')).toMatchObject({ ok: false, error: { code: 'RACK_RANGE' } });
    expect(parseAddress('01-N-01')).toMatchObject({ ok: false, error: { code: 'SHELF_RANGE' } });
    expect(parseAddress('01-A-33')).toMatchObject({ ok: false, error: { code: 'POSITION_RANGE' } });
    expect(parseAddress('мусор')).toMatchObject({ ok: false, error: { code: 'FORMAT' } });
  });
});

describe('parseQty (src/features/import/parseWorkbook.ts)', () => {
  it.each([
    ['160шт', 160, 160, 'шт'],
    ['5-6шт', 5, 6, 'шт'],
    ['5–6 шт.', 5, 6, 'шт.'],
    ['1 000 шт', 1000, 1000, 'шт'],
    ['2,5м', 2.5, 2.5, 'м'],
  ])('%s', (raw, min, max, unit) => {
    expect(parseQty(raw)).toMatchObject({ min, max, unit });
  });

  it('возвращает null для нечислового текста', () => {
    expect(parseQty('много')).toBeNull();
  });
});

describe('matching (src/features/import/matching.ts)', () => {
  const catalog = [
    { id: 'c1', tokens: tokenizeForMatch('ШОС 1,5 м SC/APC - SC/APC') },
    { id: 'c2', tokens: tokenizeForMatch('ШОС 5 м') },
    { id: 'c3', tokens: tokenizeForMatch('Ножницы') },
    { id: 'c4', tokens: tokenizeForMatch('Оптическая розетка ШКОН') },
  ];

  it('не путает дробную длину 1,5 м с 5 м', () => {
    const hits = rankCandidates(tokenizeForMatch('ШОС 5м/Патч-корд SC/APC, длина 5м'), catalog);
    expect(hits[0]?.catalogId).toBe('c2');
    expect(hits.some((h) => h.catalogId === 'c1')).toBe(false);
  });

  it('распознаёт ШКОН для оптической розетки и не предлагает ножницы', () => {
    const hits = rankCandidates(tokenizeForMatch('Оптическая розетка / Шкаф кроссовый оптический настенный'), catalog);
    expect(hits[0]?.catalogId).toBe('c4');
    expect(hits.some((h) => h.catalogId === 'c3')).toBe(false);
  });

  it('возвращает no_match при отсутствии подходящего кандидата', () => {
    const hits = rankCandidates(tokenizeForMatch('Мешки для мусора'), catalog);
    expect(hits).toEqual([]);
    expect(matchStatus(hits)).toBe('no_match');
  });
});

describe('3D geometry & route (П-образный зал)', () => {
  const cellBox = createCellBox(layoutJson.racks, layoutJson.rackDefaults);

  it('позиции делят полку 100 см на 32 слота по 3,125 см, полка A — верхняя', () => {
    const first = cellBox('01-A-01')!;
    const last = cellBox('01-A-32')!;
    expect(first).not.toBeNull();
    expect(last).not.toBeNull();
    expect(first.d).toBeCloseTo(3.125);
    expect(last.y + last.d - first.y).toBeCloseTo(100);
    expect(first.z + first.h).toBeCloseTo(200);
  });

  it('на правой стене (07–09) позиции растут от дальней стены ко входу', () => {
    const p1 = cellBox('07-M-01')!;
    const p32 = cellBox('07-M-32')!;
    expect(p1.y).toBeGreaterThan(p32.y);
    expect(p1.z).toBeCloseTo(0);
  });

  it('маршрут строится для всех стеллажей 01–09 без ошибок', () => {
    for (const rack of layoutJson.racks) {
      const address = `${rack.id}-B-05`;
      const cell = cellBox(address)!;
      const plan = buildRoute({
        room: layoutJson.room,
        entrance: layoutJson.entrance,
        address,
        cell,
        zone: rack.zone,
        slotsPerShelf: layoutJson.rackDefaults.slotsPerShelf,
      });
      expect(plan).not.toBeNull();
      expect(plan!.points.length).toBeGreaterThanOrEqual(3);
    }
  });
});
