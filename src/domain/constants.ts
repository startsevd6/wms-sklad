/**
 * Константы предметной области. Значения взяты из реального Excel (лист «Sklad»):
 * 14 стеллажей, полки A–M, 32 позиции («№») на полку.
 */
export const SHELF_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M'] as const;
export type ShelfLetter = (typeof SHELF_LETTERS)[number];

export const SLOTS_PER_SHELF = 32;
export const RACK_COUNT = 14;

/** Размеры по умолчанию (для стеллажей, которых нет на листе «Описание склада»). */
export const DEFAULT_RACK_HEIGHT_CM = 200;
export const DEFAULT_RACK_DEPTH_MM = 600;
export const DEFAULT_RACK_WIDTH_MM = 1000;

/** В Excel сказано: «пространство пронумеровано сверху вниз» → полка A — верхняя. */
export const SHELF_A_IS_TOP = true;

/** Имена листов книги. */
export const SHEET = {
  stock: 'Sklad',
  catalog: 'Номенклатура',
  description: 'Описание склада',
} as const;

/** Порог автосвязки с номенклатурой / порог «предложения» для ручного подтверждения. */
export const MATCH_AUTO_THRESHOLD = 0.85;
export const MATCH_SUGGEST_THRESHOLD = 0.5;
