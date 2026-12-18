import {
  computeMultiplierDiff,
  evaluateTimeline,
  inferFixedSetConstraint,
  optimizeArtifacts,
  optimizeTeamArtifacts,
  syncReplacedActorSetBuffs,
  type ArtifactOptimizeResult,
  type FastArtifactPiece,
  type OptimizerCandidate,
  type OptimizerProgress,
  type OptimizerSetConstraint,
} from '@leyline/engine';
import {
  buildSetCounts,
  type AccountArtifact,
  type ArtifactItem,
  type ArtifactSetDefinition,
  type Build,
  type DamageCalculatorDocument,
  type DamageResult,
  type Project,
  type StatKey,
} from '@leyline/schema';
import type { AccountCharacter } from '../account/account';
import { calculatorCritProject, prepareCalculatorEvaluationProject } from '../calculator/worker';
import type {
  ArtifactOptimizationOptions,
  ArtifactOptimizationResult,
  OptimizationCandidateActorView,
  OptimizationCandidateView,
  OptimizerInventoryFilter,
  TeamActorOptimizationOption,
  VisualizationTargetInput,
} from './types';

function readArtifactMainValue(item: AccountArtifact, main: Build['artifactMain']): number | undefined {
  return item.real ? main?.[item.real.rarity]?.[item.real.mainStat]?.[item.real.level] : item.attack;
}

function toCalculationArtifact(item: ArtifactItem): Build['artifacts'][number] {
  return { ...item, inventory: null, sourceRefs: [] };
}

const MAX_TOP_K = 10;

export interface FilterOptimizationCandidatesParams {
  inventory: readonly AccountArtifact[];
  artifactMain: Build['artifactMain'];
  filter?: OptimizerInventoryFilter;
  equippedByOthersIds?: readonly string[];
  favoriteIds?: readonly string[];
}

export interface FilteredOptimizationCandidate {
  fastPiece: FastArtifactPiece;
  item: AccountArtifact;
}

export interface RunArtifactOptimizationParams {
  document?: DamageCalculatorDocument;
  target?: VisualizationTargetInput;
  inventory: readonly AccountArtifact[];
  candidateSets: readonly ArtifactSetDefinition[];
  actorId?: string;
  equippedByOthersIds?: readonly string[];
  favoriteIds?: readonly string[];
  artifactMain?: Build['artifactMain'];
  options: ArtifactOptimizationOptions;
}

export interface ArtifactOptimizationCallbacks {
  onProgress?: (progress: OptimizerProgress) => void;
  shouldAbort?: () => boolean;
}

function emptyStats(): ArtifactOptimizeResult['stats'] {
  return {
    evaluated: 0,
    pruned: 0,
    elapsedMs: 0,
    usPerEval: 0,
    patternCount: 0,
  };
}

function resolveCandidatePanel(
  real: DamageResult | undefined,
  fallback: OptimizerCandidate['panel'],
): OptimizerCandidate['panel'] {
  const stats = real?.panel.stats;
  if (!stats) return { ...fallback };
  const read = (value: number | null | undefined, defaultValue: number) =>
    value != null && Number.isFinite(value) ? value : defaultValue;
  return {
    hp: read(stats.hp, fallback.hp),
    attack: read(stats.attack, fallback.attack),
    defense: read(stats.defense, fallback.defense),
    elementalMastery: read(stats.elementalMastery, fallback.elementalMastery),
    energyRecharge: read(stats.energyRecharge, fallback.energyRecharge),
    critRate: read(stats.critRate, fallback.critRate),
    critDamage: read(stats.critDamage, fallback.critDamage),
  };
}

function forceExpectedCritProject(project: Project, targetRecordIds: readonly string[]): Project {
  const idSet = new Set(targetRecordIds);
  let changed = false;
  const timeline = project.timeline.map(record => {
    if (!idSet.has(record.id)) return record;
    if (record.damage && record.damage.crit !== 'expected') {
      changed = true;
      return { ...record, damage: { ...record.damage, crit: 'expected' as const } };
    }
    if (record.reactionEvent) {
      const reaction = record.reactionEvent;
      if (reaction.jointCrit || reaction.contributors.some(owner => owner.crit !== 'expected')) {
        changed = true;
        return {
          ...record,
          reactionEvent: {
            ...reaction,
            jointCrit: undefined,
            contributors: reaction.contributors.map(owner => ({ ...owner, crit: 'expected' as const })),
          },
        };
      }
    }
    return record;
  });
  return changed ? { ...project, timeline } : project;
}

function applyTimelineReplacements(
  baseProject: Project,
  replacements: ReadonlyMap<string, { artifacts: Build['artifacts']; sets: ArtifactSetDefinition[] }>,
): Project {
  const replacedActors: { actorId: string; origBuild: Build; nextBuild: Build }[] = [];
  const actors = baseProject.candidate.actors.map(entry => {
    const rep = replacements.get(entry.id);
    if (!rep || !entry.build) return entry;
    const { theoreticalSetSlots: _omitted, ...cleanBuild } = entry.build;
    const nextBuild: Build = {
      ...cleanBuild,
      artifacts: rep.artifacts,
      sets: rep.sets,
    };
    replacedActors.push({ actorId: entry.id, origBuild: entry.build, nextBuild });
    return { ...entry, build: nextBuild };
  });

  const draftProject: Project = {
    ...baseProject,
    candidate: { ...baseProject.candidate, actors },
  };
  const syncedBuffs = syncReplacedActorSetBuffs(baseProject, draftProject, replacedActors);
  return syncedBuffs !== undefined ? { ...draftProject, buffs: syncedBuffs } : draftProject;
}

/**
 * Narrow `candidateSets` passed into the fast evaluator/optimizer to sets that can actually
 * be activated under the active constraints, avoiding false non-monotonic warnings from
 * unrelated 1-piece off-set artifacts in the full account inventory.
 */
function collectEngineCandidateSets(
  setMap: ReadonlyMap<string, ArtifactSetDefinition>,
  project: Project,
  filteredPieces: readonly FastArtifactPiece[],
  constraints: readonly OptimizerSetConstraint[],
): ArtifactSetDefinition[] {
  const ids = new Set<string>();
  for (const actor of project.candidate.actors) {
    if (!actor.build) continue;
    const counts = buildSetCounts(actor.build);
    for (const [id, count] of Object.entries(counts)) {
      if (id !== 'none' && count >= 2) ids.add(id);
    }
  }

  let needsInventoryActiveSets = false;
  for (const constraint of constraints) {
    if (constraint.mode === 'set4') {
      if (constraint.setId && constraint.setId !== 'none') ids.add(constraint.setId);
    } else if (constraint.mode === 'set22') {
      for (const [a, b] of constraint.pairs) {
        if (a && a !== 'none') ids.add(a);
        if (b && b !== 'none') ids.add(b);
      }
    } else if (constraint.mode === 'set2') {
      if (constraint.setId && constraint.setId !== 'none') ids.add(constraint.setId);
      needsInventoryActiveSets = true;
    } else if (constraint.mode === 'any') {
      needsInventoryActiveSets = true;
    }
  }

  if (needsInventoryActiveSets) {
    const slotMaskBySet = new Map<string, number>();
    const slotBit = { flower: 1, plume: 2, sands: 4, goblet: 8, circlet: 16 } as const;
    for (const piece of filteredPieces) {
      if (!piece.setId || piece.setId === 'none') continue;
      slotMaskBySet.set(piece.setId, (slotMaskBySet.get(piece.setId) ?? 0) | slotBit[piece.slot]);
    }
    for (const [setId, mask] of slotMaskBySet.entries()) {
      let slots = 0;
      for (let bit = 1; bit <= 16; bit <<= 1) {
        if ((mask & bit) !== 0) slots++;
      }
      if (slots >= 2) ids.add(setId);
    }
  }

  const result: ArtifactSetDefinition[] = [];
  for (const id of ids) {
    const def = setMap.get(id);
    if (def) result.push(def);
  }
  return result;
}

function sumEvaluationPoints(
  evalResult: ReturnType<typeof evaluateTimeline>,
  recordIds: readonly string[],
): number | null {
  const pointById = new Map(evalResult.points.map(point => [point.id, point]));
  let total = 0;
  for (const id of recordIds) {
    const val = pointById.get(id)?.value;
    if (val == null || !Number.isFinite(val)) return null;
    total += val;
  }
  return Number.isFinite(total) ? total : null;
}

function actorDisplayName(project: Project, actorId: string): string {
  const actor = project.candidate.actors.find(entry => entry.id === actorId);
  return actor?.name ?? actor?.build?.character.identity.name ?? actorId;
}

/**
 * Collect artifact IDs equipped by account characters outside the active set of participating
 * timeline actors (when `includedActorIds` is omitted, excludes only characters outside the team).
 */
export function collectEquippedOutsideTeamIds(
  characters: readonly Pick<AccountCharacter, 'id' | 'build' | 'showcase' | 'equipment'>[],
  project: Project | undefined,
  includedActorIds?: readonly string[],
): string[] {
  const includedSet = includedActorIds ? new Set(includedActorIds) : null;
  const activeCharIds = new Set<string>();
  for (const actor of project?.candidate.actors ?? []) {
    if (includedSet && !includedSet.has(actor.id)) continue;
    if (actor.build?.character.id) activeCharIds.add(actor.build.character.id);
  }
  const ids = new Set<string>();
  for (const character of characters) {
    const entryCharId = character.build?.character.id ?? character.showcase?.build.character.id ?? character.id;
    if (activeCharIds.has(entryCharId)) continue;
    for (const artifactId of Object.values(character.equipment)) {
      if (artifactId) ids.add(artifactId);
    }
  }
  return [...ids];
}

/**
 * Filter account artifacts against inventory criteria and convert each eligible piece
 * into a numeric `FastArtifactPiece` using the canonical main-stat lookup table.
 */
export function filterOptimizationCandidates(
  params: FilterOptimizationCandidatesParams,
): FilteredOptimizationCandidate[] {
  const { inventory, artifactMain, filter } = params;
  const equippedByOthersSet = new Set(params.equippedByOthersIds ?? []);
  const favoriteSet = new Set(params.favoriteIds ?? []);
  const seenIds = new Set<string>();
  const mainStats = filter?.mainStats;

  const candidates: FilteredOptimizationCandidate[] = [];

  for (const item of inventory) {
    if (seenIds.has(item.id)) continue;
    if (item.mona?.setIdentityPending) continue;
    const real = item.real;
    if (!real) continue;

    if (filter?.minLevel !== undefined && real.level < filter.minLevel) continue;
    if (filter?.fiveStarOnly && real.rarity < 5) continue;
    if (filter?.excludeEquippedByOthers && equippedByOthersSet.has(item.id)) continue;
    if (filter?.favoritesOnly && !favoriteSet.has(item.id)) continue;

    if (mainStats) {
      let allowedMains: readonly StatKey[] | undefined;
      if (real.slot === 'sands') allowedMains = mainStats.sands;
      else if (real.slot === 'goblet') allowedMains = mainStats.goblet;
      else if (real.slot === 'circlet') allowedMains = mainStats.circlet;

      if (allowedMains && allowedMains.length > 0 && !allowedMains.includes(real.mainStat)) {
        continue;
      }
    }

    const mainValue = artifactMain[real.rarity] ? readArtifactMainValue(item, artifactMain) : undefined;
    if (mainValue === undefined || !Number.isFinite(mainValue)) continue;

    seenIds.add(item.id);
    candidates.push({
      item,
      fastPiece: {
        id: item.id,
        setId: real.setId,
        slot: real.slot,
        mainStat: real.mainStat,
        mainValue,
        substats: real.substats.map(sub => ({ stat: sub.stat, value: sub.value })),
      },
    });
  }

  return candidates;
}

function runTimelineArtifactOptimization(
  params: RunArtifactOptimizationParams,
  target: VisualizationTargetInput,
  callbacks?: ArtifactOptimizationCallbacks,
): ArtifactOptimizationResult {
  const recordIds = [...new Set(target.recordIds)];
  const isTeamMode = params.options.mode === 'team';

  if (!recordIds.length) {
    return {
      status: 'unsupported',
      baselineDamage: null,
      candidates: [],
      stats: emptyStats(),
      candidatePieceCount: 0,
      hasNonMonotonicWarning: false,
      mode: isTeamMode ? 'team' : 'single',
      recordCount: 0,
      message: '缺少待优化的目标伤害记录。',
    };
  }

  if (callbacks?.shouldAbort?.()) {
    return {
      status: 'aborted',
      baselineDamage: null,
      candidates: [],
      stats: emptyStats(),
      candidatePieceCount: 0,
      hasNonMonotonicWarning: false,
      mode: isTeamMode ? 'team' : 'single',
      recordCount: recordIds.length,
      message: '优化已取消。',
    };
  }

  const builtActors = target.project.candidate.actors.filter(entry => Boolean(entry.build));
  const firstBuilt = builtActors[0];
  if (!firstBuilt?.build) {
    return {
      status: 'unsupported',
      baselineDamage: null,
      candidates: [],
      stats: emptyStats(),
      candidatePieceCount: 0,
      hasNonMonotonicWarning: false,
      mode: isTeamMode ? 'team' : 'single',
      recordCount: recordIds.length,
      message: '时间轴项目缺少可用角色配装数据。',
    };
  }

  const expectedProject = forceExpectedCritProject(target.project, recordIds);
  const baselineEval = evaluateTimeline(expectedProject);
  const baselineDamage = sumEvaluationPoints(baselineEval, recordIds);
  const singleRecordId = recordIds.length === 1 ? recordIds[0] : undefined;
  const baselineSingleReal = singleRecordId
    ? baselineEval.points.find(point => point.id === singleRecordId)?.real
    : undefined;

  const artifactMain = params.artifactMain ?? firstBuilt.build.artifactMain;
  const filtered = filterOptimizationCandidates({
    inventory: params.inventory,
    artifactMain,
    filter: params.options.filter,
    equippedByOthersIds: params.equippedByOthersIds,
    favoriteIds: params.favoriteIds,
  });

  const setMap = new Map<string, ArtifactSetDefinition>();
  for (const actor of builtActors) {
    for (const set of actor.build?.sets ?? []) setMap.set(set.id, set);
  }
  for (const set of params.candidateSets) setMap.set(set.id, set);
  const filteredFastPieces = filtered.map(entry => entry.fastPiece);

  const rawTopK = params.options.topK;
  const topK = Math.min(
    MAX_TOP_K,
    Math.max(1, Math.floor(Number.isFinite(rawTopK) ? (rawTopK as number) : (isTeamMode ? 5 : MAX_TOP_K))),
  );
  const itemById = new Map<string, AccountArtifact>(filtered.map(entry => [entry.item.id, entry.item]));

  if (isTeamMode) {
    const teamSpecs: readonly TeamActorOptimizationOption[] = params.options.teamActors?.length
      ? params.options.teamActors
      : builtActors.map(actor => ({ actorId: actor.id }));
    const teamSetPreset = params.options.teamSetPreset ?? 'fixed-existing-sets';
    const resolvedTeamConstraints: OptimizerSetConstraint[] = [];
    for (const spec of teamSpecs) {
      if (spec.setConstraint) {
        resolvedTeamConstraints.push(spec.setConstraint);
      } else if (teamSetPreset === 'fixed-existing-sets') {
        const build = expectedProject.candidate.actors.find(entry => entry.id === spec.actorId)?.build;
        resolvedTeamConstraints.push(build ? inferFixedSetConstraint(build) : { mode: 'any' });
      } else {
        resolvedTeamConstraints.push({ mode: 'any' });
      }
    }
    const engineCandidateSets = collectEngineCandidateSets(
      setMap,
      expectedProject,
      filteredFastPieces,
      resolvedTeamConstraints,
    );

    const teamResult = optimizeTeamArtifacts({
      project: expectedProject,
      actors: teamSpecs,
      recordIds,
      candidateSets: engineCandidateSets,
      inventory: filteredFastPieces,
      setPreset: teamSetPreset,
      forceCritMode: 'expected',
      panelConstraintMode: 'static',
      ...(params.options.searchMode ? { searchMode: params.options.searchMode } : {}),
      ...(params.options.prefilterLimitPerBucket !== undefined
        ? { prefilterLimitPerBucket: params.options.prefilterLimitPerBucket }
        : {}),
      topK,
      ...(callbacks?.onProgress ? { onProgress: callbacks.onProgress } : {}),
      ...(callbacks?.shouldAbort ? { shouldAbort: callbacks.shouldAbort } : {}),
    });

    const stats: ArtifactOptimizeResult['stats'] = {
      evaluated: teamResult.stats.evaluated,
      pruned: teamResult.stats.pruned,
      elapsedMs: teamResult.stats.elapsedMs,
      usPerEval: teamResult.stats.usPerEval,
      patternCount: teamResult.stats.rounds,
    };

    if (teamResult.status !== 'completed') {
      return {
        status: teamResult.status,
        baselineDamage,
        candidates: [],
        stats,
        candidatePieceCount: filtered.length,
        hasNonMonotonicWarning: teamResult.hasNonMonotonicWarning,
        mode: 'team',
        recordCount: recordIds.length,
        resolvedConstraints: teamResult.resolvedConstraints,
        ...(teamResult.message !== undefined ? { message: teamResult.message } : {}),
      };
    }

    const candidateViews: OptimizationCandidateView[] = [];
    for (const candidate of teamResult.candidates.slice(0, topK)) {
      const actorViews: OptimizationCandidateActorView[] = [];
      const replacements = new Map<string, { artifacts: Build['artifacts']; sets: ArtifactSetDefinition[] }>();
      let valid = true;

      for (const actorLoadout of candidate.actors) {
        const pieces: AccountArtifact[] = [];
        for (const fastPiece of actorLoadout.pieces) {
          const original = itemById.get(fastPiece.id);
          if (!original?.real) {
            valid = false;
            break;
          }
          pieces.push(original);
        }
        if (!valid) break;

        const candidateArtifacts = pieces.map(item => toCalculationArtifact(item.real!));
        const candidateSetIds = [...new Set(actorLoadout.pieces.map(piece => piece.setId).filter(id => id !== 'none'))];
        const candidateSets = candidateSetIds.flatMap(id => {
          const set = setMap.get(id);
          return set ? [set] : [];
        });
        replacements.set(actorLoadout.actorId, { artifacts: candidateArtifacts, sets: candidateSets });
        actorViews.push({
          actorId: actorLoadout.actorId,
          actorName: actorDisplayName(expectedProject, actorLoadout.actorId),
          pieces,
          fastPieces: actorLoadout.pieces,
          setCounts: { ...actorLoadout.setCounts },
          panel: { ...actorLoadout.panel },
        });
      }
      if (!valid || !actorViews.length) continue;

      const candidateProject = applyTimelineReplacements(expectedProject, replacements);
      const candidateEval = evaluateTimeline(candidateProject);
      const reEvaluated = sumEvaluationPoints(candidateEval, recordIds);
      const expectedDamage = reEvaluated ?? candidate.score;
      const delta = baselineDamage !== null ? expectedDamage - baselineDamage : null;
      const deltaPercent = baselineDamage !== null && Math.abs(baselineDamage) > 1e-12
        ? (expectedDamage - baselineDamage) / baselineDamage
        : null;
      const candidateSingleReal = singleRecordId
        ? candidateEval.points.find(point => point.id === singleRecordId)?.real
        : undefined;
      const multiplierDiff = singleRecordId ? computeMultiplierDiff(baselineSingleReal, candidateSingleReal) : null;
      const primary = actorViews[0];
      const key = actorViews
        .map(view => `${view.actorId}:${view.fastPieces.map(piece => piece.id).join(',')}`)
        .join('|');

      candidateViews.push({
        rank: 0,
        key,
        pieces: primary.pieces,
        fastPieces: primary.fastPieces,
        setCounts: primary.setCounts,
        expectedDamage,
        baselineDamage,
        delta,
        deltaPercent,
        panel: primary.panel,
        multiplierDiff,
        actors: actorViews,
      });
    }

    candidateViews.sort((a, b) =>
      b.expectedDamage - a.expectedDamage || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
    );
    for (let i = 0; i < candidateViews.length; i++) candidateViews[i].rank = i + 1;

    return {
      status: candidateViews.length > 0 ? 'completed' : 'infeasible',
      baselineDamage,
      candidates: candidateViews,
      stats,
      candidatePieceCount: filtered.length,
      hasNonMonotonicWarning: teamResult.hasNonMonotonicWarning,
      mode: 'team',
      recordCount: recordIds.length,
      resolvedConstraints: teamResult.resolvedConstraints,
      ...(teamResult.message !== undefined ? { message: teamResult.message } : {}),
    };
  }

  // Single-actor optimization against dynamic timeline target (1 or more hits, static panel constraints).
  const actorId = params.actorId ?? target.actorId ?? firstBuilt.id;
  const origActor = expectedProject.candidate.actors.find(entry => entry.id === actorId);
  if (!origActor?.build) {
    return {
      status: 'unsupported',
      baselineDamage,
      candidates: [],
      stats: emptyStats(),
      candidatePieceCount: filtered.length,
      hasNonMonotonicWarning: false,
      mode: 'single',
      recordCount: recordIds.length,
      message: '目标角色缺少配装数据。',
    };
  }

  const engineCandidateSets = collectEngineCandidateSets(
    setMap,
    expectedProject,
    filteredFastPieces,
    [params.options.setConstraint],
  );

  const optimizeResult = optimizeArtifacts({
    project: expectedProject,
    actorId,
    recordIds,
    candidateSets: engineCandidateSets,
    inventory: filteredFastPieces,
    setConstraint: params.options.setConstraint,
    forceCritMode: 'expected',
    panelConstraintMode: 'static',
    ...(params.options.statConstraints ? { statConstraints: params.options.statConstraints } : {}),
    ...(params.options.searchMode ? { searchMode: params.options.searchMode } : {}),
    ...(params.options.prefilterLimitPerBucket !== undefined
      ? { prefilterLimitPerBucket: params.options.prefilterLimitPerBucket }
      : {}),
    topK,
    ...(callbacks?.onProgress ? { onProgress: callbacks.onProgress } : {}),
    ...(callbacks?.shouldAbort ? { shouldAbort: callbacks.shouldAbort } : {}),
  });

  if (optimizeResult.status !== 'completed') {
    return {
      status: optimizeResult.status,
      baselineDamage,
      candidates: [],
      stats: optimizeResult.stats,
      candidatePieceCount: filtered.length,
      hasNonMonotonicWarning: optimizeResult.hasNonMonotonicWarning,
      mode: 'single',
      recordCount: recordIds.length,
      ...(optimizeResult.message !== undefined ? { message: optimizeResult.message } : {}),
    };
  }

  const candidateViews: OptimizationCandidateView[] = [];
  for (const candidate of optimizeResult.candidates.slice(0, topK)) {
    const pieces: AccountArtifact[] = [];
    let valid = true;
    for (const fastPiece of candidate.pieces) {
      const original = itemById.get(fastPiece.id);
      if (!original?.real) {
        valid = false;
        break;
      }
      pieces.push(original);
    }
    if (!valid) continue;

    const candidateArtifacts = pieces.map(item => toCalculationArtifact(item.real!));
    const candidateSetIds = [...new Set(candidate.pieces.map(piece => piece.setId).filter(id => id !== 'none'))];
    const candidateSets = candidateSetIds.flatMap(id => {
      const set = setMap.get(id);
      return set ? [set] : [];
    });
    const candidateProject = applyTimelineReplacements(
      expectedProject,
      new Map([[actorId, { artifacts: candidateArtifacts, sets: candidateSets }]]),
    );
    const candidateEval = evaluateTimeline(candidateProject);
    const reEvaluated = sumEvaluationPoints(candidateEval, recordIds);
    const expectedDamage = reEvaluated ?? candidate.score;
    const delta = baselineDamage !== null ? expectedDamage - baselineDamage : null;
    const deltaPercent = baselineDamage !== null && Math.abs(baselineDamage) > 1e-12
      ? (expectedDamage - baselineDamage) / baselineDamage
      : null;
    const candidateSingleReal = singleRecordId
      ? candidateEval.points.find(point => point.id === singleRecordId)?.real
      : undefined;
    const multiplierDiff = singleRecordId ? computeMultiplierDiff(baselineSingleReal, candidateSingleReal) : null;
    const key = candidate.pieces.map(piece => piece.id).join('|');

    candidateViews.push({
      rank: 0,
      key,
      pieces,
      fastPieces: candidate.pieces,
      setCounts: { ...candidate.setCounts },
      expectedDamage,
      baselineDamage,
      delta,
      deltaPercent,
      panel: { ...candidate.panel },
      multiplierDiff,
      actors: [{
        actorId,
        actorName: actorDisplayName(expectedProject, actorId),
        pieces,
        fastPieces: candidate.pieces,
        setCounts: { ...candidate.setCounts },
        panel: { ...candidate.panel },
      }],
    });
  }

  candidateViews.sort((a, b) =>
    b.expectedDamage - a.expectedDamage || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
  for (let i = 0; i < candidateViews.length; i++) candidateViews[i].rank = i + 1;

  return {
    status: candidateViews.length > 0 ? 'completed' : 'infeasible',
    baselineDamage,
    candidates: candidateViews,
    stats: optimizeResult.stats,
    candidatePieceCount: filtered.length,
    hasNonMonotonicWarning: optimizeResult.hasNonMonotonicWarning,
    mode: 'single',
    recordCount: recordIds.length,
    ...(optimizeResult.message !== undefined ? { message: optimizeResult.message } : {}),
  };
}

/**
 * Run expected-damage artifact optimization on either a static calculator document or a unified
 * dynamic timeline target (single-actor or multi-actor joint), then canonically re-evaluate Top-K candidates.
 */
export function runArtifactOptimization(
  params: RunArtifactOptimizationParams,
  callbacks?: ArtifactOptimizationCallbacks,
): ArtifactOptimizationResult {
  if (params.target?.source === 'timeline') {
    return runTimelineArtifactOptimization(params, params.target, callbacks);
  }

  const doc = params.document;
  const recordId = doc?.recordId ?? params.target?.recordIds[0];
  if (!doc || !recordId) {
    return {
      status: 'unsupported',
      baselineDamage: null,
      candidates: [],
      stats: emptyStats(),
      candidatePieceCount: 0,
      hasNonMonotonicWarning: false,
      message: '缺少待优化的伤害记录。',
    };
  }

  const actorId = params.actorId ?? doc.actorId;
  const origActor = doc.project.candidate.actors.find(entry => entry.id === actorId);
  const origBuild = origActor?.build;
  if (!origActor || !origBuild) {
    return {
      status: 'unsupported',
      baselineDamage: null,
      candidates: [],
      stats: emptyStats(),
      candidatePieceCount: 0,
      hasNonMonotonicWarning: false,
      message: '目标角色缺少配装数据。',
    };
  }

  if (callbacks?.shouldAbort?.()) {
    return {
      status: 'aborted',
      baselineDamage: null,
      candidates: [],
      stats: emptyStats(),
      candidatePieceCount: 0,
      hasNonMonotonicWarning: false,
      message: '优化已取消。',
    };
  }

  // Strictly enforce expected-damage mode regardless of the calculator's current crit toggle.
  const expectedProject = calculatorCritProject(doc.project, recordId, 'expected');
  const expectedDocument: DamageCalculatorDocument = {
    ...doc,
    project: expectedProject,
    ...(doc.baseline
      ? { baseline: calculatorCritProject(doc.baseline, recordId, 'expected') }
      : {}),
  };

  const preparedBaseline = prepareCalculatorEvaluationProject(expectedDocument.project, actorId, recordId);
  const baselineProject = calculatorCritProject(preparedBaseline, recordId, 'expected');
  const baselineEval = evaluateTimeline(baselineProject);
  const baselinePoint = baselineEval.points.find(point => point.id === recordId);
  const baselineReal = baselinePoint?.real;
  const baselineDamage = baselinePoint?.value != null && Number.isFinite(baselinePoint.value)
    ? baselinePoint.value
    : null;

  const artifactMain = params.artifactMain ?? origBuild.artifactMain;
  const filtered = filterOptimizationCandidates({
    inventory: params.inventory,
    artifactMain,
    filter: params.options.filter,
    equippedByOthersIds: params.equippedByOthersIds,
    favoriteIds: params.favoriteIds,
  });

  const setMap = new Map<string, ArtifactSetDefinition>();
  for (const set of origBuild.sets) {
    setMap.set(set.id, set);
  }
  for (const set of params.candidateSets) {
    setMap.set(set.id, set);
  }
  const filteredFastPieces = filtered.map(entry => entry.fastPiece);
  const engineCandidateSets = collectEngineCandidateSets(
    setMap,
    baselineProject,
    filteredFastPieces,
    [params.options.setConstraint],
  );

  const rawTopK = params.options.topK;
  const topK = Math.min(
    MAX_TOP_K,
    Math.max(1, Math.floor(Number.isFinite(rawTopK) ? (rawTopK as number) : MAX_TOP_K)),
  );

  const optimizeResult = optimizeArtifacts({
    project: baselineProject,
    actorId,
    recordId,
    candidateSets: engineCandidateSets,
    inventory: filteredFastPieces,
    setConstraint: params.options.setConstraint,
    ...(params.options.statConstraints ? { statConstraints: params.options.statConstraints } : {}),
    ...(params.options.searchMode ? { searchMode: params.options.searchMode } : {}),
    ...(params.options.prefilterLimitPerBucket !== undefined
      ? { prefilterLimitPerBucket: params.options.prefilterLimitPerBucket }
      : {}),
    topK,
    ...(callbacks?.onProgress ? { onProgress: callbacks.onProgress } : {}),
    ...(callbacks?.shouldAbort ? { shouldAbort: callbacks.shouldAbort } : {}),
  });

  if (optimizeResult.status !== 'completed') {
    return {
      status: optimizeResult.status,
      baselineDamage,
      candidates: [],
      stats: optimizeResult.stats,
      candidatePieceCount: filtered.length,
      hasNonMonotonicWarning: optimizeResult.hasNonMonotonicWarning,
      ...(optimizeResult.message !== undefined ? { message: optimizeResult.message } : {}),
    };
  }

  const itemById = new Map<string, AccountArtifact>(filtered.map(entry => [entry.item.id, entry.item]));
  const candidateViews: OptimizationCandidateView[] = [];

  for (const candidate of optimizeResult.candidates.slice(0, topK)) {
    const pieces: AccountArtifact[] = [];
    let valid = true;
    for (const fastPiece of candidate.pieces) {
      const original = itemById.get(fastPiece.id);
      if (!original?.real) {
        valid = false;
        break;
      }
      pieces.push(original);
    }
    if (!valid) continue;

    const candidateArtifacts = pieces.map(item => toCalculationArtifact(item.real!));
    const candidateSetIds = [...new Set(candidate.pieces.map(piece => piece.setId).filter(id => id !== 'none'))];
    const candidateSets = candidateSetIds.flatMap(id => {
      const set = setMap.get(id);
      return set ? [set] : [];
    });

    const candidateActors = baselineProject.candidate.actors.map(entry => {
      if (entry.id !== actorId || !entry.build) return entry;
      const { theoreticalSetSlots: _omitted, ...cleanBuild } = entry.build;
      const nextBuild: Build = {
        ...cleanBuild,
        artifacts: candidateArtifacts,
        sets: candidateSets,
      };
      return {
        ...entry,
        build: nextBuild,
      };
    });

    const rawCandidateProject: Project = {
      ...baselineProject,
      candidate: {
        ...baselineProject.candidate,
        actors: candidateActors,
      },
    };
    const preparedCandidate = prepareCalculatorEvaluationProject(rawCandidateProject, actorId, recordId);
    const candidateProject = calculatorCritProject(preparedCandidate, recordId, 'expected');
    const candidateEval = evaluateTimeline(candidateProject);
    const candidatePoint = candidateEval.points.find(point => point.id === recordId);
    const candidateReal = candidatePoint?.real;
    const expectedDamage = candidatePoint?.value != null && Number.isFinite(candidatePoint.value)
      ? candidatePoint.value
      : candidate.score;

    const delta = baselineDamage !== null ? expectedDamage - baselineDamage : null;
    const deltaPercent = baselineDamage !== null && Math.abs(baselineDamage) > 1e-12
      ? (expectedDamage - baselineDamage) / baselineDamage
      : null;
    const multiplierDiff = computeMultiplierDiff(baselineReal, candidateReal);
    const key = candidate.pieces.map(piece => piece.id).join('|');

    candidateViews.push({
      rank: 0,
      key,
      pieces,
      fastPieces: candidate.pieces,
      setCounts: { ...candidate.setCounts },
      expectedDamage,
      baselineDamage,
      delta,
      deltaPercent,
      panel: resolveCandidatePanel(candidateReal, candidate.panel),
      multiplierDiff,
    });
  }

  candidateViews.sort((a, b) =>
    b.expectedDamage - a.expectedDamage
    || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
  for (let i = 0; i < candidateViews.length; i++) {
    candidateViews[i].rank = i + 1;
  }

  return {
    status: candidateViews.length > 0 ? 'completed' : 'infeasible',
    baselineDamage,
    candidates: candidateViews,
    stats: optimizeResult.stats,
    candidatePieceCount: filtered.length,
    hasNonMonotonicWarning: optimizeResult.hasNonMonotonicWarning,
    mode: 'single',
    recordCount: 1,
    ...(optimizeResult.message !== undefined ? { message: optimizeResult.message } : {}),
  };
}
