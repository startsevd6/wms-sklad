import { describe, expect, it } from 'vitest';
import { physicalLayout, isIn3DLayout, classifyPlacement, placeableShelvesOf } from '../src/config/physicalLayout';
import { createPlacementResolver, type PhysicalLayoutSpec } from '../src/domain/placement';
import { suggestSlot, buildIndex, type PositionLike } from '../src/domain/analytics';

/**
 * Связка «учёт ↔ 3D»: адрес из учётной сетки (01–14 × A–M) относительно физической схемы.
 * Точные тексты проверяем на синтетической схеме (не зависит от будущих правок layout.json),
 * а на реальном layout.json — только инварианты из договорённости с заказчиком.
 */

const spec: PhysicalLayoutSpec = {
  rackDefaults: { height: 90, shelves: 'ABC' },
  racks: [{ id: '01' }, { id: '02', shelves: 'AB', shelfHeights: [40, 50] }],
};
const synthetic = createPlacementResolver(spec);

describe('createPlacementResolver (синтетическая схема)', () => {
  it('in3d: стеллаж и полка есть физически — камера летит к самой ячейке', () => {
    const p = synthetic.classify('01-C-07');
    expect(p).toMatchObject({ kind: 'in3d', anchorAddress: '01-C-07', badge: null, hint: null });
    expect(synthetic.isIn3DLayout('01-C-07')).toBe(true);
  });

  it('virtual-level: стеллаж стоит, уровня нет — якорь на верхней физической полке той же позиции', () => {
    const p = synthetic.classify('02-C-07');
    expect(p.kind).toBe('virtual-level');
    expect(p.anchorAddress).toBe('02-A-07');
    expect(p.badge).toBe('Уровень C–M (вне физической 3D-схемы)');
    expect(synthetic.isIn3DLayout('02-C-07')).toBe(false);
  });

  it('no-rack: стеллажа нет в схеме — якоря нет, выделять в 3D нечего', () => {
    const p = synthetic.classify('03-A-01');
    expect(p.kind).toBe('no-rack');
    expect(p.anchorAddress).toBeNull();
    expect(p.badge).toBe('Стеллаж 03–14 (отсутствует на 3D-схеме помещения)');
  });

  it('invalid: мусор и адреса вне учётной сетки не падают', () => {
    for (const bad of ['', 'foo', '04-N-01', '15-A-01', '04-A-33']) {
      expect(synthetic.classify(bad).kind).toBe('invalid');
    }
  });

  it('понимает вариации записи адреса так же, как учёт (кириллица, регистр)', () => {
    expect(synthetic.classify('1-с-7').kind).toBe('in3d');
  });

  it('высоты полок: из схемы или поровну', () => {
    expect(synthetic.shelfHeights('02')).toEqual([40, 50]);
    expect(synthetic.shelfHeights('01')).toEqual([30, 30, 30]);
    expect(synthetic.shelfHeights('05')).toBeNull();
  });
});

describe('реальный layout.json', () => {
  it('стеллажи 01–09 есть в 3D, 10–14 — нет', () => {
    for (let n = 1; n <= 9; n++) expect(physicalLayout.hasRack(n)).toBe(true);
    for (let n = 10; n <= 14; n++) expect(physicalLayout.hasRack(n)).toBe(false);
  });

  it('физические уровни: A–F, на стеллаже 09 — A–E', () => {
    expect(physicalLayout.physicalShelves('04').join('')).toBe('ABCDEF');
    expect(physicalLayout.physicalShelves('09').join('')).toBe('ABCDE');
    expect(physicalLayout.physicalShelves('12')).toEqual([]);
  });

  it('isIn3DLayout: 01–09 × A–F — да; G–M и 10–14 — нет', () => {
    expect(isIn3DLayout('04-A-07')).toBe(true);
    expect(isIn3DLayout('04-F-32')).toBe(true);
    expect(isIn3DLayout('04-G-01')).toBe(false);
    expect(isIn3DLayout('09-F-01')).toBe(false);
    expect(isIn3DLayout('10-A-01')).toBe(false);
    expect(isIn3DLayout('14-M-32')).toBe(false);
  });

  it('классификация бейджей для UI', () => {
    expect(classifyPlacement('04-G-01')).toMatchObject({ kind: 'virtual-level', anchorAddress: '04-A-01' });
    expect(classifyPlacement('04-G-01').badge).toBe('Уровень G–M (вне физической 3D-схемы)');
    expect(classifyPlacement('09-F-01').badge).toBe('Уровень F–M (вне физической 3D-схемы)');
    expect(classifyPlacement('11-B-02')).toMatchObject({ kind: 'no-rack', anchorAddress: null });
    expect(classifyPlacement('11-B-02').badge).toBe('Стеллаж 10–14 (отсутствует на 3D-схеме помещения)');
  });

  it('высоты полок согласованы с числом физических уровней', () => {
    for (let n = 1; n <= 9; n++) {
      const heights = physicalLayout.shelfHeights(n)!;
      expect(heights).toHaveLength(physicalLayout.physicalShelves(n).length);
      expect(heights.every((h) => h > 0)).toBe(true);
    }
  });
});

describe('подбор места не предлагает несуществующие полки', () => {
  const full = (shelf: string, slot: number, name: string): PositionLike => ({
    id: `${shelf}${slot}`, address: `04-${shelf}-${String(slot).padStart(2, '0')}`, rack: '04', shelf, slot,
    name, barcode: '', quantity: 1, nomenclatureId: null, category: null,
  });

  it('при shelvesOf=физическим все предложения лежат на A–F', () => {
    const index = buildIndex([full('A', 5, 'Болт М6'), full('G', 5, 'Болт М6')]);
    const res = suggestSlot(index, 'Болт М6', { shelvesOf: placeableShelvesOf });
    const all = [res.primary, ...res.alternatives].filter(Boolean);
    expect(all.length).toBeGreaterThan(0);
    for (const s of all) expect(isIn3DLayout(s!.address)).toBe(true);
  });
});
