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

import {
  applyOperationToDevices,
  EQUIPMENT_STATES,
  manualHistoryEntries,
  migrateStoredDevices,
  parseEquipmentDevice,
  revertOperationOnDevices,
  validateEquipment,
  validateOperationDevices,
  type EquipmentDevice,
  type EquipmentDraft,
} from '../src/domain/equipment';
import { EQUIPMENT_BLOCKED_TEXT, useEquipmentStore } from '../src/store/equipmentStore';
import type { WarehouseEvent } from '../src/domain/events';

const draft: EquipmentDraft = {
  name: 'Коммутатор',
  manufacturer: 'Eltex',
  model: 'MES-2324',
  serialNumber: 'SN-001',
  state: 'working',
  address: '04-A-01',
  catalogId: null,
  issuedTo: null,
  notes: '',
};

const device: EquipmentDevice = {
  ...draft,
  id: 'device-1',
  createdAt: 1,
  updatedAt: 1,
  history: [],
};

const moveEvent: WarehouseEvent = {
  id: 'ev-move', ts: 100, operator: 'Иванов', type: 'MOVE',
  from: '04-A-01', to: '05-B-02', itemKey: 't:коммутатор', itemName: 'Коммутатор',
  quantity: 2, deviceIds: ['device-1'],
};

const issueEvent: WarehouseEvent = {
  id: 'ev-issue', ts: 200, operator: 'Иванов', type: 'ISSUE',
  at: '04-A-01', itemKey: 't:коммутатор', itemName: 'Коммутатор',
  quantity: 1, recipient: 'Участок №1', deviceIds: ['device-1'],
};

const writeOffEvent: WarehouseEvent = {
  id: 'ev-writeoff', ts: 300, operator: 'Иванов', type: 'ADJUST',
  at: '04-A-01', itemKey: 't:коммутатор', itemName: 'Коммутатор',
  delta: -1, reason: 'WRITE_OFF', deviceIds: ['device-1'],
};

describe('equipment registry', () => {
  beforeEach(() => {
    db.clear();
    getMock.mockReset();
    setMock.mockReset();
    getMock.mockImplementation(async (key: string) => db.get(key));
    setMock.mockImplementation(async (key: string, value: unknown) => { db.set(key, value); });
    useEquipmentStore.setState({ devices: [], hydrated: false, baseFingerprint: null, equipmentBlocked: false });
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
    expect(created.history).toHaveLength(1);
    expect(created.history[0]).toMatchObject({ source: 'manual', action: 'create' });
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

describe('equipment: связь со складскими операциями', () => {
  it('MOVE обновляет адрес устройства и пишет историю с eventId', () => {
    const next = applyOperationToDevices([device], moveEvent, 500);
    expect(next[0]).toMatchObject({ address: '05-B-02', state: 'working', updatedAt: 500 });
    expect(next[0].history).toHaveLength(1);
    expect(next[0].history[0]).toMatchObject({
      source: 'operation', action: 'move', eventId: 'ev-move', operator: 'Иванов',
      fromAddress: '04-A-01', toAddress: '05-B-02',
    });
  });

  it('ISSUE переводит карточку в «Выдано», сбрасывает адрес и фиксирует получателя', () => {
    const next = applyOperationToDevices([device], issueEvent, 600);
    expect(next[0]).toMatchObject({ address: null, state: 'issued', issuedTo: 'Участок №1' });
    expect(next[0].history[0]).toMatchObject({
      action: 'issue', fromAddress: '04-A-01', toAddress: null,
      fromState: 'working', toState: 'issued', fromIssuedTo: null, toIssuedTo: 'Участок №1',
    });
  });

  it('ADJUST WRITE_OFF списывает устройство: адрес null, прежний адрес остаётся в истории', () => {
    const next = applyOperationToDevices([device], writeOffEvent, 700);
    expect(next[0]).toMatchObject({ address: null, state: 'written_off' });
    expect(next[0].history[0]).toMatchObject({ action: 'write_off', fromAddress: '04-A-01', toAddress: null });
  });

  it('операции без deviceIds, RECEIVE/INVENTORY и ADJUST CORRECTION не трогают карточки', () => {
    const receive: WarehouseEvent = {
      id: 'ev-receive', ts: 1, operator: 'Тест', type: 'RECEIVE', to: '04-A-01',
      item: { key: 't:коммутатор', name: 'Коммутатор', barcode: '', nomenclatureId: null, category: null },
      quantity: 1,
    };
    const correction: WarehouseEvent = { ...writeOffEvent, reason: 'CORRECTION', delta: 1 };
    const moveWithoutDevices: WarehouseEvent = { ...moveEvent, deviceIds: undefined };
    expect(applyOperationToDevices([device], receive)).toEqual([device]);
    expect(applyOperationToDevices([device], correction)).toEqual([device]);
    expect(applyOperationToDevices([device], moveWithoutDevices)).toEqual([device]);
  });

  it('устройство из другой ячейки не меняется операцией', () => {
    const other: EquipmentDevice = { ...device, address: '09-C-03' };
    const next = applyOperationToDevices([other], moveEvent, 800);
    expect(next).toEqual([other]);
    expect(next[0].history).toHaveLength(0);
  });

  it('validateOperationDevices проверяет существование, адрес и количество', () => {
    expect(validateOperationDevices([device], moveEvent)).toBeNull();
    expect(validateOperationDevices([], moveEvent)).toContain('не найдено в реестре');
    const other: EquipmentDevice = { ...device, address: '09-C-03' };
    expect(validateOperationDevices([other], moveEvent)).toContain('не находится в ячейке 04-A-01');
    const manyIds: WarehouseEvent = { ...moveEvent, quantity: 1, deviceIds: ['device-1', 'device-2'] };
    const second: EquipmentDevice = { ...device, id: 'device-2', serialNumber: 'SN-002' };
    expect(validateOperationDevices([device, second], manyIds)).toContain('Отметьте не больше устройств');
    expect(validateOperationDevices([device], { ...moveEvent, deviceIds: undefined })).toBeNull();
  });

  it('revertOperationOnDevices возвращает адрес, состояние и передачу из истории', () => {
    const issued = applyOperationToDevices([device], issueEvent, 600);
    const reverted = revertOperationOnDevices(issued, 'ev-issue', 900);
    expect(reverted[0]).toMatchObject({ address: '04-A-01', state: 'working', issuedTo: null });
    expect(reverted[0].history).toHaveLength(2);
    expect(reverted[0].history[1]).toMatchObject({ action: 'revert', eventId: 'ev-issue', toAddress: '04-A-01' });
  });

  it('после отката последней операции можно откатить предыдущую', () => {
    const moved = applyOperationToDevices([device], moveEvent, 500);
    const nextMove: WarehouseEvent = {
      ...moveEvent,
      id: 'ev-move-next',
      from: '05-B-02',
      to: '06-C-03',
    };
    const movedAgain = applyOperationToDevices(moved, nextMove, 600);
    const undoNext = revertOperationOnDevices(movedAgain, 'ev-move-next', 700);
    expect(undoNext[0]).toMatchObject({ address: '05-B-02', state: 'working' });

    const undoFirst = revertOperationOnDevices(undoNext, 'ev-move', 800);
    expect(undoFirst[0]).toMatchObject({ address: '04-A-01', state: 'working' });
    expect(undoFirst[0].history.filter((entry) => entry.action === 'revert')).toHaveLength(2);
  });

  it('revert не затирает более свежие ручные правки карточки', () => {
    const moved = applyOperationToDevices([device], moveEvent, 500);
    const manualDraft: EquipmentDraft = { ...draft, address: '06-C-01', state: 'repair' };
    const manual = manualHistoryEntries(moved[0], manualDraft, 600);
    const edited: EquipmentDevice = { ...moved[0], address: '06-C-01', state: 'repair', history: [...moved[0].history, ...manual] };
    const reverted = revertOperationOnDevices([edited], 'ev-move', 900);
    expect(reverted[0]).toMatchObject({ address: '06-C-01', state: 'repair' });
    expect(reverted[0].history).toHaveLength(2);
  });

  it('повторный revert той же операции не меняет карточку', () => {
    const issued = applyOperationToDevices([device], issueEvent, 600);
    const reverted = revertOperationOnDevices(issued, 'ev-issue', 900);
    expect(revertOperationOnDevices(reverted, 'ev-issue', 1000)).toEqual(reverted);
  });

  it('manualHistoryEntries пишет создание и изменение, пустая правка истории не даёт', () => {
    const created = manualHistoryEntries(null, draft, 10);
    expect(created[0]).toMatchObject({ source: 'manual', action: 'create', toAddress: '04-A-01', toState: 'working' });
    expect(manualHistoryEntries(device, draft, 20)).toEqual([]);
    const updated = manualHistoryEntries(device, { ...draft, address: '05-B-02', issuedTo: 'Петров' }, 30);
    expect(updated[0]).toMatchObject({
      action: 'update', fromAddress: '04-A-01', toAddress: '05-B-02', fromIssuedTo: null, toIssuedTo: 'Петров',
    });
  });
});

describe('equipment: разбор и миграция сериализованных карточек', () => {
  it('parseEquipmentDevice дополняет старые карточки полями issuedTo и history', () => {
    const legacy = { ...device } as Record<string, unknown>;
    delete legacy.issuedTo;
    delete legacy.history;
    const parsed = parseEquipmentDevice(legacy);
    expect(parsed.issuedTo).toBeNull();
    expect(parsed.history).toEqual([]);
    expect(parsed).toMatchObject({ id: 'device-1', name: 'Коммутатор', address: '04-A-01' });
  });

  it('состояния «Новое» и «Б/у» имеют русские подписи и проходят строгий разбор карточки и истории', () => {
    expect(EQUIPMENT_STATES.find((item) => item.value === 'new')?.label).toBe('Новое');
    expect(EQUIPMENT_STATES.find((item) => item.value === 'used')?.label).toBe('Б/у');
    expect(parseEquipmentDevice({ ...device, state: 'new' }).state).toBe('new');
    expect(parseEquipmentDevice({ ...device, state: 'used' }).state).toBe('used');
    const withHistory = {
      ...device,
      state: 'used',
      history: [{ id: 'c-1', ts: 5, source: 'manual', action: 'update', fromState: 'new', toState: 'used' }],
    };
    expect(parseEquipmentDevice(withHistory).history[0]).toMatchObject({ fromState: 'new', toState: 'used' });
    // Старые состояния по-прежнему валидны — расширение списка ничего не ломает.
    expect(parseEquipmentDevice({ ...device, state: 'working' }).state).toBe('working');
  });

  it('parseEquipmentDevice отвергает неизвестное состояние и битую историю', () => {
    expect(() => parseEquipmentDevice({ ...device, state: 'broken' })).toThrow('неизвестное состояние');
    expect(() => parseEquipmentDevice({ ...device, history: [{ source: 'manual', action: 'nope' }] })).toThrow();
    expect(() => parseEquipmentDevice({ ...device, history: 'not-array' })).toThrow('массивом');
  });

  it('migrateStoredDevices пропускает повреждённые записи IndexedDB', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const migrated = migrateStoredDevices([device, { id: 'bad', name: '' }, null]);
    expect(migrated).toEqual([device]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('equipmentStore: операции, откат и привязка к книге', () => {
  beforeEach(() => {
    db.clear();
    getMock.mockReset();
    setMock.mockReset();
    getMock.mockImplementation(async (key: string) => db.get(key));
    setMock.mockImplementation(async (key: string, value: unknown) => { db.set(key, value); });
    useEquipmentStore.setState({ devices: [], hydrated: false, baseFingerprint: null, equipmentBlocked: false });
  });

  it('applyOperation и revertOperation обновляют стор и IndexedDB', async () => {
    useEquipmentStore.setState({ devices: [device], hydrated: true });
    useEquipmentStore.getState().applyOperation(moveEvent);
    await Promise.resolve();
    expect(useEquipmentStore.getState().devices[0].address).toBe('05-B-02');
    expect((db.get('wms:equipment:v1') as EquipmentDevice[])[0].address).toBe('05-B-02');

    useEquipmentStore.getState().revertOperation('ev-move');
    await Promise.resolve();
    expect(useEquipmentStore.getState().devices[0].address).toBe('04-A-01');
    expect((db.get('wms:equipment:v1') as EquipmentDevice[])[0].address).toBe('04-A-01');
  });

  it('пустой реестр принимает fingerprint книги', async () => {
    expect(await useEquipmentStore.getState().bindToWorkbook('book-a')).toBe(true);
    expect(useEquipmentStore.getState().baseFingerprint).toBe('book-a');
    expect(db.get('wms:equipment-base-fingerprint:v1')).toBe('book-a');
  });

  it('другая книга блокирует реестр до явного подтверждения или очистки', async () => {
    useEquipmentStore.setState({ devices: [device], hydrated: true, baseFingerprint: 'book-a' });
    expect(await useEquipmentStore.getState().bindToWorkbook('book-b')).toBe(false);
    expect(useEquipmentStore.getState().equipmentBlocked).toBe(true);
    expect(useEquipmentStore.getState().saveDevice(draft)).toBe(EQUIPMENT_BLOCKED_TEXT);
    expect(useEquipmentStore.getState().devices).toEqual([device]);

    await useEquipmentStore.getState().confirmWorkbookBinding('book-b');
    expect(useEquipmentStore.getState().equipmentBlocked).toBe(false);
    expect(useEquipmentStore.getState().devices).toEqual([device]);
    expect(db.get('wms:equipment-base-fingerprint:v1')).toBe('book-b');

    expect(await useEquipmentStore.getState().bindToWorkbook('book-c')).toBe(false);
    useEquipmentStore.getState().clearDevices();
    expect(await useEquipmentStore.getState().bindToWorkbook('book-c')).toBe(true);
    expect(useEquipmentStore.getState().equipmentBlocked).toBe(false);
  });

  it('restoreEmbedded идемпотентно сливает по id: побеждает свежий updatedAt', async () => {
    const local: EquipmentDevice = { ...device, updatedAt: 10 };
    useEquipmentStore.setState({ devices: [local], hydrated: true });
    const embedded: EquipmentDevice = { ...device, address: '05-B-02', updatedAt: 20 };

    await useEquipmentStore.getState().restoreEmbedded([embedded], 'book-a');
    expect(useEquipmentStore.getState().devices[0]).toMatchObject({ address: '05-B-02', updatedAt: 20 });
    const first = useEquipmentStore.getState().devices;
    await useEquipmentStore.getState().restoreEmbedded([embedded], 'book-a');
    expect(useEquipmentStore.getState().devices).toEqual(first);

    const stale: EquipmentDevice = { ...device, address: '09-C-03', updatedAt: 5 };
    await useEquipmentStore.getState().restoreEmbedded([stale], 'book-a');
    expect(useEquipmentStore.getState().devices[0].address).toBe('05-B-02');
    expect(db.get('wms:equipment-base-fingerprint:v1')).toBe('book-a');
  });

  it('embedded-реестр чужой книги блокируется без потери локальных карточек', async () => {
    useEquipmentStore.setState({ devices: [device], hydrated: true, baseFingerprint: 'book-a' });
    const embedded: EquipmentDevice = { ...device, id: 'device-foreign', updatedAt: 50 };
    expect(await useEquipmentStore.getState().bindToWorkbook('book-b', [embedded])).toBe(false);
    expect(useEquipmentStore.getState().equipmentBlocked).toBe(true);
    expect(useEquipmentStore.getState().devices).toEqual([device]);
  });

  it('локальные карточки без fingerprint блокируются при привязке к книге', async () => {
    useEquipmentStore.setState({ devices: [device], hydrated: true, baseFingerprint: null });

    expect(await useEquipmentStore.getState().bindToWorkbook('book-b', [])).toBe(false);
    expect(useEquipmentStore.getState().equipmentBlocked).toBe(true);
    expect(useEquipmentStore.getState().devices).toEqual([device]);
  });

  it('fingerprint встроенного реестра независимо блокирует только оборудование', async () => {
    useEquipmentStore.setState({ devices: [], hydrated: true, baseFingerprint: null });

    expect(await useEquipmentStore.getState().bindToWorkbook('book-a', [device], 'book-b')).toBe(false);
    expect(useEquipmentStore.getState().equipmentBlocked).toBe(true);
    expect(useEquipmentStore.getState().devices).toEqual([]);
  });

  it('при совпадающей локальной привязке обнаруживает чужой fingerprint встроенного реестра', async () => {
    useEquipmentStore.setState({ devices: [], hydrated: true, baseFingerprint: 'book-a' });

    expect(await useEquipmentStore.getState().bindToWorkbook('book-a', [device], 'book-b')).toBe(false);
    expect(useEquipmentStore.getState().equipmentBlocked).toBe(true);
    expect(useEquipmentStore.getState().devices).toEqual([]);
    expect(db.get('wms:equipment-base-fingerprint:v1')).toBeUndefined();
  });
});
