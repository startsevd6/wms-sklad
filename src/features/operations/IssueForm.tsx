import { Fragment, useMemo, useState } from 'react';
import { isIn3DLayout } from '../../config/physicalLayout';
import { EPS, parseQty } from '../../domain/events';
import { knownItemNames, planPicking, resolveItem, type PickLine, type PickPlan, type PickTask } from '../../domain/picking';
import { submitEvent } from '../../store/effective';
import { useEquipmentStore } from '../../store/equipmentStore';
import { useWarehouseStore } from '../../store/warehouseStore';
import { Placement3DBadge } from '../warehouse-3d/Placement3DBadge';
import { DevicePicker } from './DevicePicker';
import { autoDeviceIds, cellDevices } from './devicePick';
import type { FormProps } from './types';

interface LineDraft {
  id: number;
  query: string;
  qty: string;
}

interface ActivePlan extends PickPlan {
  sessionId: string;
  docRef: string;
  recipient: string;
}

const taskKey = (t: PickTask) => `${t.address}|${t.itemKey}`;

/** Выдача и комплектация: список «товар + количество» → отбор по ячейкам в порядке обхода → подтверждение по строкам. */
export function IssueForm({ snapshot, operator, notify }: FormProps) {
  const selectAddress = useWarehouseStore((s) => s.selectAddress);
  const setTab = useWarehouseStore((s) => s.setTab);
  const devices = useEquipmentStore((s) => s.devices);

  const [docRef, setDocRef] = useState('');
  const [recipient, setRecipient] = useState('');
  const [lines, setLines] = useState<LineDraft[]>([{ id: 1, query: '', qty: '' }]);
  const [plan, setPlan] = useState<ActivePlan | null>(null);
  const [done, setDone] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<string[]>([]);
  // Выбор устройств на строку отбора: полный отбор предвыбирает карточки, частичный — вручную.
  const [devicePicks, setDevicePicks] = useState<Record<string, string[]>>({});

  const names = useMemo(() => knownItemNames(snapshot.positions), [snapshot]);

  function patchLine(id: number, patch: Partial<LineDraft>) {
    setLines((prev) => prev.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  }

  function addLine() {
    setLines((prev) => [...prev, { id: Math.max(0, ...prev.map((l) => l.id)) + 1, query: '', qty: '' }]);
  }

  function removeLine(id: number) {
    setLines((prev) => (prev.length > 1 ? prev.filter((l) => l.id !== id) : prev));
  }

  /** Устройства ячейки для строки отбора и текущий выбор (предвыбор при полном отборе строки). */
  function taskDevices(t: PickTask) {
    const candidates = cellDevices(devices, t.address);
    const nomenclatureId = snapshot.byAddress.get(t.address)
      ?.find((p) => p.itemKey === t.itemKey)?.nomenclatureId ?? null;
    const full = t.available > EPS && t.take >= t.available - EPS;
    const autoIds = full ? autoDeviceIds(candidates, nomenclatureId) : [];
    return { candidates, ids: devicePicks[taskKey(t)] ?? autoIds };
  }

  function toggleDevice(t: PickTask, id: string) {
    const { ids } = taskDevices(t);
    setDevicePicks((prev) => ({
      ...prev,
      [taskKey(t)]: ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id],
    }));
  }

  function build() {
    const problems: string[] = [];
    const request: PickLine[] = [];
    lines.forEach((l, i) => {
      if (!l.query.trim() && !l.qty.trim()) return; // пустая строка — игнорируем
      const item = resolveItem(snapshot.positions, l.query);
      const qty = parseQty(l.qty);
      if (!item.ok) problems.push(`Строка ${i + 1}: ${item.error}`);
      else if (!Number.isFinite(qty) || qty <= 0) problems.push(`Строка ${i + 1}: укажите количество больше нуля`);
      else request.push({ itemKey: item.itemKey, itemName: item.name, quantity: qty });
    });
    if (request.length === 0 && problems.length === 0) problems.push('Добавьте хотя бы одну строку заказа');
    setErrors(problems);
    if (problems.length > 0) return;

    setDone(new Set());
    setDevicePicks({});
    setPlan({
      ...planPicking(snapshot.positions, request, { isPhysical: isIn3DLayout }),
      sessionId: `PICK-${Date.now().toString(36)}`,
      docRef: docRef.trim(),
      recipient: recipient.trim(),
    });
  }

  function issue(t: PickTask): boolean {
    if (!plan) return false;
    const { ids } = taskDevices(t);
    const res = submitEvent({
      type: 'ISSUE',
      at: t.address,
      itemKey: t.itemKey,
      itemName: t.itemName,
      quantity: t.take,
      docRef: plan.docRef || undefined,
      recipient: plan.recipient || undefined,
      sessionId: plan.sessionId,
      operator,
      deviceIds: ids.length ? ids : undefined,
    });
    if (!res.ok) {
      notify({ kind: 'err', text: `${t.address}: ${res.error}` });
      return false;
    }
    setDone((prev) => new Set(prev).add(taskKey(t)));
    return true;
  }

  function issueAll() {
    if (!plan) return;
    let ok = 0;
    for (const t of plan.tasks) {
      if (done.has(taskKey(t))) continue;
      if (!issue(t)) return; // первая ошибка останавливает: оператор увидит её и разберётся
      ok++;
    }
    notify({ kind: 'ok', text: `Выдано строк: ${ok}` });
  }

  function reset() {
    setPlan(null);
    setDone(new Set());
    setDevicePicks({});
    setErrors([]);
    setLines([{ id: 1, query: '', qty: '' }]);
    setDocRef('');
    setRecipient('');
  }

  function openCell(address: string) {
    selectAddress(address);
    setTab('warehouse');
  }

  const pending = plan ? plan.tasks.filter((t) => !done.has(taskKey(t))).length : 0;

  return (
    <>
      <datalist id="issue-items">
        {names.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>

      <div className="op-form">
        <label className="an-field">
          <span>Заказ / накладная</span>
          <input type="text" value={docRef} disabled={!!plan} onChange={(e) => setDocRef(e.target.value)} />
        </label>
        <label className="an-field">
          <span>Получатель / участок</span>
          <input type="text" value={recipient} disabled={!!plan} onChange={(e) => setRecipient(e.target.value)} />
        </label>

        <div className="span2 op-lines">
          <div className="op-lines-head">
            <span>Что выдать (название или штрихкод)</span>
            <span>Кол-во</span>
            <span />
          </div>
          {lines.map((l) => (
            <div className="op-line" key={l.id}>
              <input
                type="text"
                list="issue-items"
                value={l.query}
                disabled={!!plan}
                placeholder="Название или штрихкод"
                onChange={(e) => patchLine(l.id, { query: e.target.value })}
              />
              <input
                type="text"
                inputMode="decimal"
                value={l.qty}
                disabled={!!plan}
                onChange={(e) => patchLine(l.id, { qty: e.target.value })}
              />
              <button type="button" className="an-btn" disabled={!!plan || lines.length === 1}
                      title="Убрать строку" onClick={() => removeLine(l.id)}>
                ×
              </button>
            </div>
          ))}
          {!plan && (
            <button type="button" className="an-btn" onClick={addLine}>+ Добавить строку</button>
          )}
        </div>
      </div>

      {errors.length > 0 && (
        <ul className="op-errors" role="alert">
          {errors.map((e) => <li key={e}>{e}</li>)}
        </ul>
      )}

      {!plan && (
        <div className="op-actions">
          <button type="button" className="op-btn-primary" onClick={build}>Сформировать отбор</button>
        </div>
      )}

      {plan && (
        <>
          <div className="op-pick-head">
            Отбор {plan.docRef ? `по ${plan.docRef} ` : ''}— ячеек: {plan.tasks.length}, осталось: {pending}
          </div>

          {plan.shortages.map((s) => (
            <div key={s.itemKey} className="op-shortage" role="alert">
              <b>{s.itemName}</b>: запрошено {s.requested}, на складе можно отобрать {s.found}.
              {s.unknownQtyAddresses.length > 0 &&
                ` Количество не указано в ${s.unknownQtyAddresses.join(', ')} — пересчитайте (Инвентаризация).`}
            </div>
          ))}

          <div className="an-scroll">
            <table className="an-table op-pick">
              <thead>
              <tr>
                <th>№</th>
                <th>Ячейка</th>
                <th>Товар</th>
                <th>Взять</th>
                <th>Останется</th>
                <th />
              </tr>
              </thead>
              <tbody>
              {plan.tasks.length === 0 && (
                <tr><td colSpan={6} className="an-muted">Отбирать нечего.</td></tr>
              )}
              {plan.tasks.map((t, i) => {
                const isDone = done.has(taskKey(t));
                const { candidates, ids } = taskDevices(t);
                return (
                  <Fragment key={taskKey(t)}>
                    <tr className={isDone ? 'is-done' : undefined}>
                      <td className="an-num">{i + 1}</td>
                      <td>
                        <button type="button" className="an-link" title="Показать ячейку и маршрут" onClick={() => openCell(t.address)}>
                          {t.address}
                        </button>
                        <Placement3DBadge address={t.address} />
                      </td>
                      <td className="op-left">{t.itemName}</td>
                      <td className="an-num"><b>{t.take}</b> из {t.available}</td>
                      <td className="an-num">{t.remainder}</td>
                      <td>
                        {isDone ? (
                          <span className="tone-ok">✓ выдано</span>
                        ) : (
                          <button type="button" className="op-btn-primary" onClick={() => issue(t)}>Отобрано</button>
                        )}
                      </td>
                    </tr>
                    {!isDone && candidates.length > 0 && (
                      <tr className="op-device-row">
                        <td colSpan={6}>
                          <DevicePicker
                            compact
                            devices={candidates}
                            selectedIds={ids}
                            onToggle={(id) => toggleDevice(t, id)}
                          />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
              </tbody>
            </table>
          </div>

          <div className="op-actions">
            <button type="button" className="op-btn-primary" onClick={issueAll} disabled={pending === 0}>
              Отобрать всё ({pending})
            </button>
            <button type="button" className="an-btn" onClick={reset}>
              {pending === 0 ? 'Новый отбор' : 'Отменить отбор'}
            </button>
          </div>
        </>
      )}
    </>
  );
}
