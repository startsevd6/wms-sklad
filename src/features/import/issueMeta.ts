import type { IssueKind, Severity } from '../../domain/types';

export const KIND_LABEL: Record<IssueKind, string> = {
  no_match: 'Нет связи с номенклатурой',
  weak_match: 'Слабое совпадение',
  auto_match: 'Автосвязка',
  qty_unparsed: 'Количество не распознано',
  qty_missing: 'Нет количества',
  qty_range: 'Количество диапазоном',
  qty_without_name: 'Количество без наименования',
  slot_missing: 'Нет номера позиции',
  slot_out_of_range: 'Номер позиции вне диапазона',
  duplicate_address: 'Дубль адреса',
  unknown_shelf: 'Неизвестная полка',
  rack_out_of_range: 'Неизвестный стеллаж',
  duplicate_series: 'Серия одинаковых позиций',
  multiline_name: 'Многострочное наименование',
  duplicate_barcode: 'Дубль штрихкода',
  rack_dims_missing: 'Нет размеров стеллажа',
};

export const SEVERITY_LABEL: Record<Severity, string> = {
  error: 'Ошибка',
  warning: 'Предупреждение',
  info: 'Инфо',
};
