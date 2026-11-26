/**
 * Единая нормализация текста для поиска и сопоставления:
 * NFKC (неразрывные пробелы и т.п.), нижний регистр, ё → е, схлопывание пробелов.
 */
export function normalizeText(input: string): string {
  return input
    .normalize('NFKC')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Токены для нечёткого сопоставления названий (буквы и цифры). */
export function tokenizeForMatch(input: string): string[] {
  return normalizeText(input)
    .split(/[^a-zа-я0-9]+/)
    .filter(Boolean);
}
