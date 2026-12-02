import { useMemo } from 'react'
import { classifyPlacement } from '../../config/physicalLayout'

/**
 * Пояснение для ячеек, которых нет в физической 3D-схеме:
 *  - «Уровень G–M (вне физической 3D-схемы)» — стеллаж стоит, но такого уровня на нём нет;
 *  - «Стеллаж 10–14 (отсутствует на 3D-схеме помещения)» — стеллажа в помещении нет.
 * Для ячеек, которые есть в 3D, компонент ничего не рисует.
 *
 * Тексты живут в domain/placement.ts — здесь только вёрстка. variant="badge" — компактный бейдж
 * для карточки и списка поиска; variant="plaque" — плашка поверх 3D-сцены с пояснением.
 */
interface Props {
  address: string | null
  variant?: 'badge' | 'plaque'
}

export function Placement3DBadge({ address, variant = 'badge' }: Props) {
  const placement = useMemo(() => (address ? classifyPlacement(address) : null), [address])
  if (!placement?.badge) return null

  if (variant === 'plaque') {
    return (
      <div
        role="status"
        style={{
          padding: '8px 10px',
          background: '#FFFFFF',
          border: '1px solid #ADB5BD',
          borderLeft: '4px solid #E8590C',
          font: '400 12px/1.45 system-ui, sans-serif',
          color: '#212529',
        }}
      >
        <div style={{ fontWeight: 600 }}>{placement.badge}</div>
        {placement.hint && <div style={{ marginTop: 2, color: '#495057' }}>{placement.hint}</div>}
      </div>
    )
  }

  return (
    <span
      title={placement.hint ?? undefined}
      style={{
        display: 'inline-block',
        padding: '2px 6px',
        background: '#F1F3F5',
        border: '1px solid #ADB5BD',
        color: '#495057',
        font: '600 11px/1.3 system-ui, sans-serif',
      }}
    >
      {placement.badge}
    </span>
  )
}
