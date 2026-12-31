import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyOperationToDevices,
  findSerialLookalike,
  manualHistoryEntries,
  normalizeSerialNumber,
  revertOperationOnDevices,
  validateEquipment,
  type EquipmentDevice,
  type EquipmentDraft,
} from '../src/domain/equipment';
import type { WarehouseEvent } from '../src/domain/events';
import type { ParsedWorkbook } from '../src/domain/types';
import { useWarehouseStore } from '../src/store/warehouseStore';

const draft: EquipmentDraft = {
  name: 'Switch', manufacturer: 'Acme', model: 'S1', serialNumber: 'SN-001',
  state: 'working', address: '04-A-07', catalogId: null, issuedTo: null, notes: '',
};

const device: EquipmentDevice = {
  ...draft, id: 'device-1', createdAt: 10, updatedAt: 10, history: [],
};

describe('equipment card audit', () => {
  beforeEach(() => {
    useWarehouseStore.setState({
      tab: 'equipment', selectedRack: 1, selectedAddress: null,
      parsed: { positions: [] } as unknown as ParsedWorkbook,
    });
  });

  it('normalizes case and leading or trailing regular and nonbreaking spaces for uniqueness', () => {
    expect(normalizeSerialNumber('\u00a0 sn-001  ')).toBe('sn-001');
    expect(validateEquipment({ ...draft, serialNumber: '\u00a0 sn-001  ' }, [device])).not.toBeNull();
  });

  it('warns about visually similar Cyrillic and Latin serial letters without blocking the save', () => {
    const latin = { ...device, serialNumber: 'SN-A001' };
    const cyrillic = { ...draft, serialNumber: 'SN-А001' };
    expect(validateEquipment(cyrillic, [latin])).toBeNull();
    expect(findSerialLookalike(cyrillic.serialNumber, [latin])).toBe(latin);
  });

  it('keeps complete old and new values and operator for a manual edit', () => {
    const previous = { ...device, address: '04-A-07', state: 'working' as const, issuedTo: null };
    const next = { ...draft, address: '05-B-02', state: 'repair' as const, issuedTo: 'Иванов' };
    expect(manualHistoryEntries(previous, next, 200, 'Петров')[0]).toMatchObject({
      ts: 200, source: 'manual', action: 'update', operator: 'Петров',
      fromAddress: '04-A-07', toAddress: '05-B-02',
      fromState: 'working', toState: 'repair', fromIssuedTo: null, toIssuedTo: 'Иванов',
    });
  });

  it('creates a history entry when a non-location card field changes', () => {
    expect(manualHistoryEntries(device, { ...draft, model: 'S2' }, 250, 'Operator')).toMatchObject([
      {
        ts: 250, source: 'manual', action: 'update', operator: 'Operator',
        fromAddress: '04-A-07', toAddress: '04-A-07',
        fromState: 'working', toState: 'working', fromIssuedTo: null, toIssuedTo: null,
      },
    ]);
  });

  it('records complete operation and undo details linked to the journal event', () => {
    const issue: WarehouseEvent = {
      id: 'event-issue', ts: 300, operator: 'Петров', type: 'ISSUE', at: '04-A-07',
      itemKey: 'item', itemName: 'Switch', quantity: 1, recipient: 'Иванов', deviceIds: [device.id],
    };
    const issued = applyOperationToDevices([device], issue, 300)[0]!;
    expect(issued.history[0]).toMatchObject({
      ts: 300, source: 'operation', action: 'issue', eventId: 'event-issue', operator: 'Петров',
      fromAddress: '04-A-07', toAddress: null,
      fromState: 'working', toState: 'issued', fromIssuedTo: null, toIssuedTo: 'Иванов',
    });
    const reverted = revertOperationOnDevices([issued], 'event-issue', 400)[0]!;
    expect(reverted.history[1]).toMatchObject({
      ts: 400, source: 'operation', action: 'revert', eventId: 'event-issue', operator: 'Петров',
      fromAddress: null, toAddress: '04-A-07',
      fromState: 'issued', toState: 'working', fromIssuedTo: 'Иванов', toIssuedTo: null,
    });
  });

  it('routes a located card to its address even when that cell is absent from the workbook grid', () => {
    useWarehouseStore.getState().selectAddress('04-A-07');
    expect(useWarehouseStore.getState()).toMatchObject({ tab: 'warehouse', selectedRack: 4, selectedAddress: '04-A-07' });
  });

  it('routes an address outside the loaded book grid to its accounting rack', () => {
    useWarehouseStore.getState().selectAddress('14-M-32');
    expect(useWarehouseStore.getState()).toMatchObject({ tab: 'warehouse', selectedRack: 14, selectedAddress: '14-M-32' });
  });

  it('clears selection for a card without an address', () => {
    useWarehouseStore.getState().selectAddress(null);
    expect(useWarehouseStore.getState().selectedAddress).toBeNull();
  });
});
