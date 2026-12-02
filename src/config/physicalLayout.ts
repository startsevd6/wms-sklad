import layoutJson from './layout.json';
import { createPlacementResolver, type Placement } from '../domain/placement';

/**
 * Физическая раскладка помещения (layout.json) как резолвер для учётных адресов.
 * Единственное место, где учётная модель встречается с 3D-геометрией.
 */
export const physicalLayout = createPlacementResolver(layoutJson);

/** Есть ли и стеллаж, и полка адреса в физической 3D-схеме (01–09 × A–F). */
export const isIn3DLayout = (address: string): boolean => physicalLayout.isIn3DLayout(address);

export const classifyPlacement = (address: string): Placement => physicalLayout.classify(address);

/** Для `suggestSlot`: предлагать размещение только на полках, которые существуют физически. */
export const placeableShelvesOf = (rack: string): readonly string[] => physicalLayout.physicalShelves(rack);
