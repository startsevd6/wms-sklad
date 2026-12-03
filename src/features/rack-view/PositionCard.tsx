import { parseCanonicalAddress as parseAddress } from '../../domain/address';
import type { MatchStatus, ResolvedMatch } from '../../domain/types';
import type { DerivedPosition } from '../../domain/events';
import { useEffectiveSnapshot } from '../../store/effective';
import { formatCm, formatInt, formatRange, type QtySum } from '../../shared/lib/format';
import { useWarehouseStore } from '../../store/warehouseStore';
import { Placement3DBadge } from '../warehouse-3d/Placement3DBadge';
import { CellHistory } from './CellHistory';
import { cellBox } from './geometry';

const STATUS_LABEL: Record<MatchStatus, string> = {
  confirmed: 'Подтверждено вручную',
  auto: 'Связано автоматически',
  suggested: 'Есть предположение — нужно подтвердить',
  none: 'Нет связи с номенклатурой',
};

function sumQty(list: DerivedPosition[]): QtySum {
  const sum: QtySum = { min: 0, max: 0, unknown: 0 };
  for (const p of list) {
    const raw = p.raw as { qtyMin?: number | null; qtyMax?: number | null } | undefined;
    if (p.origin === 'excel' && (((raw?.qtyMin == null || raw?.qtyMax == null) && p.quantity === 0) || p.touchedBy === null)) {
      if (raw?.qtyMin == null || raw?.qtyMax == null) sum.unknown++;
      else { sum.min += raw.qtyMin; sum.max += raw.qtyMax; }
    } else {
      sum.min += p.quantity;
      sum.max += p.quantity;
    }
  }
  return sum;
}

function qtyText(sum: QtySum, unit: string): string {
  const base = `${formatRange(sum.min, sum.max)} ${unit}`;
  return sum.unknown > 0 ? `${base} (+${sum.unknown} без кол-ва)` : base;
}

export function PositionCard() {
  const parsed = useWarehouseStore((s) => s.parsed);
  const snapshot = useEffectiveSnapshot();
  const address = useWarehouseStore((s) => s.selectedAddress);
  const matchByNameKey = useWarehouseStore((s) => s.matchByNameKey);
  const selectAddress = useWarehouseStore((s) => s.selectAddress);
  const openReportFor = useWarehouseStore((s) => s.openReportFor);

  const parsedAddress = address ? parseAddress(address) : null;
  const position = address ? (snapshot.byAddress.get(address)?.[0] ?? null) : null;
  const raw = position?.raw as { nameKey?: string; boxLabel?: string | null; src?: { sheet: string; nameCell: string; qtyCell: string | null; slotCell: string; boxCell: string | null }; qtyMin?: number | null; qtyMax?: number | null; qtyRaw?: string | null; unit?: string | null } | undefined;
  const nameKey = raw?.nameKey ?? null;

  // «Где ещё лежит» и суммы: считаем только когда выбрана позиция
  const related = position ? {
    all: snapshot.positions.filter((p) => p.itemKey === position.itemKey),
  } : null;
  const onShelf = related && position
    ? related.all.filter((p) => p.rack === position.rack && p.shelf === position.shelf)
    : [];

  if (!parsed) return null;

  if (!parsedAddress) {
    return (
      <aside className="card card--hint">
        <h2 className="card__title">Карточка позиции</h2>
        <p className="muted">
          Выберите ячейку на фасаде или найдите позицию через строку поиска. Стрелками можно
          двигаться по ячейкам, когда фасад в фокусе.
        </p>
      </aside>
    );
  }

  const rackSpec = parsed.racks[parsedAddress.rack - 1];
  const box = cellBox(rackSpec, parsedAddress.shelf, parsedAddress.slot);
  const match: ResolvedMatch | undefined = nameKey ? matchByNameKey[nameKey] : position?.nomenclatureId ? { status: 'confirmed', catalogId: position.nomenclatureId, suggestedId: null, score: 1 } : undefined;
  const catalogId = position?.nomenclatureId ?? match?.catalogId ?? match?.suggestedId ?? null;
  const catalogItem = catalogId ? parsed.catalogById[catalogId] : null;
  const unit = raw?.unit ?? 'шт';

  return (
    <aside className="card" aria-live="polite">
      <header className="card__head">
        <div className="card__address mono">{address}</div>
        <div className="muted">
          Стеллаж {String(parsedAddress.rack).padStart(2, '0')} · полка {parsedAddress.shelf} · позиция {parsedAddress.slot}
        </div>
        {address && (
          <div style={{ marginTop: 6 }}>
            <Placement3DBadge address={address} />
          </div>
        )}
      </header>

      {position && related ? (
        <>
          <h2 className="card__title">{position.name}</h2>
          {raw?.boxLabel && <div className="tag">Упаковка: {raw.boxLabel}</div>}

          <dl className="kv">
            <dt>Остаток в ячейке</dt>
            <dd className="kv__strong">
              {position.origin === 'excel' && (((raw?.qtyMin == null || raw?.qtyMax == null) && position.quantity === 0) || position.touchedBy === null) ? (raw?.qtyMin == null || raw?.qtyMax == null ? (raw?.qtyRaw ?? 'не указано') : formatRange(raw.qtyMin, raw.qtyMax) + ' ' + unit) : formatRange(position.quantity, position.quantity) + ' ' + unit}
            </dd>

            <dt>Сумма по полке {parsedAddress.shelf}</dt>
            <dd>
              {qtyText(sumQty(onShelf), unit)}
              <span className="muted"> · ячеек: {onShelf.length}</span>
            </dd>

            <dt>Всего на складе</dt>
            <dd>
              {qtyText(sumQty(related.all), unit)}
              <span className="muted"> · ячеек: {related.all.length}</span>
            </dd>
          </dl>

          <section className="card__section">
            <h3 className="card__h3">Номенклатура</h3>
            <div className={`status status--${match?.status ?? 'none'}`}>{STATUS_LABEL[match?.status ?? 'none']}</div>
            {catalogItem ? (
              <dl className="kv">
                <dt>Штрихкод</dt>
                <dd className="mono">{catalogItem.barcode}</dd>
                <dt>Позиция</dt>
                <dd>{catalogItem.name}</dd>
                {catalogItem.category && (
                  <>
                    <dt>Категория</dt>
                    <dd>{catalogItem.category}</dd>
                  </>
                )}
              </dl>
            ) : (
              <p className="muted">Штрихкод неизвестен, пока наименование не связано с номенклатурой.</p>
            )}
            {nameKey && match && match.status !== 'confirmed' && (
              <button type="button" className="btn" onClick={() => openReportFor(nameKey)}>
                {match.status === 'auto' ? 'Проверить связь в отчёте' : 'Привязать в отчёте'}
              </button>
            )}
          </section>

          {related.all.length > 1 && (
            <section className="card__section">
              <h3 className="card__h3">Где ещё лежит</h3>
              <div className="chips">
                {related.all
                  .filter((p) => p.address !== position.address)
                  .slice(0, 24)
                  .map((p) => (
                    <button key={p.address} type="button" className="chip mono" onClick={() => selectAddress(p.address)}>
                      {p.address}
                    </button>
                  ))}
                {related.all.length > 25 && <span className="muted">и ещё {related.all.length - 25}</span>}
              </div>
            </section>
          )}
        </>
      ) : (
        <p className="muted card__empty">Ячейка пуста.</p>
      )}

      {address && <CellHistory address={address} itemKey={position?.itemKey} />}


      <section className="card__section">
        <h3 className="card__h3">Координаты, см</h3>
        {!box && (
          <p className="muted card__note">
            Координат нет: этой ячейки нет в физической 3D-схеме помещения, она существует только в учёте.
          </p>
        )}
        {box && (<>
        <dl className="kv">
          <dt>Центр (X · Y · Z)</dt>
          <dd className="mono">
            {formatCm(box.center.x)} · {formatCm(box.center.y)} · {formatCm(box.center.z)}
          </dd>
          <dt>Границы X</dt>
          <dd className="mono">
            {formatCm(box.x[0])} – {formatCm(box.x[1])}
          </dd>
          <dt>Границы Y</dt>
          <dd className="mono">
            {formatCm(box.y[0])} – {formatCm(box.y[1])}
          </dd>
          <dt>Границы Z</dt>
          <dd className="mono">
            {formatCm(box.z[0])} – {formatCm(box.z[1])}
          </dd>
          <dt>Размер Ш×В×Г</dt>
          <dd className="mono">
            {formatCm(box.size.w)} × {formatCm(box.size.h)} × {formatCm(box.size.d)}
          </dd>
          <dt>Объём</dt>
          <dd className="mono">≈ {formatInt(box.volumeCm3)} см³</dd>
        </dl>
        <p className="muted card__note">
          Система координат стеллажа: X — слева направо, Y — от пола вверх, Z — от фасада вглубь.
          {rackSpec.described ? '' : ' Размеры стеллажа приняты по умолчанию.'}
        </p>
        </>)}
      </section>

      {position?.origin === 'excel' && (
        <section className="card__section">
          <h3 className="card__h3">Источник в Excel</h3>
          <dl className="kv">
            <dt>Лист</dt>
            <dd className="mono">{(position.raw as { src?: { sheet: string } }).src?.sheet ?? '?'}</dd>
            <dt>Наименование</dt>
            <dd className="mono">{(position.raw as { src?: { nameCell: string } }).src?.nameCell ?? '?'}</dd>
            <dt>Количество</dt>
            <dd className="mono">{raw?.src?.qtyCell ?? '—'}</dd>
            <dt>№ позиции</dt>
            <dd className="mono">{(position.raw as { src?: { slotCell: string } }).src?.slotCell ?? '?'}</dd>
            {(position.raw as { src?: { boxCell: string | null } }).src?.boxCell && (
              <>
                <dt>Коробка</dt>
                <dd className="mono">{(position.raw as { src?: { boxCell: string | null } }).src?.boxCell}</dd>
              </>
            )}
          </dl>
        </section>
      )}
    </aside>
  );
}
