import { useDeferredValue, useMemo, useState } from 'react';
import { buildIndex, normalizeName, suggestSlot } from '../../domain/analytics';
import { placeableShelvesOf } from '../../config/physicalLayout';
import {
  checkAddress,
  describeEvent,
  itemRefOf,
  newItemRef,
  parseQty,
  type DerivedPosition,
} from '../../domain/events';
import { submitEvent } from '../../store/effective';
import { CellInput } from './CellInput';
import { useSubmitGuard } from './useSubmitGuard';
import type { FormProps } from './types';

export function ReceiveForm({ snapshot, operator, notify }: FormProps) {
  const { pending, run } = useSubmitGuard();
  const [itemText, setItemText] = useState('');
  const [barcode, setBarcode] = useState('');
  const [qty, setQty] = useState('1');
  const [to, setTo] = useState('');
  const [docRef, setDocRef] = useState('');
  const [note, setNote] = useState('');

  const known = useMemo(() => {
    const m = new Map<string, DerivedPosition>();
    for (const p of snapshot.positions) if (!m.has(p.itemKey)) m.set(p.itemKey, p);
    return m;
  }, [snapshot]);
  const names = useMemo(
    () => [...new Set([...known.values()].map((p) => p.name))].sort((a, b) => a.localeCompare(b, 'ru')),
    [known],
  );

  // Товар уже известен складу — по названию или штрихкоду; иначе это новая номенклатура.
  const matched = useMemo(() => {
    const nq = normalizeName(itemText);
    const code = itemText.trim();
    if (!nq) return undefined;
    for (const p of known.values()) {
      if (normalizeName(p.name) === nq || (p.barcode !== '' && p.barcode === code)) return p;
    }
    return undefined;
  }, [itemText, known]);

  const ref = matched ? itemRefOf(matched) : newItemRef(itemText.trim(), barcode.trim());

  const index = useMemo(() => buildIndex(snapshot.positions), [snapshot]);
  const deferred = useDeferredValue(itemText);
  const hint = useMemo(() => {
    if (!deferred.trim()) return null;
    const r = suggestSlot(index, deferred, { slotsNeeded: 1, shelvesOf: placeableShelvesOf });
    return r.primary ? { address: r.primary.address, reason: r.primary.reason } : null;
  }, [index, deferred]);

  function submit() {
    const res = submitEvent({
      type: 'RECEIVE',
      to: checkAddress(to) ?? to,
      item: ref,
      quantity: parseQty(qty),
      docRef: docRef.trim() || undefined,
      operator,
      note: note.trim() || undefined,
    });
    if (!res.ok) return notify({ kind: 'err', text: res.error });
    notify({ kind: 'ok', text: `Принято: ${describeEvent(res.event)}` });
    setItemText('');
    setBarcode('');
    setQty('1');
    setTo('');
    setNote('');
  }

  return (
    <>
      <div className="op-form">
        <label className="an-field span2">
          <span>Товар (название или штрихкод)</span>
          <input type="text" list="op-names" value={itemText} onChange={(e) => setItemText(e.target.value)}/>
          <datalist id="op-names">
            {names.map((n) => (
              <option key={n} value={n}/>
            ))}
          </datalist>
          {itemText.trim() !== '' && (
            <span className={`op-cell-status ${matched ? 'tone-ok' : 'tone-warn'}`}>
              {matched ? `Известный товар, штрихкод ${matched.barcode || '—'}` : 'Новая позиция — будет создана при приёмке'}
            </span>
          )}
        </label>

        {itemText.trim() !== '' && !matched && (
          <label className="an-field">
            <span>Штрихкод (необязательно)</span>
            <input type="text" value={barcode} onChange={(e) => setBarcode(e.target.value)}/>
          </label>
        )}

        <CellInput label="Целевая ячейка" value={to} onChange={setTo} snapshot={snapshot} itemKey={ref.key}
                   hint={hint}/>

        <label className="an-field">
          <span>Количество</span>
          <input type="text" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)}/>
        </label>
        <label className="an-field">
          <span>Накладная №</span>
          <input type="text" value={docRef} onChange={(e) => setDocRef(e.target.value)}/>
        </label>
        <label className="an-field span2">
          <span>Комментарий</span>
          <input type="text" value={note} onChange={(e) => setNote(e.target.value)}/>
        </label>
      </div>
      <div className="op-actions">
        <button type="button" className="op-btn-primary" disabled={!itemText.trim() || pending} onClick={() => run(submit)}>
          Принять на склад
        </button>
      </div>
    </>
  );
}
