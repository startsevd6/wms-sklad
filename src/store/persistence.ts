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
    return (await idbGet<SavedWorkbook>(WORKBOOK_KEY)) ?? null;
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
    return (await idbGet<LinkMap>(LINKS_KEY)) ?? {};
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
