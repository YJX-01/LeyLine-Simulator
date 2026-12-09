import type { CalculationTraceNode, DamageResult, StructuredDamageOutput } from '@leyline/schema';
import {
  DELTA_EPSILON,
  collectFormulaNodes,
  evaluatedNumeric,
  traceNodeNumeric,
} from './evaluation-harness';

export interface MultiplierBucketDiff {
  id: string;
  label: string;
  tone: 'base' | 'bonus' | 'crit' | 'defense' | 'resistance' | 'reaction' | 'elevation';
  baselineValue: number;
  candidateValue: number;
  ratioChange: number;
}

export interface MultiplierDiffResult {
  baselineDamage: number;
  candidateDamage: number;
  totalRatioChange: number;
  buckets: MultiplierBucketDiff[];
}

function stageNumeric(output: StructuredDamageOutput, id: string): number | null {
  const stage = output.stages.find(entry => entry.id === id);
  return evaluatedNumeric(stage?.value);
}

function computeRatioChange(baselineValue: number, candidateValue: number): number {
  if (Math.abs(baselineValue) > 1e-12) {
    return (candidateValue - baselineValue) / baselineValue;
  }
  return Math.abs(candidateValue) <= 1e-12 ? 0 : 1;
}

function extractSingleContributorAggregateValues(
  output: StructuredDamageOutput,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
): {
  reactionBase: number | null;
  baseFactor: number | null;
  reactionFactor: number | null;
  flat: number;
  crit: number | null;
  resistance: number | null;
  elevation: number | null;
  withFlat: number | null;
} | null {
  if (output.computation.kind !== 'bound-aggregate' || output.contributorIds.length !== 1) return null;
  const outer = output.value.traceId ? traceById.get(output.value.traceId) : undefined;
  const inner = outer?.dependencies[0] ? traceById.get(outer.dependencies[0]) : undefined;
  const itemRootId = inner?.dependencies[0];
  const itemNodes = collectFormulaNodes(itemRootId, traceById);
  if (!itemNodes.size) return null;

  const reactionBase = traceNodeNumeric(itemNodes.get('reactionBase'));
  const baseFactor = traceNodeNumeric(itemNodes.get('baseFactor')) ?? 1;
  const reactionFactor = traceNodeNumeric(itemNodes.get('reactionFactor'));
  const flat = traceNodeNumeric(itemNodes.get('flatBaseBonus')) ?? 0;
  const withFlat = traceNodeNumeric(itemNodes.get('withFlat'));
  const resistance = traceNodeNumeric(itemNodes.get('resistanceFactor'));
  const elevation = traceNodeNumeric(itemNodes.get('elevationFactor')) ?? 1;
  const outputVal = evaluatedNumeric(output.value);

  let crit = traceNodeNumeric(itemNodes.get('critFactor'));
  if ((output.aggregation?.states.length ?? 0) > 1 && outputVal !== null && withFlat !== null && resistance !== null && elevation !== null) {
    const denom = withFlat * resistance * elevation;
    if (Math.abs(denom) > 1e-12) crit = outputVal / denom;
  }

  return {
    reactionBase,
    baseFactor,
    reactionFactor,
    flat,
    crit,
    resistance,
    elevation,
    withFlat,
  };
}

/**
 * Compare multiplier buckets between a baseline and candidate DamageResult.
 */
export function computeMultiplierDiff(
  baseline: DamageResult | undefined,
  candidate: DamageResult | undefined,
): MultiplierDiffResult | null {
  if (!baseline || !candidate) return null;
  const baselineDamage = baseline.value;
  const candidateDamage = candidate.value;
  if (baselineDamage === null || candidateDamage === null || !Number.isFinite(baselineDamage) || !Number.isFinite(candidateDamage)) {
    return null;
  }

  const bOut = baseline.structured?.outputs[0];
  const cOut = candidate.structured?.outputs[0];
  if (!bOut || !cOut) return null;

  const totalRatioChange = computeRatioChange(baselineDamage, candidateDamage);
  const buckets: MultiplierBucketDiff[] = [];

  const pushBucket = (
    id: string,
    label: string,
    tone: MultiplierBucketDiff['tone'],
    baselineValue: number | null,
    candidateValue: number | null,
  ) => {
    if (baselineValue === null || candidateValue === null) return;
    if (!Number.isFinite(baselineValue) || !Number.isFinite(candidateValue)) return;
    buckets.push({
      id,
      label,
      tone,
      baselineValue,
      candidateValue,
      ratioChange: computeRatioChange(baselineValue, candidateValue),
    });
  };

  const bTraceById = new Map((baseline.structured?.trace ?? []).map(node => [node.id, node]));
  const cTraceById = new Map((candidate.structured?.trace ?? []).map(node => [node.id, node]));

  const isOrdinary = stageNumeric(bOut, 'skill-base') !== null && stageNumeric(cOut, 'skill-base') !== null;
  if (isOrdinary) {
    const ordinaryBase = (out: StructuredDamageOutput): number | null => {
      const skillBase = stageNumeric(out, 'skill-base');
      if (skillBase === null) return null;
      const baseMultiplier = stageNumeric(out, 'base-multiplier') ?? 1;
      const baseFlat = stageNumeric(out, 'base-flat') ?? 0;
      const reactionBase = stageNumeric(out, 'reaction-base') ?? 0;
      return skillBase * baseMultiplier + baseFlat + reactionBase;
    };

    pushBucket('base', '基础伤害区', 'base', ordinaryBase(bOut), ordinaryBase(cOut));
    pushBucket('bonus', '增伤区', 'bonus', stageNumeric(bOut, 'bonus'), stageNumeric(cOut, 'bonus'));
    pushBucket('crit', '暴击区', 'crit', stageNumeric(bOut, 'crit'), stageNumeric(cOut, 'crit'));
    pushBucket('defense', '防御区', 'defense', stageNumeric(bOut, 'defense'), stageNumeric(cOut, 'defense'));
    pushBucket('resistance', '抗性区', 'resistance', stageNumeric(bOut, 'resistance'), stageNumeric(cOut, 'resistance'));

    const bAmp = stageNumeric(bOut, 'amplification') ?? 1;
    const cAmp = stageNumeric(cOut, 'amplification') ?? 1;
    if (Math.abs(bAmp - 1) > DELTA_EPSILON || Math.abs(cAmp - 1) > DELTA_EPSILON) {
      pushBucket('amplification', '增幅反应区', 'reaction', bAmp, cAmp);
    }

    const bElev = stageNumeric(bOut, 'ordinary-elevation') ?? 1;
    const cElev = stageNumeric(cOut, 'ordinary-elevation') ?? 1;
    if (Math.abs(bElev - 1) > DELTA_EPSILON || Math.abs(cElev - 1) > DELTA_EPSILON) {
      pushBucket('ordinary-elevation', '擢升区', 'elevation', bElev, cElev);
    }

    return {
      baselineDamage,
      candidateDamage,
      totalRatioChange,
      buckets,
    };
  }

  if (bOut.family === 'transformative' && cOut.family === 'transformative') {
    const bNodes = collectFormulaNodes(bOut.value.traceId, bTraceById);
    const cNodes = collectFormulaNodes(cOut.value.traceId, cTraceById);
    const bFlat = stageNumeric(bOut, 'reaction-flat') ?? 0;
    const cFlat = stageNumeric(cOut, 'reaction-flat') ?? 0;
    const bCrit = stageNumeric(bOut, 'crit') ?? 1;
    const cCrit = stageNumeric(cOut, 'crit') ?? 1;
    const bRes = stageNumeric(bOut, 'resistance');
    const cRes = stageNumeric(cOut, 'resistance');

    if (Math.abs(bFlat) <= DELTA_EPSILON && Math.abs(cFlat) <= DELTA_EPSILON) {
      const bFactor = stageNumeric(bOut, 'reaction-factor');
      const cFactor = stageNumeric(cOut, 'reaction-factor');
      const bLevel = traceNodeNumeric(bNodes.get('levelMultiplier'))
        ?? (bFactor && bRes && Math.abs(bFactor * bCrit * bRes) > 1e-12 ? baselineDamage / (bFactor * bCrit * bRes) : null);
      const cLevel = traceNodeNumeric(cNodes.get('levelMultiplier'))
        ?? (cFactor && cRes && Math.abs(cFactor * cCrit * cRes) > 1e-12 ? candidateDamage / (cFactor * cCrit * cRes) : null);

      pushBucket('base', '反应基础值', 'base', bLevel, cLevel);
      pushBucket('reaction-factor', '反应倍率区', 'reaction', bFactor, cFactor);
    } else {
      const bCore = traceNodeNumeric(bNodes.get('withFlat'))
        ?? (bRes && Math.abs(bCrit * bRes) > 1e-12 ? baselineDamage / (bCrit * bRes) : null);
      const cCore = traceNodeNumeric(cNodes.get('withFlat'))
        ?? (cRes && Math.abs(cCrit * cRes) > 1e-12 ? candidateDamage / (cCrit * cRes) : null);
      pushBucket('base', '核心伤害区', 'base', bCore, cCore);
    }

    if (Math.abs(bCrit - 1) > DELTA_EPSILON || Math.abs(cCrit - 1) > DELTA_EPSILON) {
      pushBucket('crit', '暴击区', 'crit', bCrit, cCrit);
    }
    pushBucket('resistance', '抗性区', 'resistance', bRes, cRes);

    return {
      baselineDamage,
      candidateDamage,
      totalRatioChange,
      buckets,
    };
  }

  const isReactionHit = stageNumeric(bOut, 'reaction-base') !== null && stageNumeric(cOut, 'reaction-base') !== null;
  if (isReactionHit) {
    const bFlat = stageNumeric(bOut, 'reaction-flat') ?? 0;
    const cFlat = stageNumeric(cOut, 'reaction-flat') ?? 0;
    const bBase = stageNumeric(bOut, 'reaction-base');
    const cBase = stageNumeric(cOut, 'reaction-base');
    const bBaseFactor = stageNumeric(bOut, 'reaction-base-factor') ?? 1;
    const cBaseFactor = stageNumeric(cOut, 'reaction-base-factor') ?? 1;
    const bReactionBonus = stageNumeric(bOut, 'reaction-bonus');
    const cReactionBonus = stageNumeric(cOut, 'reaction-bonus');

    if (Math.abs(bFlat) <= DELTA_EPSILON && Math.abs(cFlat) <= DELTA_EPSILON) {
      pushBucket('reaction-base', '基础伤害区', 'base', bBase, cBase);
      if (Math.abs(bBaseFactor - 1) > DELTA_EPSILON || Math.abs(cBaseFactor - 1) > DELTA_EPSILON) {
        pushBucket('reaction-base-factor', '基础增伤区', 'bonus', bBaseFactor, cBaseFactor);
      }
      pushBucket('reaction-bonus', '反应增伤区', 'reaction', bReactionBonus, cReactionBonus);
    } else {
      const bCore = bBase !== null && bReactionBonus !== null ? bBase * bBaseFactor * bReactionBonus + bFlat : null;
      const cCore = cBase !== null && cReactionBonus !== null ? cBase * cBaseFactor * cReactionBonus + cFlat : null;
      pushBucket('base', '核心伤害区', 'base', bCore, cCore);
    }

    pushBucket('crit', '暴击区', 'crit', stageNumeric(bOut, 'crit'), stageNumeric(cOut, 'crit'));
    pushBucket('resistance', '抗性区', 'resistance', stageNumeric(bOut, 'resistance'), stageNumeric(cOut, 'resistance'));

    const bElev = stageNumeric(bOut, 'elevation') ?? 1;
    const cElev = stageNumeric(cOut, 'elevation') ?? 1;
    if (Math.abs(bElev - 1) > DELTA_EPSILON || Math.abs(cElev - 1) > DELTA_EPSILON) {
      pushBucket('elevation', '擢升区', 'elevation', bElev, cElev);
    }

    return {
      baselineDamage,
      candidateDamage,
      totalRatioChange,
      buckets,
    };
  }

  const bAgg = extractSingleContributorAggregateValues(bOut, bTraceById);
  const cAgg = extractSingleContributorAggregateValues(cOut, cTraceById);
  if (bAgg && cAgg) {
    if (Math.abs(bAgg.flat) <= DELTA_EPSILON && Math.abs(cAgg.flat) <= DELTA_EPSILON) {
      pushBucket('reaction-base', '基础伤害区', 'base', bAgg.reactionBase, cAgg.reactionBase);
      if (
        bAgg.baseFactor !== null
        && cAgg.baseFactor !== null
        && (Math.abs(bAgg.baseFactor - 1) > DELTA_EPSILON || Math.abs(cAgg.baseFactor - 1) > DELTA_EPSILON)
      ) {
        pushBucket('reaction-base-factor', '基础增伤区', 'bonus', bAgg.baseFactor, cAgg.baseFactor);
      }
      pushBucket('reaction-bonus', '反应增伤区', 'reaction', bAgg.reactionFactor, cAgg.reactionFactor);
    } else {
      pushBucket('base', '核心伤害区', 'base', bAgg.withFlat, cAgg.withFlat);
    }

    pushBucket('crit', '暴击区', 'crit', bAgg.crit, cAgg.crit);
    pushBucket('resistance', '抗性区', 'resistance', bAgg.resistance, cAgg.resistance);

    if (
      bAgg.elevation !== null
      && cAgg.elevation !== null
      && (Math.abs(bAgg.elevation - 1) > DELTA_EPSILON || Math.abs(cAgg.elevation - 1) > DELTA_EPSILON)
    ) {
      pushBucket('elevation', '擢升区', 'elevation', bAgg.elevation, cAgg.elevation);
    }

    return {
      baselineDamage,
      candidateDamage,
      totalRatioChange,
      buckets,
    };
  }

  if (bOut.family === 'resistance-only' && cOut.family === 'resistance-only') {
    const bNodes = collectFormulaNodes(bOut.value.traceId, bTraceById);
    const cNodes = collectFormulaNodes(cOut.value.traceId, cTraceById);
    pushBucket('base', '基础伤害区', 'base', traceNodeNumeric(bNodes.get('basis')), traceNodeNumeric(cNodes.get('basis')));
    pushBucket('resistance', '抗性区', 'resistance', traceNodeNumeric(bNodes.get('rate')), traceNodeNumeric(cNodes.get('rate')));
  }

  return {
    baselineDamage,
    candidateDamage,
    totalRatioChange,
    buckets,
  };
}
