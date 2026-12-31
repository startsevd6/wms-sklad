// Комплектация (отбор) заказа: из списка «товар + количество» получаем список конкретных ячеек
// в порядке обхода. Чистая доменная логика: без React, Zustand и DOM.

import { SHELVES, normalizeName } from './analytics';
import { EPS, type DerivedPosition, type WarehouseEvent } from './events';

export interface PickLine {
  itemKey: string;
  itemName: string;
  quantity: number;
}

export interface PickTask {
  itemKey: string;
  itemName: string;
  address: string;
  /** Сколько взять из этой ячейки. */
  take: number;
  /** Сколько в ячейке сейчас. */
  available: number;
  /** Сколько останется после отбора. */
  remainder: number;
}

export interface PickShortage {
  itemKey: string;
  itemName: string;
  requested: number;
  /** Сколько реально можно отобрать (сумма по ячейкам с известным количеством). */
  found: number;
  /** Ячейки, где товар числится, но количество в учёте не указано — их нужно пересчитать. */
  unknownQtyAddresses: string[];
}

export interface PickPlan {
  /** Задания в порядке обхода склада. */
  tasks: PickTask[];
  shortages: PickShortage[];
}

export const pickTaskKey = (task: Pick<PickTask, 'address' | 'itemKey'>): string =>
  `${task.address}|${task.itemKey}`;

/** Completed rows are derived from the active journal so undo makes a row pending again. */
export function completedPickTaskKeys(
  tasks: readonly PickTask[],
  events: readonly WarehouseEvent[],
  sessionId: string,
): Set<string> {
  const planned = new Set(tasks.map(pickTaskKey));
  return new Set(events
    .filter((event): event is Extract<WarehouseEvent, { type: 'ISSUE' }> =>
      event.type === 'ISSUE' && event.sessionId === sessionId)
    .map((event) => pickTaskKey({ address: event.at, itemKey: event.itemKey }))
    .filter((key) => planned.has(key)));
}

export type ResolveResult =
  | { ok: true; itemKey: string; name: string }
  | { ok: false; error: string };

interface ItemInfo {
  name: string;
  barcode: string;
}

function uniqueItems(positions: readonly DerivedPosition[]): Map<string, ItemInfo> {
  const items = new Map<string, ItemInfo>();
  for (const p of positions) {
    const prev = items.get(p.itemKey);
    if (!prev) items.set(p.itemKey, { name: p.name, barcode: p.barcode });
    else if (!prev.barcode && p.barcode) prev.barcode = p.barcode;
  }
  return items;
}

/** Названия, которые есть на складе, — для подсказок в поле ввода. */
export function knownItemNames(positions: readonly DerivedPosition[]): string[] {
  return [...new Set([...uniqueItems(positions).values()].map((i) => i.name))].sort((a, b) =>
    a.localeCompare(b, 'ru'),
  );
}

/** Определяет товар по тому, что ввёл сотрудник: штрихкод, точное название или однозначная часть названия. */
export function resolveItem(positions: readonly DerivedPosition[], query: string): ResolveResult {
  const q = query.trim();
  if (!q) return { ok: false, error: 'Не указан товар' };
  const items = uniqueItems(positions);

  const byBarcode = [...items].filter(([, i]) => i.barcode && i.barcode === q);
  if (byBarcode.length === 1) return { ok: true, itemKey: byBarcode[0]![0], name: byBarcode[0]![1].name };

  const nq = normalizeName(q);
  const exact = [...items].filter(([, i]) => normalizeName(i.name) === nq);
  if (exact.length === 1) return { ok: true, itemKey: exact[0]![0], name: exact[0]![1].name };

  const partial = [...items].filter(([, i]) => normalizeName(i.name).includes(nq));
  if (partial.length === 1) return { ok: true, itemKey: partial[0]![0], name: partial[0]![1].name };
  if (partial.length > 1) {
    const shown = partial.slice(0, 3).map(([, i]) => `«${i.name}»`).join(', ');
    return { ok: false, error: `«${q}»: подходит несколько товаров (${shown}${partial.length > 3 ? ` и ещё ${partial.length - 3}` : ''}) — уточните название` };
  }
  return { ok: false, error: `Товар «${q}» не найден на складе` };
}

/**
 * Порядок обхода: сначала то, что есть в физической схеме (стеллажи по номерам — так же, как они стоят
 * вдоль стен от входа), внутри стеллажа — по позиции слева направо, затем по полке сверху вниз.
 * Ячейки вне 3D-схемы идут в конце, чтобы не путать маршрут.
 */
function walkKey(p: DerivedPosition, isPhysical: (address: string) => boolean): [number, number, number, number] {
  return [isPhysical(p.address) ? 0 : 1, Number(p.rack), p.slot, SHELVES.indexOf(p.shelf)];
}

function compareKeys(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export interface PlanOptions {
  /** Есть ли ячейка в физической 3D-схеме; по умолчанию считаем все физическими. */
  isPhysical?: (address: string) => boolean;
}

/**
 * Правила выбора ячеек для одной строки заказа:
 * 1. Если какая-то одна ячейка покрывает всё количество — берём ту, где товара меньше всего
 *    (так освобождаются начатые ячейки, а не дробятся полные).
 * 2. Иначе берём из самых полных ячеек, пока не наберём нужное (минимум остановок).
 * Ячейки с неизвестным количеством (0 в учёте) в отбор не попадают — они уходят в «Недостаток»
 * как подсказка пересчитать.
 */
export function planPicking(
  positions: readonly DerivedPosition[],
  lines: readonly PickLine[],
  opts: PlanOptions = {},
): PickPlan {
  const isPhysical = opts.isPhysical ?? (() => true);

  // Одинаковые товары в нескольких строках объединяем
  const wanted = new Map<string, PickLine>();
  for (const line of lines) {
    const prev = wanted.get(line.itemKey);
    if (prev) prev.quantity += line.quantity;
    else wanted.set(line.itemKey, { ...line });
  }

  const tasks: PickTask[] = [];
  const shortages: PickShortage[] = [];

  for (const line of wanted.values()) {
    const cells = positions.filter((p) => p.itemKey === line.itemKey);
    const known = cells.filter((p) => p.quantity > EPS);
    const unknownQtyAddresses = cells.filter((p) => p.quantity <= EPS).map((p) => p.address).sort();

    const byWalk = (a: DerivedPosition, b: DerivedPosition) => compareKeys(walkKey(a, isPhysical), walkKey(b, isPhysical));

    let chosen: { p: DerivedPosition; take: number }[] = [];
    const single = known
      .filter((p) => p.quantity >= line.quantity - EPS)
      .sort((a, b) => a.quantity - b.quantity || byWalk(a, b))[0];

    if (single) {
      chosen = [{ p: single, take: line.quantity }];
    } else {
      let left = line.quantity;
      for (const p of [...known].sort((a, b) => b.quantity - a.quantity || byWalk(a, b))) {
        if (left <= EPS) break;
        const take = Math.min(p.quantity, left);
        chosen.push({ p, take });
        left = Math.round((left - take) * 1e6) / 1e6;
      }
    }

    const found = Math.round(chosen.reduce((s, c) => s + c.take, 0) * 1e6) / 1e6;
    for (const { p, take } of chosen) {
      tasks.push({
        itemKey: line.itemKey,
        itemName: line.itemName,
        address: p.address,
        take,
        available: p.quantity,
        remainder: Math.round((p.quantity - take) * 1e6) / 1e6,
      });
    }
    if (found < line.quantity - EPS) {
      shortages.push({
        itemKey: line.itemKey,
        itemName: line.itemName,
        requested: line.quantity,
        found,
        unknownQtyAddresses,
      });
    }
  }

  const posByAddr = new Map(positions.map((p) => [`${p.address}|${p.itemKey}`, p]));
  tasks.sort((a, b) => {
    const pa = posByAddr.get(`${a.address}|${a.itemKey}`);
    const pb = posByAddr.get(`${b.address}|${b.itemKey}`);
    return pa && pb ? compareKeys(walkKey(pa, isPhysical), walkKey(pb, isPhysical)) : 0;
  });

  return { tasks, shortages };
}
