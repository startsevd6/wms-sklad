import { describe, expect, it } from 'vitest';
import { createPositionIndex } from '../src/features/search/searchIndex';
import type { PositionLike } from '../src/domain/analytics';
import type { ParsedWorkbook } from '../src/domain/types';

const parsed = {
  positions: [],
  catalogById: {
    'cat-1': { id: 'cat-1', barcode: '998877', name: 'Switch Alpha', nameKey: 'switch alpha', category: 'Network', cell: 'A1' },
  },
} as unknown as ParsedWorkbook;

const current: PositionLike[] = [{
  id: 'evt-r1',
  address: '04-A-07',
  rack: '04',
  shelf: 'A',
  slot: 7,
  name: 'Switch Alpha',
  barcode: '998877',
  quantity: 3,
  nomenclatureId: 'cat-1',
  category: 'Network',
}];

describe('search index with effective positions', () => {
  const index = createPositionIndex(parsed, {}, current);

  it('finds positions added by warehouse events by their name', () => {
    expect(index.search('Switch')).toEqual([{ address: '04-A-07', score: expect.any(Number) }]);
  });

  it('finds event positions by barcode', () => {
    expect(index.search('998877').map((hit) => hit.address)).toEqual(['04-A-07']);
  });

  it('finds event positions by address', () => {
    expect(index.search('04-A-07').map((hit) => hit.address)).toEqual(['04-A-07']);
  });

  it('does not return positions absent from the effective snapshot', () => {
    expect(index.search('Removed')).toEqual([]);
  });
});
