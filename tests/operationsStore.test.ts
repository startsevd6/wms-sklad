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
    });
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
