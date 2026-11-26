import { useMemo, useState } from 'react';
import type { Issue } from '../../domain/types';
import { normalizeText } from '../../shared/lib/normalize';
import { truncate } from '../../shared/lib/format';
import { useWarehouseStore } from '../../store/warehouseStore';

interface Option {
  id: string;
  label: string;
}

/** Выбор строки номенклатуры и кнопка «Подтвердить связь» для проблемы с nameKey. */
export function LinkAction({ issue }: { issue: Issue }) {
  const parsed = useWarehouseStore((s) => s.parsed);
  const match = useWarehouseStore((s) => (issue.nameKey ? s.matchByNameKey[issue.nameKey] : undefined));
  const confirmLink = useWarehouseStore((s) => s.confirmLink);
  const removeLink = useWarehouseStore((s) => s.removeLink);

  const [filter, setFilter] = useState('');
  const [picked, setPicked] = useState('');

  const nameKey = issue.nameKey;
  const base = parsed && nameKey ? parsed.baseMatches[nameKey] : undefined;

  const options = useMemo<Option[]>(() => {
    if (!parsed) return [];
    const nf = normalizeText(filter);
    if (nf) {
      return parsed.catalog
        .filter((c) => c.nameKey.includes(nf) || c.barcode.includes(filter.trim()))
        .slice(0, 30)
        .map((c) => ({ id: c.id, label: `${c.barcode} · ${truncate(c.name, 70)}` }));
    }
    return (base?.candidates ?? []).flatMap((cand) => {
      const item = parsed.catalogById[cand.catalogId];
      return item
        ? [{ id: item.id, label: `${Math.round(cand.score * 100)}% · ${item.barcode} · ${truncate(item.name, 60)}` }]
        : [];
    });
  }, [parsed, base, filter]);

  if (!parsed || !nameKey) return null;

  if (match?.status === 'confirmed' && match.catalogId) {
    const item = parsed.catalogById[match.catalogId];
    return (
      <div className="link-action">
        <div className="link-action__done">
          ✓ <span className="mono">{item?.barcode}</span> {item ? truncate(item.name, 60) : ''}
        </div>
        <button type="button" className="btn" onClick={() => removeLink(nameKey)}>
          Отменить связь
        </button>
      </div>
    );
  }

  // Выбор не хранится в эффекте-«синхронизаторе»: если выбранный вариант пропал из списка
  // (сменили фильтр) — просто берём первый. Состояние вычисляется при чтении.
  const effective = picked && options.some((o) => o.id === picked) ? picked : (options[0]?.id ?? '');

  return (
    <div className="link-action">
      <input
        className="input"
        type="search"
        placeholder="Поиск в номенклатуре…"
        aria-label="Поиск в номенклатуре"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      <select
        className="input"
        aria-label="Строка номенклатуры"
        value={effective}
        onChange={(e) => setPicked(e.target.value)}
      >
        {options.length === 0 && <option value="">Нет вариантов — введите поиск</option>}
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="btn btn--primary"
        disabled={!effective}
        onClick={() => confirmLink(nameKey, effective)}
      >
        Подтвердить связь
      </button>
    </div>
  );
}
