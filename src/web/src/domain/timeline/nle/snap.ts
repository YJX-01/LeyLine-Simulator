import type { Project } from '@leyline/schema';
import {
  clampFps,
  clampScale,
  clampTimeMs,
  frameToMs,
  TIMELINE_MAX_MS,
  type TimeUnit,
} from '../actions/timeline-scale';
import type { TimelineProjection } from '../projection/tracks';
import { collectDerivedDescendantRecordIds } from './grouping';
import {
  isEditableLayer,
  recordLayerOf,
  type EditableLayerId,
  type FocusLayerId,
  type TimelineLayerId,
} from './layers';

export type SemanticSnapKind =
  | 'playhead'
  | 'marker'
  | 'action-edge'
  | 'cooldown-ready'
  | 'damage'
  | 'buff-edge'
  | 'energy'
  | 'state-edge'
  | 'enemy-edge'
  | 'aura-edge'
  | 'origin';

export type SnapKind = SemanticSnapKind | 'grid' | 'exact';

export interface SnapTarget {
  timeMs: number;
  kind: SemanticSnapKind;
  sourceId?: string;
  actorId?: string;
  label?: string;
}

export interface SnapGuide {
  timeMs: number;
  kind: Exclude<SnapKind, 'exact'>;
  label?: string;
}

export interface CollectSnapTargetsOptions {
  projection: TimelineProjection;
  visibleLayers: Readonly<Record<TimelineLayerId, boolean>>;
  collapsedActors?: Readonly<Record<string, boolean>>;
  focusLayer?: FocusLayerId;
  /** Pass undefined when moving the playhead itself so it never self-snaps. */
  cursorMs?: number;
  markers?: readonly { id: string; timeMs: number; label: string }[];
  excludeIds?: ReadonlySet<string>;
  includeOrigin?: boolean;
}

export interface SnapPointOptions {
  bypass?: boolean;
  unit: TimeUnit;
  fps: number;
  scalePxPerSec: number;
  targets: readonly SnapTarget[];
  gridTicksMs?: readonly number[];
  activeActorId?: string;
  thresholdPx?: number;
  gridThresholdPx?: number;
  maxThresholdMs?: number;
  maxGridThresholdMs?: number;
  previousSnapMs?: number | null;
  minMs?: number;
  maxMs?: number;
}

export interface SnapPointResult {
  timeMs: number;
  snappedTo: SnapKind;
  label?: string;
  targetId?: string;
  guides: SnapGuide[];
}

export interface SnapRangeOptions extends Omit<SnapPointOptions, 'minMs' | 'maxMs'> {
  baseStartMs: number;
  baseEndMs: number;
  rawDeltaMs: number;
  minStartMs?: number;
  maxEndMs?: number;
}

export interface SnapRangeResult {
  deltaMs: number;
  startMs: number;
  endMs: number;
  snappedTo: SnapKind;
  snappedAnchor: 'start' | 'end' | null;
  guideMs: number | null;
  label?: string;
  targetId?: string;
  guides: SnapGuide[];
}

const DEFAULT_SEMANTIC_THRESHOLD_PX = 9;
const DEFAULT_GRID_THRESHOLD_PX = 5;
const DEFAULT_MAX_SEMANTIC_MS = 160;
const DEFAULT_MAX_GRID_MS = 80;
const HYSTERESIS_SEMANTIC_PX = 2.5;
const HYSTERESIS_GRID_PX = 1.5;

const SUB_TRACK_PRIORITY: readonly TimelineLayerId[] = ['action', 'damage', 'buffs', 'energy', 'state'];

const SNAP_KIND_BONUS_PX: Readonly<Record<SemanticSnapKind, number>> = {
  origin: -1.6,
  playhead: -1.6,
  marker: -1.5,
  'action-edge': -1.2,
  'cooldown-ready': -1.0,
  'buff-edge': -0.9,
  damage: -0.9,
  energy: -0.9,
  'state-edge': -0.9,
  'enemy-edge': -0.9,
  'aura-edge': -0.9,
};

const SAME_ACTOR_BONUS_PX = -0.35;
const GRID_PENALTY_PX = 1.8;
const STICKY_BONUS_PX = -0.6;
const START_ANCHOR_TIE_BONUS_PX = -0.15;

export function freePlacementMs(rawMs: number, unit: TimeUnit, fps: number, bypass = false): number {
  const exact = clampTimeMs(rawMs);
  if (bypass || unit === 'ms') return exact;
  if (unit === 'frame') {
    const safeFps = clampFps(fps);
    const frame = Math.round((exact * safeFps) / 1000);
    return frameToMs(frame, safeFps);
  }
  return clampTimeMs(Math.round(exact / 10) * 10);
}

function visibleSubTrackIdsForActor(
  actorId: string,
  visibleLayers: Readonly<Record<TimelineLayerId, boolean>>,
  collapsedActors?: Readonly<Record<string, boolean>>,
  focusLayer?: FocusLayerId,
): Set<TimelineLayerId> {
  const enabled = SUB_TRACK_PRIORITY.filter(layer => visibleLayers[layer]);
  if (!enabled.length) return new Set();
  if (collapsedActors?.[actorId]) {
    const focused = focusLayer && enabled.includes(focusLayer) ? focusLayer : enabled[0];
    return new Set([focused]);
  }
  return new Set(enabled);
}

export function collectTimelineSnapTargets(options: CollectSnapTargetsOptions): SnapTarget[] {
  const {
    projection,
    visibleLayers,
    collapsedActors,
    focusLayer,
    cursorMs,
    markers,
    excludeIds,
    includeOrigin = true,
  } = options;
  const targets: SnapTarget[] = [];

  if (includeOrigin) {
    targets.push({ timeMs: 0, kind: 'origin', label: '轴起点' });
  }

  if (cursorMs !== undefined && Number.isFinite(cursorMs)) {
    targets.push({ timeMs: clampTimeMs(cursorMs), kind: 'playhead', label: '播放头' });
  }

  if (markers?.length) {
    for (const marker of markers) {
      if (excludeIds?.has(marker.id)) continue;
      targets.push({
        timeMs: clampTimeMs(marker.timeMs),
        kind: 'marker',
        sourceId: marker.id,
        label: marker.label || '标记',
      });
    }
  }

  if (visibleLayers.monster) {
    for (const seg of projection.enemySegments) {
      if (seg.isBase) continue;
      const id = seg.segmentId ?? seg.id;
      if (excludeIds?.has(id)) continue;
      targets.push({ timeMs: clampTimeMs(seg.startMs), kind: 'enemy-edge', sourceId: id, label: '抗性起点' });
      targets.push({ timeMs: clampTimeMs(seg.endMs), kind: 'enemy-edge', sourceId: id, label: '抗性末尾' });
    }
  }

  if (visibleLayers.buffs) {
    for (const bar of projection.globalBuffs) {
      if (bar.permanent) continue;
      const id = bar.recordId ?? bar.id;
      if (excludeIds?.has(id)) continue;
      targets.push({ timeMs: clampTimeMs(bar.startMs), kind: 'buff-edge', sourceId: id, label: '增益起点' });
      targets.push({ timeMs: clampTimeMs(bar.endMs), kind: 'buff-edge', sourceId: id, label: '增益末尾' });
    }
  }

  if (visibleLayers.auras) {
    for (const aura of projection.auraItems) {
      if (excludeIds?.has(aura.id)) continue;
      targets.push({ timeMs: clampTimeMs(aura.startMs), kind: 'aura-edge', sourceId: aura.id, actorId: aura.actorId, label: '附着起点' });
      targets.push({ timeMs: clampTimeMs(aura.endMs), kind: 'aura-edge', sourceId: aura.id, actorId: aura.actorId, label: '附着末尾' });
    }
  }

  for (const [actorId, lane] of projection.byActor.entries()) {
    const shown = visibleSubTrackIdsForActor(actorId, visibleLayers, collapsedActors, focusLayer);
    if (!shown.size) continue;

    if (shown.has('action')) {
      for (const clip of lane.actions) {
        if (excludeIds?.has(clip.id)) continue;
        const startMs = clampTimeMs(clip.timeMs);
        const endMs = clampTimeMs(clip.timeMs + Math.max(1, clip.windupMs));
        const name = clip.shortLabel || '动作';
        targets.push({ timeMs: startMs, kind: 'action-edge', sourceId: clip.id, actorId, label: `${name}起点` });
        if (endMs > startMs) {
          targets.push({ timeMs: endMs, kind: 'action-edge', sourceId: clip.id, actorId, label: `${name}末尾` });
        }
        if (clip.cooldownReadyMs !== undefined && clip.cooldownReadyMs > startMs) {
          const cdLabel = clip.kind === 'skill' ? 'E冷却就绪' : clip.kind === 'burst' ? 'Q冷却就绪' : `${name}冷却就绪`;
          targets.push({
            timeMs: clampTimeMs(clip.cooldownReadyMs),
            kind: 'cooldown-ready',
            sourceId: clip.id,
            actorId,
            label: cdLabel,
          });
        }
      }
    }

    if (shown.has('damage')) {
      for (const clip of lane.damages) {
        if (excludeIds?.has(clip.id)) continue;
        targets.push({ timeMs: clampTimeMs(clip.timeMs), kind: 'damage', sourceId: clip.id, actorId, label: '伤害点' });
      }
    }

    if (shown.has('buffs')) {
      for (const bar of lane.buffs) {
        if (bar.permanent) continue;
        const id = bar.recordId ?? bar.id;
        if (excludeIds?.has(id)) continue;
        targets.push({ timeMs: clampTimeMs(bar.startMs), kind: 'buff-edge', sourceId: id, actorId, label: '增益起点' });
        targets.push({ timeMs: clampTimeMs(bar.endMs), kind: 'buff-edge', sourceId: id, actorId, label: '增益末尾' });
      }
    }

    if (shown.has('energy')) {
      for (const item of lane.energyItems) {
        if (excludeIds?.has(item.id)) continue;
        targets.push({ timeMs: clampTimeMs(item.timeMs), kind: 'energy', sourceId: item.id, actorId, label: '充能点' });
      }
    }

    if (shown.has('state')) {
      for (const item of lane.states) {
        const id = item.overrideId ?? item.id;
        if (excludeIds?.has(item.id) || excludeIds?.has(id)) continue;
        targets.push({ timeMs: clampTimeMs(item.startMs), kind: 'state-edge', sourceId: id, actorId, label: `${item.stateLabel}起点` });
        if (!item.openEnded) {
          targets.push({ timeMs: clampTimeMs(item.endMs), kind: 'state-edge', sourceId: id, actorId, label: `${item.stateLabel}末尾` });
        }
      }
    }
  }

  return targets;
}

export function collectDragGroupIds(
  project: Project,
  seedIds: readonly string[],
  lockedLayers?: Readonly<Record<EditableLayerId, boolean>>,
): { excludeIds: Set<string>; previewIds: Set<string> } {
  const seedSet = new Set(seedIds);
  const recordDescendantIds = collectDerivedDescendantRecordIds(project.timeline, seedSet);
  const excludeIds = new Set<string>(seedSet);
  const previewIds = new Set<string>();

  for (const id of recordDescendantIds) {
    excludeIds.add(id);
  }
  for (const buff of project.buffs ?? []) {
    if (seedSet.has(buff.id) || (buff.parentId !== undefined && recordDescendantIds.has(buff.parentId))) {
      excludeIds.add(buff.id);
    }
  }

  for (const record of project.timeline) {
    if (!excludeIds.has(record.id)) continue;
    const layer = recordLayerOf(record);
    if (!lockedLayers || !isEditableLayer(layer) || !lockedLayers[layer]) {
      previewIds.add(record.id);
    }
  }
  for (const buff of project.buffs ?? []) {
    if (!excludeIds.has(buff.id)) continue;
    if (!lockedLayers?.buffs) {
      previewIds.add(buff.id);
    }
  }

  return { excludeIds, previewIds };
}

interface ScoredCandidate {
  timeMs: number;
  kind: Exclude<SnapKind, 'exact'>;
  scorePx: number;
  distMs: number;
  label?: string;
  sourceId?: string;
}

function evaluateBestCandidate(
  rawMs: number,
  options: SnapPointOptions,
  minMs: number,
  maxMs: number,
): ScoredCandidate | null {
  const safeScale = clampScale(options.scalePxPerSec);
  const thresholdPx = options.thresholdPx ?? DEFAULT_SEMANTIC_THRESHOLD_PX;
  const gridThresholdPx = options.gridThresholdPx ?? DEFAULT_GRID_THRESHOLD_PX;
  const maxSemanticMs = options.maxThresholdMs ?? DEFAULT_MAX_SEMANTIC_MS;
  const maxGridMs = options.maxGridThresholdMs ?? DEFAULT_MAX_GRID_MS;

  const baseSemanticMs = Math.max(12, Math.min(maxSemanticMs, Math.round((thresholdPx / safeScale) * 1000)));
  const stickySemanticMs = Math.max(
    baseSemanticMs,
    Math.min(maxSemanticMs + 40, Math.round(((thresholdPx + HYSTERESIS_SEMANTIC_PX) / safeScale) * 1000)),
  );
  const baseGridMs = Math.max(8, Math.min(maxGridMs, Math.round((gridThresholdPx / safeScale) * 1000)));
  const stickyGridMs = Math.max(
    baseGridMs,
    Math.min(maxGridMs + 24, Math.round(((gridThresholdPx + HYSTERESIS_GRID_PX) / safeScale) * 1000)),
  );

  let best: ScoredCandidate | null = null;
  const consider = (candidate: ScoredCandidate) => {
    if (
      !best
      || candidate.scorePx < best.scorePx - 1e-6
      || (Math.abs(candidate.scorePx - best.scorePx) <= 1e-6 && candidate.distMs < best.distMs)
    ) {
      best = candidate;
    }
  };

  for (const target of options.targets) {
    const timeMs = clampTimeMs(target.timeMs);
    if (timeMs < minMs || timeMs > maxMs) continue;
    const isSticky = options.previousSnapMs !== null && options.previousSnapMs !== undefined && timeMs === options.previousSnapMs;
    const distMs = Math.abs(rawMs - timeMs);
    const limitMs = isSticky ? stickySemanticMs : baseSemanticMs;
    if (distMs > limitMs) continue;

    const distPx = (distMs * safeScale) / 1000;
    let scorePx = distPx + SNAP_KIND_BONUS_PX[target.kind];
    if (options.activeActorId && target.actorId && target.actorId === options.activeActorId) {
      scorePx += SAME_ACTOR_BONUS_PX;
    }
    if (isSticky) scorePx += STICKY_BONUS_PX;
    consider({
      timeMs,
      kind: target.kind,
      scorePx,
      distMs,
      label: target.label,
      sourceId: target.sourceId,
    });
  }

  if (options.gridTicksMs?.length) {
    for (const tick of options.gridTicksMs) {
      const timeMs = clampTimeMs(tick);
      if (timeMs < minMs || timeMs > maxMs) continue;
      const isSticky = options.previousSnapMs !== null && options.previousSnapMs !== undefined && timeMs === options.previousSnapMs;
      const distMs = Math.abs(rawMs - timeMs);
      const limitMs = isSticky ? stickyGridMs : baseGridMs;
      if (distMs > limitMs) continue;

      const distPx = (distMs * safeScale) / 1000;
      const scorePx = distPx + GRID_PENALTY_PX + (isSticky ? STICKY_BONUS_PX : 0);
      consider({
        timeMs,
        kind: 'grid',
        scorePx,
        distMs,
        label: '刻度',
      });
    }
  }

  return best;
}

export function snapTimeMs(rawMs: number, options: SnapPointOptions): SnapPointResult {
  const minMs = clampTimeMs(options.minMs ?? 0);
  const maxMs = clampTimeMs(options.maxMs ?? TIMELINE_MAX_MS);
  const clampedRaw = Math.max(minMs, Math.min(maxMs, clampTimeMs(rawMs)));

  if (options.bypass) {
    return { timeMs: clampedRaw, snappedTo: 'exact', guides: [] };
  }

  const best = evaluateBestCandidate(clampedRaw, options, minMs, maxMs);
  if (best) {
    return {
      timeMs: best.timeMs,
      snappedTo: best.kind,
      label: best.label,
      targetId: best.sourceId,
      guides: [{ timeMs: best.timeMs, kind: best.kind, label: best.label }],
    };
  }

  const free = Math.max(minMs, Math.min(maxMs, freePlacementMs(clampedRaw, options.unit, options.fps, false)));
  return {
    timeMs: free,
    snappedTo: 'exact',
    guides: [],
  };
}

function findExactSemanticTarget(targets: readonly SnapTarget[], timeMs: number): SnapTarget | undefined {
  for (const target of targets) {
    if (Math.abs(clampTimeMs(target.timeMs) - timeMs) <= 1) return target;
  }
  return undefined;
}

export function snapRangeDeltaMs(options: SnapRangeOptions): SnapRangeResult {
  const baseStartMs = clampTimeMs(options.baseStartMs);
  const baseEndMs = Math.max(baseStartMs, clampTimeMs(options.baseEndMs));
  const spanMs = baseEndMs - baseStartMs;
  const minStartMs = clampTimeMs(options.minStartMs ?? 0);
  const maxEndMs = Math.max(minStartMs + spanMs, clampTimeMs(options.maxEndMs ?? TIMELINE_MAX_MS));
  const minDeltaMs = minStartMs - baseStartMs;
  const maxDeltaMs = maxEndMs - baseEndMs;
  const clampedRawDelta = Math.max(minDeltaMs, Math.min(maxDeltaMs, Math.round(options.rawDeltaMs)));

  if (options.bypass) {
    const startMs = baseStartMs + clampedRawDelta;
    return {
      deltaMs: clampedRawDelta,
      startMs,
      endMs: startMs + spanMs,
      snappedTo: 'exact',
      snappedAnchor: null,
      guideMs: null,
      guides: [],
    };
  }

  const rawStartMs = baseStartMs + clampedRawDelta;
  const startBest = evaluateBestCandidate(rawStartMs, options, minStartMs, maxEndMs - spanMs);

  let endBest: ScoredCandidate | null = null;
  if (spanMs > 0) {
    const rawEndMs = baseEndMs + clampedRawDelta;
    endBest = evaluateBestCandidate(rawEndMs, options, minStartMs + spanMs, maxEndMs);
  }

  let winner: { anchor: 'start' | 'end'; candidate: ScoredCandidate } | null = null;
  if (startBest && endBest) {
    const startScore = startBest.scorePx + START_ANCHOR_TIE_BONUS_PX;
    if (startScore <= endBest.scorePx) {
      winner = { anchor: 'start', candidate: startBest };
    } else {
      winner = { anchor: 'end', candidate: endBest };
    }
  } else if (startBest) {
    winner = { anchor: 'start', candidate: startBest };
  } else if (endBest) {
    winner = { anchor: 'end', candidate: endBest };
  }

  if (winner) {
    const deltaMs = winner.anchor === 'start'
      ? winner.candidate.timeMs - baseStartMs
      : winner.candidate.timeMs - baseEndMs;
    const startMs = baseStartMs + deltaMs;
    const endMs = baseEndMs + deltaMs;
    const guides: SnapGuide[] = [{
      timeMs: winner.candidate.timeMs,
      kind: winner.candidate.kind,
      label: winner.candidate.label,
    }];
    if (spanMs > 0) {
      const otherEdgeMs = winner.anchor === 'start' ? endMs : startMs;
      const otherMatch = findExactSemanticTarget(options.targets, otherEdgeMs);
      if (otherMatch && otherEdgeMs !== winner.candidate.timeMs) {
        guides.push({
          timeMs: otherEdgeMs,
          kind: otherMatch.kind,
          label: otherMatch.label,
        });
      }
    }
    return {
      deltaMs,
      startMs,
      endMs,
      snappedTo: winner.candidate.kind,
      snappedAnchor: winner.anchor,
      guideMs: winner.candidate.timeMs,
      label: winner.candidate.label,
      targetId: winner.candidate.sourceId,
      guides,
    };
  }

  const freeStart = Math.max(
    minStartMs,
    Math.min(maxEndMs - spanMs, freePlacementMs(rawStartMs, options.unit, options.fps, false)),
  );
  const deltaMs = freeStart - baseStartMs;
  return {
    deltaMs,
    startMs: freeStart,
    endMs: freeStart + spanMs,
    snappedTo: 'exact',
    snappedAnchor: null,
    guideMs: null,
    guides: [],
  };
}
