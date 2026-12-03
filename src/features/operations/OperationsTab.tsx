import { useState } from 'react';
import { useEffectiveSnapshot } from '../../store/effective';
import { useOperationsStore } from '../../store/operationsStore';
import { ReceiveForm } from './ReceiveForm';
import { MoveForm } from './MoveForm';
import { IssueForm } from './IssueForm';
import { AdjustForm } from './AdjustForm';
import { InventoryPanel } from './InventoryPanel';
import { Journal } from './Journal';
import type { Notice } from './types';
import '../../styles/analytics.css';
import '../../styles/operations.css';

type Mode = 'receive' | 'move' | 'issue' | 'adjust' | 'inventory';
const MODES: { value: Mode; label: string }[] = [
  { value: 'receive', label: 'Приёмка' },
  { value: 'move', label: 'Перемещение' },
  { value: 'issue', label: 'Выдача' },
  { value: 'adjust', label: 'Списание' },
  { value: 'inventory', label: 'Инвентаризация' },
];

export function OperationsTab() {
  const snapshot = useEffectiveSnapshot();
  const hydrated = useOperationsStore((s) => s.hydrated);
  const operator = useOperationsStore((s) => s.operator);
  const setOperator = useOperationsStore((s) => s.setOperator);
  const [mode, setMode] = useState<Mode>('receive');
  const [notice, setNotice] = useState<Notice | null>(null);

  const common = { snapshot, operator, notify: setNotice };

  return (
    <div className="an">
      <div className="op-toolbar">
        <label className="an-field">
          <span>Оператор</span>
          <input type="text" value={operator} placeholder="ФИО" onChange={(e) => setOperator(e.target.value)}/>
        </label>
        <div className="an-field">
          <span>Раздел</span>
          <div className="an-seg">
            {MODES.map((m) => (
              <button key={m.value} type="button" aria-pressed={mode === m.value} onClick={() => setMode(m.value)}>
                {m.label}
              </button>
            ))}
          </div>
        </div>
        <span className="an-count">
          Позиций на складе: {snapshot.positions.length}
          {!hydrated && ' · загрузка журнала…'}
        </span>
      </div>

      {notice && (
        <div className={`op-notice n-${notice.kind}`} role="status">
          <span>{notice.text}</span>
          <button type="button" className="an-link" onClick={() => setNotice(null)}>Скрыть</button>
        </div>
      )}

      <div className="op-cols">
        <section className="an-panel">
          <header className="an-panel-head">
            <h3>{MODES.find((m) => m.value === mode)?.label}</h3>
          </header>
          {mode === 'receive' && <ReceiveForm {...common} />}
          {mode === 'move' && <MoveForm {...common} />}
          {mode === 'issue' && <IssueForm {...common} />}
          {mode === 'adjust' && <AdjustForm {...common} />}
          {mode === 'inventory' && <InventoryPanel {...common} />}
        </section>

        <Journal snapshot={snapshot} notify={setNotice}/>
      </div>
    </div>
  );
}