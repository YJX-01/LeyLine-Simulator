import type { DamageResult } from '@leyline/schema';
import {
  DELTA_EPSILON,
  collectDependencyNodes,
  collectFormulaNodes,
  evaluatedNumeric,
  traceNodeNumeric,
} from './evaluation-harness';

export interface CritBalanceSummary {
  crittable: boolean;
  guaranteedCrit: boolean;
  critRate: number | null;
  effectiveCritRate: number | null;
  critDamage: number | null;
  nonCritDamage: number | null;
  expectedDamage: number | null;
  critDamageValue: number | null;
  critValueScore: number | null;
  optimalCritRate: number | null;
  optimalCritDamage: number | null;
  efficiency: number | null;
}

interface ExtractedCritTrace {
  hasCritNodes: boolean;
  isAggregate: boolean;
  contributorCount: number;
  critRate: number | null;
  clampedRate: number | null;
  critDamage: number | null;
  critFactor: number | null;
}

function extractCritTrace(result: DamageResult | undefined): ExtractedCritTrace {
  const output = result?.structured?.outputs[0];
  if (!output || !result?.structured) {
    return {
      hasCritNodes: false,
      isAggregate: false,
      contributorCount: 0,
      critRate: null,
      clampedRate: null,
      critDamage: null,
      critFactor: result?.parts.crit ?? null,
    };
  }

  const traceById = new Map(result.structured.trace.map(node => [node.id, node]));

  if (output.computation.kind === 'bound-aggregate') {
    const contributorCount = output.contributorIds.length;
    if (contributorCount !== 1) {
      return {
        hasCritNodes: true,
        isAggregate: true,
        contributorCount,
        critRate: null,
        clampedRate: null,
        critDamage: null,
        critFactor: null,
      };
    }

    const outer = output.value.traceId ? traceById.get(output.value.traceId) : undefined;
    const clampedNode = outer?.dependencies[1] ? traceById.get(outer.dependencies[1]) : undefined;
    const rawNode = clampedNode?.dependencies[0] ? traceById.get(clampedNode.dependencies[0]) : undefined;
    const inner = outer?.dependencies[0] ? traceById.get(outer.dependencies[0]) : undefined;
    const states = output.aggregation?.states ?? [];
    const critStateIndex = states.findIndex(state => state.id.endsWith('=true'));
    const itemTraceId = inner?.dependencies[critStateIndex >= 0 ? critStateIndex : 0] ?? inner?.dependencies[0];
    const itemNodes = collectFormulaNodes(itemTraceId, traceById);
    const critFactorNode = itemNodes.get('critFactor');
    const critDeps = collectDependencyNodes(critFactorNode?.id, traceById);
    const damageInput = critDeps.find(node => node.nodeId === 'critDamage');
    const rateInput = critDeps.find(node => node.nodeId === 'critRate');
    const clampedInput = critDeps.find(node => node.nodeId === 'clampedRate');

    return {
      hasCritNodes: true,
      isAggregate: true,
      contributorCount,
      critRate: traceNodeNumeric(rawNode) ?? traceNodeNumeric(rateInput),
      clampedRate: traceNodeNumeric(clampedNode) ?? traceNodeNumeric(clampedInput),
      critDamage: traceNodeNumeric(damageInput),
      critFactor: traceNodeNumeric(critFactorNode),
    };
  }

  const critStage = output.stages.find(stage => stage.id === 'crit');
  if (!critStage) {
    return {
      hasCritNodes: false,
      isAggregate: false,
      contributorCount: output.contributorIds.length,
      critRate: null,
      clampedRate: null,
      critDamage: null,
      critFactor: result.parts.crit ?? null,
    };
  }

  const critNodes = collectDependencyNodes(critStage.value.traceId, traceById);
  const rateNode = critNodes.find(node => node.nodeId === 'critRate');
  const clampedNode = critNodes.find(node => node.nodeId === 'clampedRate');
  const damageNode = critNodes.find(node => node.nodeId === 'critDamage');
  const stageVal = evaluatedNumeric(critStage.value);

  return {
    hasCritNodes: Boolean(rateNode || damageNode),
    isAggregate: false,
    contributorCount: output.contributorIds.length,
    critRate: traceNodeNumeric(rateNode),
    clampedRate: traceNodeNumeric(clampedNode),
    critDamage: traceNodeNumeric(damageNode),
    critFactor: stageVal ?? result.parts.crit ?? null,
  };
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/**
 * Summarize critical hit range, effective crit ratio, and 1:2 CV balance efficiency.
 */
export function computeCritBalance(options: {
  critical?: DamageResult;
  expected?: DamageResult;
  nonCriticalDamage?: number | null;
  guaranteedCrit?: boolean;
}): CritBalanceSummary {
  const { critical, expected } = options;
  const critTrace = extractCritTrace(critical);
  const expTrace = extractCritTrace(expected);

  const rawCritDamageVal = critical?.value != null && Number.isFinite(critical.value) ? critical.value : null;
  const rawExpectedVal = expected?.value != null && Number.isFinite(expected.value) ? expected.value : null;

  const isMultiContributor = expTrace.contributorCount > 1 || critTrace.contributorCount > 1;
  const hasStructured = Boolean(critical?.structured?.outputs[0] || expected?.structured?.outputs[0]);

  let crittable = false;
  if (isMultiContributor) {
    crittable = Boolean(
      (rawCritDamageVal !== null && rawExpectedVal !== null && Math.abs(rawCritDamageVal - rawExpectedVal) > DELTA_EPSILON)
      || (expected?.structured?.outputs[0]?.aggregation?.states.length ?? 0) > 1
      || (critical?.structured?.outputs[0]?.aggregation?.states.length ?? 0) > 1,
    );
  } else if (hasStructured) {
    const family = expected?.structured?.outputs[0]?.family ?? critical?.structured?.outputs[0]?.family;
    if (family === 'resistance-only') {
      crittable = false;
    } else {
      crittable = expTrace.hasCritNodes || critTrace.hasCritNodes;
    }
  } else if (critical || expected) {
    const cPart = critical?.parts.crit;
    const ePart = expected?.parts.crit;
    const bothOne = (cPart === 1 && (ePart === 1 || ePart == null)) || (ePart === 1 && cPart == null);
    crittable = (cPart != null || ePart != null) && !bothOne;
  }

  if (!crittable) {
    const singleDamage = rawExpectedVal ?? rawCritDamageVal ?? null;
    const nonCrit = options.nonCriticalDamage !== undefined && options.nonCriticalDamage !== null && Number.isFinite(options.nonCriticalDamage)
      ? options.nonCriticalDamage
      : singleDamage;
    return {
      crittable: false,
      guaranteedCrit: false,
      critRate: null,
      effectiveCritRate: null,
      critDamage: null,
      nonCritDamage: nonCrit,
      expectedDamage: rawExpectedVal ?? rawCritDamageVal ?? null,
      critDamageValue: rawCritDamageVal ?? rawExpectedVal ?? null,
      critValueScore: null,
      optimalCritRate: null,
      optimalCritDamage: null,
      efficiency: null,
    };
  }

  if (isMultiContributor) {
    return {
      crittable: true,
      guaranteedCrit: Boolean(options.guaranteedCrit),
      critRate: null,
      effectiveCritRate: null,
      critDamage: null,
      nonCritDamage: options.nonCriticalDamage !== undefined ? options.nonCriticalDamage : null,
      expectedDamage: rawExpectedVal,
      critDamageValue: rawCritDamageVal,
      critValueScore: null,
      optimalCritRate: null,
      optimalCritDamage: null,
      efficiency: null,
    };
  }

  const guaranteedCrit = options.guaranteedCrit !== undefined
    ? options.guaranteedCrit
    : Boolean(
      expected?.structured?.outputs[0]
      && expTrace.hasCritNodes
      && expTrace.critRate === null
      && expTrace.clampedRate === null
      && expTrace.critDamage !== null,
    );

  const critDamage = critTrace.critDamage
    ?? expTrace.critDamage
    ?? (critTrace.critFactor !== null && !critTrace.isAggregate ? critTrace.critFactor - 1 : null)
    ?? (critical?.parts.crit != null ? critical.parts.crit - 1 : null)
    ?? expected?.panel.stats.critDamage
    ?? critical?.panel.stats.critDamage
    ?? null;

  let critRate = expTrace.critRate
    ?? critTrace.critRate
    ?? expected?.panel.stats.critRate
    ?? critical?.panel.stats.critRate
    ?? null;

  let effectiveCritRate: number | null = guaranteedCrit
    ? 1
    : expTrace.clampedRate !== null
      ? expTrace.clampedRate
      : critRate !== null
        ? clamp01(critRate)
        : null;

  if (effectiveCritRate === null && critDamage !== null && critDamage > 0 && expTrace.critFactor !== null) {
    effectiveCritRate = clamp01((expTrace.critFactor - 1) / critDamage);
  }
  if (critRate === null && effectiveCritRate !== null && !guaranteedCrit) {
    critRate = effectiveCritRate;
  }

  let critDamageValue = rawCritDamageVal;
  let expectedDamage = rawExpectedVal ?? (guaranteedCrit ? rawCritDamageVal : null);

  if (critDamageValue === null && expectedDamage !== null && effectiveCritRate !== null && critDamage !== null) {
    const expCritFactor = 1 + effectiveCritRate * critDamage;
    if (expCritFactor > 0) critDamageValue = (expectedDamage / expCritFactor) * (1 + critDamage);
  }

  let nonCritDamage: number | null = options.nonCriticalDamage !== undefined && options.nonCriticalDamage !== null && Number.isFinite(options.nonCriticalDamage)
    ? options.nonCriticalDamage
    : null;

  if (nonCritDamage === null) {
    const critMult = critTrace.critFactor ?? (critDamage !== null ? 1 + critDamage : null);
    if (critDamageValue !== null && critMult !== null && critMult > 0) {
      nonCritDamage = critDamageValue / critMult;
    } else if (expectedDamage !== null && expTrace.critFactor !== null && expTrace.critFactor > 0) {
      nonCritDamage = expectedDamage / expTrace.critFactor;
    }
  }

  if (expectedDamage === null && nonCritDamage !== null && effectiveCritRate !== null && critDamage !== null) {
    expectedDamage = nonCritDamage * (1 + effectiveCritRate * critDamage);
  }
  if (critDamageValue === null && nonCritDamage !== null && critDamage !== null) {
    critDamageValue = nonCritDamage * (1 + critDamage);
  }

  let critValueScore: number | null = null;
  let optimalCritRate: number | null = null;
  let optimalCritDamage: number | null = null;
  let efficiency: number | null = null;

  if (effectiveCritRate !== null && critDamage !== null && Number.isFinite(effectiveCritRate) && Number.isFinite(critDamage)) {
    const safeCritDamage = Math.max(0, critDamage);
    critValueScore = 2 * effectiveCritRate + safeCritDamage;
    optimalCritRate = clamp01(critValueScore / 4);
    optimalCritDamage = Math.max(0, critValueScore - 2 * optimalCritRate);
    const currentMult = 1 + effectiveCritRate * safeCritDamage;
    const optimalMult = 1 + optimalCritRate * optimalCritDamage;
    efficiency = optimalMult > 0 ? currentMult / optimalMult : 1;
  }

  return {
    crittable: true,
    guaranteedCrit,
    critRate,
    effectiveCritRate,
    critDamage,
    nonCritDamage,
    expectedDamage,
    critDamageValue,
    critValueScore,
    optimalCritRate,
    optimalCritDamage,
    efficiency,
  };
}
