import { create } from 'zustand';
import { get as idbGet, set as idbSet } from 'idb-keyval';
import { downloadWorkbook } from '../shared/lib/downloadWorkbook';
import type { DerivedPosition, WarehouseEvent } from '../domain/events';
import type { ParsedWorkbook } from '../domain/types';
import { EQUIPMENT_BLOCKED_TEXT, useEquipmentStore } from './equipmentStore';
import { hasCrossTabLocks, updateStored } from './idbUpdate';

const KEY_EVENTS = 'wms:events:v1';
const KEY_OPERATOR = 'wms:operator:v1';
const KEY_BASE_FINGERPRINT = 'wms:journal-base-fingerprint:v1';
let hydration: Promise<void> | null = null;

async function persist(key: string, value: unknown): Promise<void> {
  try {
    await idbSet(key, value);
  } catch (err) {
    console.error('IndexedDB: не удалось сохранить', key, err);
  }
}

function storedEvents(value: unknown): WarehouseEvent[] {
  if (!Array.isArray(value)) return [];
  return value.filter((event): event is WarehouseEvent => {
    if (typeof event !== 'object' || event === null) return false;
    const item = event as Record<string, unknown>;
    if (typeof item.id !== 'string' || typeof item.ts !== 'number' || !Number.isFinite(item.ts)
      || typeof item.operator !== 'string') return false;
    const strings = (...keys: string[]) => keys.every((key) => typeof item[key] === 'string');
    const quantity = (key: string) => typeof item[key] === 'number' && Number.isFinite(item[key]);
    switch (item.type) {
      case 'RECEIVE': {
        const ref = item.item;
        return strings('to') && quantity('quantity') && typeof ref === 'object' && ref !== null
          && ['key', 'name', 'barcode'].every((key) => typeof (ref as Record<string, unknown>)[key] === 'string');
      }
      case 'MOVE': return strings('from', 'to', 'itemKey', 'itemName') && quantity('quantity');
      case 'ISSUE': return strings('at', 'itemKey', 'itemName') && quantity('quantity');
      case 'ADJUST': return strings('at', 'itemKey', 'itemName') && quantity('delta')
        && (item.reason === 'WRITE_OFF' || item.reason === 'CORRECTION');
      case 'INVENTORY': return strings('at', 'itemKey', 'itemName') && quantity('plan') && quantity('fact');
      default: return false;
    }
  });
}

async function persistEvents(
  events: WarehouseEvent[],
  mode: 'merge' | 'replace' | 'remove' = 'merge',
  removeIds: string[] = [],
): Promise<void> {
  if (!hasCrossTabLocks()) {
    await persist(KEY_EVENTS, events);
    return;
  }
  try {
    await updateStored<unknown>(KEY_EVENTS, (current) => {
      if (mode === 'replace') return events;
      const merged = new Map(storedEvents(current).map((event) => [event.id, event]));
      if (mode === 'remove') {
        for (const id of removeIds) merged.delete(id);
      } else {
        for (const event of events) merged.set(event.id, event);
      }
      return [...merged.values()];
    });
  } catch (err) {
    console.error('IndexedDB: не удалось сохранить журнал', err);
  }
}

interface OperationsState {
  events: WarehouseEvent[];
  operator: string;
  hydrated: boolean;
  baseFingerprint: string | null;
  journalBlocked: boolean;
  bindToWorkbook: (fingerprint: string) => Promise<boolean>;
  /** Встроенная история книги (WMS_META). false — журнал принадлежит другой книге и заблокирован, ничего не перезаписано. */
  restoreEmbeddedHistory: (events: WarehouseEvent[], fingerprint: string) => Promise<boolean>;
  confirmWorkbookBinding: (fingerprint: string) => Promise<void>;
  hydrate: () => Promise<void>;
  addEvent: (event: WarehouseEvent) => void;
  undoLastEvent: () => WarehouseEvent | undefined;
  clearEvents: () => void;
  replaceEvents: (events: WarehouseEvent[]) => void;
  setOperator: (name: string) => void;
  exportXlsx: (parsed: ParsedWorkbook, positions: readonly DerivedPosition[], filename?: string) => void;
}

export const useOperationsStore = create<OperationsState>()((set, get) => ({
  events: [],
  operator: '',
  hydrated: false,
  baseFingerprint: null,
  journalBlocked: false,

  hydrate: async () => {
    if (get().hydrated) return;
    if (hydration) return hydration;

    hydration = (async () => {
      try {
        const [events, operator, baseFingerprint] = await Promise.all([
          idbGet<WarehouseEvent[]>(KEY_EVENTS),
          idbGet<string>(KEY_OPERATOR),
          idbGet<string>(KEY_BASE_FINGERPRINT),
        ]);
        set((s) => {
          const savedEvents = storedEvents(events);
          const savedIds = new Set(savedEvents.map((event) => event.id));
          const pendingEvents = s.events.filter((event) => !savedIds.has(event.id));
          return {
            events: [...savedEvents, ...pendingEvents],
            operator: s.operator || operator || '',
            baseFingerprint: typeof baseFingerprint === 'string' ? baseFingerprint : null,
            hydrated: true,
          };
        });
      } catch (err) {
        console.error('IndexedDB: не удалось прочитать журнал', err);
        set({ hydrated: true });
      } finally {
        hydration = null;
      }
    })();

    await hydration;
  },

  bindToWorkbook: async (fingerprint) => {
    await get().hydrate();
    const { events, baseFingerprint } = get();
    if (events.length === 0) {
      let accepted = false;
      try {
        const stored = await updateStored<unknown>(KEY_BASE_FINGERPRINT, (current) =>
          typeof current === 'string' && current !== fingerprint && current !== baseFingerprint ? current : fingerprint);
        accepted = stored === fingerprint;
      } catch (err) {
        console.error('IndexedDB: не удалось проверить привязку журнала', err);
        accepted = true;
      }
      if (!accepted) {
        set({ journalBlocked: true });
        return false;
      }
      set({ baseFingerprint: fingerprint, journalBlocked: false });
      return true;
    }
    if (baseFingerprint === fingerprint) {
      set({ journalBlocked: false });
      return true;
    }
    set({ journalBlocked: true });
    return false;
  },

  confirmWorkbookBinding: async (fingerprint) => {
    set({ baseFingerprint: fingerprint, journalBlocked: false });
    await persist(KEY_BASE_FINGERPRINT, fingerprint);
  },

  restoreEmbeddedHistory: async (embedded, fingerprint) => {
    await get().hydrate();
    const { events: local, baseFingerprint } = get();
    // Непустой локальный журнал другой книги не затираем: блокируем, как это делает реестр оборудования.
    if (local.length > 0 && baseFingerprint !== fingerprint) {
      set({ journalBlocked: true });
      return false;
    }
    // Встроенные события уже отражены в остатках книги; локальные, которых в файле нет
    // (операции после импорта/выгрузки), сохраняем и накатываем поверх.
    const embeddedIds = new Set(embedded.map((event) => event.id));
    const events = [...embedded, ...local.filter((event) => !embeddedIds.has(event.id))];
    set({ events, baseFingerprint: fingerprint, journalBlocked: false, hydrated: true });
    await persistEvents(events);
    await persist(KEY_BASE_FINGERPRINT, fingerprint);
    return true;
  },

  addEvent: (event) => {
    if (get().journalBlocked) return;
    const events = [...get().events, event];
    set({ events });
    void persistEvents(events);
  },

  undoLastEvent: () => {
    const { events } = get();
    const last = events[events.length - 1];
    if (!last) return undefined;
    const next = events.slice(0, -1);
    set({ events: next });
    void persistEvents(next, 'remove', [last.id]);
    // Откат операции возвращает и карточки привязанных устройств (адрес/статус/передачу).
    useEquipmentStore.getState().revertOperation(last.id);
    return last;
  },

  clearEvents: () => {
    set({ events: [] });
    void persistEvents([], 'replace');
  },

  replaceEvents: (events) => {
    set({ events });
    void persistEvents(events, 'replace');
  },

  setOperator: (operator) => {
    set({ operator });
    void persist(KEY_OPERATOR, operator);
  },

  exportXlsx: (parsed, positions, filename = 'sklad-obnovlennyy.xlsx') => {
    if (get().journalBlocked) throw new Error('Экспорт заблокирован: журнал не соответствует исходной книге.');
    const equipment = useEquipmentStore.getState();
    if (equipment.equipmentBlocked) throw new Error(`Экспорт заблокирован: ${EQUIPMENT_BLOCKED_TEXT}`);
    downloadWorkbook(parsed.sourceBuffer, parsed.positions, positions, get().events, filename, parsed.fingerprint, equipment.devices);
  },
}));
