import { create } from 'zustand';
import { get as idbGet, set as idbSet } from 'idb-keyval';
import { downloadWorkbook } from '../domain/exportXlsx';
import type { DerivedPosition, WarehouseEvent } from '../domain/events';
import type { ParsedWorkbook } from '../domain/types';
import { EQUIPMENT_BLOCKED_TEXT, useEquipmentStore } from './equipmentStore';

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
          const savedEvents = events ?? [];
          const savedIds = new Set(savedEvents.map((event) => event.id));
          const pendingEvents = s.events.filter((event) => !savedIds.has(event.id));
          return {
            events: [...savedEvents, ...pendingEvents],
            operator: s.operator || operator || '',
            baseFingerprint: baseFingerprint ?? null,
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
      await idbSet(KEY_BASE_FINGERPRINT, fingerprint);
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
    await persist(KEY_EVENTS, events);
    await persist(KEY_BASE_FINGERPRINT, fingerprint);
    return true;
  },

  addEvent: (event) => {
    if (get().journalBlocked) return;
    const events = [...get().events, event];
    set({ events });
    void persist(KEY_EVENTS, events);
  },

  undoLastEvent: () => {
    const { events } = get();
    const last = events[events.length - 1];
    if (!last) return undefined;
    const next = events.slice(0, -1);
    set({ events: next });
    void persist(KEY_EVENTS, next);
    // Откат операции возвращает и карточки привязанных устройств (адрес/статус/передачу).
    useEquipmentStore.getState().revertOperation(last.id);
    return last;
  },

  clearEvents: () => {
    set({ events: [] });
    void persist(KEY_EVENTS, []);
  },

  replaceEvents: (events) => {
    set({ events });
    void persist(KEY_EVENTS, events);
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
