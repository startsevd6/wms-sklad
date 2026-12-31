import { useMemo, useState } from 'react';
import { EVENT_LABEL, describeEvent } from '../../domain/events';
import { eventsForCell, eventsForItem } from '../../domain/history';
import { useOperationsStore } from '../../store/operationsStore';
import { formatDateTime } from '../../shared/lib/format';

const PAGE = 6;

interface Props {
  address: string;
  /** Если в ячейке лежит товар — показываем историю товара по всем ячейкам; иначе — историю самой ячейки. */
  itemKey?: string;
}

/** История операций (ТЗ 4.3): когда поступило, куда перемещалось, кто и когда проводил инвентаризацию. */
export function CellHistory({ address, itemKey }: Props) {
  const events = useOperationsStore((s) => s.events);
  const [expanded, setExpanded] = useState(false);

  const list = useMemo(
    () => (itemKey ? eventsForItem(events, itemKey) : eventsForCell(events, address)),
    [events, address, itemKey],
  );
  const shown = expanded ? list : list.slice(0, PAGE);

  return (
    <section className="card__section">
      <h3 className="card__h3">{itemKey ? 'История товара' : 'История ячейки'}</h3>
      {list.length === 0 ? (
        <p className="muted">
          Операций с {itemKey ? 'этим товаром' : 'этой ячейкой'} в журнале нет. Исходные остатки взяты из Excel.
        </p>
      ) : (
        <ul className="history">
          {shown.map((e) => (
            <li key={e.id}>
              <div className="muted">
                {formatDateTime(e.ts)} · {e.operator || 'оператор не указан'}
              </div>
              <div>
                <b>{EVENT_LABEL[e.type]}.</b> {describeEvent(e)}
              </div>
            </li>
          ))}
        </ul>
      )}
      {list.length > PAGE && (
        <button type="button" className="btn" onClick={() => setExpanded((v) => !v)}>
          {expanded ? 'Свернуть' : `Показать все (${list.length})`}
        </button>
      )}
    </section>
  );
}
