import { z } from 'zod';
import { idSchema, finiteSchema, millisecondsSchema, contentSourceSchema, supportSchema } from '../common/values';
import { elements } from '../content/stats';
export const enemySchema = z.object({ level: z.number().int().min(1).max(200), resistances: z.record(z.enum(elements), finiteSchema.min(-10).max(10)), defenseReduction: finiteSchema.min(0).max(1), defenseIgnore: finiteSchema.min(0).max(1) }).strict();

export const enemySegmentSchema = z.object({
  id: idSchema,
  label: z.string().min(1).max(80).optional(),
  startMs: millisecondsSchema,
  endMs: millisecondsSchema,
  resistances: z.record(z.enum(elements), finiteSchema.min(-10).max(10)),
  defenseReduction: finiteSchema.min(0).max(1).optional(),
}).strict().refine(segment => segment.endMs > segment.startMs, '怪物状态区间必须为非空左闭右开区间。');

export type Enemy = z.infer<typeof enemySchema>;
export type EnemySegment = z.infer<typeof enemySegmentSchema>;
