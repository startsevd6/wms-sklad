import { DEFAULT_LIMITS } from '../domain/address';
import { addressLimits } from '../domain/geometry';
import type { AddressLimits, IngestResult, Issue, IssueSeverity, Layout, MatchStatus } from '../domain/model';
import { makeIssue, sortIssues } from './issues';
import { matchCatalog } from './matchCatalog';
import { parseCatalog, type ParseCatalogResult } from './parseCatalog';
import { parseSklad } from './parseSklad';
import { readWorkbook, type SheetGrid, type Workbook } from './readWorkbook';

export { IngestError } from './readWorkbook';

export interface IngestOptions {
  /** Раскладка склада: если передана — проверяем, что все стеллажи из Excel в ней описаны. */
  readonly layout?: Layout;
  /** Ручные связи пользователя (nameKey → catalogId), например из IndexedDB. */
  readonly manualLinks?: Readonly<Record<string, string>>;
}

const SKLAD_SHEET = 'Sklad';
const CATALOG_SHEET = 'Номенклатура';

/** Чистая часть импорта: на входе уже «таблицы», на выходе — результат. Удобно тестировать без файлов. */
export function ingestGrids(grids: { sklad: SheetGrid | undefined; catalog: SheetGrid | undefined }, options: IngestOptions = {}, sheetsFound: readonly string[] = []): IngestResult {
  const issues: Issue[] = [];
  const limits: AddressLimits = options.layout ? addressLimits(options.layout) : DEFAULT_LIMITS;

  let stock: IngestResult['stock'] = [];
  if (grids.sklad) {
    const parsed = parseSklad(grids.sklad, { limits });
    stock = parsed.entries;
    issues.push(...parsed.issues);
  } else {
    issues.push(makeIssue('SHEET_MISSING', 'error', `В книге нет листа «${SKLAD_SHEET}»`, { sheet: SKLAD_SHEET }));
  }

  const emptyCatalog: ParseCatalogResult = { items: [], sections: [], reservedBarcodes: 0, issues: [] };
  let catalogParsed = emptyCatalog;
  if (grids.catalog) {
    catalogParsed = parseCatalog(grids.catalog);
    issues.push(...catalogParsed.issues);
  } else {
    issues.push(makeIssue('SHEET_MISSING', 'warning', `В книге нет листа «${CATALOG_SHEET}» — связать позиции с номенклатурой нельзя`, { sheet: CATALOG_SHEET }));
  }

  const links = grids.catalog ? matchCatalog(stock, catalogParsed.items, { manualLinks: options.manualLinks ?? {} }) : { links: [], issues: [] };
  issues.push(...links.issues);

  if (options.layout) {
    const known = new Set(options.layout.places.map((p) => p.number));
    for (const rack of new Set(stock.map((e) => e.location.rack))) {
      if (!known.has(rack)) {
        issues.push(makeIssue('RACK_NOT_IN_LAYOUT', 'error', `Стеллаж ${String(rack).padStart(2, '0')} есть в Excel, но не описан в layout.json`, { idSuffix: String(rack) }));
      }
    }
  }

  const sorted = sortIssues(issues);
  const linkCounts: Record<MatchStatus, number> = { exact: 0, matched: 0, suggested: 0, unmatched: 0, manual: 0 };
  for (const l of links.links) linkCounts[l.status]++;
  const issueCounts: Record<IssueSeverity, number> = { error: 0, warning: 0, info: 0 };
  for (const i of sorted) issueCounts[i.severity]++;

  return {
    stock,
    catalog: catalogParsed.items,
    sections: catalogParsed.sections,
    links: links.links,
    issues: sorted,
    stats: {
      sheetsFound,
      stockEntries: stock.length,
      racksWithStock: [...new Set(stock.map((e) => e.location.rack))].sort((a, b) => a - b),
      catalogItems: catalogParsed.items.length,
      catalogSections: catalogParsed.sections.length,
      reservedBarcodes: catalogParsed.reservedBarcodes,
      links: linkCounts,
      issues: issueCounts,
    },
  };
}

/** Полный импорт из байтов файла. Бросает IngestError только если файл нечитаем. */
export function ingestWorkbook(data: ArrayBuffer | Uint8Array, options: IngestOptions = {}): IngestResult {
  const wb: Workbook = readWorkbook(data);
  return ingestGrids({ sklad: wb.sheet(SKLAD_SHEET), catalog: wb.sheet(CATALOG_SHEET) }, options, wb.sheetNames);
}
