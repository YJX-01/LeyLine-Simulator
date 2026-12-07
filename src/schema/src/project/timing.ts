import { z } from 'zod';
import { idSchema, millisecondsSchema } from '../common/values';

export const timingModes = ['optimal', 'practical'] as const;
export const timingModeSchema = z.enum(timingModes);
export type TimingMode = z.infer<typeof timingModeSchema>;

export const timingSources = ['measured', 'estimated', 'override'] as const;
export const timingSourceSchema = z.enum(timingSources);
export type TimingSource = z.infer<typeof timingSourceSchema>;

export const actionDelayKeys = ['swap', 'skill', 'burst', 'attack', 'charge', 'aim', 'dash', 'jump'] as const;
export type ActionDelayKey = (typeof actionDelayKeys)[number];

/** Integer millisecond action/swap delays following gcsim info.Delays granularity. */
export const actionDelaysMsSchema = z.object({
  swap: millisecondsSchema,
  skill: millisecondsSchema,
  burst: millisecondsSchema,
  attack: millisecondsSchema,
  charge: millisecondsSchema,
  aim: millisecondsSchema,
  dash: millisecondsSchema,
  jump: millisecondsSchema,
}).strict();
export type ActionDelaysMs = z.infer<typeof actionDelaysMsSchema>;

export const OPTIMAL_ACTION_DELAYS_MS: Readonly<ActionDelaysMs> = Object.freeze({
  swap: 0,
  skill: 0,
  burst: 0,
  attack: 0,
  charge: 0,
  aim: 0,
  dash: 0,
  jump: 0,
});

/** Standard practical delays (~12f swap = 200ms, ~5f human action input = 83ms at 60fps). */
export const DEFAULT_PRACTICAL_DELAYS_MS: Readonly<ActionDelaysMs> = Object.freeze({
  swap: 200,
  skill: 83,
  burst: 83,
  attack: 83,
  charge: 83,
  aim: 83,
  dash: 83,
  jump: 83,
});

/** Fast human delays (~8f swap = 133ms, ~5f action input = 83ms at 60fps). */
export const HUMAN_FAST_DELAYS_MS: Readonly<ActionDelaysMs> = Object.freeze({
  swap: 133,
  skill: 83,
  burst: 83,
  attack: 83,
  charge: 83,
  aim: 83,
  dash: 83,
  jump: 83,
});

export const projectTimingSchema = z.object({
  mode: timingModeSchema,
  delaysMs: actionDelaysMsSchema,
  enableHitlag: z.boolean().optional(),
  inputBufferExemptions: z.boolean().optional(),
  autoExpand: z.boolean().optional(),
}).strict();
export type ProjectTimingSettings = z.infer<typeof projectTimingSchema>;

export const DEFAULT_PROJECT_TIMING: Readonly<ProjectTimingSettings> = Object.freeze({
  mode: 'practical',
  delaysMs: DEFAULT_PRACTICAL_DELAYS_MS,
  enableHitlag: false,
  inputBufferExemptions: true,
  autoExpand: false,
});

export const derivedFromSchema = z.object({
  actionRecordId: idSchema,
  slotKey: idSchema,
  ordinal: z.number().int().nonnegative().max(10000),
}).strict();
export type DerivedRecordSource = z.infer<typeof derivedFromSchema>;

export const recordProvenanceSchema = z.enum(['manual', 'derived']);
export type RecordProvenance = z.infer<typeof recordProvenanceSchema>;

export function derivedSourceKey(source: DerivedRecordSource): string {
  return JSON.stringify([source.actionRecordId, source.slotKey, source.ordinal]);
}
