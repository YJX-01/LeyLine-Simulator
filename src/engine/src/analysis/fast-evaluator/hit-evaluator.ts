import {
  type ArtifactSetDefinition,
  type Build,
  type Project,
  type StatKey,
  definitionKey,
  isTransformative,
  type ArtifactItem,
  type ArtifactMainTable,
} from '@leyline/schema';
import { calculationBudgets, type CompiledData } from '../../calculation/core/compile';
import {
  buildProjectFrame,
  emptyPanel,
  evaluateSceneHit,
  reactionOccurrence,
  resolveStructuredHitExecution,
  runtimePreparedContext,
  type ProjectRuntime,
} from '../../calculation/project/project-eval';
import {
  applyForcedCritMode,
  checkHitOutcome,
  projectWithCritModes,
  type AnalysisCritMode,
} from '../../calculation/project/project-primitives';
import {
  evaluateBoundAggregatePrepared,
  prepareBoundEvaluator,
  type ContextValidation,
  type PreparedBoundEvaluation,
} from '../../calculation/runtime/context';

export type ArtifactSlot = Build['artifacts'][number]['slot'];
export type RecordEntry = Project['timeline'][number];
export type PanelConstraintMode = 'hit' | 'static';

export interface PanelStats {
  hp: number;
  attack: number;
  defense: number;
  elementalMastery: number;
  energyRecharge: number;
  critRate: number;
  critDamage: number;
}

export interface FastArtifactPiece {
  id: string;
  setId: string;
  slot: ArtifactSlot;
  mainStat: StatKey;
  mainValue: number;
  substats: readonly { stat: StatKey; value: number }[];
}

export interface OptimizerStatConstraints {
  minHp?: number;
  minAttack?: number;
  minDefense?: number;
  minElementalMastery?: number;
  minEnergyRecharge?: number;
  minCritRate?: number;
  minCritDamage?: number;
}

export type OptimizerSetConstraint =
  | { mode: 'set4'; setId: string }
  | { mode: 'set22'; pairs: readonly (readonly [string, string])[] }
  | { mode: 'set2'; setId: string }
  | { mode: 'any' };

export interface FastActorStatOverride {
  setCounts: Readonly<Record<string, number>>;
  statTotals: Float64Array;
}

export interface FastArtifactEvaluatorOptions {
  project: Project;
  actorId: string;
  /** Single target damage record ID (kept for backwards compatibility). */
  recordId?: string;
  /** Target damage record IDs evaluated and summed on a shared runtime. */
  recordIds?: readonly string[];
  candidateSets: readonly ArtifactSetDefinition[];
  /** Override crit mode across all target hits (e.g. 'expected' for dynamic timeline optimization). */
  forceCritMode?: 'expected' | 'critical' | 'noncritical';
  /** How panel constraints and readPanel are evaluated: 'hit' (default) or 'static' (equipment panel without combat buffs). */
  panelConstraintMode?: PanelConstraintMode;
  /** Optional stat/set overrides for other actors in the team (used during coordinate ascent). */
  actorOverrides?: Readonly<Record<string, FastActorStatOverride>>;
}

export interface SetComboEvaluator {
  evaluateStats(statTotals: Float64Array, constraints?: OptimizerStatConstraints): { pass: boolean; score: number };
  evaluatePieces(pieces: readonly FastArtifactPiece[], constraints?: OptimizerStatConstraints): { pass: boolean; score: number };
  readPanel(statTotals: Float64Array): PanelStats;
}

export interface FastEvaluatorHandle {
  prepareSetCombo(setCounts: Readonly<Record<string, number>>): SetComboEvaluator | null;
  statKeys: readonly StatKey[];
  nonArtifactStats: Float64Array;
  readonly availableSetIds: ReadonlySet<string>;
  hasNonMonotonicWarning: boolean;
}

export interface FastTeamArtifactEvaluatorOptions {
  project: Project;
  actorIds: readonly string[];
  recordIds: readonly string[];
  candidateSets: readonly ArtifactSetDefinition[];
  forceCritMode?: 'expected' | 'critical' | 'noncritical';
  panelConstraintMode?: PanelConstraintMode;
}

export interface TeamComboEvaluator {
  readonly actorIds: readonly string[];
  evaluateTeamStats(
    statsByActor: readonly Float64Array[],
    constraintsByActor?: readonly (OptimizerStatConstraints | undefined)[],
  ): { pass: boolean; score: number };
  evaluateTeamPieces(
    piecesByActor: readonly (readonly FastArtifactPiece[])[],
    constraintsByActor?: readonly (OptimizerStatConstraints | undefined)[],
  ): { pass: boolean; score: number };
  readActorPanel(actorIndex: number, statTotals: Float64Array): PanelStats;
  readTeamPanels(statsByActor: readonly Float64Array[]): PanelStats[];
}

export interface FastTeamEvaluatorHandle {
  prepareTeamSetCombos(
    setCountsByActor: Readonly<Record<string, Readonly<Record<string, number>>>>,
  ): TeamComboEvaluator | null;
  readonly actorIds: readonly string[];
  readonly statKeys: readonly StatKey[];
  readonly nonArtifactStatsByActor: Readonly<Record<string, Float64Array>>;
  readonly availableSetIds: ReadonlySet<string>;
  readonly hasNonMonotonicWarning: boolean;
}

export { applyForcedCritMode, projectWithCritModes, type AnalysisCritMode };

/**
 * Compile a fast reusable evaluator for a single timeline damage record (sceneHit, reactionEvent, or damage hit).
 * Shared by both damage analysis (`evaluation-harness`) and artifact optimization (`fast-evaluator`)
 * so state overrides, defaults, absorption, and coordinated-hit handling stay identical to `evaluateTimeline`.
 */
export function buildHitEvaluator(
  runtime: ProjectRuntime,
  data: CompiledData,
  record: RecordEntry,
  validation: ContextValidation | null,
  options?: { boundEvaluators?: PreparedBoundEvaluation[] },
): (() => number | null) | null {
  if (record.sceneHit) {
    const fixed = evaluateSceneHit(runtime.sceneEffects, record.sceneHit, record.timeMs, emptyPanel([])).value;
    if (fixed === null || !Number.isFinite(fixed)) return null;
    return () => fixed;
  }

  const outcome = checkHitOutcome(record);
  if (outcome === 'zero') return () => 0;
  if (outcome === 'unknown') return null;

  if (!validation || validation.diagnostics.length) return null;

  if (record.reactionEvent) {
    const family = record.reactionEvent.family;
    const supported = isTransformative(family)
      ? data.attributes.has(definitionKey({ namespace: 'builtin', id: `attribute.reaction.${family}.coefficient` }))
      : data.aggregates.has(definitionKey({ namespace: 'builtin', id: family }));
    if (!supported) return null;
    const output = reactionOccurrence(
      record.id,
      record.reactionEvent,
      id => buildProjectFrame(runtime, id, record, {}).frame,
      id => data.attributes.has(definitionKey({ namespace: 'builtin', id: `attribute.${id}` })),
    );
    const computation = output.computation;
    if (computation.kind === 'formula') {
      const prepared = prepareBoundEvaluator(
        runtime.team.program,
        runtime.context,
        computation.invocation,
        computation.frame,
        { limits: { trace: calculationBudgets.trace - 2 }, trusted: true },
        validation,
      );
      if (!prepared) return null;
      options?.boundEvaluators?.push(prepared);
      return () => {
        const total = prepared.evaluateFormula();
        return total.state === 'known' && total.value.kind === 'quantity' ? total.value.value : null;
      };
    }
    if (computation.kind === 'bound-aggregate') {
      return () => {
        const result = evaluateBoundAggregatePrepared(
          runtimePreparedContext(runtime),
          computation.request,
          { limits: { trace: calculationBudgets.trace - 2 } },
        );
        return result.value.state === 'known' && result.value.value.kind === 'quantity'
          ? result.value.value.value
          : null;
      };
    }
    return null;
  }

  const resolved = resolveStructuredHitExecution(runtime, record.actor, record, {
    checkEventAlignment: true,
    data,
  });
  if (!resolved.ok) return null;

  const prepared = prepareBoundEvaluator(
    runtime.team.program,
    resolved.evalContext,
    resolved.invocation,
    resolved.frame,
    { limits: { trace: calculationBudgets.trace - 2 }, trusted: true },
    validation,
  );
  if (!prepared) return null;
  options?.boundEvaluators?.push(prepared);

  return () => {
    const total = prepared.evaluateFormula();
    return total.state === 'known' && total.value.kind === 'quantity' ? total.value.value : null;
  };
}

export interface ArtifactPoolEntry {
  id: string;
  artifact: ArtifactItem;
}

export interface AnalysisTargetSpec {
  source: 'calculator' | 'timeline';
  project: Project;
  recordIds: readonly string[];
  actorId?: string;
  baseline?: Project;
}

/** Convert a canonical `ArtifactItem` into a numeric `FastArtifactPiece` using the main-stat table. */
export function toFastArtifactPiece(
  artifact: ArtifactItem,
  artifactMain: ArtifactMainTable,
  id: string = artifact.id,
): FastArtifactPiece | null {
  const mainValue = artifactMain[artifact.rarity]?.[artifact.mainStat]?.[artifact.level];
  if (mainValue === undefined || !Number.isFinite(mainValue)) return null;
  return {
    id,
    setId: artifact.setId,
    slot: artifact.slot,
    mainStat: artifact.mainStat,
    mainValue,
    substats: artifact.substats.map(sub => ({ stat: sub.stat, value: sub.value })),
  };
}

/** Deduplicate and convert artifact entries into numeric `FastArtifactPiece[]`. */
export function convertArtifactsToFastPieces(
  entries: readonly ArtifactPoolEntry[],
  artifactMain: ArtifactMainTable,
  fiveStarOnly = false,
): FastArtifactPiece[] {
  const pieces: FastArtifactPiece[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.id) || (fiveStarOnly && entry.artifact.rarity !== 5)) continue;
    const fast = toFastArtifactPiece(entry.artifact, artifactMain, entry.id);
    if (!fast) continue;
    seen.add(entry.id);
    pieces.push(fast);
  }
  return pieces;
}

/** Return a shallow-cloned project with the specified target records forced into `'expected'` crit mode. */
export function forceExpectedCritProject(project: Project, targetRecordIds: readonly string[]): Project {
  return projectWithCritModes(project, targetRecordIds, 'expected');
}

/** Merge equipped actor artifact sets with explicitly supplied candidate sets into a lookup map. */
export function buildArtifactSetMap(
  actors: Project['candidate']['actors'],
  explicitSets: readonly ArtifactSetDefinition[],
): Map<string, ArtifactSetDefinition> {
  const setMap = new Map<string, ArtifactSetDefinition>();
  for (const actor of actors) {
    for (const set of actor.build?.sets ?? []) setMap.set(set.id, set);
  }
  for (const set of explicitSets) setMap.set(set.id, set);
  return setMap;
}
