import {
  combatContextSchema,
  definitionKey,
  projectSchema,
  type CalculationTraceNode,
  type CombatContext,
  type EvaluatedValue,
  type Project,
  type QuantityUnit,
  type DamageResult,
  type StructuredDamageOutput,
} from '@leyline/schema';
import { compiledData, type CompiledData } from '../../calculation/core/compile';
import {
  evaluateProjectStates,
  prepareProjectRuntime,
  runtimeEffectViews,
  updateHitOccurrences,
  type ProjectRuntime,
} from '../../calculation/project/project';
import { validateContextDefinitions, type PreparedBoundEvaluation } from '../../calculation/runtime/context';
import {
  applyForcedCritMode,
  buildHitEvaluator,
  checkHitOutcome,
  type AnalysisCritMode,
  type RecordEntry,
} from '../fast-evaluator/hit-evaluator';

const DELTA_EPSILON = 1e-6;


interface PreparedHitsContext {
  expanded: Project;
  records: readonly RecordEntry[];
  runtime: ProjectRuntime;
  data: CompiledData;
  availableInstanceIds: Set<string>;
  setEffectRevisions: (revisions: CombatContext['effectRevisions']) => void;
  evaluateEach: () => (number | null)[];
  evaluate: () => number | null;
}

function normalizeRecordIds(recordIdOrIds: string | readonly string[]): string[] {
  if (typeof recordIdOrIds === 'string') return [recordIdOrIds];
  return [...new Set(recordIdOrIds)];
}

export function prepareExpandedHits(
  project: Project,
  recordIdOrIds: string | readonly string[],
  options?: { forceCritMode?: AnalysisCritMode },
): PreparedHitsContext | null {
  const parsed = projectSchema.safeParse(project);
  if (!parsed.success) return null;

  const expanded = parsed.data;
  const ids = normalizeRecordIds(recordIdOrIds);
  if (!ids.length) return null;

  const recordById = new Map(expanded.timeline.map(entry => [entry.id, entry]));
  const rawRecords: RecordEntry[] = [];
  for (const id of ids) {
    const record = recordById.get(id);
    if (!record || record.kind !== 'damage' || (!record.damage && !record.sceneHit && !record.reactionEvent)) {
      return null;
    }
    rawRecords.push(record);
  }

  const prepared = prepareProjectRuntime(expanded);
  if (!prepared.ok) return null;
  const { runtime } = prepared;

  if (expanded.actionStates?.length) {
    evaluateProjectStates(runtime, expanded.actionStates);
    updateHitOccurrences(runtime, expanded.timeline);
  }

  const data = compiledData(runtime.team.program);
  if (!data) return null;

  const availableInstanceIds = new Set(runtimeEffectViews(runtime, () => true).map(view => view.id));
  if (expanded.effectRevisions?.length) {
    const filtered = expanded.effectRevisions
      .filter(item => availableInstanceIds.has(item.instanceId))
      .map(({ instanceId, disabled, value }) => ({
        instanceId,
        disabled,
        ...(value ? { value: { kind: 'quantity' as const, ...value } } : {}),
      }));
    runtime.context.effectRevisions = filtered.length ? filtered : undefined;
  } else {
    runtime.context.effectRevisions = undefined;
  }

  let validation: ReturnType<typeof validateContextDefinitions> | null = null;
  const needsContextValidation = rawRecords.some(record => !record.sceneHit && checkHitOutcome(record) === 'proceed');
  if (needsContextValidation) {
    const parsedContext = combatContextSchema.safeParse(runtime.context);
    if (parsedContext.success) {
      runtime.context = parsedContext.data;
      validation = validateContextDefinitions(data, runtime.context);
    }
  }

  const records = rawRecords.map(record => applyForcedCritMode(record, options?.forceCritMode));
  const boundEvaluators: PreparedBoundEvaluation[] = [];
  const evaluators = records.map(record =>
    buildHitEvaluator(runtime, data, record, validation, { boundEvaluators }) ?? (() => null),
  );

  const setEffectRevisions = (revisions: CombatContext['effectRevisions']) => {
    runtime.context.effectRevisions = revisions;
    for (let i = 0; i < boundEvaluators.length; i++) {
      boundEvaluators[i].setEffectRevisions(revisions);
    }
  };

  const evaluateEach = (): (number | null)[] => {
    const values: (number | null)[] = new Array(evaluators.length);
    for (let i = 0; i < evaluators.length; i++) {
      values[i] = evaluators[i]();
    }
    return values;
  };

  const evaluate = (): number | null => {
    let total = 0;
    for (let i = 0; i < evaluators.length; i++) {
      const value = evaluators[i]();
      if (value === null || !Number.isFinite(value)) return null;
      total += value;
    }
    return Number.isFinite(total) ? total : null;
  };

  return {
    expanded,
    records,
    runtime,
    data,
    availableInstanceIds,
    setEffectRevisions,
    evaluateEach,
    evaluate,
  };
}

function evaluatedNumeric(value: EvaluatedValue | undefined): number | null {
  if (!value || value.state !== 'known' || value.value.kind !== 'quantity') {
    return null;
  }
  return Number.isFinite(value.value.value) ? value.value.value : null;
}

function traceNodeNumeric(node: CalculationTraceNode | undefined): number | null {
  if (!node || node.state !== 'known' || node.value?.kind !== 'quantity') return null;
  return Number.isFinite(node.value.value) ? node.value.value : null;
}

function collectFormulaNodes(
  rootId: string | undefined,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
): Map<string, CalculationTraceNode> {
  const map = new Map<string, CalculationTraceNode>();
  if (!rootId) return map;
  const root = traceById.get(rootId);
  if (!root) return map;
  const targetKey = definitionKey(root.definition);
  const seen = new Set<string>();
  const pending = [rootId];
  while (pending.length) {
    const id = pending.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = traceById.get(id);
    if (!node || definitionKey(node.definition) !== targetKey) continue;
    if (!map.has(node.nodeId)) map.set(node.nodeId, node);
    pending.push(...node.dependencies);
  }
  return map;
}

function collectDependencyNodes(
  rootId: string | undefined,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
): CalculationTraceNode[] {
  if (!rootId) return [];
  const seen = new Set<string>();
  const pending = [rootId];
  const nodes: CalculationTraceNode[] = [];
  while (pending.length) {
    const id = pending.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = traceById.get(id);
    if (!node) continue;
    nodes.push(node);
    pending.push(...node.dependencies);
  }
  return nodes;
}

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

export interface SubstatMarginalEntry {
  stat: MarginalStatKey;
  stepValue: number;
  singleRollDamage: number;
  singleRollDelta: number;
  singleRollGain: number;
  equivalentRatio: number;
  curve: {
    rolls: number;
    addedValue: number;
    damage: number;
    cumulativeGain: number;
    marginalGain: number;
  }[];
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

export function computeSubstatMarginalGainsWithPrepared(
  prepared: PreparedHitsContext,
  actorId: string,
  options?: {
    tier?: RollTierMode;
    maxSteps?: number;
    stats?: readonly MarginalStatKey[];
    rollSteps?: Partial<Record<MarginalStatKey, number>>;
  },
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

      const curve: SubstatMarginalEntry['curve'] = [];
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
  options?: {
    tier?: RollTierMode;
    maxSteps?: number;
    stats?: readonly MarginalStatKey[];
    rollSteps?: Partial<Record<MarginalStatKey, number>>;
    forceCritMode?: AnalysisCritMode;
  },
): SubstatMarginalResult | null {
  const prepared = prepareExpandedHits(
    project,
    recordIdOrIds,
    options?.forceCritMode ? { forceCritMode: options.forceCritMode } : undefined,
  );
  if (!prepared) return null;
  return computeSubstatMarginalGainsWithPrepared(prepared, actorId, options);
}

export interface EffectAttributionTarget {
  id: string;
  label: string;
  source: string;
  category?: string;
  tone?: string;
  instanceIds: readonly string[];
}

export interface EffectAttributionResult {
  baseDamage: number;
  /** Total number of target damage records evaluated. */
  recordCount: number;
  entries: {
    id: string;
    label: string;
    source: string;
    category?: string;
    tone?: string;
    withoutDamage: number;
    damageDelta: number;
    gainRatio: number;
    shareRatio: number;
    affectedRecordCount: number;
    totalRecordCount: number;
    affectedRecordIds?: string[];
    recordDeltas?: Record<string, number>;
  }[];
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

  const entries: EffectAttributionResult['entries'] = [];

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

export interface MultiplierDiffResult {
  baselineDamage: number;
  candidateDamage: number;
  totalRatioChange: number;
  buckets: {
    id: string;
    label: string;
    tone: 'base' | 'bonus' | 'crit' | 'defense' | 'resistance' | 'reaction' | 'elevation';
    baselineValue: number;
    candidateValue: number;
    ratioChange: number;
  }[];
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
  const buckets: MultiplierDiffResult['buckets'] = [];

  const pushBucket = (
    id: string,
    label: string,
    tone: MultiplierDiffResult['buckets'][number]['tone'],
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

export type { AnalysisCritMode } from '../fast-evaluator/hit-evaluator';
