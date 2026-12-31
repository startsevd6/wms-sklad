import { readFileSync } from 'node:fs';
import * as XLSX from 'xlsx';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { applyEvents } from '../src/domain/events';
import { adaptPositions } from '../src/domain/positionAdapter';
import { buildUpdatedWorkbook } from '../src/domain/exportXlsx';
import { SHEET } from '../src/domain/constants';
import { parseWorkbook } from '../src/features/import/parseWorkbook';

const sourceBytes = readFileSync(new URL('./fixtures/sklad.xlsx', import.meta.url));
const source = sourceBytes.buffer.slice(sourceBytes.byteOffset, sourceBytes.byteOffset + sourceBytes.byteLength) as ArrayBuffer;
const sourceBook = XLSX.read(new Uint8Array(source), { type: 'array' });

function bufferOf(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

describe('устойчивость импорта и экспорта XLSX', () => {
  it('отклоняет не-ZIP, обрезанный ZIP и книги без обязательных листов', () => {
    expect(() => parseWorkbook(bufferOf(new TextEncoder().encode('<html>error</html>')), 'html.xlsx', 'upload'))
      .toThrow(/zip/i);

    const bytes = new Uint8Array(source);
    expect(() => parseWorkbook(bufferOf(bytes.slice(0, 40)), 'truncated.xlsx', 'upload')).toThrow();

    const noStock = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(noStock, sourceBook.Sheets[SHEET.catalog]!, SHEET.catalog);
    expect(() => parseWorkbook(XLSX.write(noStock, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer, 'no-stock.xlsx', 'upload'))
      .toThrow(/Sklad/);

    const noCatalog = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(noCatalog, sourceBook.Sheets[SHEET.stock]!, SHEET.stock);
    expect(() => parseWorkbook(XLSX.write(noCatalog, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer, 'no-catalog.xlsx', 'upload'))
      .toThrow(/Номенклатура/);
  });

  it('отклоняет дубли обязательных заголовков номенклатуры', () => {
    const duplicateBook = XLSX.read(new Uint8Array(source), { type: 'array' });
    const catalog = duplicateBook.Sheets[SHEET.catalog]!;
    const rows = XLSX.utils.sheet_to_json<unknown[]>(catalog, { header: 1, defval: null });
    const header = [...rows[0]!];
    header.push(header[1]);
    const replacement = XLSX.utils.aoa_to_sheet([header, ...rows.slice(1)]);
    duplicateBook.Sheets[SHEET.catalog] = replacement;
    const duplicate = XLSX.write(duplicateBook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
    expect(() => parseWorkbook(duplicate, 'duplicate-headers.xlsx', 'upload')).toThrow();
  });

  it('сохраняет строки с формульными префиксами как inline string после экспорта', () => {
    const prefixes = ['=', '+', '-', '@'];
    const suspicious = prefixes.map((prefix, index) => `${prefix}calc-${index}&<`);
    const parsed = parseWorkbook(source, 'source.xlsx', 'upload');
    const base = applyEvents(adaptPositions(parsed.positions, undefined, parsed.catalog), []).positions;
    const changedAddresses = new Set(base.slice(0, suspicious.length).map((position) => position.address));
    let changed = 0;
    const updated = base.map((position) => {
      if (!changedAddresses.has(position.address)) return position;
      const name = suspicious[changed++];
      return { ...position, name: name!, touchedBy: 'test' };
    });
    const events = suspicious.map((value, index) => ({
      id: `formula-prefix-${index}`,
      ts: index + 1,
      operator: 'test',
      type: 'ISSUE' as const,
      at: parsed.positions[0]!.address,
      itemKey: parsed.positions[0]!.nameKey,
      itemName: value,
      quantity: 1,
      recipient: value,
      note: value,
    }));

    const output = buildUpdatedWorkbook(source, parsed.positions, updated, events, parsed.fingerprint);
    const files = unzipSync(new Uint8Array(output));
    const outputBook = XLSX.read(new Uint8Array(output), { type: 'array' });
    const stockXmlPath = `xl/worksheets/sheet${outputBook.SheetNames.indexOf(SHEET.stock) + 1}.xml`;
    const stockXml = strFromU8(files[stockXmlPath]!);
    expect(stockXml).toContain('t="inlineStr"');
    expect(stockXml).not.toContain('<f>');

    const exportedNames = XLSX.utils.sheet_to_json<unknown[]>(outputBook.Sheets[SHEET.stock]!, { header: 1, defval: null }).flat();
    for (const value of suspicious) expect(exportedNames).toContain(value);
    const journalName = outputBook.SheetNames.find((name) => !sourceBook.SheetNames.includes(name) && name !== 'WMS_META');
    expect(journalName).toBeDefined();
    const journal = XLSX.utils.sheet_to_json<unknown[]>(outputBook.Sheets[journalName!]!, { header: 1, defval: null }).flat();
    for (const value of suspicious) expect(journal).toContain(value);
    const journalXml = strFromU8(files[`xl/worksheets/sheet${outputBook.SheetNames.indexOf(journalName!) + 1}.xml`]!);
    expect(journalXml).not.toContain('<f>');
    expect(parseWorkbook(output, 'roundtrip.xlsx', 'upload').byAddress[parsed.positions[0]!.address]?.name).toBe(suspicious[0]);
  });

  it('сохраняет стили, объединения и встроенные изображения при точечной правке XML', () => {
    const parsed = parseWorkbook(source, 'sklad.xlsx', 'upload');
    const base = applyEvents(adaptPositions(parsed.positions, undefined, parsed.catalog), []).positions;
    const first = base[0]!;
    const updated = base.map((position) => position.address === first.address
      ? { ...position, name: `${position.name} edited`, touchedBy: 'test' }
      : position);
    const output = buildUpdatedWorkbook(source, parsed.positions, updated, [], parsed.fingerprint);
    const originalZip = unzipSync(new Uint8Array(source));
    const outputZip = unzipSync(new Uint8Array(output));

    expect(outputZip['xl/styles.xml']).toBeDefined();
    expect(Array.from(outputZip['xl/styles.xml']!)).toEqual(Array.from(originalZip['xl/styles.xml']!));
    const stockPath = `xl/worksheets/sheet${sourceBook.SheetNames.indexOf(SHEET.stock) + 1}.xml`;
    const originalStockXml = strFromU8(originalZip[stockPath]!);
    const outputStockXml = strFromU8(outputZip[stockPath]!);
    const styleOf = (xml: string, ref: string) => {
      const start = xml.indexOf(`<c r="${ref}"`);
      if (start < 0) return null;
      const end = xml.indexOf('>', start);
      return /\bs="(\d+)"/.exec(xml.slice(start, end))?.[1] ?? null;
    };
    const editedCell = parsed.positions[0]!.src.nameCell;
    expect(styleOf(outputStockXml, editedCell)).toBe(styleOf(originalStockXml, editedCell));
    const mergedSheets = Object.keys(originalZip).filter((path) =>
      path.startsWith('xl/worksheets/') && strFromU8(originalZip[path]!).includes('<mergeCells'),
    );
    expect(mergedSheets.length).toBeGreaterThan(0);
    for (const path of mergedSheets) {
      const originalXml = strFromU8(originalZip[path]!);
      const outputXml = strFromU8(outputZip[path]!);
      expect(outputXml.match(/<mergeCells\b[\s\S]*?<\/mergeCells>/)?.[0])
        .toBe(originalXml.match(/<mergeCells\b[\s\S]*?<\/mergeCells>/)?.[0]);
    }
    const images = Object.keys(originalZip).filter((path) => path.startsWith('xl/media/'));
    expect(images.length).toBeGreaterThan(0);
    for (const path of images) {
      expect(Array.from(outputZip[path]!)).toEqual(Array.from(originalZip[path]!));
    }
  });
});
