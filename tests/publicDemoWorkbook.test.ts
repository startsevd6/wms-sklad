import { readFileSync } from 'node:fs';
import * as XLSX from 'xlsx';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { buildIndex, findFragmentation, RACKS, SHELVES, summarizeWarehouse } from '../src/domain/analytics';
import { applyEvents, itemRefOf, type WarehouseEvent } from '../src/domain/events';
import { applyOperationToDevices, type EquipmentDevice } from '../src/domain/equipment';
import { buildUpdatedWorkbook } from '../src/domain/exportXlsx';
import { adaptPositions } from '../src/domain/positionAdapter';
import { ingestWorkbook } from '../src/ingest';
import { createPositionIndex } from '../src/features/search/searchIndex';
import { parseWorkbook } from '../src/features/import/parseWorkbook';
import { calculateReportCounts } from '../src/store/selectors';

const sourceBytes = readFileSync(new URL('../public/sklad.xlsx', import.meta.url));
const sourceBuffer = sourceBytes.buffer.slice(
  sourceBytes.byteOffset,
  sourceBytes.byteOffset + sourceBytes.byteLength,
) as ArrayBuffer;

function uniqueAddress(occupied: ReadonlySet<string>): string {
  for (const rack of RACKS) {
    for (const shelf of SHELVES) {
      for (let slot = 1; slot <= 32; slot++) {
        const address = `${rack}-${shelf}-${String(slot).padStart(2, '0')}`;
        if (!occupied.has(address)) return address;
      }
    }
  }
  throw new Error('Public demo workbook has no free warehouse address.');
}

describe('public demo workbook integration', () => {
  it('reads, indexes, analyses, reports quality, runs linked operations and round-trips once', () => {
    const parsed = parseWorkbook(sourceBuffer, 'sklad.xlsx', 'default');
    expect(parsed.stats.positions).toBeGreaterThan(0);
    expect(parsed.stats.catalogItems).toBeGreaterThan(0);

    const basePositions = adaptPositions(parsed.positions, undefined, parsed.catalog);
    const searchable = basePositions.find((position) => position.name.trim().length > 0);
    expect(searchable).toBeDefined();
    const searchIndex = createPositionIndex(parsed, {}, basePositions);
    const searchTerm = searchable!.name.match(/[\p{L}\p{N}]{2,}/u)?.[0];
    expect(searchTerm).toBeDefined();
    expect(searchIndex.search(searchTerm!).some((hit) => hit.address === searchable!.id)).toBe(true);

    const analyticsIndex = buildIndex(basePositions);
    const analytics = summarizeWarehouse(analyticsIndex);
    expect(analytics.occupied).toBeGreaterThan(0);
    expect(analytics.totalQty).toBeCloseTo(basePositions.reduce((sum, position) => sum + position.quantity, 0));
    expect(findFragmentation(analyticsIndex)).toEqual(expect.any(Array));

    const quality = ingestWorkbook(sourceBytes);
    expect(quality.stats.stockEntries).toBeGreaterThan(0);
    expect(quality.stats.issues.error + quality.stats.issues.warning + quality.stats.issues.info)
      .toBe(quality.issues.length);
    const reportCounts = calculateReportCounts(parsed, {});
    expect(reportCounts.errors + reportCounts.warnings + reportCounts.infos).toBe(parsed.issues.length);

    const source = basePositions.find((position) => position.quantity >= 4);
    expect(source).toBeDefined();
    const sourceAddress = source!.address ?? source!.id;
    const destination = uniqueAddress(new Set(basePositions.map((position) => position.address ?? position.id)));
    const item = itemRefOf(source!);
    const device: EquipmentDevice = {
      id: 'public-demo-device-1',
      name: source!.name,
      manufacturer: 'Demo',
      model: 'WMS-1',
      serialNumber: 'PUBLIC-DEMO-001',
      state: 'working',
      address: sourceAddress,
      catalogId: source!.nomenclatureId,
      issuedTo: null,
      notes: 'public workbook integration',
      createdAt: 1_800_000_000_000,
      updatedAt: 1_800_000_000_000,
      history: [],
    };
    const events: WarehouseEvent[] = [
      {
        id: 'public-demo-receive', ts: 1_800_000_000_001, operator: 'integration',
        type: 'RECEIVE', to: sourceAddress, item, quantity: 2,
      },
      {
        id: 'public-demo-move', ts: 1_800_000_000_002, operator: 'integration',
        type: 'MOVE', from: sourceAddress, to: destination, itemKey: item.key,
        itemName: item.name, quantity: 1, deviceIds: [device.id],
      },
      {
        id: 'public-demo-issue', ts: 1_800_000_000_003, operator: 'integration',
        type: 'ISSUE', at: destination, itemKey: item.key, itemName: item.name,
        quantity: 1, recipient: 'demo', deviceIds: [device.id],
      },
      {
        id: 'public-demo-adjust', ts: 1_800_000_000_004, operator: 'integration',
        type: 'ADJUST', at: sourceAddress, itemKey: item.key, itemName: item.name,
        delta: 1, reason: 'CORRECTION',
      },
      {
        id: 'public-demo-inventory', ts: 1_800_000_000_005, operator: 'integration',
        type: 'INVENTORY', at: sourceAddress, itemKey: item.key, itemName: item.name,
        plan: source!.quantity + 1, fact: source!.quantity + 2,
      },
    ];
    const applied = applyEvents(basePositions, events);
    expect(applied.rejected).toEqual([]);
    const devices = events.reduce<EquipmentDevice[]>(
      (current, event) => applyOperationToDevices(current, event, event.ts),
      [device],
    );
    expect(devices[0]).toMatchObject({ address: null, state: 'issued', issuedTo: 'demo' });
    expect(devices[0]?.history.map((change) => change.eventId)).toEqual([
      'public-demo-move', 'public-demo-issue',
    ]);

    const originalZip = unzipSync(new Uint8Array(sourceBuffer));
    const originalBook = XLSX.read(new Uint8Array(sourceBuffer), { type: 'array' });
    expect(originalBook.SheetNames).not.toContain('WMS_META');
    expect(originalBook.SheetNames).not.toContain('WMS_EQUIPMENT');
    const originalXml = Object.values(originalZip).map((bytes) => strFromU8(bytes)).join('\n');
    expect(originalXml).not.toMatch(/WMS_(?:META|EQUIPMENT)/);

    const output = buildUpdatedWorkbook(
      sourceBuffer, parsed.positions, applied.positions, events, parsed.fingerprint, devices,
    );
    const outputZip = unzipSync(new Uint8Array(output));
    expect(Array.from(outputZip['xl/styles.xml']!)).toEqual(Array.from(originalZip['xl/styles.xml']!));
    const imported = parseWorkbook(output, 'public-roundtrip.xlsx', 'upload');
    expect(imported.embeddedEvents).toEqual(events);
    expect(new Set(imported.embeddedEvents.map((event) => event.id)).size).toBe(events.length);
    expect(imported.embeddedEquipment).toEqual(devices);
    expect(imported.byAddress[sourceAddress]?.qtyMin).toBeCloseTo(source!.quantity + 2);

    const importedBase = applyEvents(adaptPositions(imported.positions, undefined, imported.catalog), []);
    expect(importedBase.rejected).toEqual([]);
    const repeated = buildUpdatedWorkbook(
      imported.sourceBuffer,
      imported.positions,
      importedBase.positions,
      imported.embeddedEvents,
      imported.fingerprint,
      imported.embeddedEquipment,
    );
    const repeatedBook = XLSX.read(new Uint8Array(repeated), { type: 'array' });
    expect(repeatedBook.SheetNames.filter((name) => name === 'WMS_META')).toHaveLength(1);
    expect(repeatedBook.SheetNames.filter((name) => name === 'WMS_EQUIPMENT')).toHaveLength(1);
    const reimported = parseWorkbook(repeated, 'public-roundtrip-again.xlsx', 'upload');
    expect(reimported.embeddedEvents).toEqual(events);
    expect(new Set(reimported.embeddedEvents.map((event) => event.id)).size).toBe(events.length);
    expect(reimported.embeddedEquipment).toEqual(devices);
  });
});
