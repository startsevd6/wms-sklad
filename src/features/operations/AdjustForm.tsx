import { useState } from 'react';
import { checkAddress, describeEvent, parseQty, REASON_LABEL, type AdjustReason } from '../../domain/events';
import { submitEvent } from '../../store/effective';
import { CellInput } from './CellInput';
import { describeCell } from './cellInfo';
import type { FormProps } from './types';

type Reason = AdjustReason;

/**
 * Списание и ручная корректировка остатка. Причина обязательна: такие операции меняют учёт
 * без движения товара, и по журналу должно быть понятно, почему это сделано.
 */
export function AdjustForm({ snapshot, operator, notify }: FormProps) {
  const [cell, setCell] = useState('');
  const [pickKey, setPickKey] = useState('');
  const [reason, setReason] = useState<Reason>('WRITE_OFF');
  const [qty, setQty] = useState('');
  const [note, setNote] = useState('');

  const addr = describeCell(snapshot, cell).addr;
  const occupants = addr ? (snapshot.byAddress.get(addr) ?? []) : [];
  const item = occupants.find((p) => p.itemKey === pickKey) ?? occupants[0];

  function submit() {
    const target = checkAddress(cell);
    if (!target || !item) return notify({ kind: 'err', text: 'Укажите ячейку, в которой лежит товар' });
    const value = parseQty(qty);
    if (!Number.isFinite(value) || value === 0) {
      return notify({ kind: 'err', text: 'Укажите количество (не ноль)' });
    }
    if (!note.trim()) return notify({ kind: 'err', text: 'Укажите причину — она попадёт в журнал' });

    const res = submitEvent({
      type: 'ADJUST',
      at: target,
      itemKey: item.itemKey,
      itemName: item.name,
      delta: reason === 'WRITE_OFF' ? -Math.abs(value) : value,
      reason,
      operator,
      note: note.trim(),
    });
    if (!res.ok) return notify({ kind: 'err', text: res.error });

    notify({ kind: 'ok', text: `Проведено: ${describeEvent(res.event)}` });
    setQty('');
    setNote('');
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

        <label className="an-field span2">
          <span>Причина (обязательно)</span>
          <input type="text" value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
      </div>

      <div className="op-actions">
        <button type="button" className="op-btn-primary" onClick={submit}>
          {reason === 'WRITE_OFF' ? 'Списать' : 'Скорректировать'}
        </button>
      </div>
    </>
  );
}
