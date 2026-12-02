import {useId, useMemo, useState, type ChangeEvent, type KeyboardEvent} from 'react';
import {QuickFilters} from '../QuickFilters';
import {listCategories} from '../../domain/analytics';
import {useEffectiveSnapshot} from '../../store/effective';
import {usePositionPredicate} from '../../store/filterStore';
import {useWarehouseStore} from '../../store/warehouseStore';
import {Placement3DBadge} from '../warehouse-3d/Placement3DBadge';
import {useSearchHits} from './useSearchHits';
import './search.css';

const MAX_VISIBLE = 50;

export function SearchBar() {
  const query = useWarehouseStore((s) => s.query);
  const setQuery = useWarehouseStore((s) => s.setQuery);
  const selectAddress = useWarehouseStore((s) => s.selectAddress);
  const parsed = useWarehouseStore((s) => s.parsed);
  const snapshot = useEffectiveSnapshot();
  const hits = useSearchHits();
  const passes = usePositionPredicate();

  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();

  const categories = useMemo(
    () => (parsed ? listCategories(snapshot.positions) : []),
    [parsed, snapshot],
  );

  const filteredHits = useMemo(() => {
    if (!parsed) return hits;
    const byAddress = new Map(snapshot.positions.map((p) => [p.address, p]));
    return hits.filter((h) => {
      const p = byAddress.get(h.address);
      return p ? passes(p) : false;
    });
  }, [hits, parsed, snapshot, passes]);

  const racksWithHits = useMemo(() => new Set(filteredHits.map((h) => h.address.slice(0, 2))).size, [filteredHits]);
  const visible = filteredHits.slice(0, MAX_VISIBLE);
  const activeIdx = Math.min(active, Math.max(visible.length - 1, 0));
  const showList = open && query.trim().length > 0;

  const pick = (address: string) => {
    selectAddress(address);
    setOpen(false);
  };

  const onChange = (e: ChangeEvent<HTMLInputElement>) => {
    setQuery(e.target.value);
    setActive(0);
    setOpen(true);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActive(Math.min(activeIdx + 1, visible.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive(Math.max(activeIdx - 1, 0));
    } else if (e.key === 'Enter') {
      const hit = visible[activeIdx];
      if (hit) {
        e.preventDefault();
        pick(hit.address);
      }
    } else if (e.key === 'Escape') {
      if (open) setOpen(false);
      else setQuery('');
    }
  };

  return (
    <div className="search">
      <div className="search__field">
        <input
          className="search__input"
          type="search"
          role="combobox"
          aria-expanded={showList}
          aria-controls={listId}
          aria-activedescendant={showList && visible[activeIdx] ? `${listId}-${activeIdx}` : undefined}
          aria-label="Поиск по складу"
          placeholder="Поиск: название, штрихкод или адрес 04-A-07"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={onChange}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
        />
        {query.trim() && (
          <span className="search__count" aria-live="polite">
          {filteredHits.length === 0
            ? 'Ничего не найдено'
            : `${filteredHits.length} поз. · стеллажей: ${racksWithHits}`}
          </span>
        )}
      </div>

      {query.trim().length > 0 && (
        <QuickFilters categories={categories} shown={filteredHits.length} total={hits.length}/>
      )}

      {showList && (
        <ul
          className="search__list"
          id={listId}
          role="listbox"
          onMouseDown={(e) => e.preventDefault()}
        >
          {visible.length === 0 && <li className="search__empty">Нет совпадений</li>}
          {visible.map((hit, i) => {
            const p = snapshot.positions.find((item) => item.address === hit.address);
            if (!p) return null;
            return (
              <li
                key={hit.address}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === activeIdx}
                className={`search__item${i === activeIdx ? ' is-active' : ''}`}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(hit.address)}
              >
                <span className="search__addr mono">{p.address}</span>
                <span className="search__name">
                  {p.name}
                  <span style={{ display: 'block', marginTop: 2 }}>
                    <Placement3DBadge address={p.address} />
                  </span>
                </span>
                <span className="search__qty mono">{p.quantity ?? '—'}</span>
              </li>
            );
          })}
          {filteredHits.length > MAX_VISIBLE && (
            <li className="search__more">Показано {MAX_VISIBLE} из {filteredHits.length}. Уточните запрос — все
              совпадения подсвечены на стеллаже.</li>
          )}
        </ul>
      )}
    </div>
  );
}
