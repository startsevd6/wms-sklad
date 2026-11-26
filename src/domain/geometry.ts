import { shelfIndex } from './address';
import {
  err,
  ok,
  type Address,
  type AddressLimits,
  type Box3,
  type Facing,
  type Issue,
  type Layout,
  type Place,
  type Point2,
  type Point3,
  type Rect,
  type Result,
} from './model';

// ───────────────────────── Векторы ─────────────────────────

/** Нормаль лицевой грани, направленная В ПРОХОД. */
export function normalOf(facing: Facing): Point2 {
  switch (facing) {
    case '+x':
      return { x: 1, y: 0 };
    case '-x':
      return { x: -1, y: 0 };
    case '+y':
      return { x: 0, y: 1 };
    case '-y':
      return { x: 0, y: -1 };
  }
}

/**
 * Куда направлена «правая рука» человека, который стоит перед стеллажом лицом к нему.
 * Взгляд — вдоль −нормали, «вверх» — +Z, правая рука = взгляд × вверх = (−n.y, n.x).
 * Позиции 1…32 на полке растут слева направо именно вдоль этого вектора.
 */
export function rightOf(facing: Facing): Point2 {
  const n = normalOf(facing);
  return { x: -n.y, y: n.x };
}

export function distance(a: Point2, b: Point2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

// ───────────────────────── Размерность ─────────────────────────

export function addressLimits(layout: Layout): AddressLimits {
  return {
    racks: Math.max(0, ...layout.places.map((p) => p.number)),
    shelves: layout.defaults.shelvesPerRack,
    positions: layout.defaults.positionsPerShelf,
  };
}

export function findPlace(layout: Layout, rack: number): Place | undefined {
  return layout.places.find((p) => p.number === rack);
}

// ───────────────────────── Стеллаж ─────────────────────────

/** Прямоугольник основания стеллажа в плане. */
export function footprintOf(place: Place): Rect {
  const alongX = place.facing === '+y' || place.facing === '-y';
  return {
    x: place.origin.x,
    y: place.origin.y,
    w: alongX ? place.widthCm : place.depthCm,
    h: alongX ? place.depthCm : place.widthCm,
  };
}

export function rackHeightCm(layout: Layout, place: Place): number {
  return place.heightCm ?? layout.defaults.rackHeightCm;
}

/** Левый край лицевой грани глазами человека, стоящего перед стеллажом. От него отсчитываются позиции. */
export function frontLeftCorner(place: Place): Point2 {
  const r = footprintOf(place);
  const n = normalOf(place.facing);
  const right = rightOf(place.facing);
  const center = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
  const frontCenter = { x: center.x + n.x * (place.depthCm / 2), y: center.y + n.y * (place.depthCm / 2) };
  return {
    x: frontCenter.x - right.x * (place.widthCm / 2),
    y: frontCenter.y - right.y * (place.widthCm / 2),
  };
}

/** Диапазон высот полки. Полка A — верхняя; высота стеллажа делится поровну между полками. */
export function shelfBand(layout: Layout, place: Place, shelf: Address['shelf']): { zMin: number; zMax: number } {
  const height = rackHeightCm(layout, place);
  const pitch = height / layout.defaults.shelvesPerRack;
  const zMax = height - shelfIndex(shelf) * pitch;
  return { zMin: zMax - pitch, zMax };
}

// ───────────────────────── Ячейка (позиция) ─────────────────────────

function slotContext(layout: Layout, address: Address): Result<{ place: Place; slotWidth: number }, string> {
  const place = findPlace(layout, address.rack);
  if (!place) return err(`Места ${address.rack} нет в layout.json`);
  const { shelves, positions } = addressLimits(layout);
  if (shelfIndex(address.shelf) >= shelves) return err(`Полки ${address.shelf} нет: на стеллаже ${shelves} полок`);
  if (address.position < 1 || address.position > positions) return err(`Позиции ${address.position} нет: 1–${positions}`);
  return ok({ place, slotWidth: place.widthCm / positions });
}

/** Объём одной позиции в локальной СК (см): ширина — 1/32 стеллажа, глубина — вся полка, высота — полка. */
export function slotBox(layout: Layout, address: Address): Result<Box3, string> {
  const ctx = slotContext(layout, address);
  if (!ctx.ok) return ctx;
  const { place, slotWidth } = ctx.value;
  const n = normalOf(place.facing);
  const right = rightOf(place.facing);
  const left = frontLeftCorner(place);

  const u0 = (address.position - 1) * slotWidth;
  const u1 = address.position * slotWidth;
  const front0 = { x: left.x + right.x * u0, y: left.y + right.y * u0 };
  const front1 = { x: left.x + right.x * u1, y: left.y + right.y * u1 };
  const back0 = { x: front0.x - n.x * place.depthCm, y: front0.y - n.y * place.depthCm };
  const back1 = { x: front1.x - n.x * place.depthCm, y: front1.y - n.y * place.depthCm };

  const xs = [front0.x, front1.x, back0.x, back1.x];
  const ys = [front0.y, front1.y, back0.y, back1.y];
  const { zMin, zMax } = shelfBand(layout, place, address.shelf);
  return ok({
    min: { x: Math.min(...xs), y: Math.min(...ys), z: zMin },
    max: { x: Math.max(...xs), y: Math.max(...ys), z: zMax },
  });
}

/** Центр позиции — сюда «целится» подсветка в 3D и AR. */
export function slotCenter(layout: Layout, address: Address): Result<Point3, string> {
  const box = slotBox(layout, address);
  if (!box.ok) return box;
  const { min, max } = box.value;
  return ok({ x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, z: (min.z + max.z) / 2 });
}

/** Точка в плане, где должен встать сотрудник: напротив позиции, на `standOffsetCm` от лицевой грани. */
export function standingPoint(layout: Layout, address: Address): Result<Point2, string> {
  const ctx = slotContext(layout, address);
  if (!ctx.ok) return ctx;
  const { place, slotWidth } = ctx.value;
  const n = normalOf(place.facing);
  const right = rightOf(place.facing);
  const left = frontLeftCorner(place);
  const u = (address.position - 0.5) * slotWidth;
  const offset = layout.corridor.standOffsetCm;
  return ok({
    x: left.x + right.x * u + n.x * offset,
    y: left.y + right.y * u + n.y * offset,
  });
}

// ───────────────────────── Проверка раскладки ─────────────────────────

/** Строгое пересечение: касание сторонами пересечением не считается. */
export function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export function pointInRect(p: Point2, r: Rect): boolean {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}

function roomRect(layout: Layout): Rect {
  return { x: 0, y: 0, w: layout.room.lengthCm, h: layout.room.widthCm };
}

function isInside(inner: Rect, outer: Rect): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.w <= outer.x + outer.w &&
    inner.y + inner.h <= outer.y + outer.h
  );
}

/** Все «занятые» прямоугольники: стеллажи и препятствия. */
export function solidRects(layout: Layout): { id: string; rect: Rect }[] {
  return [
    ...layout.places.map((p) => ({ id: `Место ${String(p.number).padStart(2, '0')}`, rect: footprintOf(p) })),
    ...layout.obstacles.map((o) => ({ id: o.title, rect: o.box })),
  ];
}

/**
 * Проверяет, что раскладка физически возможна: всё внутри зала, ничто не пересекается.
 * Колонна не должна пересекаться со стеллажами (стеллаж №4 стоит вплотную к ней).
 */
export function validateLayout(layout: Layout): Issue[] {
  const issues: Issue[] = [];
  const room = roomRect(layout);
  const solids = solidRects(layout);

  for (const s of solids) {
    if (!isInside(s.rect, room)) {
      issues.push({
        id: `LAYOUT_OUT_OF_BOUNDS:${s.id}`,
        severity: 'error',
        code: 'LAYOUT_OUT_OF_BOUNDS',
        message: `${s.id} выходит за границы зала ${room.w}×${room.h} см`,
      });
    }
  }
  for (let i = 0; i < solids.length; i++) {
    for (let j = i + 1; j < solids.length; j++) {
      const a = solids[i];
      const b = solids[j];
      if (a && b && rectsOverlap(a.rect, b.rect)) {
        issues.push({
          id: `LAYOUT_OVERLAP:${a.id}|${b.id}`,
          severity: 'error',
          code: 'LAYOUT_OVERLAP',
          message: `${a.id} пересекается с «${b.id}»`,
        });
      }
    }
  }
  return issues;
}
