import { useMemo } from 'react';
import { SHELF_A_IS_TOP, SHELF_LETTERS, SLOTS_PER_SHELF } from '../../domain/constants';
import { useSearchHits } from '../search/useSearchHits';
import { useWarehouseStore } from '../../store/warehouseStore';
import { PositionCard } from './PositionCard';
import { RackGrid } from './RackGrid';
import './rack-view.css';

export function RackView() {
  const parsed = useWarehouseStore((s) => s.parsed);
  const selectedRack = useWarehouseStore((s) => s.selectedRack);
  const selectRack = useWarehouseStore((s) => s.selectRack);
  const hits = useSearchHits();

  // Сколько найденных ячеек в каждом стеллаже — бейдж на вкладке подсказывает, куда идти
  const hitsByRack = useMemo(() => {
    const map = new Map<number, number>();
    for (const h of hits) {
      const rack = Number(h.address.slice(0, 2));
      map.set(rack, (map.get(rack) ?? 0) + 1);
    }
    return map;
  }, [hits]);

  const positionsByRack = useMemo(() => {
    const map = new Map<number, number>();
    if (parsed) for (const p of parsed.positions) map.set(p.rack, (map.get(p.rack) ?? 0) + 1);
    return map;
  }, [parsed]);

  if (!parsed) return null;
  const spec = parsed.racks[selectedRack - 1];

  return (
    <div className="rack-view">
      <section className="rack-view__main">
        <nav className="rack-tabs" aria-label="Стеллажи">
          {parsed.racks.map((r) => {
            const hitCount = hitsByRack.get(r.number) ?? 0;
            const filled = positionsByRack.get(r.number) ?? 0;
            const cls = [
              'rack-tab',
              r.number === selectedRack ? 'is-active' : '',
              filled === 0 ? 'is-empty' : '',
              hitCount > 0 ? 'has-hits' : '',
            ]
              .filter(Boolean)
              .join(' ');
            return (
              <button
                key={r.number}
                type="button"
                className={cls}
                aria-current={r.number === selectedRack ? 'true' : undefined}
                title={`Стеллаж ${r.number}: позиций ${filled}${hitCount ? `, найдено ${hitCount}` : ''}`}
                onClick={() => selectRack(r.number)}
              >
                <span className="mono">{String(r.number).padStart(2, '0')}</span>
                {hitCount > 0 && <span className="rack-tab__badge">{hitCount}</span>}
              </button>
            );
          })}
        </nav>

        <header className="rack-view__head">
          <h2 className="rack-view__title">Стеллаж {String(spec.number).padStart(2, '0')}</h2>
          <span className="muted">
            {spec.model ? `${spec.model} · ` : ''}
            {spec.depthMm}×{spec.widthMm} мм
            {spec.described ? '' : ' (по умолчанию)'} · {SHELF_LETTERS.length} полок × {SLOTS_PER_SHELF} позиций ·{' '}
            вид спереди, полка {SHELF_A_IS_TOP ? 'A — верхняя' : 'A — нижняя'}
          </span>
        </header>

        <RackGrid rack={selectedRack} />

        <ul className="legend" aria-label="Обозначения">
          <li>
            <i className="swatch swatch--empty" /> пусто
          </li>
          <li>
            <i className="swatch swatch--filled" /> занято
          </li>
          <li>
            <i className="swatch swatch--unlinked" /> нет связи с номенклатурой
          </li>
          <li>
            <i className="swatch swatch--hit" /> найдено поиском
          </li>
          <li>
            <i className="swatch swatch--selected" /> выбрано
          </li>
        </ul>
      </section>

      <PositionCard />
    </div>
  );
}
