import {useCallback, useEffect} from 'react';
import {AnalyticsTab} from '../features/analytics/AnalyticsTab';
import {EquipmentTab} from '../features/equipment/EquipmentTab';
import {OperationsTab} from '../features/operations/OperationsTab';
import {ImportButton} from '../features/import/ImportButton';
import {QualityReport} from '../features/import/QualityReport';
import {RackView} from '../features/rack-view/RackView';
import {SearchBar} from '../features/search/SearchBar';
import {Warehouse3D} from '../features/warehouse-3d/Warehouse3D';
import {useSyncEffective} from '../store/effective';
import {useReportCounts} from '../store/selectors';
import {useWarehouseStore} from '../store/warehouseStore';
import '../shared/styles/tokens.css';
import './app.css';

export function App() {
  const status = useWarehouseStore((s) => s.status);
  const init = useWarehouseStore((s) => s.init);
  const parsed = useWarehouseStore((s) => s.parsed);
  const tab = useWarehouseStore((s) => s.tab);
  const setTab = useWarehouseStore((s) => s.setTab);
  const selectAddress = useWarehouseStore((s) => s.selectAddress);
  const notice = useWarehouseStore((s) => s.notice);
  const dismissNotice = useWarehouseStore((s) => s.dismissNotice);
  const counts = useReportCounts();

  // Синхронизирует журнал операций из IndexedDB и кладёт актуальный снимок в warehouseStore
  const effective = useSyncEffective();

  useEffect(() => {
    void init();
  }, [init]);

  const openCell = useCallback(
    (address: string) => {
      selectAddress(address);
    },
    [selectAddress],
  );

  const sourceText = parsed
    ? `${parsed.fileName}${parsed.source === 'default' ? ' (по умолчанию)' : ''} · позиций: ${effective.positions.length}`
    : 'данные не загружены';

  return (
    <div className="app">
      <header className="app__header">
        <div className="app__brand">
          <h1 className="app__title">WMS · Адресный склад</h1>
          <span className="app__source">{sourceText}</span>
        </div>
        {parsed && <SearchBar/>}
        <ImportButton/>
      </header>

      {notice && (
        <div className={`notice notice--${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
          <span>{notice.text}</span>
          <button type="button" className="btn" onClick={dismissNotice}>
            Закрыть
          </button>
        </div>
      )}

      {status === 'loading' || status === 'idle' ? (
        <div className="screen-msg">
          <h2>Загрузка склада…</h2>
        </div>
      ) : status === 'error' && !parsed ? (
        <div className="screen-msg">
          <h2>Данные не загружены</h2>
          <p className="muted">Положите sklad.xlsx в папку public/ или выберите файл вручную.</p>
        </div>
      ) : (
        <>
          <nav className="app__tabs" aria-label="Разделы">
            <button
              type="button"
              className={`app__tab${tab === 'warehouse' ? ' is-active' : ''}`}
              onClick={() => setTab('warehouse')}
            >
              Склад
            </button>
            <button
              type="button"
              className={`app__tab${tab === 'equipment' ? ' is-active' : ''}`}
              onClick={() => setTab('equipment')}
            >
              Оборудование
            </button>
            <button
              type="button"
              className={`app__tab${tab === 'operations' ? ' is-active' : ''}`}
              onClick={() => setTab('operations')}
            >
              Операции
            </button>
            <button
              type="button"
              className={`app__tab${tab === 'analytics' ? ' is-active' : ''}`}
              onClick={() => setTab('analytics')}
            >
              Аналитика и размещение
            </button>
            <button
              type="button"
              className={`app__tab${tab === 'report' ? ' is-active' : ''}`}
              onClick={() => setTab('report')}
            >
              Отчёт качества данных
              {counts.unresolved > 0 && <span className="app__badge">{counts.unresolved}</span>}
            </button>
          </nav>
          <main className="app__main">
            <div style={{ display: tab === 'warehouse' ? 'block' : 'none' }}>
              <div style={{
                height: '420px',
                marginBottom: '16px',
                borderRadius: '8px',
                overflow: 'hidden',
                border: '1px solid var(--border, #dee2e6)'
              }}>
                <Warehouse3D active={tab === 'warehouse'}/>
              </div>
              <RackView/>
            </div>
            {tab === 'equipment' && <EquipmentTab/>}
            {tab === 'operations' && <OperationsTab/>}
            {tab === 'analytics' && <AnalyticsTab positions={effective.positions} onOpenCell={openCell}/>}
            {tab === 'report' && <QualityReport/>}
          </main>
        </>
      )}
    </div>
  );
}

export default App;
