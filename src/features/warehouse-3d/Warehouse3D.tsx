import { Component, memo, useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber'
import { Edges, Html } from '@react-three/drei'
import { MeshStandardMaterial } from 'three'
import layoutJson from '../../config/layout.json'
import { classifyPlacement } from '../../config/physicalLayout'
import { useWarehouseStore } from '../../store/warehouseStore'
import { useSearchHits } from '../search/useSearchHits'
import { CameraRig, type CameraRigHandle } from './CameraRig'
import { Placement3DBadge } from './Placement3DBadge'
import { Rack3D } from './Rack3D'
import { RouteLine } from './RouteLine'
import { boxToThree, CM, createCellBox, parseAddress, type Box } from './geometry'
import { buildRoute, type RoutePlan } from './route'
import { noopRaycast, UNIT_BOX } from './threeResources'
import { useSpeech } from './useSpeech'

interface LayoutConfig {
    room: { length: number; width: number; height: number }
    entrance: { wall: string; y: number; width: number }
    columns: { id: string; x: number; y: number; w: number; d: number; h: number }[]
    rackDefaults: { width: number; depth: number; height: number; shelves: string; slotsPerShelf: number }
    racks: { id: string; zone: string; color: string; x: number; y: number; rotation?: number; shelves?: string; shelfHeights?: number[] }[]
}

const layout = layoutJson as LayoutConfig
const cellBox = createCellBox(layout.racks, layout.rackDefaults)
const SLOTS = layout.rackDefaults.slotsPerShelf
const WALL = 10 // см, толщина стен
const WALL_H = 30 // см, высота «бортика»

const DEFAULT_SHELVES = layout.rackDefaults.shelves.split('')
const RACK_SHELVES = new Map(
  layout.racks.map((r) => [r.id, r.shelves ? r.shelves.split('') : DEFAULT_SHELVES]),
)

const COLORS = {
    background: '#EEF1F4',
    floor: '#DDE2E8',
    wall: '#9AA4AF',
    column: '#7D8791',
    entrance: '#2F9E44',
    accent: '#E8590C',
}

const SCENE_MATERIALS = {
  floor: new MeshStandardMaterial({ color: COLORS.floor, roughness: 0.9 }),
  wall: new MeshStandardMaterial({ color: COLORS.wall, roughness: 0.9 }),
  column: new MeshStandardMaterial({ color: COLORS.column, roughness: 0.9 }),
  entrance: new MeshStandardMaterial({ color: COLORS.entrance, roughness: 0.9 }),
}

const FLOOR_BOX: Box = { x: 0, y: 0, z: -1, w: layout.room.length, d: layout.room.width, h: 1 }
const ENTRANCE_BOX: Box = { x: 83, y: 0, z: 0, w: layout.entrance.width, d: 35, h: 0.5 }
const COLUMN_BOXES: Array<{ id: string; box: Box }> = layout.columns.map((c) => ({
  id: c.id,
  box: { x: c.x, y: c.y, z: 0, w: c.w, d: c.d, h: c.h },
}))
const WALL_BOXES: Box[] = [
  { x: -WALL, y: -WALL, z: 0, w: WALL, d: layout.room.width + WALL * 2, h: WALL_H }, // запад (вход)
  { x: layout.room.length, y: -WALL, z: 0, w: WALL, d: layout.room.width + WALL * 2, h: WALL_H }, // восток
  { x: 0, y: -WALL, z: 0, w: layout.room.length, d: WALL, h: WALL_H }, // юг
  { x: 0, y: layout.room.width, z: 0, w: layout.room.length, d: WALL, h: WALL_H }, // север
]

export interface Warehouse3DProps {
  active?: boolean
}

export function Warehouse3D({ active = true }: Warehouse3DProps) {
  return (
    <Warehouse3DErrorBoundary>
      <Warehouse3DScene active={active} />
    </Warehouse3DErrorBoundary>
  )
}

function Warehouse3DScene({ active = true }: Warehouse3DProps) {
  const rigRef = useRef<CameraRigHandle>(null)
  const selectionFrom3D = useRef(false)

  const selectedAddress = useWarehouseStore((s) => s.selectedAddress)
  const selectAddress = useWarehouseStore((s) => s.selectAddress)
  const hits = useSearchHits()
  const hitSet = useMemo(() => new Set(hits.map((h) => h.address)), [hits])

  const { room, entrance } = layout

  // Где выбранный адрес относительно ФИЗИЧЕСКОЙ схемы: в 3D / виртуальный уровень / стеллажа нет.
  // Это производное значение (useMemo), а не state: источник правды — selectedAddress + layout.json.
  const placement = useMemo(() => (selectedAddress ? classifyPlacement(selectedAddress) : null), [selectedAddress])

  // Маршрут — тоже производное. Строим только к тому, что есть в 3D: к самой ячейке (in3d)
  // или к стеллажу через верхнюю физическую полку (virtual-level). Для стеллажей 10–14 маршрута нет.
  const plan = useMemo<RoutePlan | null>(() => {
    if (!selectedAddress || !placement?.anchorAddress) return null
    const cell = cellBox(placement.anchorAddress)
    const parsed = parseAddress(placement.anchorAddress)
    if (!cell || !parsed) return null
    const zone = layout.racks.find((r) => r.id === parsed.rack)?.zone
    const route = buildRoute({ room, entrance, address: placement.anchorAddress, cell, zone, slotsPerShelf: SLOTS })
    if (!route || placement.kind === 'in3d') return route

    // Виртуальный уровень: ведём к стеллажу, а последний шаг честно говорит, что такой полки на схеме нет.
    const note = `Уровень ${placement.shelf} есть только в учёте, на физической схеме его нет. Подойдите к стеллажу и уточните место по таблице.`
    const rackNum = Number(placement.rack)
    return {
      ...route,
      address: selectedAddress,
      steps: [
        ...route.steps.slice(0, -1),
        { text: note, speech: `Стеллаж ${rackNum}: этого уровня нет на физической схеме. Уточните место по таблице.` },
      ],
    }
  }, [selectedAddress, placement, room, entrance])

  const { supported, speaking, hasRuVoice, speak, stop } = useSpeech()

  // Стабильный колбэк (useCallback) — иначе memo на Rack3D бессмысленно.
  const handleSelect = useCallback(
    (address: string | null) => {
      // Флаг ставим только если выбор реально изменится — иначе effect не сработает и флаг «залипнет».
      selectionFrom3D.current = useWarehouseStore.getState().selectedAddress !== address
      selectAddress(address)
    },
    [selectAddress],
  )

  // Выбор из поиска или 2D-фасада → плавный подлёт. Выбор кликом в самой сцене камеру не двигает.
  useEffect(() => {
    if (selectionFrom3D.current) {
      selectionFrom3D.current = false
      return
    }
    if (plan) rigRef.current?.flyTo(plan)
  }, [selectedAddress, plan])

  // Новая позиция — старая озвучка уже неактуальна.
  useEffect(() => {
    stop()
  }, [selectedAddress, stop])

  // Стеллаж отсутствует на схеме (10–14) → в 3D ничего не выделяем: сцена остаётся «чистой».
  const selectedRackId = placement && (placement.kind === 'in3d' || placement.kind === 'virtual-level') ? placement.rack : null

  const reducedMotion = useMemo(
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    [],
  )
  const hasRouteAnimation = active && plan !== null && !reducedMotion

  const floorClick = useCallback(
    (e: ThreeEvent<MouseEvent>) => {
      if (e.delta > 4) return
      handleSelect(null)
    },
    [handleSelect],
  )

  const toggleSpeech = () => {
    if (speaking) stop()
    else if (plan) speak(plan.steps.map((s) => s.speech))
  }

  const midX = (room.length / 2) * CM
  const midZ = -(room.width / 2) * CM

  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        minHeight: 360,
        isolation: 'isolate',
        background: COLORS.background,
      }}
    >
      <Canvas
        dpr={[1, 1.5]}
        frameloop={hasRouteAnimation ? 'always' : 'demand'}
        camera={{ fov: 40, near: 0.1, far: 300, position: [midX, 5, midZ + 7] }}
      >
        <color attach="background" args={[COLORS.background]} />
        <ambientLight intensity={0.9} />
        <directionalLight position={[10, 20, 10]} intensity={1.1} />

        <SceneInvalidator active={active} selectedAddress={selectedAddress} hitSet={hitSet} plan={plan} />
        <CameraRig ref={rigRef} room={room} />

        {/* Пол — клик по пустому месту снимает выбор */}
        <Box3 box={FLOOR_BOX} material={SCENE_MATERIALS.floor} onClick={floorClick} />

        {WALL_BOXES.map((w, i) => (
          <Box3 key={i} box={w} material={SCENE_MATERIALS.wall} />
        ))}

        {COLUMN_BOXES.map((c) => (
          <Box3 key={c.id} box={c.box} material={SCENE_MATERIALS.column} edges />
        ))}

        {/* Вход снизу по центру */}
        <Box3 box={ENTRANCE_BOX} material={SCENE_MATERIALS.entrance} />
        <Html position={[1.28, 0.5, -0.2]} center zIndexRange={[5, 0]}>
          <div
            style={{
              font: '600 11px/1.2 system-ui, sans-serif',
              padding: '3px 6px',
              color: '#FFFFFF',
              background: COLORS.entrance,
              pointerEvents: 'none',
              userSelect: 'none',
            }}
          >
            Вход
          </div>
        </Html>

        {layout.racks.map((r) => (
          <Rack3D
            key={r.id}
            rackId={r.id}
            label={r.zone}
            color={r.color}
            shelves={RACK_SHELVES.get(r.id) ?? DEFAULT_SHELVES}
            slotsPerShelf={SLOTS}
            cellBox={cellBox}
            selectedAddress={r.id === selectedRackId ? selectedAddress : null}
            hitSet={hitSet}
            onSelect={handleSelect}
          />
        ))}

        <RouteLine plan={plan} />
      </Canvas>

      {/* Панель инструментов — обычный DOM поверх Canvas */}
      <div style={{ position: 'absolute', top: 8, left: 8, display: 'flex', gap: 4, zIndex: 10 }}>
        <ToolButton onClick={() => rigRef.current?.overview()}>Весь склад</ToolButton>
        <ToolButton onClick={() => rigRef.current?.top()}>План сверху</ToolButton>
        <ToolButton
          onClick={toggleSpeech}
          disabled={!plan || !supported}
          active={speaking}
          title={
            !supported
              ? 'Браузер не поддерживает озвучку'
              : !plan
                ? 'Сначала выберите позицию'
                : !hasRuVoice
                  ? 'Русский голос не найден — будет использован голос по умолчанию'
                  : undefined
          }
        >
          {speaking ? 'Остановить' : 'Озвучить маршрут'}
        </ToolButton>
      </div>

      {/* Нижняя левая панель: пояснение «вне 3D-схемы» и текст маршрута.
          Текст дублирует озвучку (шумный склад, нет звука, нет русского голоса). */}
      {(plan || placement?.badge) && (
        <div
          style={{
            position: 'absolute',
            left: 8,
            bottom: 8,
            zIndex: 10,
            maxWidth: 340,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <Placement3DBadge address={selectedAddress} variant="plaque" />
          {plan && (
            <div
              style={{
                padding: '8px 10px',
                background: '#FFFFFF',
                border: '1px solid #ADB5BD',
                borderLeft: `4px solid ${COLORS.accent}`,
                font: '400 12px/1.45 system-ui, sans-serif',
                color: '#212529',
              }}
            >
              <div style={{ fontWeight: 600, marginBottom: 4 }}>
                Маршрут к {plan.address} · около {Math.max(1, Math.round(plan.walkCm / 100))} м
              </div>
              <ol style={{ margin: 0, paddingLeft: 18 }}>
                {plan.steps.map((s, i) => (
                  <li key={i}>{s.text}</li>
                ))}
              </ol>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

interface Warehouse3DErrorBoundaryState {
  failed: boolean
}

class Warehouse3DErrorBoundary extends Component<{ children: ReactNode }, Warehouse3DErrorBoundaryState> {
  state: Warehouse3DErrorBoundaryState = { failed: false }

  static getDerivedStateFromError(): Warehouse3DErrorBoundaryState {
    return { failed: true }
  }

  render() {
    if (this.state.failed) return <Warehouse3DFallback />
    return this.props.children
  }
}

export function Warehouse3DFallback() {
  return (
    <div role="status" style={{ padding: 16, color: '#495057', background: '#EEF1F4', font: '14px/1.5 system-ui, sans-serif' }}>
      3D-схема недоступна в этом браузере или на этом устройстве. Используйте складскую таблицу для просмотра ячеек.
    </div>
  )
}

interface ToolButtonProps {
  onClick: () => void
  children: ReactNode
  disabled?: boolean
  active?: boolean
  title?: string
}

function ToolButton({ onClick, children, disabled, active, title }: ToolButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-pressed={active}
      style={{
        font: '500 12px/1 system-ui, sans-serif',
        padding: '7px 10px',
        background: active ? COLORS.accent : '#FFFFFF',
        color: active ? '#FFFFFF' : disabled ? '#868E96' : '#212529',
        border: `1px solid ${active ? COLORS.accent : '#ADB5BD'}`,
        borderRadius: 2,
        cursor: disabled ? 'not-allowed' : 'pointer',
      }}
    >
      {children}
    </button>
  )
}

function SceneInvalidator({
  active,
  selectedAddress,
  hitSet,
  plan,
}: {
  active: boolean
  selectedAddress: string | null
  hitSet: ReadonlySet<string>
  plan: RoutePlan | null
}) {
  const invalidate = useThree((s) => s.invalidate)
  useEffect(() => {
    if (active) invalidate()
  }, [active, selectedAddress, hitSet, plan, invalidate])
  return null
}

interface Box3Props {
  box: Box
  material: MeshStandardMaterial
  edges?: boolean
  onClick?: (e: ThreeEvent<MouseEvent>) => void
}

/** Бокс из складских координат (см). Именно здесь происходит перевод в оси three. */
const Box3 = memo(function Box3({ box, material, edges, onClick }: Box3Props) {
  const { position, size } = useMemo(() => boxToThree(box), [box])
  return (
    <mesh
      position={position}
      scale={size}
      geometry={UNIT_BOX}
      material={material}
      onClick={onClick}
      raycast={onClick ? undefined : noopRaycast}
    >
      {edges && <Edges color="#495057" />}
    </mesh>
  )
})
