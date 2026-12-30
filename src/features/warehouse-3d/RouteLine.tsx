import { useMemo, useRef, type ElementRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { Line } from '@react-three/drei'
import { MeshBasicMaterial, SphereGeometry } from 'three'
import { pointToThree } from './geometry'
import type { RoutePlan } from './route'
import { noopRaycast } from './threeResources'

const ROUTE_COLOR = '#E8590C'
const ENDPOINT_GEO = new SphereGeometry(0.05, 16, 16)
const ENDPOINT_MAT = new MeshBasicMaterial({ color: ROUTE_COLOR })

/**
 * Пунктирная линия маршрута «дверь → стеллаж → ячейка».
 * Компонент рисует то, что ему дали (plan), и ничего не считает сам: расчёт — в route.ts.
 */
export function RouteLine({ plan }: { plan: RoutePlan | null }) {
  const lineRef = useRef<ElementRef<typeof Line>>(null)

  // Читаем настройку ОС один раз; при «уменьшении движения» пунктир не бежит.
  const reducedMotion = useMemo(
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    [],
  )

  // Хуки вызываются до любого раннего return — порядок хуков не должен меняться между рендерами.
  const points = useMemo(() => plan?.points.map(pointToThree) ?? null, [plan])

  // useFrame — это «requestAnimationFrame» R3F. Двигаем фазу пунктира прямо в материале,
  // минуя React: setState 60 раз в секунду был бы лишним.
  useFrame((_, delta) => {
    if (reducedMotion) return
    // У LineMaterial есть dashOffset, но в типах drei это общий Material — приводим явно.
    const material = lineRef.current?.material as unknown as { dashOffset: number } | undefined
    if (material) material.dashOffset -= delta * 0.6 // минус = штрихи бегут по направлению маршрута
  })

  if (!points) return null
  const end = points[points.length - 1]

  return (
    <group>
      <Line
        ref={lineRef}
        points={points}
        color={ROUTE_COLOR}
        lineWidth={3}
        dashed
        dashSize={0.25}
        gapSize={0.15}
      />
      {/* Маркер в центре ячейки; raycast отключён, чтобы не перехватывать клики. */}
      <mesh position={end} geometry={ENDPOINT_GEO} material={ENDPOINT_MAT} raycast={noopRaycast} />
    </group>
  )
}
