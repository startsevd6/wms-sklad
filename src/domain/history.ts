// История операций (ТЗ 4.3, 5.3): выборки из журнала событий. Чистая логика без React и хранилищ.

import { EPS, describeEvent, EVENT_LABEL, type WarehouseEvent } from './events';
import { foldYo } from '../shared/lib/normalize';

/** Ячейки, которых касается событие (откуда/куда). */
export function eventAddresses(e: WarehouseEvent): string[] {
  switch (e.type) {
    case 'RECEIVE':
      return [e.to];
    case 'MOVE':
      return [e.from, e.to];
    default:
      return [e.at];
  }
}

export function eventItemKey(e: WarehouseEvent): string {
  return e.type === 'RECEIVE' ? e.item.key : e.itemKey;
}

/** История одного товара по всем ячейкам: от новых к старым. */
export function eventsForItem(events: readonly WarehouseEvent[], itemKey: string): WarehouseEvent[] {
  return events.filter((e) => eventItemKey(e) === itemKey).reverse();
}

/** История ячейки: что принимали, выдавали, перемещали и проверяли именно в ней. От новых к старым. */
export function eventsForCell(events: readonly WarehouseEvent[], address: string): WarehouseEvent[] {
  return events.filter((e) => eventAddresses(e).includes(address)).reverse();
}

export interface EventFilter {
  type?: WarehouseEvent['type'] | '';
  /** Подстрока: ищется в описании, операторе, комментарии, накладной и получателе. */
  text?: string;
  /** Границы по дате, включительно; формат из <input type="date">: «2026-12-02». */
  from?: string;
  to?: string;
}

const dayStart = (iso: string) => new Date(`${iso}T00:00:00`).getTime();
const dayEnd = (iso: string) => new Date(`${iso}T23:59:59.999`).getTime();

function searchable(e: WarehouseEvent): string {
  const extra =
    e.type === 'ISSUE'
      ? [e.recipient, e.docRef]
      : e.type === 'RECEIVE'
        ? [e.docRef, e.item.barcode]
        : [];
  return foldYo(
    [EVENT_LABEL[e.type], describeEvent(e), e.operator, e.note, ...extra]
      .filter(Boolean)
      .join(' '),
  );
}

/** Фильтр журнала по типу, периоду и тексту. Порядок событий сохраняется. */
export function filterEvents(events: readonly WarehouseEvent[], f: EventFilter): WarehouseEvent[] {
  const text = foldYo((f.text ?? '').trim());
  const from = f.from ? dayStart(f.from) : -Infinity;
  const to = f.to ? dayEnd(f.to) : Infinity;
  return events.filter((e) => {
    if (f.type && e.type !== f.type) return false;
    if (e.ts < from || e.ts > to) return false;
    return !text || searchable(e).includes(text);
  });
}

/** Когда позиция последний раз проверялась инвентаризацией: ключ `адрес|itemKey` → время. */
export function lastCheckMap(events: readonly WarehouseEvent[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const e of events) {
    if (e.type !== 'INVENTORY') continue;
    const key = `${e.at}|${e.itemKey}`;
    if (e.ts >= (map.get(key) ?? -Infinity)) map.set(key, e.ts);
  }
  return map;
}

/** Совпал ли факт с планом в событии инвентаризации. */
export const inventoryMatched = (e: Extract<WarehouseEvent, { type: 'INVENTORY' }>): boolean =>
  Math.abs(e.fact - e.plan) <= EPS;
