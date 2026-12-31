/** Lowercases text and treats Russian ё and е as equivalent. */
export function foldYo(input: string): string {
  return input.toLowerCase().replace(/ё/g, 'е');
}

/** Collapses Unicode whitespace without changing case or other characters. */
export function collapseWhitespace(input: string): string {
  return input.replace(/\s+/g, ' ').trim();
}

/**
 * Единая нормализация текста для поиска и сопоставления:
 * NFKC (неразрывные пробелы и т.п.), нижний регистр, ё → е, схлопывание пробелов.
 */
export function normalizeText(input: string): string {
  return collapseWhitespace(foldYo(input.normalize('NFKC')));
}

/** Токены для нечёткого сопоставления названий (буквы и цифры). */
export function tokenizeForMatch(input: string): string[] {
  return normalizeText(input)
    .split(/[^a-zа-я0-9]+/)
    .filter(Boolean);
}
