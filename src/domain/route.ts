export function formatMeters(cm: number): string {
  if (!Number.isFinite(cm)) return '— м';
  return `${new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(cm / 100)} м`;
}
