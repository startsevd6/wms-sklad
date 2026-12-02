import { memo, useMemo, type KeyboardEvent } from 'react';
import { SHELF_A_IS_TOP, SHELF_LETTERS, SLOTS_PER_SHELF, type ShelfLetter } from '../../domain/constants';
import { formatAddress, parseCanonicalAddress as parseAddress } from '../../domain/address';
import type { DerivedPosition } from '../../domain/events';
import { physicalLayout } from '../../config/physicalLayout';
import { useSearchHits } from '../search/useSearchHits';
import { useWarehouseStore } from '../../store/warehouseStore';

interface CellProps {
  address: string;
  filled: boolean;
  hit: boolean;
  selected: boolean;
  /** наименование без подтверждённой/автоматической связки с номенклатурой */
  unlinked: boolean;
  label: string;
  onSelect: (address: string) => void;
}

/**
 * memo: из 416 ячеек при выборе меняются максимум две. Все пропсы — примитивы
 * или стабильная функция из стора, поэтому остальные ячейки не перерисовываются.
 */
const Cell = memo(function Cell({ address, filled, hit, selected, unlinked, label, onSelect }: CellProps) {
  const cls = [
    'cell',
    filled ? 'cell--filled' : 'cell--empty',
    hit ? 'cell--hit' : '',
    selected ? 'cell--selected' : '',
    filled && unlinked ? 'cell--unlinked' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button
      type="button"
      tabIndex={-1}
      className={cls}
      aria-label={label}
      aria-pressed={selected}
      title={label}
      onClick={() => onSelect(address)}
    />
  );
});

interface RowModel {
  shelf: ShelfLetter;
  /** Есть ли такой уровень на физическом стеллаже (в layout.json). false — полка только в учёте. */
  physical: boolean;
  cells: { address: string; slot: number; pos: DerivedPosition | null }[];
  filledCount: number;
}

const MOVES: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

const SLOTS = Array.from({ length: SLOTS_PER_SHELF }, (_, i) => i + 1);

export function RackGrid({ rack }: { rack: number }) {
  const parsed = useWarehouseStore((s) => s.parsed);
  const effectiveByAddress = useWarehouseStore((s) => s.effectiveByAddress);
  const matchByNameKey = useWarehouseStore((s) => s.matchByNameKey);
  const selectedAddress = useWarehouseStore((s) => s.selectedAddress);
  const selectAddress = useWarehouseStore((s) => s.selectAddress);
  const hits = useSearchHits();

  const hitSet = useMemo(() => new Set(hits.map((h) => h.address)), [hits]);

  // Фасад показывает УЧЁТНУЮ сетку (все 13 полок A–M): данные заказчика не должны пропадать из-за
  // того, что на стеллаже физически меньше уровней. Какие полки есть в 3D — подсказываем в подписи строки.
  // Порядок строк сверху вниз (полка A — верхняя, пока SHELF_A_IS_TOP = true)
  const order = useMemo<ShelfLetter[]>(
    () => (SHELF_A_IS_TOP ? [...SHELF_LETTERS] : [...SHELF_LETTERS].reverse()),
    [],
  );
  const physicalShelves = useMemo(() => physicalLayout.physicalShelves(rack), [rack]);

  const rows = useMemo<RowModel[]>(() => {
    return order.map((shelf) => {
      const cells = SLOTS.map((slot) => {
        const address = formatAddress(rack, shelf, slot);
        return { address, slot, pos: effectiveByAddress.get(address)?.[0] ?? null };
      });
      return { shelf, physical: physicalShelves.includes(shelf), cells, filledCount: cells.filter((c) => c.pos).length };
    });
  }, [order, physicalShelves, effectiveByAddress, rack]);

  if (!parsed) return null;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const move = MOVES[e.key];
    if (!move) return;
    e.preventDefault();

    const current = selectedAddress ? parseAddress(selectedAddress) : null;
    const base = current && current.rack === rack ? current : { rack, shelf: order[0], slot: 1 };

    const rowIdx = Math.min(Math.max(order.indexOf(base.shelf) + move[1], 0), order.length - 1);
    const slot = Math.min(Math.max(base.slot + move[0], 1), SLOTS_PER_SHELF);
    selectAddress(formatAddress(rack, order[rowIdx], slot));
  };

  return (
    <div
      className="rack-grid"
      tabIndex={0}
      role="group"
      aria-label={`Фасад стеллажа ${String(rack).padStart(2, '0')}. Стрелки — перемещение по ячейкам`}
      onKeyDown={onKeyDown}
    >
      {/* линейка позиций */}
      <div className="rack-grid__corner" />
      {SLOTS.map((slot) => (
        <div key={slot} className="rack-grid__slot-num mono">
          {slot}
        </div>
      ))}
      <div className="rack-grid__corner" />

      {rows.map((row) => (
        <RowFragment
          key={row.shelf}
          row={row}
          hitSet={hitSet}
          selectedAddress={selectedAddress}
          matchByNameKey={matchByNameKey}
          onSelect={selectAddress}
        />
      ))}
    </div>
  );
}

interface RowFragmentProps {
  row: RowModel;
  hitSet: Set<string>;
  selectedAddress: string | null;
  matchByNameKey: Record<string, { status: string }>;
  onSelect: (address: string) => void;
}

function RowFragment({ row, hitSet, selectedAddress, matchByNameKey, onSelect }: RowFragmentProps) {
  return (
    <>
      <div
        className="rack-grid__shelf-label mono"
        style={row.physical ? undefined : { opacity: 0.5 }}
        title={row.physical ? undefined : `Уровень ${row.shelf} есть только в учёте (вне физической 3D-схемы)`}
      >
        {row.shelf}
      </div>
      {row.cells.map(({ address, pos }) => {
        const nameKey = (pos?.raw as { nameKey?: string } | undefined)?.nameKey;
        const status = nameKey ? matchByNameKey[nameKey]?.status : undefined;
        const label = pos ? `${address} · ${pos.name} · ${pos.quantity ?? 'нет кол-ва'}` : `${address} · пусто`;
        return (
          <Cell
            key={address}
            address={address}
            filled={pos !== null}
            hit={hitSet.has(address)}
            selected={address === selectedAddress}
            unlinked={status === 'none' || status === 'suggested'}
            label={label}
            onSelect={onSelect}
          />
        );
      })}
      <div className="rack-grid__shelf-count mono" title="Занято позиций на полке">
        {row.filledCount}/{SLOTS_PER_SHELF}
      </div>
    </>
  );
}
