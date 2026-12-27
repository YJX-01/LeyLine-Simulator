import {
  definitionKey,
  findBuildHit,
  isTransformative,
  type CalculationTraceNode,
  type DamageResult,
  type Project,
} from '@leyline/schema';
import { evaluateSingleHit, evaluateSingleHitWithRuntime } from '../../calculation/project/project';
import type { ProjectRuntime } from '../../calculation/project/project-eval';
import {
  applyForcedCritMode,
  compareTimelineRecords,
  projectWithCritModes,
  type AnalysisCritMode,
} from '../../calculation/project/project-primitives';
import { calculatorCritProject, prepareCalculatorEvaluationProject } from '../../calculation/snapshot';
import { evaluateTimeline } from '../../timeline/evaluate';
import type { AnalysisTargetSpec } from '../fast-evaluator/hit-evaluator';
import type { MarginalStatKey, RollTierMode } from '../artifact-rolls';
import { computeCritBalance, type CritBalanceSummary } from './crit-balance';
import {
  computeEffectAttributionsWithPrepared,
  type EffectAttributionResult,
  type EffectAttributionTarget,
} from './effect-attribution';
import { computeMultiplierDiff, type MultiplierDiffResult } from './multiplier-diff';
import { prepareExpandedHits } from './prepared-hits';
import {
  computeSubstatMarginalGainsWithPrepared,
  type SubstatMarginalResult,
} from './substat-marginal';

export interface TraceEffectGroup {
  id: string;
  ownerId?: string;
  sampleNode: CalculationTraceNode;
  sampleInstanceId: string;
  instanceIds: string[];
}

export interface DamageAnalysisActorMarginal {
  actorId: string;
  actorName: string;
  marginal: SubstatMarginalResult;
}

interface DamageAnalysisWorkflowRequest {
  target: AnalysisTargetSpec;
  tier: RollTierMode;
  critMode: 'expected' | 'critical';
  maxSteps?: number;
  rollSteps?: Partial<Record<MarginalStatKey, number>>;
  resolveAttributionTargets?: (prepared: Project, groups: readonly TraceEffectGroup[]) => EffectAttributionTarget[];
}

export interface DamageAnalysisWorkflowResult {
  marginal: SubstatMarginalResult | null;
  marginalsByActor?: DamageAnalysisActorMarginal[];
  attributions: EffectAttributionResult | null;
  multiplierDiff: MultiplierDiffResult | null;
  critBalance: CritBalanceSummary | null;
  recordCount: number;
  totalExpectedDamage: number | null;
}

/** Parse a canonical 4-tuple effect instance ID JSON string (`[ownerId, namespace, buffId, sourceEventId]`). */
export function parseEffectInstanceId(instanceId: string): {
  ownerId?: string;
  namespace?: string;
  buffId?: string;
  sourceEventId?: string | null;
} {
  try {
    const parsed: unknown = JSON.parse(instanceId);
    if (!Array.isArray(parsed) || parsed.length !== 4) return {};
    const [ownerId, namespace, buffId, sourceEventId] = parsed;
    return {
      ownerId: typeof ownerId === 'string' ? ownerId : undefined,
      namespace: typeof namespace === 'string' ? namespace : undefined,
      buffId: typeof buffId === 'string' ? buffId : undefined,
      sourceEventId: typeof sourceEventId === 'string' || sourceEventId === null ? sourceEventId : undefined,
    };
  } catch {
    return {};
  }
}

/**
 * Extract unique effect trace groups from one or more evaluated damage results.
 * Single-record mode keys by `effectInstanceId`; multi-record timeline mode groups by `ownerId|buffKey`.
 */
function collectTraceEffectGroups(
  reals: readonly (DamageResult | undefined)[],
  groupByBuff: boolean,
): TraceEffectGroup[] {
  const grouped = new Map<string, TraceEffectGroup & { instanceSet: Set<string> }>();
  for (const real of reals) {
    for (const node of real?.structured?.trace ?? []) {
      if (node.kind !== 'effect') continue;
      const instanceId = node.context?.effectInstanceId;
      if (typeof instanceId !== 'string' || !instanceId.length) continue;
      const parsed = parseEffectInstanceId(instanceId);
      const ownerId = node.context?.actorId ?? parsed.ownerId;
      const defKey = definitionKey(node.definition);
      const buffKey = parsed.buffId
        ? definitionKey({ namespace: parsed.namespace ?? node.definition.namespace, id: parsed.buffId })
        : defKey;
      const groupKey = groupByBuff ? `${ownerId ?? ''}|${buffKey}` : instanceId;
      const existing = grouped.get(groupKey);
      if (existing) {
        if (!existing.instanceSet.has(instanceId)) {
          existing.instanceSet.add(instanceId);
          existing.instanceIds.push(instanceId);
        }
        continue;
      }
      grouped.set(groupKey, {
        id: groupKey,
        ownerId,
        sampleNode: node,
        sampleInstanceId: instanceId,
        instanceIds: [instanceId],
        instanceSet: new Set([instanceId]),
      });
    }
  }
  return [...grouped.values()].map(({ instanceSet: _omit, ...group }) => group);
}

/** Normalize crit-balance metadata for transformative reactions with zero crit stats (no transformative crit grant). */
function normalizeCritBalanceForRecord(
  record: Project['timeline'][number] | undefined,
  rawCritBalance: CritBalanceSummary,
): CritBalanceSummary {
  if (!(
    record?.reactionEvent
    && isTransformative(record.reactionEvent.family)
    && rawCritBalance.crittable
    && (rawCritBalance.effectiveCritRate ?? 0) <= 0
    && (rawCritBalance.critDamage ?? 0) <= 0
  )) {
    return rawCritBalance;
  }
  return {
    crittable: false,
    guaranteedCrit: false,
    critRate: null,
    effectiveCritRate: null,
    critDamage: null,
    nonCritDamage: rawCritBalance.nonCritDamage ?? rawCritBalance.expectedDamage ?? rawCritBalance.critDamageValue,
    expectedDamage: rawCritBalance.expectedDamage ?? rawCritBalance.critDamageValue,
    critDamageValue: rawCritBalance.critDamageValue ?? rawCritBalance.expectedDamage,
    critValueScore: null,
    optimalCritRate: null,
    optimalCritDamage: null,
    efficiency: null,
  };
}

function defaultAttributionTargets(groups: readonly TraceEffectGroup[]): EffectAttributionTarget[] {
  return groups.map(group => ({
    id: group.id,
    label: parseEffectInstanceId(group.sampleInstanceId).buffId ?? group.sampleNode.definition.id,
    source: group.ownerId ?? '',
    category: 'character',
    tone: 'neutral',
    instanceIds: group.instanceIds,
  }));
}

function evaluateSingleCritBalance(
  project: Project,
  record: Project['timeline'][number] | undefined,
  criticalReal: DamageResult | undefined,
  expectedReal: DamageResult | undefined,
  runtime: ProjectRuntime | null,
): CritBalanceSummary {
  const ownerBuild = record ? project.candidate.actors.find(a => a.id === record.actor)?.build : undefined;
  const guaranteedCrit = Boolean(
    record && !record.reactionEvent && findBuildHit(ownerBuild, record.damage?.hit)?.hit.critical === 'always',
  );
  const nonCritRecord = record && !guaranteedCrit
    ? applyForcedCritMode(record, 'noncritical', ownerBuild)
    : undefined;
  const nonCritReal = nonCritRecord && runtime
    ? evaluateSingleHitWithRuntime(runtime, nonCritRecord.actor, nonCritRecord).real
    : undefined;
  return normalizeCritBalanceForRecord(record, computeCritBalance({
    critical: criticalReal,
    expected: expectedReal,
    ...(nonCritReal?.value != null ? { nonCriticalDamage: nonCritReal.value } : {}),
    guaranteedCrit,
  }));
}

function runTimelineDamageWorkflow(request: DamageAnalysisWorkflowRequest): DamageAnalysisWorkflowResult {
  const { target } = request;
  const idSet = new Set(target.recordIds);
  const records = target.project.timeline
    .filter(entry => entry.kind === 'damage' && idSet.has(entry.id))
    .sort(compareTimelineRecords);
  const recordIds = records.map(entry => entry.id);
  if (!recordIds.length) throw new Error('No target damage records specified for analysis.');

  const expectedProject = projectWithCritModes(target.project, recordIds, 'expected');
  const pointById = new Map(evaluateTimeline(expectedProject).points.map(point => [point.id, point]));
  const targetPoints = recordIds.map(id => pointById.get(id));
  const targetReals = targetPoints.map(point => point?.real);

  let totalExpectedDamage: number | null = 0;
  const actorDamageTotals = new Map<string, number>();
  for (let i = 0; i < records.length; i++) {
    const val = targetPoints[i]?.value;
    if (val == null || !Number.isFinite(val)) {
      totalExpectedDamage = null;
    } else {
      if (totalExpectedDamage !== null) totalExpectedDamage += val;
      const actorId = targetReals[i]?.structured?.outputs[0]?.actorId
        ?? records[i].reactionEvent?.triggerActorId ?? records[i].actor;
      actorDamageTotals.set(actorId, (actorDamageTotals.get(actorId) ?? 0) + val);
    }
  }

  const preparedSession = prepareExpandedHits(target.project, recordIds, { forceCritMode: 'expected' });
  const marginalsByActor: DamageAnalysisActorMarginal[] = [];
  if (preparedSession) {
    for (const actor of target.project.candidate.actors) {
      if (!actor.build) continue;
      const result = computeSubstatMarginalGainsWithPrepared(preparedSession, actor.id, {
        tier: request.tier,
        maxSteps: request.maxSteps ?? 10,
        ...(request.rollSteps ? { rollSteps: request.rollSteps } : {}),
      });
      if (result && result.entries.length > 0) {
        marginalsByActor.push({
          actorId: actor.id,
          actorName: actor.name ?? actor.build.character.identity.name,
          marginal: result,
        });
      }
    }
  }
  marginalsByActor.sort((a, b) =>
    (b.marginal.entries[0]?.singleRollGain ?? 0) - (a.marginal.entries[0]?.singleRollGain ?? 0)
    || (actorDamageTotals.get(b.actorId) ?? 0) - (actorDamageTotals.get(a.actorId) ?? 0),
  );

  const topDamageActorId = [...actorDamageTotals.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const primaryMarginal = (topDamageActorId
    ? marginalsByActor.find(entry => entry.actorId === topDamageActorId)?.marginal
    : undefined) ?? marginalsByActor[0]?.marginal ?? null;

  const groups = collectTraceEffectGroups(targetReals, true);
  const attributionTargets = request.resolveAttributionTargets
    ? request.resolveAttributionTargets(expectedProject, groups)
    : defaultAttributionTargets(groups);
  const attributions = preparedSession ? computeEffectAttributionsWithPrepared(preparedSession, attributionTargets) : null;

  let critBalance: CritBalanceSummary | null = null;
  let multiplierDiff: MultiplierDiffResult | null = null;
  if (recordIds.length === 1) {
    const singleId = recordIds[0];
    const singleRecord = preparedSession?.records[0] ?? records[0];
    const singleProject = preparedSession?.expanded ?? target.project;
    const singleBuild = singleProject.candidate.actors.find(a => a.id === singleRecord.actor)?.build;
    const timelineRuntime = targetReals[0] ? preparedSession?.runtime ?? null : null;
    const criticalRecord = timelineRuntime
      ? applyForcedCritMode(singleRecord, 'critical', singleBuild)
      : undefined;
    const criticalReal = criticalRecord && timelineRuntime
      ? evaluateSingleHitWithRuntime(timelineRuntime, criticalRecord.actor, criticalRecord).real
      : undefined;
    critBalance = evaluateSingleCritBalance(singleProject, singleRecord, criticalReal, targetReals[0], timelineRuntime);
    if (target.baseline) {
      const baselineProject = projectWithCritModes(target.baseline, [singleId], 'expected');
      const baselineRecord = baselineProject.timeline.find(entry => entry.id === singleId);
      const baselineReal = baselineRecord
        ? evaluateSingleHit({ project: baselineProject, actorId: baselineRecord.actor, recordId: singleId }).real
        : undefined;
      multiplierDiff = computeMultiplierDiff(baselineReal, targetReals[0]);
    }
  }

  return {
    marginal: primaryMarginal,
    marginalsByActor,
    attributions,
    multiplierDiff,
    critBalance,
    recordCount: recordIds.length,
    totalExpectedDamage,
  };
}

/** Run the complete single-hit or multi-hit damage analysis workflow (marginals, attributions, diff, crit balance). */
export function runDamageAnalysisWorkflow(request: DamageAnalysisWorkflowRequest): DamageAnalysisWorkflowResult {
  if (request.target.source === 'timeline') return runTimelineDamageWorkflow(request);
  const recordId = request.target.recordIds[0];
  const actorId = request.target.actorId;
  if (!recordId || !actorId) throw new Error('Missing target damage record or actor for analysis.');

  const prepared = prepareCalculatorEvaluationProject(request.target.project, actorId, recordId);
  const critProject = calculatorCritProject(prepared, recordId, request.critMode);
  const preparedSession = prepareExpandedHits(critProject, recordId);
  const sharedRuntime = preparedSession?.runtime ?? null;
  const activeProject = preparedSession?.expanded ?? critProject;
  const record = preparedSession?.records[0] ?? critProject.timeline.find(entry => entry.id === recordId);
  const ownerBuild = record ? activeProject.candidate.actors.find(a => a.id === record.actor)?.build : undefined;
  const candidateReal = record && sharedRuntime
    ? evaluateSingleHitWithRuntime(sharedRuntime, record.actor, record).real
    : undefined;
  const oppositeMode = request.critMode === 'expected' ? 'critical' : 'expected';
  const oppositeRecord = record ? applyForcedCritMode(record, oppositeMode, ownerBuild) : undefined;
  const oppositeReal = oppositeRecord && sharedRuntime
    ? evaluateSingleHitWithRuntime(sharedRuntime, oppositeRecord.actor, oppositeRecord).real
    : undefined;
  const criticalReal = request.critMode === 'critical' ? candidateReal : oppositeReal;
  const expectedReal = request.critMode === 'expected' ? candidateReal : oppositeReal;
  const critBalance = evaluateSingleCritBalance(activeProject, record, criticalReal, expectedReal, sharedRuntime);

  const marginalActorId = candidateReal?.structured?.outputs[0]?.actorId
    ?? record?.reactionEvent?.triggerActorId ?? record?.actor ?? actorId;
  const marginal = preparedSession
    ? computeSubstatMarginalGainsWithPrepared(preparedSession, marginalActorId, {
        tier: request.tier,
        maxSteps: request.maxSteps ?? 10,
        ...(request.rollSteps ? { rollSteps: request.rollSteps } : {}),
      })
    : null;

  const groups = collectTraceEffectGroups([candidateReal], false);
  const targets = request.resolveAttributionTargets
    ? request.resolveAttributionTargets(prepared, groups)
    : defaultAttributionTargets(groups);
  const attributions = preparedSession
    ? computeEffectAttributionsWithPrepared(preparedSession, targets)
    : null;

  let multiplierDiff: MultiplierDiffResult | null = null;
  if (request.target.baseline) {
    const baselinePrepared = prepareCalculatorEvaluationProject(request.target.baseline, actorId, recordId);
    const baselineCrit = calculatorCritProject(baselinePrepared, recordId, request.critMode);
    const baselineRecord = baselineCrit.timeline.find(entry => entry.id === recordId);
    const baselineReal = baselineRecord
      ? evaluateSingleHit({ project: baselineCrit, actorId: baselineRecord.actor, recordId }).real
      : undefined;
    multiplierDiff = computeMultiplierDiff(baselineReal, candidateReal);
  }

  return {
    marginal,
    attributions,
    multiplierDiff,
    critBalance,
    recordCount: 1,
    totalExpectedDamage: expectedReal?.value ?? null,
  };
}

interface DamageAnalysisSession {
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

export {
  applyForcedCritMode,
  type AnalysisCritMode,
} from '../../calculation/project/project-primitives';
export {
  STANDARD_FIVE_STAR_ROLL_STEPS,
  type MarginalStatKey,
  type RollTierMode,
} from '../artifact-rolls';
export {
  computeSubstatMarginalGains,
  type SubstatMarginalEntry,
  type SubstatMarginalResult,
} from './substat-marginal';
export {
  computeEffectAttributions,
  type EffectAttributionResult,
  type EffectAttributionTarget,
} from './effect-attribution';
export {
  computeMultiplierDiff,
  type MultiplierDiffResult,
} from './multiplier-diff';
export {
  computeCritBalance,
  type CritBalanceSummary,
} from './crit-balance';
