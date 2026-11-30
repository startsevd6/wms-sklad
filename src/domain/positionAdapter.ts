import type {CatalogItem, Position, ResolvedMatch} from './types';
import {parseAddress, type PositionLike} from './analytics';

export interface AdaptContext {
  matchByNameKey?: Record<string, ResolvedMatch>;
  catalogById?: Map<string, CatalogItem>;
}

export function adaptPosition(p: Position, ctx?: AdaptContext): PositionLike {
  const addr = parseAddress(p.address);
  const match = ctx?.matchByNameKey?.[p.nameKey];
  const catalogId = match?.catalogId ?? null;
  const catItem = catalogId ? ctx?.catalogById?.get(catalogId) : undefined;

  return {
    id: p.address,
    rack: addr?.rack ?? String(p.rack).padStart(2, '0'),
    shelf: addr?.shelf ?? p.shelf,
    slot: addr?.slot ?? p.slot,
    name: p.name,
    barcode: catItem?.barcode ?? '',
    quantity: p.qtyMin ?? 0,
    nomenclatureId: catalogId,
    category: catItem?.category ?? null,
    raw: p,
  };
}

export function adaptPositions(
  positions: readonly Position[],
  matchByNameKey?: Record<string, ResolvedMatch>,
  catalog?: readonly CatalogItem[],
): PositionLike[] {
  const catalogById = catalog ? new Map(catalog.map((c) => [c.id, c])) : undefined;
  const ctx: AdaptContext = {matchByNameKey, catalogById};
  return positions.map((p) => adaptPosition(p, ctx));
}
