import { useMemo, useState } from 'react';
import { EVENT_LABEL, describeEvent, type Snapshot, type WarehouseEvent } from '../../domain/events';
import { filterEvents } from '../../domain/history';
import { useOperationsStore } from '../../store/operationsStore';
import type { Notice } from './types';

const SHOW = 200;

interface Props {
  snapshot: Snapshot;
  notify: (n: Notice) => void;
}

export function Journal({ snapshot, notify }: Props) {
  const events = useOperationsStore((s) => s.events);
  const undo = useOperationsStore((s) => s.undoLastEvent);
  const clear = useOperationsStore((s) => s.clearEvents);
  const exportXlsx = useOperationsStore((s) => s.exportXlsx);

  // Отчёт по движениям за период (ТЗ 5.3): тип, даты и текст (товар, оператор, накладная, комментарий)
  const [type, setType] = useState<WarehouseEvent['type'] | ''>('');
  const [text, setText] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const filtered = useMemo(() => filterEvents(events, { type, text, from, to }), [events, type, text, from, to]);
  const isFiltered = Boolean(type || text.trim() || from || to);

  const recent = useMemo(() => [...filtered].reverse().slice(0, SHOW), [filtered]);

  function onUndo() {
    const e = undo();
    if (e) notify({ kind: 'ok', text: `Отменено: ${EVENT_LABEL[e.type]} — ${describeEvent(e)}` });
  }

  function onClear() {
    if (events.length === 0) return;
    if (
      window.confirm(
        'Удалить весь журнал операций? Остатки вернутся к исходному Excel, история пропадёт безвозвратно. ' +
          'Сначала скачайте обновлённый xlsx, если журнал ещё нужен.',
      )
    ) {
      clear();
      notify({ kind: 'ok', text: 'Журнал очищен' });
    }
  }

  function resetFilters() {
    setType('');
    setText('');
    setFrom('');
    setTo('');
  }

  return (
    <section className="an-panel">
      <header className="an-panel-head">
        <h3>
          Журнал операций · {isFiltered ? `${filtered.length} из ${events.length}` : events.length}
        </h3>
        <div className="op-head-actions">
          <button type="button" className="an-btn" onClick={onUndo} disabled={events.length === 0}>
            Отменить последнее
          </button>
          <button type="button" className="an-btn" onClick={onClear} disabled={events.length === 0}>
            Очистить
          </button>
          <button type="button" className="op-btn-primary" onClick={() => exportXlsx(snapshot.positions)}>
            Скачать обновлённый sklad.xlsx
          </button>
        </div>
      </header>

      {events.length > 0 && (
        <div className="op-filters">
          <label className="an-field">
            <span>Операция</span>
            <select value={type} onChange={(e) => setType(e.target.value as WarehouseEvent['type'] | '')}>
              <option value="">Все</option>
              {(Object.keys(EVENT_LABEL) as WarehouseEvent['type'][]).map((t) => (
                <option key={t} value={t}>{EVENT_LABEL[t]}</option>
              ))}
            </select>
          </label>
          <label className="an-field">
            <span>С даты</span>
            <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="an-field">
            <span>По дату</span>
            <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
          </label>
          <label className="an-field op-filter-text">
            <span>Поиск</span>
            <input
              type="search"
              value={text}
              placeholder="товар, оператор, накладная, комментарий"
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          {isFiltered && (
            <button type="button" className="an-btn" onClick={resetFilters}>Сбросить</button>
          )}
        </div>
      )}

      {snapshot.rejected.length > 0 && (
        <details className="op-rejected">
          <summary>Не применено при воспроизведении: {snapshot.rejected.length}</summary>
          <ul>
            {snapshot.rejected.map((r) => (
              <li key={r.event.id}>
                {EVENT_LABEL[r.event.type]}: {describeEvent(r.event)} — <b>{r.reason}</b>
              </li>
            ))}
          </ul>
        </details>
      )}

      {events.length === 0 ? (
        <p className="an-empty">Операций пока нет.</p>
      ) : recent.length === 0 ? (
        <p className="an-empty">По заданным условиям операций нет.</p>
      ) : (
        <ul className="op-journal">
          {recent.map((e) => (
            <li key={e.id} className={`op-row t-${e.type}`}>
              <div className="op-row-top">
                <span className="op-badge">{EVENT_LABEL[e.type]}</span>
                <span className="an-muted">
                  {new Date(e.ts).toLocaleString('ru-RU')}
                  {e.operator ? ` · ${e.operator}` : ''}
                </span>
              </div>
              <div>{describeEvent(e)}</div>
              {e.note && <div className="an-muted">{e.note}</div>}
            </li>
          ))}
        </ul>
      )}
      {filtered.length > SHOW && (
        <p className="an-muted op-more">
          Показаны последние {SHOW}{isFiltered ? ' из найденных' : ''}; в xlsx выгружается весь журнал.
        </p>
      )}
    </section>
  );
}
