import { create } from 'zustand';
import { get as idbGet, set as idbSet } from 'idb-keyval';
import { downloadWorkbook } from '../domain/exportXlsx';
import type { DerivedPosition, WarehouseEvent } from '../domain/events';
import type { ParsedWorkbook } from '../domain/types';

const KEY_EVENTS = 'wms:events:v1';
const KEY_OPERATOR = 'wms:operator:v1';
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

  hydrate: async () => {
    if (get().hydrated) return;
    if (hydration) return hydration;

    hydration = (async () => {
      try {
        const [events, operator] = await Promise.all([
          idbGet<WarehouseEvent[]>(KEY_EVENTS),
          idbGet<string>(KEY_OPERATOR),
        ]);
        set((s) => {
          const savedEvents = events ?? [];
          const savedIds = new Set(savedEvents.map((event) => event.id));
          const pendingEvents = s.events.filter((event) => !savedIds.has(event.id));
          return {
            events: [...savedEvents, ...pendingEvents],
            operator: s.operator || operator || '',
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

  addEvent: (event) => {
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
    downloadWorkbook(parsed.sourceBuffer, parsed.positions, positions, get().events, filename);
  },
}));
