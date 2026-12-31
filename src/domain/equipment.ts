// Реестр оборудования: поштучные карточки устройств + история изменений состояния.
// Модуль чистый: без React, Zustand, IndexedDB и DOM (кроме crypto для id).

import { checkAddress, EPS, type EventDraft, type WarehouseEvent } from './events';

export type EquipmentState = 'new' | 'working' | 'used' | 'issued' | 'repair' | 'faulty' | 'written_off' | 'unknown';

export const EQUIPMENT_STATES: { value: EquipmentState; label: string }[] = [
  { value: 'new', label: 'Новое' },
  { value: 'working', label: 'Исправно' },
  { value: 'used', label: 'Б/у' },
  { value: 'issued', label: 'Выдано / в эксплуатации' },
  { value: 'repair', label: 'На ремонте' },
  { value: 'faulty', label: 'Неисправно' },
  { value: 'written_off', label: 'Списано' },
  { value: 'unknown', label: 'Не проверено' },
];

export type EquipmentChangeSource = 'manual' | 'operation' | 'import';
export type EquipmentChangeAction = 'create' | 'update' | 'move' | 'issue' | 'write_off' | 'revert';

export const EQUIPMENT_ACTION_LABEL: Record<EquipmentChangeAction, string> = {
  create: 'Создание',
  update: 'Изменение',
  move: 'Перемещение',
  issue: 'Выдача',
  write_off: 'Списание',
  revert: 'Отмена операции',
};

/** Компактная JSON-сериализуемая запись истории карточки. */
export interface EquipmentChange {
  id: string;
  ts: number;
  source: EquipmentChangeSource;
  action: EquipmentChangeAction;
  /** id события журнала, если изменение вызвано складской операцией. */
  eventId?: string;
  operator?: string;
  fromAddress?: string | null;
  toAddress?: string | null;
  fromState?: EquipmentState;
  toState?: EquipmentState;
  fromIssuedTo?: string | null;
  toIssuedTo?: string | null;
  note?: string;
}

export interface EquipmentDevice {
  id: string;
  name: string;
  manufacturer: string;
  model: string;
  serialNumber: string;
  state: EquipmentState;
  address: string | null;
  catalogId: string | null;
  /** Кому передано устройство (заполняется при выдаче или вручную). */
  issuedTo: string | null;
  notes: string;
  createdAt: number;
  updatedAt: number;
  history: EquipmentChange[];
}

export type EquipmentDraft = Omit<EquipmentDevice, 'id' | 'createdAt' | 'updatedAt' | 'history'>;

export function normalizeSerialNumber(value: string): string {
  return value.normalize('NFC').replace(/\u00a0/g, ' ').trim().toLowerCase();
}

const SERIAL_CONFUSABLES: Record<string, string> = {
  а: 'a', в: 'b', е: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x',
};

function serialVisualKey(value: string): string {
  return [...normalizeSerialNumber(value)].map((character) => SERIAL_CONFUSABLES[character] ?? character).join('');
}

/** Returns another card whose serial differs only by Cyrillic/Latin lookalike letters. */
export function findSerialLookalike(
  serialNumber: string,
  devices: readonly EquipmentDevice[],
  editingId?: string,
): EquipmentDevice | null {
  const serial = normalizeSerialNumber(serialNumber);
  if (!serial) return null;
  const visualKey = serialVisualKey(serial);
  return devices.find((device) => device.id !== editingId
    && normalizeSerialNumber(device.serialNumber) !== serial
    && serialVisualKey(device.serialNumber) === visualKey) ?? null;
}

export function validateEquipment(
  draft: EquipmentDraft,
  devices: readonly EquipmentDevice[],
  editingId?: string,
): string | null {
  if (!draft.name.trim()) return 'Укажите наименование устройства.';
  const serial = normalizeSerialNumber(draft.serialNumber);
  if (serial && devices.some((device) =>
    device.id !== editingId && normalizeSerialNumber(device.serialNumber) === serial
  )) {
    return 'Устройство с таким серийным номером уже есть в реестре.';
  }
  return null;
}

function newChangeId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// ───────────────────────── Связь со складскими операциями ─────────────────────────

interface OperationEffect {
  sourceAddress: string | null;
  action: EquipmentChangeAction;
  address: string | null;
  state?: EquipmentState;
  issuedTo?: string | null;
}

/** Как операция меняет привязанные устройства. RECEIVE/INVENTORY/CORRECTION карточки не трогают. */
function effectOf(event: WarehouseEvent | EventDraft): OperationEffect | null {
  switch (event.type) {
    case 'MOVE':
      if (!event.deviceIds?.length) return null;
      return { sourceAddress: checkAddress(event.from), action: 'move', address: checkAddress(event.to) };
    case 'ISSUE':
      if (!event.deviceIds?.length) return null;
      return {
        sourceAddress: checkAddress(event.at), action: 'issue', address: null,
        state: 'issued', issuedTo: event.recipient?.trim() || null,
      };
    case 'ADJUST':
      if (event.reason !== 'WRITE_OFF' || !event.deviceIds?.length) return null;
      return { sourceAddress: checkAddress(event.at), action: 'write_off', address: null, state: 'written_off' };
    default:
      return null;
  }
}

/** Проверка выбранных устройств до записи события: существование, адрес и количество. */
export function validateOperationDevices(
  devices: readonly EquipmentDevice[],
  event: WarehouseEvent | EventDraft,
): string | null {
  const ids = 'deviceIds' in event ? event.deviceIds : undefined;
  if (!ids || ids.length === 0) return null;
  let source: string | null;
  let quantity: number;
  switch (event.type) {
    case 'MOVE': source = checkAddress(event.from); quantity = event.quantity; break;
    case 'ISSUE': source = checkAddress(event.at); quantity = event.quantity; break;
    case 'ADJUST':
      if (event.reason !== 'WRITE_OFF') return null;
      source = checkAddress(event.at); quantity = Math.abs(event.delta); break;
    default: return null;
  }
  if (!source) return 'Некорректный адрес ячейки для операции с устройствами.';
  for (const id of ids) {
    const device = devices.find((item) => item.id === id);
    if (!device) return 'Выбранное устройство не найдено в реестре — обновите страницу.';
    if (checkAddress(device.address ?? '') !== source) {
      const serial = device.serialNumber ? ` (${device.serialNumber})` : '';
      return `Устройство «${device.name}»${serial} не находится в ячейке ${source}.`;
    }
  }
  if (quantity > EPS && ids.length > quantity + EPS) {
    return `Выбрано устройств: ${ids.length}, а количество операции — ${quantity}. Отметьте не больше устройств, чем единиц товара.`;
  }
  return null;
}

/**
 * Применяет операцию к привязанным устройствам (event.deviceIds).
 * Меняются только устройства, которые действительно стоят в исходной ячейке операции.
 * Возвращает прежний массив, если изменений нет.
 */
export function applyOperationToDevices(
  devices: readonly EquipmentDevice[],
  event: WarehouseEvent,
  now: number = Date.now(),
): EquipmentDevice[] {
  const effect = effectOf(event);
  if (!effect || !effect.sourceAddress) return devices as EquipmentDevice[];
  if (effect.action === 'move' && !effect.address) return devices as EquipmentDevice[];
  const ids = new Set('deviceIds' in event ? event.deviceIds ?? [] : []);
  let changed = false;
  const next = devices.map((device) => {
    if (!ids.has(device.id)) return device;
    if (checkAddress(device.address ?? '') !== effect.sourceAddress) return device;
    changed = true;
    const state = effect.state ?? device.state;
    const issuedTo = effect.issuedTo !== undefined ? effect.issuedTo : device.issuedTo;
    const entry: EquipmentChange = {
      id: newChangeId(),
      ts: now,
      source: 'operation',
      action: effect.action,
      eventId: event.id,
      operator: event.operator,
      fromAddress: device.address,
      toAddress: effect.address,
      fromState: device.state,
      toState: state,
      fromIssuedTo: device.issuedTo,
      toIssuedTo: issuedTo,
      ...(event.note ? { note: event.note } : {}),
    };
    return {
      ...device,
      address: effect.address,
      state,
      issuedTo,
      updatedAt: now,
      history: [...device.history, entry],
    };
  });
  return changed ? next : (devices as EquipmentDevice[]);
}

/**
 * Откат операции («Отменить последнее» в журнале): возвращает адрес/состояние/передачу
 * из записи истории. Откатываем только если изменение этой операцией — последнее в карточке,
 * чтобы не затереть более свежие ручные правки.
 */
export function revertOperationOnDevices(
  devices: readonly EquipmentDevice[],
  eventId: string,
  now: number = Date.now(),
): EquipmentDevice[] {
  let changed = false;
  const next = devices.map((device) => {
    // Собираем активные изменения: запись revert снимает соответствующую операцию со стека.
    // Благодаря этому после отката B можно последовательно откатить предшествующую A.
    const active: EquipmentChange[] = [];
    for (const change of device.history) {
      if (change.source === 'operation' && change.action === 'revert') {
        const index = active.findLastIndex((item) =>
          item.source === 'operation' && item.eventId === change.eventId
        );
        if (index >= 0) active.splice(index, 1);
      } else {
        active.push(change);
      }
    }
    const last = active[active.length - 1];
    if (!last || last.source !== 'operation' || last.eventId !== eventId) return device;
    changed = true;
    const address = last.fromAddress ?? null;
    const state = last.fromState ?? device.state;
    const issuedTo = last.fromIssuedTo !== undefined ? last.fromIssuedTo : device.issuedTo;
    const entry: EquipmentChange = {
      id: newChangeId(),
      ts: now,
      source: 'operation',
      action: 'revert',
      eventId,
      operator: last.operator ?? '',
      fromAddress: device.address,
      toAddress: address,
      fromState: device.state,
      toState: state,
      fromIssuedTo: device.issuedTo,
      toIssuedTo: issuedTo,
      note: 'Отмена операции',
    };
    return { ...device, address, state, issuedTo, updatedAt: now, history: [...device.history, entry] };
  });
  return changed ? next : (devices as EquipmentDevice[]);
}

/** Записи истории для ручного создания/редактирования карточки. */
export function manualHistoryEntries(
  previous: EquipmentDevice | null,
  draft: EquipmentDraft,
  now: number = Date.now(),
  operator = '',
): EquipmentChange[] {
  if (!previous) {
    return [{
      id: newChangeId(), ts: now, source: 'manual', action: 'create',
      operator: operator.trim(),
      toAddress: draft.address, toState: draft.state, toIssuedTo: draft.issuedTo,
      note: 'Карточка создана',
    }];
  }
  const addressChanged = previous.address !== draft.address;
  const stateChanged = previous.state !== draft.state;
  const issuedChanged = previous.issuedTo !== draft.issuedTo;
  const cardChanged = addressChanged || stateChanged || issuedChanged
    || previous.name !== draft.name
    || previous.manufacturer !== draft.manufacturer
    || previous.model !== draft.model
    || previous.serialNumber !== draft.serialNumber
    || previous.catalogId !== draft.catalogId
    || previous.notes !== draft.notes;
  if (!cardChanged) return [];
  return [{
    id: newChangeId(), ts: now, source: 'manual', action: 'update',
    operator: operator.trim(),
    fromAddress: previous.address, toAddress: draft.address,
    fromState: previous.state, toState: draft.state,
    fromIssuedTo: previous.issuedTo, toIssuedTo: draft.issuedTo,
    note: 'Ручное изменение карточки',
  }];
}

// ───────────────────────── Разбор сериализованных карточек ─────────────────────────

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new Error(`поле «${field}» должно быть строкой`);
  return value;
}

function requireNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`поле «${field}» должно быть числом`);
  return value;
}

function optionalStringOrNull(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new Error(`поле «${field}» должно быть строкой или null`);
  return value;
}

const CHANGE_SOURCES: readonly string[] = ['manual', 'operation', 'import'];
const CHANGE_ACTIONS: readonly string[] = ['create', 'update', 'move', 'issue', 'write_off', 'revert'];

function parseChange(raw: unknown): EquipmentChange {
  if (typeof raw !== 'object' || raw === null) throw new Error('запись истории не является объектом');
  const obj = raw as Record<string, unknown>;
  if (['__proto__', 'constructor', 'prototype'].some((key) => Object.prototype.hasOwnProperty.call(obj, key))) {
    throw new Error('запись истории содержит недопустимое поле');
  }
  const source = requireString(obj.source, 'source');
  const action = requireString(obj.action, 'action');
  if (!CHANGE_SOURCES.includes(source)) throw new Error(`неизвестный источник изменения «${source}»`);
  if (!CHANGE_ACTIONS.includes(action)) throw new Error(`неизвестное действие «${action}»`);
  const entry: EquipmentChange = {
    id: requireString(obj.id, 'id'),
    ts: requireNumber(obj.ts, 'ts'),
    source: source as EquipmentChangeSource,
    action: action as EquipmentChangeAction,
  };
  if (obj.eventId !== undefined) entry.eventId = requireString(obj.eventId, 'eventId');
  if (obj.operator !== undefined) entry.operator = requireString(obj.operator, 'operator');
  if (obj.note !== undefined) entry.note = requireString(obj.note, 'note');
  if (obj.fromAddress !== undefined) entry.fromAddress = optionalStringOrNull(obj.fromAddress, 'fromAddress');
  if (obj.toAddress !== undefined) entry.toAddress = optionalStringOrNull(obj.toAddress, 'toAddress');
  if (obj.fromIssuedTo !== undefined) entry.fromIssuedTo = optionalStringOrNull(obj.fromIssuedTo, 'fromIssuedTo');
  if (obj.toIssuedTo !== undefined) entry.toIssuedTo = optionalStringOrNull(obj.toIssuedTo, 'toIssuedTo');
  for (const field of ['fromState', 'toState'] as const) {
    if (obj[field] === undefined) continue;
    const state = requireString(obj[field], field);
    if (!EQUIPMENT_STATES.some((item) => item.value === state)) throw new Error(`неизвестное состояние «${state}»`);
    entry[field] = state as EquipmentState;
  }
  return entry;
}

/**
 * Строгий разбор карточки (импорт WMS_EQUIPMENT и миграция IndexedDB).
 * Поля issuedTo/history появились во втором этапе: их отсутствие допустимо (значения по умолчанию).
 */
export function parseEquipmentDevice(raw: unknown): EquipmentDevice {
  if (typeof raw !== 'object' || raw === null) throw new Error('запись устройства не является объектом');
  const obj = raw as Record<string, unknown>;
  if (['__proto__', 'constructor', 'prototype'].some((key) => Object.prototype.hasOwnProperty.call(obj, key))) {
    throw new Error('запись устройства содержит недопустимое поле');
  }
  const id = requireString(obj.id, 'id');
  if (!id.trim()) throw new Error('пустой id устройства');
  const name = requireString(obj.name, 'name');
  if (!name.trim()) throw new Error('пустое наименование устройства');
  const state = requireString(obj.state, 'state');
  if (!EQUIPMENT_STATES.some((item) => item.value === state)) throw new Error(`неизвестное состояние «${state}»`);
  const history = obj.history === undefined || obj.history === null ? [] : obj.history;
  if (!Array.isArray(history)) throw new Error('история устройства должна быть массивом');
  return {
    id,
    name,
    manufacturer: obj.manufacturer === undefined ? '' : requireString(obj.manufacturer, 'manufacturer'),
    model: obj.model === undefined ? '' : requireString(obj.model, 'model'),
    serialNumber: obj.serialNumber === undefined ? '' : requireString(obj.serialNumber, 'serialNumber'),
    notes: obj.notes === undefined ? '' : requireString(obj.notes, 'notes'),
    state: state as EquipmentState,
    address: optionalStringOrNull(obj.address, 'address'),
    catalogId: optionalStringOrNull(obj.catalogId, 'catalogId'),
    issuedTo: optionalStringOrNull(obj.issuedTo, 'issuedTo'),
    createdAt: requireNumber(obj.createdAt, 'createdAt'),
    updatedAt: requireNumber(obj.updatedAt, 'updatedAt'),
    history: history.map(parseChange),
  };
}

/** Мягкая миграция данных IndexedDB: битые записи пропускаются, старые карточки дополняются полями. */
export function migrateStoredDevices(raw: unknown): EquipmentDevice[] {
  if (!Array.isArray(raw)) return [];
  const devices: EquipmentDevice[] = [];
  for (const item of raw) {
    try {
      devices.push(parseEquipmentDevice(item));
    } catch (error) {
      console.warn('Пропущена повреждённая карточка оборудования в IndexedDB', error);
    }
  }
  return devices;
}
