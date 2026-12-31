import { create } from 'zustand';
import { parseCanonicalAddress as parseAddress } from '../domain/address';
import type { DerivedPosition } from '../domain/events';
import type { ItemLink, ParsedWorkbook, ResolvedMatch } from '../domain/types';
import { assertXlsxBuffer, parseWorkbook } from '../ingest/parseWorkbook';
import type { PositionIndex } from '../shared/lib/searchIndex';
import { deriveFrom } from './derive';
import { useOperationsStore } from './operationsStore';
import { useEquipmentStore } from './equipmentStore';
import { userErrorMessage } from '../shared/lib/format';
import { loadLinks, loadWorkbook, saveLinks, saveWorkbook, type LinkMap } from './persistence';

export type Tab = 'warehouse' | 'equipment' | 'operations' | 'analytics' | 'report';

export interface Notice {
  kind: 'info' | 'error';
  text: string;
}

interface WarehouseState {
  /* ── данные ── */
  status: 'idle' | 'loading' | 'ready' | 'error';
  importing: boolean;
  notice: Notice | null;
  parsed: ParsedWorkbook | null;
  links: LinkMap;

  /* ── производное (пересчитывается в одном set вместе с источником) ── */
  matchByNameKey: Record<string, ResolvedMatch>;
  staleLinkKeys: string[];
  searchIndex: PositionIndex | null;

  /* ── актуальный снимок с учётом журнала операций ── */
  effectivePositions: DerivedPosition[];
  effectiveByAddress: Map<string, DerivedPosition[]>;

  /* ── UI ── */
  tab: Tab;
  query: string;
  selectedRack: number;
  selectedAddress: string | null;
  /** nameKey, по которому отфильтрован отчёт качества (переход из карточки позиции) */
  reportFocus: string | null;

  /* ── действия ── */
  init: () => Promise<void>;
  importFile: (file: File) => Promise<void>;
  confirmLink: (nameKey: string, catalogId: string) => void;
  removeLink: (nameKey: string) => void;
  pruneStaleLinks: () => void;
  dismissNotice: () => void;
  setTab: (tab: Tab) => void;
  setQuery: (query: string) => void;
  selectRack: (rack: number) => void;
  /** Выбрать ячейку: переключает стеллаж и вкладку «Склад» */
  selectAddress: (address: string | null) => void;
  setReportFocus: (nameKey: string | null) => void;
  /** Из карточки позиции → отчёт, отфильтрованный по этому наименованию */
  openReportFor: (nameKey: string) => void;
}

const JOURNAL_MISMATCH_TEXT =
  'Журнал операций не привязан к этой книге или относится к другой исходной книге. События сохранены, но не применяются. Загрузите исходную книгу журнала, подтвердите привязку на вкладке «Операции» после проверки или очистите журнал.';
const EQUIPMENT_MISMATCH_TEXT =
  'Реестр оборудования относится к другой исходной книге. Карточки сохранены, но операции с устройствами заблокированы. Загрузите исходную книгу реестра, подтвердите привязку на вкладке «Оборудование» или очистите реестр.';

interface RegistryBinding {
  journal: boolean;
  equipment: boolean;
}

async function prepareRegistries(parsed: ParsedWorkbook): Promise<RegistryBinding> {
  const operations = useOperationsStore.getState();
  const equipment = useEquipmentStore.getState();
  await Promise.all([operations.hydrate(), equipment.hydrate()]);
  let journal: boolean;
  if (parsed.hasEmbeddedHistory) {
    journal = await operations.restoreEmbeddedHistory(parsed.embeddedEvents, parsed.fingerprint);
  } else {
    journal = await operations.bindToWorkbook(parsed.fingerprint);
  }
  const equipmentOk = await equipment.bindToWorkbook(
    parsed.fingerprint,
    parsed.hasEmbeddedEquipment ? parsed.embeddedEquipment : null,
    parsed.hasEmbeddedEquipment ? parsed.embeddedEquipmentFingerprint : undefined,
  );
  return { journal, equipment: equipmentOk };
}

function bindingNotice(binding: RegistryBinding): Notice | null {
  if (binding.journal && binding.equipment) return null;
  if (!binding.journal && !binding.equipment) {
    return { kind: 'error', text: `${JOURNAL_MISMATCH_TEXT} ${EQUIPMENT_MISMATCH_TEXT}` };
  }
  return { kind: 'error', text: binding.journal ? EQUIPMENT_MISMATCH_TEXT : JOURNAL_MISMATCH_TEXT };
}

function errorText(e: unknown): string {
  return userErrorMessage(e);
}

/** Выбор интерфейса после применения книги: старый адрес и его 3D-маршрут больше не актуальны. */
export function workbookUiState(parsed: { positions: readonly { rack: number }[] }) {
  return {
    selectedRack: parsed.positions[0]?.rack ?? 1,
    selectedAddress: null,
    query: '',
    reportFocus: null,
  }
}

/** Состояние после успешного разбора книги: данные + производное + сброс UI-выбора. */
function applied(parsed: ParsedWorkbook, links: LinkMap) {
  return {
    ...deriveFrom(parsed, links),
    parsed,
    links,
    status: 'ready' as const,
    ...workbookUiState(parsed),
  };
}

export const useWarehouseStore = create<WarehouseState>()((set, get) => ({
  status: 'idle',
  importing: false,
  notice: null,
  parsed: null,
  links: {},
  matchByNameKey: {},
  staleLinkKeys: [],
  searchIndex: null,
  effectivePositions: [],
  effectiveByAddress: new Map(),
  tab: 'warehouse',
  query: '',
  selectedRack: 1,
  selectedAddress: null,
  reportFocus: null,

  init: async () => {
    // React.StrictMode в dev вызывает эффекты дважды — защищаемся от двойной загрузки
    if (get().status !== 'idle') return;
    set({ status: 'loading' });

    const links = await loadLinks();
    await useOperationsStore.getState().hydrate();
    try {
      // 1) ранее загруженный пользователем файл
      const saved = await loadWorkbook();
      if (saved) {
        let parsed: ParsedWorkbook | null = null;
        try {
          parsed = parseWorkbook(saved.buffer, saved.fileName, 'upload');
        } catch (e) {
          console.warn('Сохранённая книга не разобралась, берём sklad.xlsx из public/', e);
        }
        if (parsed) {
          const binding = await prepareRegistries(parsed);
          set({
            ...applied(parsed, links),
            notice: bindingNotice(binding),
          });
          return;
        }
      }

      // 2) дефолтный файл из public/ (не сохраняем: при замене файла в public/ он подхватится сам)
      const res = await fetch(`${import.meta.env.BASE_URL}sklad.xlsx`);
      if (!res.ok) throw new Error(`public/sklad.xlsx не найден (HTTP ${res.status}).`);
      const buffer = await res.arrayBuffer();
      assertXlsxBuffer(buffer);
      const parsed = parseWorkbook(buffer, 'sklad.xlsx', 'default');
      const binding = await prepareRegistries(parsed);
      set({
        ...applied(parsed, links),
        notice: bindingNotice(binding),
      });
    } catch (e) {
      set({
        status: 'error',
        links,
        notice: { kind: 'error', text: `${errorText(e)} Положите sklad.xlsx в public/ или загрузите файл кнопкой.` },
      });
    }
  },

  importFile: async (file) => {
    if (get().importing) return;
    set({ importing: true, notice: null });
    try {
      const buffer = await file.arrayBuffer();
      const parsed = parseWorkbook(buffer, file.name, 'upload');
      const binding = await prepareRegistries(parsed);
      if (!binding.journal) {
        throw new Error('Эта книга не совпадает с исходной книгой журнала. Старые события сохранены и не применены. Чтобы загрузить новую книгу, очистите журнал. Чтобы продолжить с текущей книгой, подтвердите привязку журнала на вкладке «Операции».');
      }
      if (!binding.equipment) {
        throw new Error('Эта книга не совпадает с исходной книгой реестра оборудования. Карточки сохранены. Чтобы загрузить новую книгу, очистите реестр. Чтобы продолжить с текущей книгой, подтвердите привязку реестра на вкладке «Оборудование».');
      }
      await saveWorkbook({ fileName: file.name, buffer, savedAt: Date.now() });
      set({
        ...applied(parsed, get().links),
        importing: false,
        notice: {
          kind: 'info',
          text: `Загружен «${file.name}»: позиций ${parsed.stats.positions}, записей номенклатуры ${parsed.stats.catalogItems}.`,
        },
      });
    } catch (e) {
      // предыдущие данные остаются на месте
      set({ importing: false, notice: { kind: 'error', text: `Не удалось загрузить файл: ${errorText(e)}` } });
    }
  },

  confirmLink: (nameKey, catalogId) => {
    const { parsed, links } = get();
    if (!parsed) return;
    const link: ItemLink = { nameKey, catalogId, confirmedAt: Date.now() };
    const next: LinkMap = { ...links, [nameKey]: link };
    set({ links: next, ...deriveFrom(parsed, next) });
    void saveLinks(next);
  },

  removeLink: (nameKey) => {
    const { parsed, links } = get();
    if (!parsed || !links[nameKey]) return;
    const next: LinkMap = { ...links };
    delete next[nameKey];
    set({ links: next, ...deriveFrom(parsed, next) });
    void saveLinks(next);
  },

  pruneStaleLinks: () => {
    const { parsed, links, staleLinkKeys } = get();
    if (!parsed || staleLinkKeys.length === 0) return;
    const next: LinkMap = { ...links };
    for (const key of staleLinkKeys) delete next[key];
    set({ links: next, ...deriveFrom(parsed, next) });
    void saveLinks(next);
  },

  dismissNotice: () => set({ notice: null }),
  setTab: (tab) => set({ tab }),
  setQuery: (query) => set({ query }),
  selectRack: (rack) => set({ selectedRack: rack }),

  selectAddress: (address) => {
    if (!address) {
      set({ selectedAddress: null });
      return;
    }
    const parsedAddress = parseAddress(address);
    set({
      selectedAddress: address,
      tab: 'warehouse',
      ...(parsedAddress ? { selectedRack: parsedAddress.rack } : {}),
    });
  },

  setReportFocus: (nameKey) => set({ reportFocus: nameKey }),
  openReportFor: (nameKey) => set({ reportFocus: nameKey, tab: 'report' }),
}));
