import { beforeEach, describe, expect, it, vi } from 'vitest';

const { db, getMock, setMock } = vi.hoisted(() => ({
  db: new Map<string, unknown>(),
  getMock: vi.fn(),
  setMock: vi.fn(),
}));

vi.mock('idb-keyval', () => ({
  get: getMock,
  set: setMock,
}));

import { validateEquipment, type EquipmentDevice, type EquipmentDraft } from '../src/domain/equipment';
import { useEquipmentStore } from '../src/store/equipmentStore';

const draft: EquipmentDraft = {
  name: 'Коммутатор',
  manufacturer: 'Eltex',
  model: 'MES-2324',
  serialNumber: 'SN-001',
  state: 'working',
  address: '04-A-01',
  catalogId: null,
  notes: '',
};

const device: EquipmentDevice = {
  ...draft,
  id: 'device-1',
  createdAt: 1,
  updatedAt: 1,
};

describe('equipment registry', () => {
  beforeEach(() => {
    db.clear();
    getMock.mockReset();
    setMock.mockReset();
    getMock.mockImplementation(async (key: string) => db.get(key));
    setMock.mockImplementation(async (key: string, value: unknown) => { db.set(key, value); });
    useEquipmentStore.setState({ devices: [], hydrated: false });
  });

  it('requires a device name', () => {
    expect(validateEquipment({ ...draft, name: '  ' }, [])).toBe('Укажите наименование устройства.');
  });

  it('rejects duplicate serial numbers regardless of letter case', () => {
    expect(validateEquipment({ ...draft, serialNumber: 'sn-001' }, [device])).toContain('уже есть');
  });

  it('allows the same serial when editing its own card', () => {
    expect(validateEquipment(draft, [device], device.id)).toBeNull();
  });

  it('creates, updates and deletes a device card', async () => {
    const error = useEquipmentStore.getState().saveDevice(draft);
    expect(error).toBeNull();
    await Promise.resolve();
    const created = useEquipmentStore.getState().devices[0];
    expect(created).toMatchObject({ name: 'Коммутатор', manufacturer: 'Eltex', serialNumber: 'SN-001' });
    expect(db.get('wms:equipment:v1')).toEqual([created]);

    expect(useEquipmentStore.getState().saveDevice({ ...draft, model: 'MES-2324B' }, created.id)).toBeNull();
    expect(useEquipmentStore.getState().devices[0]?.model).toBe('MES-2324B');

    useEquipmentStore.getState().deleteDevice(created.id);
    await Promise.resolve();
    expect(useEquipmentStore.getState().devices).toEqual([]);
    expect(db.get('wms:equipment:v1')).toEqual([]);
  });

  it('restores equipment cards from IndexedDB', async () => {
    db.set('wms:equipment:v1', [device]);
    await useEquipmentStore.getState().hydrate();
    expect(useEquipmentStore.getState()).toMatchObject({ devices: [device], hydrated: true });
  });
});
