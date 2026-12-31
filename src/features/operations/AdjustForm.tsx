import { useState } from 'react';
import { adjustmentDelta, checkAddress, describeEvent, parseQty, REASON_LABEL, type AdjustReason } from '../../domain/events';
import { submitEvent } from '../../store/effective';
import { useEquipmentStore } from '../../store/equipmentStore';
import { CellInput } from './CellInput';
import { DevicePicker } from './DevicePicker';
import { autoDeviceSelection, cellDevices } from './devicePick';
import { describeCell } from './cellInfo';
import type { FormProps } from './types';
import { useSubmitGuard } from './useSubmitGuard';

type Reason = AdjustReason;

/**
 * Списание и ручная корректировка остатка. Причина обязательна: такие операции меняют учёт
 * без движения товара, и по журналу должно быть понятно, почему это сделано.
 */
export function AdjustForm({ snapshot, operator, notify }: FormProps) {
  const { pending, run } = useSubmitGuard();
  const devices = useEquipmentStore((s) => s.devices);
  const [cell, setCell] = useState('');
  const [pickKey, setPickKey] = useState('');
  const [reason, setReason] = useState<Reason>('WRITE_OFF');
  const [qty, setQty] = useState('');
  const [note, setNote] = useState('');
  const [devicePick, setDevicePick] = useState<{ key: string; ids: string[] } | null>(null);

  const addr = describeCell(snapshot, cell).addr;
  const occupants = addr ? (snapshot.byAddress.get(addr) ?? []) : [];
  const item = occupants.find((p) => p.itemKey === pickKey) ?? occupants[0];

  // Списание устройств: полное списание позиции предвыбирает карточки, частичное — выбор вручную.
  const candidates = item && reason === 'WRITE_OFF' ? cellDevices(devices, addr) : [];
  const nomenclatureId = item?.nomenclatureId ?? null;
  const value = parseQty(qty);
  const auto = item && reason === 'WRITE_OFF'
    ? autoDeviceSelection(candidates, nomenclatureId, 'WRITE_OFF', item.quantity, Math.abs(value))
    : { full: false, ids: [] };
  const pickStateKey = `${item?.id}:${reason}:${auto.full}`;
  const selectedIds = devicePick?.key === pickStateKey ? devicePick.ids : auto.ids;
  const toggleDevice = (id: string) => {
    setDevicePick({
      key: pickStateKey,
      ids: selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id],
    });
  };

  function submit() {
    const target = checkAddress(cell);
    if (!target || !item) return notify({ kind: 'err', text: 'Укажите ячейку, в которой лежит товар' });
    const amount = parseQty(qty);
    const delta = adjustmentDelta(reason, amount);
    if (delta === null) {
      if (reason === 'WRITE_OFF' && amount < 0) {
        return notify({ kind: 'err', text: 'Количество списания должно быть больше нуля' });
      }
      return notify({ kind: 'err', text: 'Укажите количество (не ноль)' });
    }
    if (!note.trim()) return notify({ kind: 'err', text: 'Укажите причину — она попадёт в журнал' });

    const res = submitEvent({
      type: 'ADJUST',
      at: target,
      itemKey: item.itemKey,
      itemName: item.name,
      delta,
      reason,
      operator,
      note: note.trim(),
      deviceIds: reason === 'WRITE_OFF' && selectedIds.length ? selectedIds : undefined,
    });
    if (!res.ok) return notify({ kind: 'err', text: res.error });

    notify({ kind: 'ok', text: `Проведено: ${describeEvent(res.event)}` });
    setQty('');
    setNote('');
    setDevicePick(null);
  }

  return (
    <>
      <div className="op-form">
        <CellInput label="Ячейка" value={cell} onChange={setCell} snapshot={snapshot} />

        {occupants.length > 1 && (
          <label className="an-field">
            <span>Товар в ячейке</span>
            <select value={item?.itemKey ?? ''} onChange={(e) => setPickKey(e.target.value)}>
              {occupants.map((p) => (
                <option key={p.itemKey} value={p.itemKey}>{p.name} — {p.quantity}</option>
              ))}
            </select>
          </label>
        )}

        <label className="an-field">
          <span>Тип</span>
          <select value={reason} onChange={(e) => setReason(e.target.value as Reason)}>
            {(Object.keys(REASON_LABEL) as Reason[]).map((r) => (
              <option key={r} value={r}>{REASON_LABEL[r]}</option>
            ))}
          </select>
        </label>

        <label className="an-field">
          <span>{reason === 'WRITE_OFF' ? 'Сколько списать' : 'Изменение (например −2 или 5)'}</span>
          <input type="text" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} />
        </label>

        {reason === 'WRITE_OFF' && (
          <DevicePicker
            devices={candidates}
            selectedIds={selectedIds}
            onToggle={toggleDevice}
            title="Списываемые устройства"
          />
        )}

        <label className="an-field span2">
          <span>Причина (обязательно)</span>
          <input type="text" value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
      </div>

      <div className="op-actions">
        <button type="button" className="op-btn-primary" disabled={pending} onClick={() => run(submit)}>
          {reason === 'WRITE_OFF' ? 'Списать' : 'Скорректировать'}
        </button>
      </div>
    </>
  );
}
