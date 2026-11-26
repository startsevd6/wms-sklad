import { useRef, type ChangeEvent } from 'react';
import { useWarehouseStore } from '../../store/warehouseStore';

export function ImportButton() {
  const inputRef = useRef<HTMLInputElement>(null);
  const importing = useWarehouseStore((s) => s.importing);
  const importFile = useWarehouseStore((s) => s.importFile);

  const onChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // сбрасываем value, иначе повторный выбор того же файла не вызовет onChange
    e.target.value = '';
    if (file) void importFile(file);
  };

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept=".xlsx,.xlsm"
        hidden
        onChange={onChange}
      />
      <button
        type="button"
        className="btn btn--primary"
        disabled={importing}
        onClick={() => inputRef.current?.click()}
      >
        {importing ? 'Загрузка…' : 'Загрузить .xlsx'}
      </button>
    </>
  );
}
