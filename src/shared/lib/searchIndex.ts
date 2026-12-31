import MiniSearch from 'minisearch';
import type { ParsedWorkbook, ResolvedMatch } from '../../domain/types';
import type { PositionLike } from '../../domain/analytics';
import { RACK_COUNT, SLOTS_PER_SHELF } from '../../domain/constants';
import { normalizeText } from './normalize';

export interface SearchHit {
  address: string;
  score: number;
}

export interface PositionIndex {
  search(query: string): SearchHit[];
}

interface Doc {
  id: string; // адрес
  name: string;
  catalogName: string;
  barcode: string;
  box: string;
  address: string;
}

const MAX_HITS = 300;

/**
 * Токенайзер. Для поля address возвращаем адрес целиком («04-a-07»), чтобы буква полки
 * не превращалась в отдельный токен «a». Для остальных полей режем по пробелам и знакам
 * и дополнительно оставляем «склеенные» токены (патч-корд → патч-корд, патч, корд).
 */
function tokenize(text: string, fieldName?: string): string[] {
  if (fieldName === 'address') return [text];
  const out: string[] = [];
  for (const part of text.split(/[^\p{L}\p{N}._*-]+/u)) {
    if (!part) continue;
    out.push(part);
    const sub = part.split(/[-._*]+/).filter(Boolean);
    if (sub.length > 1) out.push(...sub);
  }
  return out;
}

/* ── Поиск по адресу ── */

const HOMOGLYPHS: Record<string, string> = {
  а: 'a',
  в: 'b',
  с: 'c',
  е: 'e',
  н: 'h',
  к: 'k',
  м: 'm',
};

export interface AddressQuery {
  rack: number;
  shelf: string;
  slot: number | null;
}

/**
 * Понимает «04-A-07», «4-a-7», «04.A», «04/А/07» (кириллическая А тоже ок) и компактное «04A07».
 * Намеренно строго: «3м» (3 метра) не должно превращаться в стеллаж 3, полка M,
 * поэтому нужен разделитель - . / либо ведущий ноль в номере стеллажа.
 */
export function parseAddressQuery(query: string): AddressQuery | null {
  const s = query
    .trim()
    .toLowerCase()
    .replace(/[авсенкм]/g, (ch) => HOMOGLYPHS[ch] ?? ch);
  const m =
    /^(\d{1,2})[-./]([a-m])(?:[-./](\d{1,2}))?$/.exec(s) ?? /^(0\d)([a-m])(\d{2})?$/.exec(s);
  if (!m) return null;
  const rack = Number(m[1]);
  const slot = m[3] !== undefined ? Number(m[3]) : null;
  if (rack < 1 || rack > RACK_COUNT) return null;
  if (slot !== null && (slot < 1 || slot > SLOTS_PER_SHELF)) return null;
  return { rack, shelf: m[2].toUpperCase(), slot };
}

export function createPositionIndex(
  parsed: ParsedWorkbook,
  matchByNameKey: Record<string, ResolvedMatch>,
  currentPositions?: readonly PositionLike[],
): PositionIndex {
  const mini = new MiniSearch<Doc>({
    idField: 'id',
    fields: ['name', 'catalogName', 'barcode', 'address', 'box'],
    tokenize,
    // ё→е, нижний регистр — применяется и к индексу, и к запросу
    processTerm: (term) => normalizeText(term) || null,
    searchOptions: {
      prefix: true,
      fuzzy: (term) => (term.length > 4 ? 0.2 : false),
      combineWith: 'AND',
      boost: { address: 3, barcode: 3, name: 2 },
    },
  });

  const positions = currentPositions ?? parsed.positions.map((p) => ({
    id: p.address, address: p.address, name: p.name, rack: String(p.rack).padStart(2, '0'),
    shelf: p.shelf, slot: p.slot, barcode: '', quantity: p.qtyMin ?? 0,
    nomenclatureId: null, category: null, raw: p,
  }));
  const docs: Doc[] = positions.map((p) => {
    const raw = p.raw as { nameKey?: string } | undefined;
    const match = raw?.nameKey ? matchByNameKey[raw.nameKey] : undefined;
    const catalogId = p.nomenclatureId ?? match?.catalogId ?? null;
    const item = catalogId != null ? (parsed.catalogById[catalogId] ?? null) : null;
    const barcode = p.barcode || item?.barcode || '';
    return {
      id: ('address' in p && typeof p.address === 'string') ? p.address : p.id,
      name: p.name,
      catalogName: item?.name ?? '',
      // и «006517», и «6517» — сканер и человек вводят по-разному
      barcode: barcode ? `${barcode} ${barcode.replace(/^0+/, '')}` : '',
      box: (p.raw as { boxLabel?: string | null } | undefined)?.boxLabel ?? '',
      address: (('address' in p && typeof p.address === 'string') ? p.address : p.id).toLowerCase(),
    };
  });
  mini.addAll(docs);

  return {
    search(rawQuery: string): SearchHit[] {
      const query = rawQuery.trim();
      if (!query || !/[\p{L}\p{N}]/u.test(query)) return [];

      const addr = parseAddressQuery(query);
      if (addr) {
        const byAddress = positions
          .filter((p) => p.rack === String(addr.rack).padStart(2, '0') && p.shelf === addr.shelf &&
            (addr.slot === null || p.slot === addr.slot))
          .map((p) => ({ address: ('address' in p && typeof p.address === 'string') ? p.address : p.id, score: 1 }));
        if (byAddress.length > 0) return byAddress;
        // пустая ячейка/полка — падаем в обычный поиск (вдруг это часть названия)
      }

      return mini
        .search(query)
        .map((r) => ({ address: String(r.id), score: r.score }))
        .sort((a, b) => b.score - a.score || a.address.localeCompare(b.address))
        .slice(0, MAX_HITS);
    },
  };
}
