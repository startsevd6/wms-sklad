import { memo, useEffect, useMemo, useState } from 'react'
import { useThree, type ThreeEvent } from '@react-three/fiber'
import { Edges, Html, useCursor } from '@react-three/drei'
import { MeshBasicMaterial, MeshStandardMaterial } from 'three'
import {
  boxToThree,
  cellAddress,
  parseAddress,
  pointFromThree,
  slotFromPoint,
  unionBoxes,
  type Box,
  type CellBoxFn,
  type Vec3,
} from './geometry'
import { noopRaycast, UNIT_BOX } from './threeResources'

/**
 * Rack3D — «глупый» (presentational) компонент: ничего не знает про store.
 * Всё, что ему нужно, приходит пропсами; наружу — один колбэк onSelect.
 * Геометрия стеллажа целиком выводится из cellBox(): единственный источник правды
 * о координатах — store (который, в свою очередь, строится из layout.json).
 */

const COLORS = {
  post: '#5F6B7A',
  slab: '#AEB8C4',
  hit: '#1C7ED6',
  selected: '#E8590C',
} as const

const POST_SIZE = 4 // см, сечение стойки
const SLAB_THICKNESS = 2 // см, толщина полки

const POST_MATERIAL = new MeshStandardMaterial({ color: COLORS.post, roughness: 0.7, metalness: 0.3 })
const SLAB_MATERIAL = new MeshStandardMaterial({ color: COLORS.slab, roughness: 0.8 })
// Хитбоксы не рисуются в буфер цвета и глубины — без `transparent`, чтобы не попадать в transparent-проход.
const HITBOX_MATERIAL = new MeshBasicMaterial({ colorWrite: false, depthWrite: false })

const markerMaterials = new Map<string, MeshBasicMaterial>()
function getMarkerMaterial(color: string, opacity: number): MeshBasicMaterial {
  const key = `${color}|${opacity}`
  let mat = markerMaterials.get(key)
  if (!mat) {
    mat = new MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false })
    markerMaterials.set(key, mat)
  }
  return mat
}

interface ShelfGeo {
  shelf: string
  first: Box
  last: Box
  box: Box // вся полка: от ячейки 01 до ячейки N
}

interface BoxTransform {
  position: Vec3
  size: Vec3
}

export interface Rack3DProps {
  rackId: string
  label: string
  color?: string
  shelves: string[]
  slotsPerShelf: number
  cellBox: CellBoxFn
  /** Только если выбранный адрес лежит в ЭТОМ стеллаже, иначе null (чтобы memo не перерисовывал остальные). */
  selectedAddress: string | null
  hitSet: ReadonlySet<string>
  onSelect: (address: string) => void
}

function Rack3DImpl({
  rackId,
  color,
  shelves,
  slotsPerShelf,
  cellBox,
  selectedAddress,
  hitSet,
  onSelect,
}: Rack3DProps) {
  const [hover, setHover] = useState<string | null>(null)
  const invalidate = useThree((s) => s.invalidate)
  useCursor(hover !== null)

  useEffect(() => {
    invalidate()
  }, [hover, invalidate])

  // 1. Геометрия и трансформы статичных частей считаются один раз на стеллаж (useMemo), а не на каждый кадр/рендер.
  const geo = useMemo(() => {
    const list: ShelfGeo[] = []
    for (const shelf of shelves) {
      const first = cellBox(cellAddress(rackId, shelf, 1))
      const last = cellBox(cellAddress(rackId, shelf, slotsPerShelf))
      if (first && last) list.push({ shelf, first, last, box: unionBoxes([first, last]) })
    }
    if (list.length === 0) return null
    const outline = unionBoxes(list.map((s) => s.box))

    const corners: Array<[number, number]> = [
      [outline.x, outline.y],
      [outline.x + outline.w, outline.y],
      [outline.x, outline.y + outline.d],
      [outline.x + outline.w, outline.y + outline.d],
    ]
    const posts: BoxTransform[] = corners.map(([cx, cy]) =>
      boxToThree({
        x: cx - POST_SIZE / 2,
        y: cy - POST_SIZE / 2,
        z: outline.z,
        w: POST_SIZE,
        d: POST_SIZE,
        h: Math.min(200, outline.h),
      }),
    )

    const lastShelf = shelves[shelves.length - 1]
    const slabs: Array<{ shelf: string } & BoxTransform> = list
      .filter((s) => s.shelf !== lastShelf)
      .map((s) => ({
        shelf: s.shelf,
        ...boxToThree({
          x: outline.x,
          y: outline.y,
          z: s.box.z,
          w: outline.w,
          d: outline.d,
          h: SLAB_THICKNESS,
        }),
      }))

    const hitboxes: Array<{ shelfGeo: ShelfGeo } & BoxTransform> = list.map((shelfGeo) => ({
      shelfGeo,
      ...boxToThree(shelfGeo.box),
    }))

    const top = boxToThree({ ...outline, z: outline.z + outline.h, h: 0 }).position
    const labelPosition: Vec3 = [top[0], top[1] + 0.2, top[2]]

    return { shelves: list, outline, posts, slabs, hitboxes, labelPosition }
  }, [rackId, shelves, slotsPerShelf, cellBox])

  // 2. Попадания поиска, относящиеся к этому стеллажу.
  const hits = useMemo(() => {
    const prefix = `${rackId}-`
    return [...hitSet].filter((a) => a.startsWith(prefix))
  }, [hitSet, rackId])

  if (!geo) return null
  const { outline, posts, slabs, hitboxes, labelPosition } = geo

  const selected = selectedAddress ? parseAddress(selectedAddress) : null
  const selectedShelf = selected ? geo.shelves.find((s) => s.shelf === selected.shelf) : undefined
  const isSelectedRack = selected !== null
  // Адрес из учёта указывает на уровень, которого нет на физическом стеллаже (G–M).
  const virtualLevel = isSelectedRack && !selectedShelf

  // Адрес ячейки под курсором: полка известна из меша, позиция — из точки пересечения.
  const addressAt = (s: ShelfGeo, e: Pick<ThreeEvent<MouseEvent>, 'point'>): string =>
    cellAddress(rackId, s.shelf, slotFromPoint(s.first, s.last, slotsPerShelf, pointFromThree(e.point)))

  const hoverBox = hover ? cellBox(hover) : null
  const selectedBox = selectedAddress ? cellBox(selectedAddress) : null

  return (
    <group name={`rack-${rackId}`}>
      {/* Стойки */}
      {posts.map((p, i) => (
        <mesh
          key={i}
          position={p.position}
          scale={p.size}
          geometry={UNIT_BOX}
          material={POST_MATERIAL}
          raycast={noopRaycast}
        />
      ))}

      {/* Полки-плиты */}
      {slabs.map((s) => (
        <mesh
          key={s.shelf}
          position={s.position}
          scale={s.size}
          geometry={UNIT_BOX}
          material={SLAB_MATERIAL}
          raycast={noopRaycast}
        />
      ))}

      {/* Невидимые цели для кликов — по одной на полку (13 на стеллаж, а не 416 ячеек) */}
      {hitboxes.map((h) => (
        <mesh
          key={h.shelfGeo.shelf}
          position={h.position}
          scale={h.size}
          geometry={UNIT_BOX}
          material={HITBOX_MATERIAL}
          onPointerMove={(e) => {
            e.stopPropagation()
            const next = addressAt(h.shelfGeo, e)
            setHover((prev) => (prev === next ? prev : next))
          }}
          onPointerOut={() => setHover(null)}
          onClick={(e) => {
            // e.delta — сколько пикселей мышь прошла между down и up: отличаем клик от вращения камеры.
            if (e.delta > 4) return
            e.stopPropagation()
            onSelect(addressAt(h.shelfGeo, e))
          }}
        />
      ))}

      {/* Выбранный стеллаж: рамка + подсветка полки. Если выбранной полки нет физически
          (уровень G–M из учёта), подсвечиваем стеллаж целиком — заметнее, чем тонкая рамка. */}
      {isSelectedRack && (
        <Marker box={outline} color={COLORS.selected} opacity={virtualLevel ? 0.2 : 0.04} grow={virtualLevel ? 2 : 1.5} />
      )}
      {selectedShelf && (
        <Marker box={selectedShelf.box} color={COLORS.selected} opacity={0.18} grow={1} />
      )}

      {/* Попадания поиска */}
      {hits.map((address) => {
        const box = cellBox(address)
        return box ? <Marker key={address} box={box} color={COLORS.hit} opacity={0.5} grow={1.2} /> : null
      })}

      {/* Выбранная ячейка и ячейка под курсором */}
      {hoverBox && hover !== selectedAddress && (
        <Marker box={hoverBox} color={COLORS.hit} opacity={0.25} grow={1.2} />
      )}
      {selectedBox && <Marker box={selectedBox} color={COLORS.selected} opacity={0.85} grow={1.2} />}

      {/* Подпись над стеллажом */}
      <Html position={labelPosition} center zIndexRange={[5, 0]}>
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            font: '600 11px/1.2 system-ui, sans-serif',
            padding: '3px 7px',
            whiteSpace: 'nowrap',
            pointerEvents: 'none',
            userSelect: 'none',
            background: isSelectedRack ? COLORS.selected : '#FFFFFF',
            color: isSelectedRack ? '#FFFFFF' : '#212529',
            border: `1px solid ${isSelectedRack ? COLORS.selected : '#ADB5BD'}`,
          }}
        >
          <span
              style={{
                width: 10,
                height: 10,
                flexShrink: 0,
                background: color ?? '#ADB5BD',
                border: `1px solid ${isSelectedRack ? '#FFFFFF' : 'rgba(0,0,0,0.25)'}`,
              }}
          />
          <span>
            {rackId}
          </span>
          {hits.length > 0 && (
              <span style={{ color: isSelectedRack ? '#FFFFFF' : COLORS.hit }}>
              найдено: {hits.length}
            </span>
          )}
          {hover && <span style={{ fontWeight: 400 }}>{hover}</span>}
          {virtualLevel && selected && <span style={{ fontWeight: 400 }}>уровень {selected.shelf} вне 3D</span>}
        </div>
      </Html>

    </group>
  )
}

interface MarkerProps {
  box: Box
  color: string
  opacity: number
  /** Раздувание в см со всех сторон, чтобы маркер не мерцал на одной плоскости с гранями полки. */
  grow: number
}

/** Полупрозрачный бокс с контуром. noopRaycast — маркер не перехватывает клики. */
function Marker({ box, color, opacity, grow }: MarkerProps) {
  const p = boxToThree({
    x: box.x - grow,
    y: box.y - grow,
    z: box.z - grow,
    w: box.w + grow * 2,
    d: box.d + grow * 2,
    h: box.h + grow * 2,
  })
  const material = getMarkerMaterial(color, opacity)
  return (
    <mesh
      position={p.position}
      scale={p.size}
      geometry={UNIT_BOX}
      material={material}
      raycast={noopRaycast}
    >
      <Edges color={color} />
    </mesh>
  )
}

// memo: стеллаж перерисовывается только если изменились его собственные пропсы.
export const Rack3D = memo(Rack3DImpl)
