import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { db, getMock, setMock } = vi.hoisted(() => ({
  db: new Map<string, unknown>(),
  getMock: vi.fn(),
  setMock: vi.fn(),
}));

vi.mock('idb-keyval', () => ({ get: getMock, set: setMock }));

import { formatMeters } from '../src/domain/route';
import { formatDate, formatDateTime, formatCm, formatInt, formatRange } from '../src/shared/lib/format';
import { useEquipmentStore } from '../src/store/equipmentStore';
import { useOperationsStore } from '../src/store/operationsStore';
import { useWarehouseStore } from '../src/store/warehouseStore';

const sourceBytes = readFileSync(new URL('../public/sklad.xlsx', import.meta.url));
const sourceBuffer = sourceBytes.buffer.slice(
  sourceBytes.byteOffset,
  sourceBytes.byteOffset + sourceBytes.byteLength,
) as ArrayBuffer;

describe('empty startup and user-facing formatting', () => {
  beforeEach(() => {
    db.clear();
    getMock.mockReset().mockImplementation(async (key: string) => db.get(key));
    setMock.mockReset().mockImplementation(async (key: string, value: unknown) => { db.set(key, value); });
    useWarehouseStore.setState({
      status: 'idle', importing: false, notice: null, parsed: null, links: {}, matchByNameKey: {},
      staleLinkKeys: [], searchIndex: null, effectivePositions: [], effectiveByAddress: new Map(),
      tab: 'warehouse', query: '', selectedRack: 1, selectedAddress: null, reportFocus: null,
    });
    useOperationsStore.setState({ events: [], operator: '', hydrated: false, baseFingerprint: null, journalBlocked: false });
    useEquipmentStore.setState({ devices: [], hydrated: false, baseFingerprint: null, equipmentBlocked: false });
  });

  it('loads the bundled workbook on first launch with completely empty IndexedDB', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => sourceBuffer,
    }));
    vi.stubGlobal('fetch', fetchMock);

    await useWarehouseStore.getState().init();

    const state = useWarehouseStore.getState();
    expect(db.has('wms:workbook:v1')).toBe(false);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(state.status).toBe('ready');
    expect(state.parsed).toMatchObject({ source: 'default', fileName: 'sklad.xlsx' });
    expect(state.parsed?.positions.length).toBeGreaterThan(0);
    expect(state.notice).toBeNull();
  });

  it('formats dates, fractional quantities and route distances without leaking invalid numbers', () => {
    const timestamp = new Date(2026, 11, 31, 12, 34).getTime();
    expect(formatDate(timestamp)).toMatch(/31\.12\.2026/u);
    expect(formatDateTime(timestamp)).toMatch(/31\.12\.2026/u);
    expect(formatDate(Number.NaN)).toBe('—');
    expect(formatDateTime(Number.NaN)).toBe('—');

    expect(formatRange(1.5, 2.25)).toBe('1,5–2,25');
    expect(formatRange(1.234567, 1.234567)).toBe('1,234567');
    expect(formatRange(Number.NaN, Number.NaN)).toBe('—');
    expect(formatCm(Number.NaN)).toBe('—');
    expect(formatInt(Number.POSITIVE_INFINITY)).toBe('—');

    expect(formatMeters(125)).toBe('1,3 м');
    expect(formatMeters(Number.NaN)).toBe('— м');
    expect(formatMeters(Number.POSITIVE_INFINITY)).toBe('— м');
  });

  it('keeps malformed and non-Russian import errors as short Russian notices', async () => {
    const unsafeErrors: unknown[] = [
      new Error('Ошибка разбора\n    at parseWorkbook (file.js:12:4)'),
      new Error('Invalid XLSX package'),
      { message: '[object Object]' },
    ];

    for (const error of unsafeErrors) {
      await useWarehouseStore.getState().importFile({
        name: 'broken.xlsx',
        arrayBuffer: async () => { throw error; },
      } as unknown as File);
      const notice = useWarehouseStore.getState().notice;
      expect(notice?.kind).toBe('error');
      expect(notice?.text).toMatch(/Не удалось загрузить файл: Не удалось обработать файл/u);
      expect(notice?.text).not.toMatch(/NaN|undefined|\[object Object\]|\bat\s|Invalid XLSX/iu);
    }
  });
});
