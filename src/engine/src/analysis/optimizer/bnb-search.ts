import type { StatKey } from '@leyline/schema';
import {
  type FastArtifactPiece,
  type FastEvaluatorHandle,
  type OptimizerStatConstraints,
  createFastArtifactEvaluator,
  type SetComboEvaluator,
} from '../fast-evaluator';
import {
  computePhysicalCombo,
  rankAndPrefilterPieces,
  computeSuperVector,
  runWarmStart,
  collectTightSubPatterns,
  precheckPatternUpperBounds,
  pruneComboMainStatTuples,
} from './pruning';
import {
  BOUND_TOLERANCE,
  LEAF_CHUNKING_THRESHOLD,
  LEAF_CHUNK_SIZE,
  SLOT_INDEX_MAP,
  type LeafChunk,
  type MainStatGroup,
  type OptimizerSearchMode,
  type OptimizerSetConstraint,
  type PhysicalCombo,
  type PreparedPiece,
  type RankedPiece,
  type SearchPattern,
  type SlotBucket,
  DEFAULT_PREFILTER_LIMIT,
  DEFAULT_TOP_K,
  PROGRESS_INTERVAL_MASK,
  type ArtifactOptimizeRequest,
  type ArtifactOptimizeResult,
  type BoundSearchState,
  type HeapEntry,
  type OptimizerCandidate,
  type SearchScratch,
  type TightSubPattern,
} from './types';

type PatternBuildResult =
  | { ok: true; patterns: SearchPattern[] }
  | { ok: false; status: 'infeasible' | 'unsupported' | 'aborted'; message: string };

export function countSets(pieces: readonly FastArtifactPiece[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (let i = 0; i < pieces.length; i++) {
    const setId = pieces[i].setId;
    counts[setId] = (counts[setId] ?? 0) + 1;
  }
  return counts;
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

export function hasAnyConstraint(constraints: OptimizerStatConstraints | undefined): boolean {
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

export function buildPreparedPieces(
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

function buildSlotBucket(
  slotIndex: number,
  rawPieces: readonly PreparedPiece[],
  combo: PhysicalCombo,
  statCount: number,
  searchMode: OptimizerSearchMode,
  prefilterLimit: number,
): SlotBucket | null {
  if (rawPieces.length === 0) return null;

  const selected = rankAndPrefilterPieces(rawPieces, combo, searchMode, prefilterLimit);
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

function generateSet2Patterns(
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

  // 10 patterns of (2 target, 3 off)
  for (let i = 0; i < 5; i++) {
    for (let j = i + 1; j < 5; j++) {
      const tuple: (SlotBucket | null)[] = new Array(5);
      for (let s = 0; s < 5; s++) {
        tuple[s] = s === i || s === j ? targetBuckets[s] : offBuckets[s];
      }
      pushIfValid(tuple);
    }
  }

  // 10 patterns of (3 target, 2 off)
  for (let i = 0; i < 5; i++) {
    for (let j = i + 1; j < 5; j++) {
      for (let k = j + 1; k < 5; k++) {
        const tuple: (SlotBucket | null)[] = new Array(5);
        for (let s = 0; s < 5; s++) {
          tuple[s] = s === i || s === j || s === k ? targetBuckets[s] : offBuckets[s];
        }
        pushIfValid(tuple);
      }
    }
  }

  return patterns;
}

function generateAnyPatterns(
  combo: PhysicalCombo,
  bySlot: PreparedPiece[][],
  statCount: number,
  searchMode: OptimizerSearchMode,
  prefilterLimit: number,
): SearchPattern[] {
  const buckets: (SlotBucket | null)[] = [];
  for (let s = 0; s < 5; s++) {
    buckets.push(buildSlotBucket(s, bySlot[s], combo, statCount, searchMode, prefilterLimit));
  }
  if (buckets.some(bucket => bucket === null)) return [];
  const b = buckets as [SlotBucket, SlotBucket, SlotBucket, SlotBucket, SlotBucket];
  return [{
    combo,
    buckets: b,
    upperBound: Infinity,
    totalLeaves: b[0].pieces.length * b[1].pieces.length * b[2].pieces.length * b[3].pieces.length * b[4].pieces.length,
  }];
}

function collectSlotPresenceBySet(
  bySlot: PreparedPiece[][],
  availableSetIds: ReadonlySet<string>,
): {
  slotMaskBySet: Map<string, number>;
  twoCapableSetIds: string[];
  fourCapableSetIds: string[];
  twoCapableSet: Set<string>;
} {
  const slotMaskBySet = new Map<string, number>();
  for (let s = 0; s < 5; s++) {
    const bit = 1 << s;
    const slotPieces = bySlot[s];
    for (let i = 0; i < slotPieces.length; i++) {
      const setId = slotPieces[i].piece.setId;
      if (!availableSetIds.has(setId)) continue;
      slotMaskBySet.set(setId, (slotMaskBySet.get(setId) ?? 0) | bit);
    }
  }
  const twoCapableSetIds: string[] = [];
  const fourCapableSetIds: string[] = [];
  for (const [setId, mask] of slotMaskBySet.entries()) {
    let bits = 0;
    for (let s = 0; s < 5; s++) {
      if ((mask & (1 << s)) !== 0) bits++;
    }
    if (bits >= 2) twoCapableSetIds.push(setId);
    if (bits >= 4) fourCapableSetIds.push(setId);
  }
  twoCapableSetIds.sort();
  fourCapableSetIds.sort();
  return {
    slotMaskBySet,
    twoCapableSetIds,
    fourCapableSetIds,
    twoCapableSet: new Set(twoCapableSetIds),
  };
}

function canFormSet4(bySlot: PreparedPiece[][], setId: string): boolean {
  let targetCount = 0;
  const hasTarget = [false, false, false, false, false];
  const hasOff = [false, false, false, false, false];
  for (let s = 0; s < 5; s++) {
    const list = bySlot[s];
    for (let i = 0; i < list.length; i++) {
      if (list[i].piece.setId === setId) hasTarget[s] = true;
      else hasOff[s] = true;
    }
    if (hasTarget[s]) targetCount++;
  }
  if (targetCount === 5) return true;
  if (targetCount < 4) return false;
  for (let offSlot = 0; offSlot < 5; offSlot++) {
    if (!hasOff[offSlot]) continue;
    let ok = true;
    for (let s = 0; s < 5; s++) {
      if (s !== offSlot && !hasTarget[s]) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

function canFormSet22(bySlot: PreparedPiece[][], setA: string, setB: string): boolean {
  const hasA = [false, false, false, false, false];
  const hasB = [false, false, false, false, false];
  const hasOff = [false, false, false, false, false];
  for (let s = 0; s < 5; s++) {
    const list = bySlot[s];
    for (let i = 0; i < list.length; i++) {
      const id = list[i].piece.setId;
      if (id === setA) hasA[s] = true;
      else if (id === setB) hasB[s] = true;
      else hasOff[s] = true;
    }
  }
  // (3A, 2B)
  for (let i = 0; i < 5; i++) {
    for (let j = i + 1; j < 5; j++) {
      for (let k = j + 1; k < 5; k++) {
        let ok = true;
        for (let s = 0; s < 5; s++) {
          if (!(s === i || s === j || s === k ? hasA[s] : hasB[s])) {
            ok = false;
            break;
          }
        }
        if (ok) return true;
      }
    }
  }
  // (2A, 3B)
  for (let i = 0; i < 5; i++) {
    for (let j = i + 1; j < 5; j++) {
      let ok = true;
      for (let s = 0; s < 5; s++) {
        if (!(s === i || s === j ? hasA[s] : hasB[s])) {
          ok = false;
          break;
        }
      }
      if (ok) return true;
    }
  }
  // (2A, 2B, 1 off)
  for (let offSlot = 0; offSlot < 5; offSlot++) {
    if (!hasOff[offSlot]) continue;
    const rem: number[] = [];
    for (let s = 0; s < 5; s++) if (s !== offSlot) rem.push(s);
    for (let a1 = 0; a1 < 4; a1++) {
      for (let a2 = a1 + 1; a2 < 4; a2++) {
        const sA1 = rem[a1];
        const sA2 = rem[a2];
        let ok = true;
        for (let s = 0; s < 5; s++) {
          if (s === offSlot) continue;
          if (!(s === sA1 || s === sA2 ? hasA[s] : hasB[s])) {
            ok = false;
            break;
          }
        }
        if (ok) return true;
      }
    }
  }
  return false;
}

function canFormSet2(bySlot: PreparedPiece[][], setId: string): boolean {
  const hasTarget = [false, false, false, false, false];
  const hasOff = [false, false, false, false, false];
  for (let s = 0; s < 5; s++) {
    const list = bySlot[s];
    for (let i = 0; i < list.length; i++) {
      if (list[i].piece.setId === setId) hasTarget[s] = true;
      else hasOff[s] = true;
    }
  }
  for (let i = 0; i < 5; i++) {
    for (let j = i + 1; j < 5; j++) {
      let ok2 = true;
      for (let s = 0; s < 5; s++) {
        if (!(s === i || s === j ? hasTarget[s] : hasOff[s])) {
          ok2 = false;
          break;
        }
      }
      if (ok2) return true;
      for (let k = j + 1; k < 5; k++) {
        let ok3 = true;
        for (let s = 0; s < 5; s++) {
          if (!(s === i || s === j || s === k ? hasTarget[s] : hasOff[s])) {
            ok3 = false;
            break;
          }
        }
        if (ok3) return true;
      }
    }
  }
  return false;
}

function hasNoDisallowedSet2(
  f0: FastArtifactPiece,
  f1: FastArtifactPiece,
  f2: FastArtifactPiece,
  f3: FastArtifactPiece,
  f4: FastArtifactPiece,
  trackedSetIds: ReadonlySet<string>,
  allowedSetId?: string,
): boolean {
  const s0 = f0.setId;
  const s1 = f1.setId;
  const s2 = f2.setId;
  const s3 = f3.setId;
  const s4 = f4.setId;
  if (s0 !== allowedSetId && trackedSetIds.has(s0) && (s0 === s1 || s0 === s2 || s0 === s3 || s0 === s4)) return false;
  if (s1 !== allowedSetId && trackedSetIds.has(s1) && (s1 === s2 || s1 === s3 || s1 === s4)) return false;
  if (s2 !== allowedSetId && trackedSetIds.has(s2) && (s2 === s3 || s2 === s4)) return false;
  if (s3 !== allowedSetId && trackedSetIds.has(s3) && s3 === s4) return false;
  return true;
}

export function canSatisfySetConstraint(
  bySlot: PreparedPiece[][],
  setConstraint: OptimizerSetConstraint,
): boolean {
  for (let s = 0; s < 5; s++) {
    if (bySlot[s].length === 0) return false;
  }
  if (setConstraint.mode === 'any') return true;
  if (setConstraint.mode === 'set4') {
    return canFormSet4(bySlot, setConstraint.setId);
  }
  if (setConstraint.mode === 'set2') {
    let slotsWithSet = 0;
    for (let s = 0; s < 5; s++) {
      if (bySlot[s].some(item => item.piece.setId === setConstraint.setId)) {
        slotsWithSet++;
      }
    }
    return slotsWithSet >= 2;
  }
  for (const [rawA, rawB] of setConstraint.pairs) {
    if (rawA === rawB ? canFormSet4(bySlot, rawA) : canFormSet22(bySlot, rawA, rawB)) {
      return true;
    }
  }
  return false;
}

function buildCandidatePatterns(
  handle: FastEvaluatorHandle,
  bySlot: PreparedPiece[][],
  setConstraint: OptimizerSetConstraint,
  statConstraints: OptimizerStatConstraints | undefined,
  searchMode: OptimizerSearchMode,
  prefilterLimit: number,
  shouldAbort?: () => boolean,
): PatternBuildResult {
  const abortedResult: PatternBuildResult = { ok: false, status: 'aborted', message: '优化已取消。' };
  if (shouldAbort?.()) return abortedResult;

  const statCount = handle.statKeys.length;
  const candidatePatterns: SearchPattern[] = [];
  let supportedCombos = 0;

  if (setConstraint.mode === 'set4') {
    const setId = setConstraint.setId;
    const combo = computePhysicalCombo(handle, { [setId]: 4 }, `set4:${setId}`, statConstraints);
    if (!combo) {
      return { ok: false, status: 'unsupported', message: `套装 ${setId} 缺少定义或不支持四件套。` };
    }
    if (shouldAbort?.()) return abortedResult;
    supportedCombos++;
    candidatePatterns.push(
      ...generateSet4Patterns(combo, bySlot, setId, statCount, searchMode, prefilterLimit),
    );
  } else if (setConstraint.mode === 'set2') {
    const setId = setConstraint.setId;
    const { twoCapableSetIds, twoCapableSet } = collectSlotPresenceBySet(bySlot, handle.availableSetIds);
    const otherActiveSets = twoCapableSetIds.filter(id => id !== setId);
    const hasOtherActive = otherActiveSets.length > 0;
    const strictMatches = hasOtherActive
      ? (f0: FastArtifactPiece, f1: FastArtifactPiece, f2: FastArtifactPiece, f3: FastArtifactPiece, f4: FastArtifactPiece) =>
          hasNoDisallowedSet2(f0, f1, f2, f3, f4, twoCapableSet, setId)
      : undefined;

    if (shouldAbort?.()) return abortedResult;
    const baseCombo = computePhysicalCombo(handle, { [setId]: 2 }, `set2:${setId}`, statConstraints, strictMatches);
    if (!baseCombo) {
      return { ok: false, status: 'unsupported', message: `套装 ${setId} 缺少定义或不支持二件套。` };
    }
    supportedCombos++;

    // Partition all >=2pc setId loadouts into mutually exclusive physical set-bonus combos:
    // (1) >=4pc setId, (2) 2pc setId + 2pc other, (3) strictly 2..3pc setId + off pieces without another 2pc.
    if (canFormSet4(bySlot, setId)) {
      if (shouldAbort?.()) return abortedResult;
      const combo4 = computePhysicalCombo(handle, { [setId]: 4 }, `set4:${setId}`, statConstraints);
      if (combo4) {
        candidatePatterns.push(
          ...generateSet4Patterns(combo4, bySlot, setId, statCount, searchMode, prefilterLimit),
        );
      }
    }
    for (const otherId of otherActiveSets) {
      if (shouldAbort?.()) return abortedResult;
      if (!canFormSet22(bySlot, setId, otherId)) continue;
      const [a, b] = setId <= otherId ? [setId, otherId] : [otherId, setId];
      const combo22 = computePhysicalCombo(handle, { [a]: 2, [b]: 2 }, `set22:${a}\0${b}`, statConstraints);
      if (!combo22) continue;
      candidatePatterns.push(
        ...generateSet22Patterns(combo22, bySlot, setId, otherId, statCount, searchMode, prefilterLimit),
      );
    }
    if (shouldAbort?.()) return abortedResult;
    if (canFormSet2(bySlot, setId)) {
      candidatePatterns.push(
        ...generateSet2Patterns(baseCombo, bySlot, setId, statCount, searchMode, prefilterLimit),
      );
    }
  } else if (setConstraint.mode === 'any') {
    const { twoCapableSetIds, fourCapableSetIds, twoCapableSet } = collectSlotPresenceBySet(bySlot, handle.availableSetIds);
    const strictRainbow = twoCapableSet.size > 0
      ? (f0: FastArtifactPiece, f1: FastArtifactPiece, f2: FastArtifactPiece, f3: FastArtifactPiece, f4: FastArtifactPiece) =>
          hasNoDisallowedSet2(f0, f1, f2, f3, f4, twoCapableSet)
      : undefined;
    if (shouldAbort?.()) return abortedResult;
    const baseCombo = computePhysicalCombo(handle, {}, 'any', statConstraints, strictRainbow);
    if (!baseCombo) {
      return { ok: false, status: 'unsupported', message: '当前目标不支持散件圣遗物组合评估。' };
    }
    supportedCombos++;

    // Partition all 5-piece loadouts into exact active-set equivalence classes:
    // (1) >=4pc A, (2) 2pc A + 2pc B, (3) strictly 2..3pc A, (4) strictly 0 active sets.
    for (const setId of fourCapableSetIds) {
      if (shouldAbort?.()) return abortedResult;
      if (!canFormSet4(bySlot, setId)) continue;
      const combo4 = computePhysicalCombo(handle, { [setId]: 4 }, `set4:${setId}`, statConstraints);
      if (!combo4) continue;
      candidatePatterns.push(
        ...generateSet4Patterns(combo4, bySlot, setId, statCount, searchMode, prefilterLimit),
      );
    }
    for (let i = 0; i < twoCapableSetIds.length; i++) {
      if (shouldAbort?.()) return abortedResult;
      const a = twoCapableSetIds[i];
      for (let j = i + 1; j < twoCapableSetIds.length; j++) {
        if (shouldAbort?.()) return abortedResult;
        const b = twoCapableSetIds[j];
        if (!canFormSet22(bySlot, a, b)) continue;
        const combo22 = computePhysicalCombo(handle, { [a]: 2, [b]: 2 }, `set22:${a}\0${b}`, statConstraints);
        if (!combo22) continue;
        candidatePatterns.push(
          ...generateSet22Patterns(combo22, bySlot, a, b, statCount, searchMode, prefilterLimit),
        );
      }
    }
    for (const setId of twoCapableSetIds) {
      if (shouldAbort?.()) return abortedResult;
      if (!canFormSet2(bySlot, setId)) continue;
      const hasOther = twoCapableSetIds.length > 1;
      const strict2 = hasOther
        ? (f0: FastArtifactPiece, f1: FastArtifactPiece, f2: FastArtifactPiece, f3: FastArtifactPiece, f4: FastArtifactPiece) =>
            hasNoDisallowedSet2(f0, f1, f2, f3, f4, twoCapableSet, setId)
        : undefined;
      const combo2 = computePhysicalCombo(handle, { [setId]: 2 }, `set2:${setId}`, statConstraints, strict2);
      if (!combo2) continue;
      candidatePatterns.push(
        ...generateSet2Patterns(combo2, bySlot, setId, statCount, searchMode, prefilterLimit),
      );
    }
    if (shouldAbort?.()) return abortedResult;
    candidatePatterns.push(
      ...generateAnyPatterns(baseCombo, bySlot, statCount, searchMode, prefilterLimit),
    );
  } else {
    const rawPairs = setConstraint.pairs;
    if (rawPairs.length === 0) {
      return { ok: false, status: 'infeasible', message: '未指定任何 2+2 套装组合。' };
    }

    const seenPairs = new Set<string>();
    for (let i = 0; i < rawPairs.length; i++) {
      if (shouldAbort?.()) return abortedResult;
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
      return { ok: false, status: 'unsupported', message: '所选 2+2 套装组合均不支持或缺少套装定义。' };
    }
  }

  if (candidatePatterns.length === 0) {
    return { ok: false, status: 'infeasible', message: '背包圣遗物不足以构成满足套装要求的五件组合。' };
  }

  return { ok: true, patterns: candidatePatterns };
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

function runPieceLevelBnb(
  allTightSubPatterns: readonly TightSubPattern[],
  heap: TopKMinHeap,
  statConstraints: OptimizerStatConstraints | undefined,
  totalSpace: number,
  scratch: SearchScratch,
  state: BoundSearchState,
): void {
  const { statCount, topK, canPruneByBounds, boundConstraints } = state;
  const {
    leafVec,
    boundVec,
    accBuffers,
    stage2SuffixSuper,
    stage2SuffixLeaves,
    chosenCanonical,
    canonicalPieceBuffer,
    globalEvaluatedKeys,
  } = scratch;

  for (let tIdx = 0; tIdx < allTightSubPatterns.length; tIdx++) {
    const sub = allTightSubPatterns[tIdx];
    const combo = sub.combo;
    if (canPruneByBounds && heap.size >= topK && sub.upperBound <= heap.minScore) {
      state.pruned += allTightSubPatterns.length - tIdx;
      state.completedSpace = totalSpace;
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
      if (state.aborted) return;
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
            if (state.aborted) return;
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

            state.completedSpace += 1;
            if (combo.matchesLeaf && !combo.matchesLeaf(f0, f1, f2, f3, f4)) {
              state.pruned++;
              continue;
            }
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
            state.evaluated++;

            if (!leafEval.pass || (heap.size >= topK && leafEval.score <= heap.minScore)) {
              state.pruned++;
            } else {
              chosenCanonical[0] = f0;
              chosenCanonical[1] = f1;
              chosenCanonical[2] = f2;
              chosenCanonical[3] = f3;
              chosenCanonical[4] = f4;
              heap.tryPush(key, chosenCanonical, leafEval.score, combo.evaluator, leafVec);
            }
            state.reportProgress('searching');
          }
        };

        if (canPruneByBounds && lastGroup.chunks) {
          const chunks = lastGroup.chunks;
          for (let ci = 0; ci < chunks.length; ci++) {
            if (state.aborted) return;
            const chunk = chunks[ci];
            const cSup = chunk.superVec;
            for (let s = 0; s < statCount; s++) {
              boundVec[s] = curAcc[s] + cSup[s];
            }
            const chunkEval = combo.evaluator.evaluateStats(boundVec, boundConstraints);
            state.evaluated++;
            state.reportProgress('searching');
            if (state.aborted) return;
            if (!chunkEval.pass || (heap.size >= topK && chunkEval.score <= heap.minScore)) {
              state.pruned++;
              state.completedSpace += chunk.pieces.length;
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
        if (state.aborted) return;
        const item = pieces[i];
        const pVec = item.vec;

        if (canPruneByBounds && !singlePiece) {
          for (let s = 0; s < statCount; s++) {
            const nextVal = curAcc[s] + pVec[s];
            nextAcc[s] = nextVal;
            boundVec[s] = nextVal + nextSuffix[s];
          }
          const boundEval = combo.evaluator.evaluateStats(boundVec, boundConstraints);
          state.evaluated++;
          state.reportProgress('searching');
          if (state.aborted) return;
          if (!boundEval.pass || (heap.size >= topK && boundEval.score <= heap.minScore)) {
            state.pruned++;
            state.completedSpace += stage2SuffixLeaves[depth + 1];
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
    if (state.aborted) break;
  }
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
    recordIds: request.recordIds,
    candidateSets: request.candidateSets,
    forceCritMode: request.forceCritMode,
    panelConstraintMode: request.panelConstraintMode,
    actorOverrides: request.actorOverrides,
  });
  if (!handle) {
    return makeResult('unsupported', [], 0, 0, 0, false, '当前目标伤害记录暂不支持快速圣遗物优化。');
  }
  if (request.shouldAbort?.()) {
    return makeResult('aborted', [], 0, 0, 0, handle.hasNonMonotonicWarning, '优化已取消。');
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

  const patternResult = buildCandidatePatterns(
    handle,
    bySlot,
    request.setConstraint,
    statConstraints,
    searchMode,
    prefilterLimit,
    request.shouldAbort,
  );
  if (!patternResult.ok) {
    return makeResult(patternResult.status, [], 0, 0, 0, hasNonMonotonicWarning, patternResult.message);
  }

  const candidatePatterns = patternResult.patterns;
  const patternCount = candidatePatterns.length;
  const heap = new TopKMinHeap(topK);
  let totalSpace = 0;
  for (let i = 0; i < candidatePatterns.length; i++) {
    totalSpace += candidatePatterns[i].totalLeaves;
  }

  const state: BoundSearchState = {
    topK,
    statCount,
    canPruneByBounds,
    boundConstraints,
    heap,
    evaluated: 0,
    pruned: 0,
    aborted: false,
    completedSpace: 0,
    reportProgress(phase: string, force = false): void {
      if (!force && (this.evaluated & PROGRESS_INTERVAL_MASK) !== 0) return;
      if (request.onProgress) {
        const ratio = totalSpace > 0 ? Math.min(1, this.completedSpace / totalSpace) : 1;
        request.onProgress({
          evaluated: this.evaluated,
          pruned: this.pruned,
          estimatedTotal: totalSpace,
          ratio,
          bestScore: heap.bestScore > -Infinity ? heap.bestScore : 0,
          phase,
        });
      }
      if (!force && request.shouldAbort?.()) {
        this.aborted = true;
      }
    },
  };

  const survivingPatterns = precheckPatternUpperBounds(candidatePatterns, state);
  if (state.aborted) {
    return makeResult('aborted', heap.toSortedDescending(), state.evaluated, state.pruned, patternCount, hasNonMonotonicWarning, '优化已取消。');
  }
  if (survivingPatterns.length === 0) {
    return makeResult('infeasible', [], state.evaluated, state.pruned, patternCount, hasNonMonotonicWarning, '没有任何套装组合满足面板下限约束。');
  }

  const scratch: SearchScratch = {
    leafVec: new Float64Array(statCount),
    boundVec: new Float64Array(statCount),
    accBuffers: Array.from({ length: 6 }, () => new Float64Array(statCount)),
    stage2SuffixSuper: Array.from({ length: 6 }, () => new Float64Array(statCount)),
    stage2SuffixLeaves: new Float64Array(6),
    chosenCanonical: new Array(5),
    canonicalPieceBuffer: new Array(5),
    globalEvaluatedKeys: new Set<string>(),
  };

  runWarmStart(survivingPatterns, heap, statConstraints, scratch, state);
  if (state.aborted) {
    return makeResult('aborted', heap.toSortedDescending(), state.evaluated, state.pruned, patternCount, hasNonMonotonicWarning, '优化已取消。');
  }

  const comboAllowedMainTuples = pruneComboMainStatTuples(survivingPatterns, state);
  if (state.aborted) {
    return makeResult('aborted', heap.toSortedDescending(), state.evaluated, state.pruned, patternCount, hasNonMonotonicWarning, '优化已取消。');
  }

  const allTightSubPatterns = collectTightSubPatterns(survivingPatterns, comboAllowedMainTuples, scratch.boundVec, state);
  if (state.aborted) {
    return makeResult('aborted', heap.toSortedDescending(), state.evaluated, state.pruned, patternCount, hasNonMonotonicWarning, '优化已取消。');
  }

  runPieceLevelBnb(allTightSubPatterns, heap, statConstraints, totalSpace, scratch, state);
  if (state.aborted) {
    return makeResult('aborted', heap.toSortedDescending(), state.evaluated, state.pruned, patternCount, hasNonMonotonicWarning, '优化已取消。');
  }

  const candidates = heap.toSortedDescending();
  state.reportProgress('completed', true);

  if (candidates.length === 0) {
    return makeResult('infeasible', [], state.evaluated, state.pruned, patternCount, hasNonMonotonicWarning, '未找到满足全部条件的有效圣遗物组合。');
  }

  const warningMessage = hasNonMonotonicWarning
    ? searchMode === 'exact-bnb'
      ? '检测到非单调效果，已自动关闭上界剪枝以保证精确搜索结果。'
      : '检测到非单调效果，当前使用启发式预筛模式运行。'
    : undefined;

  return makeResult('completed', candidates, state.evaluated, state.pruned, patternCount, hasNonMonotonicWarning, warningMessage);
}
