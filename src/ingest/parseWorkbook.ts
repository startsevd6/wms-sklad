import * as XLSX from 'xlsx';
import { unzipSync } from 'fflate';
import {
  DEFAULT_RACK_DEPTH_MM,
  DEFAULT_RACK_HEIGHT_CM,
  DEFAULT_RACK_WIDTH_MM,
  MATCH_AUTO_THRESHOLD,
  MATCH_SUGGEST_THRESHOLD,
  RACK_COUNT,
  SHEET,
  SHELF_LETTERS,
  SLOTS_PER_SHELF,
  type ShelfLetter,
} from '../domain/constants';
import { formatAddress } from '../domain/address';
import type { WarehouseEvent } from '../domain/events';
import { parseEquipmentDevice, type EquipmentDevice } from '../domain/equipment';
import type {
  BaseMatch,
  CatalogItem,
  Issue,
  IssueKind,
  ParsedWorkbook,
  Position,
  RackSpec,
  Severity,
} from '../domain/types';
import { collapseWhitespace, normalizeText, tokenizeForMatch } from '../shared/lib/normalize';
import { rankCandidates, type CatalogTokens } from './workbookMatching';

type Row = unknown[];

function parseEmbeddedEvent(value: unknown): WarehouseEvent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const event = value as Record<string, unknown>;
  const hasUnsafeKeys = (record: object) => ['__proto__', 'constructor', 'prototype'].some((key) =>
    Object.prototype.hasOwnProperty.call(record, key));
  if (hasUnsafeKeys(event)) return null;
  const string = (key: string) => typeof event[key] === 'string';
  const optionalString = (key: string) => event[key] === undefined || typeof event[key] === 'string';
  const number = (key: string) => typeof event[key] === 'number' && Number.isFinite(event[key]);
  const deviceIds = () => event.deviceIds === undefined ||
    (Array.isArray(event.deviceIds) && event.deviceIds.every((id) => typeof id === 'string'));
  if (!string('id') || !event.id || !number('ts') || !string('operator') || !optionalString('note')) return null;

  switch (event.type) {
    case 'RECEIVE': {
      const item = event.item;
      if (!string('to') || !number('quantity') || !optionalString('docRef') ||
        !item || typeof item !== 'object' || Array.isArray(item) || hasUnsafeKeys(item)) return null;
      const ref = item as Record<string, unknown>;
      if (typeof ref.key !== 'string' || typeof ref.name !== 'string' || typeof ref.barcode !== 'string' ||
        !(typeof ref.nomenclatureId === 'string' || ref.nomenclatureId === null) ||
        !(typeof ref.category === 'string' || ref.category === null)) return null;
      return event as unknown as WarehouseEvent;
    }
    case 'MOVE':
      return string('from') && string('to') && string('itemKey') && string('itemName') &&
        number('quantity') && deviceIds() ? event as unknown as WarehouseEvent : null;
    case 'ISSUE':
      return string('at') && string('itemKey') && string('itemName') && number('quantity') &&
        optionalString('docRef') && optionalString('recipient') && optionalString('sessionId') && deviceIds()
        ? event as unknown as WarehouseEvent : null;
    case 'ADJUST':
      return string('at') && string('itemKey') && string('itemName') && number('delta') &&
        (event.reason === 'WRITE_OFF' || event.reason === 'CORRECTION') && deviceIds()
        ? event as unknown as WarehouseEvent : null;
    case 'INVENTORY':
      return string('at') && string('itemKey') && string('itemName') && number('plan') && number('fact') &&
        optionalString('sessionId') ? event as unknown as WarehouseEvent : null;
    default:
      return null;
  }
}

interface SheetRows {
  rows: Row[];
  /** смещение начала диапазона листа (0-based), чтобы получать настоящие адреса ячеек */
  r0: number;
  c0: number;
}

/** .xlsx — это zip, он начинается с байтов «PK». Нужно, чтобы отличить файл от index.html (SPA-fallback Vite). */
export function assertXlsxBuffer(buffer: ArrayBuffer): void {
  const head = new Uint8Array(buffer.slice(0, 2));
  if (head[0] !== 0x50 || head[1] !== 0x4b) {
    throw new Error('Файл не похож на .xlsx (нет сигнатуры zip). Проверьте, что это книга Excel.');
  }
  try {
    const files = unzipSync(new Uint8Array(buffer));
    if (!files['[Content_Types].xml'] || !files['xl/workbook.xml']) throw new Error('Invalid XLSX package');
  } catch {
    throw new Error('The .xlsx file is damaged or has an invalid ZIP format.');
  }
}

function workbookFingerprint(wb: XLSX.WorkBook): string {
  const content = wb.SheetNames
    .filter((name) => name !== 'WMS_META' && name !== 'Журнал_операций' && name !== 'WMS_EQUIPMENT')
    .sort()
    .map((name) => {
      const sheet = wb.Sheets[name]!;
      return [name, sheet['!ref'] ?? '', sheet['!merges'] ?? [], XLSX.utils.sheet_to_json(sheet, { header: 1, defval: null, raw: true })];
    });
  const source = JSON.stringify(content);
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < source.length; i++) {
    const code = source.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x85ebca6b);
  }
  return `${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`;
}

function findSheet(wb: XLSX.WorkBook, name: string): XLSX.WorkSheet | null {
  const found = wb.SheetNames.find((n) => n.trim().toLowerCase() === name.toLowerCase());
  return found ? wb.Sheets[found] : null;
}

function readRows(ws: XLSX.WorkSheet): SheetRows {
  const ref = ws['!ref'];
  const start = ref ? XLSX.utils.decode_range(ref).s : { r: 0, c: 0 };
  const rows = XLSX.utils.sheet_to_json<Row>(ws, {
    header: 1,
    defval: null,
    raw: true,
    blankrows: true,
  });
  return { rows, r0: start.r, c0: start.c };
}

function asText(v: unknown): string | null {
  if (typeof v === 'string') {
    const t = v.trim();
    return t ? t : null;
  }
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

function cleanName(raw: string): string {
  return collapseWhitespace(raw);
}

interface ParsedQty {
  min: number;
  max: number;
  unit: string | null;
}

/** «160шт» → 160; «5-6шт» → 5..6; «1 000 шт» → 1000. */
export function parseQty(raw: string): ParsedQty | null {
  const s = raw.replace(/(\d)\s+(?=\d)/g, '$1').trim();
  const m = /^([+-]?\d+(?:[.,]\d+)?)(?:\s*[-–—]\s*([+-]?\d+(?:[.,]\d+)?))?\s*([^\d\s]*)$/.exec(s);
  if (!m) return null;
  const toNum = (x: string) => Number(x.replace(',', '.'));
  const min = toNum(m[1]);
  const max = m[2] !== undefined ? toNum(m[2]) : min;
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  return { min: Math.min(min, max), max: Math.max(min, max), unit: m[3] || null };
}

function severityOrder(s: Severity): number {
  return s === 'error' ? 0 : s === 'warning' ? 1 : 2;
}

/* ───────────────────────── Лист «Sklad» ───────────────────────── */

interface RackBlock {
  rack: number;
  boxCol: number;
  slotCol: number;
  nameCol: number;
  qtyCol: number;
}

function parseStock(ws: XLSX.WorkSheet, issues: Issue[]): Position[] {
  const { rows, r0, c0 } = readRows(ws);
  const at = (i: number, j: number) => XLSX.utils.encode_cell({ r: i + r0, c: j + c0 });

  const headerIdx = rows.findIndex((r) => r.some((c) => asText(c) === 'Наименование'));
  if (headerIdx < 1) {
    throw new Error('Лист «Sklad»: не найдена строка заголовков с колонкой «Наименование».');
  }
  const header = rows[headerIdx];
  const rackRow = rows[headerIdx - 1] ?? [];

  // Каждый стеллаж — блок из 4 колонок: Коробка | № | Наименование | Кол
  const blocks: RackBlock[] = [];
  header.forEach((cell, j) => {
    if (asText(cell) !== 'Наименование') return;
    const boxCol = j - 2;
    const n = Number(asText(rackRow[boxCol]));
    const rack = Number.isInteger(n) && n > 0 ? n : blocks.length + 1;
    if (rack > RACK_COUNT) {
      issues.push({
        id: `rack_out_of_range:${rack}`,
        kind: 'rack_out_of_range',
        severity: 'error',
        subject: `Стеллаж ${rack}`,
        message: `Номер стеллажа ${rack} вне диапазона 1–${RACK_COUNT}, блок пропущен.`,
        nameKey: null,
        addresses: [],
        cells: [at(headerIdx - 1, boxCol)],
      });
      return;
    }
    const blockCols = [j - 2, j - 1, j, j + 1].filter((col) => col >= 0);
    const findBlockColumn = (pattern: RegExp, fallback: number) =>
      blockCols.find((col) => pattern.test(asText(header[col]) ?? '')) ?? fallback;
    blocks.push({
      rack,
      boxCol: findBlockColumn(/короб|ячей/i, boxCol),
      slotCol: findBlockColumn(/№|номер/i, j - 1),
      nameCol: j,
      qtyCol: findBlockColumn(/кол|остат/i, j + 1),
    });
  });

  const positions: Position[] = [];
  const seen = new Set<string>();
  const reportedShelves = new Set<string>();
  let shelf: string | null = null;
  let shelfStartIdx = headerIdx + 1;

  const push = (
    kind: IssueKind,
    severity: Severity,
    subject: string,
    message: string,
    address: string | null,
    cell: string,
  ) => {
    issues.push({
      id: `${kind}:${address ?? cell}`,
      kind,
      severity,
      subject,
      message,
      nameKey: null,
      addresses: address ? [address] : [],
      cells: [cell],
    });
  };

  for (let i = headerIdx + 1; i < rows.length; i++) {
    const row = rows[i];
    const a = asText(row[0]);
    if (a && /^[A-Za-z]$/.test(a)) {
      shelf = a.toUpperCase();
      shelfStartIdx = i;
    }
    if (!shelf) continue;

    if (!(SHELF_LETTERS as readonly string[]).includes(shelf)) {
      if (!reportedShelves.has(shelf)) {
        reportedShelves.add(shelf);
        issues.push({
          id: `unknown_shelf:${shelf}`,
          kind: 'unknown_shelf',
          severity: 'error',
          subject: `Полка ${shelf}`,
          message: `Буква полки «${shelf}» вне диапазона A–M, строки пропущены.`,
          nameKey: null,
          addresses: [],
          cells: [at(shelfStartIdx, 0)],
        });
      }
      continue;
    }
    const shelfLetter = shelf as ShelfLetter;

    for (const b of blocks) {
      const rawNameValue = row[b.nameCol];
      const rawName =
        typeof rawNameValue === 'string'
          ? rawNameValue
          : typeof rawNameValue === 'number'
            ? String(rawNameValue)
            : null;
      const name = rawName ? cleanName(rawName) : '';
      const qtyValue = row[b.qtyCol];
      const qtyCellText = asText(qtyValue);

      if (!name) {
        if (qtyCellText) {
          push(
            'qty_without_name',
            'warning',
            `Кол-во без наименования`,
            `В ячейке ${at(i, b.qtyCol)} указано «${qtyCellText}», но наименование пустое.`,
            null,
            at(i, b.qtyCol),
          );
        }
        continue;
      }

      // № позиции: в норме 1..32; если пусто — считаем по смещению внутри полки
      const slotText = asText(row[b.slotCol]);
      let slot = Number(slotText);
      if (!Number.isInteger(slot)) {
        slot = i - shelfStartIdx + 1;
        push(
          'slot_missing',
          'warning',
          name,
          `Нет номера позиции в ${at(i, b.slotCol)}; принят ${slot} по порядку строки.`,
          null,
          at(i, b.slotCol),
        );
      }
      if (slot < 1 || slot > SLOTS_PER_SHELF) {
        push(
          'slot_out_of_range',
          'error',
          name,
          `Номер позиции ${slot} вне диапазона 1–${SLOTS_PER_SHELF}, строка пропущена.`,
          null,
          at(i, b.slotCol),
        );
        continue;
      }

      const address = formatAddress(b.rack, shelfLetter, slot);
      if (seen.has(address)) {
        push(
          'duplicate_address',
          'error',
          name,
          `Адрес ${address} встречается повторно; вторая запись пропущена.`,
          address,
          at(i, b.nameCol),
        );
        continue;
      }
      seen.add(address);

      let qtyRaw: string | null = null;
      let qtyMin: number | null = null;
      let qtyMax: number | null = null;
      let unit: string | null = null;
      if (typeof qtyValue === 'number' && Number.isFinite(qtyValue)) {
        qtyRaw = String(qtyValue);
        qtyMin = qtyMax = qtyValue;
      } else if (qtyCellText) {
        qtyRaw = qtyCellText;
        const q = parseQty(qtyCellText);
        if (q) {
          qtyMin = q.min;
          qtyMax = q.max;
          unit = q.unit;
          if (q.min !== q.max) {
            push(
              'qty_range',
              'info',
              name,
              `Количество «${qtyCellText}» задано диапазоном; в суммах учитывается как ${q.min}–${q.max}.`,
              address,
              at(i, b.qtyCol),
            );
          }
        } else {
          push(
            'qty_unparsed',
            'error',
            name,
            `Количество «${qtyCellText}» не распознано.`,
            address,
            at(i, b.qtyCol),
          );
        }
      } else {
        push(
          'qty_missing',
          'warning',
          name,
          `Не указано количество в ${at(i, b.qtyCol)}.`,
          address,
          at(i, b.qtyCol),
        );
      }

      if (rawName && /[\r\n]/.test(rawName.trim())) {
        push(
          'multiline_name',
          'info',
          name,
          'Наименование было многострочным (серийные номера и т.п.); переносы заменены пробелами.',
          address,
          at(i, b.nameCol),
        );
      }

      positions.push({
        address,
        rack: b.rack,
        shelf: shelfLetter,
        slot,
        boxLabel: asText(row[b.boxCol]),
        name,
        nameKey: normalizeText(name),
        qtyRaw,
        qtyMin,
        qtyMax,
        unit,
        src: {
          sheet: SHEET.stock,
          nameCell: at(i, b.nameCol),
          qtyCell: qtyCellText ? at(i, b.qtyCol) : null,
          slotCell: at(i, b.slotCol),
          boxCell: asText(row[b.boxCol]) ? at(i, b.boxCol) : null,
        },
      });
    }
  }

  positions.sort(
    (x, y) =>
      x.rack - y.rack ||
      SHELF_LETTERS.indexOf(x.shelf) - SHELF_LETTERS.indexOf(y.shelf) ||
      x.slot - y.slot,
  );
  return positions;
}

/** Серии подряд идущих одинаковых позиций (имя + количество) длиной ≥ 3. */
function detectDuplicateSeries(positions: Position[], issues: Issue[]): void {
  const groups = new Map<string, Position[]>();
  for (const p of positions) {
    const key = `${p.rack}-${p.shelf}`;
    const list = groups.get(key);
    if (list) list.push(p);
    else groups.set(key, [p]);
  }
  for (const list of groups.values()) {
    let i = 0;
    while (i < list.length) {
      let j = i;
      while (
        j + 1 < list.length &&
        list[j + 1].slot === list[j].slot + 1 &&
        list[j + 1].nameKey === list[i].nameKey &&
        list[j + 1].qtyRaw === list[i].qtyRaw
      ) {
        j++;
      }
      const len = j - i + 1;
      if (len >= 3) {
        const run = list.slice(i, j + 1);
        issues.push({
          id: `duplicate_series:${run[0].address}`,
          kind: 'duplicate_series',
          severity: 'info',
          subject: run[0].name,
          message: `Серия из ${len} одинаковых позиций подряд (${run[0].qtyRaw ?? 'без кол-ва'}): ${run[0].address} … ${run[len - 1].address}. Каждая считается отдельной единицей хранения — проверьте, не одна ли это позиция.`,
          nameKey: null,
          addresses: run.map((p) => p.address),
          cells: run.map((p) => p.src.nameCell),
        });
      }
      i = j + 1;
    }
  }
}

/* ───────────────────────── Лист «Номенклатура» ───────────────────────── */

function parseCatalog(ws: XLSX.WorkSheet, issues: Issue[]): CatalogItem[] {
  const { rows, r0, c0 } = readRows(ws);
  const at = (i: number, j: number) => XLSX.utils.encode_cell({ r: i + r0, c: j + c0 });

  const headerIdx = rows.slice(0, 6).findIndex((r) => r.some((c) => asText(c) === 'Наименование материалов'));
  const header = headerIdx >= 0 ? rows[headerIdx] : (rows[0] ?? []);
  const nameCol = Math.max(
    0,
    header.findIndex((c) => /наименован/i.test(asText(c) ?? '')),
  );
  const barcodeCol = header.findIndex((c) => /штр?их-?\s*код/i.test(asText(c) ?? ''));
  if (barcodeCol < 0) {
    throw new Error('Лист «Номенклатура»: не найдена колонка «Штрих-код».');
  }

  const selectedHeaders = [header[nameCol], header[barcodeCol]].map(asText);
  if (selectedHeaders.some((value) => value !== null && header.filter((cell) => asText(cell) === value).length > 1)) {
    throw new Error('Duplicate required headers on the nomenclature sheet.');
  }

  const items: CatalogItem[] = [];
  const barcodeSeen = new Map<string, number>();
  let category: string | null = null;

  for (let i = Math.max(headerIdx, 0) + 1; i < rows.length; i++) {
    const row = rows[i];
    const name = asText(row[nameCol]);
    if (!name) continue;

    const rawBarcode = row[barcodeCol];
    // Если Excel отдал штрихкод числом, ведущие нули потеряны — добиваем до 6 знаков (формат файла: 006517).
    const barcode = typeof rawBarcode === 'number'
      ? String(rawBarcode).padStart(6, '0')
      : asText(rawBarcode)?.replace(/\s+/g, '') ?? null;

    if (!barcode) {
      if (normalizeText(name) !== 'итого') category = name;
      continue;
    }

    let id = barcode;
    const dupRow = barcodeSeen.get(barcode);
    if (dupRow !== undefined) {
      id = `${barcode}#${i + r0 + 1}`;
      issues.push({
        id: `duplicate_barcode:${barcode}:${i}`,
        kind: 'duplicate_barcode',
        severity: 'warning',
        subject: name,
        message: `Штрихкод ${barcode} уже встречался в строке ${dupRow}.`,
        nameKey: null,
        addresses: [],
        cells: [at(i, barcodeCol)],
      });
    } else {
      barcodeSeen.set(barcode, i + r0 + 1);
    }

    const cleaned = cleanName(name);
    items.push({
      id,
      barcode,
      name: cleaned,
      nameKey: normalizeText(cleaned),
      category,
      cell: at(i, nameCol),
    });
  }
  return items;
}

/* ───────────────────────── Лист «Описание склада» ───────────────────────── */

interface RackDescription {
  model: string | null;
  depthMm: number;
  widthMm: number;
}

/** Ищет строки вида: 1 | Стеллаж Металл-Пакс | 600х1000. */
function parseRackDescriptions(ws: XLSX.WorkSheet | null): Map<number, RackDescription> {
  const result = new Map<number, RackDescription>();
  if (!ws) return result;
  const { rows } = readRows(ws);
  for (const row of rows) {
    for (let j = 0; j < row.length - 1; j++) {
      const n = row[j];
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > RACK_COUNT) continue;
      const title = asText(row[j + 1]);
      if (!title || !/стеллаж/i.test(title)) continue;
      const dims = /(\d+)\s*[хxX×*]\s*(\d+)/i.exec(asText(row[j + 2]) ?? '');
      if (!dims) continue;
      const a = Number(dims[1]);
      const b = Number(dims[2]);
      result.set(n, {
        model: title.replace(/^стеллаж\s*/i, '').trim() || null,
        // «600х1000»: большая сторона — ширина полки, меньшая — глубина
        widthMm: Math.max(a, b),
        depthMm: Math.min(a, b),
      });
      break;
    }
  }
  return result;
}

/* ───────────────────────── Точка входа ───────────────────────── */

export function parseWorkbook(
  buffer: ArrayBuffer,
  fileName: string,
  source: 'default' | 'upload',
): ParsedWorkbook {
  assertXlsxBuffer(buffer);
  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(new Uint8Array(buffer), { type: 'array' });
  } catch {
    throw new Error('The .xlsx file is damaged or has an invalid ZIP format.');
  }

  const stockSheet = findSheet(wb, SHEET.stock);
  if (!stockSheet) throw new Error(`В книге нет листа «${SHEET.stock}».`);
  const catalogSheet = findSheet(wb, SHEET.catalog);
  if (!catalogSheet) throw new Error(`В книге нет листа «${SHEET.catalog}».`);

  const issues: Issue[] = [];
  const positions = parseStock(stockSheet, issues);
  detectDuplicateSeries(positions, issues);
  const catalog = parseCatalog(catalogSheet, issues);

  // Стеллажи: размеры из «Описание склада», остальные — по умолчанию
  const descriptions = parseRackDescriptions(findSheet(wb, SHEET.description));
  const racks: RackSpec[] = [];
  const undescribed: number[] = [];
  for (let n = 1; n <= RACK_COUNT; n++) {
    const d = descriptions.get(n);
    if (!d) undescribed.push(n);
    racks.push({
      number: n,
      model: d?.model ?? null,
      depthMm: d?.depthMm ?? DEFAULT_RACK_DEPTH_MM,
      widthMm: d?.widthMm ?? DEFAULT_RACK_WIDTH_MM,
      heightCm: DEFAULT_RACK_HEIGHT_CM,
      described: Boolean(d),
    });
  }
  if (undescribed.length > 0) {
    issues.push({
      id: 'rack_dims_missing',
      kind: 'rack_dims_missing',
      severity: 'info',
      subject: `Стеллажи без размеров: ${undescribed.map((n) => String(n).padStart(2, '0')).join(', ')}`,
      message: `На листе «${SHEET.description}» нет размеров для этих стеллажей. Приняты ${DEFAULT_RACK_DEPTH_MM}×${DEFAULT_RACK_WIDTH_MM} мм и высота ${DEFAULT_RACK_HEIGHT_CM} см.`,
      nameKey: null,
      addresses: [],
      cells: [],
    });
  }

  // Индексы
  const byAddress = Object.create(null) as Record<string, Position>;
  const addressesByNameKey = Object.create(null) as Record<string, string[]>;
  for (const p of positions) {
    byAddress[p.address] = p;
    (addressesByNameKey[p.nameKey] ??= []).push(p.address);
  }
  const catalogById = Object.create(null) as Record<string, CatalogItem>;
  for (const c of catalog) catalogById[c.id] = c;

  // Нечёткое сопоставление: по одному разу на уникальное наименование
  const catalogTokens: CatalogTokens[] = catalog.map((c) => ({
    id: c.id,
    tokens: tokenizeForMatch(c.name),
  }));
  const baseMatches = Object.create(null) as Record<string, BaseMatch>;
  for (const [nameKey, addresses] of Object.entries(addressesByNameKey)) {
    const candidates = rankCandidates(tokenizeForMatch(nameKey), catalogTokens);
    const best = candidates[0]?.score ?? 0;
    const ambiguousTopMatch = candidates.length > 1 && candidates[0]?.score === candidates[1]?.score;
    const status = best >= MATCH_AUTO_THRESHOLD && !ambiguousTopMatch
      ? 'auto'
      : best >= MATCH_SUGGEST_THRESHOLD ? 'suggested' : 'none';
    baseMatches[nameKey] = { status, candidates };

    const first = byAddress[addresses[0]];
    const kind: IssueKind =
      status === 'none' ? 'no_match' : status === 'suggested' ? 'weak_match' : 'auto_match';
    const message =
      status === 'none'
        ? `Нет подходящей строки в номенклатуре (${addresses.length} поз.). Выберите вручную и подтвердите связь.`
        : status === 'suggested'
          ? `Похожая строка найдена, но уверенности мало (${Math.round(best * 100)}%). Проверьте и подтвердите связь.`
          : `Связано автоматически (${Math.round(best * 100)}%). При необходимости подтвердите или замените.`;
    issues.push({
      id: `${kind}:${nameKey}`,
      kind,
      severity: status === 'auto' ? 'info' : 'warning',
      subject: first.name,
      message,
      nameKey,
      addresses,
      cells: addresses.map((a) => byAddress[a].src.nameCell),
    });
  }

  issues.sort(
    (x, y) =>
      severityOrder(x.severity) - severityOrder(y.severity) ||
      x.kind.localeCompare(y.kind) ||
      (x.addresses[0] ?? '').localeCompare(y.addresses[0] ?? ''),
  );

  const metaSheet = wb.Sheets['WMS_META'];
  const metaRows = metaSheet
    ? XLSX.utils.sheet_to_json<unknown[]>(metaSheet, { header: 1, defval: null })
    : [];
  const metaVersion = metaRows[0]?.[0];
  const hasEmbeddedHistory = metaVersion === 'WMS_EXPORT_V1' || metaVersion === 'WMS_EXPORT_V2';
  const fingerprint = metaVersion === 'WMS_EXPORT_V2' && typeof metaRows[0]?.[1] === 'string' && metaRows[0][1]
    ? metaRows[0][1]
    : workbookFingerprint(wb);
  const embeddedEvents = hasEmbeddedHistory
    ? metaRows.slice(1).map((row, index) => {
        if (typeof row[0] !== 'string') throw new Error(`Повреждена запись истории WMS_META, строка ${index + 2}.`);
        try {
          const event = parseEmbeddedEvent(JSON.parse(row[0]));
          if (!event) {
            throw new Error('неверная структура события');
          }
          return event;
        } catch {
          throw new Error(`Не удалось прочитать историю WMS_META, строка ${index + 2}. Книга не загружена, чтобы не потерять историю.`);
        }
      })
    : [];

  // Реестр оборудования: отдельный скрытый лист, формат WMS_META не затрагивается.
  const equipmentSheet = wb.Sheets['WMS_EQUIPMENT'];
  const equipmentRows = equipmentSheet
    ? XLSX.utils.sheet_to_json<unknown[]>(equipmentSheet, { header: 1, defval: null })
    : [];
  const hasEmbeddedEquipment = equipmentRows[0]?.[0] === 'WMS_EQUIPMENT_V1';
  const embeddedEquipmentFingerprint = hasEmbeddedEquipment && typeof equipmentRows[0]?.[1] === 'string'
    ? equipmentRows[0][1]
    : null;
  const embeddedEquipment: EquipmentDevice[] = hasEmbeddedEquipment
    ? equipmentRows.slice(1).map((row, index) => {
        if (typeof row[0] !== 'string') throw new Error(`Повреждена запись реестра WMS_EQUIPMENT, строка ${index + 2}.`);
        try {
          return parseEquipmentDevice(JSON.parse(row[0]));
        } catch {
          throw new Error(`Не удалось прочитать реестр оборудования WMS_EQUIPMENT, строка ${index + 2}. Книга не загружена, чтобы не потерять данные.`);
        }
      })
    : [];

  return {
    sourceBuffer: buffer.slice(0),
    embeddedEvents,
    hasEmbeddedHistory,
    embeddedEquipment,
    hasEmbeddedEquipment,
    embeddedEquipmentFingerprint,
    fingerprint,
    fileName,
    source,
    importedAt: Date.now(),
    racks,
    positions,
    byAddress,
    addressesByNameKey,
    catalog,
    catalogById,
    baseMatches,
    issues,
    stats: {
      positions: positions.length,
      uniqueNames: Object.keys(addressesByNameKey).length,
      catalogItems: catalog.length,
      occupiedRacks: new Set(positions.map((p) => p.rack)).size,
    },
  };
}
