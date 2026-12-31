import type { ShelfLetter } from './constants';
import type { WarehouseEvent } from './events';
import type { EquipmentDevice } from './equipment';

/** Откуда в Excel взята позиция (для карточки «источник в Excel»). */
export interface CellSource {
  sheet: string;
  /** Ячейка с наименованием, например D4 */
  nameCell: string;
  /** Ячейка с количеством, например E4 */
  qtyCell: string | null;
  /** Ячейка с номером позиции («№») */
  slotCell: string;
  /** Ячейка «Коробка» (иногда там написано «Мешок») */
  boxCell: string | null;
}

/** Одна ячейка хранения: стеллаж + полка + № позиции. У каждой — свой остаток. */
export interface Position {
  /** Адрес вида 04-A-07 — он же уникальный id */
  address: string;
  rack: number;
  shelf: ShelfLetter;
  /** 1..32, слева направо вдоль полки */
  slot: number;
  boxLabel: string | null;
  /** Наименование с нормализованными пробелами и переносами */
  name: string;
  /** Нормализованный ключ имени (нижний регистр, ё→е) — по нему живут ItemLink */
  nameKey: string;
  qtyRaw: string | null;
  qtyMin: number | null;
  qtyMax: number | null;
  unit: string | null;
  src: CellSource;
}

/** Строка листа «Номенклатура». */
export interface CatalogItem {
  /** Штрихкод; при дубликатах получает суффикс #строка */
  id: string;
  barcode: string;
  name: string;
  nameKey: string;
  category: string | null;
  /** Ячейка с наименованием, например A5 */
  cell: string;
}

export interface RackSpec {
  number: number;
  model: string | null;
  depthMm: number;
  widthMm: number;
  heightCm: number;
  /** false — размеров нет на листе «Описание склада», приняты значения по умолчанию */
  described: boolean;
}

export interface MatchCandidate {
  catalogId: string;
  score: number;
}

export type BaseMatchStatus = 'auto' | 'suggested' | 'none';

/** Результат нечёткого сопоставления (до учёта ручных связок). */
export interface BaseMatch {
  status: BaseMatchStatus;
  candidates: MatchCandidate[];
}

export type MatchStatus = 'confirmed' | 'auto' | 'suggested' | 'none';

/** Итоговая связка с учётом ItemLink. */
export interface ResolvedMatch {
  status: MatchStatus;
  /** Заполнен для confirmed и auto */
  catalogId: string | null;
  /** Лучший кандидат для suggested */
  suggestedId: string | null;
  score: number;
}

/** Подтверждённая вручную связка «наименование на складе → строка номенклатуры». */
export interface ItemLink {
  nameKey: string;
  catalogId: string;
  confirmedAt: number;
}

export type Severity = 'error' | 'warning' | 'info';

export type IssueKind =
  | 'no_match'
  | 'weak_match'
  | 'auto_match'
  | 'qty_unparsed'
  | 'qty_missing'
  | 'qty_range'
  | 'qty_without_name'
  | 'slot_missing'
  | 'slot_out_of_range'
  | 'duplicate_address'
  | 'unknown_shelf'
  | 'rack_out_of_range'
  | 'duplicate_series'
  | 'multiline_name'
  | 'duplicate_barcode'
  | 'rack_dims_missing';

export interface Issue {
  id: string;
  kind: IssueKind;
  severity: Severity;
  /** Короткий заголовок: наименование или адрес */
  subject: string;
  message: string;
  /** Если задан — проблему можно закрыть ручной связкой */
  nameKey: string | null;
  addresses: string[];
  /** Ячейки Excel, например ['D4', 'D5'] */
  cells: string[];
}

export interface ParsedWorkbook {
  /** Исходная книга, используемая как шаблон для экспорта. */
  sourceBuffer: ArrayBuffer;
  /** История, уже учтённая в остатках экспортированной книги. */
  embeddedEvents: WarehouseEvent[];
  hasEmbeddedHistory: boolean;
  /** Реестр оборудования из скрытого листа WMS_EQUIPMENT (формат WMS_EQUIPMENT_V1). */
  embeddedEquipment: EquipmentDevice[];
  hasEmbeddedEquipment: boolean;
  /** Отпечаток книги, к которой привязан встроенный реестр оборудования. */
  embeddedEquipmentFingerprint: string | null;
  /** Отпечаток исходной книги, к которой привязан журнал. */
  fingerprint: string;
  fileName: string;
  source: 'default' | 'upload';
  importedAt: number;
  /** Всегда 14 элементов, индекс = номер − 1 */
  racks: RackSpec[];
  /** Отсортированы: стеллаж → полка → № */
  positions: Position[];
  byAddress: Record<string, Position>;
  addressesByNameKey: Record<string, string[]>;
  catalog: CatalogItem[];
  catalogById: Record<string, CatalogItem>;
  baseMatches: Record<string, BaseMatch>;
  issues: Issue[];
  stats: {
    positions: number;
    uniqueNames: number;
    catalogItems: number;
    occupiedRacks: number;
  };
}
