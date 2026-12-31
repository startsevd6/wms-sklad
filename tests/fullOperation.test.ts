import { describe, expect, it } from 'vitest';
import {
  applyEvents,
  classifyFullOperation,
  itemRefOf,
  type WarehouseEvent,
} from '../src/domain/events';
import { applyOperationToDevices, type EquipmentDevice } from '../src/domain/equipment';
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
