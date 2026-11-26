import { z } from 'zod';
import { SHELF_LETTERS } from '../domain/model';
import type {
  CatalogItem,
  CatalogSection,
  IngestResult,
  IngestStats,
  Issue,
  MatchCandidate,
  NameLink,
  Quantity,
  SourceRef,
  StockEntry,
} from '../domain/model';

/**
 * Контракт результата импорта в виде zod-схем.
 *
 * Типы живут в `domain/model.ts` (чистый TS), а схемы — здесь. Конструкция `satisfies z.ZodType<T>` заставляет
 * компилятор сверять схему с типом: если поле добавили в одном месте и забыли в другом — получите ошибку сборки.
 *
 * Где используем: (1) в тестах — проверяем, что парсер выдаёт данные строго по контракту; (2) позже — при чтении
 * сохранённых данных и ручных связей из IndexedDB (данные из хранилища — это «внешний мир», им нельзя верить на слово).
 */

const SourceRefSchema = z.object({ sheet: z.string(), cell: z.string(), row: z.number().int().min(1) }) satisfies z.ZodType<SourceRef>;

export const QuantitySchema = z.object({
  min: z.number(),
  max: z.number(),
  unit: z.string().min(1),
  raw: z.string(),
}) satisfies z.ZodType<Quantity>;

export const StockEntrySchema = z.object({
  id: z.string().regex(/^stock:\d{2}-[A-M]-\d{2}$/),
  address: z.string().regex(/^\d{2}-[A-M]-\d{2}$/),
  location: z.object({
    rack: z.number().int().min(1),
    shelf: z.enum(SHELF_LETTERS),
    position: z.number().int().min(1),
  }),
  container: z.string().nullable(),
  rawName: z.string().min(1),
  name: z.string().min(1),
  quantity: QuantitySchema.nullable(),
  source: SourceRefSchema,
}) satisfies z.ZodType<StockEntry>;

export const CatalogItemSchema = z.object({
  id: z.string(),
  barcode: z.string().nullable(),
  name: z.string().min(1),
  section: z.string().nullable(),
  packSize: z.number().nullable(),
  price: z.number().nullable(),
  unitPrice: z.number().nullable(),
  source: SourceRefSchema,
}) satisfies z.ZodType<CatalogItem>;

export const CatalogSectionSchema = z.object({
  id: z.string(),
  name: z.string(),
  barcode: z.string().nullable(),
  row: z.number().int(),
}) satisfies z.ZodType<CatalogSection>;

const MatchCandidateSchema = z.object({
  catalogId: z.string(),
  score: z.number().min(0).max(1),
  reasons: z.array(z.string()),
}) satisfies z.ZodType<MatchCandidate>;

export const NameLinkSchema = z.object({
  nameKey: z.string(),
  displayName: z.string(),
  entryIds: z.array(z.string()).min(1),
  catalogId: z.string().nullable(),
  status: z.enum(['exact', 'matched', 'suggested', 'unmatched', 'manual']),
  score: z.number().min(0).max(1),
  candidates: z.array(MatchCandidateSchema),
}) satisfies z.ZodType<NameLink>;

export const IssueSchema = z.object({
  id: z.string(),
  severity: z.enum(['error', 'warning', 'info']),
  code: z.enum([
    'SHEET_MISSING',
    'HEADER_NOT_FOUND',
    'RACK_HEADER_INVALID',
    'RACK_HEADER_DUPLICATE',
    'RACK_NOT_IN_LAYOUT',
    'SHELF_INVALID',
    'POSITION_INVALID',
    'POSITION_INFERRED',
    'POSITION_MISMATCH',
    'ADDRESS_DUPLICATE',
    'ROW_INCOMPLETE',
    'QTY_UNPARSEABLE',
    'QTY_NO_UNIT',
    'QTY_RANGE',
    'QTY_NONPOSITIVE',
    'NAME_NORMALIZED',
    'DUPLICATE_SERIES',
    'CATALOG_ROW_NO_NAME',
    'CATALOG_BARCODE_INVALID',
    'CATALOG_BARCODE_DUPLICATE',
    'MATCH_SUGGESTED',
    'MATCH_AMBIGUOUS',
    'MATCH_NONE',
    'MANUAL_LINK_STALE',
    'LAYOUT_OVERLAP',
    'LAYOUT_OUT_OF_BOUNDS',
  ]),
  message: z.string().min(1),
  sheet: z.string().optional(),
  cell: z.string().optional(),
  address: z.string().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
}) satisfies z.ZodType<Issue>;

const StatusCountsSchema = z.object({
  exact: z.number().int(),
  matched: z.number().int(),
  suggested: z.number().int(),
  unmatched: z.number().int(),
  manual: z.number().int(),
});

const SeverityCountsSchema = z.object({ error: z.number().int(), warning: z.number().int(), info: z.number().int() });

export const IngestStatsSchema = z.object({
  sheetsFound: z.array(z.string()),
  stockEntries: z.number().int(),
  racksWithStock: z.array(z.number().int()),
  catalogItems: z.number().int(),
  catalogSections: z.number().int(),
  reservedBarcodes: z.number().int(),
  links: StatusCountsSchema,
  issues: SeverityCountsSchema,
}) satisfies z.ZodType<IngestStats>;

export const IngestResultSchema = z
  .object({
    stock: z.array(StockEntrySchema),
    catalog: z.array(CatalogItemSchema),
    sections: z.array(CatalogSectionSchema),
    links: z.array(NameLinkSchema),
    issues: z.array(IssueSchema),
    stats: IngestStatsSchema,
  })
  .superRefine((result, ctx) => {
    // Межполевые инварианты, которые не выразить типами.
    const entryIds = new Set(result.stock.map((e) => e.id));
    if (entryIds.size !== result.stock.length) {
      ctx.addIssue({ code: 'custom', message: 'Адреса в stock должны быть уникальными' });
    }
    const catalogIds = new Set(result.catalog.map((c) => c.id));
    if (catalogIds.size !== result.catalog.length) {
      ctx.addIssue({ code: 'custom', message: 'id в catalog должны быть уникальными' });
    }
    for (const link of result.links) {
      if (link.catalogId !== null && !catalogIds.has(link.catalogId)) {
        ctx.addIssue({ code: 'custom', message: `Связь «${link.displayName}» ссылается на несуществующую позицию ${link.catalogId}` });
      }
      for (const id of link.entryIds) {
        if (!entryIds.has(id)) ctx.addIssue({ code: 'custom', message: `Связь «${link.displayName}» ссылается на несуществующую ячейку ${id}` });
      }
    }
  }) satisfies z.ZodType<IngestResult>;
