import {RACKS, type LinkFilter} from '../domain/analytics';
import {useFilterStore, useFiltersActive} from '../store/filterStore';
import '../styles/analytics.css';

const LINK_OPTIONS: { value: LinkFilter; label: string }[] = [
  {value: 'all', label: 'Все'},
  {value: 'linked', label: 'Связаны'},
  {value: 'unlinked', label: 'Без связки'},
];

interface Props {
  categories: string[];
  shown?: number;
  total?: number;
}

export function QuickFilters({categories, shown, total}: Props) {
  const rack = useFilterStore((s) => s.filters.rack);
  const link = useFilterStore((s) => s.filters.link);
  const category = useFilterStore((s) => s.filters.category);
  const setRack = useFilterStore((s) => s.setRack);
  const setLink = useFilterStore((s) => s.setLink);
  const setCategory = useFilterStore((s) => s.setCategory);
  const reset = useFilterStore((s) => s.reset);
  const active = useFiltersActive();

  return (
    <div className="an-filters" role="group" aria-label="Быстрые фильтры">
      <label className="an-field">
        <span>Стеллаж</span>
        <select value={rack ?? ''} onChange={(e) => setRack(e.target.value || null)}>
          <option value="">Все</option>
          {RACKS.map((r) => (
            <option key={r} value={r}>{r}</option>
          ))}
        </select>
      </label>

      <div className="an-field">
        <span>Номенклатура</span>
        <div className="an-seg">
          {LINK_OPTIONS.map((o) => (
            <button
              key={o.value}
              type="button"
              aria-pressed={link === o.value}
              onClick={() => setLink(o.value)}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>

      {categories.length > 0 && (
        <label className="an-field">
          <span>Категория</span>
          <select value={category ?? ''} onChange={(e) => setCategory(e.target.value || null)}>
            <option value="">Все</option>
            {categories.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </label>
      )}

      {active && (
        <button type="button" className="an-btn" onClick={reset}>Сбросить</button>
      )}
      {shown !== undefined && total !== undefined && (
        <span className="an-count">Показано {shown} из {total}</span>
      )}
    </div>
  );
}