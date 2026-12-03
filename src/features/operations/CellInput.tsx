import { checkAddress, type Snapshot } from '../../domain/events';
import { describeCell } from './cellInfo';

interface Props {
  label: string;
  value: string;
  onChange: (v: string) => void;
  snapshot: Snapshot;
  itemKey?: string;
  hint?: { address: string; reason: string } | null;
}

export function CellInput({ label, value, onChange, snapshot, itemKey, hint }: Props) {
  const info = describeCell(snapshot, value, itemKey);
  return (
    <label className="an-field">
      <span>{label}</span>
      <input
        type="text"
        value={value}
        placeholder="04-A-07"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
      />
      <span className={`op-cell-status tone-${info.tone}`}>{info.text}</span>
      {hint && checkAddress(value) !== hint.address && (
        <button type="button" className="op-hint" onClick={() => onChange(hint.address)}>
          Подсказка: <b>{hint.address}</b> — {hint.reason}
        </button>
      )}
    </label>
  );
}
