const nf1 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const nf0 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const nfQty = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 6 });

const finite = (value: number, format: Intl.NumberFormat): string =>
  Number.isFinite(value) ? format.format(value) : '—';

export function formatCm(value: number): string {
  return finite(value, nf1);
}

export function formatInt(value: number): string {
  return finite(value, nf0);
}

export function formatQuantity(value: number): string {
  return finite(value, nfQty);
}

export function formatDate(value: number | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString('ru-RU') : '—';
}

export function formatDateTime(value: number | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString('ru-RU') : '—';
}

export function userErrorMessage(error: unknown, fallback = 'Не удалось обработать файл. Проверьте данные и повторите попытку.'): string {
  if (!(error instanceof Error)) return fallback;
  const message = error.message.trim();
  if (
    message.length === 0 || message.length > 400 || !/[А-Яа-яЁё]/u.test(message)
    || /\b(?:NaN|undefined)\b|\[object object\]/iu.test(message)
    || /(?:^|\n)\s*(?:at\s|error:)/iu.test(message)
    || /(?:[a-z]:[\\/]|\\\\[^\\/\s]+[\\/]|file:\/\/|\bnode_modules\b|\b(?:debug|traceback|stack trace)\b)/iu.test(message)
    || /(?:^|[\s("'«:=])\/[^\s/]+/u.test(message)
  ) return fallback;
  return message;
}

export function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export interface QtySum {
  min: number;
  max: number;
  /** сколько позиций без распознанного количества */
  unknown: number;
}

export function formatRange(min: number, max: number): string {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return '—';
  return min === max ? formatQuantity(min) : `${formatQuantity(min)}–${formatQuantity(max)}`;
}
