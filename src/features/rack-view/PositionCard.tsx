import { useMemo } from 'react';
import { parseCanonicalAddress as parseAddress } from '../../domain/address';
import type { MatchStatus, Position } from '../../domain/types';
import { formatCm, formatInt, formatRange, type QtySum } from '../../shared/lib/format';
import { useWarehouseStore } from '../../store/warehouseStore';
import { cellBox } from './geometry';

const STATUS_LABEL: Record<MatchStatus, string> = {
  confirmed: 'Подтверждено вручную',
  auto: 'Связано автоматически',
  suggested: 'Есть предположение — нужно подтвердить',
  none: 'Нет связи с номенклатурой',
};

function sumQty(list: Position[]): QtySum {
  const sum: QtySum = { min: 0, max: 0, unknown: 0 };
  for (const p of list) {
    if (p.qtyMin === null || p.qtyMax === null) sum.unknown++;
    else {
      sum.min += p.qtyMin;
      sum.max += p.qtyMax;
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
  const address = useWarehouseStore((s) => s.selectedAddress);
  const matchByNameKey = useWarehouseStore((s) => s.matchByNameKey);
  const selectAddress = useWarehouseStore((s) => s.selectAddress);
  const openReportFor = useWarehouseStore((s) => s.openReportFor);

  const parsedAddress = address ? parseAddress(address) : null;
  const position = address && parsed ? (parsed.byAddress[address] ?? null) : null;
  const nameKey = position?.nameKey ?? null;

  // «Где ещё лежит» и суммы: считаем только когда выбрана позиция
  const related = useMemo(() => {
    if (!parsed || !position) return null;
    const all = (parsed.addressesByNameKey[position.nameKey] ?? []).map((a) => parsed.byAddress[a]);
    const onShelf = all.filter((p) => p.rack === position.rack && p.shelf === position.shelf);
    return { all, onShelf };
  }, [parsed, position]);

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
  const match = nameKey ? matchByNameKey[nameKey] : undefined;
  const catalogId = match?.catalogId ?? match?.suggestedId ?? null;
  const catalogItem = catalogId ? parsed.catalogById[catalogId] : null;
  const unit = position?.unit ?? 'шт';

  return (
    <aside className="card" aria-live="polite">
      <header className="card__head">
        <div className="card__address mono">{address}</div>
        <div className="muted">
          Стеллаж {String(parsedAddress.rack).padStart(2, '0')} · полка {parsedAddress.shelf} · позиция {parsedAddress.slot}
        </div>
      </header>

      {position && related ? (
        <>
          <h2 className="card__title">{position.name}</h2>
          {position.boxLabel && <div className="tag">Упаковка: {position.boxLabel}</div>}

          <dl className="kv">
            <dt>Остаток в ячейке</dt>
            <dd className="kv__strong">
              {position.qtyMin === null || position.qtyMax === null
                ? (position.qtyRaw ?? 'не указан')
                : `${formatRange(position.qtyMin, position.qtyMax)} ${unit}`}
            </dd>

            <dt>Сумма по полке {parsedAddress.shelf}</dt>
            <dd>
              {qtyText(sumQty(related.onShelf), unit)}
              <span className="muted"> · ячеек: {related.onShelf.length}</span>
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

      <section className="card__section">
        <h3 className="card__h3">Координаты, см</h3>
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
      </section>

      {position && (
        <section className="card__section">
          <h3 className="card__h3">Источник в Excel</h3>
          <dl className="kv">
            <dt>Лист</dt>
            <dd className="mono">{position.src.sheet}</dd>
            <dt>Наименование</dt>
            <dd className="mono">{position.src.nameCell}</dd>
            <dt>Количество</dt>
            <dd className="mono">{position.src.qtyCell ?? '—'}</dd>
            <dt>№ позиции</dt>
            <dd className="mono">{position.src.slotCell}</dd>
            {position.src.boxCell && (
              <>
                <dt>Коробка</dt>
                <dd className="mono">{position.src.boxCell}</dd>
              </>
            )}
          </dl>
        </section>
      )}
    </aside>
  );
}
