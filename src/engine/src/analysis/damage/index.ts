import type { Project } from '@leyline/schema';
import { prepareExpandedHits, type PrepareHitsOptions } from './evaluation-harness';
import {
  computeSubstatMarginalGainsWithPrepared,
  type SubstatMarginalOptions,
  type SubstatMarginalResult,
} from './substat-marginal';
import {
  computeEffectAttributionsWithPrepared,
  type EffectAttributionResult,
  type EffectAttributionTarget,
} from './effect-attribution';

export interface DamageAnalysisSession {
  readonly recordCount: number;
  computeSubstatMarginals: (
    actorId: string,
    options?: Omit<SubstatMarginalOptions, 'forceCritMode'>,
  ) => SubstatMarginalResult | null;
  computeEffectAttributions: (targets: readonly EffectAttributionTarget[]) => EffectAttributionResult | null;
}

/**
 * Prepare a single reusable hit-evaluation runtime shared across multi-actor substat marginals
 * and effect attributions, avoiding redundant project validation and evaluator compilation.
 */
export function createDamageAnalysisSession(
  project: Project,
  recordIdOrIds: string | readonly string[],
  options?: PrepareHitsOptions,
): DamageAnalysisSession | null {
  const prepared = prepareExpandedHits(project, recordIdOrIds, options);
  if (!prepared) return null;
  return {
    recordCount: prepared.records.length,
    computeSubstatMarginals: (actorId, marginalOptions) =>
      computeSubstatMarginalGainsWithPrepared(prepared, actorId, marginalOptions),
    computeEffectAttributions: targets => computeEffectAttributionsWithPrepared(prepared, targets),
  };
}

export {
  applyForcedCritMode,
} from '../shared/hit-evaluator';
export type {
  AnalysisCritMode,
} from './evaluation-harness';
export {
  STANDARD_FIVE_STAR_ROLL_STEPS,
  computeSubstatMarginalGains,
  type MarginalStatKey,
  type RollTierMode,
  type SubstatCurvePoint,
  type SubstatMarginalEntry,
  type SubstatMarginalOptions,
  type SubstatMarginalResult,
} from './substat-marginal';
export {
  computeEffectAttributions,
  type EffectAttributionTarget,
  type EffectAttributionEntry,
  type EffectAttributionResult,
} from './effect-attribution';
export {
  computeMultiplierDiff,
  type MultiplierBucketDiff,
  type MultiplierDiffResult,
} from './multiplier-diff';
export {
  computeCritBalance,
  type CritBalanceSummary,
} from './crit-balance';
