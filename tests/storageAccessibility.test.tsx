import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const { db, getMock, setMock } = vi.hoisted(() => ({
  db: new Map<string, unknown>(),
  getMock: vi.fn(),
  setMock: vi.fn(),
}));

vi.mock('idb-keyval', () => ({ get: getMock, set: setMock }));

import { ReceiveForm } from '../src/features/operations/ReceiveForm';
import { IssueForm } from '../src/features/operations/IssueForm';
import { moveRackAddress, rackCellId } from '../src/features/rack-view/gridNavigation';
import type { Snapshot } from '../src/domain/events';
import { loadLinks, loadWorkbook, saveWorkbook } from '../src/store/persistence';
import { useOperationsStore } from '../src/store/operationsStore';
import { useEquipmentStore } from '../src/store/equipmentStore';
import { updateStored } from '../src/store/idbUpdate';
import type { EquipmentDevice } from '../src/domain/equipment';

const emptySnapshot: Snapshot = { positions: [], byAddress: new Map(), rejected: [] };

beforeEach(() => {
  db.clear();
  getMock.mockReset();
  setMock.mockReset();
  getMock.mockImplementation(async (key: string) => db.get(key));
  setMock.mockImplementation(async (key: string, value: unknown) => { db.set(key, value); });
  useOperationsStore.setState({ events: [], operator: '', hydrated: false, baseFingerprint: null, journalBlocked: false });
  useEquipmentStore.setState({ devices: [], hydrated: false, baseFingerprint: null, equipmentBlocked: false });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('IndexedDB resilience', () => {
  it('ignores malformed workbook and nomenclature-link records', async () => {
    db.set('wms:workbook:v1', { fileName: 'broken.xlsx', buffer: 'not-an-array-buffer', savedAt: 'bad' });
    db.set('wms:item-links:v1', {
      valid: { nameKey: 'valid', catalogId: 'item-1', confirmedAt: 10 },
      broken: { nameKey: 'other', catalogId: 7, confirmedAt: null },
      empty: null,
    });

    expect(await loadWorkbook()).toBeNull();
    expect(await loadLinks()).toEqual({ valid: { nameKey: 'valid', catalogId: 'item-1', confirmedAt: 10 } });
  });

  it('keeps the app usable when workbook persistence hits quota', async () => {
    setMock.mockRejectedValueOnce(new DOMException('Storage full', 'QuotaExceededError'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(saveWorkbook({ fileName: 'book.xlsx', buffer: new ArrayBuffer(0), savedAt: 1 })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('drops damaged journal entries and tolerates a quota error while binding its fingerprint', async () => {
    const valid = {
      id: 'event-1', ts: 1, operator: 'test', type: 'RECEIVE', to: '04-A-01',
      item: { key: 'name:test', name: 'Test', barcode: '', nomenclatureId: null, category: null }, quantity: 1,
    };
    db.set('wms:events:v1', [null, { id: 2 }, valid]);
    await useOperationsStore.getState().hydrate();
    expect(useOperationsStore.getState().events).toEqual([valid]);

    useOperationsStore.setState({ events: [], hydrated: true, baseFingerprint: null });
    setMock.mockRejectedValueOnce(new DOMException('Storage full', 'QuotaExceededError'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(useOperationsStore.getState().bindToWorkbook('book-a')).resolves.toBe(true);
    expect(useOperationsStore.getState()).toMatchObject({ baseFingerprint: 'book-a', journalBlocked: false });
    error.mockRestore();
  });

  it('migrates valid equipment records, skips damaged cards and keeps the fingerprint shape safe', async () => {
    const device: EquipmentDevice = {
      id: 'device-1', name: 'Switch', manufacturer: '', model: '', serialNumber: '', state: 'working',
      address: '04-A-01', catalogId: null, issuedTo: null, notes: '', createdAt: 1, updatedAt: 1, history: [],
    };
    db.set('wms:equipment:v1', [device, { id: 'broken', name: '' }, null]);
    db.set('wms:equipment-base-fingerprint:v1', { invalid: true });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await useEquipmentStore.getState().hydrate();
    expect(useEquipmentStore.getState()).toMatchObject({ devices: [device], baseFingerprint: null, hydrated: true });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('merges concurrent read-modify-write updates from two tabs under a shared lock', async () => {
    let tail = Promise.resolve();
    vi.stubGlobal('navigator', {
      locks: {
        request: (_name: string, callback: () => Promise<unknown>) => {
          const next = tail.then(callback);
          tail = next.then(() => undefined, () => undefined);
          return next;
        },
      },
    });

    await Promise.all(['tab-a', 'tab-b'].map((value) => updateStored<string[]>('wms:shared-test', (current) => [
      ...new Set([...(current ?? []), value]),
    ])));
    expect(db.get('wms:shared-test')).toEqual(['tab-a', 'tab-b']);
  });

  it('allows only one of two concurrent empty-registry fingerprint bindings', async () => {
    let tail = Promise.resolve();
    vi.stubGlobal('window', {});
    vi.stubGlobal('navigator', {
      locks: {
        request: (_name: string, callback: () => Promise<unknown>) => {
          const next = tail.then(callback);
          tail = next.then(() => undefined, () => undefined);
          return next;
        },
      },
    });

    const journalResults = await Promise.all([
      useOperationsStore.getState().bindToWorkbook('journal-a'),
      useOperationsStore.getState().bindToWorkbook('journal-b'),
    ]);
    expect(journalResults.filter(Boolean)).toHaveLength(1);
    expect(['journal-a', 'journal-b']).toContain(db.get('wms:journal-base-fingerprint:v1'));

    const equipmentResults = await Promise.all([
      useEquipmentStore.getState().bindToWorkbook('equipment-a'),
      useEquipmentStore.getState().bindToWorkbook('equipment-b'),
    ]);
    expect(equipmentResults.filter(Boolean)).toHaveLength(1);
    expect(['equipment-a', 'equipment-b']).toContain(db.get('wms:equipment-base-fingerprint:v1'));
  });
});

describe('keyboard and accessible operation controls', () => {
  it('moves the rack active cell with arrow keys and keeps the address at grid edges', () => {
    const shelves = ['A', 'B', 'C'] as const;
    expect(moveRackAddress(4, '04-A-01', 'ArrowLeft', shelves)).toBe('04-A-01');
    expect(moveRackAddress(4, '04-A-01', 'ArrowDown', shelves)).toBe('04-B-01');
    expect(moveRackAddress(4, '04-B-02', 'ArrowRight', shelves)).toBe('04-B-03');
    expect(moveRackAddress(4, '05-B-02', 'ArrowRight', shelves)).toBe('04-A-02');
    expect(moveRackAddress(4, '04-A-01', 'Tab', shelves)).toBeNull();
    expect(rackCellId('04-B-03')).toBe('rack-cell-04-B-03');
  });

  it('renders labels for receive fields and explicit names for dynamic issue-row controls', () => {
    const receive = renderToStaticMarkup(createElement(ReceiveForm, {
      snapshot: emptySnapshot,
      operator: '',
      notify: () => {},
    }));
    const issue = renderToStaticMarkup(createElement(IssueForm, {
      snapshot: emptySnapshot,
      operator: '',
      notify: () => {},
    }));

    expect(receive).toContain('<label');
    expect(issue).toContain('aria-label="Наименование или штрихкод, строка 1"');
    expect(issue).toContain('aria-label="Количество, строка 1"');
    expect(issue).toContain('aria-label="Убрать строку 1"');
  });
});
