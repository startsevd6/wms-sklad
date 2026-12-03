import { EQUIPMENT_STATES, type EquipmentDevice, type EquipmentState } from '../../domain/equipment';

interface Props {
  devices: readonly EquipmentDevice[];
  selectedIds: readonly string[];
  onToggle: (id: string) => void;
  title?: string;
  /** Компактный вид для строк таблицы отбора (без legend и подсказки). */
  compact?: boolean;
}

const stateLabel = (state: EquipmentState) =>
  EQUIPMENT_STATES.find((item) => item.value === state)?.label ?? 'Не проверено';

/** Чек-лист устройств ячейки в формах операций: оператор выбирает конкретные серийные номера. */
export function DevicePicker({ devices, selectedIds, onToggle, title = 'Устройства в ячейке', compact }: Props) {
  if (devices.length === 0) return null;
  return (
    <fieldset className={`op-devices${compact ? ' op-devices--compact' : ' span2'}`}>
      {!compact && <legend>{title} ({devices.length})</legend>}
      {devices.map((device) => (
        <label key={device.id} className="op-device">
          <input
            type="checkbox"
            checked={selectedIds.includes(device.id)}
            onChange={() => onToggle(device.id)}
          />
          <span>{device.name}{device.serialNumber ? ` · ${device.serialNumber}` : ''}</span>
          <span className="an-muted">{stateLabel(device.state)}</span>
        </label>
      ))}
      {!compact && (
        <span className="an-muted op-devices-hint">
          Отмеченные устройства обновят адрес/статус и историю карточки. При частичной операции выберите серийные номера вручную.
        </span>
      )}
    </fieldset>
  );
}
