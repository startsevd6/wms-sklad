/**
 * Чистая геометрия без React и без three — легко покрывается Vitest.
 *
 * Система координат склада (см): x — вдоль длинной стены, y — поперёк, z — вверх.
 * Система three.js (м):          X — вправо, Y — вверх, Z — к зрителю.
 * Соответствие: three.X = x, three.Y = z, three.Z = -y  (поворот, не зеркало —
 * правосторонность сохраняется, на виде сверху север оказывается «вверху» экрана).
 */

export const CM = 0.01 // 1 см в метрах сцены

/** Параллелепипед: (x, y, z) — минимальный угол; w — по x, d — по y, h — по z. Всё в см. */
export interface Box {
  x: number
  y: number
  z: number
  w: number
  d: number
  h: number
}

/** Контракт со store: адрес вида "04-A-07" → бокс ячейки (или null, если адрес не найден). */
export type CellBoxFn = (address: string) => Box | null

export type Vec3 = [number, number, number]

export interface Point {
  x: number
  y: number
  z: number
}

export function boxToThree(b: Box): { position: Vec3; size: Vec3 } {
  return {
    position: [(b.x + b.w / 2) * CM, (b.z + b.h / 2) * CM, -(b.y + b.d / 2) * CM],
    size: [b.w * CM, b.h * CM, b.d * CM],
  }
}

export function pointToThree(p: Point): Vec3 {
  return [p.x * CM, p.z * CM, -p.y * CM]
}

export function pointFromThree(p: Point): Point {
  return { x: p.x / CM, y: -p.z / CM, z: p.y / CM }
}

export function boxCenter(b: Box): Point {
  return { x: b.x + b.w / 2, y: b.y + b.d / 2, z: b.z + b.h / 2 }
}

export function unionBoxes(boxes: Box[]): Box {
  const minX = Math.min(...boxes.map((b) => b.x))
  const minY = Math.min(...boxes.map((b) => b.y))
  const minZ = Math.min(...boxes.map((b) => b.z))
  const maxX = Math.max(...boxes.map((b) => b.x + b.w))
  const maxY = Math.max(...boxes.map((b) => b.y + b.d))
  const maxZ = Math.max(...boxes.map((b) => b.z + b.h))
  return { x: minX, y: minY, z: minZ, w: maxX - minX, d: maxY - minY, h: maxZ - minZ }
}

export const pad2 = (n: number): string => String(n).padStart(2, '0')

/** (04, A, 7) → "04-A-07" */
export const cellAddress = (rack: string, shelf: string, slot: number): string =>
  `${rack}-${shelf}-${pad2(slot)}`

/** "04-A-07" → { rack: "04", shelf: "A", slot: 7 } или null */
export function parseAddress(address: string): { rack: string; shelf: string; slot: number } | null {
  const m = /^(\d{2})-([A-Z])-(\d{2})$/.exec(address)
  return m ? { rack: m[1], shelf: m[2], slot: Number(m[3]) } : null
}

/**
 * Номер позиции (1..slots) по точке клика на полке.
 * Берём центры первой и последней ячеек полки, проецируем точку на этот отрезок в плоскости XY.
 * Работает для любой ориентации стеллажа и не зависит от того, с какой стороны «слева».
 */
export function slotFromPoint(first: Box, last: Box, slots: number, pt: Point): number {
  const a = boxCenter(first)
  const b = boxCenter(last)
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len2 = dx * dx + dy * dy
  if (len2 === 0 || slots < 2) return 1
  const t = ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / len2
  const idx = Math.round(t * (slots - 1))
  return Math.min(slots, Math.max(1, idx + 1))
}

export interface LayoutRackSpec {
  id: string
  x: number
  y: number
  rotation?: number
  shelves?: string
  shelfHeights?: number[]
}

export interface LayoutDefaultsSpec {
  width: number
  depth: number
  height: number
  shelves: string
  slotsPerShelf: number
}

/** Строит функцию cellBox(address) по конфигу layout.json */
export function createCellBox(racks: LayoutRackSpec[], defaults: LayoutDefaultsSpec): CellBoxFn {
  const byId = new Map(racks.map((r) => [r.id, r]))
  const slotW = defaults.width / defaults.slotsPerShelf

  return (address: string): Box | null => {
    const parsed = parseAddress(address)
    if (!parsed) return null
    const rack = byId.get(parsed.rack)
    if (!rack) return null

    const shelves = rack.shelves ?? defaults.shelves
    const shelfHeights = rack.shelfHeights ?? shelves.split('').map(() => defaults.height / shelves.length)
    const shelfIdx = shelves.indexOf(parsed.shelf)
    if (shelfIdx < 0 || parsed.slot < 1 || parsed.slot > defaults.slotsPerShelf) return null
    const shelfH = shelfHeights[shelfIdx]!
    const z = shelfHeights.slice(shelfIdx + 1).reduce((sum, height) => sum + height, 0)
    const offsetAlong = (parsed.slot - 1) * slotW

    // Левая стена (лицом вправо, слоты 1..32 идут от входа вглубь)
    if (rack.rotation === -90) {
      return {
        x: rack.x,
        y: rack.y + offsetAlong,
        z,
        w: defaults.depth,
        d: slotW,
        h: shelfH,
      }
    }

    // Правая стена (лицом влево, слоты 1..32 идут от дальней стены ко входу)
    if (rack.rotation === 90) {
      return {
        x: rack.x,
        y: rack.y + (defaults.slotsPerShelf - parsed.slot) * slotW,
        z,
        w: defaults.depth,
        d: slotW,
        h: shelfH,
      }
    }

    // Дальняя стена сверху (лицом вниз ко входу, слоты 1..32 слева направо)
    return {
      x: rack.x + offsetAlong,
      y: rack.y,
      z,
      w: slotW,
      d: defaults.depth,
      h: shelfH,
    }
  }
}
