import type { Project, QuantityUnit } from '@leyline/schema';
import {
  DELTA_EPSILON,
  prepareExpandedHits,
  type AnalysisCritMode,
  type PreparedHitsContext,
} from './evaluation-harness';

export type MarginalStatKey =
  | 'critRate'
  | 'critDamage'
  | 'attackPercent'
  | 'hpPercent'
  | 'defensePercent'
  | 'elementalMastery'
  | 'energyRecharge'
  | 'attack'
  | 'hp'
  | 'defense';

export type RollTierMode = 'average' | 'max';

export interface SubstatCurvePoint {
  rolls: number;
  addedValue: number;
  damage: number;
  cumulativeGain: number;
  marginalGain: number;
}

export interface SubstatMarginalEntry {
  stat: MarginalStatKey;
  stepValue: number;
  singleRollDamage: number;
  singleRollDelta: number;
  singleRollGain: number;
  equivalentRatio: number;
  curve: SubstatCurvePoint[];
}

export interface SubstatMarginalResult {
  baseDamage: number;
  tier: RollTierMode;
  maxSteps: number;
  entries: SubstatMarginalEntry[];
}

/** Standard 5-star artifact substat roll step sizes (average and max roll). */
export const STANDARD_FIVE_STAR_ROLL_STEPS: Readonly<Record<RollTierMode, Readonly<Record<MarginalStatKey, number>>>> = Object.freeze({
  average: Object.freeze({
    critRate: 0.03305,
    critDamage: 0.06605,
    attackPercent: 0.04955,
    hpPercent: 0.04955,
    defensePercent: 0.06195,
    elementalMastery: 19.815,
    energyRecharge: 0.05505,
    attack: 16.535,
    hp: 253.94,
    defense: 19.675,
  }),
  max: Object.freeze({
    critRate: 0.0389,
    critDamage: 0.0777,
    attackPercent: 0.0583,
    hpPercent: 0.0583,
    defensePercent: 0.0729,
    elementalMastery: 23.31,
    energyRecharge: 0.0648,
    attack: 19.45,
    hp: 298.75,
    defense: 23.15,
  }),
});

const DEFAULT_MARGINAL_STATS: readonly MarginalStatKey[] = [
  'critRate',
  'critDamage',
  'attackPercent',
  'hpPercent',
  'defensePercent',
  'elementalMastery',
  'energyRecharge',
  'attack',
  'hp',
  'defense',
];

const INPUT_KEY_MAP: Readonly<Record<MarginalStatKey, string>> = {
  critRate: 'critRate',
  critDamage: 'critDamage',
  attackPercent: 'attackPercent',
  hpPercent: 'hpPercent',
  defensePercent: 'defensePercent',
  elementalMastery: 'elementalMastery',
  energyRecharge: 'energyRecharge',
  attack: 'flatAttack',
  hp: 'flatHp',
  defense: 'flatDefense',
};

const STAT_UNIT_MAP: Readonly<Record<MarginalStatKey, QuantityUnit>> = {
  critRate: 'scalar',
  critDamage: 'scalar',
  attackPercent: 'scalar',
  hpPercent: 'scalar',
  defensePercent: 'scalar',
  elementalMastery: 'elementalMastery',
  energyRecharge: 'scalar',
  attack: 'attack',
  hp: 'hp',
  defense: 'defense',
};

export interface SubstatMarginalOptions {
  tier?: RollTierMode;
  maxSteps?: number;
  stats?: readonly MarginalStatKey[];
  rollSteps?: Partial<Record<MarginalStatKey, number>>;
  forceCritMode?: AnalysisCritMode;
}

/**
 * Evaluate 1..maxSteps artifact substat marginal gains on an already-prepared hit context.
 * Caller owns the prepared context; this function always restores mutated actor inputs.
 */
export function computeSubstatMarginalGainsWithPrepared(
  prepared: PreparedHitsContext,
  actorId: string,
  options?: Omit<SubstatMarginalOptions, 'forceCritMode'>,
): SubstatMarginalResult | null {
  if (!prepared.runtime.builds.has(actorId)) return null;
  const targetActor = prepared.runtime.context.actors.find(actor => actor.id === actorId);
  if (!targetActor) return null;

  const tier: RollTierMode = options?.tier ?? 'average';
  const rawSteps = options?.maxSteps ?? 10;
  if (!Number.isFinite(rawSteps)) return null;
  const maxSteps = Math.max(1, Math.floor(rawSteps));

  const baseDamage = prepared.evaluate();
  if (baseDamage === null || !Number.isFinite(baseDamage)) return null;

  const requestedStats = options?.stats?.length ? [...new Set(options.stats)] : DEFAULT_MARGINAL_STATS;
  const entries: SubstatMarginalEntry[] = [];

  for (const stat of requestedStats) {
    const stepValue = options?.rollSteps?.[stat] ?? STANDARD_FIVE_STAR_ROLL_STEPS[tier][stat];
    if (!Number.isFinite(stepValue) || stepValue <= 0) continue;

    const inputKey = INPUT_KEY_MAP[stat];
    const prevFact = targetActor.inputs[inputKey];
    const prevValue = prevFact?.value?.kind === 'quantity' ? prevFact.value.value : 0;
    const unit = prevFact?.value?.kind === 'quantity' ? prevFact.value.unit : STAT_UNIT_MAP[stat];
    const provenance = prevFact?.provenance ?? 'derived';
    const sourceRefs = prevFact?.sourceRefs ?? [];

    const evaluateAtRolls = (rolls: number): number | null => {
      targetActor.inputs[inputKey] = {
        value: { kind: 'quantity', unit, value: prevValue + rolls * stepValue },
        provenance,
        sourceRefs,
      };
      return prepared.evaluate();
    };

    try {
      const d1 = evaluateAtRolls(1);
      if (d1 === null || !Number.isFinite(d1)) continue;

      const dMax = maxSteps === 1 ? d1 : evaluateAtRolls(maxSteps);
      if (dMax === null || !Number.isFinite(dMax)) continue;

      if (Math.abs(d1 - baseDamage) <= DELTA_EPSILON && Math.abs(dMax - baseDamage) <= DELTA_EPSILON) {
        continue;
      }

      const curve: SubstatCurvePoint[] = [];
      let prevDamage = baseDamage;
      let validCurve = true;

      for (let rolls = 1; rolls <= maxSteps; rolls++) {
        const damage = rolls === 1 ? d1 : rolls === maxSteps ? dMax : evaluateAtRolls(rolls);
        if (damage === null || !Number.isFinite(damage)) {
          validCurve = false;
          break;
        }
        const cumulativeGain = baseDamage !== 0 ? (damage - baseDamage) / baseDamage : 0;
        const marginalGain = baseDamage !== 0 ? (damage - prevDamage) / baseDamage : 0;
        curve.push({
          rolls,
          addedValue: rolls * stepValue,
          damage,
          cumulativeGain,
          marginalGain,
        });
        prevDamage = damage;
      }

      if (!validCurve || !curve.length) continue;

      const singleRollDelta = d1 - baseDamage;
      const singleRollGain = baseDamage !== 0 ? singleRollDelta / baseDamage : 0;
      entries.push({
        stat,
        stepValue,
        singleRollDamage: d1,
        singleRollDelta,
        singleRollGain,
        equivalentRatio: 0,
        curve,
      });
    } finally {
      if (prevFact === undefined) delete targetActor.inputs[inputKey];
      else targetActor.inputs[inputKey] = prevFact;
    }
  }

  entries.sort((a, b) => b.singleRollGain - a.singleRollGain || b.singleRollDelta - a.singleRollDelta);
  const topGain = entries[0]?.singleRollGain ?? 0;
  for (const entry of entries) {
    entry.equivalentRatio = topGain > 0 ? entry.singleRollGain / topGain : 0;
  }

  return {
    baseDamage,
    tier,
    maxSteps,
    entries,
  };
}

/**
 * Evaluate 1..maxSteps artifact substat marginal gains on a prepared runtime without re-preparing builds
 * or computing full attribute panels on every roll step.
 * Supports either a single damage record ID or a multi-hit record ID list.
 */
export function computeSubstatMarginalGains(
  project: Project,
  actorId: string,
  recordIdOrIds: string | readonly string[],
  options?: SubstatMarginalOptions,
): SubstatMarginalResult | null {
  const prepared = prepareExpandedHits(
    project,
    recordIdOrIds,
    options?.forceCritMode ? { forceCritMode: options.forceCritMode } : undefined,
  );
  if (!prepared) return null;
  return computeSubstatMarginalGainsWithPrepared(prepared, actorId, options);
}
