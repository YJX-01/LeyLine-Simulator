import type { Project } from '@leyline/schema';
import {
  DELTA_EPSILON,
  prepareExpandedHits,
  type AnalysisCritMode,
  type PreparedHitsContext,
} from './evaluation-harness';

export interface EffectAttributionTarget {
  id: string;
  label: string;
  source: string;
  category?: string;
  tone?: string;
  instanceIds: readonly string[];
}

export interface EffectAttributionEntry {
  id: string;
  label: string;
  source: string;
  category?: string;
  tone?: string;
  withoutDamage: number;
  damageDelta: number;
  gainRatio: number;
  shareRatio: number;
  /** Number of target damage records whose damage changed when this effect group was disabled. */
  affectedRecordCount: number;
  /** Total number of target damage records evaluated. */
  totalRecordCount: number;
  /** Exact IDs of target damage records whose damage changed when this effect group was disabled. */
  affectedRecordIds?: string[];
  /** Per-record damage deltas (`base - without`) for affected records. */
  recordDeltas?: Record<string, number>;
}

export interface EffectAttributionResult {
  baseDamage: number;
  /** Total number of target damage records evaluated. */
  recordCount: number;
  entries: EffectAttributionEntry[];
}

function sumValues(values: readonly (number | null)[]): number | null {
  let total = 0;
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (value === null || !Number.isFinite(value)) return null;
    total += value;
  }
  return Number.isFinite(total) ? total : null;
}

/** Measure each active effect group's marginal damage contribution on an already-prepared hit context. */
export function computeEffectAttributionsWithPrepared(
  prepared: PreparedHitsContext,
  targets: readonly EffectAttributionTarget[],
): EffectAttributionResult | null {
  const baseValues = prepared.evaluateEach();
  const baseDamage = sumValues(baseValues);
  if (baseDamage === null) return null;

  const totalRecordCount = prepared.records.length;
  const baseRevisions = prepared.runtime.context.effectRevisions
    ? prepared.runtime.context.effectRevisions.map(revision => ({ ...revision }))
    : [];

  const entries: EffectAttributionEntry[] = [];

  for (const target of targets) {
    const targetValidIds = [...new Set(target.instanceIds.filter(id => prepared.availableInstanceIds.has(id)))];
    if (!targetValidIds.length) continue;

    const targetIdSet = new Set(targetValidIds);
    const nonOverridden = baseRevisions.filter(revision => !targetIdSet.has(revision.instanceId));

    try {
      prepared.setEffectRevisions([
        ...nonOverridden,
        ...targetValidIds.map(instanceId => ({ instanceId, disabled: true })),
      ]);
      const withoutValues = prepared.evaluateEach();
      const withoutDamage = sumValues(withoutValues);
      if (withoutDamage === null) continue;

      const damageDelta = baseDamage - withoutDamage;
      if (Math.abs(damageDelta) <= DELTA_EPSILON) continue;

      let affectedRecordCount = 0;
      const affectedRecordIds: string[] = [];
      const recordDeltas: Record<string, number> = {};
      for (let i = 0; i < totalRecordCount; i++) {
        const recordDelta = baseValues[i]! - withoutValues[i]!;
        if (Math.abs(recordDelta) > DELTA_EPSILON) {
          affectedRecordCount++;
          const recId = prepared.records[i].id;
          affectedRecordIds.push(recId);
          recordDeltas[recId] = recordDelta;
        }
      }

      const gainRatio = withoutDamage > 0 ? damageDelta / withoutDamage : 0;
      const shareRatio = baseDamage > 0 ? damageDelta / baseDamage : 0;

      entries.push({
        id: target.id,
        label: target.label,
        source: target.source,
        ...(target.category !== undefined ? { category: target.category } : {}),
        ...(target.tone !== undefined ? { tone: target.tone } : {}),
        withoutDamage,
        damageDelta,
        gainRatio,
        shareRatio,
        affectedRecordCount,
        totalRecordCount,
        affectedRecordIds,
        recordDeltas,
      });
    } finally {
      prepared.setEffectRevisions(baseRevisions.length ? baseRevisions : undefined);
    }
  }

  entries.sort((a, b) => b.damageDelta - a.damageDelta || b.shareRatio - a.shareRatio);

  return {
    baseDamage,
    recordCount: totalRecordCount,
    entries,
  };
}

/**
 * Measure each active effect group's marginal damage contribution by temporarily disabling its
 * valid runtime instances and re-evaluating the prepared hit(s).
 */
export function computeEffectAttributions(
  project: Project,
  recordIdOrIds: string | readonly string[],
  targets: readonly EffectAttributionTarget[],
  options?: {
    forceCritMode?: AnalysisCritMode;
  },
): EffectAttributionResult | null {
  const prepared = prepareExpandedHits(
    project,
    recordIdOrIds,
    options?.forceCritMode ? { forceCritMode: options.forceCritMode } : undefined,
  );
  if (!prepared) return null;
  return computeEffectAttributionsWithPrepared(prepared, targets);
}
