const nf1 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const nf0 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });

export function formatCm(value: number): string {
  return nf1.format(value);
}

export function formatInt(value: number): string {
  return nf0.format(value);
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
  return min === max ? formatInt(min) : `${formatInt(min)}–${formatInt(max)}`;
}
