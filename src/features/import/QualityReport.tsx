import { useMemo, useState } from 'react';
import type { IssueKind, Severity } from '../../domain/types';
import { formatInt } from '../../shared/lib/format';
import { normalizeText } from '../../shared/lib/normalize';
import { useReportCounts } from '../../store/selectors';
import { useWarehouseStore } from '../../store/warehouseStore';
import { KIND_LABEL, SEVERITY_LABEL } from './issueMeta';
import { LinkAction } from './LinkAction';
import './import.css';

const MAX_ADDRESSES = 6;

export function QualityReport() {
  const parsed = useWarehouseStore((s) => s.parsed);
  const matchByNameKey = useWarehouseStore((s) => s.matchByNameKey);
  const staleLinkKeys = useWarehouseStore((s) => s.staleLinkKeys);
  const reportFocus = useWarehouseStore((s) => s.reportFocus);
  const setReportFocus = useWarehouseStore((s) => s.setReportFocus);
  const pruneStaleLinks = useWarehouseStore((s) => s.pruneStaleLinks);
  const selectAddress = useWarehouseStore((s) => s.selectAddress);
  const counts = useReportCounts();

  const [severity, setSeverity] = useState<Severity | 'all'>('all');
  const [kind, setKind] = useState<IssueKind | 'all'>('all');
  const [text, setText] = useState('');
  const [hideResolved, setHideResolved] = useState(false);

  const kindCounts = useMemo(() => {
    const map = new Map<IssueKind, number>();
    for (const i of parsed?.issues ?? []) map.set(i.kind, (map.get(i.kind) ?? 0) + 1);
    return [...map.entries()].sort((a, b) => KIND_LABEL[a[0]].localeCompare(KIND_LABEL[b[0]], 'ru'));
  }, [parsed]);

  const visible = useMemo(() => {
    if (!parsed) return [];
    const nq = normalizeText(text);
    return parsed.issues.filter((i) => {
      if (reportFocus && i.nameKey !== reportFocus) return false;
      if (severity !== 'all' && i.severity !== severity) return false;
      if (kind !== 'all' && i.kind !== kind) return false;
      if (hideResolved && i.nameKey && matchByNameKey[i.nameKey]?.status === 'confirmed') return false;
      if (nq) {
        const hay = normalizeText(`${i.subject} ${i.message} ${i.addresses.join(' ')} ${i.cells.join(' ')}`);
        if (!hay.includes(nq)) return false;
      }
      return true;
    });
  }, [parsed, reportFocus, severity, kind, text, hideResolved, matchByNameKey]);

  if (!parsed) return null;
  const { stats } = parsed;

  return (
    <div className="report">
      <section className="summary" aria-label="Сводка">
        <Stat label="Позиций на складе" value={formatInt(stats.positions)} />
        <Stat label="Уникальных наименований" value={formatInt(stats.uniqueNames)} />
        <Stat label="Строк номенклатуры" value={formatInt(stats.catalogItems)} />
        <Stat label="Требуют связки" value={formatInt(counts.unresolved)} tone={counts.unresolved ? 'warn' : 'ok'} />
        <Stat label="Ошибки" value={formatInt(counts.errors)} tone={counts.errors ? 'err' : 'ok'} />
        <Stat label="Предупреждения" value={formatInt(counts.warnings)} tone={counts.warnings ? 'warn' : 'ok'} />
      </section>

      {staleLinkKeys.length > 0 && (
        <div className="banner banner--warn">
          Устаревших связок: {staleLinkKeys.length} — строки номенклатуры, на которые они ссылались, исчезли из файла.
          <button type="button" className="btn" onClick={pruneStaleLinks}>
            Удалить устаревшие
          </button>
        </div>
      )}

      <section className="filters" aria-label="Фильтры">
        <label className="field">
          <span>Серьёзность</span>
          <select className="input" value={severity} onChange={(e) => setSeverity(e.target.value as Severity | 'all')}>
            <option value="all">Все</option>
            {(Object.keys(SEVERITY_LABEL) as Severity[]).map((s) => (
              <option key={s} value={s}>
                {SEVERITY_LABEL[s]}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Тип</span>
          <select className="input" value={kind} onChange={(e) => setKind(e.target.value as IssueKind | 'all')}>
            <option value="all">Все типы</option>
            {kindCounts.map(([k, n]) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]} ({n})
              </option>
            ))}
          </select>
        </label>
        <label className="field field--grow">
          <span>Текст</span>
          <input
            className="input"
            type="search"
            placeholder="Наименование, адрес, ячейка Excel…"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <label className="check">
          <input type="checkbox" checked={hideResolved} onChange={(e) => setHideResolved(e.target.checked)} />
          Скрыть подтверждённые
        </label>
        {reportFocus && (
          <button type="button" className="btn" onClick={() => setReportFocus(null)}>
            Сбросить фильтр по позиции ✕
          </button>
        )}
      </section>

      <div className="muted report__count">
        Показано {visible.length} из {parsed.issues.length}
      </div>

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Уровень</th>
              <th>Тип</th>
              <th>Описание</th>
              <th>Адреса</th>
              <th>Excel</th>
              <th>Действие</th>
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 && (
              <tr>
                <td colSpan={6} className="muted table__empty">
                  Нет проблем по выбранным фильтрам.
                </td>
              </tr>
            )}
            {visible.map((issue) => {
              const resolved = issue.nameKey !== null && matchByNameKey[issue.nameKey]?.status === 'confirmed';
              return (
                <tr key={issue.id} className={resolved ? 'is-resolved' : undefined}>
                  <td>
                    <span className={`sev sev--${issue.severity}`}>{SEVERITY_LABEL[issue.severity]}</span>
                  </td>
                  <td>{KIND_LABEL[issue.kind]}</td>
                  <td>
                    <div className="issue__subject">{issue.subject}</div>
                    <div className="muted">{issue.message}</div>
                  </td>
                  <td>
                    <div className="chips">
                      {issue.addresses.slice(0, MAX_ADDRESSES).map((a) => (
                        <button key={a} type="button" className="chip mono" onClick={() => selectAddress(a)}>
                          {a}
                        </button>
                      ))}
                      {issue.addresses.length > MAX_ADDRESSES && (
                        <span className="muted">+{issue.addresses.length - MAX_ADDRESSES}</span>
                      )}
                    </div>
                  </td>
                  <td className="mono">
                    {issue.cells.slice(0, 4).join(', ')}
                    {issue.cells.length > 4 ? '…' : ''}
                  </td>
                  <td>{issue.nameKey ? <LinkAction issue={issue} /> : null}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'ok' | 'warn' | 'err' }) {
  return (
    <div className={`stat${tone ? ` stat--${tone}` : ''}`}>
      <div className="stat__value">{value}</div>
      <div className="stat__label">{label}</div>
    </div>
  );
}
