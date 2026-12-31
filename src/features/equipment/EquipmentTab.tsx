import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  EQUIPMENT_ACTION_LABEL,
  EQUIPMENT_STATES,
  type EquipmentChange,
  type EquipmentDevice,
  type EquipmentDraft,
  type EquipmentState,
  findSerialLookalike,
} from '../../domain/equipment';
import { EQUIPMENT_BLOCKED_TEXT, useEquipmentStore } from '../../store/equipmentStore';
import { useWarehouseStore } from '../../store/warehouseStore';
import { checkAddress } from '../../domain/events';
import { useOperationsStore } from '../../store/operationsStore';
import './equipment.css';
import { formatDateTime } from '../../shared/lib/format';

const EMPTY: EquipmentDraft = {
  name: '', manufacturer: '', model: '', serialNumber: '',
  state: 'unknown', address: null, catalogId: null, issuedTo: null, notes: '',
};

const stateLabel = (state: EquipmentState) =>
  EQUIPMENT_STATES.find((item) => item.value === state)?.label ?? 'Не проверено';

const SOURCE_LABEL: Record<EquipmentChange['source'], string> = {
  manual: 'вручную',
  operation: 'операция',
  import: 'импорт',
};

/** Короткое описание изменения карточки для списка истории. */
function changeDetails(change: EquipmentChange): string {
  const parts: string[] = [];
  if ((change.fromAddress !== undefined || change.toAddress !== undefined) && change.fromAddress !== change.toAddress) {
    parts.push(`адрес: ${change.fromAddress || '—'} → ${change.toAddress || '—'}`);
  }
  if (change.toState !== undefined && change.fromState !== change.toState) {
    parts.push(`состояние: ${change.fromState ? stateLabel(change.fromState) : '—'} → ${stateLabel(change.toState)}`);
  }
  if (change.toIssuedTo !== undefined && change.fromIssuedTo !== change.toIssuedTo) {
    parts.push(`передано: ${change.fromIssuedTo || '—'} → ${change.toIssuedTo || '—'}`);
  }
  return parts.join(' · ');
}

export function EquipmentTab() {
  const parsed = useWarehouseStore((s) => s.parsed);
  const devices = useEquipmentStore((s) => s.devices);
  const hydrated = useEquipmentStore((s) => s.hydrated);
  const hydrate = useEquipmentStore((s) => s.hydrate);
  const saveDevice = useEquipmentStore((s) => s.saveDevice);
  const deleteDevice = useEquipmentStore((s) => s.deleteDevice);
  const equipmentBlocked = useEquipmentStore((s) => s.equipmentBlocked);
  const confirmWorkbookBinding = useEquipmentStore((s) => s.confirmWorkbookBinding);
  const clearDevices = useEquipmentStore((s) => s.clearDevices);
  const bindToWorkbook = useEquipmentStore((s) => s.bindToWorkbook);
  const operator = useOperationsStore((s) => s.operator);
  const [draft, setDraft] = useState<EquipmentDraft>(EMPTY);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => { void hydrate(); }, [hydrate]);

  const filtered = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    if (!q) return devices;
    return devices.filter((device) =>
      [device.name, device.manufacturer, device.model, device.serialNumber, device.address ?? '', device.issuedTo ?? '', device.notes]
        .some((value) => value.toLocaleLowerCase().includes(q))
    );
  }, [devices, query]);

  function update<K extends keyof EquipmentDraft>(key: K, value: EquipmentDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const error = saveDevice(draft, editingId ?? undefined, operator);
    if (error) {
      setNotice(error);
      return;
    }
    setNotice(editingId ? 'Карточка устройства обновлена.' : 'Устройство добавлено в реестр.');
    setDraft(EMPTY);
    setEditingId(null);
  }

  function edit(device: EquipmentDevice) {
    setDraft({
      name: device.name, manufacturer: device.manufacturer, model: device.model,
      serialNumber: device.serialNumber, state: device.state, address: device.address,
      catalogId: device.catalogId, issuedTo: device.issuedTo, notes: device.notes,
    });
    setEditingId(device.id);
    setNotice('');
  }

  function cancelEdit() {
    setDraft(EMPTY);
    setEditingId(null);
    setNotice('');
  }

  async function confirmBinding() {
    if (!parsed || !equipmentBlocked) return;
    if (window.confirm('Привязать реестр оборудования к текущей книге? Адреса устройств будут ссылаться на её ячейки. Продолжайте только если уверены, что это исходная книга для этих карточек.')) {
      await confirmWorkbookBinding(parsed.fingerprint);
      setNotice('Реестр оборудования привязан к текущей книге.');
    }
  }

  async function clearRegistry() {
    if (devices.length === 0) return;
    if (window.confirm('Удалить все карточки оборудования? История изменений будет потеряна безвозвратно. Сначала скачайте обновлённый xlsx, если реестр ещё нужен.')) {
      clearDevices();
      if (parsed) await bindToWorkbook(parsed.fingerprint);
      setEditingId(null);
      setDraft(EMPTY);
      setNotice('Реестр очищен. Текущая книга назначена исходной книгой реестра.');
    }
  }

  return (
    <div className="equipment">
      <header className="equipment__head">
        <div>
          <h2>Оборудование</h2>
          <p className="muted">Реестр отдельных устройств. Серийные номера и состояние хранятся отдельно от складских количеств.</p>
        </div>
        <div className="equipment__count">Устройств: {devices.length}</div>
      </header>
      {!hydrated && <p className="muted">Загрузка реестра…</p>}

      {equipmentBlocked && (
        <div className="equipment__blocked" role="alert">
          <span>{EQUIPMENT_BLOCKED_TEXT}</span>
          <div className="equipment__blocked-actions">
            {parsed && (
              <button type="button" className="btn" onClick={() => void confirmBinding()}>
                Подтвердить привязку реестра
              </button>
            )}
            <button type="button" className="btn" onClick={() => void clearRegistry()} disabled={devices.length === 0}>
              Очистить реестр
            </button>
          </div>
        </div>
      )}

      <div className="equipment__layout">
        <form className="equipment__form" onSubmit={submit}>
          <h3>{editingId ? 'Редактирование карточки' : 'Новое устройство'}</h3>
          <label>
            <span>Наименование *</span>
            <input value={draft.name} onChange={(e) => update('name', e.target.value)} placeholder="Например, коммутатор" required />
          </label>
          <div className="equipment__row">
            <label><span>Производитель</span><input value={draft.manufacturer} onChange={(e) => update('manufacturer', e.target.value)} placeholder="Cisco, Eltex…" /></label>
            <label><span>Модель</span><input value={draft.model} onChange={(e) => update('model', e.target.value)} placeholder="Модель устройства" /></label>
          </div>
          <label>
            <span>Серийный номер</span>
            <input value={draft.serialNumber} onChange={(e) => update('serialNumber', e.target.value)} placeholder="S/N" />
            {findSerialLookalike(draft.serialNumber, devices, editingId ?? undefined) && (
              <span className="equipment-card__warn" role="status">
                Проверьте серийный номер: в другой карточке есть визуально похожий номер с кириллическими/латинскими буквами.
              </span>
            )}
          </label>
          <div className="equipment__row">
            <label>
              <span>Состояние</span>
              <select value={draft.state} onChange={(e) => update('state', e.target.value as EquipmentState)}>
                {EQUIPMENT_STATES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
              </select>
            </label>
            <label>
              <span>Ячейка хранения</span>
              <select value={draft.address ?? ''} onChange={(e) => update('address', e.target.value || null)}>
                <option value="">Не указана</option>
                {parsed?.positions.map((position) => <option key={position.address} value={position.address}>{position.address} · {position.name}</option>)}
              </select>
            </label>
          </div>
          <label>
            <span>Передано (кому)</span>
            <input value={draft.issuedTo ?? ''} onChange={(e) => update('issuedTo', e.target.value || null)} placeholder="ФИО, участок или бригада — если устройство выдано" />
          </label>
          <label>
            <span>Связь с номенклатурой</span>
            <select value={draft.catalogId ?? ''} onChange={(e) => update('catalogId', e.target.value || null)}>
              <option value="">Не выбрана</option>
              {parsed?.catalog.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.barcode}</option>)}
            </select>
          </label>
          <label>
            <span>Примечание</span>
            <textarea rows={3} value={draft.notes} onChange={(e) => update('notes', e.target.value)} placeholder="Комплектация, дефекты, особенности…" />
          </label>
          {notice && <p className="equipment__notice" role="status">{notice}</p>}
          <div className="equipment__actions">
            <button type="submit" className="btn btn--primary">{editingId ? 'Сохранить' : 'Добавить устройство'}</button>
            {editingId && <button type="button" className="btn" onClick={cancelEdit}>Отмена</button>}
          </div>
        </form>

        <section className="equipment__list">
          <div className="equipment__list-head">
            <h3>Карточки устройств</h3>
            <input aria-label="Поиск оборудования" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Поиск по названию, модели, S/N…" />
          </div>
          {filtered.length === 0 ? (
            <p className="muted">{devices.length ? 'По запросу ничего не найдено.' : 'Реестр пока пуст. Добавьте первое устройство.'}</p>
          ) : (
            <div className="equipment__cards">
              {filtered.map((device) => (
                <article className="equipment-card" key={device.id}>
                  <div className="equipment-card__top">
                    <div><h4>{device.name}</h4><p>{[device.manufacturer, device.model].filter(Boolean).join(' · ') || 'Производитель и модель не указаны'}</p></div>
                    <span className={`equipment-state equipment-state--${device.state}`}>{stateLabel(device.state)}</span>
                  </div>
                  <dl>
                    <dt>Серийный номер</dt><dd className="mono">{device.serialNumber || '—'}</dd>
                    <dt>Ячейка</dt>
                    <dd className="mono">
                      {device.address || '—'}
                      {device.address && checkAddress(device.address) === null && (
                        <span className="equipment-card__warn" title="Адрес карточки вне сетки 01–14 / A–M / 1–32 — проверьте привязку реестра к книге."> · вне сетки книги</span>
                      )}
                    </dd>
                    {device.issuedTo && <><dt>Передано</dt><dd>{device.issuedTo}</dd></>}
                    {device.catalogId && <><dt>Номенклатура</dt><dd>{parsed?.catalogById[device.catalogId]?.name ?? 'Связь с номенклатурой не найдена'}</dd></>}
                    {device.notes && <><dt>Примечание</dt><dd>{device.notes}</dd></>}
                  </dl>
                  {device.history.length > 0 && (
                    <details className="equipment-card__history">
                      <summary>История изменений ({device.history.length})</summary>
                      <ul>
                        {[...device.history].reverse().map((change) => (
                          <li key={change.id}>
                            <div className="equipment-history__head">
                              <span>{EQUIPMENT_ACTION_LABEL[change.action]}</span>
                              <span className="equipment-history__meta">
                                {formatDateTime(change.ts)} · {SOURCE_LABEL[change.source]}
                                {change.operator ? ` · ${change.operator}` : ''}
                              </span>
                            </div>
                            {changeDetails(change) && <div>{changeDetails(change)}</div>}
                            {change.note && <div className="equipment-history__meta">{change.note}</div>}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  <div className="equipment-card__actions">
                    {device.address && (
                      <button
                        type="button"
                        className="btn equipment-card__locate"
                        title={`Открыть вкладку «Склад» и показать ячейку ${device.address} в 3D`}
                        onClick={() => useWarehouseStore.getState().selectAddress(device.address)}
                      >
                        Показать на складе
                      </button>
                    )}
                    <button type="button" className="btn" onClick={() => edit(device)}>Изменить</button>
                    <button type="button" className="btn" onClick={() => {
                      if (window.confirm(`Удалить устройство «${device.name}» из реестра?`)) deleteDevice(device.id);
                    }}>Удалить</button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
