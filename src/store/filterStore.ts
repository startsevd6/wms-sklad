import {useMemo} from 'react';
import {create} from 'zustand';
import {
  EMPTY_FILTERS,
  matchesFilters,
  type LinkFilter,
  type PositionFilters,
  type PositionLike,
} from '../domain/analytics';

interface FilterState {
  filters: PositionFilters;
  setRack: (rack: string | null) => void;
  setLink: (link: LinkFilter) => void;
  setCategory: (category: string | null) => void;
  reset: () => void;
}

export const useFilterStore = create<FilterState>()((set) => ({
  filters: EMPTY_FILTERS,
  setRack: (rack) => set((s) => ({filters: {...s.filters, rack}})),
  setLink: (link) => set((s) => ({filters: {...s.filters, link}})),
  setCategory: (category) => set((s) => ({filters: {...s.filters, category}})),
  reset: () => set({filters: EMPTY_FILTERS}),
}));

/** Подписываемся на примитивы, а не на объект filters: меньше лишних рендеров. */
export function usePositionPredicate(): (p: PositionLike) => boolean {
  const rack = useFilterStore((s) => s.filters.rack);
  const link = useFilterStore((s) => s.filters.link);
  const category = useFilterStore((s) => s.filters.category);
  return useMemo(
    () => (p: PositionLike) => matchesFilters(p, {rack, link, category}),
    [rack, link, category],
  );
}

export const useFiltersActive = (): boolean =>
  useFilterStore((s) => s.filters.rack !== null || s.filters.link !== 'all' || s.filters.category !== null);