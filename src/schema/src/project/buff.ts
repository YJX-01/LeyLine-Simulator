import { z } from 'zod';
import { idSchema, millisecondsSchema } from '../common/values';
import { calculationValueSchema, definitionRefSchema } from '../calculation/values';

export const timelineBuffSchema = z.object({
  id: idSchema,
  actorId: idSchema,
  buff: definitionRefSchema,
  startMs: millisecondsSchema,
  endMs: millisecondsSchema,
  parentId: idSchema.optional(),
  recipientId: idSchema.optional(),
  disabled: z.boolean().optional(),
  facts: z.record(idSchema, calculationValueSchema).optional(),
}).strict().refine(interval => interval.endMs > interval.startMs, '增益区间必须为非空左闭右开区间。');

export type TimelineBuff = z.infer<typeof timelineBuffSchema>;
