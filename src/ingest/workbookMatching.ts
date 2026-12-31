import type { MatchCandidate } from '../domain/types';
import { foldYo } from '../shared/lib/normalize';

export interface CatalogTokens {
  id: string;
  tokens: string[];
}

/* ------------------------------------------------------------------ *
 *  Пороги
 * ------------------------------------------------------------------ */

/** Ниже этого балла кандидат не показывается вообще (→ no_match). */
export const MIN_CANDIDATE_SCORE = 0.5;
/** С этого балла и при достаточном отрыве от второго кандидата связываем автоматически. */
export const AUTO_LINK_SCORE = 0.85;
/** Минимальный отрыв лидера от второго кандидата для автосвязи. */
export const AUTO_LINK_GAP = 0.1;

export type MatchStatus = 'auto' | 'review' | 'no_match';

/**
 * Что делать с результатом rankCandidates:
 *  - no_match — пустой список, номенклатура не найдена;
 *  - auto     — лидер уверенный и однозначный, можно связать без человека;
 *  - review   — есть кандидаты, но нужна ручная проверка в отчёте импорта.
 */
export function matchStatus(candidates: MatchCandidate[]): MatchStatus {
  if (candidates.length === 0) return 'no_match';
  const [top, second] = candidates;
  const clearLeader = !second || top.score - second.score >= AUTO_LINK_GAP;
  return top.score >= AUTO_LINK_SCORE && clearLeader ? 'auto' : 'review';
}

/* ------------------------------------------------------------------ *
 *  Доменная нормализация телеком-оборудования
 * ------------------------------------------------------------------ */

type ProductKind =
    | 'patch' //        ШОС / патч-корд / оптический шнур
    | 'splitter' //     сплиттер / делитель
    | 'outlet_cross' // розетка / кросс / шкаф кроссовый
    | 'coupling' //     муфта
    | 'cable' //        кабель
    | 'hammer_drill' // перфоратор
    | 'welder'; //      сварочный аппарат

interface Features {
  kinds: Set<ProductKind>;
  /** Длины в метрах: «1м», «3 м», «1,5м». */
  lengths: number[];
  /** Коннекторы: тип (sc/lc/fc/st/e2000) → набор полировок (apc/upc/pc). */
  connectors: Map<string, Set<string>>;
}

/** Паттерны применяются к строке ' токен токен ... ' (ведущий пробел = граница слова). */
const KIND_PATTERNS: Array<[ProductKind, RegExp]> = [
  ['patch', /\s(?:шос|патч|patch)|\sшнур\S*\s+(?:оптическ|соедин|коммутац)/],
  ['splitter', /\s(?:сплит|splitt|делител)/],
  ['outlet_cross', /\s(?:розет|кросс|шкон)/],
  ['coupling', /\sмуфт/],
  ['cable', /\s(?:кабел|окл|окб|окзк)/],
  ['hammer_drill', /\sперфорат/],
  ['welder', /\sсварочн|\sаппарат\S*\s+(?:для\s+)?сварк/],
];

const LENGTH_RE = /(\d+(?:[.,]\d+)?)\s*(?:м|m|метр\S*)(?![a-zа-я])/g;
const CONNECTOR_RE = /(?:^|[^a-z0-9])(sc|lc|fc|st|e2000)(?:[\s/_-]*(apc|upc|pc))?(?![a-z0-9])/g;
const LENGTH_TOKEN_RE = /^\d+(?:[.,]\d+)?(?:м|m|метр\S*)$/;

const norm = foldYo;
const hasDigit = (t: string) => /\d/.test(t);

const featuresCache = new WeakMap<string[], Features>();

function extractFeatures(tokens: string[]): Features {
  const cached = featuresCache.get(tokens);
  if (cached) return cached;

  // «кабель-канал» — это не кабель; склеиваем дробные числа, разорванные по запятой («1 5 м» → «1.5 м»)
  const text = ` ${tokens.map(norm).join(' ')} `
      .replace(/кабел\S*[\s-]+канал/g, ' канал ')
      .replace(/(^|\s)(\d+)\s+(\d+)(?=\s*(?:м|m|метр))/g, '$1$2.$3');

  const kinds = new Set<ProductKind>();
  for (const [kind, re] of KIND_PATTERNS) if (re.test(text)) kinds.add(kind);

  const lengths: number[] = [];
  for (const m of text.matchAll(LENGTH_RE)) {
    const v = parseFloat(m[1].replace(',', '.'));
    if (Number.isFinite(v)) lengths.push(v);
  }

  const connectors = new Map<string, Set<string>>();
  for (const m of text.matchAll(CONNECTOR_RE)) {
    const polish = connectors.get(m[1]) ?? new Set<string>();
    if (m[2]) polish.add(m[2]);
    connectors.set(m[1], polish);
  }

  const f: Features = { kinds, lengths, connectors };
  featuresCache.set(tokens, f);
  return f;
}

const sameNumber = (x: number, y: number) => Math.abs(x - y) < 1e-6;

/** Конфликт типа: у обоих тип определён, и общего нет. */
function kindsConflict(a: Set<ProductKind>, b: Set<ProductKind>): boolean {
  if (a.size === 0 || b.size === 0) return false;
  for (const k of a) if (b.has(k)) return false;
  return true;
}

/** Конфликт длины: у обоих указана длина, и ни одно значение не совпало. */
function lengthsConflict(a: number[], b: number[]): boolean {
  if (a.length === 0 || b.length === 0) return false;
  return !a.some((x) => b.some((y) => sameNumber(x, y)));
}

/** Конфликт коннекторов: разный набор типов (SC≠LC) или разная полировка (APC≠UPC). */
function connectorsConflict(a: Map<string, Set<string>>, b: Map<string, Set<string>>): boolean {
  if (a.size === 0 || b.size === 0) return false;
  if (a.size !== b.size) return true;
  for (const [kind, pa] of a) {
    const pb = b.get(kind);
    if (!pb) return true;
    if (pa.size > 0 && pb.size > 0) {
      if (pa.size !== pb.size) return true;
      for (const p of pa) if (!pb.has(p)) return true;
    }
  }
  return false;
}

/* ------------------------------------------------------------------ *
 *  Токены: «значимые» (без служебных слов) и числовые
 * ------------------------------------------------------------------ */

const GENERIC_TOKENS = new Set([
  'для', 'и', 'с', 'на', 'в', 'по', 'шт', 'штук', 'тип', 'комплект', 'набор',
]);

/** Служебные слова и огрызки не могут в одиночку обосновать совпадение. */
function isGeneric(t: string): boolean {
  const n = norm(t);
  if (hasDigit(n)) return false;
  return (
      n.length < 3 || GENERIC_TOKENS.has(n) || n.startsWith('оптическ') || n.startsWith('компл')
  );
}

function significantSet(tokens: string[]): Set<string> {
  const all = new Set(tokens.map(norm));
  const sig = new Set([...all].filter((t) => !isGeneric(t)));
  return sig.size > 0 ? sig : all;
}

/** Числовые токены, кроме длин: длина сравнивается отдельно и жёстче. */
const plainNumbers = (set: Set<string>) =>
    [...set].filter((t) => hasDigit(t) && !LENGTH_TOKEN_RE.test(t));

/* ------------------------------------------------------------------ *
 *  Оценка пары
 * ------------------------------------------------------------------ */

/**
 * Оценка похожести двух наборов токенов, 0..1.
 *
 * Жёсткое отсечение (0):
 *  - конфликтующий тип изделия (ШОС ≠ сплиттер ≠ муфта …);
 *  - разная длина в метрах (1м ≠ 3м);
 *  - разные коннекторы (SC ≠ LC, APC ≠ UPC).
 *
 * Иначе:
 *  - dice / containment по значимым токенам («Стол» ⊂ «Стол офисный …»);
 *  - бонусы за общий тип, совпавшую длину и коннектор;
 *  - ×0.6, если есть числа (не длины) и ни одно не совпало;
 *  - ×0.8 за каждый признак, указанный только с одной стороны —
 *    это не даёт автосвязи вслепую, оставляет пару на ручную проверку.
 */
export function scoreTokens(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;

  const fa = extractFeatures(a);
  const fb = extractFeatures(b);

  if (kindsConflict(fa.kinds, fb.kinds)) return 0;
  if (lengthsConflict(fa.lengths, fb.lengths)) return 0;
  if (connectorsConflict(fa.connectors, fb.connectors)) return 0;

  const sharedKind = fa.kinds.size > 0 && fb.kinds.size > 0; // конфликта нет → пересекаются
  const bothLength = fa.lengths.length > 0 && fb.lengths.length > 0; // конфликта нет → совпали
  const bothConnector = fa.connectors.size > 0 && fb.connectors.size > 0;

  // 1. Пересечение по значимым токенам
  const A = significantSet(a);
  const B = significantSet(b);
  let common = 0;
  for (const t of A) if (B.has(t)) common++;

  let score = 0;
  if (common > 0) {
    const dice = (2 * common) / (A.size + B.size);
    const containment = common / Math.min(A.size, B.size);
    score = Math.max(dice, containment * 0.85);

    const numsA = plainNumbers(A);
    const numsB = plainNumbers(B);
    if (numsA.length > 0 && numsB.length > 0 && !numsA.some((t) => B.has(t))) {
      score *= 0.6;
    }

    if (sharedKind) score += 0.1;
    if (bothLength) score += 0.1;
    if (bothConnector) score += 0.1;
    score = Math.min(1, score);
  }

  // 2. Информация только с одной стороны — не повод для автосвязи
  if (fa.kinds.size > 0 !== fb.kinds.size > 0) score *= 0.8;
  if (fa.lengths.length > 0 !== fb.lengths.length > 0) score *= 0.8;
  if (fa.connectors.size > 0 !== fb.connectors.size > 0) score *= 0.8;

  // 3. Синонимы без общих слов («ШОС» ↔ «Патч-корд»): тип + длина/коннектор.
  //    Потолок 0.7 — только ручная проверка, автосвязи не будет.
  if (sharedKind && (bothLength || bothConnector)) {
    const domain = 0.5 + (bothLength ? 0.1 : 0) + (bothConnector ? 0.1 : 0);
    score = Math.max(score, Math.min(0.7, domain));
  }

  return Math.min(1, score);
}

/**
 * Топ-N кандидатов номенклатуры для одного наименования со склада.
 * Кандидаты ниже MIN_CANDIDATE_SCORE отбрасываются: пустой список = no_match.
 */
export function rankCandidates(
  tokens: string[],
  catalog: CatalogTokens[],
  limit = 5,
): MatchCandidate[] {
  const scored: MatchCandidate[] = [];
  for (const c of catalog) {
    const score = Math.round(scoreTokens(tokens, c.tokens) * 100) / 100;
    if (score >= MIN_CANDIDATE_SCORE) scored.push({ catalogId: c.id, score });
  }
  scored.sort((x, y) => y.score - x.score);
  return scored.slice(0, limit);
}
