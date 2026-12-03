import * as XLSX from 'xlsx';
import {
  EPS,
  EVENT_LABEL,
  REASON_LABEL,
  type DerivedPosition,
  type WarehouseEvent,
} from './events';

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

function journalRow(e: WarehouseEvent, i: number): (string | number)[] {
  const head = [i + 1, new Date(e.ts).toLocaleString('ru-RU'), EVENT_LABEL[e.type], e.operator];
  const note = e.note ?? '';
  switch (e.type) {
    case 'RECEIVE':
      return [...head, '', e.to, e.item.name, e.quantity, '', '', '', e.docRef ?? '', note, e.id];
    case 'MOVE':
      return [...head, e.from, e.to, e.itemName, e.quantity, '', '', '', '', note, e.id];
    case 'ISSUE':
      return [...head, e.at, e.recipient ?? '', e.itemName, e.quantity, '', '', '', [e.docRef, e.sessionId].filter(Boolean).join(' · '), note, e.id];
    case 'ADJUST':
      return [...head, '', e.at, e.itemName, e.delta, '', '', '', REASON_LABEL[e.reason], note, e.id];
    case 'INVENTORY': {
      const diff = round6(e.fact - e.plan);
      return [...head, '', e.at, e.itemName, '', e.plan, e.fact, Math.abs(diff) > EPS ? diff : 0, e.sessionId ?? '', note, e.id];
    }
  }
}

export function buildWorkbook(
  positions: readonly DerivedPosition[],
  events: readonly WarehouseEvent[],
): XLSX.WorkBook {
  const sorted = [...positions].sort(
    (a, b) => (a.address < b.address ? -1 : a.address > b.address ? 1 : 0) || a.name.localeCompare(b.name, 'ru'),
  );

  const sklad: (string | number)[][] = [
    ['Адрес', 'Стеллаж', 'Полка', 'Ячейка', 'Наименование', 'Штрихкод', 'Количество', 'Номенклатура ID', 'Категория', 'Источник', 'Изменено операциями'],
    ...sorted.map((p) => [
      p.address, p.rack, p.shelf, p.slot, p.name, p.barcode, p.quantity,
      p.nomenclatureId ?? '', p.category ?? '',
      p.origin === 'excel' ? 'Excel' : 'Операция',
      p.touchedBy ? 'да' : '',
    ]),
  ];

  const journal: (string | number)[][] = [
    ['№', 'Дата и время', 'Операция', 'Оператор', 'Откуда', 'Куда / ячейка', 'Товар', 'Кол-во / Δ', 'План', 'Факт', 'Расхождение', 'Основание / сессия', 'Комментарий', 'ID события'],
    ...events.map(journalRow),
  ];

  const wsSklad = XLSX.utils.aoa_to_sheet(sklad);
  wsSklad['!cols'] = [10, 9, 7, 8, 48, 18, 12, 16, 18, 12, 18].map((wch) => ({ wch }));
  const wsJournal = XLSX.utils.aoa_to_sheet(journal);
  wsJournal['!cols'] = [5, 20, 16, 16, 10, 12, 44, 11, 8, 8, 12, 20, 28, 38].map((wch) => ({ wch }));

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, wsSklad, 'Sklad');
  XLSX.utils.book_append_sheet(wb, wsJournal, 'Журнал_операций');
  return wb;
}

export function downloadWorkbook(
  positions: readonly DerivedPosition[],
  events: readonly WarehouseEvent[],
  filename = 'sklad.xlsx',
): void {
  XLSX.writeFile(buildWorkbook(positions, events), filename, { compression: true });
}