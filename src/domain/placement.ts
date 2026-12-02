/**
 * Связка «учётная модель ↔ физическая 3D-геометрия».
 *
 * Учёт (Excel, поиск, операции) живёт в сетке 01–14 / A–M / 1–32 и ничего не знает про помещение.
 * Физический склад — это то, что описано в `layout.json`: сейчас 9 стеллажей (01–09) по 6 уровней (A–F).
 * Этот модуль отвечает на один вопрос: «где адрес из учёта находится относительно физической схемы?».
 *
 * Модуль чистый (без React, three и JSON-импортов): схема передаётся параметром,
 * а готовый экземпляр для проекта собран в `config/physicalLayout.ts`.
 */

import { formatAddress, parseCanonicalAddress } from './address';
import { RACK_COUNT, SHELF_LETTERS } from './constants';

/** Минимальное описание физической раскладки (подмножество формата layout.json). */
export interface PhysicalLayoutSpec {
  readonly rackDefaults: {
    readonly height: number;
    /** Буквы физических полок по умолчанию, сверху вниз: «ABCDEF». */
    readonly shelves: string;
  };
  readonly racks: readonly {
    readonly id: string;
    readonly shelves?: string;
    readonly shelfHeights?: readonly number[];
  }[];
}

export type PlacementKind =
  /** Стеллаж и полка есть в физической геометрии — камера летит, ячейка подсвечивается. */
  | 'in3d'
  /** Стеллаж стоит, но такого уровня на нём нет (G–M и т.п.) — подсвечиваем стеллаж целиком. */
  | 'virtual-level'
  /** Стеллажа нет в 3D-схеме (10–14) — в 3D ничего не выделяем. */
  | 'no-rack'
  /** Строка не является корректным адресом учётной сетки. */
  | 'invalid';

export interface Placement {
  readonly kind: PlacementKind;
  /** Адрес в том виде, в котором его передали. */
  readonly address: string;
  /** Номер стеллажа «04», полка «A» и позиция — для корректных адресов. */
  readonly rack: string | null;
  readonly shelf: string | null;
  readonly slot: number | null;
  /**
   * Адрес в ФИЗИЧЕСКОЙ геометрии, к которому можно лететь камерой и строить маршрут:
   * сам адрес (`in3d`), верхняя физическая полка той же позиции (`virtual-level`) или null.
   */
  readonly anchorAddress: string | null;
  /** Короткий текст бейджа для UI; null, если ячейка полностью в 3D. */
  readonly badge: string | null;
  /** Развёрнутое пояснение (для title/подсказки); null, если бейджа нет. */
  readonly hint: string | null;
}

export interface PlacementResolver {
  /** Есть ли и стеллаж, и полка адреса в физической геометрии. */
  isIn3DLayout(address: string): boolean;
  classify(address: string): Placement;
  hasRack(rack: string | number): boolean;
  /** Физические полки стеллажа сверху вниз; пусто, если стеллажа нет в 3D. */
  physicalShelves(rack: string | number): readonly string[];
  /** Высоты физических полок (см) сверху вниз, как в layout.json; null — стеллажа нет в 3D. */
  shelfHeights(rack: string | number): readonly number[] | null;
}

const rackCode = (rack: string | number): string => String(Number(rack)).padStart(2, '0');

/** Сворачивает последовательность в «G–M»; одиночное значение остаётся как есть. */
function rangeLabel(items: readonly string[]): string {
  if (items.length === 0) return '';
  if (items.length === 1) return items[0]!;
  return `${items[0]}–${items[items.length - 1]}`;
}

export function createPlacementResolver(spec: PhysicalLayoutSpec): PlacementResolver {
  const byRack = new Map(spec.racks.map((r) => [rackCode(r.id), r]));

  const physicalShelves = (rack: string | number): readonly string[] => {
    const r = byRack.get(rackCode(rack));
    return r ? (r.shelves ?? spec.rackDefaults.shelves).split('') : [];
  };

  const shelfHeights = (rack: string | number): readonly number[] | null => {
    const r = byRack.get(rackCode(rack));
    if (!r) return null;
    const shelves = physicalShelves(rack);
    return r.shelfHeights ?? shelves.map(() => spec.rackDefaults.height / shelves.length);
  };

  /** Номера стеллажей учёта (01–14), которых нет в физической схеме. */
  const missingRacks = (): string[] =>
    Array.from({ length: RACK_COUNT }, (_, i) => rackCode(i + 1)).filter((code) => !byRack.has(code));

  const classify = (address: string): Placement => {
    const parsed = parseCanonicalAddress(address);
    if (!parsed) {
      return { kind: 'invalid', address, rack: null, shelf: null, slot: null, anchorAddress: null, badge: null, hint: null };
    }
    const rack = rackCode(parsed.rack);
    const base = { address, rack, shelf: parsed.shelf, slot: parsed.slot } as const;

    if (!byRack.has(rack)) {
      const range = rangeLabel(missingRacks());
      return {
        ...base,
        kind: 'no-rack',
        anchorAddress: null,
        badge: `Стеллаж ${range} (отсутствует на 3D-схеме помещения)`,
        hint: `Стеллаж ${rack} есть в учёте, но не стоит в помещении по 3D-схеме. Позиция найдена в таблице, на сцене её нет.`,
      };
    }

    const physical = physicalShelves(rack);
    if (physical.includes(parsed.shelf)) {
      return { ...base, kind: 'in3d', anchorAddress: formatAddress(parsed.rack, parsed.shelf, parsed.slot), badge: null, hint: null };
    }

    const virtual = SHELF_LETTERS.filter((letter) => !physical.includes(letter));
    const top = physical[0];
    return {
      ...base,
      kind: 'virtual-level',
      anchorAddress: top ? formatAddress(parsed.rack, top, parsed.slot) : null,
      badge: `Уровень ${rangeLabel(virtual)} (вне физической 3D-схемы)`,
      hint: `На стеллаже ${rack} физически ${physical.length} уровней (${rangeLabel(physical)}). Уровень ${parsed.shelf} есть только в учёте, поэтому в 3D подсвечен весь стеллаж.`,
    };
  };

  return {
    isIn3DLayout: (address) => classify(address).kind === 'in3d',
    classify,
    hasRack: (rack) => byRack.has(rackCode(rack)),
    physicalShelves,
    shelfHeights,
  };
}
