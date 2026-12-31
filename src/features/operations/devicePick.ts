import { checkAddress, classifyFullOperation, type FullOperation } from '../../domain/events';
import type { EquipmentDevice } from '../../domain/equipment';

/** Устройства реестра, стоящие в указанной ячейке (адрес нормализуется). */
export function cellDevices(devices: readonly EquipmentDevice[], address: string | null): EquipmentDevice[] {
  if (!address) return [];
  return devices.filter((device) => checkAddress(device.address ?? '') === address);
}

/**
 * Предвыбор при полной операции: устройства этой номенклатуры + несвязанные карточки
 * (их принадлежность оператор подтверждает сам). Чужая номенклатура не предвыбирается.
 */
export function autoDeviceIds(candidates: readonly EquipmentDevice[], nomenclatureId: string | null): string[] {
  return candidates
    .filter((device) => nomenclatureId === null || device.catalogId === null || device.catalogId === nomenclatureId)
    .map((device) => device.id);
}

export interface AutoDeviceSelection {
  full: boolean;
  ids: string[];
}

/** Классификация операции и автоподбор устройств по единому доменному правилу. */
export function autoDeviceSelection(
  candidates: readonly EquipmentDevice[],
  nomenclatureId: string | null,
  operation: FullOperation,
  positionQuantity: number,
  quantity: number,
): AutoDeviceSelection {
  const { full } = classifyFullOperation(operation, positionQuantity, quantity);
  return { full, ids: full ? autoDeviceIds(candidates, nomenclatureId) : [] };
}

/** Карточки, привязанные к конкретной номенклатуре позиции (для информационной подсказки инвентаризации). */
export function linkedCellDevices(
  devices: readonly EquipmentDevice[],
  address: string,
  nomenclatureId: string | null,
): EquipmentDevice[] {
  return cellDevices(devices, address).filter((device) => device.catalogId === nomenclatureId);
}
