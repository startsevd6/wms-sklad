/**
 * Константы УЧЁТНОЙ модели. Значения взяты из сетки листа «Sklad»:
 * 14 стеллажей (01–14), 13 полок (A–M), 32 позиции («№») на полку.
 *
 * Важно: это адресное пространство, заложенное заказчиком «с запасом». Физическая геометрия помещения
 * (какие стеллажи и сколько уровней реально стоят) живёт отдельно — в `config/layout.json`
 * и `config/physicalLayout.ts`. Не смешивайте: учёт ничего не знает про 3D.
 */
export const SHELF_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M'] as const;
export type ShelfLetter = (typeof SHELF_LETTERS)[number];

export const SLOTS_PER_SHELF = 32;
export const RACK_COUNT = 14;

/** Размеры по умолчанию (для стеллажей, которых нет на листе «Описание склада»). */
export const DEFAULT_RACK_HEIGHT_CM = 240;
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
/** Минимальный отрыв от второго кандидата для автоматической связки. */
export const MATCH_AUTO_GAP = 0.1;
