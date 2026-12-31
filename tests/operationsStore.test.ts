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

import { useOperationsStore } from '../src/store/operationsStore';
import { useEquipmentStore } from '../src/store/equipmentStore';
import { EQUIPMENT_STATES, type EquipmentDevice } from '../src/domain/equipment';
import type { WarehouseEvent } from '../src/domain/events';

const makeEvent = (id: string): WarehouseEvent => ({
  id,
  ts: Number(id),
  operator: 'test',
  type: 'RECEIVE',
  to: '04-A-01',
  item: {
    key: 't:коммутатор',
    name: 'Коммутатор',
    barcode: '4600001',
    nomenclatureId: null,
    category: null,
  },
  quantity: 1,
});

describe('operationsStore: журнал и сохранение', () => {
  beforeEach(() => {
    db.clear();
    getMock.mockReset();
    setMock.mockReset();
    getMock.mockImplementation(async (key: string) => db.get(key));
    setMock.mockImplementation(async (key: string, value: unknown) => {
      db.set(key, value);
    });
    useOperationsStore.setState({
      events: [],
      operator: '',
      hydrated: false,
      baseFingerprint: null,
      journalBlocked: false,
    });
    useEquipmentStore.setState({ devices: [], hydrated: false, baseFingerprint: null, equipmentBlocked: false });
  });

  it('восстанавливает журнал и имя оператора из IndexedDB', async () => {
    db.set('wms:events:v1', [makeEvent('1')]);
    db.set('wms:operator:v1', 'Иванов');

    await useOperationsStore.getState().hydrate();

    expect(useOperationsStore.getState()).toMatchObject({
      events: [makeEvent('1')],
      operator: 'Иванов',
      hydrated: true,
    });
  });

  it('сохраняет новое событие и не меняет прежний массив', async () => {
    const first = makeEvent('1');
    const second = makeEvent('2');
    useOperationsStore.getState().addEvent(first);
    const previous = useOperationsStore.getState().events;

    useOperationsStore.getState().addEvent(second);
    await Promise.resolve();

    expect(useOperationsStore.getState().events).toEqual([first, second]);
    expect(previous).toEqual([first]);
    expect(db.get('wms:events:v1')).toEqual([first, second]);
  });

  it('отменяет только последнее событие и сохраняет результат', async () => {
    const first = makeEvent('1');
    const second = makeEvent('2');
    useOperationsStore.setState({ events: [first, second] });

    expect(useOperationsStore.getState().undoLastEvent()).toEqual(second);
    await Promise.resolve();

    expect(useOperationsStore.getState().events).toEqual([first]);
    expect(db.get('wms:events:v1')).toEqual([first]);
  });

  it('возвращает undefined при отмене пустого журнала', () => {
    expect(useOperationsStore.getState().undoLastEvent()).toBeUndefined();
    expect(useOperationsStore.getState().events).toEqual([]);
  });

  it('очищает журнал и сохраняет пустой массив', async () => {
    useOperationsStore.setState({ events: [makeEvent('1')] });

    useOperationsStore.getState().clearEvents();
    await Promise.resolve();

    expect(useOperationsStore.getState().events).toEqual([]);
    expect(db.get('wms:events:v1')).toEqual([]);
  });

  it('сохраняет имя оператора отдельно от журнала', async () => {
    useOperationsStore.getState().setOperator('Петров');
    await Promise.resolve();

    expect(useOperationsStore.getState().operator).toBe('Петров');
    expect(db.get('wms:operator:v1')).toBe('Петров');
  });

  it('блокирует старый журнал без fingerprint и сохраняет события', async () => {
    const event = makeEvent('1');
    db.set('wms:events:v1', [event]);
    await useOperationsStore.getState().hydrate();

    expect(await useOperationsStore.getState().bindToWorkbook('book-a')).toBe(false);
    expect(useOperationsStore.getState().journalBlocked).toBe(true);
    expect(useOperationsStore.getState().events).toEqual([event]);
    expect(db.get('wms:events:v1')).toEqual([event]);
  });

  it('разрешает только книгу с fingerprint журнала', async () => {
    db.set('wms:events:v1', [makeEvent('1')]);
    db.set('wms:journal-base-fingerprint:v1', 'book-a');
    await useOperationsStore.getState().hydrate();

    expect(await useOperationsStore.getState().bindToWorkbook('book-a')).toBe(true);
    expect(await useOperationsStore.getState().bindToWorkbook('book-b')).toBe(false);
    expect(useOperationsStore.getState().journalBlocked).toBe(true);
    expect(useOperationsStore.getState().events).toHaveLength(1);

    useOperationsStore.getState().clearEvents();
    expect(await useOperationsStore.getState().bindToWorkbook('book-b')).toBe(true);
    expect(useOperationsStore.getState().journalBlocked).toBe(false);
    expect(useOperationsStore.getState().baseFingerprint).toBe('book-b');
  });

  it('блокировка журнала не блокирует независимый реестр оборудования', async () => {
    useOperationsStore.setState({ events: [makeEvent('1')], hydrated: true, baseFingerprint: 'journal-book' });
    useEquipmentStore.setState({ devices: [], hydrated: true, baseFingerprint: null });

    expect(await useOperationsStore.getState().bindToWorkbook('new-book')).toBe(false);
    expect(await useEquipmentStore.getState().bindToWorkbook('new-book')).toBe(true);
    expect(useOperationsStore.getState().journalBlocked).toBe(true);
    expect(useEquipmentStore.getState().equipmentBlocked).toBe(false);
  });

  it('блокировка реестра оборудования не блокирует независимый журнал', async () => {
    useOperationsStore.setState({ events: [], hydrated: true, baseFingerprint: null });
    useEquipmentStore.setState({ devices: [{
      id: 'device-1', name: 'Коммутатор', manufacturer: '', model: '', serialNumber: '', state: 'working',
      address: '04-A-01', catalogId: null, issuedTo: null, notes: '', createdAt: 1, updatedAt: 1, history: [],
    }], hydrated: true, baseFingerprint: 'equipment-book' });

    expect(await useOperationsStore.getState().bindToWorkbook('new-book')).toBe(true);
    expect(await useEquipmentStore.getState().bindToWorkbook('new-book')).toBe(false);
    expect(useOperationsStore.getState().journalBlocked).toBe(false);
    expect(useEquipmentStore.getState().equipmentBlocked).toBe(true);
  });

  it('разрешает явную привязку старого журнала без потери событий', async () => {
    const event = makeEvent('1');
    useOperationsStore.setState({ events: [event], journalBlocked: true });

    await useOperationsStore.getState().confirmWorkbookBinding('confirmed-book');

    expect(useOperationsStore.getState().journalBlocked).toBe(false);
    expect(useOperationsStore.getState().events).toEqual([event]);
    expect(db.get('wms:journal-base-fingerprint:v1')).toBe('confirmed-book');
  });

  it('не теряет ранее сохранённые события, если новое событие добавлено до завершения hydrate', async () => {
    const persisted = makeEvent('1');
    const fresh = makeEvent('2');
    let resolveEvents!: (value: WarehouseEvent[] | undefined) => void;

    getMock.mockImplementation((key: string) => {
      if (key === 'wms:events:v1') {
        return new Promise<WarehouseEvent[] | undefined>((resolve) => {
          resolveEvents = resolve;
        });
      }
      return Promise.resolve(undefined);
    });

    const hydration = useOperationsStore.getState().hydrate();
    useOperationsStore.getState().addEvent(fresh);
    resolveEvents([persisted]);
    await hydration;

    expect(useOperationsStore.getState().events).toEqual([persisted, fresh]);
  });
});

describe('operationsStore: откат операций с устройствами', () => {
  const device: EquipmentDevice = {
    id: 'device-1', name: 'Коммутатор', manufacturer: 'Eltex', model: 'MES-2324',
    serialNumber: 'SN-001', state: 'working', address: '04-A-01', catalogId: null,
    issuedTo: null, notes: '', createdAt: 1, updatedAt: 1, history: [],
  };
  const moveEvent: WarehouseEvent = {
    id: 'move-1', ts: 100, operator: 'test', type: 'MOVE',
    from: '04-A-01', to: '05-B-02', itemKey: 't:коммутатор', itemName: 'Коммутатор',
    quantity: 1, deviceIds: ['device-1'],
  };

  beforeEach(() => {
    db.clear();
    getMock.mockReset();
    setMock.mockReset();
    getMock.mockImplementation(async (key: string) => db.get(key));
    setMock.mockImplementation(async (key: string, value: unknown) => { db.set(key, value); });
    useOperationsStore.setState({ events: [], operator: '', hydrated: true, baseFingerprint: null, journalBlocked: false });
    useEquipmentStore.setState({ devices: [device], hydrated: true, baseFingerprint: null, equipmentBlocked: false });
  });

  it('«Отменить последнее» возвращает карточку устройства в прежнюю ячейку', async () => {
    useEquipmentStore.getState().applyOperation(moveEvent);
    useOperationsStore.getState().addEvent(moveEvent);
    expect(useEquipmentStore.getState().devices[0].address).toBe('05-B-02');

    expect(useOperationsStore.getState().undoLastEvent()).toEqual(moveEvent);
    await Promise.resolve();

    const restored = useEquipmentStore.getState().devices[0];
    expect(restored.address).toBe('04-A-01');
    expect(restored.history[restored.history.length - 1]).toMatchObject({ action: 'revert', eventId: 'move-1' });
    expect((db.get('wms:equipment:v1') as EquipmentDevice[])[0].address).toBe('04-A-01');
  });

  it('очистка журнала не откатывает текущее состояние устройств', () => {
    useEquipmentStore.getState().applyOperation(moveEvent);
    useOperationsStore.getState().addEvent(moveEvent);

    useOperationsStore.getState().clearEvents();

    expect(useOperationsStore.getState().events).toEqual([]);
    expect(useEquipmentStore.getState().devices[0].address).toBe('05-B-02');
  });

  it('полный и частичный MOVE синхронизируют восемь состояний; undo и очистка журнала сохраняют ожидаемый снимок', async () => {
    const cards = EQUIPMENT_STATES.map((item, index): EquipmentDevice => ({
      ...device,
      id: `device-${index + 1}`,
      serialNumber: `SN-${index + 1}`,
      state: item.value,
    }));
    useEquipmentStore.setState({ devices: cards, hydrated: true });

    const partial: WarehouseEvent = { ...moveEvent, id: 'move-partial-eight', quantity: 2, deviceIds: ['device-1', 'device-2'] };
    useEquipmentStore.getState().applyOperation(partial);
    useOperationsStore.getState().addEvent(partial);
    expect(useEquipmentStore.getState().devices.map((item) => item.address)).toEqual([
      '05-B-02', '05-B-02', ...Array(6).fill('04-A-01'),
    ]);
    expect(useEquipmentStore.getState().devices.map((item) => item.state)).toEqual(EQUIPMENT_STATES.map((item) => item.value));

    expect(useOperationsStore.getState().undoLastEvent()).toEqual(partial);
    expect(useEquipmentStore.getState().devices.map((item) => item.address)).toEqual(Array(8).fill('04-A-01'));
    expect(useEquipmentStore.getState().devices.map((item) => item.state)).toEqual(EQUIPMENT_STATES.map((item) => item.value));

    const full: WarehouseEvent = {
      ...moveEvent,
      id: 'move-full-eight',
      to: '06-C-03',
      quantity: 8,
      deviceIds: cards.map((item) => item.id),
    };
    useEquipmentStore.getState().applyOperation(full);
    useOperationsStore.getState().addEvent(full);
    useOperationsStore.getState().clearEvents();
    await Promise.resolve();

    expect(useOperationsStore.getState().events).toEqual([]);
    expect(useEquipmentStore.getState().devices.map((item) => item.address)).toEqual(Array(8).fill('06-C-03'));
    expect(useEquipmentStore.getState().devices.map((item) => item.state)).toEqual(EQUIPMENT_STATES.map((item) => item.value));
  });
});

describe('operationsStore: встроенная история книги (WMS_META)', () => {
  const freshStore = () =>
    useOperationsStore.setState({ events: [], operator: '', hydrated: false, baseFingerprint: null, journalBlocked: false });

  beforeEach(() => {
    db.clear();
    getMock.mockReset();
    setMock.mockReset();
    getMock.mockImplementation(async (key: string) => db.get(key));
    setMock.mockImplementation(async (key: string, value: unknown) => { db.set(key, value); });
    freshStore();
    useEquipmentStore.setState({ devices: [], hydrated: false, baseFingerprint: null, equipmentBlocked: false });
  });

  it('операция после импорта выгруженной книги переживает перезагрузку (повторный init)', async () => {
    const baked = makeEvent('1');
    const fresh = makeEvent('2');

    // Импорт выгруженной книги: её история уже зашита в остатки.
    expect(await useOperationsStore.getState().restoreEmbeddedHistory([baked], 'book-a')).toBe(true);
    useOperationsStore.getState().addEvent(fresh);
    await Promise.resolve();
    expect(db.get('wms:events:v1')).toEqual([baked, fresh]);

    // F5: память очищена, в IndexedDB остался журнал, сохранённая книга снова даёт только [baked].
    freshStore();
    await useOperationsStore.getState().hydrate();
    expect(await useOperationsStore.getState().restoreEmbeddedHistory([baked], 'book-a')).toBe(true);

    expect(useOperationsStore.getState().events).toEqual([baked, fresh]);
    expect(db.get('wms:events:v1')).toEqual([baked, fresh]);
    expect(useOperationsStore.getState().journalBlocked).toBe(false);
  });

  it('выгрузка другой исходной книги блокирует журнал и не перезаписывает события', async () => {
    const local = makeEvent('1');
    db.set('wms:events:v1', [local]);
    db.set('wms:journal-base-fingerprint:v1', 'book-a');
    await useOperationsStore.getState().hydrate();

    expect(await useOperationsStore.getState().restoreEmbeddedHistory([makeEvent('9')], 'book-b')).toBe(false);

    const state = useOperationsStore.getState();
    expect(state.journalBlocked).toBe(true);
    expect(state.events).toEqual([local]);
    expect(state.baseFingerprint).toBe('book-a');
    expect(db.get('wms:events:v1')).toEqual([local]);
    expect(db.get('wms:journal-base-fingerprint:v1')).toBe('book-a');
  });
});
