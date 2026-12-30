import { BoxGeometry } from 'three'

/** Общая единичная геометрия куба (1×1×1) — размеры задаются через `scale` меша. */
export const UNIT_BOX = new BoxGeometry(1, 1, 1)

/** Стабильная заглушка raycast, чтобы не создавать новую стрелочную функцию на каждый рендер. */
export const noopRaycast = () => null
