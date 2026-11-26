import type { MatchCandidate } from '../../domain/types';

export interface CatalogTokens {
  id: string;
  tokens: string[];
}

const hasDigit = (t: string) => /\d/.test(t);

/**
 * Оценка похожести двух наборов токенов, 0..1.
 *  - dice: классическая мера пересечения;
 *  - containment: одно название целиком входит в другое («Стол» ⊂ «Стол офисный …»);
 *  - штраф ×0.6, если у обоих есть числовые токены и ни один не совпал (30м ≠ 40м).
 */
export function scoreTokens(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const A = new Set(a);
  const B = new Set(b);
  let common = 0;
  for (const t of A) if (B.has(t)) common++;
  if (common === 0) return 0;

  const dice = (2 * common) / (A.size + B.size);
  const containment = common / Math.min(A.size, B.size);
  let score = Math.max(dice, containment * 0.85);

  const numsA = [...A].filter(hasDigit);
  const numsB = [...B].filter(hasDigit);
  if (numsA.length > 0 && numsB.length > 0 && !numsA.some((t) => B.has(t))) {
    score *= 0.6;
  }
  return Math.min(1, score);
}

/** Топ-N кандидатов номенклатуры для одного наименования со склада. */
export function rankCandidates(
  tokens: string[],
  catalog: CatalogTokens[],
  limit = 5,
): MatchCandidate[] {
  const scored: MatchCandidate[] = [];
  for (const c of catalog) {
    const score = scoreTokens(tokens, c.tokens);
    if (score > 0) scored.push({ catalogId: c.id, score: Math.round(score * 100) / 100 });
  }
  scored.sort((x, y) => y.score - x.score);
  return scored.slice(0, limit);
}
