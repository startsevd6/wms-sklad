import { useMemo, useState } from 'react';
import { RACKS } from '../../domain/analytics';
import { EPS, parseQty } from '../../domain/events';
import { formatDate } from '../../shared/lib/format';
import { lastCheckMap } from '../../domain/history';
import { submitEvent } from '../../store/effective';
import { useEquipmentStore } from '../../store/equipmentStore';
import { useOperationsStore } from '../../store/operationsStore';
import { inventoryDeviceMismatch } from './inventoryValidation';
import { linkedCellDevices } from './devicePick';
import type { FormProps } from './types';
import { useSubmitGuard } from './useSubmitGuard';

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
const fmtDate = formatDate;

export function InventoryPanel({ snapshot, operator, notify }: FormProps) {
  const { pending, run } = useSubmitGuard();
  const events = useOperationsStore((s) => s.events);
  const devices = useEquipmentStore((s) => s.devices);
  const [rack, setRack] = useState('03');
  const [facts, setFacts] = useState<Record<string, string>>({});
  const [onlyUnchecked, setOnlyUnchecked] = useState(false);

  // Когда позиция последний раз проверялась (ТЗ 4.1: обход должен показывать, что давно не пересчитывали)
  const checks = useMemo(() => lastCheckMap(events), [events]);
  const checkedAt = (p: { address: string; itemKey: string }) => checks.get(`${p.address}|${p.itemKey}`);

  const rackRows = useMemo(
    () =>
      snapshot.positions
        .filter((p) => p.rack === rack)
        .sort((a, b) => (a.address < b.address ? -1 : a.address > b.address ? 1 : 0)),
    [snapshot, rack],
  );
  const uncheckedCount = rackRows.filter((p) => checkedAt(p) === undefined).length;
  const rows = onlyUnchecked ? rackRows.filter((p) => checkedAt(p) === undefined) : rackRows;

  const filled = rows.filter((p) => {
    const f = facts[p.id];
    return f !== undefined && f.trim() !== '';
  });

  function setFact(id: string, v: string) {
    setFacts((prev) => ({ ...prev, [id]: v }));
  }

  /**
   * «Остальные совпадают» подставляет факт = план, но не для позиций с неизвестным количеством:
   * там план 0 означает «не указано в Excel», а факт 0 удалил бы позицию со склада.
   */
  function fillAllEqual() {
    setFacts((prev) => {
      const next = { ...prev };
      for (const p of rows) if (p.quantity > EPS && !next[p.id]?.trim()) next[p.id] = String(p.quantity);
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
          <div className="op-static">
            {rackRows.length}
            {rackRows.length > 0 && <span className="an-muted"> · не проверялось: {uncheckedCount}</span>}
          </div>
        </div>
        <label className="op-check span2">
          <input
            type="checkbox"
            checked={onlyUnchecked}
            onChange={(e) => {
              setOnlyUnchecked(e.target.checked);
              setFacts({});
            }}
          />
          Показать только не проверявшиеся
        </label>
      </div>

      <div className="an-scroll op-inv-wrap">
        <table className="an-table op-inv">
          <thead>
          <tr>
            <th>Ячейка</th>
            <th>Наименование</th>
            <th>План</th>
            <th>Проверено</th>
            <th>Факт</th>
            <th>Δ</th>
            <th/>
          </tr>
          </thead>
          <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={7} className="an-muted">
                {rackRows.length === 0 ? 'На стеллаже нет позиций.' : 'Все позиции стеллажа уже проверялись.'}
              </td>
            </tr>
          )}
          {rows.map((p) => {
            const f = facts[p.id] ?? '';
            const fact = f.trim() === '' ? null : parseQty(f);
            const d = fact === null || Number.isNaN(fact) ? null : round6(fact - p.quantity);
            const cls = d === null ? '' : Math.abs(d) <= EPS ? 'tone-ok' : 'tone-err';
            const unknownQty = p.quantity <= EPS;
            const last = checkedAt(p);
            // Инвентаризация не меняет карточки устройств: только подсказка о расхождении количества.
            const deviceCount = linkedCellDevices(devices, p.address, p.nomenclatureId).length;
            const deviceMismatch = inventoryDeviceMismatch(deviceCount, p.quantity);
            return (
              <tr key={p.id} className={p.origin === 'event' ? 'is-new' : undefined}>
                <td className="an-num">{p.address}</td>
                <td className="op-left">{p.name}</td>
                <td className="an-num">
                  {unknownQty ? <span className="an-muted" title="В Excel количество не указано">не указано</span> : p.quantity}
                  {deviceCount > 0 && (
                    <div
                      className={deviceMismatch ? 'tone-warn op-dev-count' : 'an-muted op-dev-count'}
                      title="Привязанные карточки оборудования в ячейке. Инвентаризация их не меняет — сверьте серийные номера вручную."
                    >
                      устройств: {deviceCount}{deviceMismatch ? ' ≠ остаток' : ''}
                    </div>
                  )}
                </td>
                <td className={last === undefined ? 'an-muted' : undefined}>
                  {last === undefined ? 'не проверялось' : fmtDate(last)}
                </td>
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
                  <button
                    type="button"
                    className="an-btn"
                    disabled={unknownQty}
                    title={unknownQty ? 'Количество неизвестно — введите посчитанный факт' : 'Факт = план'}
                    onClick={() => setFact(p.id, String(p.quantity))}
                  >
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
        <button type="button" className="op-btn-primary" onClick={() => run(commit)} disabled={filled.length === 0 || pending}>
          Провести сверку ({filled.length})
        </button>
      </div>
    </>
  );
}
