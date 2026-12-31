import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RACKS, SHELVES, SLOTS_PER_SHELF } from '../src/domain/analytics';
import { applyEvents, itemRefOf, type WarehouseEvent } from '../src/domain/events';
import {
  applyOperationToDevices,
  revertOperationOnDevices,
  type EquipmentDevice,
} from '../src/domain/equipment';
import { buildUpdatedWorkbook } from '../src/domain/exportXlsx';
import { adaptPositions } from '../src/domain/positionAdapter';
import { parseWorkbook } from '../src/features/import/parseWorkbook';

const sourceBytes = readFileSync(new URL('./fixtures/sklad.xlsx', import.meta.url));
const sourceBuffer = sourceBytes.buffer.slice(
  sourceBytes.byteOffset,
  sourceBytes.byteOffset + sourceBytes.byteLength,
) as ArrayBuffer;

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 0x1_0000_0000;
  };
}

const allAddresses = RACKS.flatMap((rack) => SHELVES.flatMap((shelf) =>
  Array.from({ length: SLOTS_PER_SHELF }, (_, index) =>
    `${rack}-${shelf}-${String(index + 1).padStart(2, '0')}`,
  ),
));

function stockState(positions: ReturnType<typeof applyEvents>['positions']) {
  return [...positions]
    .map(({ address, itemKey, quantity }) => ({ address, itemKey, quantity }))
    .sort((a, b) => a.address.localeCompare(b.address) || a.itemKey.localeCompare(b.itemKey));
}

function cardState(devices: readonly EquipmentDevice[]) {
  return devices.map(({ id, name, serialNumber, state, address, issuedTo }) => ({
    id, name, serialNumber, state, address, issuedTo,
  })).sort((a, b) => a.id.localeCompare(b.id));
}

function assertUniqueSerials(devices: readonly EquipmentDevice[]) {
  const serials = devices.map((device) => device.serialNumber.trim().toLocaleLowerCase()).filter(Boolean);
  expect(new Set(serials).size).toBe(serials.length);
}

function assertCardJournalLinks(
  devices: readonly EquipmentDevice[],
  events: readonly WarehouseEvent[],
  cancelledIds: ReadonlySet<string>,
) {
  const byId = new Map(events.map((event) => [event.id, event]));
  expect(byId.size).toBe(events.length);
  for (const device of devices) {
    for (const change of device.history) {
      if (change.source !== 'operation' || !change.eventId) continue;
      if (change.action === 'revert') {
        expect(cancelledIds.has(change.eventId)).toBe(true);
        continue;
      }
      const event = byId.get(change.eventId);
      if (event) {
        expect('deviceIds' in event && event.deviceIds?.includes(device.id)).toBe(true);
      } else {
        expect(cancelledIds.has(change.eventId)).toBe(true);
        expect(device.history.some((entry) =>
          entry.source === 'operation' && entry.action === 'revert' && entry.eventId === change.eventId,
        )).toBe(true);
      }
    }
  }
  for (const event of events) {
    if (!('deviceIds' in event) || !event.deviceIds?.length) continue;
    for (const deviceId of event.deviceIds) {
      const device = devices.find((candidate) => candidate.id === deviceId);
      expect(device).toBeDefined();
      expect(device?.history.some((change) =>
        change.source === 'operation' && change.action !== 'revert' && change.eventId === event.id,
      )).toBe(true);
    }
  }
}

describe('deterministic event sourcing invariants', () => {
  it('keeps registry, journal history, undo state, and workbook round trips consistent across 420 generated steps', () => {
    const parsed = parseWorkbook(sourceBuffer, 'sklad.xlsx', 'upload');
    const base = adaptPositions(parsed.positions, undefined, parsed.catalog);
    const initialPosition = base.find((position) => position.quantity > 0);
    expect(initialPosition).toBeDefined();
    const item = itemRefOf(initialPosition!);
    let events: WarehouseEvent[] = [];
    let devices: EquipmentDevice[] = Array.from({ length: 5 }, (_, index) => ({
      id: `device-${index + 1}`,
      name: item.name,
      manufacturer: 'test',
      model: 'generated',
      serialNumber: `SERIAL-${String(index + 1).padStart(3, '0')}`,
      state: 'working',
      address: initialPosition!.address ?? `${initialPosition!.rack}-${initialPosition!.shelf}-${String(initialPosition!.slot).padStart(2, '0')}`,
      catalogId: item.nomenclatureId,
      issuedTo: null,
      notes: '',
      createdAt: 1,
      updatedAt: 1,
      history: [],
    }));

    const nextRandom = random(0x5eed1234);
    const cancelledIds = new Set<string>();
    const coverage = new Set<string>();
    let sequence = 0;
    let current = applyEvents(base, events);

    const candidateEvent = (kind: 'receive' | 'move-full' | 'move-partial' | 'issue' | 'write-off' | 'inventory') => {
      const now = 1_800_000_000_000 + sequence;
      const id = `generated-${sequence++}`;
      const positions = current.positions.filter((position) => position.itemKey === item.key && position.quantity > 0);
      const source = positions[Math.floor(nextRandom() * Math.max(positions.length, 1))];
      if (kind === 'receive') {
        const address = allAddresses.find((at) => {
          const occupant = current.positions.find((position) => position.address === at);
          return !occupant || occupant.itemKey === item.key;
        }) ?? initialPosition!.address!;
        return { id, ts: now, operator: 'seeded-generator', type: 'RECEIVE', to: address, item, quantity: 1 } satisfies WarehouseEvent;
      }
      if (!source) return null;
      if (kind === 'move-full' || kind === 'move-partial') {
        const destinations = allAddresses.filter((at) => at !== source.address && current.positions.every((p) =>
          p.address !== at || p.itemKey === item.key,
        ));
        const to = destinations[Math.floor(nextRandom() * destinations.length)];
        if (!to) return null;
        const quantity = kind === 'move-full'
          ? source.quantity
          : source.quantity > 1 ? 1 + Math.floor(nextRandom() * Math.floor(source.quantity - 1)) : 0;
        if (quantity <= 0) return null;
        const linked = devices.filter((device) => device.address === source.address);
        const deviceIds = linked.slice(0, Math.min(linked.length, Math.floor(nextRandom() * (quantity + 1)))).map((device) => device.id);
        return {
          id, ts: now, operator: 'seeded-generator', type: 'MOVE', from: source.address,
          to, itemKey: item.key, itemName: item.name, quantity, ...(deviceIds.length ? { deviceIds } : {}),
        } satisfies WarehouseEvent;
      }
      if (kind === 'issue') {
        const quantity = 1 + Math.floor(nextRandom() * source.quantity);
        const linked = devices.filter((device) => device.address === source.address);
        const deviceIds = linked.slice(0, Math.min(linked.length, Math.floor(nextRandom() * (quantity + 1)))).map((device) => device.id);
        return {
          id, ts: now, operator: 'seeded-generator', type: 'ISSUE', at: source.address,
          itemKey: item.key, itemName: item.name, quantity, recipient: 'generated',
          ...(deviceIds.length ? { deviceIds } : {}),
        } satisfies WarehouseEvent;
      }
      if (kind === 'write-off') {
        const quantity = 1 + Math.floor(nextRandom() * source.quantity);
        const linked = devices.filter((device) => device.address === source.address);
        const deviceIds = linked.slice(0, Math.min(linked.length, Math.floor(nextRandom() * (quantity + 1)))).map((device) => device.id);
        return {
          id, ts: now, operator: 'seeded-generator', type: 'ADJUST', at: source.address,
          itemKey: item.key, itemName: item.name, delta: -quantity, reason: 'WRITE_OFF',
          ...(deviceIds.length ? { deviceIds } : {}),
        } satisfies WarehouseEvent;
      }
      const plan = source.quantity;
      const fact = Math.floor(nextRandom() * (plan + 4));
      return {
        id, ts: now, operator: 'seeded-generator', type: 'INVENTORY', at: source.address,
        itemKey: item.key, itemName: item.name, plan, fact,
      } satisfies WarehouseEvent;
    };

    const addAndCheck = (kind: Parameters<typeof candidateEvent>[0]) => {
      let event = candidateEvent(kind);
      if (!event || !('type' in event)) event = candidateEvent('receive');
      expect(event).toBeDefined();
      const sourceBefore = event!.type === 'MOVE'
        ? current.positions.find((position) => position.address === event!.from && position.itemKey === item.key)
        : undefined;
      const next = applyEvents(current.positions, [event!]);
      expect(next.rejected, `step ${sequence}, ${kind}`).toEqual([]);
      events = [...events, event!];
      current = applyEvents(base, events);
      expect(current.rejected).toEqual([]);
      if (kind !== 'receive' && event!.type !== 'RECEIVE') coverage.add(kind);
      if (event!.type === 'MOVE') {
        if (sourceBefore && event!.quantity < sourceBefore.quantity) coverage.add('move-partial');
        else coverage.add('move-full');
      } else if (event!.type === 'RECEIVE') {
        coverage.add('receive');
      }
      devices = applyOperationToDevices(devices, event!, event!.ts);
    };

    const exportImportRoundTrip = () => {
      const output = buildUpdatedWorkbook(
        sourceBuffer,
        parsed.positions,
        current.positions,
        events,
        parsed.fingerprint,
        devices,
      );
      let imported = parseWorkbook(output, 'generated-roundtrip.xlsx', 'upload');
      const expectedEvents = structuredClone(events);
      const expectedDevices = structuredClone(devices);
      const expectedPositions = stockState(current.positions);
      for (let pass = 0; pass < 2; pass++) {
        expect(imported.embeddedEvents).toEqual(expectedEvents);
        expect(new Set(imported.embeddedEvents.map((event) => event.id)).size).toBe(expectedEvents.length);
        expect(imported.embeddedEquipment).toEqual(expectedDevices);
        expect(new Set(imported.embeddedEquipment.map((device) => device.id)).size).toBe(expectedDevices.length);
        const importedBase = applyEvents(adaptPositions(imported.positions, undefined, imported.catalog), []);
        expect(stockState(importedBase.positions)).toEqual(expectedPositions);
        const repeatedOutput = buildUpdatedWorkbook(
          imported.sourceBuffer,
          imported.positions,
          importedBase.positions,
          imported.embeddedEvents,
          imported.fingerprint,
          imported.embeddedEquipment,
        );
        imported = parseWorkbook(repeatedOutput, 'generated-roundtrip-again.xlsx', 'upload');
      }
    };

    for (let step = 0; step < 420; step++) {
      const kind = (['receive', 'move-full', 'move-partial', 'issue', 'write-off', 'inventory'] as const)[step % 6]!;
      addAndCheck(kind);

      if (step % 7 === 6) {
        const beforeStock = stockState(current.positions);
        const beforeCards = cardState(devices);
        const undoEvent = candidateEvent('move-full') ?? candidateEvent('receive');
        expect(undoEvent).toBeDefined();
        const withOperation = applyEvents(current.positions, [undoEvent!]);
        expect(withOperation.rejected).toEqual([]);
        const operatedDevices = applyOperationToDevices(devices, undoEvent!, undoEvent!.ts);
        const afterUndoEvents = [...events, undoEvent!].slice(0, -1);
        const revertedDevices = revertOperationOnDevices(operatedDevices, undoEvent!.id, undoEvent!.ts + 1);
        cancelledIds.add(undoEvent!.id);
        expect(stockState(applyEvents(base, afterUndoEvents).positions)).toEqual(beforeStock);
        expect(cardState(revertedDevices)).toEqual(beforeCards);
        devices = revertedDevices;
        coverage.add('undo');
      }

      assertUniqueSerials(devices);
      assertCardJournalLinks(devices, events, cancelledIds);
      if (step % 70 === 69) {
        exportImportRoundTrip();
        coverage.add('export-import');
      }
    }

    exportImportRoundTrip();
    coverage.add('export-import');
    expect(coverage).toEqual(new Set([
      'receive', 'move-full', 'move-partial', 'issue', 'write-off', 'inventory', 'undo', 'export-import',
    ]));
  }, 30_000);
});
