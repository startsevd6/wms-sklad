import { useEffect, useMemo } from 'react';
import { useWarehouseStore } from './warehouseStore';
import { useOperationsStore } from './operationsStore';
import { EQUIPMENT_BLOCKED_TEXT, useEquipmentStore } from './equipmentStore';
import { validateOperationDevices } from '../domain/equipment';
import { adaptPositions } from '../domain/positionAdapter';
import { createPositionIndex } from '../shared/lib/searchIndex';
import type { ParsedWorkbook, ResolvedMatch } from '../domain/types';
import type { PositionLike } from '../domain/analytics';
import {
  applyEvents,
  getUnappliedEvents,
  createEvent,
  validateEvent,
  type EventDraft,
  type Snapshot,
  type WarehouseEvent,
} from '../domain/events';

let baseCache: {
  src: ParsedWorkbook | null;
  links: Record<string, ResolvedMatch>;
  base: PositionLike[];
} | null = null;

let snapCache: {
  src: ParsedWorkbook | null;
  links: Record<string, ResolvedMatch>;
  events: readonly WarehouseEvent[];
  blocked: boolean;
  snap: Snapshot;
} | null = null;

function baseFor(parsed: ParsedWorkbook | null, links: Record<string, ResolvedMatch>): PositionLike[] {
  if (baseCache && baseCache.src === parsed && baseCache.links === links) return baseCache.base;
  const positions = Array.isArray(parsed?.positions) ? parsed.positions : [];
  const base = adaptPositions(positions, links, parsed?.catalog);
  baseCache = { src: parsed, links, base };
  return base;
}

/** Нереактивный доступ (для actions стора и обработчиков). */
export function getEffectiveSnapshot(): Snapshot {
  const { parsed, matchByNameKey } = useWarehouseStore.getState();
  const events = useOperationsStore.getState().events;
  const journalBlocked = useOperationsStore.getState().journalBlocked;
  if (
    snapCache &&
    snapCache.src === parsed &&
    snapCache.links === matchByNameKey &&
    snapCache.events === events &&
    snapCache.blocked === journalBlocked
  ) {
    return snapCache.snap;
  }
  const pendingEvents = journalBlocked ? [] : getUnappliedEvents(events, parsed?.embeddedEvents ?? []);
  const snap = applyEvents(baseFor(parsed, matchByNameKey), pendingEvents);
  snapCache = { src: parsed, links: matchByNameKey, events, blocked: journalBlocked, snap };
  return snap;
}

/** Реактивный снимок для компонентов. */
export function useEffectiveSnapshot(): Snapshot {
  const parsed = useWarehouseStore((s) => s.parsed);
  const matchByNameKey = useWarehouseStore((s) => s.matchByNameKey);
  const events = useOperationsStore((s) => s.events);
  const journalBlocked = useOperationsStore((s) => s.journalBlocked);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => getEffectiveSnapshot(), [parsed, matchByNameKey, events, journalBlocked]);
}

/** Вызвать один раз в App: грузит журнал из IndexedDB и кладёт снимок в warehouseStore. */
export function useSyncEffective(): Snapshot {
  const snap = useEffectiveSnapshot();
  useEffect(() => {
    void useOperationsStore.getState().hydrate();
  }, []);
  useEffect(() => {
    const { parsed, matchByNameKey } = useWarehouseStore.getState();
    useWarehouseStore.setState({
      effectivePositions: snap.positions,
      effectiveByAddress: snap.byAddress,
      ...(parsed ? { searchIndex: createPositionIndex(parsed, matchByNameKey, snap.positions) } : {}),
    });
  }, [snap]);
  return snap;
}

export type SubmitResult = { ok: true; event: WarehouseEvent } | { ok: false; error: string };

/** Единая точка записи: создать событие → проверить на текущем снимке → добавить в журнал. */
export function submitEvent(draft: EventDraft): SubmitResult {
  // ТЗ 4.3: в истории должно быть видно, кто провёл операцию. Без оператора запись не принимаем.
  if (useOperationsStore.getState().journalBlocked) {
    return { ok: false, error: 'Журнал заблокирован: загрузите исходную книгу, подтвердите привязку на вкладке «Операции» после проверки или очистите журнал перед началом работы с другой книгой.' };
  }
  if (!draft.operator.trim()) {
    return { ok: false, error: 'Укажите оператора (поле «Оператор» вверху): без него операция не попадёт в журнал' };
  }
  const equipment = useEquipmentStore.getState();
  if (equipment.equipmentBlocked) {
    return { ok: false, error: EQUIPMENT_BLOCKED_TEXT };
  }
  const deviceError = validateOperationDevices(equipment.devices, draft);
  if (deviceError) return { ok: false, error: deviceError };
  const snap = getEffectiveSnapshot();
  const event = createEvent({ ...draft, operator: draft.operator.trim() });
  const error = validateEvent(snap.positions, event);
  if (error) return { ok: false, error };
  useOperationsStore.getState().addEvent(event);
  // Карточки привязанных устройств обновляются вместе с журналом (адрес, статус, история).
  useEquipmentStore.getState().applyOperation(event);
  return { ok: true, event };
}
