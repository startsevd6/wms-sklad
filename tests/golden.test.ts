import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { defaultLayout } from '../src/config/layout';
import { validateLayout } from '../src/domain/geometry';
import { ingestWorkbook } from '../src/ingest';
import { IngestResultSchema } from '../src/ingest/schemas';

/**
 * «Золотой» тест: настоящий файл заказчика → зафиксированный результат.
 * Если парсер изменится и результат поплывёт — тест покажет, ЧТО именно изменилось.
 * Число позиций на складе (112) и распределение по стеллажам сверены независимо (openpyxl) с самим файлом;
 * остальные числа зафиксированы по текущему результату парсера — их стоит один раз просмотреть глазами.
 */
const file = readFileSync(new URL('./fixtures/sklad.xlsx', import.meta.url));
const result = ingestWorkbook(file, { layout: defaultLayout });
const entry = (address: string) => result.stock.find((e) => e.address === address);
const link = (startsWith: string) => result.links.find((l) => l.displayName.startsWith(startsWith));
const catalogName = (id: string | null) => result.catalog.find((c) => c.id === id)?.name;

describe('golden: Sklad_RTK54.00.004', () => {
  it('результат соответствует контракту (zod)', () => {
    expect(() => IngestResultSchema.parse(result)).not.toThrow();
  });

  it('общая статистика', () => {
    expect(result.stats.sheetsFound).toContain('Sklad');
    expect(result.stats.stockEntries).toBe(112);
    expect(result.stats.racksWithStock).toEqual([3, 4, 5, 6]);
    expect(result.stats.catalogItems).toBe(127);
    expect(result.stats.catalogSections).toBe(5);
    expect(result.stats.reservedBarcodes).toBe(269);
    expect(result.stats.issues.error).toBe(0);
  });

  it('читает merged-ячейки: буква полки и номер стеллажа берутся из объединений', () => {
    expect(entry('03-A-01')).toMatchObject({ rawName: 'Мешки для мусора', source: { cell: 'L4' } });
    expect(entry('06-A-01')?.source.cell).toBe('X4');
    // последняя позиция полки B стеллажа 3 лежит в строке 36+32-1, т.е. полка определена по merge A36:A67
    expect(result.stock.filter((e) => e.location.shelf === 'B' && e.location.rack === 3).length).toBeGreaterThan(0);
  });

  it('парсит «160шт» и «5-6шт»', () => {
    expect(entry('04-A-01')?.quantity).toEqual({ min: 160, max: 160, unit: 'шт', raw: '160шт' });
    expect(entry('06-A-01')?.quantity).toEqual({ min: 5, max: 6, unit: 'шт', raw: '5-6шт' });
    expect(result.stock.every((e) => e.quantity !== null)).toBe(true);
  });

  it('столбец «Коробка» — это тара, а не номер', () => {
    expect(result.stock.filter((e) => e.container !== null).map((e) => [e.address, e.container])).toEqual([
      ['06-A-02', 'Мешок'],
      ['06-A-03', 'Мешок'],
    ]);
  });

  it('нормализует переносы строк в названии и сообщает об этом', () => {
    expect(entry('03-B-07')?.name).not.toMatch(/\n/);
    expect(result.issues.some((i) => i.code === 'NAME_NORMALIZED' && i.address === '03-B-07')).toBe(true);
  });

  it('находит серии одинаковых подряд идущих позиций', () => {
    const series = result.issues.filter((i) => i.code === 'DUPLICATE_SERIES');
    expect(series.map((s) => (s.details as { from: string; to: string }).from + '→' + (s.details as { to: string }).to)).toContain('04-A-01→04-A-06');
    expect(series).toHaveLength(7);
  });

  describe('сопоставление с номенклатурой', () => {
    it('«ШОС 3м» → «ШОС 3 м» (exact), «ШОС 30м» → «ШОС 30 м» — и они НЕ путаются', () => {
      const l3 = link('ШОС 3м/');
      const l30 = link('ШОС 30м/');
      expect(l3?.status).toBe('exact');
      expect(catalogName(l3?.catalogId ?? null)).toBe('ШОС 3 м');
      expect(l30?.status).toBe('exact');
      expect(catalogName(l30?.catalogId ?? null)).toBe('ШОС 30 м');
    });

    it('длины, которых нет в номенклатуре, не «притягиваются» к соседним', () => {
      expect(link('ШОС 1м/')?.status).toBe('unmatched');
      expect(link('ШОС 100м/')?.status).toBe('unmatched');
      expect(link('Сплиттер разветвитель оптический 1х3')?.status).toBe('unmatched');
    });

    it('«1х8» ≈ «1*8», «1,5м» ≈ «1,5 м SC/APC…»', () => {
      expect(catalogName(link('Сплиттер разветвитель оптический 1х8')?.catalogId ?? null)).toBe('Сплиттер 1*8');
      expect(catalogName(link('ШОС 1,5м/')?.catalogId ?? null)).toBe('ШОС 1,5 м SC/APC - SC/APC');
    });

    it('предметное правило UTP даёт только «нужно подтвердить»', () => {
      const l = link('UTP 2*4*0,52,медь,305 м');
      expect(l?.status).toBe('suggested');
      expect(l?.catalogId).toBeNull();
      expect(catalogName(l?.candidates[0]?.catalogId ?? null)).toBe('УТП 305, 4е пары, медь, м');
    });

    it('ручная связь побеждает нечёткий поиск', () => {
      const l = link('Лестница');
      expect(l?.status).toBe('unmatched');
      const stairs = result.catalog.find((c) => c.name === 'Стремянка');
      const again = ingestWorkbook(file, { layout: defaultLayout, manualLinks: { [l!.nameKey]: stairs!.id } });
      const manual = again.links.find((x) => x.nameKey === l!.nameKey);
      expect(manual).toMatchObject({ status: 'manual', catalogId: stairs!.id });
    });
  });

  it('раскладка layout.json физически корректна (в границах зала, без пересечений)', () => {
    expect(validateLayout(defaultLayout)).toEqual([]);
  });
});
