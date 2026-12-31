import { create } from 'zustand';
import { get as idbGet, set as idbSet } from 'idb-keyval';
import type { EquipmentDevice, EquipmentDraft } from '../domain/equipment';
import {
  applyOperationToDevices,
  manualHistoryEntries,
  migrateStoredDevices,
  revertOperationOnDevices,
  validateEquipment,
} from '../domain/equipment';
import type { WarehouseEvent } from '../domain/events';
import { hasCrossTabLocks, updateStored } from './idbUpdate';

const KEY_EQUIPMENT = 'wms:equipment:v1';
const KEY_BASE_FINGERPRINT = 'wms:equipment-base-fingerprint:v1';
let hydration: Promise<void> | null = null;

async function persist(key: string, value: unknown): Promise<void> {
  try {
    await idbSet(key, value);
  } catch (error) {
    console.error('IndexedDB: не удалось сохранить', key, error);
  }
}

async function persistDevices(
  devices: EquipmentDevice[],
  options: { replace?: boolean; removeIds?: string[] } = {},
): Promise<void> {
  if (!hasCrossTabLocks()) {
    await persist(KEY_EQUIPMENT, devices);
    return;
  }
  try {
    await updateStored<unknown>(KEY_EQUIPMENT, (stored) => {
      if (options.replace) return devices;
      const merged = new Map(migrateStoredDevices(stored).map((device) => [device.id, device]));
      for (const id of options.removeIds ?? []) merged.delete(id);
      for (const device of devices) {
        const current = merged.get(device.id);
        if (!current || device.updatedAt >= current.updatedAt) merged.set(device.id, device);
      }
      return [...merged.values()];
    });
  } catch (error) {
    console.error('IndexedDB: не удалось сохранить реестр оборудования', error);
  }
}

export const EQUIPMENT_BLOCKED_TEXT =
  'Реестр оборудования привязан к другой исходной книге. Загрузите исходную книгу реестра, подтвердите привязку на вкладке «Оборудование» после проверки или очистите реестр.';

interface EquipmentStateStore {
  devices: EquipmentDevice[];
  hydrated: boolean;
  /** Отпечаток книги, к которой привязан реестр (адреса устройств ссылаются на её ячейки). */
  baseFingerprint: string | null;
  equipmentBlocked: boolean;
  hydrate: () => Promise<void>;
  saveDevice: (draft: EquipmentDraft, id?: string, operator?: string) => string | null;
  deleteDevice: (id: string) => void;
  /** Синхронизация карточек со складской операцией (MOVE/ISSUE/ADJUST WRITE_OFF c deviceIds). */
  applyOperation: (event: WarehouseEvent) => void;
  /** Откат изменений операции («Отменить последнее» в журнале). */
  revertOperation: (eventId: string) => void;
  /**
   * Привязка к книге — зеркало журнала операций: пустой реестр принимает fingerprint,
   * совпадение разблокирует, другая книга блокирует до явного подтверждения или очистки.
   * embedded — реестр из листа WMS_EQUIPMENT (merge по id, побеждает свежий updatedAt).
   */
  bindToWorkbook: (fingerprint: string, embedded?: EquipmentDevice[] | null, embeddedFingerprint?: string | null) => Promise<boolean>;
  restoreEmbedded: (devices: EquipmentDevice[], fingerprint: string) => Promise<void>;
  confirmWorkbookBinding: (fingerprint: string) => Promise<void>;
  clearDevices: () => void;
}

export const useEquipmentStore = create<EquipmentStateStore>()((set, get) => ({
  devices: [],
  hydrated: false,
  baseFingerprint: null,
  equipmentBlocked: false,

  hydrate: async () => {
    if (get().hydrated) return;
    if (hydration) return hydration;

    hydration = (async () => {
      try {
        const [stored, baseFingerprint] = await Promise.all([
          idbGet<unknown>(KEY_EQUIPMENT),
          idbGet<string>(KEY_BASE_FINGERPRINT),
        ]);
        set((s) => {
          const saved = migrateStoredDevices(stored);
          const savedIds = new Set(saved.map((device) => device.id));
          // Карточки, добавленные до завершения hydrate, не теряем.
          const pending = s.devices.filter((device) => !savedIds.has(device.id));
          return {
            devices: [...saved, ...pending],
            baseFingerprint: s.baseFingerprint ?? (typeof baseFingerprint === 'string' ? baseFingerprint : null),
            hydrated: true,
          };
        });
      } catch (error) {
        console.error('Не удалось загрузить реестр оборудования', error);
        set({ hydrated: true });
      } finally {
        hydration = null;
      }
    })();

    await hydration;
  },

  saveDevice: (draft, id, operator = '') => {
    if (get().equipmentBlocked) return EQUIPMENT_BLOCKED_TEXT;
    const devices = get().devices;
    const error = validateEquipment(draft, devices, id);
    if (error) return error;

    const now = Date.now();
    const previous = id ? devices.find((device) => device.id === id) : undefined;
    const trimmed: EquipmentDraft = {
      ...draft,
      name: draft.name.trim(),
      manufacturer: draft.manufacturer.trim(),
      model: draft.model.trim(),
      serialNumber: draft.serialNumber.trim(),
      notes: draft.notes.trim(),
      issuedTo: draft.issuedTo?.trim() || null,
    };
    const device: EquipmentDevice = {
      ...trimmed,
      id: previous?.id ?? globalThis.crypto.randomUUID(),
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
      history: [...(previous?.history ?? []), ...manualHistoryEntries(previous ?? null, trimmed, now, operator)],
    };
    const next = previous
      ? devices.map((item) => item.id === id ? device : item)
      : [device, ...devices];
    set({ devices: next });
    void persistDevices(next);
    return null;
  },

  deleteDevice: (id) => {
    if (get().equipmentBlocked) return;
    const next = get().devices.filter((device) => device.id !== id);
    set({ devices: next });
    void persistDevices(next, { removeIds: [id] });
  },

  applyOperation: (event) => {
    if (get().equipmentBlocked) return;
    const devices = get().devices;
    const next = applyOperationToDevices(devices, event);
    if (next === devices) return;
    set({ devices: next });
    void persistDevices(next);
  },

  revertOperation: (eventId) => {
    const devices = get().devices;
    const next = revertOperationOnDevices(devices, eventId);
    if (next === devices) return;
    set({ devices: next });
    void persistDevices(next);
  },

  bindToWorkbook: async (fingerprint, embedded, embeddedFingerprint) => {
    await get().hydrate();
    const { devices, baseFingerprint } = get();
    if (embedded) {
      const hasEquipment = devices.length > 0 || embedded.length > 0;
      const localMismatch = hasEquipment && baseFingerprint !== fingerprint;
      const embeddedMismatch = hasEquipment && embeddedFingerprint !== undefined && embeddedFingerprint !== fingerprint;
      if (localMismatch || embeddedMismatch) {
        set({ equipmentBlocked: true });
        return false;
      }
      await get().restoreEmbedded(embedded, fingerprint);
      return true;
    }
    if (devices.length === 0) {
      let accepted = false;
      try {
        const stored = await updateStored<unknown>(KEY_BASE_FINGERPRINT, (current) =>
          typeof current === 'string' && current !== fingerprint && current !== baseFingerprint ? current : fingerprint);
        accepted = stored === fingerprint;
      } catch (error) {
        console.error('IndexedDB: не удалось проверить привязку реестра оборудования', error);
        accepted = true;
      }
      if (!accepted) {
        set({ equipmentBlocked: true });
        return false;
      }
      set({ baseFingerprint: fingerprint, equipmentBlocked: false });
      return true;
    }
    if (baseFingerprint === fingerprint) {
      set({ equipmentBlocked: false });
      return true;
    }
    set({ equipmentBlocked: true });
    return false;
  },

  restoreEmbedded: async (embedded, fingerprint) => {
    // Идемпотентный merge по id: побеждает карточка со свежим updatedAt.
    const byId = new Map(get().devices.map((device) => [device.id, device]));
    for (const device of embedded) {
      const current = byId.get(device.id);
      if (!current || device.updatedAt >= current.updatedAt) byId.set(device.id, device);
    }
    const next = [...byId.values()];
    set({ devices: next, baseFingerprint: fingerprint, equipmentBlocked: false, hydrated: true });
    await persistDevices(next);
    await persist(KEY_BASE_FINGERPRINT, fingerprint);
  },

  confirmWorkbookBinding: async (fingerprint) => {
    set({ baseFingerprint: fingerprint, equipmentBlocked: false });
    await persist(KEY_BASE_FINGERPRINT, fingerprint);
  },

  clearDevices: () => {
    set({ devices: [] });
    void persistDevices([], { replace: true });
  },
}));
