import type { Project } from '@leyline/schema';
import { prepareExpandedHits, type AnalysisCritMode } from './evaluation-harness';
import {
  computeSubstatMarginalGainsWithPrepared,
  type MarginalStatKey,
  type RollTierMode,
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
    options?: {
      tier?: RollTierMode;
      maxSteps?: number;
      stats?: readonly MarginalStatKey[];
      rollSteps?: Partial<Record<MarginalStatKey, number>>;
    },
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
  options?: { forceCritMode?: AnalysisCritMode },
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

export { applyForcedCritMode } from '../shared/hit-evaluator';
export type { AnalysisCritMode } from './evaluation-harness';
export {
  STANDARD_FIVE_STAR_ROLL_STEPS,
  computeSubstatMarginalGains,
  type MarginalStatKey,
  type RollTierMode,
  type SubstatMarginalEntry,
  type SubstatMarginalResult,
} from './substat-marginal';
export {
  computeEffectAttributions,
  type EffectAttributionTarget,
  type EffectAttributionResult,
} from './effect-attribution';
export {
  computeMultiplierDiff,
  type MultiplierDiffResult,
} from './multiplier-diff';
export {
  computeCritBalance,
  type CritBalanceSummary,
} from './crit-balance';
