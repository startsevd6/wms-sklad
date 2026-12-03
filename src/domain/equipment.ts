export type EquipmentState = 'working' | 'repair' | 'faulty' | 'written_off' | 'unknown';

export const EQUIPMENT_STATES: { value: EquipmentState; label: string }[] = [
  { value: 'working', label: 'Исправно' },
  { value: 'repair', label: 'На ремонте' },
  { value: 'faulty', label: 'Неисправно' },
  { value: 'written_off', label: 'Списано' },
  { value: 'unknown', label: 'Не проверено' },
];

export interface EquipmentDevice {
  id: string;
  name: string;
  manufacturer: string;
  model: string;
  serialNumber: string;
  state: EquipmentState;
  address: string | null;
  catalogId: string | null;
  notes: string;
  createdAt: number;
  updatedAt: number;
}

export type EquipmentDraft = Omit<EquipmentDevice, 'id' | 'createdAt' | 'updatedAt'>;

export function validateEquipment(
  draft: EquipmentDraft,
  devices: readonly EquipmentDevice[],
  editingId?: string,
): string | null {
  if (!draft.name.trim()) return 'Укажите наименование устройства.';
  const serial = draft.serialNumber.trim().toLocaleLowerCase();
  if (serial && devices.some((device) =>
    device.id !== editingId && device.serialNumber.trim().toLocaleLowerCase() === serial
  )) {
    return 'Устройство с таким серийным номером уже есть в реестре.';
  }
  return null;
}
