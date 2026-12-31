import * as XLSX from 'xlsx';
import { strToU8, strFromU8, unzipSync, zipSync } from 'fflate';
import { formatAddress } from './address';
import type { Position } from './types';
import type { EquipmentDevice } from './equipment';
import { EVENT_LABEL, REASON_LABEL, type DerivedPosition, type WarehouseEvent } from './events';

const META_SHEET = 'WMS_META';
const JOURNAL_SHEET = 'Журнал_операций';
const EQUIPMENT_SHEET = 'WMS_EQUIPMENT';

function xmlEscape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function columnNumber(ref: string): number {
  let n = 0;
  for (const ch of ref.replace(/\d/g, '')) n = n * 26 + ch.charCodeAt(0) - 64;
  return n;
}

function cellXml(ref: string, value: string | number, style = ''): string {
  const styleAttr = style ? ` s="${style}"` : '';
  if (typeof value === 'number' && Number.isFinite(value)) {
    return `<c r="${ref}"${styleAttr}><v>${value}</v></c>`;
  }
  const text = xmlEscape(String(value));
  return `<c r="${ref}"${styleAttr} t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`;
}

function setCell(xml: string, ref: string, value: string | number | null, styles: Map<number, string>): string {
  const escaped = ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const existing = new RegExp(`<c\\b(?=[^>]*\\br="${escaped}")([^>]*?)(?:\\s*/>|>([\\s\\S]*?)</c>)`);
  const match = existing.exec(xml);
  let style = '';
  if (match) {
    style = /\bs="(\d+)"/.exec(match[1] ?? '')?.[1] ?? '';
  } else {
    const col = columnNumber(ref);
    style = styles.get(col) ?? '';
  }
  const replacement = value === null
    ? `<c r="${ref}"${style ? ` s="${style}"` : ''}/>`
    : cellXml(ref, value, style);
  if (match) return xml.slice(0, match.index) + replacement + xml.slice(match.index + match[0].length);

  const rowNo = Number(/\d+$/.exec(ref)?.[0]);
  const rowRe = new RegExp(`<row\\b(?=[^>]*\\br="${rowNo}")([^>]*?)>([\\s\\S]*?)</row>`);
  const row = rowRe.exec(xml);
  if (!row) throw new Error(`В исходной книге отсутствует строка ${rowNo} (${ref}).`);
  const body = row[2] ?? '';
  const cellRe = /<c\b[^>]*\br="([A-Z]+)\d+"[^>]*(?:\/>|>[\s\S]*?<\/c>)/g;
  let insertAt = body.length;
  for (const cell of body.matchAll(cellRe)) {
    if (columnNumber(cell[1] ?? 'A') > columnNumber(ref)) {
      insertAt = cell.index ?? body.length;
      break;
    }
  }
  const nextBody = body.slice(0, insertAt) + replacement + body.slice(insertAt);
  return xml.slice(0, row.index) + row[0].replace(body, nextBody) + xml.slice(row.index + row[0].length);
}

function getStockCellMap(buffer: ArrayBuffer): Map<string, { nameCell: string; qtyCell: string }> {
  const wb = XLSX.read(new Uint8Array(buffer), { type: 'array' });
  const sheet = wb.Sheets['Sklad'];
  if (!sheet) throw new Error('В исходной книге нет листа «Sklad».');
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null, blankrows: true });
  const range = XLSX.utils.decode_range(sheet['!ref'] ?? 'A1');
  const text = (value: unknown) => typeof value === 'string' ? value.trim() : null;
  const headerIdx = rows.findIndex((row) => row.some((value) => text(value) === 'Наименование'));
  if (headerIdx < 1) throw new Error('Не найдена строка заголовков листа «Sklad».');
  const header = rows[headerIdx] ?? [];
  const rackRow = rows[headerIdx - 1] ?? [];
  const blocks: { rack: number; nameCol: number; qtyCol: number; slotCol: number }[] = [];
  const nameCols = header.flatMap((value, col) => text(value) === 'Наименование' ? [col] : []);
  nameCols.forEach((nameCol, index) => {
    const left = index === 0 ? 0 : nameCols[index - 1]! + 1;
    const right = nameCols[index + 1] ?? header.length;
    const columnFor = (label: string, fallback: number) => {
      const candidates = header.flatMap((value, col) => col >= left && col < right && text(value) === label ? [col] : []);
      return candidates.sort((a, b) => Math.abs(a - nameCol) - Math.abs(b - nameCol))[0] ?? fallback;
    };
    const boxCol = columnFor('Коробка', nameCol - 2);
    const slotCol = columnFor('№', nameCol - 1);
    const qtyCol = columnFor('Кол', nameCol + 1);
    const rack = [rackRow[boxCol], ...rackRow.slice(left, right)].map(Number)
      .find((value) => Number.isInteger(value) && value > 0);
    if (rack !== undefined) blocks.push({ rack, nameCol, qtyCol, slotCol });
  });
  const result = new Map<string, { nameCell: string; qtyCell: string }>();
  let shelf = '';
  let shelfStartIdx = headerIdx + 1;
  for (let row = headerIdx + 1; row < rows.length; row++) {
    const first = rows[row]?.[0];
    if (typeof first === 'string' && /^[A-M]$/i.test(first.trim())) {
      shelf = first.trim().toUpperCase();
      shelfStartIdx = row;
    }
    if (!shelf) continue;
    for (const block of blocks) {
      const rawSlot = rows[row]?.[block.slotCol];
      let slot = rawSlot === null || rawSlot === undefined || rawSlot === '' ? NaN : Number(rawSlot);
      if (!Number.isInteger(slot)) slot = row - shelfStartIdx + 1;
      if (slot < 1 || slot > 32) continue;
      const address = formatAddress(block.rack, shelf, slot);
      if (result.has(address)) continue;
      result.set(address, {
        nameCell: XLSX.utils.encode_cell({ r: row + range.s.r, c: block.nameCol + range.s.c }),
        qtyCell: XLSX.utils.encode_cell({ r: row + range.s.r, c: block.qtyCol + range.s.c }),
      });
    }
  }
  return result;
}

function styleMapFromXml(xml: string): Map<number, string> {
  const styles = new Map<number, string>();
  for (const match of xml.matchAll(/<c\b([^>]*)\br="([A-Z]+)\d+"[^>]*(?:\/>|>)/g)) {
    const col = columnNumber(match[2] ?? 'A');
    const style = /\bs="(\d+)"/.exec(match[1] ?? '')?.[1];
    if (style && !styles.has(col)) styles.set(col, style);
  }
  return styles;
}

function worksheetXml(rows: readonly (readonly (string | number)[])[]): string {
  const body = rows.map((row, r) => {
    const cells = row.map((value, c) => cellXml(`${XLSX.utils.encode_col(c)}${r + 1}`, value)).join('');
    return `<row r="${r + 1}">${cells}</row>`;
  }).join('');
  const lastCol = Math.max(0, ...rows.map((row) => row.length - 1));
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${XLSX.utils.encode_col(lastCol)}${Math.max(1, rows.length)}"/><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><sheetData>${body}</sheetData><autoFilter ref="A1:${XLSX.utils.encode_col(lastCol)}${Math.max(1, rows.length)}"/></worksheet>`;
}

function ensureSheet(files: Record<string, Uint8Array>, name: string, xml: string, state?: string): void {
  const workbook = strFromU8(files['xl/workbook.xml']!);
  const rels = strFromU8(files['xl/_rels/workbook.xml.rels']!);
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const existing = new RegExp(`<sheet\\b(?=[^>]*\\bname="${escapedName}")[^>]*>`).exec(workbook);
  let target: string;
  if (existing) {
    const rid = /\br:id="([^"]+)"/.exec(existing[0])?.[1];
    const relation = rid ? new RegExp(`<Relationship\\b(?=[^>]*\\bId="${rid}")[^>]*/>`).exec(rels)?.[0] : null;
    const path = relation ? /\bTarget="([^"]+)"/.exec(relation)?.[1] : null;
    if (!path) throw new Error(`Не удалось определить путь листа «${name}».`);
    target = path.startsWith('/') ? path.slice(1) : `xl/${path.replace(/^\.\//, '')}`;
    files[target] = strToU8(xml);
    if (state) {
      const updated = existing[0].replace(/\sstate="[^"]*"/, '').replace(/\s*\/>$/, ` state="${state}"/>`);
      files['xl/workbook.xml'] = strToU8(workbook.replace(existing[0], updated));
    }
    return;
  }

  const sheetNumbers = Object.keys(files).map((path) => /^xl\/worksheets\/sheet(\d+)\.xml$/.exec(path)?.[1]).filter(Boolean).map(Number);
  const sheetNo = Math.max(0, ...sheetNumbers) + 1;
  const ridNumbers = [...rels.matchAll(/\bId="rId(\d+)"/g)].map((m) => Number(m[1]));
  const rid = `rId${Math.max(0, ...ridNumbers) + 1}`;
  const sheetIds = [...workbook.matchAll(/\bsheetId="(\d+)"/g)].map((m) => Number(m[1]));
  const sheetId = Math.max(0, ...sheetIds) + 1;
  target = `xl/worksheets/sheet${sheetNo}.xml`;
  files[target] = strToU8(xml);
  const entry = `<sheet name="${xmlEscape(name)}" sheetId="${sheetId}"${state ? ` state="${state}"` : ''} r:id="${rid}"/>`;
  files['xl/workbook.xml'] = strToU8(workbook.replace('</sheets>', `${entry}</sheets>`));
  files['xl/_rels/workbook.xml.rels'] = strToU8(rels.replace('</Relationships>',
    `<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${sheetNo}.xml"/></Relationships>`));
  const contentTypes = strFromU8(files['[Content_Types].xml']!);
  files['[Content_Types].xml'] = strToU8(contentTypes.replace('</Types>',
    `<Override PartName="/xl/worksheets/sheet${sheetNo}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`));
}

function getSheetPath(files: Record<string, Uint8Array>, name: string): string {
  const workbook = strFromU8(files['xl/workbook.xml']!);
  const rels = strFromU8(files['xl/_rels/workbook.xml.rels']!);
  const sheet = [...workbook.matchAll(/<sheet\b[^>]*>/g)].map((match) => match[0])
    .find((entry) => entry.includes(`name="${name}"`));
  const rid = sheet ? /\br:id="([^"]+)"/.exec(sheet)?.[1] : null;
  const relation = rid ? [...rels.matchAll(/<Relationship\b[^>]*\/>/g)].map((match) => match[0])
    .find((entry) => entry.includes(`Id="${rid}"`)) : null;
  const target = relation ? /\bTarget="([^"]+)"/.exec(relation)?.[1] : null;
  if (!target) throw new Error(`Не удалось найти лист «${name}» в книге.`);
  return target.startsWith('/') ? target.slice(1) : `xl/${target}`;
}

function journalRows(events: readonly WarehouseEvent[]): (string | number)[][] {
  const rows: (string | number)[][] = [[
    '№', 'Дата и время', 'Операция', 'Оператор', 'Откуда', 'Куда / ячейка',
    'Товар', 'Кол-во / Δ', 'План', 'Факт', 'Расхождение', 'Основание / сессия', 'Комментарий', 'ID события',
  ]];
  events.forEach((event, index) => {
    const head = [index + 1, new Date(event.ts).toLocaleString('ru-RU'), EVENT_LABEL[event.type], event.operator];
    const note = event.note ?? '';
    switch (event.type) {
      case 'RECEIVE': rows.push([...head, '', event.to, event.item.name, event.quantity, '', '', '', event.docRef ?? '', note, event.id]); break;
      case 'MOVE': rows.push([...head, event.from, event.to, event.itemName, event.quantity, '', '', '', '', note, event.id]); break;
      case 'ISSUE': rows.push([...head, event.at, event.recipient ?? '', event.itemName, event.quantity, '', '', '', [event.docRef, event.sessionId].filter(Boolean).join(' · '), note, event.id]); break;
      case 'ADJUST': rows.push([...head, '', event.at, event.itemName, event.delta, '', '', '', REASON_LABEL[event.reason], note, event.id]); break;
      case 'INVENTORY': rows.push([...head, '', event.at, event.itemName, '', event.plan, event.fact, event.fact - event.plan, event.sessionId ?? '', note, event.id]); break;
    }
  });
  return rows;
}

export function buildUpdatedWorkbook(
  sourceBuffer: ArrayBuffer,
  sourcePositions: readonly Position[],
  positions: readonly DerivedPosition[],
  events: readonly WarehouseEvent[],
  fingerprint = '',
  devices?: readonly EquipmentDevice[],
): ArrayBuffer {
  const files = unzipSync(new Uint8Array(sourceBuffer));
  const stockPath = getSheetPath(files, 'Sklad');
  let stockXml = strFromU8(files[stockPath]!);
  const cells = getStockCellMap(sourceBuffer);
  const styles = styleMapFromXml(stockXml);
  const baseByAddress = new Map(sourcePositions.map((position) => [position.address, position]));
  const unitByName = new Map<string, string>();
  for (const source of sourcePositions) {
    if (source.unit && !unitByName.has(source.name)) unitByName.set(source.name, source.unit);
  }
  const effectiveByAddress = new Map(positions.map((position) => [position.address, position]));
  const isUnchanged = (position: DerivedPosition, source: Position | undefined) =>
    Boolean(source && position.touchedBy === null && position.name === source.name &&
      Math.abs(position.quantity - (source.qtyMin ?? 0)) < 1e-9);

  // Не трогаем неизменённые ячейки: так сохраняются исходные диапазоны, единицы и оформление.
  for (const source of sourcePositions) {
    const current = effectiveByAddress.get(source.address);
    if (current && isUnchanged(current, source)) continue;
    const cell = cells.get(source.address);
    if (!cell) throw new Error(`В исходной сетке нет адреса ${source.address}.`);
    stockXml = setCell(stockXml, cell.nameCell, null, styles);
    stockXml = setCell(stockXml, cell.qtyCell, null, styles);
  }

  for (const position of positions) {
    const source = baseByAddress.get(position.address);
    if (isUnchanged(position, source)) continue;
    const cell = cells.get(position.address);
    if (!cell) throw new Error(`В исходной сетке нет адреса ${position.address}.`);
    stockXml = setCell(stockXml, cell.nameCell, position.name, styles);
    const unit = source?.name === position.name ? source.unit : unitByName.get(position.name) ?? null;
    const quantity: string | number = unit ? `${position.quantity}${unit}` : position.quantity;
    stockXml = setCell(stockXml, cell.qtyCell, quantity, styles);
  }
  files[stockPath] = strToU8(stockXml);

  ensureSheet(files, JOURNAL_SHEET, worksheetXml(journalRows(events)));
  const metaRows = [['WMS_EXPORT_V2', fingerprint], ...events.map((event) => [JSON.stringify(event)])];
  ensureSheet(files, META_SHEET, worksheetXml(metaRows), 'veryHidden');

  // Реестр оборудования — отдельный скрытый лист: формат WMS_META (WMS_EXPORT_V2) не меняется.
  // Лист перезаписывается даже при пустом реестре, чтобы удалённые карточки не «воскресали»
  // из старой книги-источника. Если devices не передан (legacy-вызов), лист источника не трогаем.
  if (devices) {
    const equipmentRows = [
      ['WMS_EQUIPMENT_V1', fingerprint],
      ...devices.map((device) => [JSON.stringify(device)]),
    ];
    ensureSheet(files, EQUIPMENT_SHEET, worksheetXml(equipmentRows), 'veryHidden');
  }

  const output = zipSync(files, { level: 6 });
  return output.buffer.slice(output.byteOffset, output.byteOffset + output.byteLength) as ArrayBuffer;
}
