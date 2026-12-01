import { SHELF_A_IS_TOP, SHELF_LETTERS, SLOTS_PER_SHELF, type ShelfLetter } from '../../domain/constants';
import type { RackSpec } from '../../domain/types';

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
 * Геометрия ячейки. 32 позиции делят ширину полки поровну (по 1000 мм / 32 = 31.25 мм),
 * 13 полок делят высоту стеллажа поровну. Это модель «адресного пространства»,
 * а не замер реальных перегородок — так договорились на этапе проектирования.
 *
 * Мировые координаты (с учётом положения стеллажа на плане) появятся вместе
 * с layout.json на этапе 3D-сцены.
 */
export function cellBox(rack: RackSpec, shelf: ShelfLetter, slot: number): CellBox {
  const widthCm = rack.widthMm / 10;
  const depthCm = rack.depthMm / 10;
  const slotW = widthCm / SLOTS_PER_SHELF;
  const shelfIdx = SHELF_LETTERS.indexOf(shelf);

  // Границы заданы отдельно для фактической геометрии стеллажей 01–09.
  // Массив идёт сверху вниз: A, B, C...
  const shelfHeights = rack.number === 9
    ? [40, 50, 50, 50, 50]
    : rack.number >= 1 && rack.number <= 8
      ? [40, 40, 40, 40, 40, 40]
      : Array(SHELF_LETTERS.length).fill(rack.heightCm / SHELF_LETTERS.length);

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
