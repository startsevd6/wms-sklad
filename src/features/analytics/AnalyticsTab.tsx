import {useMemo} from 'react';
import {
  buildIndex,
  findFragmentation,
  summarizeWarehouse,
  type PositionLike,
} from '../../domain/analytics';
import {computeOperationalKpis} from '../../domain/reports';
import {useEffectiveSnapshot} from '../../store/effective';
import {useOperationsStore} from '../../store/operationsStore';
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

  // Показатели для руководителя (ТЗ 5.4) считаются из журнала операций и текущего снимка склада
  const snapshot = useEffectiveSnapshot();
  const events = useOperationsStore((s) => s.events);
  const kpis = useMemo(() => computeOperationalKpis(events, snapshot.positions), [events, snapshot]);
  const ops7 = Object.values(kpis.last7Days).reduce((a, b) => a + b, 0);
  const pct = (v: number | null) => (v === null ? '—' : `${v.toFixed(1)}%`);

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

      <div className="an-kpis">
        <Kpi
          label="Точность учёта (по инвентаризации)"
          value={pct(kpis.inventoryAccuracy)}
          warn={kpis.inventoryAccuracy !== null && kpis.inventoryAccuracy < 90}
        />
        <Kpi
          label="Позиций проверено"
          value={`${kpis.checkedPositions} из ${snapshot.positions.length} (${pct(kpis.checkedShare)})`}
        />
        <Kpi label="Без количества в учёте" value={kpis.unknownQtyPositions} warn={kpis.unknownQtyPositions > 0}/>
        <Kpi label="Операций за 7 дней" value={ops7}/>
        <Kpi label="Выдано за 30 дней, ед." value={kpis.issuedUnits30Days}/>
        <Kpi
          label="Время на строку отбора"
          value={kpis.avgPickSecondsPerLine === null ? '—' : `${kpis.avgPickSecondsPerLine} с`}
        />
      </div>

      <FillMatrix summary={summary} onOpenCell={onOpenCell}/>

      <div className="an-cols">
        <FragmentationList issues={issues} onOpenCell={onOpenCell}/>
        <PlacementWidget index={index} onOpenCell={onOpenCell}/>
      </div>
    </div>
  );
}