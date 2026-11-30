import {SHELVES, SLOTS_PER_SHELF, type WarehouseSummary} from '../../domain/analytics';

const heat = (occupied: number): string => {
  const r = occupied / SLOTS_PER_SHELF;
  if (r === 0) return 'h0';
  if (r <= 0.25) return 'h1';
  if (r <= 0.5) return 'h2';
  if (r <= 0.75) return 'h3';
  return 'h4';
};

interface Props {
  summary: WarehouseSummary;
  onOpenCell: (address: string) => void;
}

export function FillMatrix({summary, onOpenCell}: Props) {
  return (
    <section className="an-panel">
      <header className="an-panel-head">
        <h3>Заполненность: стеллаж × полка</h3>
        <span className="an-muted">в ячейке — занято слотов из {SLOTS_PER_SHELF}; клик — открыть</span>
      </header>
      <div className="an-scroll">
        <table className="an-table an-matrix">
          <thead>
          <tr>
            <th>Стеллаж</th>
            {SHELVES.map((s) => (
              <th key={s}>{s}</th>
            ))}
            <th>Занято</th>
            <th>Заполн.</th>
            <th>Ед.</th>
            <th>Наим.</th>
          </tr>
          </thead>
          <tbody>
          {summary.racks.map((r) => (
            <tr key={r.rack}>
              <th scope="row">
                {r.firstAddress ? (
                  <button type="button" className="an-link" onClick={() => onOpenCell(r.firstAddress!)}>
                    {r.rack}
                  </button>
                ) : (
                  r.rack
                )}
                {r.isWorkZone && <span className="an-tag">раб.</span>}
              </th>
              {r.shelves.map((sh) => (
                <td key={sh.shelf}>
                  {sh.firstAddress ? (
                    <button
                      type="button"
                      className={`an-heat ${heat(sh.occupied)}`}
                      title={`${r.rack}-${sh.shelf}: ${sh.occupied} слотов, ${sh.qty} ед.`}
                      onClick={() => onOpenCell(sh.firstAddress!)}
                    >
                      {sh.occupied}
                    </button>
                  ) : (
                    <span className="an-heat h0">0</span>
                  )}
                </td>
              ))}
              <td className="an-num">{r.occupied}/{r.totalSlots}</td>
              <td>
                  <span className="an-bar">
                    <span style={{width: `${Math.min(100, r.fillPercent)}%`}}/>
                  </span>
                <span className="an-num">{r.fillPercent.toFixed(1)}%</span>
              </td>
              <td className="an-num">{r.totalQty}</td>
              <td className="an-num">{r.kinds}</td>
            </tr>
          ))}
          </tbody>
          <tfoot>
          <tr>
            <th scope="row">Итого</th>
            <td colSpan={SHELVES.length}/>
            <td className="an-num">{summary.occupied}/{summary.totalSlots}</td>
            <td className="an-num">{summary.fillPercent.toFixed(1)}%</td>
            <td className="an-num">{summary.totalQty}</td>
            <td className="an-num">{summary.kinds}</td>
          </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}