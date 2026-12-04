import {
  type ArtifactSetDefinition,
  type Build,
  type Project,
  type StatKey,
} from '@leyline/schema';
import { STANDARD_FIVE_STAR_ROLL_STEPS, type MarginalStatKey } from './damage-analysis';
import {
  createFastArtifactEvaluator,
  type FastArtifactPiece,
  type FastEvaluatorHandle,
  type OptimizerStatConstraints,
  type SetComboEvaluator,
} from './fast-evaluator';

type ArtifactSlot = Build['artifacts'][number]['slot'];
type PanelStats = ReturnType<SetComboEvaluator['readPanel']>;
type PanelKey = keyof PanelStats;

export type OptimizerSetConstraint =
  | { mode: 'set4'; setId: string }
  | { mode: 'set22'; pairs: readonly (readonly [string, string])[] };

export type OptimizerSearchMode = 'exact-bnb' | 'heuristic-prefilter';

export interface OptimizerProgress {
  evaluated: number;
  pruned: number;
  estimatedTotal: number;
  ratio: number;
  bestScore: number;
  phase: string;
}

export interface OptimizerCandidate {
  pieces: readonly FastArtifactPiece[];
  score: number;
  setCounts: Record<string, number>;
  panel: PanelStats;
}

export interface ArtifactOptimizeRequest {
  project: Project;
  actorId: string;
  recordId: string;
  candidateSets: readonly ArtifactSetDefinition[];
  inventory: readonly FastArtifactPiece[];
  setConstraint: OptimizerSetConstraint;
  statConstraints?: OptimizerStatConstraints;
  searchMode?: OptimizerSearchMode;
  prefilterLimitPerBucket?: number;
  topK?: number;
  onProgress?: (progress: OptimizerProgress) => void;
  shouldAbort?: () => boolean;
}

export interface ArtifactOptimizeResult {
  status: 'completed' | 'aborted' | 'infeasible' | 'unsupported';
  candidates: OptimizerCandidate[];
  stats: {
    evaluated: number;
    pruned: number;
    elapsedMs: number;
    usPerEval: number;
    patternCount: number;
  };
  hasNonMonotonicWarning: boolean;
  message?: string;
}

const SLOT_INDEX_MAP: Readonly<Record<ArtifactSlot, number>> = {
  flower: 0,
  plume: 1,
  sands: 2,
  goblet: 3,
  circlet: 4,
};

const PROGRESS_INTERVAL_MASK = 2047;
const DEFAULT_PREFILTER_LIMIT = 10;
const DEFAULT_TOP_K = 10;
const BOUND_TOLERANCE = 1e-12;
const WARM_START_COOLDOWN_DEPTH = 6;
const LEAF_CHUNK_SIZE = 8;
const LEAF_CHUNKING_THRESHOLD = 10;

const PANEL_CONSTRAINT_MAPPING: readonly { panelKey: PanelKey; constraintKey: keyof OptimizerStatConstraints }[] = [
  { panelKey: 'hp', constraintKey: 'minHp' },
  { panelKey: 'attack', constraintKey: 'minAttack' },
  { panelKey: 'defense', constraintKey: 'minDefense' },
  { panelKey: 'elementalMastery', constraintKey: 'minElementalMastery' },
  { panelKey: 'energyRecharge', constraintKey: 'minEnergyRecharge' },
  { panelKey: 'critRate', constraintKey: 'minCritRate' },
  { panelKey: 'critDamage', constraintKey: 'minCritDamage' },
];

const MARGINAL_STAT_SET = new Set<string>(Object.keys(STANDARD_FIVE_STAR_ROLL_STEPS.average));

const PROBE_STAT_DELTAS: Readonly<Record<StatKey, number>> = {
  hp: STANDARD_FIVE_STAR_ROLL_STEPS.average.hp * 10,
  hpPercent: STANDARD_FIVE_STAR_ROLL_STEPS.average.hpPercent * 10,
  attack: STANDARD_FIVE_STAR_ROLL_STEPS.average.attack * 10,
  attackPercent: STANDARD_FIVE_STAR_ROLL_STEPS.average.attackPercent * 10,
  defense: STANDARD_FIVE_STAR_ROLL_STEPS.average.defense * 10,
  defensePercent: STANDARD_FIVE_STAR_ROLL_STEPS.average.defensePercent * 10,
  critRate: STANDARD_FIVE_STAR_ROLL_STEPS.average.critRate * 10,
  critDamage: STANDARD_FIVE_STAR_ROLL_STEPS.average.critDamage * 10,
  energyRecharge: STANDARD_FIVE_STAR_ROLL_STEPS.average.energyRecharge * 10,
  elementalMastery: STANDARD_FIVE_STAR_ROLL_STEPS.average.elementalMastery * 10,
  physicalBonus: 0.583,
  anemoBonus: 0.466,
  geoBonus: 0.466,
  electroBonus: 0.466,
  hydroBonus: 0.466,
  pyroBonus: 0.466,
  cryoBonus: 0.466,
  dendroBonus: 0.466,
  healingBonus: 0.359,
};

interface PreparedPiece {
  piece: FastArtifactPiece;
  slotIndex: number;
  vec: Float64Array;
}

interface RankedPiece {
  item: PreparedPiece;
  heuristic: number;
}

interface LeafChunk {
  pieces: PreparedPiece[];
  superVec: Float64Array;
}

interface MainStatGroup {
  mainStat: StatKey;
  pieces: PreparedPiece[];
  superVec: Float64Array;
  bestHeuristic: number;
  chunks?: LeafChunk[];
}

interface SlotBucket {
  slotIndex: number;
  pieces: PreparedPiece[];
  superVec: Float64Array;
  groups: MainStatGroup[];
  groupByMainStat: Map<StatKey, MainStatGroup>;
}

interface PhysicalCombo {
  key: string;
  evaluator: SetComboEvaluator;
  weights: Float64Array;
  panelSensitivities: Partial<Record<PanelKey, Float64Array>>;
  unmetConstraints: { panelKey: PanelKey; deficit: number }[];
}

interface SearchPattern {
  combo: PhysicalCombo;
  buckets: [SlotBucket, SlotBucket, SlotBucket, SlotBucket, SlotBucket];
  upperBound: number;
  totalLeaves: number;
}

interface TightSubPattern {
  combo: PhysicalCombo;
  groups: [MainStatGroup, MainStatGroup, MainStatGroup, MainStatGroup, MainStatGroup];
  upperBound: number;
  totalLeaves: number;
}

interface HeapEntry {
  key: string;
  pieces: readonly FastArtifactPiece[];
  score: number;
  setCounts: Record<string, number>;
  evaluator: SetComboEvaluator;
  statTotals: Float64Array;
}

class TopKMinHeap {
  private readonly capacity: number;
  private readonly items: HeapEntry[] = [];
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

  has(key: string): boolean {
    return this.keySet.has(key);
  }

  tryPush(
    key: string,
    pieces: readonly FastArtifactPiece[],
    score: number,
    evaluator: SetComboEvaluator,
    statTotals: Float64Array,
  ): boolean {
    if (!Number.isFinite(score) || this.keySet.has(key)) return false;

    if (this.items.length < this.capacity) {
      const entry: HeapEntry = {
        key,
        pieces: pieces.slice(),
        score,
        setCounts: countSets(pieces),
        evaluator,
        statTotals: new Float64Array(statTotals),
      };
      this.items.push(entry);
      this.keySet.add(key);
      this.siftUp(this.items.length - 1);
      if (score > this.bestScore) this.bestScore = score;
      return true;
    }

    if (score <= this.items[0].score) return false;

    this.keySet.delete(this.items[0].key);
    this.keySet.add(key);
    this.items[0] = {
      key,
      pieces: pieces.slice(),
      score,
      setCounts: countSets(pieces),
      evaluator,
      statTotals: new Float64Array(statTotals),
    };
    this.siftDown(0);
    if (score > this.bestScore) this.bestScore = score;
    return true;
  }

  toSortedDescending(): OptimizerCandidate[] {
    const sorted = this.items.slice().sort((a, b) =>
      b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
    );
    return sorted.map(entry => ({
      pieces: entry.pieces,
      score: entry.score,
      setCounts: entry.setCounts,
      panel: entry.evaluator.readPanel(entry.statTotals),
    }));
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

function countSets(pieces: readonly FastArtifactPiece[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (let i = 0; i < pieces.length; i++) {
    const setId = pieces[i].setId;
    counts[setId] = (counts[setId] ?? 0) + 1;
  }
  return counts;
}

function makeComboKey(pieces: readonly FastArtifactPiece[]): string {
  return `${pieces[0].id}\0${pieces[1].id}\0${pieces[2].id}\0${pieces[3].id}\0${pieces[4].id}`;
}

function relaxConstraintsForBound(
  constraints: OptimizerStatConstraints | undefined,
): OptimizerStatConstraints | undefined {
  if (!constraints) return undefined;
  const relax = (val: number | undefined): number | undefined =>
    val === undefined ? undefined : val - Math.max(BOUND_TOLERANCE, Math.abs(val) * BOUND_TOLERANCE);
  return {
    minHp: relax(constraints.minHp),
    minAttack: relax(constraints.minAttack),
    minDefense: relax(constraints.minDefense),
    minElementalMastery: relax(constraints.minElementalMastery),
    minEnergyRecharge: relax(constraints.minEnergyRecharge),
    minCritRate: relax(constraints.minCritRate),
    minCritDamage: relax(constraints.minCritDamage),
  };
}

function hasAnyConstraint(constraints: OptimizerStatConstraints | undefined): boolean {
  if (!constraints) return false;
  return (
    constraints.minHp !== undefined
    || constraints.minAttack !== undefined
    || constraints.minDefense !== undefined
    || constraints.minElementalMastery !== undefined
    || constraints.minEnergyRecharge !== undefined
    || constraints.minCritRate !== undefined
    || constraints.minCritDamage !== undefined
  );
}

function buildPreparedPieces(
  inventory: readonly FastArtifactPiece[],
  statKeys: readonly StatKey[],
): PreparedPiece[][] {
  const statCount = statKeys.length;
  const statIndexMap = new Map<StatKey, number>(statKeys.map((key, idx) => [key, idx]));
  const bySlot: PreparedPiece[][] = [[], [], [], [], []];
  const seenIds = new Set<string>();

  for (let i = 0; i < inventory.length; i++) {
    const piece = inventory[i];
    if (seenIds.has(piece.id)) continue;
    seenIds.add(piece.id);
    const slotIndex = SLOT_INDEX_MAP[piece.slot];
    if (slotIndex === undefined) continue;
    const vec = new Float64Array(statCount);
    const mainIdx = statIndexMap.get(piece.mainStat);
    if (mainIdx !== undefined && Number.isFinite(piece.mainValue)) {
      vec[mainIdx] += piece.mainValue;
    }
    for (let j = 0; j < piece.substats.length; j++) {
      const sub = piece.substats[j];
      const subIdx = statIndexMap.get(sub.stat);
      if (subIdx !== undefined && Number.isFinite(sub.value)) {
        vec[subIdx] += sub.value;
      }
    }
    bySlot[slotIndex].push({ piece, slotIndex, vec });
  }

  return bySlot;
}

function computePhysicalCombo(
  handle: FastEvaluatorHandle,
  comboCounts: Readonly<Record<string, number>>,
  comboKey: string,
  statConstraints: OptimizerStatConstraints | undefined,
): PhysicalCombo | null {
  const evaluator = handle.prepareSetCombo(comboCounts);
  if (!evaluator) return null;

  const statCount = handle.statKeys.length;
  const zeroVec = new Float64Array(statCount);
  const baseEval = evaluator.evaluateStats(zeroVec);
  const baseScore = baseEval.pass ? baseEval.score : 0;
  const basePanel = evaluator.readPanel(zeroVec);

  const weights = new Float64Array(statCount);
  const probeVec = new Float64Array(statCount);
  const panelSensitivities: Partial<Record<PanelKey, Float64Array>> = {};
  const unmetConstraints: { panelKey: PanelKey; deficit: number }[] = [];

  if (statConstraints) {
    for (const { panelKey, constraintKey } of PANEL_CONSTRAINT_MAPPING) {
      const minVal = statConstraints[constraintKey];
      if (minVal !== undefined) {
        panelSensitivities[panelKey] = new Float64Array(statCount);
        const baseVal = basePanel[panelKey];
        if (Number.isFinite(baseVal) && baseVal < minVal) {
          unmetConstraints.push({ panelKey, deficit: minVal - baseVal });
        }
      }
    }
  }

  let maxTenRollGain = 0;
  const rawGains = new Float64Array(statCount);

  for (let s = 0; s < statCount; s++) {
    const stat = handle.statKeys[s];
    const delta = MARGINAL_STAT_SET.has(stat)
      ? STANDARD_FIVE_STAR_ROLL_STEPS.average[stat as MarginalStatKey] * 10
      : PROBE_STAT_DELTAS[stat];
    if (!Number.isFinite(delta) || delta <= 0) continue;

    probeVec.fill(0);
    probeVec[s] = delta;
    const probeEval = evaluator.evaluateStats(probeVec);
    const gain = probeEval.pass ? Math.max(0, probeEval.score - baseScore) : 0;
    rawGains[s] = gain;
    if (gain > maxTenRollGain) maxTenRollGain = gain;
    weights[s] = gain / delta;

    if (statConstraints) {
      const probePanel = evaluator.readPanel(probeVec);
      for (const { panelKey } of PANEL_CONSTRAINT_MAPPING) {
        const sens = panelSensitivities[panelKey];
        if (!sens) continue;
        const diff = probePanel[panelKey] - basePanel[panelKey];
        if (Number.isFinite(diff) && diff > 0) {
          sens[s] = diff / delta;
        }
      }
    }
  }

  if (unmetConstraints.length > 0) {
    const refGain = maxTenRollGain > 0 ? maxTenRollGain : 1;
    for (const { panelKey, deficit } of unmetConstraints) {
      const sens = panelSensitivities[panelKey];
      if (!sens) continue;
      const targetPerPiece = Math.max(1e-9, deficit / 5);
      for (let s = 0; s < statCount; s++) {
        if (sens[s] > 0) {
          weights[s] += refGain * 0.5 * (sens[s] / targetPerPiece);
        }
      }
    }
  }

  return {
    key: comboKey,
    evaluator,
    weights,
    panelSensitivities,
    unmetConstraints,
  };
}

function dotProduct(vec: Float64Array, weights: Float64Array): number {
  let sum = 0;
  for (let i = 0; i < vec.length; i++) {
    sum += vec[i] * weights[i];
  }
  return sum;
}

function computeSuperVector(pieces: readonly PreparedPiece[], statCount: number): Float64Array {
  const superVec = new Float64Array(pieces[0].vec);
  for (let i = 1; i < pieces.length; i++) {
    const vec = pieces[i].vec;
    for (let s = 0; s < statCount; s++) {
      if (vec[s] > superVec[s]) superVec[s] = vec[s];
    }
  }
  return superVec;
}

function buildSlotBucket(
  slotIndex: number,
  rawPieces: readonly PreparedPiece[],
  combo: PhysicalCombo,
  statCount: number,
  searchMode: OptimizerSearchMode,
  prefilterLimit: number,
): SlotBucket | null {
  if (rawPieces.length === 0) return null;

  const ranked: RankedPiece[] = new Array(rawPieces.length);
  for (let i = 0; i < rawPieces.length; i++) {
    const item = rawPieces[i];
    ranked[i] = { item, heuristic: dotProduct(item.vec, combo.weights) };
  }
  ranked.sort((a, b) =>
    b.heuristic - a.heuristic || (a.item.piece.id < b.item.piece.id ? -1 : a.item.piece.id > b.item.piece.id ? 1 : 0),
  );

  let selected: RankedPiece[];
  if (searchMode === 'heuristic-prefilter' && ranked.length > prefilterLimit) {
    if (combo.unmetConstraints.length === 0) {
      selected = ranked.slice(0, prefilterLimit);
    } else {
      const pickedIndices = new Set<number>();
      const perConstraint = Math.max(1, Math.floor(prefilterLimit / (combo.unmetConstraints.length + 1)));

      for (const { panelKey } of combo.unmetConstraints) {
        const sens = combo.panelSensitivities[panelKey];
        if (!sens) continue;
        const byConstraint = ranked
          .map((entry, idx) => ({ idx, contrib: dotProduct(entry.item.vec, sens), heuristic: entry.heuristic }))
          .filter(entry => entry.contrib > 0)
          .sort((a, b) => b.contrib - a.contrib || b.heuristic - a.heuristic);

        let added = 0;
        for (let i = 0; i < byConstraint.length && added < perConstraint && pickedIndices.size < prefilterLimit; i++) {
          const idx = byConstraint[i].idx;
          if (!pickedIndices.has(idx)) {
            pickedIndices.add(idx);
            added++;
          }
        }
      }

      for (let i = 0; i < ranked.length && pickedIndices.size < prefilterLimit; i++) {
        pickedIndices.add(i);
      }

      selected = [...pickedIndices]
        .sort((a, b) => a - b)
        .map(idx => ranked[idx]);
    }
  } else {
    selected = ranked;
  }

  const pieces = selected.map(entry => entry.item);
  const superVec = computeSuperVector(pieces, statCount);

  const byMainStat = new Map<StatKey, RankedPiece[]>();
  for (let i = 0; i < selected.length; i++) {
    const entry = selected[i];
    const mainStat = entry.item.piece.mainStat;
    let groupList = byMainStat.get(mainStat);
    if (!groupList) {
      groupList = [];
      byMainStat.set(mainStat, groupList);
    }
    groupList.push(entry);
  }

  const groups: MainStatGroup[] = [];
  const groupByMainStat = new Map<StatKey, MainStatGroup>();
  for (const [mainStat, groupEntries] of byMainStat.entries()) {
    const groupPieces = groupEntries.map(entry => entry.item);
    let chunks: LeafChunk[] | undefined;
    if (groupPieces.length > LEAF_CHUNKING_THRESHOLD) {
      chunks = [];
      for (let start = 0; start < groupPieces.length; start += LEAF_CHUNK_SIZE) {
        const slice = groupPieces.slice(start, start + LEAF_CHUNK_SIZE);
        chunks.push({
          pieces: slice,
          superVec: computeSuperVector(slice, statCount),
        });
      }
    }
    const grp: MainStatGroup = {
      mainStat,
      pieces: groupPieces,
      superVec: computeSuperVector(groupPieces, statCount),
      bestHeuristic: groupEntries[0].heuristic,
      ...(chunks ? { chunks } : {}),
    };
    groups.push(grp);
    groupByMainStat.set(mainStat, grp);
  }
  groups.sort((a, b) =>
    b.bestHeuristic - a.bestHeuristic || (a.mainStat < b.mainStat ? -1 : a.mainStat > b.mainStat ? 1 : 0),
  );

  return {
    slotIndex,
    pieces,
    superVec,
    groups,
    groupByMainStat,
  };
}

function generateSet4Patterns(
  combo: PhysicalCombo,
  bySlot: PreparedPiece[][],
  setId: string,
  statCount: number,
  searchMode: OptimizerSearchMode,
  prefilterLimit: number,
): SearchPattern[] {
  const targetBuckets: (SlotBucket | null)[] = [];
  const offBuckets: (SlotBucket | null)[] = [];
  for (let s = 0; s < 5; s++) {
    const targetPieces = bySlot[s].filter(item => item.piece.setId === setId);
    const offPieces = bySlot[s].filter(item => item.piece.setId !== setId);
    targetBuckets.push(buildSlotBucket(s, targetPieces, combo, statCount, searchMode, prefilterLimit));
    offBuckets.push(buildSlotBucket(s, offPieces, combo, statCount, searchMode, prefilterLimit));
  }

  const patterns: SearchPattern[] = [];

  if (targetBuckets.every(bucket => bucket !== null)) {
    const b = targetBuckets as [SlotBucket, SlotBucket, SlotBucket, SlotBucket, SlotBucket];
    patterns.push({
      combo,
      buckets: b,
      upperBound: Infinity,
      totalLeaves: b[0].pieces.length * b[1].pieces.length * b[2].pieces.length * b[3].pieces.length * b[4].pieces.length,
    });
  }

  for (let offSlot = 0; offSlot < 5; offSlot++) {
    const tuple: (SlotBucket | null)[] = new Array(5);
    let valid = true;
    for (let s = 0; s < 5; s++) {
      tuple[s] = s === offSlot ? offBuckets[s] : targetBuckets[s];
      if (tuple[s] === null) {
        valid = false;
        break;
      }
    }
    if (!valid) continue;
    const b = tuple as [SlotBucket, SlotBucket, SlotBucket, SlotBucket, SlotBucket];
    patterns.push({
      combo,
      buckets: b,
      upperBound: Infinity,
      totalLeaves: b[0].pieces.length * b[1].pieces.length * b[2].pieces.length * b[3].pieces.length * b[4].pieces.length,
    });
  }

  return patterns;
}

function generateSet22Patterns(
  combo: PhysicalCombo,
  bySlot: PreparedPiece[][],
  setA: string,
  setB: string,
  statCount: number,
  searchMode: OptimizerSearchMode,
  prefilterLimit: number,
): SearchPattern[] {
  const bucketsA: (SlotBucket | null)[] = [];
  const bucketsB: (SlotBucket | null)[] = [];
  const bucketsOff: (SlotBucket | null)[] = [];

  for (let s = 0; s < 5; s++) {
    const listA: PreparedPiece[] = [];
    const listB: PreparedPiece[] = [];
    const listOff: PreparedPiece[] = [];
    for (let i = 0; i < bySlot[s].length; i++) {
      const item = bySlot[s][i];
      if (item.piece.setId === setA) listA.push(item);
      else if (item.piece.setId === setB) listB.push(item);
      else listOff.push(item);
    }
    bucketsA.push(buildSlotBucket(s, listA, combo, statCount, searchMode, prefilterLimit));
    bucketsB.push(buildSlotBucket(s, listB, combo, statCount, searchMode, prefilterLimit));
    bucketsOff.push(buildSlotBucket(s, listOff, combo, statCount, searchMode, prefilterLimit));
  }

  const patterns: SearchPattern[] = [];
  const pushIfValid = (tuple: (SlotBucket | null)[]): void => {
    for (let s = 0; s < 5; s++) {
      if (tuple[s] === null) return;
    }
    const b = tuple as [SlotBucket, SlotBucket, SlotBucket, SlotBucket, SlotBucket];
    patterns.push({
      combo,
      buckets: b,
      upperBound: Infinity,
      totalLeaves: b[0].pieces.length * b[1].pieces.length * b[2].pieces.length * b[3].pieces.length * b[4].pieces.length,
    });
  };

  // 10 patterns of (3A, 2B)
  for (let i = 0; i < 5; i++) {
    for (let j = i + 1; j < 5; j++) {
      for (let k = j + 1; k < 5; k++) {
        const tuple: (SlotBucket | null)[] = new Array(5);
        for (let s = 0; s < 5; s++) {
          tuple[s] = s === i || s === j || s === k ? bucketsA[s] : bucketsB[s];
        }
        pushIfValid(tuple);
      }
    }
  }

  // 10 patterns of (2A, 3B)
  for (let i = 0; i < 5; i++) {
    for (let j = i + 1; j < 5; j++) {
      const tuple: (SlotBucket | null)[] = new Array(5);
      for (let s = 0; s < 5; s++) {
        tuple[s] = s === i || s === j ? bucketsA[s] : bucketsB[s];
      }
      pushIfValid(tuple);
    }
  }

  // 30 patterns of (2A, 2B, 1 off where off !== A && off !== B)
  for (let offSlot = 0; offSlot < 5; offSlot++) {
    const remaining: number[] = [];
    for (let s = 0; s < 5; s++) {
      if (s !== offSlot) remaining.push(s);
    }
    for (let a1 = 0; a1 < 4; a1++) {
      for (let a2 = a1 + 1; a2 < 4; a2++) {
        const slotA1 = remaining[a1];
        const slotA2 = remaining[a2];
        const tuple: (SlotBucket | null)[] = new Array(5);
        for (let s = 0; s < 5; s++) {
          if (s === offSlot) tuple[s] = bucketsOff[s];
          else if (s === slotA1 || s === slotA2) tuple[s] = bucketsA[s];
          else tuple[s] = bucketsB[s];
        }
        pushIfValid(tuple);
      }
    }
  }

  return patterns;
}

/**
 * Optimize a 5-piece artifact loadout for expected damage using an improved branch-and-bound solver.
 * Enforces strict set constraints (target 4-piece or multi-pair 2+2-piece) without cross-pattern duplication.
 */
export function optimizeArtifacts(request: ArtifactOptimizeRequest): ArtifactOptimizeResult {
  const startMs = Date.now();
  const topK = Math.max(1, Math.floor(Number.isFinite(request.topK) ? (request.topK as number) : DEFAULT_TOP_K));
  const searchMode: OptimizerSearchMode = request.searchMode ?? 'exact-bnb';
  const prefilterLimit = Math.max(
    1,
    Math.floor(Number.isFinite(request.prefilterLimitPerBucket) ? (request.prefilterLimitPerBucket as number) : DEFAULT_PREFILTER_LIMIT),
  );

  const makeResult = (
    status: ArtifactOptimizeResult['status'],
    candidates: OptimizerCandidate[],
    evaluated: number,
    pruned: number,
    patternCount: number,
    hasNonMonotonicWarning: boolean,
    message?: string,
  ): ArtifactOptimizeResult => {
    const elapsedMs = Math.max(0, Date.now() - startMs);
    const usPerEval = evaluated > 0 && elapsedMs > 0 ? (elapsedMs * 1000) / evaluated : 0;
    return {
      status,
      candidates,
      stats: {
        evaluated,
        pruned,
        elapsedMs,
        usPerEval,
        patternCount,
      },
      hasNonMonotonicWarning,
      ...(message !== undefined ? { message } : {}),
    };
  };

  if (request.shouldAbort?.()) {
    return makeResult('aborted', [], 0, 0, 0, false, '优化已取消。');
  }

  const handle = createFastArtifactEvaluator({
    project: request.project,
    actorId: request.actorId,
    recordId: request.recordId,
    candidateSets: request.candidateSets,
  });
  if (!handle) {
    return makeResult('unsupported', [], 0, 0, 0, false, '当前目标伤害记录暂不支持快速圣遗物优化。');
  }

  const hasNonMonotonicWarning = handle.hasNonMonotonicWarning;
  const canPruneByBounds = !hasNonMonotonicWarning || searchMode === 'heuristic-prefilter';
  const statCount = handle.statKeys.length;
  const statConstraints = hasAnyConstraint(request.statConstraints) ? request.statConstraints : undefined;
  const boundConstraints = relaxConstraintsForBound(statConstraints);
  const bySlot = buildPreparedPieces(request.inventory, handle.statKeys);

  for (let s = 0; s < 5; s++) {
    if (bySlot[s].length === 0) {
      return makeResult('infeasible', [], 0, 0, 0, hasNonMonotonicWarning, '库存缺少必要部位圣遗物，无法组成完整五件套。');
    }
  }

  const candidatePatterns: SearchPattern[] = [];
  let supportedCombos = 0;

  if (request.setConstraint.mode === 'set4') {
    const setId = request.setConstraint.setId;
    const combo = computePhysicalCombo(handle, { [setId]: 4 }, `set4:${setId}`, statConstraints);
    if (!combo) {
      return makeResult('unsupported', [], 0, 0, 0, hasNonMonotonicWarning, `套装 ${setId} 缺少定义或不支持四件套。`);
    }
    supportedCombos++;
    candidatePatterns.push(
      ...generateSet4Patterns(combo, bySlot, setId, statCount, searchMode, prefilterLimit),
    );
  } else {
    const rawPairs = request.setConstraint.pairs;
    if (rawPairs.length === 0) {
      return makeResult('infeasible', [], 0, 0, 0, hasNonMonotonicWarning, '未指定任何 2+2 套装组合。');
    }

    const seenPairs = new Set<string>();
    for (let i = 0; i < rawPairs.length; i++) {
      const [rawA, rawB] = rawPairs[i];
      const [a, b] = rawA <= rawB ? [rawA, rawB] : [rawB, rawA];
      const pairKey = `${a}\0${b}`;
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);

      if (a === b) {
        const combo = computePhysicalCombo(handle, { [a]: 4 }, `set4:${a}`, statConstraints);
        if (!combo) continue;
        supportedCombos++;
        candidatePatterns.push(
          ...generateSet4Patterns(combo, bySlot, a, statCount, searchMode, prefilterLimit),
        );
      } else {
        const combo = computePhysicalCombo(handle, { [a]: 2, [b]: 2 }, `set22:${pairKey}`, statConstraints);
        if (!combo) continue;
        supportedCombos++;
        candidatePatterns.push(
          ...generateSet22Patterns(combo, bySlot, a, b, statCount, searchMode, prefilterLimit),
        );
      }
    }

    if (supportedCombos === 0) {
      return makeResult('unsupported', [], 0, 0, 0, hasNonMonotonicWarning, '所选 2+2 套装组合均不支持或缺少套装定义。');
    }
  }

  const patternCount = candidatePatterns.length;
  if (patternCount === 0) {
    return makeResult('infeasible', [], 0, 0, 0, hasNonMonotonicWarning, '背包圣遗物不足以构成满足套装要求的五件组合。');
  }

  const heap = new TopKMinHeap(topK);
  let evaluated = 0;
  let pruned = 0;
  let aborted = false;
  let totalSpace = 0;
  for (let i = 0; i < candidatePatterns.length; i++) {
    totalSpace += candidatePatterns[i].totalLeaves;
  }
  let completedSpace = 0;

  const reportProgress = (phase: string, force = false): void => {
    if (!force && (evaluated & PROGRESS_INTERVAL_MASK) !== 0) return;
    if (request.onProgress) {
      const ratio = totalSpace > 0 ? Math.min(1, completedSpace / totalSpace) : 1;
      request.onProgress({
        evaluated,
        pruned,
        estimatedTotal: totalSpace,
        ratio,
        bestScore: heap.bestScore > -Infinity ? heap.bestScore : 0,
        phase,
      });
    }
    if (!force && request.shouldAbort?.()) {
      aborted = true;
    }
  };

  // Pre-evaluate global super-artifact upper bound for each pattern
  const survivingPatterns: SearchPattern[] = [];
  const patternSuperVec = new Float64Array(statCount);

  for (let pIdx = 0; pIdx < candidatePatterns.length; pIdx++) {
    const pattern = candidatePatterns[pIdx];
    const b0 = pattern.buckets[0].superVec;
    const b1 = pattern.buckets[1].superVec;
    const b2 = pattern.buckets[2].superVec;
    const b3 = pattern.buckets[3].superVec;
    const b4 = pattern.buckets[4].superVec;
    for (let s = 0; s < statCount; s++) {
      patternSuperVec[s] = b0[s] + b1[s] + b2[s] + b3[s] + b4[s];
    }

    if (canPruneByBounds) {
      const boundEval = pattern.combo.evaluator.evaluateStats(patternSuperVec, boundConstraints);
      evaluated++;
      if (!boundEval.pass) {
        pruned++;
        completedSpace += pattern.totalLeaves;
        reportProgress('pre-check');
        if (aborted) break;
        continue;
      }
      pattern.upperBound = boundEval.score;
    } else {
      const est = pattern.combo.evaluator.evaluateStats(patternSuperVec, boundConstraints);
      evaluated++;
      pattern.upperBound = est.pass ? est.score : Infinity;
    }

    survivingPatterns.push(pattern);
    reportProgress('pre-check');
    if (aborted) break;
  }

  if (aborted) {
    return makeResult('aborted', heap.toSortedDescending(), evaluated, pruned, patternCount, hasNonMonotonicWarning, '优化已取消。');
  }

  if (survivingPatterns.length === 0) {
    return makeResult('infeasible', [], evaluated, pruned, patternCount, hasNonMonotonicWarning, '没有任何套装组合满足面板下限约束。');
  }

  survivingPatterns.sort((a, b) => b.upperBound - a.upperBound);

  // Scratch buffers reused across all patterns and DFS nodes
  const leafVec = new Float64Array(statCount);
  const boundVec = new Float64Array(statCount);
  const accBuffers = Array.from({ length: 6 }, () => new Float64Array(statCount));
  const stage2SuffixSuper = Array.from({ length: 6 }, () => new Float64Array(statCount));
  const stage2SuffixLeaves = new Float64Array(6);
  const chosenCanonical: FastArtifactPiece[] = new Array(5);
  const canonicalPieceBuffer: PreparedPiece[] = new Array(5);
  const globalEvaluatedKeys = new Set<string>();

  const evalSeedAndCoordinateRefine = (
    pattern: SearchPattern,
    refineCoordinates: boolean,
  ): { pass: boolean; score: number } => {
    const combo = pattern.combo;
    const buckets = pattern.buckets;
    const current: PreparedPiece[] = [
      buckets[0].pieces[0],
      buckets[1].pieces[0],
      buckets[2].pieces[0],
      buckets[3].pieces[0],
      buckets[4].pieces[0],
    ];

    const evalCanonical = (pieces: readonly PreparedPiece[]): { pass: boolean; score: number } | null => {
      const f0 = pieces[0].piece;
      const f1 = pieces[1].piece;
      const f2 = pieces[2].piece;
      const f3 = pieces[3].piece;
      const f4 = pieces[4].piece;
      const key = `${f0.id}\0${f1.id}\0${f2.id}\0${f3.id}\0${f4.id}`;
      if (globalEvaluatedKeys.has(key)) return null;
      globalEvaluatedKeys.add(key);

      const v0 = pieces[0].vec;
      const v1 = pieces[1].vec;
      const v2 = pieces[2].vec;
      const v3 = pieces[3].vec;
      const v4 = pieces[4].vec;
      for (let s = 0; s < statCount; s++) {
        leafVec[s] = v0[s] + v1[s] + v2[s] + v3[s] + v4[s];
      }
      const res = combo.evaluator.evaluateStats(leafVec, statConstraints);
      evaluated++;
      if (res.pass) {
        chosenCanonical[0] = f0;
        chosenCanonical[1] = f1;
        chosenCanonical[2] = f2;
        chosenCanonical[3] = f3;
        chosenCanonical[4] = f4;
        heap.tryPush(key, chosenCanonical, res.score, combo.evaluator, leafVec);
      }
      reportProgress('searching');
      return res;
    };

    let curEval = evalCanonical(current) ?? { pass: false, score: 0 };
    if (aborted) return curEval;

    if (!curEval.pass && combo.unmetConstraints.length > 0) {
      for (let s = 0; s < 5; s++) {
        let bestPiece = buckets[s].pieces[0];
        let bestContrib = -Infinity;
        for (let i = 0; i < buckets[s].pieces.length; i++) {
          const candidate = buckets[s].pieces[i];
          let contrib = 0;
          for (let c = 0; c < combo.unmetConstraints.length; c++) {
            const { panelKey, deficit } = combo.unmetConstraints[c];
            const sens = combo.panelSensitivities[panelKey];
            if (sens) {
              contrib += dotProduct(candidate.vec, sens) / Math.max(1e-9, deficit);
            }
          }
          if (contrib > bestContrib) {
            bestContrib = contrib;
            bestPiece = candidate;
          }
        }
        current[s] = bestPiece;
      }
      const seedEval = evalCanonical(current);
      if (seedEval) curEval = seedEval;
      if (aborted) return curEval;
    }

    if (!refineCoordinates) return curEval;

    for (let round = 0; round < 2; round++) {
      let improved = false;
      for (let s = 0; s < 5; s++) {
        const slotPieces = buckets[s].pieces;
        const limit = Math.min(slotPieces.length, WARM_START_COOLDOWN_DEPTH);
        const orig = current[s];
        for (let i = 0; i < limit; i++) {
          const candidate = slotPieces[i];
          if (candidate === orig) continue;
          current[s] = candidate;
          const nextEval = evalCanonical(current);
          if (aborted) {
            current[s] = orig;
            return curEval;
          }
          if (nextEval && nextEval.pass && (!curEval.pass || nextEval.score > curEval.score)) {
            curEval = nextEval;
            improved = true;
            break;
          }
          current[s] = orig;
        }
      }
      if (!improved) break;
    }
    return curEval;
  };

  // Global warm-start: seed all surviving patterns quickly, then refine top patterns to raise heap.minScore early
  const seedRanked: { pattern: SearchPattern; score: number }[] = [];
  for (let pIdx = 0; pIdx < survivingPatterns.length; pIdx++) {
    const pattern = survivingPatterns[pIdx];
    const seedRes = evalSeedAndCoordinateRefine(pattern, false);
    if (aborted) break;
    seedRanked.push({ pattern, score: seedRes.pass ? seedRes.score : -Infinity });
  }
  if (aborted) {
    return makeResult('aborted', heap.toSortedDescending(), evaluated, pruned, patternCount, hasNonMonotonicWarning, '优化已取消。');
  }
  seedRanked.sort((a, b) => b.score - a.score);
  const refineCount = Math.min(seedRanked.length, 6);
  for (let i = 0; i < refineCount; i++) {
    evalSeedAndCoordinateRefine(seedRanked[i].pattern, true);
    if (aborted) break;
  }
  if (aborted) {
    return makeResult('aborted', heap.toSortedDescending(), evaluated, pruned, patternCount, hasNonMonotonicWarning, '优化已取消。');
  }

  // Combo-level mainStat pre-pruning (runs once per PhysicalCombo after warm-start raises heap.minScore)
  const comboAllowedMainTuples = new Map<string, readonly [StatKey, StatKey, StatKey, StatKey, StatKey][]>();
  if (canPruneByBounds) {
    const patternsByCombo = new Map<string, SearchPattern[]>();
    for (let pIdx = 0; pIdx < survivingPatterns.length; pIdx++) {
      const pattern = survivingPatterns[pIdx];
      let list = patternsByCombo.get(pattern.combo.key);
      if (!list) {
        list = [];
        patternsByCombo.set(pattern.combo.key, list);
      }
      list.push(pattern);
    }

    const comboMainTupleVec = new Float64Array(statCount);
    const otherFourComboSuper = new Float64Array(statCount);
    const comboSlotSuper = Array.from({ length: 5 }, () => new Float64Array(statCount));
    const comboStage1Acc = Array.from({ length: 6 }, () => new Float64Array(statCount));
    const comboStage1Suffix = Array.from({ length: 6 }, () => new Float64Array(statCount));
    const chosenComboGroups: { mainStat: StatKey; superVec: Float64Array }[] = new Array(5);

    for (const [comboKey, comboPatterns] of patternsByCombo.entries()) {
      const combo = comboPatterns[0].combo;
      const comboGroups: { mainStat: StatKey; superVec: Float64Array; bestHeuristic: number }[][] = [[], [], [], [], []];

      for (let s = 0; s < 5; s++) {
        const seenBuckets = new Set<SlotBucket>();
        const byMain = new Map<StatKey, { mainStat: StatKey; superVec: Float64Array; bestHeuristic: number }>();
        for (let pi = 0; pi < comboPatterns.length; pi++) {
          const bucket = comboPatterns[pi].buckets[s];
          if (seenBuckets.has(bucket)) continue;
          seenBuckets.add(bucket);
          for (let gi = 0; gi < bucket.groups.length; gi++) {
            const grp = bucket.groups[gi];
            const existing = byMain.get(grp.mainStat);
            if (!existing) {
              byMain.set(grp.mainStat, {
                mainStat: grp.mainStat,
                superVec: new Float64Array(grp.superVec),
                bestHeuristic: grp.bestHeuristic,
              });
            } else {
              for (let st = 0; st < statCount; st++) {
                if (grp.superVec[st] > existing.superVec[st]) existing.superVec[st] = grp.superVec[st];
              }
              if (grp.bestHeuristic > existing.bestHeuristic) existing.bestHeuristic = grp.bestHeuristic;
            }
          }
        }
        const list = [...byMain.values()].sort((a, b) =>
          b.bestHeuristic - a.bestHeuristic || (a.mainStat < b.mainStat ? -1 : a.mainStat > b.mainStat ? 1 : 0),
        );
        comboGroups[s] = list;
        if (list.length > 0) {
          comboSlotSuper[s].set(list[0].superVec);
          for (let i = 1; i < list.length; i++) {
            const gv = list[i].superVec;
            for (let st = 0; st < statCount; st++) {
              if (gv[st] > comboSlotSuper[s][st]) comboSlotSuper[s][st] = gv[st];
            }
          }
        } else {
          comboSlotSuper[s].fill(0);
        }
      }

      // Single-slot tightening on combo union groups (largest group count first: goblet -> circlet -> sands)
      const pruneOrder = [0, 1, 2, 3, 4]
        .filter(s => comboGroups[s].length > 1)
        .sort((a, b) => comboGroups[b].length - comboGroups[a].length || a - b);

      let comboEliminated = false;
      for (let oi = 0; oi < pruneOrder.length; oi++) {
        const s = pruneOrder[oi];
        otherFourComboSuper.fill(0);
        for (let k = 0; k < 5; k++) {
          if (k === s) continue;
          const kSup = comboSlotSuper[k];
          for (let st = 0; st < statCount; st++) {
            otherFourComboSuper[st] += kSup[st];
          }
        }
        const kept: { mainStat: StatKey; superVec: Float64Array; bestHeuristic: number }[] = [];
        for (let gi = 0; gi < comboGroups[s].length; gi++) {
          const grp = comboGroups[s][gi];
          for (let st = 0; st < statCount; st++) {
            comboMainTupleVec[st] = otherFourComboSuper[st] + grp.superVec[st];
          }
          const boundEval = combo.evaluator.evaluateStats(comboMainTupleVec, boundConstraints);
          evaluated++;
          reportProgress('searching');
          if (aborted) break;
          if (!boundEval.pass || (heap.size >= topK && boundEval.score <= heap.minScore)) {
            pruned++;
            continue;
          }
          kept.push(grp);
        }
        if (aborted) break;
        if (kept.length === 0) {
          comboEliminated = true;
          break;
        }
        if (kept.length < comboGroups[s].length) {
          comboGroups[s] = kept;
          comboSlotSuper[s].set(kept[0].superVec);
          for (let i = 1; i < kept.length; i++) {
            const gv = kept[i].superVec;
            for (let st = 0; st < statCount; st++) {
              if (gv[st] > comboSlotSuper[s][st]) comboSlotSuper[s][st] = gv[st];
            }
          }
        }
      }
      if (aborted) break;
      if (comboEliminated) {
        comboAllowedMainTuples.set(comboKey, []);
        continue;
      }

      const comboOrder = [0, 1, 2, 3, 4].sort((a, b) => comboGroups[a].length - comboGroups[b].length || a - b);
      comboStage1Suffix[5].fill(0);
      for (let d = 4; d >= 0; d--) {
        const slot = comboOrder[d];
        const sup = comboSlotSuper[slot];
        const nxt = comboStage1Suffix[d + 1];
        const cur = comboStage1Suffix[d];
        for (let st = 0; st < statCount; st++) {
          cur[st] = sup[st] + nxt[st];
        }
      }

      const allowedTuples: [StatKey, StatKey, StatKey, StatKey, StatKey][] = [];
      const runComboStage1 = (depth: number): void => {
        if (aborted) return;
        const slot = comboOrder[depth];
        const groups = comboGroups[slot];
        const curAcc = comboStage1Acc[depth];
        const nextAcc = comboStage1Acc[depth + 1];
        const nextSuffix = comboStage1Suffix[depth + 1];
        const singleGroup = groups.length === 1;

        for (let gi = 0; gi < groups.length; gi++) {
          if (aborted) return;
          const group = groups[gi];
          const gVec = group.superVec;

          if (depth === 4) {
            for (let st = 0; st < statCount; st++) {
              comboMainTupleVec[st] = curAcc[st] + gVec[st];
            }
            const boundEval = combo.evaluator.evaluateStats(comboMainTupleVec, boundConstraints);
            evaluated++;
            reportProgress('searching');
            if (aborted) return;
            if (!boundEval.pass || (heap.size >= topK && boundEval.score <= heap.minScore)) {
              pruned++;
              continue;
            }
            chosenComboGroups[slot] = group;
            allowedTuples.push([
              chosenComboGroups[0].mainStat,
              chosenComboGroups[1].mainStat,
              chosenComboGroups[2].mainStat,
              chosenComboGroups[3].mainStat,
              chosenComboGroups[4].mainStat,
            ]);
            continue;
          }

          if (!singleGroup) {
            for (let st = 0; st < statCount; st++) {
              const nextVal = curAcc[st] + gVec[st];
              nextAcc[st] = nextVal;
              comboMainTupleVec[st] = nextVal + nextSuffix[st];
            }
            const boundEval = combo.evaluator.evaluateStats(comboMainTupleVec, boundConstraints);
            evaluated++;
            reportProgress('searching');
            if (aborted) return;
            if (!boundEval.pass || (heap.size >= topK && boundEval.score <= heap.minScore)) {
              pruned++;
              continue;
            }
          } else {
            for (let st = 0; st < statCount; st++) {
              nextAcc[st] = curAcc[st] + gVec[st];
            }
          }

          chosenComboGroups[slot] = group;
          runComboStage1(depth + 1);
        }
      };

      comboStage1Acc[0].fill(0);
      runComboStage1(0);
      if (aborted) break;
      comboAllowedMainTuples.set(comboKey, allowedTuples);
    }
  }
  if (aborted) {
    return makeResult('aborted', heap.toSortedDescending(), evaluated, pruned, patternCount, hasNonMonotonicWarning, '优化已取消。');
  }

  // Collect tight mainStat sub-patterns across all surviving patterns, then process globally by tight upperBound descending
  const allTightSubPatterns: TightSubPattern[] = [];

  for (let pIdx = 0; pIdx < survivingPatterns.length; pIdx++) {
    const pattern = survivingPatterns[pIdx];
    if (canPruneByBounds && heap.size >= topK && pattern.upperBound <= heap.minScore) {
      pruned += survivingPatterns.length - pIdx;
      for (let k = pIdx; k < survivingPatterns.length; k++) {
        completedSpace += survivingPatterns[k].totalLeaves;
      }
      break;
    }

    const combo = pattern.combo;
    const buckets = pattern.buckets;

    if (canPruneByBounds) {
      const allowedTuples = comboAllowedMainTuples.get(combo.key) ?? [];
      let survivedLeaves = 0;
      for (let ti = 0; ti < allowedTuples.length; ti++) {
        const tuple = allowedTuples[ti];
        const g0 = buckets[0].groupByMainStat.get(tuple[0]);
        const g1 = buckets[1].groupByMainStat.get(tuple[1]);
        const g2 = buckets[2].groupByMainStat.get(tuple[2]);
        const g3 = buckets[3].groupByMainStat.get(tuple[3]);
        const g4 = buckets[4].groupByMainStat.get(tuple[4]);
        if (!g0 || !g1 || !g2 || !g3 || !g4) continue;

        const v0 = g0.superVec;
        const v1 = g1.superVec;
        const v2 = g2.superVec;
        const v3 = g3.superVec;
        const v4 = g4.superVec;
        for (let st = 0; st < statCount; st++) {
          boundVec[st] = v0[st] + v1[st] + v2[st] + v3[st] + v4[st];
        }
        const boundEval = combo.evaluator.evaluateStats(boundVec, boundConstraints);
        evaluated++;
        reportProgress('searching');
        if (aborted) break;

        const subLeaves = g0.pieces.length * g1.pieces.length * g2.pieces.length * g3.pieces.length * g4.pieces.length;
        if (!boundEval.pass || (heap.size >= topK && boundEval.score <= heap.minScore)) {
          pruned++;
          continue;
        }
        survivedLeaves += subLeaves;
        allTightSubPatterns.push({
          combo,
          groups: [g0, g1, g2, g3, g4],
          upperBound: boundEval.score,
          totalLeaves: subLeaves,
        });
      }
      if (aborted) break;
      completedSpace += pattern.totalLeaves - survivedLeaves;
    } else {
      // Non-monotonic exact mode: enumerate all mainStat combinations without pruning
      for (const g0 of buckets[0].groups) {
        for (const g1 of buckets[1].groups) {
          for (const g2 of buckets[2].groups) {
            for (const g3 of buckets[3].groups) {
              for (const g4 of buckets[4].groups) {
                allTightSubPatterns.push({
                  combo,
                  groups: [g0, g1, g2, g3, g4],
                  upperBound: Infinity,
                  totalLeaves: g0.pieces.length * g1.pieces.length * g2.pieces.length * g3.pieces.length * g4.pieces.length,
                });
              }
            }
          }
        }
      }
    }
  }

  if (aborted) {
    return makeResult('aborted', heap.toSortedDescending(), evaluated, pruned, patternCount, hasNonMonotonicWarning, '优化已取消。');
  }

  if (canPruneByBounds) {
    allTightSubPatterns.sort((a, b) => b.upperBound - a.upperBound);
  }

  // Stage 2: Piece-level branch-and-bound globally ordered from tightest highest upperBound downward
  for (let tIdx = 0; tIdx < allTightSubPatterns.length; tIdx++) {
    const sub = allTightSubPatterns[tIdx];
    const combo = sub.combo;
    if (canPruneByBounds && heap.size >= topK && sub.upperBound <= heap.minScore) {
      pruned += allTightSubPatterns.length - tIdx;
      completedSpace = totalSpace;
      break;
    }

    const stage2Order = [0, 1, 2, 3, 4].sort((a, b) =>
      sub.groups[a].pieces.length - sub.groups[b].pieces.length || a - b,
    );

    stage2SuffixSuper[5].fill(0);
    stage2SuffixLeaves[5] = 1;
    for (let d = 4; d >= 0; d--) {
      const slot = stage2Order[d];
      const grp = sub.groups[slot];
      const gSup = grp.superVec;
      const nextSup = stage2SuffixSuper[d + 1];
      const curSup = stage2SuffixSuper[d];
      for (let s = 0; s < statCount; s++) {
        curSup[s] = gSup[s] + nextSup[s];
      }
      stage2SuffixLeaves[d] = grp.pieces.length * stage2SuffixLeaves[d + 1];
    }

    const runStage2 = (depth: number): void => {
      if (aborted) return;
      const slot = stage2Order[depth];
      const pieces = sub.groups[slot].pieces;
      const len = pieces.length;

      if (depth === 4) {
        const p0 = canonicalPieceBuffer[0];
        const p1 = canonicalPieceBuffer[1];
        const p2 = canonicalPieceBuffer[2];
        const p3 = canonicalPieceBuffer[3];
        const p4 = canonicalPieceBuffer[4];
        const lastGroup = sub.groups[slot];
        const curAcc = accBuffers[4];

        const evalLeafList = (list: PreparedPiece[]): void => {
          for (let i = 0; i < list.length; i++) {
            if (aborted) return;
            const lastItem = list[i];
            canonicalPieceBuffer[slot] = lastItem;

            const c0 = slot === 0 ? lastItem : p0;
            const c1 = slot === 1 ? lastItem : p1;
            const c2 = slot === 2 ? lastItem : p2;
            const c3 = slot === 3 ? lastItem : p3;
            const c4 = slot === 4 ? lastItem : p4;

            const f0 = c0.piece;
            const f1 = c1.piece;
            const f2 = c2.piece;
            const f3 = c3.piece;
            const f4 = c4.piece;
            const key = `${f0.id}\0${f1.id}\0${f2.id}\0${f3.id}\0${f4.id}`;

            completedSpace += 1;
            if (globalEvaluatedKeys.has(key) || heap.has(key)) {
              continue;
            }

            const v0 = c0.vec;
            const v1 = c1.vec;
            const v2 = c2.vec;
            const v3 = c3.vec;
            const v4 = c4.vec;
            for (let s = 0; s < statCount; s++) {
              leafVec[s] = v0[s] + v1[s] + v2[s] + v3[s] + v4[s];
            }

            const leafEval = combo.evaluator.evaluateStats(leafVec, statConstraints);
            evaluated++;

            if (!leafEval.pass || (heap.size >= topK && leafEval.score <= heap.minScore)) {
              pruned++;
            } else {
              chosenCanonical[0] = f0;
              chosenCanonical[1] = f1;
              chosenCanonical[2] = f2;
              chosenCanonical[3] = f3;
              chosenCanonical[4] = f4;
              heap.tryPush(key, chosenCanonical, leafEval.score, combo.evaluator, leafVec);
            }
            reportProgress('searching');
          }
        };

        if (canPruneByBounds && lastGroup.chunks) {
          const chunks = lastGroup.chunks;
          for (let ci = 0; ci < chunks.length; ci++) {
            if (aborted) return;
            const chunk = chunks[ci];
            const cSup = chunk.superVec;
            for (let s = 0; s < statCount; s++) {
              boundVec[s] = curAcc[s] + cSup[s];
            }
            const chunkEval = combo.evaluator.evaluateStats(boundVec, boundConstraints);
            evaluated++;
            reportProgress('searching');
            if (aborted) return;
            if (!chunkEval.pass || (heap.size >= topK && chunkEval.score <= heap.minScore)) {
              pruned++;
              completedSpace += chunk.pieces.length;
              continue;
            }
            evalLeafList(chunk.pieces);
          }
        } else {
          evalLeafList(pieces);
        }
        return;
      }

      const curAcc = accBuffers[depth];
      const nextAcc = accBuffers[depth + 1];
      const nextSuffix = stage2SuffixSuper[depth + 1];
      const singlePiece = len === 1;

      for (let i = 0; i < len; i++) {
        if (aborted) return;
        const item = pieces[i];
        const pVec = item.vec;

        if (canPruneByBounds && !singlePiece) {
          for (let s = 0; s < statCount; s++) {
            const nextVal = curAcc[s] + pVec[s];
            nextAcc[s] = nextVal;
            boundVec[s] = nextVal + nextSuffix[s];
          }
          const boundEval = combo.evaluator.evaluateStats(boundVec, boundConstraints);
          evaluated++;
          reportProgress('searching');
          if (aborted) return;
          if (!boundEval.pass || (heap.size >= topK && boundEval.score <= heap.minScore)) {
            pruned++;
            completedSpace += stage2SuffixLeaves[depth + 1];
            continue;
          }
        } else {
          for (let s = 0; s < statCount; s++) {
            nextAcc[s] = curAcc[s] + pVec[s];
          }
        }

        canonicalPieceBuffer[slot] = item;
        runStage2(depth + 1);
      }
    };

    accBuffers[0].fill(0);
    runStage2(0);
    if (aborted) break;
  }

  if (aborted) {
    return makeResult('aborted', heap.toSortedDescending(), evaluated, pruned, patternCount, hasNonMonotonicWarning, '优化已取消。');
  }

  const candidates = heap.toSortedDescending();
  reportProgress('completed', true);

  if (candidates.length === 0) {
    return makeResult('infeasible', [], evaluated, pruned, patternCount, hasNonMonotonicWarning, '未找到满足全部条件的有效圣遗物组合。');
  }

  const warningMessage = hasNonMonotonicWarning
    ? searchMode === 'exact-bnb'
      ? '检测到非单调效果，已自动关闭上界剪枝以保证精确搜索结果。'
      : '检测到非单调效果，当前使用启发式预筛模式运行。'
    : undefined;

  return makeResult('completed', candidates, evaluated, pruned, patternCount, hasNonMonotonicWarning, warningMessage);
}

export { makeComboKey as artifactComboKey };
