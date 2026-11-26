import { useMemo } from 'react';
import { useWarehouseStore } from './warehouseStore';

export interface ReportCounts {
  errors: number;
  warnings: number;
  infos: number;
  /** наименования без подтверждённой связки, требующие решения (no_match + weak_match) */
  unresolved: number;
}

/**
 * Селектор в Zustand должен возвращать стабильное значение: новый объект на каждый вызов
 * приводит к лишним рендерам (в Zustand 5 — к бесконечному циклу). Поэтому берём из стора
 * два «сырых» значения, а считаем в useMemo.
 */
export function useReportCounts(): ReportCounts {
  const parsed = useWarehouseStore((s) => s.parsed);
  const matchByNameKey = useWarehouseStore((s) => s.matchByNameKey);

  return useMemo(() => {
    const counts: ReportCounts = { errors: 0, warnings: 0, infos: 0, unresolved: 0 };
    if (!parsed) return counts;
    for (const issue of parsed.issues) {
      const resolved = issue.nameKey !== null && matchByNameKey[issue.nameKey]?.status === 'confirmed';
      if (resolved) continue;
      if (issue.severity === 'error') counts.errors++;
      else if (issue.severity === 'warning') counts.warnings++;
      else counts.infos++;
      if (issue.kind === 'no_match' || issue.kind === 'weak_match') counts.unresolved++;
    }
    return counts;
  }, [parsed, matchByNameKey]);
}
