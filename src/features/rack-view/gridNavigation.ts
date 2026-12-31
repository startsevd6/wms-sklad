import { formatAddress, parseCanonicalAddress } from '../../domain/address';
import type { ShelfLetter } from '../../domain/constants';
import { SLOTS_PER_SHELF } from '../../domain/constants';

const MOVES: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

export function moveRackAddress(
  rack: number,
  selectedAddress: string | null,
  key: string,
  shelfOrder: readonly ShelfLetter[],
): string | null {
  const move = MOVES[key];
  if (!move) return null;
  const current = selectedAddress ? parseCanonicalAddress(selectedAddress) : null;
  const base = current && current.rack === rack ? current : { rack, shelf: shelfOrder[0], slot: 1 };
  const row = Math.min(Math.max(shelfOrder.indexOf(base.shelf) + move[1], 0), shelfOrder.length - 1);
  const slot = Math.min(Math.max(base.slot + move[0], 1), SLOTS_PER_SHELF);
  return formatAddress(rack, shelfOrder[row], slot);
}

export const rackCellId = (address: string) => `rack-cell-${address}`;
