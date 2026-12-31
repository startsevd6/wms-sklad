// Показатели для руководителя (ТЗ 5.4): считаются из журнала операций и текущего снимка склада.
// Если данных для показателя нет, возвращается null — UI покажет «—», а не выдуманное число.

import { EPS, type DerivedPosition, type WarehouseEvent } from './events';
import { inventoryMatched, lastCheckMap } from './history';

const DAY = 24 * 60 * 60 * 1000;

export interface OperationalKpis {
  /** Сколько позиций проверено инвентаризацией (по последней проверке каждой). */
  inventoryChecks: number;
  /** Доля проверок, где факт совпал с учётом, %. null — проверок ещё не было. */
  inventoryAccuracy: number | null;
  /** Сколько текущих позиций склада хотя бы раз проверялось. */
  checkedPositions: number;
  /** Доля проверенных позиций, % (null, если позиций нет). */
  checkedShare: number | null;
  /** Позиции с неизвестным количеством — «проблемные» для выдачи, пока их не пересчитают. */
  unknownQtyPositions: number;
  /** Операции за последние 7 суток по типам. */
  last7Days: Record<WarehouseEvent['type'], number>;
  /** Выдано единиц за последние 30 суток. */
  issuedUnits30Days: number;
  /** Среднее время между подтверждениями соседних строк одного отбора, сек. null — нет отборов из 2+ строк. */
  avgPickSecondsPerLine: number | null;
}

export function computeOperationalKpis(
  events: readonly WarehouseEvent[],
  positions: readonly DerivedPosition[],
  now: number = Date.now(),
): OperationalKpis {
  const eventsAsOfNow = events.filter((e) => e.ts <= now);
  // Последняя проверка каждой пары «ячейка + товар»
  const latestCheck = new Map<string, Extract<WarehouseEvent, { type: 'INVENTORY' }>>();
  for (const e of eventsAsOfNow) {
    if (e.type !== 'INVENTORY') continue;
    const key = `${e.at}|${e.itemKey}`;
    if (e.ts >= (latestCheck.get(key)?.ts ?? -Infinity)) latestCheck.set(key, e);
  }
  const checks = [...latestCheck.values()];
  const matched = checks.filter(inventoryMatched).length;

  const checkedKeys = lastCheckMap(eventsAsOfNow);
  const checkedPositions = positions.filter((p) => checkedKeys.has(`${p.address}|${p.itemKey}`)).length;

  const last7Days: OperationalKpis['last7Days'] = { RECEIVE: 0, MOVE: 0, ISSUE: 0, ADJUST: 0, INVENTORY: 0 };
  let issuedUnits30Days = 0;
  const sessions = new Map<string, number[]>();
  for (const e of eventsAsOfNow) {
    if (e.ts >= now - 7 * DAY && e.ts <= now) last7Days[e.type]++;
    if (e.type === 'ISSUE') {
      if (e.ts >= now - 30 * DAY) issuedUnits30Days += e.quantity;
      if (e.sessionId) sessions.set(e.sessionId, [...(sessions.get(e.sessionId) ?? []), e.ts]);
    }
  }

  let intervals = 0;
  let totalMs = 0;
  for (const times of sessions.values()) {
    if (times.length < 2) continue;
    const span = Math.max(...times) - Math.min(...times);
    if (span <= 0) continue; // «отобрать всё» одной кнопкой — время не измерить
    intervals += times.length - 1;
    totalMs += span;
  }

  return {
    inventoryChecks: checks.length,
    inventoryAccuracy: checks.length ? (matched / checks.length) * 100 : null,
    checkedPositions,
    checkedShare: positions.length ? (checkedPositions / positions.length) * 100 : null,
    unknownQtyPositions: positions.filter((p) => p.quantity <= EPS).length,
    last7Days,
    issuedUnits30Days: Math.round(issuedUnits30Days * 1e6) / 1e6,
    avgPickSecondsPerLine: intervals ? Math.round(totalMs / intervals / 1000) : null,
  };
}
