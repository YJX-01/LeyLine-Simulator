import {
  findBuildHit,
  resolveStateOverrideSpans,
  type DamagePoint,
  type Element,
  type Enemy,
  type EvaluationResult,
  type Project,
} from '@leyline/schema';
import { createDefaultEnemy } from '../../calculation/project/project-primitives';
import { calculatorHitElement } from '../../calculation/snapshot';

type TimelineRecord = Project['timeline'][number];

/** Return the recipient/trigger actor IDs responsible for a timeline damage record. */
export function getHitRecipientActorIds(record: TimelineRecord): string[] {
  if (record.damage) return [record.actor];
  if (record.reactionEvent) {
    if (record.reactionEvent.triggerActorId) return [record.reactionEvent.triggerActorId];
    const contributors = record.reactionEvent.contributors.map(entry => entry.actorId);
    return contributors.length ? contributors : [record.actor];
  }
  return [record.actor];
}

/** Resolve the effective enemy stats at `timeMs`, applying matching `enemySegments` overrides. */
export function resolveEffectiveEnemyAt(project: Project, timeMs: number): Enemy {
  const base = project.enemy ?? createDefaultEnemy(100);
  const seg = project.enemySegments?.find(item => item.startMs <= timeMs && timeMs < item.endMs);
  if (!seg) return base;
  return {
    level: base.level,
    defenseReduction: seg.defenseReduction ?? base.defenseReduction,
    defenseIgnore: base.defenseIgnore,
    resistances: { ...base.resistances, ...seg.resistances },
  };
}

/** Derive critical and expected headline damage totals from a single evaluated `DamagePoint`. */
export function computeDamageHeadlineTotals(
  point: DamagePoint | undefined,
  selected: ReturnType<typeof findBuildHit>,
): {
  criticalDamage: number | null;
  expectedDamage: number | null;
  evaluatedCritMode: 'critical' | 'noncritical' | 'expected' | null;
} {
  const val = point?.value;
  if (val == null || !Number.isFinite(val)) return { criticalDamage: null, expectedDamage: null, evaluatedCritMode: null };

  const real = point?.real;
  const output = real?.structured?.outputs[0];
  if (output?.computation.kind === 'bound-aggregate' && output.contributorIds.length > 1) {
    const isExpectedAggregate = (output.aggregation?.states.length ?? 0) > 1;
    return { criticalDamage: null, expectedDamage: isExpectedAggregate ? val : null, evaluatedCritMode: isExpectedAggregate ? 'expected' : null };
  }

  let evaluatedMode: 'critical' | 'noncritical' | 'expected' | null = null;
  let traceClampedRate: number | null = null;
  let traceCritRate: number | null = null;
  let traceCritDamage: number | null = null;
  for (const node of real?.structured?.trace ?? []) {
    if (node.nodeId === 'mode' && node.value?.kind === 'enum'
      && (node.value.value === 'critical' || node.value.value === 'noncritical' || node.value.value === 'expected')) {
      evaluatedMode = node.value.value;
    }
    if (node.value?.kind !== 'quantity' || !Number.isFinite(node.value.value)) continue;
    if (node.nodeId === 'clampedRate') traceClampedRate = node.value.value;
    else if (node.nodeId === 'critRate') traceCritRate = node.value.value;
    else if (node.nodeId === 'critDamage') traceCritDamage = node.value.value;
  }

  const activeCritMult = real?.parts.crit;
  const isFixedNonCrit = output?.family === 'transformative'
    && traceClampedRate === null && traceCritRate === null && traceCritDamage === null
    && (activeCritMult === 1 || activeCritMult == null);
  if (selected?.hit.critical === 'always' || isFixedNonCrit) {
    return { criticalDamage: val, expectedDamage: val, evaluatedCritMode: evaluatedMode };
  }

  if (activeCritMult != null && Number.isFinite(activeCritMult) && activeCritMult > 0) {
    const rawRate = traceClampedRate ?? traceCritRate ?? real?.panel.stats.critRate ?? null;
    const critRate = rawRate != null && Number.isFinite(rawRate) ? Math.max(0, Math.min(1, rawRate)) : null;
    const rawDmg = traceCritDamage ?? real?.panel.stats.critDamage ?? null;
    const critDamage = rawDmg != null && Number.isFinite(rawDmg) ? rawDmg : null;
    const nonCrit = val / activeCritMult;
    return {
      criticalDamage: evaluatedMode === 'critical' ? val : critDamage != null ? nonCrit * (1 + critDamage) : null,
      expectedDamage: evaluatedMode === 'expected' ? val : critRate != null && critDamage != null ? nonCrit * (1 + critRate * critDamage) : null,
      evaluatedCritMode: evaluatedMode,
    };
  }

  return {
    criticalDamage: evaluatedMode === 'critical' ? val : null,
    expectedDamage: evaluatedMode !== 'critical' ? val : null,
    evaluatedCritMode: evaluatedMode,
  };
}

/** Read a boolean state-machine track value at `timeMs`, preferring explicit `stateOverrides`. */
export function readStateTrackBooleanAt(
  project: Project,
  result: EvaluationResult | undefined,
  actorId: string,
  stateKey: string,
  timeMs: number,
): boolean | undefined {
  const actorOverrides = (project.stateOverrides ?? []).filter(entry => entry.actor === actorId && entry.stateKey === stateKey);
  const matchedOverride = resolveStateOverrideSpans(actorOverrides, Math.max(timeMs + 1, 600_000))
    .find(span => span.startMs <= timeMs && timeMs < span.endMs);
  if (matchedOverride?.override.value.kind === 'boolean') return matchedOverride.override.value.value;
  const run = result?.actionStateRuns?.find(entry => entry.actorId === actorId);
  const matchedSeg = run?.segments?.find(seg => seg.stateKey === stateKey && seg.startMs <= timeMs && (seg.endMs === null || timeMs < seg.endMs));
  return matchedSeg?.value?.kind === 'boolean' ? matchedSeg.value.value : undefined;
}

const compareTimelineOrder = (a: TimelineRecord, b: TimelineRecord) =>
  a.timeMs - b.timeMs || a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Collect only explicit damage records (`kind === 'damage'`) from a selection of timeline IDs. */
export function resolveSelectedDamageRecordIds(project: Project, selectedIds: readonly string[]): string[] {
  if (!selectedIds.length) return [];
  const idSet = new Set(selectedIds);
  return project.timeline.filter(r => r.kind === 'damage' && idSet.has(r.id)).sort(compareTimelineOrder).map(r => r.id);
}

/** Collect all damage records (`kind === 'damage'`) whose timestamps fall inside `[startMs, endMs]`. */
export function resolveDamageRecordIdsInRange(
  project: Project,
  range: { startMs: number; endMs: number } | null | undefined,
): string[] {
  if (!range || !Number.isFinite(range.startMs) || !Number.isFinite(range.endMs)) return [];
  const startMs = Math.min(range.startMs, range.endMs);
  const endMs = Math.max(range.startMs, range.endMs);
  if (endMs <= startMs) return [];
  return project.timeline
    .filter(r => r.kind === 'damage' && r.timeMs >= startMs && r.timeMs <= endMs)
    .sort(compareTimelineOrder)
    .map(r => r.id);
}

/** Pure, label-free multi-hit expected damage, DPS, and actor/skill/element/reaction aggregation. */
export function summarizeTimelineDamageCore(
  project: Project,
  result: EvaluationResult | undefined,
  recordIds: readonly string[],
  options?: { timeRange?: { startMs: number; endMs: number } | null },
) {
  type Bucket = { key: string; actorId?: string; element?: Element; hitCount: number; knownCount: number; expectedDamage: number; share: number };
  const idSet = new Set(recordIds);
  const records = project.timeline.filter(r => r.kind === 'damage' && idSet.has(r.id)).sort(compareTimelineOrder);
  const actorMap = new Map(project.candidate.actors.map(actor => [actor.id, actor]));
  const pointMap = new Map((result?.points ?? []).map(point => [point.id, point]));
  const byActorMap = new Map<string, Bucket>();
  const bySkillMap = new Map<string, Bucket>();
  const byElementMap = new Map<string, Bucket>();
  const byReactionMap = new Map<string, Bucket>();
  const rawHits: {
    recordId: string;
    timeMs: number;
    actorId: string;
    skillId: string;
    skillKey: string;
    element?: Element;
    reactionKey: string;
    expectedDamage: number | null;
    evaluatedCritMode: 'critical' | 'noncritical' | 'expected' | null;
  }[] = [];

  const addHit = (map: Map<string, Bucket>, key: string, meta: Pick<Bucket, 'actorId' | 'element'>, expected: number | null) => {
    let row = map.get(key);
    if (!row) {
      row = { key, ...meta, hitCount: 0, knownCount: 0, expectedDamage: 0, share: 0 };
      map.set(key, row);
    }
    row.hitCount++;
    if (expected !== null && Number.isFinite(expected)) {
      row.knownCount++;
      row.expectedDamage += expected;
    }
  };
  const finalize = (map: Map<string, Bucket>, total: number) => [...map.values()]
    .map(row => ({ ...row, share: total > 0 ? row.expectedDamage / total : 0 }))
    .sort((a, b) => b.expectedDamage - a.expectedDamage || b.hitCount - a.hitCount || a.key.localeCompare(b.key));

  let knownCount = 0;
  let totalExpectedDamage = 0;
  for (const record of records) {
    const primaryActorId = getHitRecipientActorIds(record)[0] ?? record.actor;
    const actor = actorMap.get(primaryActorId);
    const actorElement = actor?.build?.character.identity.element ?? actor?.element;
    const point = pointMap.get(record.id);
    const selected = record.damage ? findBuildHit(actor?.build, record.damage.hit) : undefined;
    const headline = computeDamageHeadlineTotals(point, selected);
    const expected = headline.expectedDamage ?? (point?.value != null && Number.isFinite(point.value) ? point.value : null);
    const finiteExpected = expected !== null && Number.isFinite(expected) ? expected : null;

    const resolvedElement: Element | undefined = record.reactionEvent?.element
      ?? (record.damage && selected ? calculatorHitElement(project, record.damage, selected, record.actor, record.timeMs, record.id) : undefined)
      ?? selected?.hit.element
      ?? actorElement;

    let reactionKey = 'direct';
    if (record.reactionEvent) {
      reactionKey = record.reactionEvent.family;
    } else if (record.damage?.reaction && record.damage.reaction !== 'none') {
      reactionKey = typeof record.damage.reaction === 'string' ? record.damage.reaction : record.damage.reaction.type;
    } else {
      const outputFamily = point?.real?.structured?.outputs[0]?.family;
      if (outputFamily && outputFamily !== 'ordinary' && outputFamily !== 'resistance-only') reactionKey = outputFamily;
    }

    const skillId = selected?.talent?.id ?? record.damage?.hit.hitId ?? record.reactionEvent?.family ?? record.sceneHit?.scene.id ?? record.id;
    const skillKey = `${primaryActorId}|${skillId}`;
    const elementKey = resolvedElement ?? 'physical';

    addHit(byActorMap, primaryActorId, { actorId: primaryActorId, ...(actorElement ? { element: actorElement } : {}) }, finiteExpected);
    addHit(bySkillMap, skillKey, { actorId: primaryActorId, ...(resolvedElement ? { element: resolvedElement } : {}) }, finiteExpected);
    addHit(byElementMap, elementKey, { element: elementKey }, finiteExpected);
    addHit(byReactionMap, reactionKey, { ...(resolvedElement ? { element: resolvedElement } : {}) }, finiteExpected);

    if (finiteExpected !== null) {
      knownCount++;
      totalExpectedDamage += finiteExpected;
    }
    rawHits.push({
      recordId: record.id,
      timeMs: record.timeMs,
      actorId: primaryActorId,
      skillId,
      skillKey,
      ...(resolvedElement ? { element: resolvedElement } : {}),
      reactionKey,
      expectedDamage: finiteExpected,
      evaluatedCritMode: headline.evaluatedCritMode,
    });
  }

  const explicitRange = options?.timeRange && options.timeRange.endMs > options.timeRange.startMs ? options.timeRange : null;
  const startMs = explicitRange ? explicitRange.startMs : (records.length ? records[0].timeMs : null);
  const endMs = explicitRange ? explicitRange.endMs : (records.length ? records[records.length - 1].timeMs : null);
  const durationMs = startMs !== null && endMs !== null && Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs
    ? endMs - startMs
    : null;
  const dps = durationMs !== null && knownCount > 0 ? totalExpectedDamage / (durationMs / 1000) : null;

  return {
    recordIds: records.map(r => r.id),
    hitCount: records.length,
    knownCount,
    totalExpectedDamage,
    startMs,
    endMs,
    durationMs,
    dps,
    byActor: finalize(byActorMap, totalExpectedDamage),
    bySkill: finalize(bySkillMap, totalExpectedDamage),
    byElement: finalize(byElementMap, totalExpectedDamage),
    byReaction: finalize(byReactionMap, totalExpectedDamage),
    hits: rawHits.map(item => ({
      ...item,
      share: item.expectedDamage !== null && totalExpectedDamage > 0 ? item.expectedDamage / totalExpectedDamage : 0,
    })),
  };
}
