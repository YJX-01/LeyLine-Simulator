import type { StatKey } from '@leyline/schema';
import type {
  FastArtifactPiece,
  FastEvaluatorHandle,
  OptimizerStatConstraints,
} from '../fast-evaluator';
import { computePhysicalCombo, rankAndPrefilterPieces } from './heuristic';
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
} from './types';
import { computeSuperVector } from './upper-bound';

export type PatternBuildResult =
  | { ok: true; patterns: SearchPattern[] }
  | { ok: false; status: 'infeasible' | 'unsupported'; message: string };

export function countSets(pieces: readonly FastArtifactPiece[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (let i = 0; i < pieces.length; i++) {
    const setId = pieces[i].setId;
    counts[setId] = (counts[setId] ?? 0) + 1;
  }
  return counts;
}

export function makeComboKey(pieces: readonly FastArtifactPiece[]): string {
  return `${pieces[0].id}\0${pieces[1].id}\0${pieces[2].id}\0${pieces[3].id}\0${pieces[4].id}`;
}

export function relaxConstraintsForBound(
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

export function buildCandidatePatterns(
  handle: FastEvaluatorHandle,
  bySlot: PreparedPiece[][],
  setConstraint: OptimizerSetConstraint,
  statConstraints: OptimizerStatConstraints | undefined,
  searchMode: OptimizerSearchMode,
  prefilterLimit: number,
): PatternBuildResult {
  const statCount = handle.statKeys.length;
  const candidatePatterns: SearchPattern[] = [];
  let supportedCombos = 0;

  if (setConstraint.mode === 'set4') {
    const setId = setConstraint.setId;
    const combo = computePhysicalCombo(handle, { [setId]: 4 }, `set4:${setId}`, statConstraints);
    if (!combo) {
      return { ok: false, status: 'unsupported', message: `套装 ${setId} 缺少定义或不支持四件套。` };
    }
    supportedCombos++;
    candidatePatterns.push(
      ...generateSet4Patterns(combo, bySlot, setId, statCount, searchMode, prefilterLimit),
    );
  } else {
    const rawPairs = setConstraint.pairs;
    if (rawPairs.length === 0) {
      return { ok: false, status: 'infeasible', message: '未指定任何 2+2 套装组合。' };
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
      return { ok: false, status: 'unsupported', message: '所选 2+2 套装组合均不支持或缺少套装定义。' };
    }
  }

  if (candidatePatterns.length === 0) {
    return { ok: false, status: 'infeasible', message: '背包圣遗物不足以构成满足套装要求的五件组合。' };
  }

  return { ok: true, patterns: candidatePatterns };
}
