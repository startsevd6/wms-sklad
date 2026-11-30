import {useMemo, useState} from 'react';
import type {FragmentationIssue, Severity} from '../../domain/analytics';

const SEV_LABEL: Record<Severity, string> = {high: 'Стеллажи', medium: 'Полки', low: 'Разрыв'};
const PAGE = 30;
const CHIPS = 8;

interface Props {
  issues: FragmentationIssue[];
  onOpenCell: (address: string) => void;
}

export function FragmentationList({issues, onOpenCell}: Props) {
  const [sev, setSev] = useState<'all' | Severity>('all');
  const [limit, setLimit] = useState(PAGE);

  const counts = useMemo(() => {
    const c = {all: issues.length, high: 0, medium: 0, low: 0};
    for (const i of issues) c[i.severity]++;
    return c;
  }, [issues]);

  const visible = useMemo(
    () => (sev === 'all' ? issues : issues.filter((i) => i.severity === sev)),
    [issues, sev],
  );

  return (
    <section className="an-panel">
      <header className="an-panel-head">
        <h3>Нарушения фрагментации</h3>
        <div className="an-seg">
          {(['all', 'high', 'medium', 'low'] as const).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={sev === k}
              onClick={() => {
                setSev(k);
                setLimit(PAGE);
              }}
            >
              {k === 'all' ? 'Все' : SEV_LABEL[k]} · {counts[k]}
            </button>
          ))}
        </div>
      </header>

      {visible.length === 0 ? (
        <p className="an-empty">Нарушений не найдено.</p>
      ) : (
        <ul className="an-issues">
          {visible.slice(0, limit).map((i) => (
            <li key={i.key} className={`an-issue sev-${i.severity}`}>
              <div className="an-issue-top">
                <strong>{i.name}</strong>
                <span className="an-muted">{i.totalQty} ед. · блоков: {i.clusters}</span>
              </div>
              <div className="an-muted">{i.reason}</div>
              <div className="an-chips">
                {i.locations.slice(0, CHIPS).map((a) => (
                  <button key={a} type="button" className="an-chip" onClick={() => onOpenCell(a)}>
                    {a}
                  </button>
                ))}
                {i.locations.length > CHIPS && (
                  <span className="an-muted">+{i.locations.length - CHIPS}</span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {visible.length > limit && (
        <button type="button" className="an-btn an-more" onClick={() => setLimit((l) => l + PAGE)}>
          Показать ещё ({visible.length - limit})
        </button>
      )}
    </section>
  );
}