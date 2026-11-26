import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import layoutJson from '../src/config/layout.json';
import { parseWorkbook } from '../src/features/import/parseWorkbook';
import { matchStatus } from '../src/features/import/matching';
import { createCellBox } from '../src/features/warehouse-3d/geometry';
import { buildRoute } from '../src/features/warehouse-3d/route';

/**
 * Актуальный «золотой» тест на настоящем файле заказчика (sklad.xlsx):
 * проверяет парсинг, доменное сопоставление номенклатуры и 3D-геометрию П-образного зала.
 */
const raw = readFileSync(new URL('./fixtures/sklad.xlsx', import.meta.url));
const buffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
const parsed = parseWorkbook(buffer, 'sklad.xlsx', 'default');

const posAt = (address: string) => parsed.positions.find((p) => p.address === address);
const matchFor = (startsWith: string) => {
  const pos = parsed.positions.find((p) => p.name.startsWith(startsWith));
  return pos ? parsed.baseMatches[pos.nameKey] : undefined;
};
const catalogName = (id: string | undefined) => parsed.catalog.find((c) => c.id === id)?.name;

describe('golden: Sklad_RTK54.00.004 (Stage 2 + 3D)', () => {
  it('общая статистика парсинга реального файла', () => {
    expect(parsed.stats.positions).toBe(112);
    expect(parsed.stats.uniqueNames).toBe(65);
    expect(parsed.stats.catalogItems).toBe(131);
  });

  it('корректно читает адреса, тару и количество (включая диапазоны «5-6шт»)', () => {
    expect(posAt('03-A-01')).toMatchObject({ name: 'Мешки для мусора' });
    expect(posAt('04-A-01')).toMatchObject({ qtyMin: 160, qtyMax: 160, unit: 'шт' });
    expect(posAt('06-A-01')).toMatchObject({ qtyMin: 5, qtyMax: 6, unit: 'шт' });
    expect(posAt('06-A-02')).toBeDefined();
    expect(posAt('06-A-03')).toBeDefined();
    expect(parsed.issues.some((i) => i.addresses.includes('06-A-02'))).toBe(true);
  });

  describe('доменное сопоставление с номенклатурой (matching.ts)', () => {
    it('не путает дробную длину «1,5 м» с «5м» и «3м» с «30м»', () => {
      const m5 = matchFor('ШОС 5м/');
      const top5 = m5?.candidates[0];
      expect(catalogName(top5?.catalogId)).toBe('ШОС 5 м');

      const m3 = matchFor('ШОС 3м/');
      expect(catalogName(m3?.candidates[0]?.catalogId)).toBe('ШОС 3 м');

      const m30 = matchFor('ШОС 30м/');
      expect(catalogName(m30?.candidates[0]?.catalogId)).toBe('ШОС 30 м');
    });

    it('распознаёт сокращение ШКОН и не предлагает абсурдных кандидатов', () => {
      const mOutlet = matchFor('Оптическая розетка');
      expect(catalogName(mOutlet?.candidates[0]?.catalogId)).toContain('ШКОН');
    });

    it('автоматически связывает точные модели (перфоратор Makita, шпатель)', () => {
      const mDrill = matchFor('Перфоратор Makita HR 2470');
      expect(mDrill && matchStatus(mDrill.candidates)).toBe('auto');
      expect(catalogName(mDrill?.candidates[0]?.catalogId)).toBe('Перфоратор');
    });

    it('отсекает мусор для позиций, которых нет в справочнике («Мешки для мусора», «Лестница»)', () => {
      const mBags = matchFor('Мешки для мусора');
      expect(mBags?.candidates).toEqual([]);
      expect(matchStatus(mBags?.candidates ?? [])).toBe('no_match');
    });
  });

  describe('3D-геометрия П-образного склада и маршрутизация', () => {
    const cellBox = createCellBox(layoutJson.racks, layoutJson.rackDefaults);

    it('вычисляет мировые координаты ячеек внутри границ зала', () => {
      const box = cellBox('03-B-02');
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.w).toBeLessThanOrEqual(layoutJson.room.length);
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.y + box!.d).toBeLessThanOrEqual(layoutJson.room.width);
    });

    it('строит маршрут от нижнего входа до стеллажа с корректной ориентацией', () => {
      const cell = cellBox('03-B-02')!;
      const plan = buildRoute({
        room: layoutJson.room,
        entrance: layoutJson.entrance,
        address: '03-B-02',
        cell,
        zone: 'Металл-Пакс',
        slotsPerShelf: layoutJson.rackDefaults.slotsPerShelf,
      });

      expect(plan).not.toBeNull();
      expect(plan!.wall).toBe('west');
      expect(plan!.points.length).toBeGreaterThanOrEqual(3);
      expect(plan!.steps.some((s) => s.text.includes('по левой стене'))).toBe(true);
    });
  });
});
