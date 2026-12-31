import { describe, expect, it } from 'vitest';
import layoutJson from '../src/config/layout.json';
import { isIn3DLayout, classifyPlacement } from '../src/config/physicalLayout';
import { applyEvents, type DerivedPosition } from '../src/domain/events';
import { planPicking } from '../src/domain/picking';
import type { PositionLike } from '../src/domain/analytics';
import type { RackSpec } from '../src/domain/types';
import { cellBox as facadeCellBox } from '../src/features/rack-view/geometry';
import { createCellBox } from '../src/features/warehouse-3d/geometry';
import { buildRoute } from '../src/features/warehouse-3d/route';
import { cancelSpeech, readSpeechSynthesis, readVoices, speakUtterance } from '../src/features/warehouse-3d/speechApi';

const rack = (number: number): RackSpec => ({
  number, model: null, depthMm: 500, widthMm: 1000, heightCm: 240, described: true,
});

const position = (address: string, quantity: number): PositionLike => {
  const [rackNumber = '', shelf = '', slot = '0'] = address.split('-');
  return {
    id: address,
    address,
    rack: rackNumber,
    shelf,
    slot: Number(slot),
    name: 'Болт М6',
    barcode: '',
    quantity,
    nomenclatureId: null,
    category: null,
  };
};

const derived = (positions: PositionLike[]): DerivedPosition[] => applyEvents(positions, []).positions;

describe('rack facade physical geometry', () => {
  it('keeps slot boxes inside the shelf and rejects invalid slots', () => {
    const first = facadeCellBox(rack(1), 'A', 1);
    const last = facadeCellBox(rack(1), 'A', 32);
    expect(first?.x).toEqual([0, 3.125]);
    expect(last?.x).toEqual([96.875, 100]);
    expect(facadeCellBox(rack(1), 'A', 0)).toBeNull();
    expect(facadeCellBox(rack(1), 'A', 33)).toBeNull();
    expect(facadeCellBox(rack(1), 'A', 1.5)).toBeNull();
  });

  it('does not invent geometry for accounting-only racks or levels', () => {
    expect(facadeCellBox(rack(1), 'G', 1)).toBeNull();
    expect(facadeCellBox(rack(9), 'F', 1)).toBeNull();
    expect(facadeCellBox(rack(10), 'A', 1)).toBeNull();
    expect(classifyPlacement('01-G-01')).toMatchObject({ kind: 'virtual-level', anchorAddress: '01-A-01' });
    expect(classifyPlacement('10-A-01')).toMatchObject({ kind: 'no-rack', anchorAddress: null });
  });
});

describe('selected-cell route and picking order', () => {
  const cellBox = createCellBox(layoutJson.racks, layoutJson.rackDefaults);

  it('ends the route at the selected cell and creates readable speech steps', () => {
    const cell = cellBox('03-B-07')!;
    const plan = buildRoute({
      room: layoutJson.room,
      entrance: layoutJson.entrance,
      address: '03-B-07',
      cell,
      zone: 'Металл-Пакс',
      slotsPerShelf: layoutJson.rackDefaults.slotsPerShelf,
    });
    expect(plan).not.toBeNull();
    expect(plan?.points.at(-1)).toEqual({ x: cell.x + cell.w / 2, y: cell.y + cell.d / 2, z: cell.z + cell.h / 2 });
    expect(plan?.steps.map((step) => step.speech).join(' ')).toContain('позиция 7 из 32');
    expect(plan?.steps.every((step) => step.text.trim().length > 0 && step.speech.trim().length > 0)).toBe(true);
  });

  it('handles repeated and adjacent cells in route selection and picking order', () => {
    const first = buildRoute({
      room: layoutJson.room,
      entrance: layoutJson.entrance,
      address: '01-A-02',
      cell: cellBox('01-A-02')!,
      slotsPerShelf: layoutJson.rackDefaults.slotsPerShelf,
    });
    const repeated = buildRoute({
      room: layoutJson.room,
      entrance: layoutJson.entrance,
      address: '01-A-02',
      cell: cellBox('01-A-02')!,
      slotsPerShelf: layoutJson.rackDefaults.slotsPerShelf,
    });
    const adjacent = buildRoute({
      room: layoutJson.room,
      entrance: layoutJson.entrance,
      address: '01-A-03',
      cell: cellBox('01-A-03')!,
      slotsPerShelf: layoutJson.rackDefaults.slotsPerShelf,
    });
    expect(repeated).toEqual(first);
    expect(adjacent?.points.at(-1)?.y).toBeGreaterThan(first!.points.at(-1)!.y);

    const positions = derived([
      position('10-A-01', 2),
      position('04-A-01', 2),
      position('01-A-03', 2),
      position('01-A-02', 2),
    ]);
    const itemKey = positions[0]!.itemKey;
    const plan = planPicking(positions, [{ itemKey, itemName: 'Болт М6', quantity: 8 }], { isPhysical: isIn3DLayout });
    expect(plan.tasks.map((task) => task.address)).toEqual(['01-A-02', '01-A-03', '04-A-01', '10-A-01']);
  });

  it('returns an empty plan for an empty picking list and merges identical lines', () => {
    const positions = derived([position('01-A-02', 5)]);
    const itemKey = positions[0]!.itemKey;
    expect(planPicking(positions, []).tasks).toEqual([]);
    expect(planPicking(positions, [
      { itemKey, itemName: 'Болт М6', quantity: 2 },
      { itemKey, itemName: 'Болт М6', quantity: 2 },
    ]).tasks).toMatchObject([{ address: '01-A-02', take: 4 }]);
  });
});

describe('browser speech API failure handling', () => {
  it('reports an absent or inaccessible speechSynthesis as unsupported', () => {
    const inaccessible = Object.defineProperty({}, 'speechSynthesis', {
      get: () => { throw new Error('blocked'); },
    }) as Pick<Window, 'speechSynthesis'>;
    expect(readSpeechSynthesis(undefined)).toBeNull();
    expect(readSpeechSynthesis(inaccessible)).toBeNull();
  });

  it('contains errors from blocked voice, cancel, and speak calls', () => {
    const blocked = {
      getVoices: () => { throw new Error('blocked'); },
      cancel: () => { throw new Error('blocked'); },
      speak: () => { throw new Error('blocked'); },
    } as unknown as SpeechSynthesis;
    expect(readVoices(blocked)).toEqual([]);
    expect(() => cancelSpeech(blocked)).not.toThrow();
    expect(speakUtterance(blocked, {} as SpeechSynthesisUtterance)).toBe(false);
  });
});
