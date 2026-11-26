import { z } from 'zod';
import type { Layout } from '../domain/model';
import rawLayout from './layout.json';

/**
 * Схема валидации layout.json.
 *
 * Зачем: `import ... from './layout.json'` даёт TypeScript только «широкие» типы
 * (`facing: string`, а не `'+x' | '-x' | ...`). Парсинг через zod — это и проверка файла при старте,
 * и получение точного типа `Layout`. Принцип «parse, don't validate»: после `parse` у вас на руках
 * уже типизированные корректные данные, а не «подозрительный JSON».
 */
const Point2Schema = z.object({ x: z.number(), y: z.number() });
const RectSchema = z.object({ x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive() });
const GeometrySourceSchema = z.enum(['measured', 'assumed']);
const FacingSchema = z.enum(['+x', '-x', '+y', '-y']);

export const LayoutSchema = z.object({
  version: z.literal(1),
  unit: z.literal('cm'),
  meta: z.object({
    description: z.string(),
    assumptions: z.array(z.string()),
  }),
  room: z.object({
    lengthCm: z.number().positive(),
    widthCm: z.number().positive(),
    ceilingHeightCm: z.object({ entrance: z.number(), step: z.number(), end: z.number() }),
    measuredWidthCm: z.object({ entrance: z.number(), wall: z.number() }),
  }),
  entrance: z.object({
    center: Point2Schema,
    widthCm: z.number().positive(),
    geometry: GeometrySourceSchema,
  }),
  corridor: z.object({
    centerY: z.number(),
    standOffsetCm: z.number().positive(),
    walkSpeedCmPerSec: z.number().positive(),
  }),
  defaults: z.object({
    rackHeightCm: z.number().positive(),
    shelvesPerRack: z.number().int().min(1).max(26),
    positionsPerShelf: z.number().int().min(1),
  }),
  obstacles: z.array(
    z.object({
      id: z.string(),
      kind: z.literal('column'),
      title: z.string(),
      box: RectSchema,
      heightCm: z.number().positive(),
      geometry: GeometrySourceSchema,
    }),
  ),
  places: z
    .array(
      z.object({
        number: z.number().int().min(1),
        kind: z.enum(['rack', 'zone']),
        title: z.string(),
        model: z.string().optional(),
        widthCm: z.number().positive(),
        depthCm: z.number().positive(),
        heightCm: z.number().positive().optional(),
        facing: FacingSchema,
        origin: Point2Schema,
        wall: z.enum(['left', 'far', 'right']),
        geometry: GeometrySourceSchema,
        note: z.string().optional(),
      }),
    )
    .refine((places) => new Set(places.map((p) => p.number)).size === places.length, {
      message: 'Номера мест в layout.json должны быть уникальными',
    }),
}) satisfies z.ZodType<Layout>;

/** Разбирает произвольный JSON в `Layout` или бросает ZodError с понятным путём к ошибке. */
export function parseLayout(input: unknown): Layout {
  return LayoutSchema.parse(input);
}

/** Раскладка по умолчанию — из `layout.json`. Парсится один раз при загрузке модуля. */
export const defaultLayout: Layout = parseLayout(rawLayout);
