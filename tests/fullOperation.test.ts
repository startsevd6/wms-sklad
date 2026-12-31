import { describe, expect, it } from 'vitest';
import {
  applyEvents,
  classifyFullOperation,
  itemRefOf,
  type WarehouseEvent,
} from '../src/domain/events';
import { applyOperationToDevices, EQUIPMENT_STATES, type EquipmentDevice } from '../src/domain/equipment';
import { autoDeviceSelection } from '../src/features/operations/devicePick';
import type { PositionLike } from '../src/domain/analytics';

const zeroPosition: PositionLike = {
  id: 'base-1',
  address: '04-A-01',
  rack: '04',
  shelf: 'A',
  slot: 1,
  name: 'Коммутатор',
  barcode: '4600001',
  quantity: 0,
  nomenclatureId: null,
  category: null,
};

const device: EquipmentDevice = {
  id: 'device-1',
  name: 'Коммутатор',
  manufacturer: 'Eltex',
  model: 'MES-2324',
  serialNumber: 'SN-001',
  state: 'working',
  address: '04-A-01',
  catalogId: null,
  issuedTo: null,
  notes: '',
  createdAt: 1,
  updatedAt: 1,
  history: [],
};

describe('classifyFullOperation', () => {
  it('считает MOVE позиции с qty = 0 полным (wholeUnit), а WRITE_OFF — нет', () => {
    expect(classifyFullOperation('MOVE', 0, 0)).toEqual({ full: true, wholeUnit: true });
    expect(classifyFullOperation('MOVE', 10, 5)).toEqual({ full: false, wholeUnit: false });
    expect(classifyFullOperation('MOVE', 10, 10)).toEqual({ full: true, wholeUnit: false });
    expect(classifyFullOperation('WRITE_OFF', 10, 10)).toEqual({ full: true, wholeUnit: false });
    expect(classifyFullOperation('WRITE_OFF', 0, 0)).toEqual({ full: false, wholeUnit: false });
    expect(classifyFullOperation('WRITE_OFF', 0, 1)).toEqual({ full: false, wholeUnit: false });
  });
});

describe('операции с qty = 0 и привязанным оборудованием', () => {
  it('MOVE с qty = 0 автовыбирает устройство и переносит его вместе с позицией', () => {
    const selection = autoDeviceSelection([device], null, 'MOVE', zeroPosition.quantity, 0);
    expect(selection).toEqual({ full: true, ids: ['device-1'] });

    const event: WarehouseEvent = {
      id: 'move-zero',
      ts: 1,
      operator: 'test',
      type: 'MOVE',
      from: '04-A-01',
      to: '04-A-02',
      itemKey: itemRefOf(zeroPosition).key,
      itemName: zeroPosition.name,
      quantity: 0,
      deviceIds: selection.ids,
    };

    const stock = applyEvents([zeroPosition], [event]);
    expect(stock.rejected).toEqual([]);
    expect(stock.byAddress.has('04-A-01')).toBe(false);
    expect(stock.byAddress.get('04-A-02')?.[0]).toMatchObject({ quantity: 0, touchedBy: 'move-zero' });

    const devices = applyOperationToDevices([device], event, 10);
    expect(devices[0]).toMatchObject({ address: '04-A-02', state: 'working' });
    expect(devices[0]?.history[0]).toMatchObject({
      action: 'move',
      eventId: 'move-zero',
      fromAddress: '04-A-01',
      toAddress: '04-A-02',
    });
  });

  it('WRITE_OFF с qty = 0 не считается полным и не автовыбирает устройство', () => {
    expect(autoDeviceSelection([device], null, 'WRITE_OFF', zeroPosition.quantity, 1))
      .toEqual({ full: false, ids: [] });
  });
});

describe('полные и частичные операции с восемью состояниями карточек', () => {
  const cards = EQUIPMENT_STATES.map((item, index): EquipmentDevice => ({
    ...device,
    id: `device-${index + 1}`,
    serialNumber: `SN-${index + 1}`,
    state: item.value,
  }));

  it('полный MOVE предвыбирает все совместимые карточки и сохраняет их состояния', () => {
    const selection = autoDeviceSelection(cards, null, 'MOVE', cards.length, cards.length);
    expect(selection).toEqual({ full: true, ids: cards.map((card) => card.id) });

    const event: WarehouseEvent = {
      id: 'full-eight-state-move', ts: 10, operator: 'test', type: 'MOVE',
      from: '04-A-01', to: '04-A-02', itemKey: 't:коммутатор', itemName: 'Коммутатор',
      quantity: cards.length, deviceIds: selection.ids,
    };
    const moved = applyOperationToDevices(cards, event, 20);
    expect(moved.map(({ state }) => state)).toEqual(EQUIPMENT_STATES.map(({ value }) => value));
    expect(moved.every((card) => card.address === '04-A-02')).toBe(true);
  });

  it('частичный MOVE не предвыбирает карточки и обновляет только вручную выбранные', () => {
    const selection = autoDeviceSelection(cards, null, 'MOVE', cards.length, 2);
    expect(selection).toEqual({ full: false, ids: [] });
    const selectedIds = cards.slice(0, 2).map((card) => card.id);
    const event: WarehouseEvent = {
      id: 'partial-eight-state-move', ts: 10, operator: 'test', type: 'MOVE',
      from: '04-A-01', to: '04-A-02', itemKey: 't:коммутатор', itemName: 'Коммутатор',
      quantity: 2, deviceIds: selectedIds,
    };

    const moved = applyOperationToDevices(cards, event, 20);
    expect(moved.map(({ address }) => address)).toEqual([
      '04-A-02', '04-A-02', ...Array(cards.length - 2).fill('04-A-01'),
    ]);
    expect(moved.map(({ state }) => state)).toEqual(EQUIPMENT_STATES.map(({ value }) => value));
  });
});
