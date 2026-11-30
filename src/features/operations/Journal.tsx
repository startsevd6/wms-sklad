import { useMemo } from 'react';
import { EVENT_LABEL, describeEvent, type Snapshot } from '../../domain/events';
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

  const recent = useMemo(() => [...events].reverse().slice(0, SHOW), [events]);

  function onUndo() {
    const e = undo();
    if (e) notify({ kind: 'ok', text: `Отменено: ${EVENT_LABEL[e.type]} — ${describeEvent(e)}` });
  }

  function onClear() {
    if (events.length === 0) return;
    if (window.confirm('Удалить весь журнал операций? Остатки вернутся к исходному Excel.')) {
      clear();
      notify({ kind: 'ok', text: 'Журнал очищен' });
    }
  }

  return (
    <section className="an-panel">
      <header className="an-panel-head">
        <h3>Журнал операций · {events.length}</h3>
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

      {recent.length === 0 ? (
        <p className="an-empty">Операций пока нет.</p>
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
      {events.length > SHOW && (
        <p className="an-muted op-more">Показаны последние {SHOW}; в xlsx выгружается весь журнал.</p>
      )}
    </section>
  );
}