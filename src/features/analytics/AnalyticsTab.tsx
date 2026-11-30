import {useMemo} from 'react';
import {
  buildIndex,
  findFragmentation,
  summarizeWarehouse,
  type PositionLike,
} from '../../domain/analytics';
import {FillMatrix} from './FillMatrix';
import {FragmentationList} from './FragmentationList';
import {PlacementWidget} from './PlacementWidget';
import '../../styles/analytics.css';

interface Props {
  positions: PositionLike[];
  onOpenCell: (address: string) => void;
}

function Kpi({label, value, warn}: { label: string; value: string | number; warn?: boolean }) {
  return (
    <div className={`an-kpi${warn ? ' warn' : ''}`}>
      <div className="an-label">{label}</div>
      <div className="an-kpi-value">{value}</div>
    </div>
  );
}

export function AnalyticsTab({positions, onOpenCell}: Props) {
  // Цепочка производных данных: каждый useMemo зависит только от предыдущего звена.
  const index = useMemo(() => buildIndex(positions), [positions]);
  const summary = useMemo(() => summarizeWarehouse(index), [index]);
  const issues = useMemo(() => findFragmentation(index), [index]);

  return (
    <div className="an">
      <div className="an-kpis">
        <Kpi label="Слотов всего" value={summary.totalSlots}/>
        <Kpi label="Занято" value={`${summary.occupied} (${summary.fillPercent.toFixed(1)}%)`}/>
        <Kpi label="Единиц на складе" value={summary.totalQty}/>
        <Kpi label="Наименований" value={summary.kinds}/>
        <Kpi label="Нарушений фрагментации" value={issues.length} warn={issues.length > 0}/>
        {index.unplacedCount > 0 && (
          <Kpi label="Без валидного адреса" value={index.unplacedCount} warn/>
        )}
      </div>

      <FillMatrix summary={summary} onOpenCell={onOpenCell}/>

      <div className="an-cols">
        <FragmentationList issues={issues} onOpenCell={onOpenCell}/>
        <PlacementWidget index={index} onOpenCell={onOpenCell}/>
      </div>
    </div>
  );
}