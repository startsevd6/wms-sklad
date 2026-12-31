import { get as idbGet, set as idbSet } from 'idb-keyval';

export function hasCrossTabLocks(): boolean {
  return typeof window !== 'undefined' && typeof navigator !== 'undefined' && Boolean(navigator.locks);
}

/** Serialize read/modify/write updates across tabs where the Web Locks API is available. */
export async function updateStored<T>(key: string, update: (current: T | undefined) => T): Promise<T> {
  const write = async () => {
    const value = update(await idbGet<T>(key));
    await idbSet(key, value);
    return value;
  };
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (locks) return locks.request(`wms-idb:${key}`, write);
  return write();
}
