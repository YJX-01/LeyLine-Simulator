import {
  type ArtifactSetDefinition,
  type Build,
  type Project,
  type StatKey,
  definitionKey,
  findBuildHit,
  hitEventFactIssues,
  isTransformative,
  statKeys,
  subjectFacts,
  type ArtifactItem,
  type ArtifactMainTable,
  type AttributePanel,
  type CalculationFact,
  type CombatContext,
  type CombatFrame,
} from '@leyline/schema';
import { authoredHit, ordinaryHitInvocation } from '@leyline/schema/hit-bindings';
import { onFieldActor } from '../../calculation/runtime/build-context';
import { calculationBudgets, type CompiledData } from '../../calculation/core/compile';
import type { ProjectRuntime } from '../../calculation/project/project';
import { buildProjectFrame, evaluateSceneHit, reactionOccurrence } from '../../calculation/project/project-eval';
import { evaluateBoundAggregate } from '../../calculation/runtime/aggregate';
import {
  evaluateCombatBindings,
  prepareBoundEvaluator,
  resolveCombatHitElement,
  validateContextDefinitions,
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

export type AnalysisCritMode = 'expected' | 'critical' | 'noncritical';

export function emptyPanel(): AttributePanel {
  return {
    status: 'complete',
    stats: Object.fromEntries(statKeys.map(key => [key, null])) as AttributePanel['stats'],
    contributions: [],
    categoryModifiers: [],
    diagnostics: [],
    issues: [],
  };
}

export function checkHitOutcome(record: RecordEntry): 'proceed' | 'zero' | 'unknown' {
  if (!record.damage) return 'proceed';
  const eventFacts = { ...record.facts, ...subjectFacts(record.damage.facts, { kind: 'event' }) };
  const hitCount = eventFacts.targetsHit?.value;
  const damaged = eventFacts.targetsDamaged?.value;
  const zero = (hitCount?.kind === 'quantity' && hitCount.value === 0)
    || (damaged?.kind === 'quantity' && damaged.value === 0);
  if (zero) return 'zero';
  const unknown = (eventFacts.targetsHit && hitCount === null && !(damaged?.kind === 'quantity' && damaged.value > 0))
    || (eventFacts.targetsDamaged && damaged === null);
  return unknown ? 'unknown' : 'proceed';
}

export function applyForcedCritMode(record: RecordEntry, mode: AnalysisCritMode | undefined): RecordEntry {
  if (!mode) return record;
  if (record.damage) {
    if (record.damage.crit === mode) return record;
    return {
      ...record,
      damage: {
        ...record.damage,
        crit: mode,
      },
    };
  }
  if (record.reactionEvent) {
    const reaction = record.reactionEvent;
    if (mode === 'expected' && reaction.jointCrit && reaction.contributors.every(owner => owner.crit === 'expected')) {
      return record;
    }
    if (!reaction.jointCrit && reaction.contributors.every(owner => owner.crit === mode)) return record;
    return {
      ...record,
      reactionEvent: {
        ...reaction,
        jointCrit: undefined,
        contributors: reaction.contributors.map(owner => ({ ...owner, crit: mode })),
      },
    };
  }
  return record;
}

/**
 * Compile a fast reusable evaluator for a single timeline damage record (sceneHit, reactionEvent, or damage hit).
 * Shared by both damage analysis (`evaluation-harness`) and artifact optimization (`fast-evaluator`)
 * so state overrides, defaults, absorption, and coordinated-hit handling stay identical to `evaluateTimeline`.
 */
export function buildHitEvaluator(
  runtime: ProjectRuntime,
  data: CompiledData,
  record: RecordEntry,
  validation: ReturnType<typeof validateContextDefinitions> | null,
  options?: { boundEvaluators?: PreparedBoundEvaluation[] },
): (() => number | null) | null {
  if (record.sceneHit) {
    const fixed = evaluateSceneHit(runtime.sceneEffects, record.sceneHit, record.timeMs, emptyPanel()).value;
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
        { limits: { trace: calculationBudgets.trace - 2 } },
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
        const result = evaluateBoundAggregate(
          runtime.team.program,
          runtime.context,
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

  const damage = record.damage;
  const build = runtime.builds.get(record.actor);
  if (!damage || !build) return null;

  const selected = findBuildHit(build, damage.hit);
  const skill = selected?.talent;
  const hit = selected?.hit;
  if (!hit) return null;

  if (hit.snapshot?.sourceKind && damage.capture?.recordId) {
    const source = runtime.context.events.find(event => event.id === damage.capture!.recordId);
    const allowed = source && (hit.snapshot.sourceKind === 'capture-only'
      ? source.kind === 'capture'
      : source.kind === 'capture' || source.kind === 'action');
    if (!allowed || source?.occurred === false || source?.occurred === null) return null;
  }
  if (damage.hitOrdinal !== undefined && damage.hitOrdinal > (hit.selection?.repetitions ?? 0)) return null;
  if (skill?.noIndependentDamage && hit.origin !== 'triggered') return null;
  const triggerPending = damage.reaction !== null && damage.reaction !== 'none' && damage.reaction.trigger === null;
  if (triggerPending) return null;

  const { frame } = buildProjectFrame(runtime, record.actor, record, {});
  const { ownerId: _ownerId, recipientId: _recipientId, contributorId: _contributorId, hit: _metadata, ...requestFrame } = frame;
  const reactionMode = damage.reaction === null ? null : damage.reaction === 'none' ? 'none' : damage.reaction.type;
  if (Object.hasOwn(requestFrame.facts, 'critMode') || Object.hasOwn(requestFrame.facts, 'reactionMode')) {
    return null;
  }
  if (hit.reactions === false && reactionMode && reactionMode !== 'none') return null;
  if (selected && hitEventFactIssues(selected.entity, skill, requestFrame.facts, build.constellation, runtime.builds.values()).length) {
    return null;
  }

  const declaration = authoredHit(build.character.metadata, skill?.id, hit.id);
  const family = declaration?.family;
  const selectedFamily = typeof family === 'string' ? family : !skill ? Object.keys(hit.damage)[0] : 'ordinary';
  let missingBranch: string | undefined;
  const observedFrame: CombatFrame = {
    ...requestFrame,
    ownerId: record.actor,
    recipientId: record.actor,
    contributorId: null,
    hit: null,
  };
  let dealer = hit.coordinated ? onFieldActor(runtime.team, runtime.context, requestFrame) : undefined;
  if (hit.coordinated && !dealer?.identity) {
    dealer = runtime.context.actors.find(actor => actor.id === record.actor && actor.identity)
      ?? runtime.context.actors.find(actor => actor.identity);
  }
  if (hit.coordinated && !dealer?.identity) {
    const ready = (requestFrame.facts[hit.coordinated.readyFact]
      ?? runtime.context.events.find(event => event.id === requestFrame.eventId)?.facts[hit.coordinated.readyFact])?.value;
    if (!(ready?.kind === 'boolean' && !ready.value)) missingBranch = 'onField';
  }
  const selection = resolveCombatHitElement(
    runtime.team.program,
    runtime.context,
    observedFrame,
    hit,
    selectedFamily,
    skill?.category === 'normal',
    build,
    runtime.builds.values(),
  );
  missingBranch ??= selection.missingInfusion;
  if (selection.missing) {
    const predicate = hit.damage.ordinary?.predicate;
    const gate = predicate && evaluateCombatBindings(
      runtime.team.program,
      runtime.context,
      { gate: predicate },
      observedFrame,
    ).outputs.gate;
    if (!(gate?.state === 'known' && gate.value.kind === 'boolean' && !gate.value.value)) {
      missingBranch = selection.missing;
    }
  }
  const output = !missingBranch ? hit.damage[selectedFamily] : undefined;
  if (!output || !data.damageFamilies.includes(selectedFamily)) return null;

  const element = dealer?.identity?.element ?? selection.element;
  const invocation = selectedFamily === 'ordinary' && element !== hit.element
    ? ordinaryHitInvocation({ ...hit, element }, output.predicate)
    : output;
  const dealingActor = dealer?.id ?? record.actor;
  let evalContext: CombatContext = runtime.context;
  if (hit.coordinated && dealer) {
    const currentEvent = evalContext.events.find(entry => entry.id === requestFrame.eventId);
    if (currentEvent && currentEvent.actorId !== dealer.id && (currentEvent.actorId === record.actor || currentEvent.actorId === null)) {
      evalContext = {
        ...evalContext,
        events: evalContext.events.map(entry =>
          entry.id === requestFrame.eventId ? { ...entry, actorId: dealer.id } : entry,
        ),
      };
    }
  }

  const critFact: CalculationFact = hit.critical === 'always'
    ? { value: { kind: 'enum', value: 'critical' }, provenance: 'derived', sourceRefs: hit.sources }
    : damage.crit === null
      ? { value: { kind: 'enum', value: 'expected' }, provenance: 'preset', sourceRefs: [] }
      : { value: { kind: 'enum', value: damage.crit }, provenance: 'explicit', sourceRefs: [] };
  const reactionFact: CalculationFact = reactionMode === null
    ? { value: { kind: 'enum', value: 'none' }, provenance: 'preset', sourceRefs: [] }
    : { value: { kind: 'enum', value: reactionMode }, provenance: 'explicit', sourceRefs: [] };

  const resolvedFrame: CombatFrame = {
    ...requestFrame,
    ownerId: dealingActor,
    recipientId: dealingActor,
    contributorId: hit.coordinated ? record.actor : null,
    facts: {
      ...requestFrame.facts,
      critMode: critFact,
      reactionMode: reactionFact,
    },
    hit: {
      skillId: skill?.id ?? null,
      hitId: hit.id,
      element,
      category: hit.category,
      family: selectedFamily,
      origin: hit.origin,
      reactionId: reactionMode && reactionMode !== 'none' ? reactionMode : null,
    },
  };

  const event = evalContext.events.find(entry => entry.id === resolvedFrame.eventId);
  if (
    !event
    || (event.targetIds !== null && !event.targetIds.includes(resolvedFrame.targetId))
    || (event.actorId !== null && event.actorId !== dealingActor)
    || (event.reactionId !== undefined && event.reactionId !== resolvedFrame.hit?.reactionId)
    || (resolvedFrame.hit?.origin !== 'reaction' && (
      (event.skillId !== undefined && event.skillId !== resolvedFrame.hit?.skillId)
      || (event.hitId !== undefined && event.hitId !== resolvedFrame.hit?.hitId)
      || (event.category !== undefined && event.category !== resolvedFrame.hit?.category)
    ))
  ) {
    return null;
  }

  const prepared = prepareBoundEvaluator(
    runtime.team.program,
    evalContext,
    invocation,
    resolvedFrame,
    { limits: { trace: calculationBudgets.trace - 2 } },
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
  const idSet = new Set(targetRecordIds);
  let changed = false;
  const timeline = project.timeline.map(record => {
    if (!idSet.has(record.id)) return record;
    const next = applyForcedCritMode(record, 'expected');
    if (next !== record) changed = true;
    return next;
  });
  return changed ? { ...project, timeline } : project;
}

/** Return a shallow-cloned project with target records switched to the given crit mode, honoring guaranteed-crit hits. */
export function projectWithCritModes(
  project: Project,
  recordIds: readonly string[],
  mode: AnalysisCritMode,
): Project {
  const idSet = new Set(recordIds);
  let changed = false;
  const timeline = project.timeline.map(hit => {
    if (!idSet.has(hit.id)) return hit;
    if (hit.damage && hit.damage.crit !== mode) {
      const build = project.candidate.actors.find(actor => actor.id === hit.actor)?.build;
      if (findBuildHit(build, hit.damage.hit)?.hit.critical === 'always') return hit;
      changed = true;
      return { ...hit, damage: { ...hit.damage, crit: mode } };
    }
    if (hit.reactionEvent) {
      const rx = hit.reactionEvent;
      if ((mode === 'expected' && rx.jointCrit && rx.contributors.every(o => o.crit === 'expected'))
        || (!rx.jointCrit && rx.contributors.every(o => o.crit === mode))) {
        return hit;
      }
      changed = true;
      return {
        ...hit,
        reactionEvent: { ...rx, jointCrit: undefined, contributors: rx.contributors.map(o => ({ ...o, crit: mode })) },
      };
    }
    return hit;
  });
  return changed ? { ...project, timeline } : project;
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
