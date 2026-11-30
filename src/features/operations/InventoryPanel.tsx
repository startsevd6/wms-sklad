import { useMemo, useState } from 'react';
import { RACKS } from '../../domain/analytics';
import { EPS, describeEvent, parseQty } from '../../domain/events';
import { submitEvent } from '../../store/effective';
import type { FormProps } from './types';

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

export function InventoryPanel({ snapshot, operator, notify }: FormProps) {
  const [rack, setRack] = useState('03');
  const [facts, setFacts] = useState<Record<string, string>>({});

  const rows = useMemo(
    () =>
      snapshot.positions
        .filter((p) => p.rack === rack)
        .sort((a, b) => (a.address < b.address ? -1 : a.address > b.address ? 1 : 0)),
    [snapshot, rack],
  );

  const filled = rows.filter((p) => {
    const f = facts[p.id];
    return f !== undefined && f.trim() !== '';
  });

  function setFact(id: string, v: string) {
    setFacts((prev) => ({ ...prev, [id]: v }));
  }

  function fillAllEqual() {
    setFacts((prev) => {
      const next = { ...prev };
      for (const p of rows) if (!next[p.id]?.trim()) next[p.id] = String(p.quantity);
      return next;
    });
  }

  function commit() {
    const sessionId = `INV-${rack}-${Date.now().toString(36)}`;
    let done = 0;
    let diffs = 0;
    const errors: string[] = [];
    for (const p of filled) {
      const fact = parseQty(facts[p.id] ?? '');
      const res = submitEvent({
        type: 'INVENTORY',
        at: p.address,
        itemKey: p.itemKey,
        itemName: p.name,
        plan: p.quantity,
        fact,
        sessionId,
        operator,
      });
      if (!res.ok) errors.push(`${p.address}: ${res.error}`);
      else {
        done++;
        if (Math.abs(fact - p.quantity) > EPS) diffs++;
        void describeEvent; // описание доступно в журнале
      }
    }
    setFacts({});
    notify(
      errors.length === 0
        ? { kind: 'ok', text: `Сверка стеллажа ${rack}: проведено ${done}, расхождений ${diffs}` }
        : { kind: 'err', text: `Проведено ${done}, ошибок ${errors.length}: ${errors.slice(0, 3).join('; ')}` },
    );
  }

  return (
    <>
      <div className="op-form">
        <label className="an-field">
          <span>Стеллаж</span>
          <select
            value={rack}
            onChange={(e) => {
              setRack(e.target.value);
              setFacts({});
            }}
          >
            {RACKS.map((r) => (
              <option key={r} value={r}>{r}</option>
            ))}
          </select>
        </label>
        <div className="an-field">
          <span>Позиций на стеллаже</span>
          <div className="op-static">{rows.length}</div>
        </div>
      </div>

      <div className="an-scroll op-inv-wrap">
        <table className="an-table op-inv">
          <thead>
          <tr>
            <th>Ячейка</th>
            <th>Наименование</th>
            <th>План</th>
            <th>Факт</th>
            <th>Δ</th>
            <th/>
          </tr>
          </thead>
          <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={6} className="an-muted">На стеллаже нет позиций.</td>
            </tr>
          )}
          {rows.map((p) => {
            const f = facts[p.id] ?? '';
            const fact = f.trim() === '' ? null : parseQty(f);
            const d = fact === null || Number.isNaN(fact) ? null : round6(fact - p.quantity);
            const cls = d === null ? '' : Math.abs(d) <= EPS ? 'tone-ok' : 'tone-err';
            return (
              <tr key={p.id} className={p.origin === 'event' ? 'is-new' : undefined}>
                <td className="an-num">{p.address}</td>
                <td className="op-left">{p.name}</td>
                <td className="an-num">{p.quantity}</td>
                <td>
                  <input
                    className="op-fact"
                    type="text"
                    inputMode="decimal"
                    value={f}
                    onChange={(e) => setFact(p.id, e.target.value)}
                  />
                </td>
                <td className={`an-num ${cls}`}>
                  {d === null ? '—' : Math.abs(d) <= EPS ? '✓' : `${d > 0 ? '+' : ''}${d}`}
                </td>
                <td>
                  <button type="button" className="an-btn" title="Факт = план"
                          onClick={() => setFact(p.id, String(p.quantity))}>
                    =
                  </button>
                </td>
              </tr>
            );
          })}
          </tbody>
        </table>
      </div>

      <div className="op-actions">
        <button type="button" className="an-btn" onClick={fillAllEqual} disabled={rows.length === 0}>
          Остальные совпадают
        </button>
        <button type="button" className="op-btn-primary" onClick={commit} disabled={filled.length === 0}>
          Провести сверку ({filled.length})
        </button>
      </div>
    </>
  );
}