import {
  combatContextSchema,
  projectSchema,
  statKeys,
  type ArtifactSetDefinition,
  type Build,
  type Project,
  type Value,
} from '@leyline/schema';
import { calculationBudgets, compiledData } from '../../calculation/core/compile';
import {
  evaluateProjectStates,
  prepareProjectRuntime,
  updateHitOccurrences,
  type ProjectRuntime,
} from '../../calculation/project/project';
import {
  prepareBoundEvaluator,
  type PreparedBoundEvaluation,
} from '../../calculation/runtime/context';
import { validateContextDefinitions } from '../../calculation/runtime/context-validation';
import { collectEffectInstances } from '../../calculation/runtime/effects';
import { createCombatStateReader } from '../../timeline/combat-state';
import type { AnalysisCritMode } from '../damage';
import {
  PANEL_STAT_KEYS,
  STAT_COUNT,
  STAT_INDEX_MAP,
  STAT_INPUT_KEYS,
  STAT_UNITS,
  applyForcedCritMode,
  buildCombatFrame,
  buildScoreEvaluator,
  buildStaticPanelEvaluator,
  computeNonArtifactStats,
  detectNonMonotonicWarning,
  expandProject,
  syncReplacedActorSetBuffs,
} from './compile-index';
import type {
  ArtifactSlot,
  FastArtifactEvaluatorOptions,
  FastArtifactPiece,
  FastEvaluatorHandle,
  FastTeamArtifactEvaluatorOptions,
  FastTeamEvaluatorHandle,
  OptimizerStatConstraints,
  PanelConstraintMode,
  PanelStats,
  RecordEntry,
  SetComboEvaluator,
  TeamComboEvaluator,
} from './types';

const ARTIFACT_SLOTS: readonly ArtifactSlot[] = ['flower', 'plume', 'sands', 'goblet', 'circlet'];

function normalizeSetCounts(
  setCounts: Readonly<Record<string, number>>,
): { key: string; entries: [string, number][] } | null {
  const entries: [string, number][] = [];
  let totalPieces = 0;
  for (const [setId, count] of Object.entries(setCounts)) {
    if (!Number.isSafeInteger(count) || count < 0) return null;
    if (count === 0 || setId === 'none') continue;
    totalPieces += count;
    if (totalPieces > 5) return null;
    entries.push([setId, count]);
  }
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    key: entries.map(([id, count]) => `${id}:${count}`).join('|'),
    entries,
  };
}

function assignTheoreticalSetSlots(
  entries: readonly [string, number][],
  availableSets: ReadonlyMap<string, ArtifactSetDefinition>,
): { selectedSets: ArtifactSetDefinition[]; slots: NonNullable<Build['theoreticalSetSlots']> } | null {
  const resolved: { set: ArtifactSetDefinition; count: number }[] = [];
  for (const [setId, count] of entries) {
    const set = availableSets.get(setId);
    if (!set) return null;
    resolved.push({ set, count });
  }
  resolved.sort((a, b) => a.set.slots.length - b.set.slots.length || (a.set.id < b.set.id ? -1 : a.set.id > b.set.id ? 1 : 0));

  const usedSlots = new Set<ArtifactSlot>();
  const slots: NonNullable<Build['theoreticalSetSlots']> = [];
  for (const { set, count } of resolved) {
    let assigned = 0;
    for (const slot of ARTIFACT_SLOTS) {
      if (assigned >= count) break;
      if (!usedSlots.has(slot) && set.slots.includes(slot)) {
        usedSlots.add(slot);
        slots.push({ slot, setId: set.id });
        assigned++;
      }
    }
    if (assigned < count) return null;
  }
  return { selectedSets: resolved.map(item => item.set), slots };
}

function resolveTargetRecordIds(recordId?: string, recordIds?: readonly string[]): string[] {
  const raw = recordIds?.length ? recordIds : recordId ? [recordId] : [];
  return [...new Set(raw)];
}

function resolveTargetRecords(project: Project, targetRecordIds: readonly string[]): RecordEntry[] | null {
  if (!targetRecordIds.length) return null;
  const byId = new Map(project.timeline.map(entry => [entry.id, entry]));
  const records: RecordEntry[] = [];
  for (const id of targetRecordIds) {
    const record = byId.get(id);
    if (!record || record.kind !== 'damage' || (!record.damage && !record.sceneHit && !record.reactionEvent)) {
      return null;
    }
    records.push(record);
  }
  return records;
}

function collectAvailableSets(
  project: Project,
  candidateSets: readonly ArtifactSetDefinition[],
): Map<string, ArtifactSetDefinition> {
  const map = new Map<string, ArtifactSetDefinition>();
  for (const actor of project.candidate.actors) {
    if (!actor.build) continue;
    for (const set of actor.build.sets) map.set(set.id, set);
  }
  for (const set of candidateSets) map.set(set.id, set);
  return map;
}

function accumulatePieces(pieces: readonly FastArtifactPiece[], out: Float64Array): void {
  out.fill(0);
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i];
    const mainIdx = STAT_INDEX_MAP[piece.mainStat];
    if (mainIdx !== undefined && Number.isFinite(piece.mainValue)) out[mainIdx] += piece.mainValue;
    const subs = piece.substats;
    for (let j = 0; j < subs.length; j++) {
      const sub = subs[j];
      const subIdx = STAT_INDEX_MAP[sub.stat];
      if (subIdx !== undefined && Number.isFinite(sub.value)) out[subIdx] += sub.value;
    }
  }
}

interface ActorReplacementSpec {
  actorId: string;
  entries: readonly [string, number][];
  nonArtifactStats: Float64Array;
  initialDelta?: Float64Array;
}

interface PreparedSharedCombo {
  runtime: ProjectRuntime;
  expanded: Project;
  targetRecords: RecordEntry[];
  readState: ReturnType<typeof createCombatStateReader>;
  validation: ReturnType<typeof validateContextDefinitions>;
  slotsByActorId: Map<string, Extract<Value, { kind: 'quantity' }>[]>;
  nextBuildByActorId: Map<string, Build>;
  damageEvaluators: (() => number | null)[];
}

function prepareSharedComboRuntime(
  baseProject: Project,
  replacements: readonly ActorReplacementSpec[],
  targetRecordIds: readonly string[],
  forceCritMode: AnalysisCritMode | undefined,
  availableSets: ReadonlyMap<string, ArtifactSetDefinition>,
): PreparedSharedCombo | null {
  const replacementByActorId = new Map<string, { spec: ActorReplacementSpec; nextBuild: Build; origBuild: Build }>();
  const replacedActorsForBuffs: { actorId: string; origBuild: Build; nextBuild: Build }[] = [];

  for (const spec of replacements) {
    const actor = baseProject.candidate.actors.find(entry => entry.id === spec.actorId);
    if (!actor?.build) return null;
    const assigned = assignTheoreticalSetSlots(spec.entries, availableSets);
    if (!assigned) return null;
    const nextBuild: Build = {
      ...actor.build,
      artifacts: [],
      sets: assigned.selectedSets,
      theoreticalSetSlots: assigned.slots,
    };
    replacementByActorId.set(spec.actorId, { spec, nextBuild, origBuild: actor.build });
    replacedActorsForBuffs.push({ actorId: spec.actorId, origBuild: actor.build, nextBuild });
  }

  const comboActors = baseProject.candidate.actors.map(actor => {
    const rep = replacementByActorId.get(actor.id);
    return rep ? { ...actor, build: rep.nextBuild } : actor;
  });

  const draftProject: Project = {
    ...baseProject,
    candidate: { ...baseProject.candidate, actors: comboActors },
  };
  const syncedBuffs = syncReplacedActorSetBuffs(baseProject, draftProject, replacedActorsForBuffs);
  const comboProject: Project = syncedBuffs !== undefined
    ? { ...draftProject, buffs: syncedBuffs }
    : draftProject;

  const expanded = expandProject(comboProject);
  const rawRecords = resolveTargetRecords(expanded, targetRecordIds);
  if (!rawRecords) return null;
  const targetRecords = rawRecords.map(record => applyForcedCritMode(record, forceCritMode));

  const prepared = prepareProjectRuntime(expanded);
  if (!prepared.ok) return null;
  const { runtime } = prepared;
  if (expanded.actionStates?.length) {
    evaluateProjectStates(runtime, expanded.actionStates);
    updateHitOccurrences(runtime, expanded.timeline);
  }

  const data = compiledData(runtime.team.program);
  if (!data) return null;

  const availableInstanceIds = new Set(
    collectEffectInstances(data, runtime.context, 'target', () => true).map(instance => instance.id),
  );
  if (runtime.context.effectRevisions?.length) {
    runtime.context.effectRevisions = runtime.context.effectRevisions.filter(revision =>
      availableInstanceIds.has(revision.instanceId),
    );
  }

  const parsedContext = combatContextSchema.safeParse(runtime.context);
  if (!parsedContext.success) return null;
  runtime.context = parsedContext.data;
  const validation = validateContextDefinitions(data, runtime.context);
  if (validation.diagnostics.length) return null;

  const slotsByActorId = new Map<string, Extract<Value, { kind: 'quantity' }>[]>();
  const nextBuildByActorId = new Map<string, Build>();

  for (const [actorId, { spec, nextBuild }] of replacementByActorId.entries()) {
    const runtimeActor = runtime.context.actors.find(entry => entry.id === actorId);
    if (!runtimeActor || !runtime.builds.has(actorId)) return null;
    const statValueSlots: Extract<Value, { kind: 'quantity' }>[] = new Array(STAT_COUNT);
    const delta = spec.initialDelta;
    for (let i = 0; i < STAT_COUNT; i++) {
      const inputKey = STAT_INPUT_KEYS[i];
      const unit = STAT_UNITS[i];
      const prevFact = runtimeActor.inputs[inputKey];
      const initialVal = spec.nonArtifactStats[i] + (delta && i < delta.length ? delta[i] : 0);
      const valueObj: Extract<Value, { kind: 'quantity' }> = { kind: 'quantity', unit, value: initialVal };
      runtimeActor.inputs[inputKey] = {
        value: valueObj,
        provenance: prevFact?.provenance ?? 'derived',
        sourceRefs: prevFact?.sourceRefs ?? [],
      };
      statValueSlots[i] = valueObj;
    }
    slotsByActorId.set(actorId, statValueSlots);
    nextBuildByActorId.set(actorId, nextBuild);
  }

  const readState = createCombatStateReader(expanded);
  const damageEvaluators: (() => number | null)[] = [];
  for (const record of targetRecords) {
    const hitConditions = readState(record.actor, record).conditions;
    const evaluateDamage = buildScoreEvaluator(runtime, data, record, hitConditions, validation);
    if (!evaluateDamage) return null;
    damageEvaluators.push(evaluateDamage);
  }

  return {
    runtime,
    expanded,
    targetRecords,
    readState,
    validation,
    slotsByActorId,
    nextBuildByActorId,
    damageEvaluators,
  };
}

interface ActorPanelBinding {
  readPanel(): PanelStats;
  passesConstraints(constraints?: OptimizerStatConstraints): boolean;
}

function prepareActorPanelBinding(
  shared: PreparedSharedCombo,
  actorId: string,
  panelConstraintMode: PanelConstraintMode,
): ActorPanelBinding | null {
  const nextBuild = shared.nextBuildByActorId.get(actorId);
  const statValueSlots = shared.slotsByActorId.get(actorId);
  if (!nextBuild || !statValueSlots) return null;

  const panelAttrRefs = PANEL_STAT_KEYS.map(
    key => nextBuild.character.attributes.outputs[key] ?? { namespace: 'builtin' as const, id: `attribute.${key}` },
  );

  let panelEvaluator: PreparedBoundEvaluation | null;
  let panelActorId: string;

  if (panelConstraintMode === 'static') {
    panelEvaluator = buildStaticPanelEvaluator(nextBuild, statValueSlots);
    panelActorId = 'owner';
  } else {
    const anchorRecord = shared.targetRecords.find(record => record.actor === actorId) ?? shared.targetRecords[0];
    const panelConditions = shared.readState(actorId, anchorRecord).conditions;
    const panelFrame = buildCombatFrame(
      shared.runtime,
      actorId,
      anchorRecord,
      panelConditions,
      actorId === anchorRecord.actor ? anchorRecord.damage : undefined,
      'before',
    );
    panelEvaluator = prepareBoundEvaluator(
      shared.runtime.team.program,
      shared.runtime.context,
      null,
      panelFrame,
      { limits: { trace: calculationBudgets.trace - 2 }, checkAttributes: panelAttrRefs },
      shared.validation,
    );
    panelActorId = actorId;
  }

  if (!panelEvaluator) return null;
  const boundPanel = panelEvaluator;

  const readPanelAttr = (index: number): number => {
    const res = boundPanel.evaluateAttribute(panelAttrRefs[index], panelActorId);
    return res.state === 'known' && res.value.kind === 'quantity' ? res.value.value : NaN;
  };

  return {
    readPanel(): PanelStats {
      boundPanel.reset();
      return {
        hp: readPanelAttr(0),
        attack: readPanelAttr(1),
        defense: readPanelAttr(2),
        elementalMastery: readPanelAttr(3),
        energyRecharge: readPanelAttr(4),
        critRate: readPanelAttr(5),
        critDamage: readPanelAttr(6),
      };
    },
    passesConstraints(constraints?: OptimizerStatConstraints): boolean {
      if (!constraints) return true;
      const { minHp, minAttack, minDefense, minElementalMastery, minEnergyRecharge, minCritRate, minCritDamage } = constraints;
      if (
        minHp === undefined && minAttack === undefined && minDefense === undefined
        && minElementalMastery === undefined && minEnergyRecharge === undefined
        && minCritRate === undefined && minCritDamage === undefined
      ) {
        return true;
      }
      boundPanel.reset();
      if (minHp !== undefined && !(readPanelAttr(0) >= minHp)) return false;
      if (minAttack !== undefined && !(readPanelAttr(1) >= minAttack)) return false;
      if (minDefense !== undefined && !(readPanelAttr(2) >= minDefense)) return false;
      if (minElementalMastery !== undefined && !(readPanelAttr(3) >= minElementalMastery)) return false;
      if (minEnergyRecharge !== undefined && !(readPanelAttr(4) >= minEnergyRecharge)) return false;
      if (minCritRate !== undefined && !(readPanelAttr(5) >= minCritRate)) return false;
      if (minCritDamage !== undefined && !(readPanelAttr(6) >= minCritDamage)) return false;
      return true;
    },
  };
}

/**
 * Create a high-frequency artifact evaluator bound to a timeline project, target actor, and one or more damage records.
 * Pre-compiles set combinations into reusable trace-free evaluators for branch-and-bound optimization.
 */
export function createFastArtifactEvaluator(options: FastArtifactEvaluatorOptions): FastEvaluatorHandle | null {
  const parsed = projectSchema.safeParse(options.project);
  if (!parsed.success) return null;
  const baseProject = parsed.data;

  const targetRecordIds = resolveTargetRecordIds(options.recordId, options.recordIds);
  const baseExpanded = expandProject(baseProject);
  const baseRecords = resolveTargetRecords(baseExpanded, targetRecordIds);
  if (!baseRecords) return null;

  const actorEntry = baseProject.candidate.actors.find(actor => actor.id === options.actorId);
  if (!actorEntry?.build) return null;
  const nonArtifactStats = computeNonArtifactStats(actorEntry.build);
  if (!nonArtifactStats) return null;

  const overrideSpecs: ActorReplacementSpec[] = [];
  if (options.actorOverrides) {
    for (const [overrideActorId, override] of Object.entries(options.actorOverrides)) {
      if (overrideActorId === options.actorId) continue;
      const teammate = baseProject.candidate.actors.find(actor => actor.id === overrideActorId);
      if (!teammate?.build) return null;
      const teammateNonArt = computeNonArtifactStats(teammate.build);
      if (!teammateNonArt) return null;
      const normalized = normalizeSetCounts(override.setCounts);
      if (!normalized) return null;
      overrideSpecs.push({
        actorId: overrideActorId,
        entries: normalized.entries,
        nonArtifactStats: teammateNonArt,
        initialDelta: override.statTotals,
      });
    }
  }

  const availableSets = collectAvailableSets(baseProject, options.candidateSets);
  const availableSetIds = new Set(availableSets.keys());
  const hasNonMonotonicWarning = detectNonMonotonicWarning(baseExpanded, options.candidateSets, baseRecords);
  const panelConstraintMode: PanelConstraintMode = options.panelConstraintMode ?? 'hit';
  const comboCache = new Map<string, SetComboEvaluator | null>();

  const prepareSetCombo = (setCounts: Readonly<Record<string, number>>): SetComboEvaluator | null => {
    const normalized = normalizeSetCounts(setCounts);
    if (!normalized) return null;
    if (comboCache.has(normalized.key)) return comboCache.get(normalized.key)!;

    const replacements: ActorReplacementSpec[] = [
      { actorId: options.actorId, entries: normalized.entries, nonArtifactStats },
      ...overrideSpecs,
    ];
    const shared = prepareSharedComboRuntime(
      baseProject,
      replacements,
      targetRecordIds,
      options.forceCritMode,
      availableSets,
    );
    if (!shared) {
      comboCache.set(normalized.key, null);
      return null;
    }

    const panelBinding = prepareActorPanelBinding(shared, options.actorId, panelConstraintMode);
    const statValueSlots = shared.slotsByActorId.get(options.actorId);
    if (!panelBinding || !statValueSlots) {
      comboCache.set(normalized.key, null);
      return null;
    }

    const reusablePieceStats = new Float64Array(STAT_COUNT);
    const damageEvaluators = shared.damageEvaluators;

    const injectStats = (statTotals: Float64Array): void => {
      const len = statTotals.length;
      for (let i = 0; i < STAT_COUNT; i++) {
        statValueSlots[i].value = nonArtifactStats[i] + (i < len ? statTotals[i] : 0);
      }
    };

    const evaluateStats = (statTotals: Float64Array, constraints?: OptimizerStatConstraints): { pass: boolean; score: number } => {
      injectStats(statTotals);
      if (!panelBinding.passesConstraints(constraints)) return { pass: false, score: 0 };
      let totalScore = 0;
      for (let i = 0; i < damageEvaluators.length; i++) {
        const score = damageEvaluators[i]();
        if (score === null || !Number.isFinite(score)) return { pass: false, score: 0 };
        totalScore += score;
      }
      if (!Number.isFinite(totalScore)) return { pass: false, score: 0 };
      return { pass: true, score: totalScore };
    };

    const evaluator: SetComboEvaluator = {
      evaluateStats,
      evaluatePieces(pieces: readonly FastArtifactPiece[], constraints?: OptimizerStatConstraints): { pass: boolean; score: number } {
        accumulatePieces(pieces, reusablePieceStats);
        return evaluateStats(reusablePieceStats, constraints);
      },
      readPanel(statTotals: Float64Array): PanelStats {
        injectStats(statTotals);
        return panelBinding.readPanel();
      },
    };

    comboCache.set(normalized.key, evaluator);
    return evaluator;
  };

  return {
    prepareSetCombo,
    statKeys,
    nonArtifactStats,
    availableSetIds,
    hasNonMonotonicWarning,
  };
}

/**
 * Create a high-frequency multi-actor artifact evaluator sharing a single compiled ProjectRuntime.
 * Evaluates simultaneous artifact changes across participating team members to capture exact cross-actor synergy.
 */
export function createFastTeamArtifactEvaluator(options: FastTeamArtifactEvaluatorOptions): FastTeamEvaluatorHandle | null {
  const parsed = projectSchema.safeParse(options.project);
  if (!parsed.success) return null;
  const baseProject = parsed.data;

  const actorIds = [...new Set(options.actorIds)];
  if (!actorIds.length) return null;

  const targetRecordIds = resolveTargetRecordIds(undefined, options.recordIds);
  const baseExpanded = expandProject(baseProject);
  const baseRecords = resolveTargetRecords(baseExpanded, targetRecordIds);
  if (!baseRecords) return null;

  const nonArtifactStatsByActor: Record<string, Float64Array> = {};
  const nonArtifactList: Float64Array[] = [];
  for (const actorId of actorIds) {
    const actorEntry = baseProject.candidate.actors.find(actor => actor.id === actorId);
    if (!actorEntry?.build) return null;
    const stats = computeNonArtifactStats(actorEntry.build);
    if (!stats) return null;
    nonArtifactStatsByActor[actorId] = stats;
    nonArtifactList.push(stats);
  }

  const availableSets = collectAvailableSets(baseProject, options.candidateSets);
  const availableSetIds = new Set(availableSets.keys());
  const hasNonMonotonicWarning = detectNonMonotonicWarning(baseExpanded, options.candidateSets, baseRecords);
  const panelConstraintMode: PanelConstraintMode = options.panelConstraintMode ?? 'static';
  const comboCache = new Map<string, TeamComboEvaluator | null>();

  const prepareTeamSetCombos = (
    setCountsByActor: Readonly<Record<string, Readonly<Record<string, number>>>>,
  ): TeamComboEvaluator | null => {
    const replacements: ActorReplacementSpec[] = [];
    const keyParts: string[] = [];

    for (let a = 0; a < actorIds.length; a++) {
      const actorId = actorIds[a];
      const normalized = normalizeSetCounts(setCountsByActor[actorId] ?? {});
      if (!normalized) return null;
      keyParts.push(`${actorId}=${normalized.key}`);
      replacements.push({
        actorId,
        entries: normalized.entries,
        nonArtifactStats: nonArtifactList[a],
      });
    }

    const comboKey = keyParts.join(';;');
    if (comboCache.has(comboKey)) return comboCache.get(comboKey)!;

    const shared = prepareSharedComboRuntime(
      baseProject,
      replacements,
      targetRecordIds,
      options.forceCritMode,
      availableSets,
    );
    if (!shared) {
      comboCache.set(comboKey, null);
      return null;
    }

    const slotsPerActor: Extract<Value, { kind: 'quantity' }>[][] = [];
    const panelsPerActor: ActorPanelBinding[] = [];
    for (let a = 0; a < actorIds.length; a++) {
      const actorId = actorIds[a];
      const slots = shared.slotsByActorId.get(actorId);
      const panelBinding = prepareActorPanelBinding(shared, actorId, panelConstraintMode);
      if (!slots || !panelBinding) {
        comboCache.set(comboKey, null);
        return null;
      }
      slotsPerActor.push(slots);
      panelsPerActor.push(panelBinding);
    }

    const damageEvaluators = shared.damageEvaluators;
    const reusableBuffers = actorIds.map(() => new Float64Array(STAT_COUNT));

    const injectActorStats = (actorIndex: number, statTotals: Float64Array): void => {
      const slots = slotsPerActor[actorIndex];
      const base = nonArtifactList[actorIndex];
      const len = statTotals.length;
      for (let i = 0; i < STAT_COUNT; i++) {
        slots[i].value = base[i] + (i < len ? statTotals[i] : 0);
      }
    };

    const evaluateTeamStats = (
      statsByActor: readonly Float64Array[],
      constraintsByActor?: readonly (OptimizerStatConstraints | undefined)[],
    ): { pass: boolean; score: number } => {
      if (statsByActor.length !== actorIds.length) return { pass: false, score: 0 };
      for (let a = 0; a < actorIds.length; a++) {
        injectActorStats(a, statsByActor[a]);
      }
      if (constraintsByActor) {
        for (let a = 0; a < actorIds.length; a++) {
          if (!panelsPerActor[a].passesConstraints(constraintsByActor[a])) {
            return { pass: false, score: 0 };
          }
        }
      }
      let totalScore = 0;
      for (let i = 0; i < damageEvaluators.length; i++) {
        const score = damageEvaluators[i]();
        if (score === null || !Number.isFinite(score)) return { pass: false, score: 0 };
        totalScore += score;
      }
      if (!Number.isFinite(totalScore)) return { pass: false, score: 0 };
      return { pass: true, score: totalScore };
    };

    const evaluator: TeamComboEvaluator = {
      actorIds,
      evaluateTeamStats,
      evaluateTeamPieces(
        piecesByActor: readonly (readonly FastArtifactPiece[])[],
        constraintsByActor?: readonly (OptimizerStatConstraints | undefined)[],
      ): { pass: boolean; score: number } {
        if (piecesByActor.length !== actorIds.length) return { pass: false, score: 0 };
        for (let a = 0; a < actorIds.length; a++) {
          accumulatePieces(piecesByActor[a], reusableBuffers[a]);
        }
        return evaluateTeamStats(reusableBuffers, constraintsByActor);
      },
      readActorPanel(actorIndex: number, statTotals: Float64Array): PanelStats {
        injectActorStats(actorIndex, statTotals);
        return panelsPerActor[actorIndex].readPanel();
      },
      readTeamPanels(statsByActor: readonly Float64Array[]): PanelStats[] {
        for (let a = 0; a < actorIds.length; a++) {
          if (statsByActor[a]) injectActorStats(a, statsByActor[a]);
        }
        return panelsPerActor.map(binding => binding.readPanel());
      },
    };

    comboCache.set(comboKey, evaluator);
    return evaluator;
  };

  return {
    prepareTeamSetCombos,
    actorIds,
    statKeys,
    nonArtifactStatsByActor,
    availableSetIds,
    hasNonMonotonicWarning,
  };
}
