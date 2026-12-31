import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { classifyPlacement } from '../src/config/physicalLayout';
import { createCellBox } from '../src/features/warehouse-3d/geometry';
import { buildRoute } from '../src/features/warehouse-3d/route';
import { Warehouse3DFallback } from '../src/features/warehouse-3d/Warehouse3D';
import { workbookUiState } from '../src/store/warehouseStore';

describe('warehouse 3D audit', () => {
  it('keeps accounting placements separate from physical cells and explains both out-of-layout cases', () => {
    expect(classifyPlacement('04-A-07')).toMatchObject({ kind: 'in3d', anchorAddress: '04-A-07', badge: null });
    expect(classifyPlacement('04-G-07')).toMatchObject({ kind: 'virtual-level', anchorAddress: '04-A-07' });
    expect(classifyPlacement('12-A-07')).toMatchObject({ kind: 'no-rack', anchorAddress: null });
    expect(classifyPlacement('04-G-07').hint).toContain('есть только в учёте');
    expect(classifyPlacement('12-A-07').hint).toContain('есть в учёте');
  });

  it('clears stale selection on workbook replacement and derives the next cell and route from current physical geometry', () => {
    const replacementState = workbookUiState({ positions: [{ rack: 8 }] });
    expect(replacementState).toMatchObject({ selectedRack: 8, selectedAddress: null, query: '', reportFocus: null });

    const cellBox = createCellBox([
      { id: '02', x: 10, y: 120, rotation: -90 },
      { id: '08', x: 190, y: 120, rotation: 90 },
    ], { width: 100, depth: 50, height: 240, shelves: 'ABCDEF', slotsPerShelf: 32 });
    const cell = cellBox('08-B-12');
    expect(cell).not.toBeNull();
    const route = buildRoute({
      room: { length: 255, width: 480 },
      entrance: { y: 0 },
      address: '08-B-12',
      cell: cell!,
      zone: 'right',
      slotsPerShelf: 32,
    });
    expect(route?.address).toBe('08-B-12');
    expect(route?.cell).toEqual(cell);
    expect(cellBox('02-B-12')).not.toEqual(cell);
    expect(cellBox('12-A-01')).toBeNull();
  });

  it('renders an isolated fallback when the 3D renderer cannot initialize', () => {
    const markup = renderToStaticMarkup(createElement(Warehouse3DFallback));
    expect(markup).toContain('role="status"');
    expect(markup).toContain('3D-схема недоступна');
    expect(markup).toContain('складскую таблицу');
  });
});
