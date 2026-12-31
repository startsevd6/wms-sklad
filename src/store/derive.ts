import type { ItemLink, ParsedWorkbook, ResolvedMatch } from '../domain/types';
import { createPositionIndex, type PositionIndex } from '../shared/lib/searchIndex';

export interface Derived {
  matchByNameKey: Record<string, ResolvedMatch>;
  /** Связки, чья строка номенклатуры исчезла после перезагрузки файла */
  staleLinkKeys: string[];
  searchIndex: PositionIndex;
}

/**
 * Чистая функция: из «сырых» данных (разобранная книга + ручные связки)
 * считает всё производное. Вызывается при импорте и при каждом изменении связок.
 */
export function deriveFrom(parsed: ParsedWorkbook, links: Record<string, ItemLink>): Derived {
  const matchByNameKey = Object.create(null) as Record<string, ResolvedMatch>;

  for (const [nameKey, base] of Object.entries(parsed.baseMatches)) {
    const link = links[nameKey];
    const best = base.candidates[0];

    if (link && parsed.catalogById[link.catalogId]) {
      matchByNameKey[nameKey] = { status: 'confirmed', catalogId: link.catalogId, suggestedId: null, score: 1 };
    } else if (base.status === 'auto' && best) {
      matchByNameKey[nameKey] = { status: 'auto', catalogId: best.catalogId, suggestedId: null, score: best.score };
    } else if (base.status === 'suggested' && best) {
      matchByNameKey[nameKey] = { status: 'suggested', catalogId: null, suggestedId: best.catalogId, score: best.score };
    } else {
      matchByNameKey[nameKey] = { status: 'none', catalogId: null, suggestedId: null, score: best?.score ?? 0 };
    }
  }

  const staleLinkKeys = Object.values(links)
    .filter((l) => !parsed.baseMatches[l.nameKey] || !parsed.catalogById[l.catalogId])
    .map((l) => l.nameKey);

  return { matchByNameKey, staleLinkKeys, searchIndex: createPositionIndex(parsed, matchByNameKey) };
}
