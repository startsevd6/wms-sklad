// Чистая доменная логика: без React, Zustand и DOM. Легко тестировать.
// Работает с УЧЁТНОЙ сеткой 01–14 / A–M / 1–32; физическая 3D-геометрия сюда не попадает.

import { RACK_COUNT, SHELF_LETTERS } from './constants';
import { foldYo } from '../shared/lib/normalize';

export const RACKS: readonly string[] = Array.from({length: RACK_COUNT}, (_, i) =>
  String(i + 1).padStart(2, '0'),
);
export const SHELVES: readonly string[] = SHELF_LETTERS;
export const SLOTS_PER_SHELF = 32;
export const SLOTS_PER_RACK = SHELVES.length * SLOTS_PER_SHELF; // 13 × 32 = 416
export const WORK_RACKS: readonly string[] = ['03', '04', '05', '06'];

/** Минимальный вид позиции, который нужен аналитике. Из парсера приводится адаптером. */
export interface PositionLike {
  id: string;
  address?: string;
  rack: string; // '01'..'14'
  shelf: string; // 'A'..'M'
  slot: number; // 1..32
  name: string;
  barcode: string;
  quantity: number;
  nomenclatureId: string | null;
  category: string | null;
  raw?: unknown;
}

export const formatAddress = (rack: string, shelf: string, slot: number): string =>
  `${rack}-${shelf}-${String(slot).padStart(2, '0')}`;

export function parseAddress(
  address: string,
): { rack: string; shelf: string; slot: number } | null {
  const m = /^(\d{1,2})-([A-Ma-m])-(\d{1,2})$/.exec(address.trim());
  if (!m) return null;
  return {rack: m[1]!.padStart(2, '0'), shelf: m[2]!.toUpperCase(), slot: Number(m[3])};
}

export function normalizeName(s: string): string {
  return foldYo(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

const cellKey = (rack: string, shelf: string, slot: number) => `${rack}-${shelf}-${slot}`;
export const groupKeyOf = (p: PositionLike): string =>
  p.nomenclatureId ? `n:${p.nomenclatureId}` : `t:${normalizeName(p.name)}`;

// ───────────────────────── Индекс ─────────────────────────

export interface ItemGroup {
  key: string;
  name: string;
  totalQty: number;
  positions: PositionLike[];
}

export interface WarehouseIndex {
  cells: Map<string, PositionLike[]>;
  groups: Map<string, ItemGroup>;
  placedCount: number;
  unplacedCount: number; // позиции с адресом вне сетки 01–14 / A–M / 1–32
}

function isPlaceable(p: PositionLike): boolean {
  return (
    RACKS.includes(p.rack) &&
    SHELVES.includes(p.shelf) &&
    Number.isInteger(p.slot) &&
    p.slot >= 1 &&
    p.slot <= SLOTS_PER_SHELF
  );
}

export function buildIndex(positions: readonly PositionLike[]): WarehouseIndex {
  const cells = new Map<string, PositionLike[]>();
  const groups = new Map<string, ItemGroup>();
  let placedCount = 0;
  let unplacedCount = 0;

  for (const p of positions) {
    if (!isPlaceable(p)) {
      unplacedCount++;
      continue;
    }
    placedCount++;
    const ck = cellKey(p.rack, p.shelf, p.slot);
    const cell = cells.get(ck);
    if (cell) cell.push(p);
    else cells.set(ck, [p]);

    const gk = groupKeyOf(p);
    let g = groups.get(gk);
    if (!g) {
      g = {key: gk, name: p.name, totalQty: 0, positions: []};
      groups.set(gk, g);
    }
    g.positions.push(p);
    g.totalQty += p.quantity;
  }
  return {cells, groups, placedCount, unplacedCount};
}

// ───────────────────────── Сводка (5.1 / 5.2) ─────────────────────────

export interface ShelfStat {
  shelf: string;
  occupied: number;
  qty: number;
  firstAddress: string | null;
}

export interface RackSummary {
  rack: string;
  isWorkZone: boolean;
  totalSlots: number;
  occupied: number;
  fillPercent: number;
  totalQty: number;
  kinds: number;
  shelves: ShelfStat[];
  firstAddress: string | null;
}

export interface WarehouseSummary {
  racks: RackSummary[];
  totalSlots: number;
  occupied: number;
  fillPercent: number;
  totalQty: number;
  kinds: number;
}

const pct = (a: number, b: number) => (b === 0 ? 0 : Math.round((a / b) * 1000) / 10);

export function summarizeWarehouse(index: WarehouseIndex): WarehouseSummary {
  const racks = new Map<string, RackSummary>();
  const kindSets = new Map<string, Set<string>>();
  for (const rack of RACKS) {
    racks.set(rack, {
      rack,
      isWorkZone: WORK_RACKS.includes(rack),
      totalSlots: SLOTS_PER_RACK,
      occupied: 0,
      fillPercent: 0,
      totalQty: 0,
      kinds: 0,
      shelves: SHELVES.map((shelf) => ({shelf, occupied: 0, qty: 0, firstAddress: null})),
      firstAddress: null,
    });
    kindSets.set(rack, new Set());
  }

  for (const [key, list] of index.cells) {
    const [rack = '', shelf = '', slotStr = '0'] = key.split('-');
    const r = racks.get(rack);
    const st = r?.shelves[SHELVES.indexOf(shelf)];
    if (!r || !st) continue;
    const qty = list.reduce((s, p) => s + p.quantity, 0);
    r.occupied++;
    r.totalQty += qty;
    st.occupied++;
    st.qty += qty;
    const addr = formatAddress(rack, shelf, Number(slotStr));
    if (st.firstAddress === null || addr < st.firstAddress) st.firstAddress = addr;
    for (const p of list) kindSets.get(rack)?.add(groupKeyOf(p));
  }

  let occupied = 0;
  let totalQty = 0;
  for (const r of racks.values()) {
    r.fillPercent = pct(r.occupied, r.totalSlots);
    r.kinds = kindSets.get(r.rack)?.size ?? 0;
    r.firstAddress = r.shelves.find((s) => s.firstAddress)?.firstAddress ?? null;
    occupied += r.occupied;
    totalQty += r.totalQty;
  }
  const totalSlots = RACKS.length * SLOTS_PER_RACK;
  return {
    racks: [...racks.values()],
    totalSlots,
    occupied,
    fillPercent: pct(occupied, totalSlots),
    totalQty,
    kinds: index.groups.size,
  };
}

// ───────────────────────── Фрагментация ─────────────────────────

interface Cluster {
  rack: string;
  shelf: string;
  start: number;
  end: number;
  size: number;
}

/** Блоки подряд идущих слотов одного товара на одной полке. */
function clustersOf(positions: readonly PositionLike[]): Cluster[] {
  const byShelf = new Map<string, Set<number>>();
  for (const p of positions) {
    const k = `${p.rack}-${p.shelf}`;
    let set = byShelf.get(k);
    if (!set) {
      set = new Set();
      byShelf.set(k, set);
    }
    set.add(p.slot);
  }
  const result: Cluster[] = [];
  for (const [k, set] of byShelf) {
    const [rack = '', shelf = ''] = k.split('-');
    const slots = [...set].sort((a, b) => a - b);
    let start = slots[0]!;
    let prev = start;
    for (let i = 1; i <= slots.length; i++) {
      const cur = slots[i];
      if (cur !== undefined && cur === prev + 1) {
        prev = cur;
        continue;
      }
      result.push({rack, shelf, start, end: prev, size: prev - start + 1});
      if (cur !== undefined) {
        start = cur;
        prev = cur;
      }
    }
  }
  return result;
}

export type Severity = 'high' | 'medium' | 'low';

export interface FragmentationIssue {
  key: string;
  name: string;
  totalQty: number;
  severity: Severity;
  reason: string;
  racks: string[];
  clusters: number;
  locations: string[];
}

const SEVERITY_RANK: Record<Severity, number> = {high: 0, medium: 1, low: 2};

export function findFragmentation(index: WarehouseIndex): FragmentationIssue[] {
  const issues: FragmentationIssue[] = [];
  for (const g of index.groups.values()) {
    if (g.positions.length < 2) continue;
    const clusters = clustersOf(g.positions);
    if (clusters.length < 2) continue; // всё одним сплошным блоком — это норма

    const racks = [...new Set(clusters.map((c) => c.rack))].sort();
    let severity: Severity;
    let reason: string;
    if (racks.length > 1) {
      severity = 'high';
      reason = `Разные стеллажи: ${racks.join(', ')}`;
    } else {
      const shelves = [...new Set(clusters.map((c) => c.shelf))].sort();
      if (shelves.length > 1) {
        severity = 'medium';
        reason = `Стеллаж ${racks[0]}, разные полки: ${shelves.join(', ')}`;
      } else {
        severity = 'low';
        reason = `Полка ${racks[0]}-${shelves[0]}: несмежных блоков — ${clusters.length}`;
      }
    }
    issues.push({
      key: g.key,
      name: g.name,
      totalQty: g.totalQty,
      severity,
      reason,
      racks,
      clusters: clusters.length,
      locations: [
        ...new Set(g.positions.map((p) => formatAddress(p.rack, p.shelf, p.slot))),
      ].sort(),
    });
  }
  return issues.sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      b.locations.length - a.locations.length,
  );
}

// ───────────────────────── Подбор места (2.2) ─────────────────────────

export interface Suggestion {
  address: string; // первый слот серии
  addresses: string[]; // все слоты серии
  rule: 'adjacent' | 'same-shelf' | 'same-rack' | 'work-zone';
  reason: string;
  score: number;
}

export interface SuggestOptions {
  slotsNeeded?: number;
  workRacks?: readonly string[];
  /**
   * Какие полки стеллажа реально существуют физически. Учёт знает 13 полок A–M, а на складе стоит
   * 6 уровней (A–F), поэтому UI передаёт сюда resolver из physicalLayout — иначе система
   * предложит «положить на полку K», которой нет. По умолчанию — вся учётная сетка.
   */
  shelvesOf?: ShelvesOf;
}

export interface SuggestResult {
  status: 'empty-query' | 'consolidate' | 'new' | 'no-space';
  message: string;
  matched?: { name: string; totalQty: number; locations: string[] };
  primary?: Suggestion;
  alternatives: Suggestion[];
}

const pad2 = (n: number) => String(n).padStart(2, '0');

function runFree(index: WarehouseIndex, rack: string, shelf: string, start: number, n: number) {
  if (start < 1 || start + n - 1 > SLOTS_PER_SHELF) return false;
  for (let s = start; s < start + n; s++) {
    if (index.cells.has(cellKey(rack, shelf, s))) return false;
  }
  return true;
}

function makeSuggestion(
  rack: string,
  shelf: string,
  start: number,
  n: number,
  rule: Suggestion['rule'],
  reason: string,
  score: number,
): Suggestion {
  const addresses = Array.from({length: n}, (_, i) => formatAddress(rack, shelf, start + i));
  return {address: addresses[0]!, addresses, rule, reason, score};
}

function findGroup(index: WarehouseIndex, query: string): ItemGroup | undefined {
  for (const g of index.groups.values()) {
    if (g.positions.some((p) => p.barcode !== '' && p.barcode === query)) return g;
  }
  const nq = normalizeName(query);
  if (!nq) return undefined;
  const tokens = nq.split(' ');
  let best: ItemGroup | undefined;
  let bestScore = 0;
  for (const g of index.groups.values()) {
    const ng = normalizeName(g.name);
    const score = ng === nq ? 3 : ng.includes(nq) ? 2 : tokens.every((t) => ng.includes(t)) ? 1 : 0;
    if (score === 0) continue;
    if (score > bestScore || (score === bestScore && best && g.totalQty > best.totalQty)) {
      best = g;
      bestScore = score;
    }
  }
  return best;
}

/** Какие полки стеллажа можно предлагать для размещения. По умолчанию — вся учётная сетка A–M. */
export type ShelvesOf = (rack: string) => readonly string[];
const allShelves: ShelvesOf = () => SHELVES;

/** Правило консолидации: рядом с уже лежащим товаром → та же полка → тот же стеллаж. */
function consolidationCandidates(
  index: WarehouseIndex,
  group: ItemGroup,
  n: number,
  shelvesOf: ShelvesOf,
): Suggestion[] {
  const out = new Map<string, Suggestion>();
  const push = (s: Suggestion) => {
    const prev = out.get(s.address);
    if (!prev || s.score < prev.score) out.set(s.address, s);
  };

  for (const c of clustersOf(group.positions)) {
    const where = `${c.rack}-${c.shelf}`;
    const tie = -c.size * 0.001; // при равенстве тянемся к самому большому блоку
    const range = `${pad2(c.start)}–${pad2(c.end)}`;
    const placeable = shelvesOf(c.rack);

    // Рядом с блоком предлагаем только если сама полка существует физически.
    if (placeable.includes(c.shelf)) {
      if (runFree(index, c.rack, c.shelf, c.end + 1, n)) {
        push(makeSuggestion(c.rack, c.shelf, c.end + 1, n, 'adjacent',
          `Сразу после блока этого товара на полке ${where} (слоты ${range}) — консолидация`, tie));
      }
      if (runFree(index, c.rack, c.shelf, c.start - n, n)) {
        push(makeSuggestion(c.rack, c.shelf, c.start - n, n, 'adjacent',
          `Сразу перед блоком этого товара на полке ${where} (слоты ${range}) — консолидация`, 0.1 + tie));
      }

      for (let s = 1; s + n - 1 <= SLOTS_PER_SHELF; s++) {
        if (!runFree(index, c.rack, c.shelf, s, n)) continue;
        const dist = s + n - 1 < c.start ? c.start - (s + n - 1) : s - c.end;
        if (dist < 2) continue; // это уже "adjacent"
        push(makeSuggestion(c.rack, c.shelf, s, n, 'same-shelf',
          `Та же полка ${where}, ближайшее свободное место (через ${dist - 1} слот.)`, dist + tie));
      }
    }

    const ci = SHELVES.indexOf(c.shelf);
    for (const shelf of placeable) {
      if (shelf === c.shelf) continue;
      const si = SHELVES.indexOf(shelf);
      let best: { s: number; dist: number } | null = null;
      for (let s = 1; s + n - 1 <= SLOTS_PER_SHELF; s++) {
        if (!runFree(index, c.rack, shelf, s, n)) continue;
        const dist = s + n - 1 < c.start ? c.start - (s + n - 1) : s > c.end ? s - c.end : 0;
        if (!best || dist < best.dist) best = {s, dist};
      }
      if (best) {
        push(makeSuggestion(c.rack, shelf, best.s, n, 'same-rack',
          `Тот же стеллаж ${c.rack}, полка ${shelf}`, 100 + Math.abs(si - ci) * 10 + best.dist + tie));
      }
    }
  }
  return [...out.values()].sort((a, b) => a.score - b.score);
}

/** Новый товар: первое свободное место по каждой полке рабочих стеллажей по порядку. */
function workZoneCandidates(
  index: WarehouseIndex,
  n: number,
  racks: readonly string[],
  limit: number,
  shelvesOf: ShelvesOf,
): Suggestion[] {
  const out: Suggestion[] = [];
  let order = 0;
  for (const rack of racks) {
    for (const shelf of shelvesOf(rack)) {
      for (let s = 1; s + n - 1 <= SLOTS_PER_SHELF; s++) {
        if (runFree(index, rack, shelf, s, n)) {
          out.push(makeSuggestion(rack, shelf, s, n, 'work-zone',
            `Свободное место на рабочем стеллаже ${rack}, полка ${shelf}`, order++));
          break;
        }
      }
      if (out.length >= limit) return out;
    }
  }
  return out;
}

export function suggestSlot(
  index: WarehouseIndex,
  queryOrName: string,
  opts: SuggestOptions = {},
): SuggestResult {
  const requestedSlots = opts.slotsNeeded ?? 1;
  const n = Number.isFinite(requestedSlots)
    ? Math.max(1, Math.min(SLOTS_PER_SHELF, Math.floor(requestedSlots)))
    : 1;
  const workRacks = opts.workRacks ?? WORK_RACKS;
  const shelvesOf = opts.shelvesOf ?? allShelves;
  const zone = `${workRacks[0]}–${workRacks[workRacks.length - 1]}`;
  const query = queryOrName.trim();

  if (!query) {
    return {status: 'empty-query', message: 'Введите наименование или штрихкод товара.', alternatives: []};
  }

  const group = findGroup(index, query);
  if (group) {
    const matched = {
      name: group.name,
      totalQty: group.totalQty,
      locations: [...new Set(group.positions.map((p) => formatAddress(p.rack, p.shelf, p.slot)))].sort(),
    };
    const cand = consolidationCandidates(index, group, n, shelvesOf);
    if (cand.length > 0) {
      return {
        status: 'consolidate',
        message: `Товар уже на складе (позиций: ${group.positions.length}). Рекомендуем положить рядом.`,
        matched,
        primary: cand[0],
        alternatives: cand.slice(1, 4),
      };
    }
    const work = workZoneCandidates(index, n, workRacks, 4, shelvesOf);
    if (work.length > 0) {
      return {
        status: 'consolidate',
        message: `Рядом с этим товаром нет свободной серии из ${n} слот. — предложена рабочая зона ${zone}.`,
        matched,
        primary: work[0],
        alternatives: work.slice(1),
      };
    }
    return {status: 'no-space', message: 'Свободных мест не найдено.', matched, alternatives: []};
  }

  const work = workZoneCandidates(index, n, workRacks, 4, shelvesOf);
  if (work.length === 0) {
    return {status: 'no-space', message: `На рабочих стеллажах ${zone} нет места.`, alternatives: []};
  }
  return {
    status: 'new',
    message: `Такого товара на складе нет — ближайшее свободное место на рабочих стеллажах ${zone}.`,
    primary: work[0],
    alternatives: work.slice(1),
  };
}

// ───────────────────────── Фильтры (3.2) ─────────────────────────

export type LinkFilter = 'all' | 'linked' | 'unlinked';

export interface PositionFilters {
  rack: string | null;
  link: LinkFilter;
  category: string | null;
}

export const EMPTY_FILTERS: PositionFilters = {rack: null, link: 'all', category: null};

export function matchesFilters(p: PositionLike, f: PositionFilters): boolean {
  if (f.rack && p.rack !== f.rack) return false;
  if (f.link === 'linked' && !p.nomenclatureId) return false;
  if (f.link === 'unlinked' && p.nomenclatureId) return false;
  if (f.category && p.category !== f.category) return false;
  return true;
}

export function listCategories(positions: readonly PositionLike[]): string[] {
  return [...new Set(positions.map((p) => p.category).filter((c): c is string => !!c))].sort((a, b) =>
    a.localeCompare(b, 'ru'),
  );
}
