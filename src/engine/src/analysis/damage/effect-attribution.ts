import type { Project } from '@leyline/schema';
import { DELTA_EPSILON, prepareExpandedHit } from './evaluation-harness';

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
}

export interface EffectAttributionResult {
  baseDamage: number;
  entries: EffectAttributionEntry[];
}

/**
 * Measure each active effect group's marginal damage contribution by temporarily disabling its
 * valid runtime instances and re-evaluating the prepared hit.
 */
export function computeEffectAttributions(
  project: Project,
  recordId: string,
  targets: readonly EffectAttributionTarget[],
): EffectAttributionResult | null {
  const prepared = prepareExpandedHit(project, recordId);
  if (!prepared) return null;

  const baseDamage = prepared.evaluate();
  if (baseDamage === null || !Number.isFinite(baseDamage)) return null;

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
      prepared.runtime.context.effectRevisions = [
        ...nonOverridden,
        ...targetValidIds.map(instanceId => ({ instanceId, disabled: true })),
      ];
      const withoutDamage = prepared.evaluate();
      if (withoutDamage === null || !Number.isFinite(withoutDamage)) continue;

      const damageDelta = baseDamage - withoutDamage;
      if (Math.abs(damageDelta) <= DELTA_EPSILON) continue;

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
      });
    } finally {
      prepared.runtime.context.effectRevisions = baseRevisions.length ? baseRevisions : undefined;
    }
  }

  entries.sort((a, b) => b.gainRatio - a.gainRatio || b.damageDelta - a.damageDelta);

  return {
    baseDamage,
    entries,
  };
}
