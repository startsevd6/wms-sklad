import { forwardRef, useEffect, useImperativeHandle, useRef, type ElementRef } from 'react'
import { useThree } from '@react-three/fiber'
import { CameraControls } from '@react-three/drei'
import { boxCenter, CM, pointToThree, type Vec3 } from './geometry'
import type { RoutePlan } from './route'

/**
 * CameraRig владеет камерой и отдаёт родителю небольшой императивный API.
 * Для «команд» (подлететь, сбросить вид) императивный handle удобнее пропсов:
 * команда — это событие, а не состояние. useImperativeHandle показывает наружу только эти три метода,
 * а не весь объект CameraControls.
 */
export interface CameraRigHandle {
  /** Подлететь к ячейке выбранной позиции: камера встаёт со стороны прохода, как сотрудник. */
  flyTo(plan: RoutePlan): void
  overview(): void
  top(): void
}

interface CameraRigProps {
  room: { length: number; width: number }
}

const APPROACH = 240 // см от ячейки в сторону прохода
const EYE_ABOVE = 160 // см выше центра ячейки

const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

export const CameraRig = forwardRef<CameraRigHandle, CameraRigProps>(function CameraRig(
  { room },
  ref,
) {
  const controls = useRef<ElementRef<typeof CameraControls>>(null)
  const invalidate = useThree((s) => s.invalidate)
  const midX = (room.length / 2) * CM
  const midZ = -(room.width / 2) * CM

  useEffect(() => {
    void controls.current?.setLookAt(midX, 5, midZ + 7, midX, 1.2, midZ, false)
    invalidate()
  }, [midX, midZ, invalidate])

  useImperativeHandle(
    ref,
    () => {
      // enableTransition = true → плавный перелёт (время задаёт smoothTime), false → мгновенно.
      const go = (eye: Vec3, target: Vec3) => {
        void controls.current?.setLookAt(...eye, ...target, !prefersReducedMotion())
        invalidate()
      }

      return {
        flyTo(plan) {
          const c = boxCenter(plan.cell)
          go(
            pointToThree({
              x: c.x + plan.normal.x * APPROACH,
              y: c.y + plan.normal.y * APPROACH,
              z: c.z + EYE_ABOVE,
            }),
            pointToThree(c),
          )
        },
        overview: () => go([midX, 5, midZ + 7], [midX, 1.2, midZ]),
        top: () => go([midX, 8, midZ + 0.01], [midX, 0, midZ]),
      }
    },
    [midX, midZ, invalidate],
  )

  return (
    <CameraControls
      ref={controls}
      makeDefault
      smoothTime={0.6}
      minDistance={0.8}
      maxDistance={70}
      maxPolarAngle={Math.PI / 2 - 0.02}
      dollyToCursor
      onChange={() => invalidate()}
    />
  )
})
