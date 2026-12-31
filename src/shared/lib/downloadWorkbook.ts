import { buildUpdatedWorkbook } from '../../domain/exportXlsx';
import type { EquipmentDevice } from '../../domain/equipment';
import type { DerivedPosition, WarehouseEvent } from '../../domain/events';
import type { Position } from '../../domain/types';

export function downloadWorkbook(
  sourceBuffer: ArrayBuffer,
  sourcePositions: readonly Position[],
  positions: readonly DerivedPosition[],
  events: readonly WarehouseEvent[],
  filename = 'sklad-obnovlennyy.xlsx',
  fingerprint = '',
  devices?: readonly EquipmentDevice[],
): void {
  const output = buildUpdatedWorkbook(sourceBuffer, sourcePositions, positions, events, fingerprint, devices);
  const blob = new Blob([output], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}
