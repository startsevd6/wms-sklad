import { useMemo, useState } from 'react';
import { buildIndex, suggestSlot } from '../../domain/analytics';
import { placeableShelvesOf } from '../../config/physicalLayout';
import { checkAddress, describeEvent, parseQty } from '../../domain/events';
import { submitEvent } from '../../store/effective';
import { useEquipmentStore } from '../../store/equipmentStore';
import { CellInput } from './CellInput';
import { DevicePicker } from './DevicePicker';
import { autoDeviceSelection, cellDevices } from './devicePick';
import type { FormProps } from './types';
import { useSubmitGuard } from './useSubmitGuard';

function moveHint(index: ReturnType<typeof buildIndex>, itemName: string | undefined) {
  if (!itemName) return null;
  const result = suggestSlot(index, itemName, { slotsNeeded: 1, shelvesOf: placeableShelvesOf });
  return result.primary ? { address: result.primary.address, reason: result.primary.reason } : null;
}

export function MoveForm({ snapshot, operator, notify }: FormProps) {
  const { pending, run } = useSubmitGuard();
  const devices = useEquipmentStore((s) => s.devices);
  const [from, setFrom] = useState('');
  const [pickKey, setPickKey] = useState('');
  // Ручная правка количества привязана к конкретной позиции и остатку: сменился товар — снова подставляется остаток
  const [qtyEdit, setQtyEdit] = useState<{ key: string; value: string } | null>(null);
  // Ручной выбор устройств привязан к позиции и режиму (полное/частичное перемещение)
  const [devicePick, setDevicePick] = useState<{ key: string; ids: string[] } | null>(null);
  const [to, setTo] = useState('');
  const [note, setNote] = useState('');

  const fromAddr = checkAddress(from);
  const inCell = fromAddr ? (snapshot.byAddress.get(fromAddr) ?? []) : [];
  const item = inCell.length === 1 ? inCell[0] : inCell.find((p) => p.itemKey === pickKey);

  // По умолчанию предлагаем переместить всё количество.
  const itemId = item?.id;
  const itemQty = item?.quantity;
  const editKey = `${itemId}:${itemQty}`;
  const qty = qtyEdit?.key === editKey ? qtyEdit.value : itemQty === undefined ? '' : String(itemQty);
  const setQty = (value: string) => setQtyEdit({ key: editKey, value });

  const index = useMemo(() => buildIndex(snapshot.positions), [snapshot.positions]);
  const hint = moveHint(index, item?.name);

  // Устройства исходной ячейки: при полном перемещении предвыбираются, при частичном — выбор вручную.
  const candidates = item ? cellDevices(devices, fromAddr) : [];
  const nomenclatureId = item?.nomenclatureId ?? null;
  const qtyNum = parseQty(qty);
  const auto = item
    ? autoDeviceSelection(candidates, nomenclatureId, 'MOVE', item.quantity, qtyNum)
    : { full: false, ids: [] };
  const pickStateKey = `${editKey}:${auto.full}`;
  const selectedIds = devicePick?.key === pickStateKey ? devicePick.ids : auto.ids;
  const toggleDevice = (id: string) => {
    setDevicePick({
      key: pickStateKey,
      ids: selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id],
    });
  };

  function submit() {
    if (!item || !fromAddr) return notify({ kind: 'err', text: 'Укажите исходную ячейку с товаром' });
    const res = submitEvent({
      type: 'MOVE',
      from: fromAddr,
      to: checkAddress(to) ?? to,
      itemKey: item.itemKey,
      itemName: item.name,
      quantity: parseQty(qty),
      operator,
      note: note.trim() || undefined,
      deviceIds: selectedIds.length ? selectedIds : undefined,
    });
    if (!res.ok) return notify({ kind: 'err', text: res.error });
    notify({ kind: 'ok', text: `Перемещено: ${describeEvent(res.event)}` });
    setFrom('');
    setQtyEdit(null);
    setDevicePick(null);
    setPickKey('');
    setTo('');
    setNote('');
  }

  return (
    <>
      <div className="op-form">
        <CellInput label="Исходная ячейка" value={from} onChange={setFrom} snapshot={snapshot}/>

        {inCell.length > 1 && (
          <label className="an-field">
            <span>Какой товар</span>
            <select value={pickKey} onChange={(e) => setPickKey(e.target.value)}>
              <option value="">— выберите —</option>
              {inCell.map((p) => (
                <option key={p.id} value={p.itemKey}>
                  {p.name} ({p.quantity})
                </option>
              ))}
            </select>
          </label>
        )}

        <label className="an-field">
          <span>Количество{item ? ` (доступно ${item.quantity})` : ''}</span>
          <div className="op-inline">
            <input type="text" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)}/>
            {item && (
              <button type="button" className="an-btn" onClick={() => setQty(String(item.quantity))}>
                Всё
              </button>
            )}
          </div>
        </label>

        <CellInput
          label="Целевая ячейка"
          value={to}
          onChange={setTo}
          snapshot={snapshot}
          itemKey={item?.itemKey}
          hint={hint}
        />
        <DevicePicker devices={candidates} selectedIds={selectedIds} onToggle={toggleDevice} />
        <label className="an-field span2">
          <span>Комментарий (например, «устранение фрагментации»)</span>
          <input type="text" value={note} onChange={(e) => setNote(e.target.value)}/>
        </label>
      </div>
      <div className="op-actions">
        <button type="button" className="op-btn-primary" disabled={!item || pending} onClick={() => run(submit)}>
          Переместить
        </button>
      </div>
    </>
  );
}
