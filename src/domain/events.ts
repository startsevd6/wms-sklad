// Event Sourcing: Excel = неизменяемая база, события = журнал, остатки = applyEvents(base, events).
// Модуль чистый: без React, Zustand, IndexedDB и DOM (кроме crypto для id).

import {
  RACKS,
  SHELVES,
  SLOTS_PER_SHELF,
  formatAddress,
  groupKeyOf,
  parseAddress,
  type PositionLike,
} from './analytics';

export const EPS = 1e-9;
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** '4-a-7' → '04-A-07'; null, если адрес вне сетки 01–14 / A–M / 1–32. */
export function checkAddress(input: string): string | null {
  const a = parseAddress(input);
  if (!a) return null;
  if (!RACKS.includes(a.rack) || !SHELVES.includes(a.shelf)) return null;
  if (a.slot < 1 || a.slot > SLOTS_PER_SHELF) return null;
  return formatAddress(a.rack, a.shelf, a.slot);
}

export const parseQty = (s: string): number => {
  const t = s.trim().replace(',', '.');
  return t === '' ? NaN : Number(t);
};

export type FullOperation = 'MOVE' | 'WRITE_OFF';

export interface FullOperationClassification {
  readonly full: boolean;
  /** Позиция с неизвестным количеством из Excel (0) переносится целиком. */
  readonly wholeUnit: boolean;
}

/**
 * Единое правило «операция забирает позицию целиком».
 * Для WRITE_OFF количество передаётся по модулю; списание неизвестного остатка полным не считается.
 */
export function classifyFullOperation(
  operation: FullOperation,
  positionQuantity: number,
  quantity: number,
): FullOperationClassification {
  if (!Number.isFinite(positionQuantity) || !Number.isFinite(quantity) || quantity < 0) {
    return { full: false, wholeUnit: false };
  }
  if (operation === 'MOVE' && positionQuantity <= EPS && quantity <= EPS) {
    return { full: true, wholeUnit: true };
  }
  return {
    full: positionQuantity > EPS && quantity >= positionQuantity - EPS,
    wholeUnit: false,
  };
}

// ───────────────────────── Типы событий ─────────────────────────

export interface ItemRef {
  key: string;
  name: string;
  barcode: string;
  nomenclatureId: string | null;
  category: string | null;
}

interface EventBase {
  id: string;
  ts: number;
  operator: string;
  note?: string;
}

/** Приёмка товара в ячейку (свободную или с тем же товаром). */
export interface ReceiveEvent extends EventBase {
  type: 'RECEIVE';
  to: string;
  item: ItemRef;
  quantity: number;
  docRef?: string; // номер накладной
}

/** Перемещение всего количества или части из ячейки в ячейку. */
export interface MoveEvent extends EventBase {
  type: 'MOVE';
  from: string;
  to: string;
  itemKey: string;
  itemName: string;
  quantity: number;
  /** Привязанные устройства реестра, которые едут вместе с товаром. На остатки не влияет. */
  deviceIds?: string[];
}

export type AdjustReason = 'WRITE_OFF' | 'CORRECTION';

/** Converts the amount entered in the adjustment form to an event delta. */
export function adjustmentDelta(reason: AdjustReason, amount: number): number | null {
  if (!Number.isFinite(amount) || Math.abs(amount) <= EPS || (reason === 'WRITE_OFF' && amount < 0)) {
    return null;
  }
  return reason === 'WRITE_OFF' ? -amount : amount;
}

/** Относительная корректировка (delta < 0 — списание). */
export interface AdjustEvent extends EventBase {
  type: 'ADJUST';
  at: string;
  itemKey: string;
  itemName: string;
  delta: number;
  reason: AdjustReason;
  /** Списываемые устройства реестра (только для reason = WRITE_OFF). На остатки не влияет. */
  deviceIds?: string[];
}

/** Результат инвентаризации: фактический остаток (абсолют), план сохраняем для аудита. */
export interface InventoryEvent extends EventBase {
  type: 'INVENTORY';
  at: string;
  itemKey: string;
  itemName: string;
  plan: number;
  fact: number;
  sessionId?: string;
}

/**
 * Выдача со склада (отбор по накладной/заказу). Всегда уменьшает остаток ячейки.
 * Отдельный тип, а не ADJUST: выдачи — это основной расход склада, по ним строятся отчёты
 * по движениям (ТЗ 5.3), а списания и корректировки учитываются отдельно.
 */
export interface IssueEvent extends EventBase {
  type: 'ISSUE';
  at: string;
  itemKey: string;
  itemName: string;
  quantity: number; // > 0
  docRef?: string; // номер заказа / накладной
  recipient?: string; // получатель / участок / бригада
  sessionId?: string; // один отбор = несколько выдач с одним sessionId
  /** Выдаваемые устройства реестра: карточки получают статус «Выдано» и адрес null. На остатки не влияет. */
  deviceIds?: string[];
}

export type WarehouseEvent = ReceiveEvent | MoveEvent | AdjustEvent | InventoryEvent | IssueEvent;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** То, что формирует UI; id и время добавляет createEvent. */
export type EventDraft = DistributiveOmit<WarehouseEvent, 'id' | 'ts'>;

export const EVENT_LABEL: Record<WarehouseEvent['type'], string> = {
  RECEIVE: 'Приёмка',
  MOVE: 'Перемещение',
  ISSUE: 'Выдача',
  ADJUST: 'Корректировка',
  INVENTORY: 'Инвентаризация',
};
export const REASON_LABEL: Record<AdjustReason, string> = {
  WRITE_OFF: 'Списание',
  CORRECTION: 'Корректировка',
};

function newId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createEvent(draft: EventDraft, now: number = Date.now()): WarehouseEvent {
  return { ...draft, id: newId(), ts: now } as WarehouseEvent;
}

// ───────────────────────── Снимок склада ─────────────────────────

export interface DerivedPosition extends PositionLike {
  address: string; // '04-A-07'
  itemKey: string;
  origin: 'excel' | 'event';
  touchedBy: string | null; // id последнего события, затронувшего позицию
}

export interface RejectedEvent {
  event: WarehouseEvent;
  reason: string;
}

/** События из экспортированной книги уже отражены в её остатках и повторно не накатываются. */
export function getUnappliedEvents(
  events: readonly WarehouseEvent[],
  embeddedEvents: readonly WarehouseEvent[],
): WarehouseEvent[] {
  if (embeddedEvents.length === 0) return [...events];
  const appliedIds = new Set(embeddedEvents.map((event) => event.id));
  return events.filter((event) => !appliedIds.has(event.id));
}

export interface Snapshot {
  positions: DerivedPosition[];
  byAddress: Map<string, DerivedPosition[]>;
  rejected: RejectedEvent[];
}

const toDerived = (p: PositionLike): DerivedPosition => ({
  ...p,
  address: formatAddress(p.rack, p.shelf, p.slot),
  itemKey: groupKeyOf(p),
  origin: 'excel',
  touchedBy: null,
});

const keyFor = (name: string, nomenclatureId: string | null): string =>
  groupKeyOf({ name, nomenclatureId } as PositionLike);

export const itemRefOf = (p: PositionLike): ItemRef => ({
  key: groupKeyOf(p),
  name: p.name,
  barcode: p.barcode,
  nomenclatureId: p.nomenclatureId,
  category: p.category,
});

export const newItemRef = (name: string, barcode: string): ItemRef => ({
  key: keyFor(name, null),
  name,
  barcode,
  nomenclatureId: null,
  category: null,
});

// ───────────────────────── Шаг применения события ─────────────────────────
// step() сначала проверяет всё, потом мутирует список. Возвращает текст ошибки или null.

const inCell = (list: DerivedPosition[], addr: string) => list.filter((p) => p.address === addr);
const findItem = (list: DerivedPosition[], addr: string, key: string) =>
  list.find((p) => p.address === addr && p.itemKey === key);

function placementError(list: DerivedPosition[], to: string, key: string): string | null {
  const occ = inCell(list, to);
  if (occ.length === 0 || occ.every((p) => p.itemKey === key)) return null;
  return `Ячейка ${to} занята: ${occ[0]!.name}`;
}

function remove(list: DerivedPosition[], p: DerivedPosition) {
  const i = list.indexOf(p);
  if (i >= 0) list.splice(i, 1);
}

function relocate(p: DerivedPosition, to: string, eventId: string) {
  const a = parseAddress(to)!;
  p.rack = a.rack;
  p.shelf = a.shelf;
  p.slot = a.slot;
  p.address = to;
  p.touchedBy = eventId;
}

function deposit(list: DerivedPosition[], to: string, item: ItemRef, qty: number, eventId: string) {
  const key = keyFor(item.name, item.nomenclatureId);
  const existing = findItem(list, to, key);
  if (existing) {
    existing.quantity = round6(existing.quantity + qty);
    existing.touchedBy = eventId;
    return;
  }
  const a = parseAddress(to)!;
  list.push({
    id: `evt-${eventId}`,
    rack: a.rack,
    shelf: a.shelf,
    slot: a.slot,
    name: item.name,
    barcode: item.barcode,
    quantity: round6(qty),
    nomenclatureId: item.nomenclatureId,
    category: item.category,
    address: to,
    itemKey: key,
    origin: 'event',
    touchedBy: eventId,
  });
}

function step(list: DerivedPosition[], e: WarehouseEvent): string | null {
  switch (e.type) {
    case 'RECEIVE': {
      const to = checkAddress(e.to);
      if (!to) return 'Некорректный адрес ячейки';
      if (!e.item.name.trim()) return 'Не указано наименование';
      if (!Number.isFinite(e.quantity) || e.quantity <= EPS) return 'Количество должно быть больше нуля';
      const err = placementError(list, to, keyFor(e.item.name, e.item.nomenclatureId));
      if (err) return err;
      deposit(list, to, e.item, e.quantity, e.id);
      return null;
    }

    case 'MOVE': {
      const from = checkAddress(e.from);
      const to = checkAddress(e.to);
      if (!from || !to) return 'Некорректный адрес ячейки';
      if (from === to) return 'Исходная и целевая ячейки совпадают';
      const src = findItem(list, from, e.itemKey);
      if (!src) return `В ячейке ${from} нет товара «${e.itemName}»`;
      if (!Number.isFinite(e.quantity) || e.quantity < 0) return 'Некорректное количество';

      // Если в Excel количество не распознано (0), позицию можно переместить только целиком с количеством 0.
      const { full, wholeUnit } = classifyFullOperation('MOVE', src.quantity, e.quantity);
      if (!wholeUnit && e.quantity <= EPS) return 'Количество должно быть больше нуля';
      if (e.quantity > src.quantity + EPS) return `В ${from} только ${src.quantity}`;

      const err = placementError(list, to, e.itemKey);
      if (err) return err;

      const target = findItem(list, to, e.itemKey);
      if (full && !target) {
        relocate(src, to, e.id); // позиция едет целиком: сохраняем id и исходную строку Excel
        return null;
      }
      const moved = full ? src.quantity : e.quantity;
      const ref = itemRefOf(src);
      if (full) remove(list, src);
      else {
        src.quantity = round6(src.quantity - e.quantity);
        src.touchedBy = e.id;
      }
      deposit(list, to, ref, moved, e.id);
      return null;
    }

    case 'ISSUE': {
      const at = checkAddress(e.at);
      if (!at) return 'Некорректный адрес ячейки';
      if (!Number.isFinite(e.quantity) || e.quantity <= EPS) return 'Количество к выдаче должно быть больше нуля';
      const p = findItem(list, at, e.itemKey);
      if (!p) return `В ячейке ${at} нет товара «${e.itemName}»`;
      if (p.quantity <= EPS) {
        return `В ячейке ${at} количество не указано в учёте — сначала проведите инвентаризацию`;
      }
      const next = round6(p.quantity - e.quantity);
      if (next < -EPS) return `Нельзя выдать ${e.quantity}: в ${at} только ${p.quantity}`;
      if (next <= EPS) remove(list, p);
      else {
        p.quantity = next;
        p.touchedBy = e.id;
      }
      return null;
    }

    case 'ADJUST': {
      const at = checkAddress(e.at);
      if (!at) return 'Некорректный адрес ячейки';
      if (!Number.isFinite(e.delta) || Math.abs(e.delta) <= EPS) return 'Изменение не может быть нулевым';
      const p = findItem(list, at, e.itemKey);
      if (!p) return `В ячейке ${at} нет товара «${e.itemName}»`;
      const next = round6(p.quantity + e.delta);
      if (next < -EPS) return `Нельзя списать ${-e.delta}: в ${at} только ${p.quantity}`;
      if (next <= EPS) remove(list, p);
      else {
        p.quantity = next;
        p.touchedBy = e.id;
      }
      return null;
    }

    case 'INVENTORY': {
      const at = checkAddress(e.at);
      if (!at) return 'Некорректный адрес ячейки';
      if (!Number.isFinite(e.fact) || e.fact < 0) return 'Некорректный фактический остаток';
      const p = findItem(list, at, e.itemKey);
      if (!p) return `В ячейке ${at} нет товара «${e.itemName}»`;
      if (Math.abs(e.fact - p.quantity) <= EPS) {
        p.touchedBy = e.id; // сверка сошлась: только фиксируем проверку
        return null;
      }
      if (e.fact <= EPS) remove(list, p);
      else {
        p.quantity = round6(e.fact);
        p.touchedBy = e.id;
      }
      return null;
    }

    default:
      return 'Неизвестный тип события';
  }
}

// ───────────────────────── Публичный API ─────────────────────────

/** Накатывает события на копию базы. Невалидные события не применяются, а попадают в rejected. */
export function applyEvents(base: readonly PositionLike[], events: readonly WarehouseEvent[]): Snapshot {
  const list = base.map(toDerived);
  const rejected: RejectedEvent[] = [];
  for (const event of events) {
    const reason = step(list, event);
    if (reason) rejected.push({ event, reason });
  }
  const byAddress = new Map<string, DerivedPosition[]>();
  for (const p of list) {
    const bucket = byAddress.get(p.address);
    if (bucket) bucket.push(p);
    else byAddress.set(p.address, [p]);
  }
  return { positions: list, byAddress, rejected };
}

/** Проверка нового события на текущем снимке (dry-run на копии, снимок не меняется). */
export function validateEvent(positions: readonly DerivedPosition[], e: WarehouseEvent): string | null {
  return step(positions.map((p) => ({ ...p })), e);
}

const devicesSuffix = (e: WarehouseEvent): string =>
  'deviceIds' in e && e.deviceIds?.length ? ` · устройств: ${e.deviceIds.length}` : '';

export function describeEvent(e: WarehouseEvent): string {
  switch (e.type) {
    case 'RECEIVE':
      return `${e.quantity} × ${e.item.name} → ${e.to}${e.docRef ? ` (накл. ${e.docRef})` : ''}`;
    case 'MOVE':
      return `${e.quantity} × ${e.itemName}: ${e.from} → ${e.to}${devicesSuffix(e)}`;
    case 'ISSUE': {
      const who = [e.recipient, e.docRef ? `накл. ${e.docRef}` : ''].filter(Boolean).join(', ');
      return `${e.quantity} × ${e.itemName}: выдано из ${e.at}${who ? ` (${who})` : ''}${devicesSuffix(e)}`;
    }
    case 'ADJUST':
      return `${e.at}: ${e.delta > 0 ? '+' : ''}${e.delta} × ${e.itemName} (${REASON_LABEL[e.reason]})${devicesSuffix(e)}`;
    case 'INVENTORY': {
      const d = round6(e.fact - e.plan);
      return `${e.at}: ${e.itemName} — план ${e.plan}, факт ${e.fact}${Math.abs(d) > EPS ? ` (Δ ${d > 0 ? '+' : ''}${d})` : ' ✓'}`;
    }
  }
}
