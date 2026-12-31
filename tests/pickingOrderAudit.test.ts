import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getMock, setMock } = vi.hoisted(() => ({
  getMock: vi.fn(async () => undefined),
  setMock: vi.fn(async () => undefined),
}));

vi.mock('idb-keyval', () => ({ get: getMock, set: setMock }));

import { isIn3DLayout } from '../src/config/physicalLayout';
import { applyEvents, type DerivedPosition, type IssueEvent } from '../src/domain/events';
import { planPicking, completedPickTaskKeys } from '../src/domain/picking';
import type { PositionLike } from '../src/domain/analytics';
import { type EquipmentDevice } from '../src/domain/equipment';
import { useEquipmentStore } from '../src/store/equipmentStore';
import { useOperationsStore } from '../src/store/operationsStore';

const position = (address: string, name: string, quantity: number): PositionLike => {
  const [rack = '', shelf = '', slot = '0'] = address.split('-');
  return {
    id: `${address}-${name}`,
    address,
    rack,
    shelf,
    slot: Number(slot),
    name,
    barcode: '',
    quantity,
    nomenclatureId: null,
    category: null,
  };
};

const derive = (positions: PositionLike[]): DerivedPosition[] => applyEvents(positions, []).positions;
const lineFor = (positions: DerivedPosition[], name: string, quantity: number) => ({
  itemKey: positions.find((item) => item.name === name)!.itemKey,
  itemName: name,
  quantity,
});

const device = (id: string, address: string): EquipmentDevice => ({
  id,
  name: id,
  manufacturer: '',
  model: '',
  serialNumber: id,
  state: 'working',
  address,
  catalogId: null,
  issuedTo: null,
  notes: '',
  createdAt: 1,
  updatedAt: 1,
  history: [],
});

describe('picking order audit', () => {
  beforeEach(() => {
    getMock.mockClear();
    setMock.mockClear();
    useOperationsStore.setState({
      events: [], operator: '', hydrated: false, baseFingerprint: null, journalBlocked: false,
    });
    useEquipmentStore.setState({
      devices: [], hydrated: false, baseFingerprint: null, equipmentBlocked: false,
    });
  });

  it('orders selected cells by rack, slot, shelf, then puts cells outside the 3D layout last', () => {
    const positions = derive([
      position('03-A-05', 'Bolt', 1),
      position('03-B-02', 'Bolt', 1),
      position('04-A-01', 'Bolt', 1),
      position('03-G-01', 'Bolt', 1),
    ]);
    const plan = planPicking(positions, [lineFor(positions, 'Bolt', 4)], { isPhysical: isIn3DLayout });

    expect(plan.tasks.map((task) => task.address)).toEqual([
      '03-B-02', '03-A-05', '04-A-01', '03-G-01',
    ]);
  });

  it('merges repeated order rows for one cell into one pick task', () => {
    const positions = derive([position('03-A-01', 'Bolt', 10)]);
    const line = lineFor(positions, 'Bolt', 3);
    const plan = planPicking(positions, [line, { ...line, quantity: 4 }]);

    expect(plan.tasks).toMatchObject([{ address: '03-A-01', take: 7, available: 10, remainder: 3 }]);
    expect(plan.tasks).toHaveLength(1);
    expect(plan.shortages).toEqual([]);
  });

  it('reports a shortage for one order row while keeping another row pickable', () => {
    const positions = derive([
      position('03-A-01', 'Bolt', 2),
      position('04-A-01', 'Nut', 5),
    ]);
    const plan = planPicking(positions, [
      lineFor(positions, 'Bolt', 3),
      lineFor(positions, 'Nut', 4),
    ]);

    expect(plan.tasks.map(({ itemName, address, take }) => [itemName, address, take])).toEqual([
      ['Bolt', '03-A-01', 2], ['Nut', '04-A-01', 4],
    ]);
    expect(plan.shortages).toMatchObject([{ itemName: 'Bolt', requested: 3, found: 2 }]);
  });

  it('updates stock and selected devices across cells, then undo reopens only the last task', () => {
    const base = [position('03-A-01', 'Bolt', 8), position('04-A-01', 'Bolt', 5)];
    const positions = derive(base);
    const plan = planPicking(positions, [lineFor(positions, 'Bolt', 10)]);
    const sessionId = 'pick-audit-session';
    const [first, second] = plan.tasks;
    expect(plan.tasks.map((task) => [task.address, task.take])).toEqual([
      ['03-A-01', 8], ['04-A-01', 2],
    ]);
    expect(first).toBeDefined();
    expect(second).toBeDefined();

    const cards = [device('d-1', '03-A-01'), device('d-2', '03-A-01'), device('d-3', '04-A-01')];
    useEquipmentStore.setState({ devices: cards });
    const makeEvent = (task: NonNullable<typeof first>, id: string, deviceIds: string[]): IssueEvent => ({
      id,
      ts: Number(id.slice(-1)),
      operator: 'Picker',
      type: 'ISSUE',
      at: task.address,
      itemKey: task.itemKey,
      itemName: task.itemName,
      quantity: task.take,
      sessionId,
      deviceIds,
    });
    const firstEvent = makeEvent(first!, 'issue-1', ['d-1', 'd-2']);
    const lastEvent = makeEvent(second!, 'issue-2', ['d-3']);

    useOperationsStore.getState().addEvent(firstEvent);
    useEquipmentStore.getState().applyOperation(firstEvent);
    useOperationsStore.getState().addEvent(lastEvent);
    useEquipmentStore.getState().applyOperation(lastEvent);

    expect(applyEvents(base, useOperationsStore.getState().events).positions.map(({ address, quantity }) => [address, quantity]))
      .toEqual([['04-A-01', 3]]);
    expect(useEquipmentStore.getState().devices.map(({ id, address }) => [id, address])).toEqual([
      ['d-1', null], ['d-2', null], ['d-3', null],
    ]);
    expect(completedPickTaskKeys(plan.tasks, useOperationsStore.getState().events, sessionId).size).toBe(2);

    expect(useOperationsStore.getState().undoLastEvent()).toEqual(lastEvent);
    expect(applyEvents(base, useOperationsStore.getState().events).positions.map(({ address, quantity }) => [address, quantity]))
      .toEqual([['04-A-01', 5]]);
    expect(completedPickTaskKeys(plan.tasks, useOperationsStore.getState().events, sessionId))
      .toEqual(new Set(['03-A-01|' + first!.itemKey]));
    expect(useEquipmentStore.getState().devices.map(({ id, address }) => [id, address])).toEqual([
      ['d-1', null], ['d-2', null], ['d-3', '04-A-01'],
    ]);
  });
});
