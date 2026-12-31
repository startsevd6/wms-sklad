import { useMemo, useState } from 'react';
import { EVENT_LABEL, describeEvent, type Snapshot, type WarehouseEvent } from '../../domain/events';
import { filterEvents } from '../../domain/history';
import { useOperationsStore } from '../../store/operationsStore';
import { useWarehouseStore } from '../../store/warehouseStore';
import type { Notice } from './types';
import { formatDateTime, userErrorMessage } from '../../shared/lib/format';
import { useSubmitGuard } from './useSubmitGuard';

const SHOW = 200;

interface Props {
  snapshot: Snapshot;
  notify: (n: Notice) => void;
}

export function Journal({ snapshot, notify }: Props) {
  const exportGuard = useSubmitGuard();
  const events = useOperationsStore((s) => s.events);
  const undo = useOperationsStore((s) => s.undoLastEvent);
  const clear = useOperationsStore((s) => s.clearEvents);
  const bindToWorkbook = useOperationsStore((s) => s.bindToWorkbook);
  const confirmWorkbookBinding = useOperationsStore((s) => s.confirmWorkbookBinding);
  const journalBlocked = useOperationsStore((s) => s.journalBlocked);
  const exportXlsx = useOperationsStore((s) => s.exportXlsx);
  const parsed = useWarehouseStore((s) => s.parsed);
  const archivedEventIds = useMemo(
    () => new Set(parsed?.embeddedEvents.map((event) => event.id) ?? []),
    [parsed],
  );
  const lastEvent = events[events.length - 1];
  const canUndo = Boolean(lastEvent && !archivedEventIds.has(lastEvent.id));

  // Отчёт по движениям за период (ТЗ 5.3): тип, даты и текст (товар, оператор, накладная, комментарий)
  const [type, setType] = useState<WarehouseEvent['type'] | ''>('');
  const [text, setText] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const filtered = useMemo(() => filterEvents(events, { type, text, from, to }), [events, type, text, from, to]);
  const isFiltered = Boolean(type || text.trim() || from || to);

  const recent = useMemo(() => [...filtered].reverse().slice(0, SHOW), [filtered]);

  function onUndo() {
    if (!canUndo || journalBlocked) return;
    const e = undo();
    if (e) notify({ kind: 'ok', text: `Отменено: ${EVENT_LABEL[e.type]} — ${describeEvent(e)}` });
  }

  function onExport() {
    if (!parsed || journalBlocked) return;
    try {
      exportXlsx(parsed, snapshot.positions);
      notify({ kind: 'ok', text: 'Обновлённая книга Excel подготовлена к скачиванию.' });
    } catch (error) {
      const message = userErrorMessage(error, 'Не удалось выгрузить книгу. Проверьте данные и повторите попытку.');
      notify({ kind: 'err', text: `Не удалось сформировать Excel: ${message}` });
    }
  }

  async function onConfirmBinding() {
    if (!parsed || !journalBlocked) return;
    if (window.confirm('Привязать сохранённый журнал к текущей книге? Все старые события будут применены к её остаткам. Продолжайте только если уверены, что это исходная книга для этих событий.')) {
      await confirmWorkbookBinding(parsed.fingerprint);
      notify({ kind: 'ok', text: 'Журнал привязан к текущей книге.' });
    }
  }

  async function onClear() {
    if (events.length === 0) return;
    if (
      window.confirm(
        archivedEventIds.size > 0
          ? 'Удалить историю из интерфейса? Остатки уже сохранены в загруженной книге, поэтому не изменятся. История будет удалена из приложения.'
          : 'Удалить весь журнал операций? Остатки вернутся к исходному Excel, история пропадёт безвозвратно. Сначала скачайте обновлённый xlsx, если журнал ещё нужен.',
      )
    ) {
      clear();
      if (parsed) await bindToWorkbook(parsed.fingerprint);
      notify({ kind: 'ok', text: 'Журнал очищен. Текущая книга назначена новой исходной книгой журнала.' });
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
          {journalBlocked && parsed && (
            <button type="button" className="an-btn" onClick={onConfirmBinding}>
              Подтвердить привязку журнала
            </button>
          )}
          <button type="button" className="an-btn" onClick={onUndo} disabled={!canUndo || journalBlocked}>
            Отменить последнее
          </button>
          <button type="button" className="an-btn" onClick={onClear} disabled={events.length === 0}>
            Очистить
          </button>
          <button type="button" className="op-btn-primary" disabled={!parsed || journalBlocked || exportGuard.pending} onClick={() => exportGuard.run(onExport)}>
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
                  {formatDateTime(e.ts)}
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
