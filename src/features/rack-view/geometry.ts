import { SHELF_A_IS_TOP, SLOTS_PER_SHELF, type ShelfLetter } from '../../domain/constants';
import type { RackSpec } from '../../domain/types';
import { physicalLayout } from '../../config/physicalLayout';

export interface CellBox {
  /** Границы ячейки в см, в системе координат стеллажа: X — слева направо, Y — от пола, Z — от фасада вглубь */
  x: [number, number];
  y: [number, number];
  z: [number, number];
  center: { x: number; y: number; z: number };
  size: { w: number; h: number; d: number };
  volumeCm3: number;
}

/**
 * Геометрия ячейки в ФИЗИЧЕСКОМ стеллаже. 32 позиции делят ширину полки поровну (по 1000 мм / 32 = 31.25 мм).
 * Высоты и набор полок берутся из layout.json (единый источник правды для 2D и 3D), а не дублируются здесь.
 *
 * Возвращает null, если такой ячейки физически нет: стеллажа нет в схеме (10–14) или уровня нет
 * на стеллаже (G–M). Учёт для таких адресов работает, но координат у них нет — не выдумываем их.
 */
export function cellBox(rack: RackSpec, shelf: ShelfLetter, slot: number): CellBox | null {
  const physical = physicalLayout.physicalShelves(rack.number);
  const shelfHeights = physicalLayout.shelfHeights(rack.number);
  const shelfIdx = physical.indexOf(shelf);
  if (!shelfHeights || shelfIdx < 0 || !Number.isInteger(slot) || slot < 1 || slot > SLOTS_PER_SHELF) return null;

  const widthCm = rack.widthMm / 10;
  const depthCm = rack.depthMm / 10;
  const slotW = widthCm / SLOTS_PER_SHELF;

  // Массив идёт сверху вниз: A, B, C...
  const shelfHeight = shelfHeights[shelfIdx] ?? 0;
  const y0 = SHELF_A_IS_TOP
    ? shelfHeights.slice(shelfIdx + 1).reduce((sum, height) => sum + height, 0)
    : shelfHeights.slice(0, shelfIdx).reduce((sum, height) => sum + height, 0);

  const x0 = (slot - 1) * slotW;

  return {
    x: [x0, x0 + slotW],
    y: [y0, y0 + shelfHeight],
    z: [0, depthCm],
    center: { x: x0 + slotW / 2, y: y0 + shelfHeight / 2, z: depthCm / 2 },
    size: { w: slotW, h: shelfHeight, d: depthCm },
    volumeCm3: slotW * shelfHeight * depthCm,
  };
}
