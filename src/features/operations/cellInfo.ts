import { checkAddress, type Snapshot } from '../../domain/events';

export interface CellInfo {
  addr: string | null;
  tone: 'idle' | 'ok' | 'warn' | 'err';
  text: string;
}

/** Что сказать пользователю про введённый адрес. itemKey задаётся для целевой ячейки. */
export function describeCell(snapshot: Snapshot, raw: string, itemKey?: string): CellInfo {
  if (!raw.trim()) return { addr: null, tone: 'idle', text: 'Формат: 04-A-07' };
  const addr = checkAddress(raw);
  if (!addr) {
    return { addr: null, tone: 'err', text: 'Некорректный адрес (стеллаж 01–14, полка A–M, ячейка 1–32)' };
  }
  const occ = snapshot.byAddress.get(addr) ?? [];
  if (occ.length === 0) return { addr, tone: 'ok', text: `${addr}: свободна` };
  const names = occ.map((p) => `${p.name} — ${p.quantity}`).join('; ');
  if (!itemKey) return { addr, tone: 'idle', text: `${addr}: ${names}` };
  if (occ.every((p) => p.itemKey === itemKey)) {
    return { addr, tone: 'warn', text: `${addr}: уже лежит этот товар (${names}), количество суммируется` };
  }
  return { addr, tone: 'err', text: `${addr}: занята — ${names}` };
}
