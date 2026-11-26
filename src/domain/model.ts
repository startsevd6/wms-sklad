/**
 * Доменная модель адресного склада.
 *
 * Правила слоя `domain`:
 *  - никаких импортов из React / Three.js / xlsx / zod — только чистый TypeScript;
 *  - все длины в САНТИМЕТРАХ (локальная система координат склада, см. layout.json);
 *  - объекты неизменяемы по смыслу (readonly там, где это важно) — это упрощает Zustand и React.
 */

// ───────────────────────── Общие примитивы ─────────────────────────

/** Результат операции, которая может «штатно» не получиться (без throw). */
export type Result<T, E = string> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const err = <E>(error: E): Result<never, E> => ({ ok: false, error });

// ───────────────────────── Адресация ─────────────────────────

/** Полки нумеруются СВЕРХУ ВНИЗ латинскими буквами (Help, п. 9): A — верхняя, M — нижняя. */
export const SHELF_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M'] as const;
export type ShelfLetter = (typeof SHELF_LETTERS)[number];

/** Разобранный адрес ячейки: стеллаж 1–14, полка A–M, позиция 1–32. */
export interface Address {
  readonly rack: number;
  readonly shelf: ShelfLetter;
  readonly position: number;
}

/** Каноническая строка адреса, например `04-A-07`. */
export type AddressString = string;

export interface AddressLimits {
  readonly racks: number;
  readonly shelves: number;
  readonly positions: number;
}

// ───────────────────────── Геометрия (локальная СК, см) ─────────────────────────
//
// Вид сверху (план): ось X — вдоль длинной стороны, ось Y — поперёк, Z — вверх.
//
//   y=250 ┌──────────────────────────────────────────────┐  ← левая стена (если стоять лицом в зал у входа)
//         │ 01 02 03 04 ... 09 10 11        ...      12  │
//     125 ├ вход ········ осевая линия прохода ·······   │
//         │                                  14  13      │
//     y=0 └──────────────────────────────────────────────┘  ← правая стена
//        x=0 (входная стена)                         x=4500 (дальняя стена)
//
// Нумерация мест — от входной двери налево и далее ПО ЧАСОВОЙ СТРЕЛКЕ (Help, п. 9).

export interface Point2 {
  readonly x: number;
  readonly y: number;
}

export interface Point3 extends Point2 {
  readonly z: number;
}

/** Прямоугольник в плане: (x, y) — минимальный угол, w — размер по X, h — размер по Y. */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface Box3 {
  readonly min: Point3;
  readonly max: Point3;
}

/** Куда «смотрит» лицевая грань стеллажа (нормаль, направленная в проход). */
export type Facing = '+x' | '-x' | '+y' | '-y';

export type PlaceKind = 'rack' | 'zone';

/** `measured` — размер/позиция взяты из файла или замера; `assumed` — допущение, требует проверки рулеткой. */
export type GeometrySource = 'measured' | 'assumed';

export interface Place {
  /** Номер места хранения 1–14 (в адресе — двузначный: 01…14). */
  readonly number: number;
  readonly kind: PlaceKind;
  readonly title: string;
  readonly model?: string;
  /** Ширина лицевой грани, см (у Металл-Пакс — 100). */
  readonly widthCm: number;
  /** Глубина, см (у Металл-Пакс — 60, у №4 и №9 — 50). */
  readonly depthCm: number;
  /** Высота стеллажа, см; если не задана — `defaults.rackHeightCm`. */
  readonly heightCm?: number;
  readonly facing: Facing;
  /** Минимальный угол прямоугольника основания в плане. */
  readonly origin: Point2;
  readonly wall: 'left' | 'far' | 'right';
  readonly geometry: GeometrySource;
  readonly note?: string;
}

export interface Obstacle {
  readonly id: string;
  readonly kind: 'column';
  readonly title: string;
  readonly box: Rect;
  /** Высота, см (колонна — до потолка). */
  readonly heightCm: number;
  readonly geometry: GeometrySource;
}

export interface Layout {
  readonly version: 1;
  readonly unit: 'cm';
  readonly meta: {
    readonly description: string;
    readonly assumptions: readonly string[];
  };
  readonly room: {
    readonly lengthCm: number;
    readonly widthCm: number;
    readonly ceilingHeightCm: { readonly entrance: number; readonly step: number; readonly end: number };
    readonly measuredWidthCm: { readonly entrance: number; readonly wall: number };
  };
  readonly entrance: {
    readonly center: Point2;
    readonly widthCm: number;
    readonly geometry: GeometrySource;
  };
  readonly corridor: {
    /** Осевая линия прохода (координата Y), по ней строится маршрут. */
    readonly centerY: number;
    /** На каком расстоянии от лицевой грани стеллажа встаёт сотрудник. */
    readonly standOffsetCm: number;
    readonly walkSpeedCmPerSec: number;
  };
  readonly defaults: {
    readonly rackHeightCm: number;
    readonly shelvesPerRack: number;
    readonly positionsPerShelf: number;
  };
  readonly obstacles: readonly Obstacle[];
  readonly places: readonly Place[];
}

// ───────────────────────── Номенклатура и остатки ─────────────────────────

/** Ссылка на источник данных в Excel — чтобы в отчёте можно было «прыгнуть» к ячейке. */
export interface SourceRef {
  readonly sheet: string;
  /** Адрес ячейки в нотации A1, например `P4`. */
  readonly cell: string;
  /** Номер строки Excel (с 1). */
  readonly row: number;
}

/** Количество: `160шт` → min=max=160; `5-6шт` → min=5, max=6. */
export interface Quantity {
  readonly min: number;
  readonly max: number;
  readonly unit: string;
  /** Исходный текст ячейки как есть. */
  readonly raw: string;
}

/**
 * Одна позиция на складе. Каждая позиция «№» на полке — самостоятельная единица хранения
 * со своим количеством (решение по модели данных).
 */
export interface StockEntry {
  /** Стабильный id: `stock:04-A-07`. */
  readonly id: string;
  readonly address: AddressString;
  readonly location: Address;
  /** Содержимое столбца «Коробка» (тара), например «Мешок». */
  readonly container: string | null;
  /** Название ровно как в ячейке. */
  readonly rawName: string;
  /** Название с нормализованными пробелами/переносами строк. */
  readonly name: string;
  /** null — количество не удалось разобрать (см. issues). */
  readonly quantity: Quantity | null;
  readonly source: SourceRef;
}

export interface CatalogSection {
  readonly id: string;
  readonly name: string;
  readonly barcode: string | null;
  readonly row: number;
}

/** Строка листа «Номенклатура». Штрихкоды живут ТОЛЬКО здесь (в листе Sklad их нет). */
export interface CatalogItem {
  readonly id: string;
  readonly barcode: string | null;
  readonly name: string;
  readonly section: string | null;
  /** «Количество в упаковке». */
  readonly packSize: number | null;
  /** «Цена с 01.11.19». */
  readonly price: number | null;
  /** «Цена за единицу» (вычисляется в Excel формулой H/I). */
  readonly unitPrice: number | null;
  readonly source: SourceRef;
}

export type MatchStatus =
  /** нормализованные названия совпали полностью */
  | 'exact'
  /** уверенное нечёткое совпадение (score ≥ 0.85) — применяется автоматически */
  | 'matched'
  /** похоже, но нужно подтверждение человеком (0.5 ≤ score < 0.85) */
  | 'suggested'
  /** подходящей позиции не найдено */
  | 'unmatched'
  /** связь задана пользователем вручную (хранится в IndexedDB) */
  | 'manual';

export interface MatchCandidate {
  readonly catalogId: string;
  readonly score: number;
  readonly reasons: readonly string[];
}

/**
 * Связь «название на складе → позиция номенклатуры». Ключ — нормализованное название (`nameKey`),
 * а не отдельная ячейка: одно подтверждение закрывает все ячейки с таким названием.
 */
export interface NameLink {
  readonly nameKey: string;
  readonly displayName: string;
  readonly entryIds: readonly string[];
  readonly catalogId: string | null;
  readonly status: MatchStatus;
  readonly score: number;
  readonly candidates: readonly MatchCandidate[];
}

// ───────────────────────── Замечания (отчёт о качестве данных) ─────────────────────────

export type IssueSeverity = 'error' | 'warning' | 'info';

export type IssueCode =
  | 'SHEET_MISSING'
  | 'HEADER_NOT_FOUND'
  | 'RACK_HEADER_INVALID'
  | 'RACK_HEADER_DUPLICATE'
  | 'RACK_NOT_IN_LAYOUT'
  | 'SHELF_INVALID'
  | 'POSITION_INVALID'
  | 'POSITION_INFERRED'
  | 'POSITION_MISMATCH'
  | 'ADDRESS_DUPLICATE'
  | 'ROW_INCOMPLETE'
  | 'QTY_UNPARSEABLE'
  | 'QTY_NO_UNIT'
  | 'QTY_RANGE'
  | 'QTY_NONPOSITIVE'
  | 'NAME_NORMALIZED'
  | 'DUPLICATE_SERIES'
  | 'CATALOG_ROW_NO_NAME'
  | 'CATALOG_BARCODE_INVALID'
  | 'CATALOG_BARCODE_DUPLICATE'
  | 'MATCH_SUGGESTED'
  | 'MATCH_AMBIGUOUS'
  | 'MATCH_NONE'
  | 'MANUAL_LINK_STALE'
  | 'LAYOUT_OVERLAP'
  | 'LAYOUT_OUT_OF_BOUNDS';

export interface Issue {
  /** Стабильный id (код + место) — удобен как `key` в React-списке. */
  readonly id: string;
  readonly severity: IssueSeverity;
  readonly code: IssueCode;
  /** Сообщение для человека, по-русски. */
  readonly message: string;
  readonly sheet?: string;
  readonly cell?: string;
  readonly address?: AddressString;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface IngestStats {
  readonly sheetsFound: readonly string[];
  readonly stockEntries: number;
  readonly racksWithStock: readonly number[];
  readonly catalogItems: number;
  readonly catalogSections: number;
  readonly reservedBarcodes: number;
  readonly links: Readonly<Record<MatchStatus, number>>;
  readonly issues: Readonly<Record<IssueSeverity, number>>;
}

export interface IngestResult {
  readonly stock: readonly StockEntry[];
  readonly catalog: readonly CatalogItem[];
  readonly sections: readonly CatalogSection[];
  readonly links: readonly NameLink[];
  readonly issues: readonly Issue[];
  readonly stats: IngestStats;
}
