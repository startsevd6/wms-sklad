import { parseAddress, type Box, type Point } from './geometry'

/**
 * Построение маршрута — чистая функция (без React/three), поэтому её удобно тестировать Vitest-ом.
 *
 * Модель: склад — узкий вытянутый зал, вход на западной торцевой стене, стеллажи стоят вдоль стен
 * лицом в центральный проход. Путь: дверь → вдоль прохода (по линии двери) → шаг к лицевой стороне
 * стеллажа → «указка» от точки стояния к центру ячейки.
 * Ограничение: поддерживается вход на западной стене (как в layout.json).
 */

export type Wall = 'north' | 'south' | 'east' | 'west'

export interface RouteStep {
  /** Текст для экрана. */
  text: string
  /** Текст для синтезатора речи (числа и буквы записаны так, чтобы озвучивались внятно). */
  speech: string
}

export interface RoutePlan {
  address: string
  cell: Box
  wall: Wall
  /** Единичный вектор от стеллажа в сторону прохода (в плоскости XY). */
  normal: { x: number; y: number }
  /** Ломаная в см: последняя точка — центр ячейки, остальные лежат на полу. */
  points: Point[]
  /** Длина пути по полу, см. */
  walkCm: number
  steps: RouteStep[]
}

export interface RouteInput {
  room: { length: number; width: number }
  entrance: { y: number }
  address: string
  cell: Box
  zone?: string
  slotsPerShelf: number
}

const STAND = 50 // см от лицевой грани стеллажа до точки, где стоит сотрудник
const FLOOR_Z = 3 // см над полом, чтобы линия не мерцала на плоскости пола
const START_X = 25 // см от торцевой стены: центр зелёной отметки входа

/** Как озвучивать латинские буквы полок A–M (имена букв по-английски; правится в одном месте). */
const SHELF_SPEECH: Record<string, string> = {
  A: 'эй', B: 'би', C: 'си', D: 'ди', E: 'и', F: 'эф', G: 'джи',
  H: 'эйч', I: 'ай', J: 'джей', K: 'кей', L: 'эл', M: 'эм',
}

export function buildRoute(input: RouteInput): RoutePlan | null {
  const parsed = parseAddress(input.address)
  if (!parsed) return null

  const { room, entrance, cell, zone, slotsPerShelf } = input
  const cx = cell.x + cell.w / 2
  const cy = cell.y + cell.d / 2
  const cz = cell.z + cell.h / 2

  // К какой стене ячейка ближе всего — та стена и «её» стеллаж; лицом он смотрит в противоположную сторону.
  const dist: Record<Wall, number> = {
    west: cx,
    east: room.length - cx,
    south: cy,
    north: room.width - cy,
  }
  const wall = (Object.keys(dist) as Wall[]).reduce((a, b) => (dist[b] < dist[a] ? b : a))

  let normal: { x: number; y: number }
  let front: { x: number; y: number }
  switch (wall) {
    case 'north':
      normal = { x: 0, y: -1 }
      front = { x: cx, y: cell.y - STAND }
      break
    case 'south':
      normal = { x: 0, y: 1 }
      front = { x: cx, y: cell.y + cell.d + STAND }
      break
    case 'east':
      normal = { x: -1, y: 0 }
      front = { x: cell.x - STAND, y: cy }
      break
    case 'west':
      normal = { x: 1, y: 0 }
      front = { x: cell.x + cell.w + STAND, y: cy }
      break
  }

  const corridorY = entrance.y
  const raw: Point[] = [
    { x: START_X, y: corridorY, z: FLOOR_Z },
    { x: front.x, y: corridorY, z: FLOOR_Z },
    { x: front.x, y: front.y, z: FLOOR_Z },
    { x: cx, y: cy, z: cz },
  ]

  // Убираем дубли подряд идущих напольных точек (например, когда стеллаж прямо на линии двери).
  const points = raw.filter((p, i) => {
    if (i === 0 || i === raw.length - 1) return true
    const prev = raw[i - 1]
    return Math.hypot(p.x - prev.x, p.y - prev.y) >= 1
  })

  let walkCm = 0
  for (let i = 1; i < points.length - 1; i++) {
    walkCm += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)
  }

  // --- Текст маршрута ---
  const rackNum = Number(parsed.rack)
  const zoneText = zone ? ` (${zone})` : ''
  const meters = Math.round(Math.abs(front.x - START_X) / 100)
  const heightCm = Math.round(cz / 10) * 10
  const steps: RouteStep[] = []

  if (meters >= 1) {
    const t = `Войдите и идите прямо по проходу около ${meters} м.`
    steps.push({ text: t, speech: t })
  } else {
    const t = 'Нужный стеллаж рядом со входом.'
    steps.push({ text: t, speech: t })
  }

  // Идём на восток: север — слева, юг — справа, восточная стена — прямо, западная — за спиной.
  const turn: Record<Wall, { text: string; speech: string }> = {
    north: {
      text: `Стеллаж ${parsed.rack}${zoneText} — слева. Повернитесь налево.`,
      speech: `Стеллаж ${rackNum} слева. Повернитесь налево.`,
    },
    south: {
      text: `Стеллаж ${parsed.rack}${zoneText} — справа. Повернитесь направо.`,
      speech: `Стеллаж ${rackNum} справа. Повернитесь направо.`,
    },
    east: {
      text: `Стеллаж ${parsed.rack}${zoneText} — прямо перед вами, в конце прохода.`,
      speech: `Стеллаж ${rackNum} прямо перед вами, в конце прохода.`,
    },
    west: {
      text: `Стеллаж ${parsed.rack}${zoneText} — у входа, за спиной. Повернитесь кругом.`,
      speech: `Стеллаж ${rackNum} у входа, за спиной. Повернитесь кругом.`,
    },
  }
  steps.push(turn[wall])

  steps.push({
    text: `Полка ${parsed.shelf}, позиция ${parsed.slot} из ${slotsPerShelf}, на высоте около ${heightCm} см. Позиции считаются слева направо.`,
    speech: `Полка ${SHELF_SPEECH[parsed.shelf] ?? parsed.shelf}, позиция ${parsed.slot} из ${slotsPerShelf}, на высоте около ${heightCm} сантиметров. Позиции считаются слева направо.`,
  })

  return { address: input.address, cell, wall, normal, points, walkCm, steps }
}
