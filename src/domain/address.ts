import { SHELF_LETTERS, type ShelfLetter } from './constants';
import {
  err,
  ok,
  type Address,
  type AddressLimits,
  type AddressString,
  type Result,
} from './model';

/** Размерность УЧЁТНОЙ сетки: стеллажи 01–14, полки A–M, позиции 1–32 (физическая 3D-геометрия — в layout.json). */
export const DEFAULT_LIMITS: AddressLimits = {
  racks: 14,
  shelves: SHELF_LETTERS.length,
  positions: 32,
};

/**
 * Кириллические «двойники» латинских букв. В Excel букву полки легко набрать русской раскладкой
 * («А» вместо «A»), и без этой таблицы `04-А-07` и `04-A-07` стали бы разными адресами.
 */
const CYRILLIC_TO_LATIN: Readonly<Record<string, string>> = {
  А: 'A',
  В: 'B',
  С: 'C',
  Е: 'E',
  Н: 'H',
  К: 'K',
  М: 'M',
};

export function isShelfLetter(value: string): value is ShelfLetter {
  return (SHELF_LETTERS as readonly string[]).includes(value);
}

/** Приводит ввод к букве полки A–M или возвращает null. Принимает `a`, `А` (кириллица), ` b `. */
export function normalizeShelf(raw: unknown, limits: AddressLimits = DEFAULT_LIMITS): ShelfLetter | null {
  if (typeof raw !== 'string') return null;
  const upper = raw.trim().toUpperCase();
  const letter = CYRILLIC_TO_LATIN[upper] ?? upper;
  if (!isShelfLetter(letter)) return null;
  return shelfIndex(letter) < limits.shelves ? letter : null;
}

/** A → 0 (верхняя полка), M → 12 (нижняя). */
export function shelfIndex(shelf: ShelfLetter): number {
  return SHELF_LETTERS.indexOf(shelf);
}

export function formatRackCode(rack: number): string {
  return String(rack).padStart(2, '0');
}

/** `{rack: 4, shelf: 'A', position: 7}` → `04-A-07`. */
export function formatAddress(address: Address): AddressString;
export function formatAddress(rack: number, shelf: string, slot: number): AddressString;
export function formatAddress(
    addressOrRack: Address | number,
    shelf?: string,
    slot?: number,
): AddressString {
  if (typeof addressOrRack === 'number') {
    return `${formatRackCode(addressOrRack)}-${shelf}-${String(slot).padStart(2, '0')}` as AddressString;
  }
  return `${formatRackCode(addressOrRack.rack)}-${addressOrRack.shelf}-${String(addressOrRack.position).padStart(2, '0')}` as AddressString;
}

export interface AddressError {
  readonly code: 'FORMAT' | 'RACK_RANGE' | 'SHELF_RANGE' | 'POSITION_RANGE';
  readonly message: string;
}

/**
 * Разбирает адрес из строки. Допускает варианты, которые реально встречаются на практике:
 * `04-A-07`, `4-a-7`, `04 A 07`, `04A07`, `04.А.07` (с кириллической «А»).
 */
export function parseAddress(input: string, limits: AddressLimits = DEFAULT_LIMITS): Result<Address, AddressError> {
  const match = /^\s*(\d{1,2})\s*[-./\s]?\s*([A-Za-zА-Яа-я])\s*[-./\s]?\s*(\d{1,2})\s*$/.exec(input);
  if (!match) {
    return err({ code: 'FORMAT', message: `Адрес «${input}» не похож на формат 04-A-07` });
  }
  const rack = Number(match[1]);
  const shelf = normalizeShelf(match[2], limits);
  const position = Number(match[3]);

  if (rack < 1 || rack > limits.racks) {
    return err({ code: 'RACK_RANGE', message: `Стеллаж ${rack} вне диапазона 1–${limits.racks}` });
  }
  if (!shelf) {
    const last = SHELF_LETTERS[limits.shelves - 1];
    return err({ code: 'SHELF_RANGE', message: `Полка «${match[2]}» вне диапазона A–${last}` });
  }
  if (position < 1 || position > limits.positions) {
    return err({ code: 'POSITION_RANGE', message: `Позиция ${position} вне диапазона 1–${limits.positions}` });
  }
  return ok({ rack, shelf, position });
}

/** Сравнение для сортировки: стеллаж → полка (сверху вниз) → позиция. */
export function compareAddresses(a: Address, b: Address): number {
  return a.rack - b.rack || shelfIndex(a.shelf) - shelfIndex(b.shelf) || a.position - b.position;
}

export function isSameShelf(a: Address, b: Address): boolean {
  return a.rack === b.rack && a.shelf === b.shelf;
}

export interface ParsedAddress {
  rack: number;
  shelf: ShelfLetter;
  slot: number;
}

/** Разбирает адрес в простой объект `{ rack, shelf, slot }` для компонентов UI. */
export function parseCanonicalAddress(input: string): ParsedAddress | null {
  const res = parseAddress(input);
  if (!res.ok) return null;
  return {
    rack: res.value.rack,
    shelf: res.value.shelf,
    slot: res.value.position,
  };
}
