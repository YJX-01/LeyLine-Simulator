import {
  buildSetCounts,
  projectSchema,
  type ArtifactItem,
  type ArtifactMainTable,
  type ArtifactSetDefinition,
  type Build,
  type DamageResult,
  type EvaluationResult,
  type Project,
  type StatKey,
} from '@leyline/schema';
import { evaluateSingleHit } from '../../calculation/project/project';
import { calculatorCritProject, prepareCalculatorEvaluationProject } from '../../calculation/snapshot';
import { evaluateNativeTimeline } from '../../timeline/evaluate';
import { computeMultiplierDiff, type MultiplierDiffResult } from '../damage/multiplier-diff';
import { syncReplacedActorSetBuffs, type FastArtifactPiece, type OptimizerStatConstraints } from '../fast-evaluator';
import {
  buildArtifactSetMap,
  forceExpectedCritProject,
  toFastArtifactPiece,
  type AnalysisTargetSpec,
  type ArtifactPoolEntry,
} from '../fast-evaluator/hit-evaluator';
import { optimizeArtifacts } from './bnb-search';
import { inferFixedSetConstraint } from './team-pool';
import { optimizeTeamArtifacts } from './team-search';
import type {
  ArtifactOptimizeResult,
  OptimizerCandidate,
  OptimizerProgress,
  OptimizerSearchMode,
  OptimizerSetConstraint,
} from './types';

const MAX_TOP_K = 10;

export interface ArtifactPoolFilter {
  minLevel?: number;
  fiveStarOnly?: boolean;
  excludeIds?: ReadonlySet<string>;
  includeIds?: ReadonlySet<string>;
  mainStats?: { sands?: readonly StatKey[]; goblet?: readonly StatKey[]; circlet?: readonly StatKey[] };
}

export interface OptimizationActorSpec {
  actorId: string;
  setConstraint?: OptimizerSetConstraint;
  statConstraints?: OptimizerStatConstraints;
}

interface OptimizationWorkflowConfig {
  setConstraint: OptimizerSetConstraint;
  statConstraints?: OptimizerStatConstraints;
  searchMode?: OptimizerSearchMode;
  prefilterLimitPerBucket?: number;
  topK?: number;
  filter?: ArtifactPoolFilter;
  teamActors?: readonly OptimizationActorSpec[];
  teamSetPreset?: 'fixed-existing-sets' | 'custom';
}

interface ArtifactOptimizationWorkflowRequest {
  target: AnalysisTargetSpec;
  inventory: readonly ArtifactPoolEntry[];
  candidateSets: readonly ArtifactSetDefinition[];
  actorId?: string;
  config: OptimizationWorkflowConfig;
}

interface OptimizationWorkflowActorSlice {
  actorId: string;
  actorName: string;
  pieceIds: readonly string[];
  fastPieces: readonly FastArtifactPiece[];
  setCounts: Record<string, number>;
  panel: OptimizerCandidate['panel'];
}

export interface OptimizationWorkflowCandidate {
  rank: number;
  key: string;
  pieceIds: readonly string[];
  fastPieces: readonly FastArtifactPiece[];
  setCounts: Record<string, number>;
  expectedDamage: number;
  baselineDamage: number | null;
  delta: number | null;
  deltaPercent: number | null;
  panel: OptimizerCandidate['panel'];
  multiplierDiff: MultiplierDiffResult | null;
  actors?: readonly OptimizationWorkflowActorSlice[];
}

export interface ArtifactOptimizationWorkflowResult {
  status: 'completed' | 'aborted' | 'infeasible' | 'unsupported';
  baselineDamage: number | null;
  candidates: OptimizationWorkflowCandidate[];
  stats: ArtifactOptimizeResult['stats'];
  candidatePieceCount: number;
  hasNonMonotonicWarning: boolean;
  mode?: 'single' | 'team';
  recordCount?: number;
  resolvedConstraints?: Readonly<Record<string, OptimizerSetConstraint>>;
  reasonCode?: 'MISSING_RECORDS' | 'MISSING_ACTOR_BUILD' | 'MISSING_TIMELINE_BUILD' | 'ABORTED';
  message?: string;
}

const EMPTY_STATS = (): ArtifactOptimizeResult['stats'] => ({
  evaluated: 0,
  pruned: 0,
  elapsedMs: 0,
  usPerEval: 0,
  patternCount: 0,
});

const resolveTopK = (raw: number | undefined, fallback: number) =>
  Math.min(MAX_TOP_K, Math.max(1, Math.floor(Number.isFinite(raw) ? (raw as number) : fallback)));

const toCalculationArtifact = (item: ArtifactItem): Build['artifacts'][number] => ({
  ...item,
  inventory: null,
  sourceRefs: [],
});

function resolveCandidatePanel(
  real: DamageResult | undefined,
  fallback: OptimizerCandidate['panel'],
): OptimizerCandidate['panel'] {
  const stats = real?.panel.stats;
  if (!stats) return { ...fallback };
  const read = (v: number | null | undefined, d: number) => (v != null && Number.isFinite(v) ? v : d);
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

function resolveCandidatePieces(
  fastPieces: readonly FastArtifactPiece[],
  artifactById: ReadonlyMap<string, ArtifactItem>,
  setMap: ReadonlyMap<string, ArtifactSetDefinition>,
) {
  const pieceIds: string[] = [];
  const calculationArtifacts: Build['artifacts'] = [];
  for (const fastPiece of fastPieces) {
    const original = artifactById.get(fastPiece.id);
    if (!original) return null;
    pieceIds.push(fastPiece.id);
    calculationArtifacts.push(toCalculationArtifact(original));
  }
  const candidateSets = [...new Set(fastPieces.map(p => p.setId).filter(id => id !== 'none'))]
    .flatMap(id => {
      const set = setMap.get(id);
      return set ? [set] : [];
    });
  return { pieceIds, calculationArtifacts, candidateSets };
}

function computeCandidateDeltas(expectedDamage: number, baselineDamage: number | null) {
  const delta = baselineDamage !== null ? expectedDamage - baselineDamage : null;
  const deltaPercent = baselineDamage !== null && Math.abs(baselineDamage) > 1e-12
    ? (expectedDamage - baselineDamage) / baselineDamage
    : null;
  return { delta, deltaPercent };
}

function sortAndRankCandidates(candidates: OptimizationWorkflowCandidate[]): void {
  candidates.sort((a, b) => b.expectedDamage - a.expectedDamage || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  for (let i = 0; i < candidates.length; i++) candidates[i].rank = i + 1;
}

function buildEmptyWorkflowResult(
  status: ArtifactOptimizationWorkflowResult['status'],
  reasonCode: NonNullable<ArtifactOptimizationWorkflowResult['reasonCode']>,
  extra: Partial<Pick<ArtifactOptimizationWorkflowResult, 'mode' | 'recordCount' | 'baselineDamage' | 'candidatePieceCount'>> = {},
): ArtifactOptimizationWorkflowResult {
  return {
    status,
    baselineDamage: null,
    candidates: [],
    stats: EMPTY_STATS(),
    candidatePieceCount: 0,
    hasNonMonotonicWarning: false,
    reasonCode,
    ...extra,
  };
}

function pickSearchConfig(
  config: OptimizationWorkflowConfig,
  topK: number,
  hooks?: { onProgress?: (progress: OptimizerProgress) => void; shouldAbort?: () => boolean },
) {
  return {
    ...(config.searchMode ? { searchMode: config.searchMode } : {}),
    ...(config.prefilterLimitPerBucket !== undefined ? { prefilterLimitPerBucket: config.prefilterLimitPerBucket } : {}),
    topK,
    ...(hooks?.onProgress ? { onProgress: hooks.onProgress } : {}),
    ...(hooks?.shouldAbort ? { shouldAbort: hooks.shouldAbort } : {}),
  };
}

function sumEvaluationPoints(evalResult: EvaluationResult, recordIds: readonly string[]): number | null {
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

/** Replace actor artifacts/sets on a timeline project clone and synchronize 4pc set buffs. */
export function applyTimelineArtifactReplacements(
  baseProject: Project,
  replacements: ReadonlyMap<string, { artifacts: Build['artifacts']; sets: ArtifactSetDefinition[] }>,
): Project {
  const replacedActors: { actorId: string; origBuild: Build; nextBuild: Build }[] = [];
  const actors = baseProject.candidate.actors.map(entry => {
    const rep = replacements.get(entry.id);
    if (!rep || !entry.build) return entry;
    const { theoreticalSetSlots: _omitted, ...cleanBuild } = entry.build;
    const nextBuild: Build = { ...cleanBuild, artifacts: rep.artifacts, sets: rep.sets };
    replacedActors.push({ actorId: entry.id, origBuild: entry.build, nextBuild });
    return { ...entry, build: nextBuild };
  });
  const draftProject: Project = { ...baseProject, candidate: { ...baseProject.candidate, actors } };
  const syncedBuffs = syncReplacedActorSetBuffs(baseProject, draftProject, replacedActors);
  return syncedBuffs !== undefined ? { ...draftProject, buffs: syncedBuffs } : draftProject;
}

/** Narrow candidate sets to those reachable under the active set constraints and filtered inventory. */
export function collectEngineCandidateSets(
  setMap: ReadonlyMap<string, ArtifactSetDefinition>,
  project: Project,
  filteredPieces: readonly FastArtifactPiece[],
  constraints: readonly OptimizerSetConstraint[],
): ArtifactSetDefinition[] {
  const ids = new Set<string>();
  for (const actor of project.candidate.actors) {
    if (!actor.build) continue;
    for (const [id, count] of Object.entries(buildSetCounts(actor.build))) {
      if (id !== 'none' && count >= 2) ids.add(id);
    }
  }
  let needsInventoryActiveSets = false;
  for (const c of constraints) {
    if (c.mode === 'set4' && c.setId && c.setId !== 'none') ids.add(c.setId);
    else if (c.mode === 'set22') {
      for (const [a, b] of c.pairs) {
        if (a && a !== 'none') ids.add(a);
        if (b && b !== 'none') ids.add(b);
      }
    } else if (c.mode === 'set2') {
      if (c.setId && c.setId !== 'none') ids.add(c.setId);
      needsInventoryActiveSets = true;
    } else if (c.mode === 'any') {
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
      for (let bit = 1; bit <= 16; bit <<= 1) if ((mask & bit) !== 0) slots++;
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

/** Filter pure artifact entries against level/rarity/main-stat/ID criteria and convert to `FastArtifactPiece`. */
export function filterArtifactPool(
  entries: readonly ArtifactPoolEntry[],
  artifactMain: ArtifactMainTable,
  filter?: ArtifactPoolFilter,
): { id: string; artifact: ArtifactItem; fastPiece: FastArtifactPiece }[] {
  const seenIds = new Set<string>();
  const mainStats = filter?.mainStats;
  const candidates: { id: string; artifact: ArtifactItem; fastPiece: FastArtifactPiece }[] = [];
  for (const entry of entries) {
    if (seenIds.has(entry.id)) continue;
    const real = entry.artifact;
    if (filter?.minLevel !== undefined && real.level < filter.minLevel) continue;
    if (filter?.fiveStarOnly && real.rarity < 5) continue;
    if (filter?.excludeIds?.has(entry.id)) continue;
    if (filter?.includeIds && !filter.includeIds.has(entry.id)) continue;
    if (mainStats) {
      const allowed = real.slot === 'sands' ? mainStats.sands : real.slot === 'goblet' ? mainStats.goblet : real.slot === 'circlet' ? mainStats.circlet : undefined;
      if (allowed?.length && !allowed.includes(real.mainStat)) continue;
    }
    const fastPiece = toFastArtifactPiece(real, artifactMain, entry.id);
    if (!fastPiece) continue;
    seenIds.add(entry.id);
    candidates.push({ id: entry.id, artifact: real, fastPiece });
  }
  return candidates;
}

function buildTimelineCandidate(
  expectedProject: Project,
  recordIds: readonly string[],
  baselineDamage: number | null,
  baselineSingleReal: DamageResult | undefined,
  replacements: ReadonlyMap<string, { artifacts: Build['artifacts']; sets: ArtifactSetDefinition[] }>,
  actorSlices: OptimizationWorkflowActorSlice[],
  scoreFallback: number,
  key: string,
): OptimizationWorkflowCandidate {
  const candidateEval = evaluateNativeTimeline(applyTimelineArtifactReplacements(expectedProject, replacements));
  const expectedDamage = sumEvaluationPoints(candidateEval, recordIds) ?? scoreFallback;
  const { delta, deltaPercent } = computeCandidateDeltas(expectedDamage, baselineDamage);
  const singleId = recordIds.length === 1 ? recordIds[0] : undefined;
  const candidateSingleReal = singleId ? candidateEval.points.find(p => p.id === singleId)?.real : undefined;
  const primary = actorSlices[0];
  return {
    rank: 0,
    key,
    pieceIds: primary.pieceIds,
    fastPieces: primary.fastPieces,
    setCounts: primary.setCounts,
    expectedDamage,
    baselineDamage,
    delta,
    deltaPercent,
    panel: primary.panel,
    multiplierDiff: singleId ? computeMultiplierDiff(baselineSingleReal, candidateSingleReal) : null,
    actors: actorSlices,
  };
}

function runTimelineOptimizationWorkflow(
  request: ArtifactOptimizationWorkflowRequest,
  hooks?: { onProgress?: (progress: OptimizerProgress) => void; shouldAbort?: () => boolean },
): ArtifactOptimizationWorkflowResult {
  const { target, config } = request;
  const recordIds = [...new Set(target.recordIds)];
  const isTeam = Boolean(config.teamActors?.length);
  const mode = isTeam ? 'team' : 'single';
  if (!recordIds.length) return buildEmptyWorkflowResult('unsupported', 'MISSING_RECORDS', { mode, recordCount: 0 });
  if (hooks?.shouldAbort?.()) return buildEmptyWorkflowResult('aborted', 'ABORTED', { mode, recordCount: recordIds.length });

  const builtActors = target.project.candidate.actors.filter(entry => Boolean(entry.build));
  const firstBuilt = builtActors[0];
  if (!firstBuilt?.build) return buildEmptyWorkflowResult('unsupported', 'MISSING_TIMELINE_BUILD', { mode, recordCount: recordIds.length });

  const parsedProject = projectSchema.safeParse(target.project);
  const expectedProject = forceExpectedCritProject(parsedProject.success ? parsedProject.data : target.project, recordIds);
  const baselineEval = parsedProject.success ? evaluateNativeTimeline(expectedProject) : null;
  const baselineDamage = baselineEval ? sumEvaluationPoints(baselineEval, recordIds) : null;
  const baselineSingleReal = baselineEval && recordIds.length === 1
    ? baselineEval.points.find(p => p.id === recordIds[0])?.real
    : undefined;
  const filtered = filterArtifactPool(request.inventory, firstBuilt.build.artifactMain, config.filter);
  const filteredFastPieces = filtered.map(entry => entry.fastPiece);
  const artifactById = new Map(filtered.map(entry => [entry.id, entry.artifact]));
  const setMap = buildArtifactSetMap(builtActors, request.candidateSets);
  const topK = resolveTopK(config.topK, isTeam ? 5 : MAX_TOP_K);

  if (isTeam) {
    const teamSpecs: readonly OptimizationActorSpec[] = config.teamActors?.length
      ? config.teamActors
      : builtActors.map(a => ({ actorId: a.id }));
    const teamSetPreset = config.teamSetPreset ?? 'fixed-existing-sets';
    const constraints = teamSpecs.map(spec => {
      if (spec.setConstraint) return spec.setConstraint;
      if (teamSetPreset !== 'fixed-existing-sets') return { mode: 'any' } as OptimizerSetConstraint;
      const b = expectedProject.candidate.actors.find(e => e.id === spec.actorId)?.build;
      return b ? inferFixedSetConstraint(b) : ({ mode: 'any' } as OptimizerSetConstraint);
    });
    const teamResult = optimizeTeamArtifacts({
      project: expectedProject,
      actors: teamSpecs,
      recordIds,
      candidateSets: collectEngineCandidateSets(setMap, expectedProject, filteredFastPieces, constraints),
      inventory: filteredFastPieces,
      setPreset: teamSetPreset,
      forceCritMode: 'expected',
      panelConstraintMode: 'static',
      ...pickSearchConfig(config, topK, hooks),
    });
    const stats: ArtifactOptimizeResult['stats'] = {
      evaluated: teamResult.stats.evaluated,
      pruned: teamResult.stats.pruned,
      elapsedMs: teamResult.stats.elapsedMs,
      usPerEval: teamResult.stats.usPerEval,
      patternCount: teamResult.stats.rounds,
    };
    const meta = {
      baselineDamage,
      stats,
      candidatePieceCount: filtered.length,
      hasNonMonotonicWarning: teamResult.hasNonMonotonicWarning,
      mode: 'team' as const,
      recordCount: recordIds.length,
      resolvedConstraints: teamResult.resolvedConstraints,
      ...(teamResult.message !== undefined ? { message: teamResult.message } : {}),
    };
    if (teamResult.status !== 'completed') return { status: teamResult.status, candidates: [], ...meta };

    const candidates: OptimizationWorkflowCandidate[] = [];
    for (const candidate of teamResult.candidates.slice(0, topK)) {
      const actorSlices: OptimizationWorkflowActorSlice[] = [];
      const replacements = new Map<string, { artifacts: Build['artifacts']; sets: ArtifactSetDefinition[] }>();
      let valid = true;
      for (const loadout of candidate.actors) {
        const resolved = resolveCandidatePieces(loadout.pieces, artifactById, setMap);
        if (!resolved) {
          valid = false;
          break;
        }
        replacements.set(loadout.actorId, { artifacts: resolved.calculationArtifacts, sets: resolved.candidateSets });
        actorSlices.push({
          actorId: loadout.actorId,
          actorName: actorDisplayName(expectedProject, loadout.actorId),
          pieceIds: resolved.pieceIds,
          fastPieces: loadout.pieces,
          setCounts: { ...loadout.setCounts },
          panel: { ...loadout.panel },
        });
      }
      if (!valid || !actorSlices.length) continue;
      const key = actorSlices.map(s => `${s.actorId}:${s.fastPieces.map(p => p.id).join(',')}`).join('|');
      candidates.push(buildTimelineCandidate(expectedProject, recordIds, baselineDamage, baselineSingleReal, replacements, actorSlices, candidate.score, key));
    }
    sortAndRankCandidates(candidates);
    return { status: candidates.length > 0 ? 'completed' : 'infeasible', candidates, ...meta };
  }

  const actorId = request.actorId ?? target.actorId ?? firstBuilt.id;
  if (!expectedProject.candidate.actors.find(entry => entry.id === actorId)?.build) {
    return buildEmptyWorkflowResult('unsupported', 'MISSING_ACTOR_BUILD', {
      mode: 'single',
      recordCount: recordIds.length,
      baselineDamage,
      candidatePieceCount: filtered.length,
    });
  }
  const opt = optimizeArtifacts({
    project: expectedProject,
    actorId,
    recordIds,
    candidateSets: collectEngineCandidateSets(setMap, expectedProject, filteredFastPieces, [config.setConstraint]),
    inventory: filteredFastPieces,
    setConstraint: config.setConstraint,
    forceCritMode: 'expected',
    panelConstraintMode: 'static',
    ...(config.statConstraints ? { statConstraints: config.statConstraints } : {}),
    ...pickSearchConfig(config, topK, hooks),
  });
  const meta = {
    baselineDamage,
    stats: opt.stats,
    candidatePieceCount: filtered.length,
    hasNonMonotonicWarning: opt.hasNonMonotonicWarning,
    mode: 'single' as const,
    recordCount: recordIds.length,
    ...(opt.message !== undefined ? { message: opt.message } : {}),
  };
  if (opt.status !== 'completed') return { status: opt.status, candidates: [], ...meta };

  const candidates: OptimizationWorkflowCandidate[] = [];
  for (const candidate of opt.candidates.slice(0, topK)) {
    const resolved = resolveCandidatePieces(candidate.pieces, artifactById, setMap);
    if (!resolved) continue;
    const replacements = new Map([[actorId, { artifacts: resolved.calculationArtifacts, sets: resolved.candidateSets }]]);
    const slice: OptimizationWorkflowActorSlice = {
      actorId,
      actorName: actorDisplayName(expectedProject, actorId),
      pieceIds: resolved.pieceIds,
      fastPieces: candidate.pieces,
      setCounts: { ...candidate.setCounts },
      panel: { ...candidate.panel },
    };
    const key = candidate.pieces.map(p => p.id).join('|');
    candidates.push(buildTimelineCandidate(expectedProject, recordIds, baselineDamage, baselineSingleReal, replacements, [slice], candidate.score, key));
  }
  sortAndRankCandidates(candidates);
  return { status: candidates.length > 0 ? 'completed' : 'infeasible', candidates, ...meta };
}

/**
 * Pure engine orchestration for expected-damage artifact optimization (calculator single-hit,
 * timeline single-actor, and timeline team joint), including Top-K canonical re-evaluation.
 */
export function runArtifactOptimizationWorkflow(
  request: ArtifactOptimizationWorkflowRequest,
  hooks?: { onProgress?: (progress: OptimizerProgress) => void; shouldAbort?: () => boolean },
): ArtifactOptimizationWorkflowResult {
  if (request.target.source === 'timeline') return runTimelineOptimizationWorkflow(request, hooks);
  const recordId = request.target.recordIds[0];
  if (!recordId) return buildEmptyWorkflowResult('unsupported', 'MISSING_RECORDS');

  const actorId = request.actorId ?? request.target.actorId;
  const origActor = request.target.project.candidate.actors.find(entry => entry.id === actorId);
  const origBuild = origActor?.build;
  if (!origActor || !origBuild || !actorId) return buildEmptyWorkflowResult('unsupported', 'MISSING_ACTOR_BUILD');
  if (hooks?.shouldAbort?.()) return buildEmptyWorkflowResult('aborted', 'ABORTED');

  const baselineProject = calculatorCritProject(prepareCalculatorEvaluationProject(request.target.project, actorId, recordId), recordId, 'expected');
  const baselineHit = evaluateSingleHit({ project: baselineProject, actorId, recordId });
  const baselineReal = baselineHit.real;
  const baselineDamage = baselineHit.value != null && Number.isFinite(baselineHit.value) ? baselineHit.value : null;

  const filtered = filterArtifactPool(request.inventory, origBuild.artifactMain, request.config.filter);
  const setMap = buildArtifactSetMap([origActor], request.candidateSets);
  const filteredFastPieces = filtered.map(entry => entry.fastPiece);
  const topK = resolveTopK(request.config.topK, MAX_TOP_K);
  const opt = optimizeArtifacts({
    project: baselineProject,
    actorId,
    recordId,
    candidateSets: collectEngineCandidateSets(setMap, baselineProject, filteredFastPieces, [request.config.setConstraint]),
    inventory: filteredFastPieces,
    setConstraint: request.config.setConstraint,
    ...(request.config.statConstraints ? { statConstraints: request.config.statConstraints } : {}),
    ...pickSearchConfig(request.config, topK, hooks),
  });
  const meta = {
    baselineDamage,
    stats: opt.stats,
    candidatePieceCount: filtered.length,
    hasNonMonotonicWarning: opt.hasNonMonotonicWarning,
    mode: 'single' as const,
    recordCount: 1,
    ...(opt.message !== undefined ? { message: opt.message } : {}),
  };
  if (opt.status !== 'completed') return { status: opt.status, candidates: [], ...meta };

  const artifactById = new Map(filtered.map(entry => [entry.id, entry.artifact]));
  const candidates: OptimizationWorkflowCandidate[] = [];
  for (const candidate of opt.candidates.slice(0, topK)) {
    const resolved = resolveCandidatePieces(candidate.pieces, artifactById, setMap);
    if (!resolved) continue;
    const actors = baselineProject.candidate.actors.map(entry => {
      if (entry.id !== actorId || !entry.build) return entry;
      const { theoreticalSetSlots: _omitted, ...cleanBuild } = entry.build;
      return { ...entry, build: { ...cleanBuild, artifacts: resolved.calculationArtifacts, sets: resolved.candidateSets } };
    });
    const prepared = prepareCalculatorEvaluationProject({ ...baselineProject, candidate: { ...baselineProject.candidate, actors } }, actorId, recordId);
    const candidateHit = evaluateSingleHit({ project: calculatorCritProject(prepared, recordId, 'expected'), actorId, recordId });
    const expectedDamage = candidateHit.value != null && Number.isFinite(candidateHit.value) ? candidateHit.value : candidate.score;
    const { delta, deltaPercent } = computeCandidateDeltas(expectedDamage, baselineDamage);
    candidates.push({
      rank: 0,
      key: candidate.pieces.map(p => p.id).join('|'),
      pieceIds: resolved.pieceIds,
      fastPieces: candidate.pieces,
      setCounts: { ...candidate.setCounts },
      expectedDamage,
      baselineDamage,
      delta,
      deltaPercent,
      panel: resolveCandidatePanel(candidateHit.real, candidate.panel),
      multiplierDiff: computeMultiplierDiff(baselineReal, candidateHit.real),
    });
  }
  sortAndRankCandidates(candidates);
  return { status: candidates.length > 0 ? 'completed' : 'infeasible', candidates, ...meta };
}

export { optimizeArtifacts } from './bnb-search';
export { inferFixedSetConstraint } from './team-pool';
export { optimizeTeamArtifacts } from './team-search';
export type {
  ArtifactOptimizeRequest,
  ArtifactOptimizeResult,
  OptimizerCandidate,
  OptimizerProgress,
  OptimizerSearchMode,
  OptimizerSetConstraint,
  TeamActorLoadoutCandidate,
  TeamArtifactOptimizeRequest,
  TeamArtifactOptimizeResult,
  TeamOptimizerCandidate,
} from './types';
