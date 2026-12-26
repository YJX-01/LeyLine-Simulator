import {
  buildSetCounts,
  type ArtifactSetDefinition,
  type Build,
  type Project,
  type StatKey,
} from '@leyline/schema';
import type {
  AnalysisCritMode,
  FastActorStatOverride,
  FastArtifactPiece,
  OptimizerStatConstraints,
  PanelConstraintMode,
  TeamComboEvaluator,
} from '../fast-evaluator';
import { countSets } from './bnb-search';
import {
  SLOT_INDEX_MAP,
  type OptimizerCandidate,
  type OptimizerProgress,
  type OptimizerSearchMode,
  type OptimizerSetConstraint,
  type TeamActorLoadoutCandidate,
  type TeamArtifactOptimizeResult,
  type TeamOptimizerCandidate,
} from './types';

/**
 * Derive a fixed 4pc / 2+2pc / 2pc / rainbow set constraint from a build's currently equipped sets.
 * Used as the default preset ("按现有配队固定 2/4 件套效果") in team joint optimization.
 */
export function inferFixedSetConstraint(build: Build): OptimizerSetConstraint {
  const counts = buildSetCounts(build);
  const entries = Object.entries(counts)
    .filter(([setId, count]) => setId !== 'none' && count >= 2)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

  const fourPiece = entries.find(([, count]) => count >= 4);
  if (fourPiece) {
    return { mode: 'set4', setId: fourPiece[0] };
  }
  if (entries.length >= 2) {
    return { mode: 'set22', pairs: [[entries[0][0], entries[1][0]]] };
  }
  if (entries.length === 1) {
    return { mode: 'set2', setId: entries[0][0] };
  }
  return { mode: 'any' };
}

/**
 * Resolve the exact active 2pc/4pc set bonuses triggered by a candidate's equipped pieces,
 * filtered to set IDs with loaded definitions in the evaluator.
 */
function resolveActiveComboCounts(
  setCounts: Readonly<Record<string, number>>,
  availableSetIds: ReadonlySet<string>,
): Record<string, number> {
  const active: Record<string, number> = {};
  for (const [setId, count] of Object.entries(setCounts)) {
    if (setId !== 'none' && availableSetIds.has(setId) && count >= 2) {
      active[setId] = count >= 4 ? 4 : 2;
    }
  }
  return active;
}

function comboCountsKey(counts: Readonly<Record<string, number>>): string {
  return Object.entries(counts)
    .filter(([id, count]) => id !== 'none' && count > 0)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([id, count]) => `${id}:${count}`)
    .join('|');
}

function canonicalPiecesKey(pieces: readonly FastArtifactPiece[]): string {
  const slots: string[] = ['', '', '', '', ''];
  for (let i = 0; i < pieces.length; i++) {
    const idx = SLOT_INDEX_MAP[pieces[i].slot];
    if (idx !== undefined) slots[idx] = pieces[i].id;
  }
  return `${slots[0]}\0${slots[1]}\0${slots[2]}\0${slots[3]}\0${slots[4]}`;
}

function accumulatePiecesVec(
  pieces: readonly FastArtifactPiece[],
  statIndexByKey: ReadonlyMap<StatKey, number>,
  statCount: number,
): Float64Array {
  const vec = new Float64Array(statCount);
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i];
    const mainIdx = statIndexByKey.get(piece.mainStat);
    if (mainIdx !== undefined && Number.isFinite(piece.mainValue)) {
      vec[mainIdx] += piece.mainValue;
    }
    for (let j = 0; j < piece.substats.length; j++) {
      const sub = piece.substats[j];
      const subIdx = statIndexByKey.get(sub.stat);
      if (subIdx !== undefined && Number.isFinite(sub.value)) {
        vec[subIdx] += sub.value;
      }
    }
  }
  return vec;
}

export function hasPieceCollision(pieces: readonly FastArtifactPiece[], usedIds: ReadonlySet<string>): boolean {
  for (let i = 0; i < pieces.length; i++) {
    if (usedIds.has(pieces[i].id)) return true;
  }
  return false;
}

type CandidateProtectionLevel = 0 | 1 | 2;

export interface PooledActorCandidate {
  key: string;
  pieces: readonly FastArtifactPiece[];
  pieceIds: readonly string[];
  setCounts: Record<string, number>;
  comboCounts: Record<string, number>;
  comboKey: string;
  vec: Float64Array;
  phase1Score: number;
  protectionLevel: CandidateProtectionLevel;
}

export function selectBoundedPoolItems(
  items: readonly PooledActorCandidate[],
  maxPoolPerCombo: number,
): PooledActorCandidate[] {
  const byScoreDesc = (a: PooledActorCandidate, b: PooledActorCandidate) =>
    b.phase1Score - a.phase1Score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

  if (items.length <= maxPoolPerCombo) {
    return items.slice().sort(byScoreDesc);
  }

  const fallbackItems: PooledActorCandidate[] = [];
  const yieldItems: PooledActorCandidate[] = [];
  const regularItems: PooledActorCandidate[] = [];
  for (let i = 0; i < items.length; i++) {
    const level = items[i].protectionLevel;
    if (level === 2) fallbackItems.push(items[i]);
    else if (level === 1) yieldItems.push(items[i]);
    else regularItems.push(items[i]);
  }
  fallbackItems.sort(byScoreDesc);
  yieldItems.sort(byScoreDesc);
  regularItems.sort(byScoreDesc);

  const maxProtectedShare = Math.max(1, Math.floor(maxPoolPerCombo * 0.75));
  const reservedRegular = Math.min(regularItems.length, Math.max(0, maxPoolPerCombo - maxProtectedShare));
  const protectedQuota = Math.max(0, maxPoolPerCombo - reservedRegular);
  const keptFallback = fallbackItems.slice(0, maxPoolPerCombo);
  const yieldQuota = Math.max(0, protectedQuota - keptFallback.length);
  const keptProtected = yieldQuota > 0
    ? [...keptFallback, ...yieldItems.slice(0, yieldQuota)]
    : keptFallback;
  const regularQuota = Math.max(0, maxPoolPerCombo - keptProtected.length);
  const kept = regularQuota > 0
    ? [...keptProtected, ...regularItems.slice(0, regularQuota)]
    : keptProtected;
  return kept.sort(byScoreDesc);
}

export function computePoolSuperVector(candidates: readonly PooledActorCandidate[], statCount: number): Float64Array {
  const superVec = new Float64Array(statCount);
  if (!candidates.length) return superVec;
  for (let c = 0; c < candidates.length; c++) {
    const vec = candidates[c].vec;
    for (let s = 0; s < statCount; s++) {
      if (vec[s] > superVec[s]) superVec[s] = vec[s];
    }
  }
  return superVec;
}

interface TeamHeapEntry {
  key: string;
  score: number;
  chosen: readonly PooledActorCandidate[];
  evaluator: TeamComboEvaluator;
}

export class TeamTopKMinHeap {
  private readonly capacity: number;
  private readonly items: TeamHeapEntry[] = [];
  private readonly keySet = new Set<string>();
  public bestScore = -Infinity;

  constructor(capacity: number) {
    this.capacity = capacity;
  }

  get size(): number {
    return this.items.length;
  }

  get minScore(): number {
    return this.items.length > 0 ? this.items[0].score : -Infinity;
  }

  tryPush(
    key: string,
    score: number,
    chosen: readonly PooledActorCandidate[],
    evaluator: TeamComboEvaluator,
  ): boolean {
    if (!Number.isFinite(score) || this.keySet.has(key)) return false;

    if (this.items.length < this.capacity) {
      this.items.push({ key, score, chosen: chosen.slice(), evaluator });
      this.keySet.add(key);
      this.siftUp(this.items.length - 1);
      if (score > this.bestScore) this.bestScore = score;
      return true;
    }

    if (score <= this.items[0].score) return false;
    this.keySet.delete(this.items[0].key);
    this.keySet.add(key);
    this.items[0] = { key, score, chosen: chosen.slice(), evaluator };
    this.siftDown(0);
    if (score > this.bestScore) this.bestScore = score;
    return true;
  }

  toSortedDescending(actorIds: readonly string[]): TeamOptimizerCandidate[] {
    const sorted = this.items.slice().sort((a, b) =>
      b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
    );
    return sorted.map(entry => {
      const panels = entry.evaluator.readTeamPanels(entry.chosen.map(cand => cand.vec));
      return {
        score: entry.score,
        actors: actorIds.map((actorId, actorIdx): TeamActorLoadoutCandidate => {
          const cand = entry.chosen[actorIdx];
          return {
            actorId,
            pieces: cand.pieces,
            setCounts: cand.setCounts,
            panel: panels[actorIdx],
          };
        }),
      };
    });
  }

  private siftUp(index: number): void {
    let idx = index;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (this.items[idx].score >= this.items[parent].score) break;
      const tmp = this.items[idx];
      this.items[idx] = this.items[parent];
      this.items[parent] = tmp;
      idx = parent;
    }
  }

  private siftDown(index: number): void {
    let idx = index;
    const len = this.items.length;
    while (true) {
      const left = idx * 2 + 1;
      const right = left + 1;
      let smallest = idx;
      if (left < len && this.items[left].score < this.items[smallest].score) smallest = left;
      if (right < len && this.items[right].score < this.items[smallest].score) smallest = right;
      if (smallest === idx) break;
      const tmp = this.items[idx];
      this.items[idx] = this.items[smallest];
      this.items[smallest] = tmp;
      idx = smallest;
    }
  }
}

export interface TeamActorSpec {
  actorId: string;
  build: Build;
  setConstraint: OptimizerSetConstraint;
  statConstraints?: OptimizerStatConstraints;
}

interface TeamSearchDataset {
  baseProject: Project;
  recordIds: readonly string[];
  candidateSets: readonly ArtifactSetDefinition[];
  inventory: readonly FastArtifactPiece[];
  specs: readonly TeamActorSpec[];
}

interface TeamSearchExecutionOptions {
  forceCritMode: AnalysisCritMode;
  panelConstraintMode: PanelConstraintMode;
  searchMode?: OptimizerSearchMode;
  prefilterLimitPerBucket?: number;
  topK: number;
  perActorPoolSize: number;
}

interface TeamSearchCallbacks {
  hasProgressListener: boolean;
  emitProgress(progress: OptimizerProgress): void;
  shouldAbort?: () => boolean;
}

export interface TeamSearchCounters {
  evaluated: number;
  pruned: number;
  roundsCompleted: number;
  aborted: boolean;
}

interface TeamPoolState {
  pools: Map<string, PooledActorCandidate>[];
  statIndexByKey: ReadonlyMap<StatKey, number>;
  statCount: number;
  availableSetIds: ReadonlySet<string>;
  counters: TeamSearchCounters;
}

export interface TeamPoolPassContext {
  dataset: TeamSearchDataset;
  options: TeamSearchExecutionOptions;
  callbacks: TeamSearchCallbacks;
  state: TeamPoolState;
  maxRounds: number;
}

export interface SingleActorPassParams {
  actorIdx: number;
  inventory: readonly FastArtifactPiece[];
  actorTopK: number;
  overrides: Record<string, FastActorStatOverride> | undefined;
  timing: { stepStartRatio: number; stepSpanRatio: number; phaseLabel: string };
  protectionLevel?: CandidateProtectionLevel;
}

export interface SingleActorPassResult {
  status: TeamArtifactOptimizeResult['status'];
  candidates: PooledActorCandidate[];
  message?: string;
}

export function hasAllFiveSlots(pieces: readonly FastArtifactPiece[]): boolean {
  let mask = 0;
  for (let i = 0; i < pieces.length; i++) {
    const slotIdx = SLOT_INDEX_MAP[pieces[i].slot];
    if (slotIdx !== undefined) mask |= 1 << slotIdx;
  }
  return mask === 0b11111;
}

export function mergePoolCandidates(
  pool: Map<string, PooledActorCandidate>,
  candidates: readonly OptimizerCandidate[],
  availableSetIds: ReadonlySet<string>,
  statIndexByKey: ReadonlyMap<StatKey, number>,
  statCount: number,
  protectionLevel: CandidateProtectionLevel = 0,
): PooledActorCandidate[] {
  const merged: PooledActorCandidate[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    const key = canonicalPiecesKey(cand.pieces);
    const existing = pool.get(key);
    if (existing) {
      if (cand.score > existing.phase1Score) existing.phase1Score = cand.score;
      if (protectionLevel > existing.protectionLevel) existing.protectionLevel = protectionLevel;
      merged.push(existing);
      continue;
    }
    const setCounts = countSets(cand.pieces);
    const comboCounts = resolveActiveComboCounts(setCounts, availableSetIds);
    const entry: PooledActorCandidate = {
      key,
      pieces: cand.pieces.slice(),
      pieceIds: cand.pieces.map(piece => piece.id),
      setCounts,
      comboCounts,
      comboKey: comboCountsKey(comboCounts),
      vec: accumulatePiecesVec(cand.pieces, statIndexByKey, statCount),
      phase1Score: cand.score,
      protectionLevel,
    };
    pool.set(key, entry);
    merged.push(entry);
  }
  return merged;
}

export function buildActorOverridesFrom(
  specs: readonly TeamActorSpec[],
  preferred: readonly (PooledActorCandidate | null)[],
  fallback: readonly (PooledActorCandidate | null)[],
  excludeIdx: number,
): Record<string, FastActorStatOverride> | undefined {
  const overrides: Record<string, FastActorStatOverride> = {};
  let count = 0;
  for (let j = 0; j < specs.length; j++) {
    if (j === excludeIdx) continue;
    const picked = preferred[j] ?? fallback[j];
    if (!picked) continue;
    overrides[specs[j].actorId] = {
      setCounts: picked.comboCounts,
      statTotals: picked.vec,
    };
    count++;
  }
  return count > 0 ? overrides : undefined;
}
