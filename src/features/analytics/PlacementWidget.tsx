import {useDeferredValue, useMemo, useState} from 'react';
import {suggestSlot, type Suggestion, type WarehouseIndex} from '../../domain/analytics';
import {placeableShelvesOf} from '../../config/physicalLayout';

interface Props {
  index: WarehouseIndex;
  onOpenCell: (address: string) => void;
}

function SlotChips({s, onOpenCell}: { s: Suggestion; onOpenCell: (a: string) => void }) {
  return (
    <span className="an-chips">
      {s.addresses.slice(0, 6).map((a) => (
        <button key={a} type="button" className="an-chip" onClick={() => onOpenCell(a)}>
          {a}
        </button>
      ))}
      {s.addresses.length > 6 && <span className="an-muted">+{s.addresses.length - 6}</span>}
    </span>
  );
}

export function PlacementWidget({index, onOpenCell}: Props) {
  const [query, setQuery] = useState('');
  const [slots, setSlots] = useState('1');

  // useDeferredValue: ввод остаётся отзывчивым, тяжёлый пересчёт идёт с низким приоритетом.
  const deferredQuery = useDeferredValue(query);
  const slotsNeeded = Math.min(32, Math.max(1, parseInt(slots, 10) || 1));

  const names = useMemo(
    () => [...new Set([...index.groups.values()].map((g) => g.name))].sort((a, b) => a.localeCompare(b, 'ru')),
    [index],
  );
  const result = useMemo(
    () => suggestSlot(index, deferredQuery, {slotsNeeded, shelvesOf: placeableShelvesOf}),
    [index, deferredQuery, slotsNeeded],
  );

  return (
    <section className="an-panel">
      <header className="an-panel-head">
        <h3>Куда положить товар</h3>
      </header>

      <div className="an-place-form">
        <label className="an-field an-grow">
          <span>Наименование или штрихкод</span>
          <input
            type="text"
            list="an-names"
            value={query}
            placeholder="например, ШОС SC/APC 3м"
            onChange={(e) => setQuery(e.target.value)}
          />
          <datalist id="an-names">
            {names.map((n) => (
              <option key={n} value={n}/>
            ))}
          </datalist>
        </label>
        <label className="an-field an-narrow">
          <span>Слотов</span>
          <input type="number" min={1} max={32} value={slots} onChange={(e) => setSlots(e.target.value)}/>
        </label>
      </div>

      <p className={`an-status st-${result.status}`}>{result.message}</p>

      {result.matched && (
        <div className="an-matched">
          <strong>{result.matched.name}</strong>
          <span className="an-muted"> · {result.matched.totalQty} ед.</span>
          <div className="an-chips">
            {result.matched.locations.slice(0, 8).map((a) => (
              <button key={a} type="button" className="an-chip" onClick={() => onOpenCell(a)}>
                {a}
              </button>
            ))}
          </div>
        </div>
      )}

      {result.primary && (
        <div className="an-primary">
          <div className="an-label">Рекомендуем</div>
          <SlotChips s={result.primary} onOpenCell={onOpenCell}/>
          <div className="an-muted">{result.primary.reason}</div>
        </div>
      )}

      {result.alternatives.length > 0 && (
        <div className="an-alts">
          <div className="an-label">Запасные варианты</div>
          <ul>
            {result.alternatives.map((s) => (
              <li key={s.address}>
                <SlotChips s={s} onOpenCell={onOpenCell}/>
                <span className="an-muted">{s.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}