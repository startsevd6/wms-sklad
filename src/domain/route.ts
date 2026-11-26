import { formatAddress, formatRackCode } from './address';
import { distance, normalOf, rectsOverlap, slotCenter, solidRects, standingPoint } from './geometry';
import { err, ok, type Address, type Layout, type Point2, type Point3, type Rect, type Result } from './model';

export interface RouteStep {
  readonly kind: 'walk' | 'turn' | 'arrive';
  /** Готовая фраза для экрана и для голосового помощника (ТЗ п. 3.5). */
  readonly text: string;
  readonly distanceCm?: number;
}

export interface Route {
  readonly address: string;
  /** Точки ломаной в плане, первая — вход, последняя — место, где нужно встать. */
  readonly waypoints: readonly Point2[];
  readonly lengthCm: number;
  readonly etaSec: number;
  readonly stand: Point2;
  /** Центр ячейки в 3D — туда «смотрит» подсветка. */
  readonly target: Point3;
  readonly steps: readonly RouteStep[];
}

const EPS = 0.01;
/** Участки короче этого не озвучиваем («подшагнуть на 12 см» — шум). */
const MIN_SPOKEN_LEG_CM = 30;
/** Минимальный зазор между траекторией и стеллажами. */
const CLEARANCE_CM = 10;

// ───────────────────────── Вспомогательное ─────────────────────────

function samePoint(a: Point2, b: Point2): boolean {
  return Math.abs(a.x - b.x) < EPS && Math.abs(a.y - b.y) < EPS;
}

/** Убирает повторяющиеся точки и промежуточные точки на одной прямой. */
function simplify(points: readonly Point2[]): Point2[] {
  const deduped: Point2[] = [];
  for (const p of points) {
    const last = deduped[deduped.length - 1];
    if (!last || !samePoint(last, p)) deduped.push(p);
  }
  const result: Point2[] = [];
  for (let i = 0; i < deduped.length; i++) {
    const prev = result[result.length - 1];
    const cur = deduped[i];
    const next = deduped[i + 1];
    if (!cur) continue;
    if (prev && next) {
      const cross = (cur.x - prev.x) * (next.y - cur.y) - (cur.y - prev.y) * (next.x - cur.x);
      if (Math.abs(cross) < EPS) continue; // cur лежит на отрезке prev→next
    }
    result.push(cur);
  }
  return result;
}

function segmentRect(a: Point2, b: Point2, clearance: number): Rect {
  return {
    x: Math.min(a.x, b.x) - clearance,
    y: Math.min(a.y, b.y) - clearance,
    w: Math.abs(a.x - b.x) + 2 * clearance,
    h: Math.abs(a.y - b.y) + 2 * clearance,
  };
}

export function formatMeters(cm: number): string {
  return `${(cm / 100).toFixed(1).replace('.', ',')} м`;
}

function unit(a: Point2, b: Point2): Point2 {
  const len = distance(a, b);
  return { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
}

/** Фраза о повороте от направления `from` к `to` (ось X вправо, Y вверх → cross > 0 это «налево»). */
function turnPhrase(from: Point2, to: Point2): string | null {
  const cross = from.x * to.y - from.y * to.x;
  const dot = from.x * to.x + from.y * to.y;
  if (Math.abs(cross) < 0.1 && dot > 0) return null;
  if (Math.abs(cross) < 0.1 && dot < 0) return 'Развернитесь';
  return cross > 0 ? 'Поверните налево' : 'Поверните направо';
}

// ───────────────────────── Маршрут ─────────────────────────

/**
 * Строит маршрут от входа до позиции.
 *
 * Модель прохода простая и честная для вытянутого склада 2,5 × 45 м: все стеллажи стоят вдоль стен,
 * а посередине — один сквозной проход. Поэтому маршрут — это три отрезка:
 *   вход → осевая линия прохода → вдоль неё до нужной координаты → шаг к стеллажу.
 * Если появятся островные стеллажи, этот модуль заменяется на поиск пути по сетке — контракт `Route` останется тем же.
 */
export function computeRoute(layout: Layout, address: Address): Result<Route, string> {
  const stand = standingPoint(layout, address);
  if (!stand.ok) return stand;
  const target = slotCenter(layout, address);
  if (!target.ok) return target;

  const place = layout.places.find((p) => p.number === address.rack);
  if (!place) return err(`Места ${address.rack} нет в layout.json`);

  const entrance = layout.entrance.center;
  const aisleY = layout.corridor.centerY;
  const waypoints = simplify([
    entrance,
    { x: entrance.x, y: aisleY },
    { x: stand.value.x, y: aisleY },
    stand.value,
  ]);

  // Проверка: траектория не проходит сквозь стеллажи и колонну.
  const solids = solidRects(layout);
  for (let i = 0; i + 1 < waypoints.length; i++) {
    const a = waypoints[i];
    const b = waypoints[i + 1];
    if (!a || !b) continue;
    const swept = segmentRect(a, b, CLEARANCE_CM);
    const hit = solids.find((s) => rectsOverlap(swept, s.rect));
    if (hit) {
      return err(`Маршрут к ${formatAddress(address)} пересекает «${hit.id}» — проверьте layout.json`);
    }
  }

  let lengthCm = 0;
  for (let i = 0; i + 1 < waypoints.length; i++) {
    const a = waypoints[i];
    const b = waypoints[i + 1];
    if (a && b) lengthCm += distance(a, b);
  }

  // Пошаговые инструкции: человек входит в зал лицом вдоль оси +X.
  const steps: RouteStep[] = [];
  let heading: Point2 = { x: 1, y: 0 };
  for (let i = 0; i + 1 < waypoints.length; i++) {
    const a = waypoints[i];
    const b = waypoints[i + 1];
    if (!a || !b) continue;
    const len = distance(a, b);
    if (len < MIN_SPOKEN_LEG_CM) continue;
    const dir = unit(a, b);
    const turn = turnPhrase(heading, dir);
    if (turn) steps.push({ kind: 'turn', text: turn });
    steps.push({ kind: 'walk', text: `Пройдите ${formatMeters(len)}`, distanceCm: Math.round(len) });
    heading = dir;
  }

  // Финал: человек должен встать лицом к стеллажу, то есть вдоль −нормали лицевой грани.
  const n = normalOf(place.facing);
  const toRack: Point2 = { x: -n.x, y: -n.y };
  const finalTurn = turnPhrase(heading, toRack);
  const where = `стеллаж ${formatRackCode(address.rack)}, полка ${address.shelf}, позиция ${address.position}`;
  steps.push({
    kind: 'arrive',
    text: finalTurn ? `${finalTurn} — ${where}` : `Перед вами ${where}`,
  });

  return ok({
    address: formatAddress(address),
    waypoints,
    lengthCm,
    etaSec: Math.round(lengthCm / layout.corridor.walkSpeedCmPerSec),
    stand: stand.value,
    target: target.value,
    steps,
  });
}
