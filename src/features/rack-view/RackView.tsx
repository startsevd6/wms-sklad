import { useMemo } from 'react';
import { SHELF_A_IS_TOP, SHELF_LETTERS, SLOTS_PER_SHELF } from '../../domain/constants';
import { physicalLayout } from '../../config/physicalLayout';
import { useSearchHits } from '../search/useSearchHits';
import { useWarehouseStore } from '../../store/warehouseStore';
import { PositionCard } from './PositionCard';
import { RackGrid } from './RackGrid';
import './rack-view.css';

const RACK_COLORS: Record<number, string> = {
  1: '#FF0000', // Красный
  2: '#FFA500', // Оранжевый
  3: '#FFFF00', // Жёлтый
  4: '#00B050', // Зелёный
  5: '#00B0F0', // Голубой
  6: '#0070C0', // Синий
  7: '#7030A0', // Фиолетовый
  8: '#C41E3A', // Тёмно-красный
  9: '#FFCC99', // Персиковый
  10: '#BA8F4C', // Охра
  11: '#7FFF00', // Салатовый
  12: '#30D5C8', // Бирюзовый
  13: '#0000FF', // Ультрамарин
  14: '#FF00FF', // Маджента
};

export function RackView() {
  const parsed = useWarehouseStore((s) => s.parsed);
  const effectivePositions = useWarehouseStore((s) => s.effectivePositions);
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
    for (const p of effectivePositions) {
      const rack = Number(p.rack);
      map.set(rack, (map.get(rack) ?? 0) + 1);
    }
    return map;
  }, [effectivePositions]);

  if (!parsed) return null;
  const spec = parsed.racks[selectedRack - 1];
  const activeColor = RACK_COLORS[spec.number] ?? '#ADB5BD';
  // Учёт знает 13 полок A–M, а физически на стеллаже может стоять меньше (или стеллажа нет в 3D вовсе).
  const physicalCount = physicalLayout.physicalShelves(spec.number).length;
  const physicalNote = physicalCount > 0 ? `в 3D-схеме ${physicalCount}` : 'вне 3D-схемы';

  return (
    <div className="rack-view">
      <section className="rack-view__main">
        <nav className="rack-tabs" aria-label="Стеллажи">
          {parsed.racks.map((r) => {
            const hitCount = hitsByRack.get(r.number) ?? 0;
            const filled = positionsByRack.get(r.number) ?? 0;
            const in3d = physicalLayout.hasRack(r.number);
            const isActive = r.number === selectedRack;
            const rackColor = RACK_COLORS[r.number] ?? '#ADB5BD';
            const cls = [
              'rack-tab',
              isActive ? 'is-active' : '',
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
                style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                aria-current={isActive ? 'true' : undefined}
                title={`Стеллаж ${r.number}: позиций ${filled}${hitCount ? `, найдено ${hitCount}` : ''}${in3d ? '' : ' · отсутствует на 3D-схеме помещения'}`}
                onClick={() => selectRack(r.number)}
              >
              <span
                  aria-hidden="true"
                  style={{
                    width: 8,
                    height: 8,
                    flexShrink: 0,
                    background: rackColor,
                    border: `1px solid ${isActive ? 'rgba(255,255,255,0.75)' : 'rgba(0,0,0,0.25)'}`,
                  }}
              />
                <span className="mono">{String(r.number).padStart(2, '0')}</span>
                {!in3d && <span aria-label="вне 3D-схемы" style={{ fontSize: 10, opacity: 0.7 }}>2D</span>}
                {hitCount > 0 && <span className="rack-tab__badge">{hitCount}</span>}
              </button>
            );
          })}
        </nav>

        <header className="rack-view__head">
          <h2
              className="rack-view__title"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}
          >
          <span
              aria-hidden="true"
              style={{
                width: 12,
                height: 12,
                flexShrink: 0,
                background: activeColor,
                border: '1px solid rgba(0,0,0,0.25)',
              }}
          />
            Стеллаж {String(spec.number).padStart(2, '0')}
          </h2>
          <span className="muted">
            {spec.model ? `${spec.model} · ` : ''}
            {spec.depthMm}×{spec.widthMm} мм
            {spec.described ? '' : ' (по умолчанию)'} · {SHELF_LETTERS.length} полок × {SLOTS_PER_SHELF} позиций в учёте ({physicalNote}) ·{' '}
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
