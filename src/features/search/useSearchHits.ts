import { useDeferredValue, useMemo } from 'react';
import { useWarehouseStore } from '../../store/warehouseStore';
import type { SearchHit } from '../../shared/lib/searchIndex';

const NO_HITS: SearchHit[] = [];

/**
 * Результаты поиска по текущему запросу из стора. Хук вызывают и строка поиска,
 * и фасад стеллажа: запрос хранится один раз, а результат — производное от него.
 *
 * useDeferredValue: поле ввода обновляется мгновенно, а тяжёлый пересчёт результатов
 * React может отложить, если печатают быстро.
 */
export function useSearchHits(): SearchHit[] {
  const index = useWarehouseStore((s) => s.searchIndex);
  const query = useWarehouseStore((s) => s.query);
  const deferredQuery = useDeferredValue(query);

  return useMemo(() => (index ? index.search(deferredQuery) : NO_HITS), [index, deferredQuery]);
}
