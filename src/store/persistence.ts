import { get as idbGet, set as idbSet } from 'idb-keyval';
import type { ItemLink } from '../domain/types';

const WORKBOOK_KEY = 'wms:workbook:v1';
const LINKS_KEY = 'wms:item-links:v1';

export interface SavedWorkbook {
  fileName: string;
  buffer: ArrayBuffer;
  savedAt: number;
}

export type LinkMap = Record<string, ItemLink>;

/**
 * Все функции «глотают» ошибки IndexedDB (приватный режим, квоты):
 * без хранилища приложение остаётся рабочим, просто ничего не запоминает.
 */
export async function loadWorkbook(): Promise<SavedWorkbook | null> {
  try {
    const saved = await idbGet<unknown>(WORKBOOK_KEY);
    if (typeof saved !== 'object' || saved === null) return null;
    const candidate = saved as Partial<SavedWorkbook>;
    return typeof candidate.fileName === 'string'
      && candidate.buffer instanceof ArrayBuffer
      && typeof candidate.savedAt === 'number'
      ? candidate as SavedWorkbook
      : null;
  } catch {
    return null;
  }
}

export async function saveWorkbook(saved: SavedWorkbook): Promise<void> {
  try {
    await idbSet(WORKBOOK_KEY, saved);
  } catch (e) {
    console.warn('Не удалось сохранить книгу в IndexedDB', e);
  }
}

export async function loadLinks(): Promise<LinkMap> {
  try {
    const saved = await idbGet<unknown>(LINKS_KEY);
    if (typeof saved !== 'object' || saved === null || Array.isArray(saved)) return {};
    return Object.fromEntries(Object.entries(saved).filter(([key, value]) => {
      if (typeof value !== 'object' || value === null) return false;
      const link = value as Partial<ItemLink>;
      return typeof key === 'string' && typeof link.nameKey === 'string' && link.nameKey === key
        && typeof link.catalogId === 'string' && typeof link.confirmedAt === 'number';
    })) as LinkMap;
  } catch {
    return {};
  }
}

export async function saveLinks(links: LinkMap): Promise<void> {
  try {
    await idbSet(LINKS_KEY, links);
  } catch (e) {
    console.warn('Не удалось сохранить связки в IndexedDB', e);
  }
}
