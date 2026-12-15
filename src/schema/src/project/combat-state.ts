import { subjectFacts, type HitFacts } from './hit-facts';
import { z } from 'zod';
import type { StructuredBuild } from '../account/structured-build';
import { idSchema } from '../common/values';
import type { HitRef } from '../content/hit-ref';

export const combatBaselineSchema = z.object({
  mode: z.enum(['standard', 'strict']),
  shielded: z.boolean().nullable(),
  targetsHit: z.number().int().nonnegative().nullable(),
}).strict();
export const DEFAULT_COMBAT_BASELINE = { mode: 'standard', shielded: false, targetsHit: 1 } as const;

export const combatStateFields = ['onField', 'shielded'] as const;
export type CombatStateField = typeof combatStateFields[number];
const stateValuesSchema = z.object({
  onField: z.boolean().nullable().optional(),
  shielded: z.boolean().nullable().optional(),
}).strict().refine(
  values => combatStateFields.some(field => values[field] !== undefined),
  '状态标注必须至少提供一个字段；未知请显式填写null。',
);

export const combatStateOverrideSchema = z.object({
  actor: idSchema,
  values: stateValuesSchema,
}).strict();

export type CombatStateOverride = z.infer<typeof combatStateOverrideSchema>;

interface StateProject {
  candidate: { actors: { id: string; build?: StructuredBuild }[] };
  combatBaseline?: z.infer<typeof combatBaselineSchema>;
  timeline: {
    actor: string;
    timeMs: number;
    kind: string;
    order?: number;
    id?: string;
    fieldSwitch?: object;
    derivedFrom?: object;
    sceneHit?: object;
    reactionEvent?: object;
    damage?: {
      hit?: HitRef;
      facts?: HitFacts;
    };
  }[];
}

/** Read explicit switches in event order with single-hit overrides and opening default. */
export function createFieldPresenceReader(project: StateProject, options: { legacyCanvasOpening?: boolean } = {}) {
  void options;
  const switches = project.timeline.filter(r => Boolean(r.fieldSwitch))
    .sort((a, b) => a.timeMs - b.timeMs || (a.order ?? 0) - (b.order ?? 0));
  function last<T>(values: readonly T[], eligible: (value: T) => boolean) {
    let left = 0, right = values.length;
    while (left < right) { const mid = (left + right) >>> 1; if (eligible(values[mid])) left = mid + 1; else right = mid; }
    return values[left - 1] as T | undefined;
  }
  return (actor: string, time: number, order = Infinity, after = false, overrides?: HitFacts) => {
    const fact = overrides && subjectFacts(overrides, { kind: 'actor', id: actor })?.onField;
    const value = fact?.value?.kind === 'boolean' ? fact.value.value : null;
    if (fact && fact.provenance !== 'preset') return { value, source: 'override' as const };
    if (fact) return { value, source: 'override' as const };
    const sw = last(switches, r => r.timeMs < time || r.timeMs === time
      && ((r.order ?? 0) < order || after && r.order === order));
    if (sw) return { value: sw.actor === actor, source: 'switch' as const, id: sw.id };
    if (overrides?.some(row => row.subject.kind === 'actor' && row.values.onField?.value?.value === true)) {
      return { value: false, source: 'override' as const };
    }
    if (project.candidate.actors.length) return { value: project.candidate.actors[0].id === actor, source: 'default' as const, id: undefined };
  };
}

/** Validate hit fact overrides and on-field uniqueness across damage records. */
export function validateCombatStates(project: StateProject, context: z.RefinementCtx): void {
  const actors = new Set(project.candidate.actors.map(actor => actor.id));
  let invalid = false;
  const issue = (path: (string | number)[], message: string) => {
    invalid = true;
    context.addIssue({ code: 'custom', path, message });
  };
  const presence = createFieldPresenceReader(project);
  project.timeline.forEach((record, index) => {
    for (const [rowIndex, row] of (record.damage?.facts ?? []).entries()) {
      if (row.subject.kind === 'actor') {
        if (!actors.has(row.subject.id)) issue(['timeline', index, 'damage', 'facts', rowIndex], '命中覆盖引用的队员不存在。');
      }
      if (row.subject.kind === 'target' && row.subject.id !== 'target') issue(['timeline', index, 'damage', 'facts', rowIndex], '命中目标不存在。');
    }
    if (invalid || record.kind !== 'damage') return;
    const active = [...actors].filter(actor => presence(actor, record.timeMs, record.order, false, record.damage?.facts)?.value === true);
    if (active.length > 1) issue(['timeline', index, 'damage'], '命中覆盖与切人记录合并后不能有多位队员站场。');
  });
}
