import {
  APP_VERSION,
  combatContextSchema,
  projectSchema,
  statKeys,
  type ArtifactSetDefinition,
  type Build,
  type Project,
  type Value,
} from '@leyline/schema';
import { calculationBudgets, compiledData } from '../../calculation/core/compile';
import { resolveCombatChanges } from '../../calculation/project/combat-changes';
import {
  evaluateProjectStates,
  prepareProjectRuntime,
  updateHitOccurrences,
} from '../../calculation/project/project';
import {
  prepareBoundEvaluator,
  type PreparedBoundEvaluation,
} from '../../calculation/runtime/context';
import { validateContextDefinitions } from '../../calculation/runtime/context-validation';
import { collectEffectInstances } from '../../calculation/runtime/effects';
import { createCombatStateReader } from '../../timeline/combat-state';
import {
  PANEL_STAT_KEYS,
  STAT_COUNT,
  STAT_INDEX_MAP,
  STAT_INPUT_KEYS,
  STAT_UNITS,
  buildCombatFrame,
  buildScoreEvaluator,
  detectNonMonotonicWarning,
  expandProject,
} from './compile-index';
import type {
  ArtifactSlot,
  FastArtifactPiece,
  FastEvaluatorHandle,
  OptimizerStatConstraints,
  SetComboEvaluator,
} from './types';

const ARTIFACT_SLOTS: readonly ArtifactSlot[] = ['flower', 'plume', 'sands', 'goblet', 'circlet'];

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

/**
 * Create a high-frequency artifact evaluator bound to a timeline project, target actor, and damage record.
 * Pre-compiles set combinations into reusable trace-free evaluators for branch-and-bound optimization.
 */
export function createFastArtifactEvaluator(options: {
  project: Project;
  actorId: string;
  recordId: string;
  candidateSets: readonly ArtifactSetDefinition[];
}): FastEvaluatorHandle | null {
  const parsed = projectSchema.safeParse(options.project);
  if (!parsed.success) return null;
  const baseProject = parsed.data;

  const actorIndex = baseProject.candidate.actors.findIndex(actor => actor.id === options.actorId);
  if (actorIndex < 0) return null;
  const origBuild = baseProject.candidate.actors[actorIndex].build;
  if (!origBuild) return null;

  const baseExpanded = expandProject(baseProject);
  const baseRecord = baseExpanded.timeline.find(entry => entry.id === options.recordId);
  if (!baseRecord || baseRecord.kind !== 'damage') return null;
  if (baseRecord.definition) {
    const baseDefinition = baseExpanded.definitions.find(entry => entry.id === baseRecord.definition);
    if (!baseDefinition?.damage || baseDefinition.support?.supported === false) return null;
    if (!baseRecord.sceneHit && !baseRecord.reactionEvent && !baseDefinition.nodes.some(node => node.op === 'game-damage')) {
      return null;
    }
  } else if (!baseRecord.damage && !baseRecord.sceneHit && !baseRecord.reactionEvent) {
    return null;
  }

  const promotion = origBuild.character.progression.promotion[origBuild.ascension];
  if (!promotion) return null;
  const nonArtifactStats = new Float64Array(STAT_COUNT);
  nonArtifactStats[STAT_INDEX_MAP.critRate] += origBuild.character.attributes.base.critRate;
  nonArtifactStats[STAT_INDEX_MAP.critDamage] += origBuild.character.attributes.base.critDamage;
  nonArtifactStats[STAT_INDEX_MAP.energyRecharge] += 1;
  if (origBuild.character.attributes.base.elementalMastery) {
    nonArtifactStats[STAT_INDEX_MAP.elementalMastery] += origBuild.character.attributes.base.elementalMastery;
  }
  nonArtifactStats[STAT_INDEX_MAP[origBuild.character.attributes.specialized]] += promotion.specialized;
  if (origBuild.weapon) {
    const curveVal = origBuild.weapon.statCurve[origBuild.weaponLevel];
    if (curveVal === undefined || !Number.isFinite(curveVal)) return null;
    nonArtifactStats[STAT_INDEX_MAP[origBuild.weapon.stat]] += origBuild.weapon.baseStat * curveVal;
  }
  for (let i = 0; i < STAT_COUNT; i++) {
    if (!Number.isFinite(nonArtifactStats[i])) return null;
  }

  const availableSets = new Map<string, ArtifactSetDefinition>();
  for (const set of origBuild.sets) availableSets.set(set.id, set);
  for (const set of options.candidateSets) availableSets.set(set.id, set);

  const hasNonMonotonicWarning = detectNonMonotonicWarning(baseExpanded, options.candidateSets, baseRecord);
  const comboCache = new Map<string, SetComboEvaluator | null>();

  const prepareSetCombo = (setCounts: Readonly<Record<string, number>>): SetComboEvaluator | null => {
    const normalized: [string, number][] = [];
    let totalPieces = 0;
    for (const [setId, count] of Object.entries(setCounts)) {
      if (!Number.isSafeInteger(count) || count < 0) return null;
      if (count === 0 || setId === 'none') continue;
      totalPieces += count;
      if (totalPieces > 5) return null;
      normalized.push([setId, count]);
    }
    normalized.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const comboKey = normalized.map(([id, count]) => `${id}:${count}`).join('|');
    if (comboCache.has(comboKey)) return comboCache.get(comboKey)!;

    const assigned = assignTheoreticalSetSlots(normalized, availableSets);
    if (!assigned) {
      comboCache.set(comboKey, null);
      return null;
    }

    const comboActors = baseProject.candidate.actors.map((actor, index) =>
      index === actorIndex
        ? {
            ...actor,
            build: {
              ...origBuild,
              schemaVersion: APP_VERSION,
              artifacts: [],
              sets: assigned.selectedSets,
              theoreticalSetSlots: assigned.slots,
            },
          }
        : actor,
    );
    const comboProject: Project = {
      ...baseProject,
      candidate: { ...baseProject.candidate, actors: comboActors },
    };

    const expanded = expandProject(comboProject);
    const record = expanded.timeline.find(entry => entry.id === options.recordId);
    if (!record || record.kind !== 'damage') {
      comboCache.set(comboKey, null);
      return null;
    }
    if (record.definition) {
      const definition = expanded.definitions.find(entry => entry.id === record.definition);
      if (!definition?.damage || definition.support?.supported === false) {
        comboCache.set(comboKey, null);
        return null;
      }
      if (!record.sceneHit && !record.reactionEvent && !definition.nodes.some(node => node.op === 'game-damage')) {
        comboCache.set(comboKey, null);
        return null;
      }
    } else if (!record.damage && !record.sceneHit && !record.reactionEvent) {
      comboCache.set(comboKey, null);
      return null;
    }

    const prepared = prepareProjectRuntime(expanded);
    if (!prepared.ok) {
      comboCache.set(comboKey, null);
      return null;
    }
    const { runtime } = prepared;
    if (expanded.actionStates?.length) {
      evaluateProjectStates(runtime, expanded.actionStates);
      updateHitOccurrences(runtime, expanded.timeline);
    }
    resolveCombatChanges(expanded, runtime);

    const data = compiledData(runtime.team.program);
    if (!data) {
      comboCache.set(comboKey, null);
      return null;
    }

    const availableInstanceIds = new Set(
      collectEffectInstances(data, runtime.context, 'target', () => true).map(instance => instance.id),
    );
    if (runtime.context.effectRevisions?.length) {
      runtime.context.effectRevisions = runtime.context.effectRevisions.filter(revision =>
        availableInstanceIds.has(revision.instanceId),
      );
    }

    const parsedContext = combatContextSchema.safeParse(runtime.context);
    if (!parsedContext.success) {
      comboCache.set(comboKey, null);
      return null;
    }
    runtime.context = parsedContext.data;
    const validation = validateContextDefinitions(data, runtime.context);
    if (validation.diagnostics.length) {
      comboCache.set(comboKey, null);
      return null;
    }

    const targetActor = runtime.context.actors.find(actor => actor.id === options.actorId);
    const targetBuild = runtime.builds.get(options.actorId);
    if (!targetActor || !targetBuild) {
      comboCache.set(comboKey, null);
      return null;
    }

    const statValueSlots: Extract<Value, { kind: 'quantity' }>[] = new Array(STAT_COUNT);
    for (let i = 0; i < STAT_COUNT; i++) {
      const inputKey = STAT_INPUT_KEYS[i];
      const unit = STAT_UNITS[i];
      const prevFact = targetActor.inputs[inputKey];
      const valueObj: Extract<Value, { kind: 'quantity' }> = { kind: 'quantity', unit, value: nonArtifactStats[i] };
      targetActor.inputs[inputKey] = {
        value: valueObj,
        provenance: prevFact?.provenance ?? 'derived',
        sourceRefs: prevFact?.sourceRefs ?? [],
      };
      statValueSlots[i] = valueObj;
    }

    const readState = createCombatStateReader(expanded);
    const panelConditions = readState(options.actorId, record).conditions;
    const panelFrame = buildCombatFrame(
      runtime,
      options.actorId,
      record,
      panelConditions,
      options.actorId === record.actor ? record.damage : undefined,
      'before',
    );
    const panelAttrRefs = PANEL_STAT_KEYS.map(
      key => targetBuild.character.attributes.outputs[key] ?? { namespace: 'builtin' as const, id: `attribute.${key}` },
    );
    const panelEvaluator: PreparedBoundEvaluation | null = prepareBoundEvaluator(
      runtime.team.program,
      runtime.context,
      null,
      panelFrame,
      { limits: { trace: calculationBudgets.trace - 2 }, checkAttributes: panelAttrRefs },
      validation,
    );
    if (!panelEvaluator) {
      comboCache.set(comboKey, null);
      return null;
    }

    const hitConditions = options.actorId === record.actor ? panelConditions : readState(record.actor, record).conditions;
    const evaluateDamage = buildScoreEvaluator(runtime, data, record, hitConditions, validation);
    if (!evaluateDamage) {
      comboCache.set(comboKey, null);
      return null;
    }

    const reusablePieceStats = new Float64Array(STAT_COUNT);

    const injectStats = (statTotals: Float64Array): void => {
      const len = statTotals.length;
      for (let i = 0; i < STAT_COUNT; i++) {
        statValueSlots[i].value = nonArtifactStats[i] + (i < len ? statTotals[i] : 0);
      }
    };

    const readPanelAttr = (index: number): number => {
      const res = panelEvaluator.evaluateAttribute(panelAttrRefs[index], options.actorId);
      return res.state === 'known' && res.value.kind === 'quantity' ? res.value.value : NaN;
    };

    const passesConstraints = (constraints?: OptimizerStatConstraints): boolean => {
      if (!constraints) return true;
      const { minHp, minAttack, minDefense, minElementalMastery, minEnergyRecharge, minCritRate, minCritDamage } = constraints;
      if (
        minHp === undefined && minAttack === undefined && minDefense === undefined
        && minElementalMastery === undefined && minEnergyRecharge === undefined
        && minCritRate === undefined && minCritDamage === undefined
      ) {
        return true;
      }
      panelEvaluator.reset();
      if (minHp !== undefined && !(readPanelAttr(0) >= minHp)) return false;
      if (minAttack !== undefined && !(readPanelAttr(1) >= minAttack)) return false;
      if (minDefense !== undefined && !(readPanelAttr(2) >= minDefense)) return false;
      if (minElementalMastery !== undefined && !(readPanelAttr(3) >= minElementalMastery)) return false;
      if (minEnergyRecharge !== undefined && !(readPanelAttr(4) >= minEnergyRecharge)) return false;
      if (minCritRate !== undefined && !(readPanelAttr(5) >= minCritRate)) return false;
      if (minCritDamage !== undefined && !(readPanelAttr(6) >= minCritDamage)) return false;
      return true;
    };

    const evaluateStats = (statTotals: Float64Array, constraints?: OptimizerStatConstraints): { pass: boolean; score: number } => {
      injectStats(statTotals);
      if (!passesConstraints(constraints)) return { pass: false, score: 0 };
      const score = evaluateDamage();
      if (score === null || !Number.isFinite(score)) return { pass: false, score: 0 };
      return { pass: true, score };
    };

    const evaluator: SetComboEvaluator = {
      evaluateStats,
      evaluatePieces(pieces: readonly FastArtifactPiece[], constraints?: OptimizerStatConstraints): { pass: boolean; score: number } {
        reusablePieceStats.fill(0);
        for (let i = 0; i < pieces.length; i++) {
          const piece = pieces[i];
          const mainIdx = STAT_INDEX_MAP[piece.mainStat];
          if (mainIdx !== undefined) reusablePieceStats[mainIdx] += piece.mainValue;
          const subs = piece.substats;
          for (let j = 0; j < subs.length; j++) {
            const sub = subs[j];
            const subIdx = STAT_INDEX_MAP[sub.stat];
            if (subIdx !== undefined) reusablePieceStats[subIdx] += sub.value;
          }
        }
        return evaluateStats(reusablePieceStats, constraints);
      },
      readPanel(statTotals: Float64Array) {
        injectStats(statTotals);
        panelEvaluator.reset();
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
    };

    comboCache.set(comboKey, evaluator);
    return evaluator;
  };

  return {
    prepareSetCombo,
    statKeys,
    nonArtifactStats,
    hasNonMonotonicWarning,
  };
}
