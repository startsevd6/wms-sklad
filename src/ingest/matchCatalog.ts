import type { CatalogItem, Issue, MatchCandidate, MatchStatus, NameLink, StockEntry } from '../domain/model';
import { makeIssue } from './issues';

/**
 * Сопоставление «название на складе» → «позиция номенклатуры».
 *
 * Названия в двух листах написаны в разных стилях:
 *   Sklad:        «ШОС 3м/Патч-корд:волокно 1хG657,9/125(…)SC/APC(SIM),…,длина 3м»
 *   Номенклатура: «ШОС 3 м»
 * Поэтому простое сравнение строк не работает, а «похожесть символов» опасна: «ШОС 3м» и «ШОС 30м» отличаются одним
 * символом, но это РАЗНЫЕ товары. Алгоритм:
 *   1. нормализация (регистр, ё, десятичная запятая, «1х8» = «1*8», «3 м» = «3м», слова-связки, синонимы);
 *   2. токены; числовые токены сравниваются ТОЛЬКО точно и служат жёстким условием;
 *   3. оценка = max( Dice(«голова» до «/», каталог), покрытие токенов каталога полным названием × 0,9 );
 *   4. пороги: ≥ 0,85 — автосвязь, 0,5…0,85 — «нужно подтвердить», ниже — не найдено.
 */

export const AUTO_THRESHOLD = 0.85;
export const SUGGEST_THRESHOLD = 0.5;
const AMBIGUITY_GAP = 0.05;
const MAX_CANDIDATES = 3;

// ───────────────────────── Нормализация ─────────────────────────

const STOP_WORDS = new Set(['и', 'с', 'со', 'для', 'на', 'в', 'по', 'из', 'к', 'м', 'шт', 'уп', 'кг', 'мм', 'см']);

/** Латинские/жаргонные написания → каноническое. */
const SYNONYMS: Readonly<Record<string, string>> = { utp: 'утп', ups: 'ибп' };

/**
 * Предметные правила. «UTP 2*N*0,52» на складе = «N-е пары» в номенклатуре («УТП 305, 4е пары»).
 * Правило — ДОПУЩЕНИЕ, поэтому совпадение, в котором оно сработало, не поднимается выше «нужно подтвердить».
 */
const DOMAIN_REWRITES: readonly { readonly id: string; readonly pattern: RegExp; readonly replacement: string }[] = [
  { id: 'utp-pairs', pattern: /\b2x(\d+)x0\.52\b/g, replacement: '$1е пары' },
];

const UNITS_DROPPED = new Set(['м', 'шт', 'кг', 'уп']);

export interface NormalizedName {
  /** Ключ для сохранения ручных связей (в IndexedDB): нормализованный текст целиком. */
  readonly key: string;
  readonly headKey: string;
  readonly tokens: readonly string[];
  readonly headTokens: readonly string[];
  readonly flags: readonly string[];
}

const isNumeric = (token: string) => /\d/.test(token);

function tokenize(raw: string, flags: Set<string>): string[] {
  let s = raw.normalize('NFKC').toLowerCase().replace(/ё/g, 'е');
  s = s.replace(/(\d),(\d)/g, '$1.$2'); // десятичная запятая
  s = s.replace(/(\d)\s*[хx×*]\s*(?=\d)/g, '$1x'); // 12х12, 1*8 → 12x12, 1x8
  for (const rule of DOMAIN_REWRITES) {
    if (rule.pattern.test(s)) flags.add(rule.id);
    rule.pattern.lastIndex = 0;
    s = s.replace(rule.pattern, rule.replacement);
  }
  s = s.replace(/[/\\:;,()"«»'’_\-–—+*]/g, ' ');
  s = s.replace(/(?<!\d)\.|\.(?!\d)/g, ' ');
  s = s.replace(/(\d)\s*метр(?:а|ов|ы)?(?=\s|$)/g, '$1м'); // «2 метра» → «2м»
  s = s.replace(/(\d(?:\.\d+)?)\s+(мм|см|м|шт|кг|уп|вт|в)(?=\s|$)/g, '$1$2'); // «3 м» → «3м»

  const tokens: string[] = [];
  for (const t of s.split(/\s+/)) {
    if (!t) continue;
    const m = /^(\d+(?:\.\d+)?(?:x\d+(?:\.\d+)?)*)(мм|см|м|шт|кг|уп|вт|в)?$/.exec(t);
    if (m) {
      // единицы «м/шт/кг/уп» отбрасываем («3м» = «3»), а «мм» оставляем: 3м ≠ 3мм
      const unit = m[2] && !UNITS_DROPPED.has(m[2]) ? m[2] : '';
      tokens.push(`${m[1] ?? ''}${unit}`);
      continue;
    }
    const canonical = SYNONYMS[t] ?? t;
    if (!STOP_WORDS.has(canonical)) tokens.push(canonical);
  }
  return tokens;
}

export function normalizeName(raw: string): NormalizedName {
  const flags = new Set<string>();
  const tokens = tokenize(raw, flags);
  const slash = raw.indexOf('/');
  const headTokens = slash > 0 ? tokenize(raw.slice(0, slash), flags) : tokens;
  return {
    key: tokens.join(' '),
    headKey: headTokens.join(' '),
    tokens,
    headTokens,
    flags: [...flags],
  };
}

// ───────────────────────── Оценка ─────────────────────────

function levenshtein(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = prev[0] ?? 0;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j] ?? 0;
      prev[j] = Math.min(up + 1, (prev[j - 1] ?? 0) + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = up;
    }
  }
  return prev[b.length] ?? 0;
}

/** Похожесть двух токенов: 1 — равны, 0,9 — опечатка, 0,85 — одна основа («оптический»/«оптическая»), иначе 0. */
function tokenSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (isNumeric(a) || isNumeric(b)) return 0; // числа — только точное равенство
  const minLen = Math.min(a.length, b.length);
  if (minLen < 5) return 0;
  if (1 - levenshtein(a, b) / Math.max(a.length, b.length) >= 0.85) return 0.9;
  // Общая основа: слова должны быть соизмеримы по длине, иначе «шуруп» цепляется за «шуруповерт».
  if (minLen / Math.max(a.length, b.length) < 0.7) return 0;
  let prefix = 0;
  while (prefix < minLen && a[prefix] === b[prefix]) prefix++;
  return prefix >= 5 && prefix >= 0.7 * minLen ? 0.85 : 0;
}

/** Жадное паросочетание токенов; возвращает сумму весов совпадений. */
function matchWeight(needles: readonly string[], haystack: readonly string[]): number {
  const used = new Set<number>();
  let sum = 0;
  for (const n of [...needles].sort((x, y) => y.length - x.length)) {
    let best = 0;
    let bestIndex = -1;
    haystack.forEach((h, i) => {
      if (used.has(i)) return;
      const sim = tokenSimilarity(n, h);
      if (sim > best) {
        best = sim;
        bestIndex = i;
      }
    });
    if (bestIndex >= 0) {
      used.add(bestIndex);
      sum += best;
    }
  }
  return sum;
}

export function scoreCandidate(stock: NormalizedName, catalog: NormalizedName): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  if (stock.key === catalog.key || stock.headKey === catalog.key) {
    return { score: 1, reasons: ['названия совпали после нормализации'] };
  }
  const catalogTokens = [...new Set(catalog.tokens)];
  if (catalogTokens.length === 0) return { score: 0, reasons };

  const coverage = matchWeight(catalogTokens, stock.tokens) / catalogTokens.length;
  const headTokens = [...new Set(stock.headTokens)];
  const dice = headTokens.length ? (2 * matchWeight(catalogTokens, headTokens)) / (headTokens.length + catalogTokens.length) : 0;

  let score = Math.max(dice, coverage * 0.9);
  reasons.push(`покрытие слов номенклатуры: ${Math.round(coverage * 100)}%`);

  // Размеры, длины, ёмкости — жёсткое условие: «ШОС 3 м» не может быть «ШОС 30м».
  // Если в названии на складе чисел нет вообще («Принтер Samsung»), противоречия нет — просто меньше уверенности.
  const stockNumbers = new Set(stock.tokens.filter(isNumeric));
  const missing = stockNumbers.size === 0 ? [] : catalogTokens.filter(isNumeric).filter((t) => !stockNumbers.has(t));
  if (missing.length > 0) {
    score = Math.min(score, 0.45);
    reasons.push(`в названии на складе нет числа: ${missing.join(', ')}`);
  }
  const flags = [...stock.flags, ...catalog.flags];
  if (flags.length > 0) {
    score = Math.min(score, AUTO_THRESHOLD - 0.01);
    reasons.push(`применено предметное правило (${flags.join(', ')}) — нужно подтверждение`);
  }
  return { score: Math.round(score * 1000) / 1000, reasons };
}

// ───────────────────────── Сопоставление ─────────────────────────

export interface MatchOptions {
  /** Ручные связи пользователя: nameKey → catalogId. */
  readonly manualLinks?: Readonly<Record<string, string>>;
}

export interface MatchResult {
  readonly links: NameLink[];
  readonly issues: Issue[];
}

function statusFor(score: number): MatchStatus {
  if (score >= 0.999) return 'exact';
  if (score >= AUTO_THRESHOLD) return 'matched';
  if (score >= SUGGEST_THRESHOLD) return 'suggested';
  return 'unmatched';
}

export function matchCatalog(stock: readonly StockEntry[], catalog: readonly CatalogItem[], options: MatchOptions = {}): MatchResult {
  const manual = options.manualLinks ?? {};
  const catalogById = new Map(catalog.map((c) => [c.id, c]));
  const catalogNorm = catalog.map((item) => ({ item, norm: normalizeName(item.name) }));
  const issues: Issue[] = [];

  // Группируем ячейки по нормализованному названию: считаем один раз на уникальное название.
  const groups = new Map<string, { displayName: string; norm: NormalizedName; entries: StockEntry[] }>();
  for (const entry of stock) {
    const norm = normalizeName(entry.name);
    const group = groups.get(norm.key);
    if (group) group.entries.push(entry);
    else groups.set(norm.key, { displayName: entry.name, norm, entries: [entry] });
  }

  const links: NameLink[] = [];
  for (const [nameKey, group] of groups) {
    const entryIds = group.entries.map((e) => e.id);
    const example = group.entries[0];
    const where = example ? ` (например, ${example.address}; ячеек: ${group.entries.length})` : '';
    const issueExtra = { sheet: example?.source.sheet, cell: example?.source.cell, address: example?.address, idSuffix: 'name' };

    const manualId = manual[nameKey];
    if (manualId !== undefined) {
      if (catalogById.has(manualId)) {
        links.push({ nameKey, displayName: group.displayName, entryIds, catalogId: manualId, status: 'manual', score: 1, candidates: [] });
        continue;
      }
      issues.push(makeIssue('MANUAL_LINK_STALE', 'warning', `Сохранённая связь для «${group.displayName}» указывает на позицию ${manualId}, которой больше нет в номенклатуре`, issueExtra));
    }

    const ranked: MatchCandidate[] = catalogNorm
      .map(({ item, norm }) => ({ catalogId: item.id, ...scoreCandidate(group.norm, norm) }))
      .filter((c) => c.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, MAX_CANDIDATES);

    const best = ranked[0];
    const second = ranked[1];
    let status: MatchStatus = best ? statusFor(best.score) : 'unmatched';
    const ambiguous = best !== undefined && second !== undefined && best.score >= AUTO_THRESHOLD && second.score >= AUTO_THRESHOLD && best.score - second.score < AMBIGUITY_GAP;
    if (ambiguous) status = 'suggested';

    const accepted = status === 'exact' || status === 'matched';
    links.push({
      nameKey,
      displayName: group.displayName,
      entryIds,
      catalogId: accepted && best ? best.catalogId : null,
      status,
      score: best?.score ?? 0,
      candidates: ranked,
    });

    const bestName = best ? (catalogById.get(best.catalogId)?.name ?? '') : '';
    if (ambiguous) {
      issues.push(makeIssue('MATCH_AMBIGUOUS', 'warning', `«${group.displayName}»${where}: несколько одинаково подходящих позиций номенклатуры — выберите вручную`, issueExtra));
    } else if (status === 'suggested') {
      issues.push(makeIssue('MATCH_SUGGESTED', 'warning', `«${group.displayName}»${where}: возможно, это «${bestName}» (${Math.round((best?.score ?? 0) * 100)}%) — подтвердите связь`, issueExtra));
    } else if (status === 'unmatched') {
      issues.push(makeIssue('MATCH_NONE', 'warning', `«${group.displayName}»${where}: в номенклатуре нет подходящей позиции`, issueExtra));
    }
  }
  return { links, issues };
}
