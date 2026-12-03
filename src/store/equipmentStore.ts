import { create } from 'zustand';
import { get as idbGet, set as idbSet } from 'idb-keyval';
import type { EquipmentDevice, EquipmentDraft } from '../domain/equipment';
import { validateEquipment } from '../domain/equipment';

const KEY_EQUIPMENT = 'wms:equipment:v1';

interface EquipmentStateStore {
  devices: EquipmentDevice[];
  hydrated: boolean;
  hydrate: () => Promise<void>;
  saveDevice: (draft: EquipmentDraft, id?: string) => string | null;
  deleteDevice: (id: string) => void;
}

export const useEquipmentStore = create<EquipmentStateStore>()((set, get) => ({
  devices: [],
  hydrated: false,

  hydrate: async () => {
    if (get().hydrated) return;
    try {
      const devices = await idbGet<EquipmentDevice[]>(KEY_EQUIPMENT);
      set({ devices: devices ?? [], hydrated: true });
    } catch (error) {
      console.error('Не удалось загрузить реестр оборудования', error);
      set({ hydrated: true });
    }
  },

  saveDevice: (draft, id) => {
    const devices = get().devices;
    const error = validateEquipment(draft, devices, id);
    if (error) return error;

    const now = Date.now();
    const previous = id ? devices.find((device) => device.id === id) : undefined;
    const device: EquipmentDevice = {
      ...draft,
      name: draft.name.trim(),
      manufacturer: draft.manufacturer.trim(),
      model: draft.model.trim(),
      serialNumber: draft.serialNumber.trim(),
      notes: draft.notes.trim(),
      id: previous?.id ?? globalThis.crypto.randomUUID(),
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
    };
    const next = previous
      ? devices.map((item) => item.id === id ? device : item)
      : [device, ...devices];
    set({ devices: next });
    void idbSet(KEY_EQUIPMENT, next).catch((error) => console.error('Не удалось сохранить реестр оборудования', error));
    return null;
  },

  deleteDevice: (id) => {
    const next = get().devices.filter((device) => device.id !== id);
    set({ devices: next });
    void idbSet(KEY_EQUIPMENT, next).catch((error) => console.error('Не удалось сохранить реестр оборудования', error));
  },
}));
