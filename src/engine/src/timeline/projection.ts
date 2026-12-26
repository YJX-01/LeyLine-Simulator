import {
  createFieldPresenceReader,
  createTalentRankReader,
  findBuildHit,
  resolveStateOverrideSpans,
  talentParameterAt,
  type ActionKind,
  type CancelActionKind,
  type DamagePoint,
  type Element,
  type Enemy,
  type EvaluationResult,
  type Project,
  type TimingSource,
} from '@leyline/schema';
import {
  inferActionKind,
  mergeActionVariantSpec,
  resolveCharacterActionDef,
} from '../calculation/project/actions';
import { createDefaultEnemy } from '../calculation/project/project-primitives';
import { calculatorHitElement } from '../calculation/snapshot';
import { resolveActionTiming } from './timing';

// ---------------------------------------------------------------------------
// Schedule, energy, on-field & cooldown projection
// ---------------------------------------------------------------------------

export interface ProjectedEnergyPoint {
  timeMs: number;
  energy: number;
  maxEnergy: number;
  ratio: number;
  warning?: string;
}

interface ActionTimingEstimate {
  kind: ActionKind;
  windupMs: number;
  activeMs: number;
  cooldownMs: number;
  cooldownStartOffsetMs: number;
  estimated: boolean;
  timingSource: TimingSource;
  gapReason?: string;
}

/** Read an actor's burst energy capacity parameter (0 for special/no-energy bursts, undefined if unavailable). */
export function readActorEnergyCapacity(
  project: Project,
  actor: Project['candidate']['actors'][number] | undefined,
): number | undefined {
  const burst = actor?.build?.character.talents.find(talent => talent.category === 'burst');
  if (!actor?.build || !burst || burst.energyCapacity === undefined) return undefined;
  if (burst.energyCapacity === 0) return 0;
  const reader = createTalentRankReader(project.candidate.actors);
  const rank = reader(actor.build, 'burst');
  const val = talentParameterAt(burst, burst.energyCapacity.parameter, rank);
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

/** Return the actor's burst energy capacity with a 60-energy fallback when metadata omits a positive capacity. */
export function actorBurstCapacity(project: Project, actor: Project['candidate']['actors'][number]): number {
  const cap = readActorEnergyCapacity(project, actor);
  if (cap === 0) return 0;
  return cap !== undefined && cap > 0 ? cap : 60;
}

/** Derive sorted energy curve samples for one actor from explicit `currentEnergy` timeline facts. */
export function buildActorEnergySeries(
  actorId: string,
  maxEnergy: number,
  sortedTimeline: readonly Project['timeline'][number][],
): { energyCurve: ProjectedEnergyPoint[]; energyWarnings: { timeMs: number; label: string }[] } {
  const samples: ProjectedEnergyPoint[] = [];
  const cap = Math.max(1, maxEnergy);

  for (const record of sortedTimeline) {
    if (record.actor === actorId && record.facts?.currentEnergy?.value?.kind === 'quantity') {
      const energy = record.facts.currentEnergy.value.value;
      samples.push({
        timeMs: record.timeMs,
        energy,
        maxEnergy: cap,
        ratio: Math.max(0, Math.min(1, energy / cap)),
      });
    }
  }
  samples.sort((a, b) => a.timeMs - b.timeMs);
  return { energyCurve: samples, energyWarnings: [] };
}

const DEFAULT_SWAP_INTERVAL_MS = 200;

export interface OnFieldResolver {
  readonly boundaryTimesMs: readonly number[];
  resolveAt(timeMs: number, record?: Project['timeline'][number]): {
    actorId: string | undefined;
    source: 'switch' | 'interval' | 'default' | 'override' | 'none';
  };
}

/**
 * Unified on-field resolver shared by timeline spans and swap derivation.
 * Respects explicit `true`, `false`, `null` (unknown) vs missing records from `createFieldPresenceReader`.
 */
export function createOnFieldResolver(project: Project): OnFieldResolver {
  const actors = project.candidate.actors;
  const reader = createFieldPresenceReader(project);

  const switches = project.timeline
    .filter(record => Boolean(record.fieldSwitch))
    .sort((a, b) => a.timeMs - b.timeMs || a.order - b.order || a.id.localeCompare(b.id));

  const boundarySet = new Set<number>([0]);
  for (const record of switches) {
    if (record.timeMs >= 0) {
      boundarySet.add(record.timeMs);
    }
  }
  const boundaryTimesMs = [...boundarySet].sort((a, b) => a - b);

  function resolveAt(timeMs: number, record?: Project['timeline'][number]) {
    for (const actor of actors) {
      const reading = reader(
        actor.id,
        timeMs,
        record?.order,
        false,
        record?.damage?.facts ?? record?.reactionEvent?.facts,
      );
      if (reading?.value === true) return { actorId: actor.id, source: reading.source };
    }
    return { actorId: undefined, source: 'none' as const };
  }

  return { boundaryTimesMs, resolveAt };
}

/** Infer which actor is on field at `timeMs` using a cached or fresh `OnFieldResolver`. */
export function inferOnFieldActorAt(
  project: Project,
  timeMs: number,
  cachedResolver?: OnFieldResolver,
): string | undefined {
  const resolver = cachedResolver ?? createOnFieldResolver(project);
  return resolver.resolveAt(timeMs).actorId;
}

const DETAIL_PARAM_RE = /\{(param\d+)(?::[^}]*)?\}/g;
const GENERIC_COOLDOWN_LABELS = new Set([
  '冷却时间',
  '技能冷却',
  '技能冷却时间',
  '点按冷却时间',
  '长按冷却时间',
  '基础冷却时间',
  '最大蓄力冷却时间',
  '持续时间耗尽冷却时间',
]);

function extractDetailParamIds(template: string): string[] {
  const ids: string[] = [];
  for (const match of template.matchAll(DETAIL_PARAM_RE)) {
    if (match[1]) {
      ids.push(match[1]);
    }
  }
  return ids;
}

function isPrimaryCooldownDetailLabel(label: string): boolean {
  if (!label.includes('冷却')) return false;
  if (/间隔|协同|流涌之刃|灵息之刺/.test(label)) return false;
  return true;
}

function firstParamOf(
  details: readonly { label: string; template: string }[],
  match: (label: string) => boolean,
): string | undefined {
  const hit = details.find(entry => match(entry.label));
  return hit ? extractDetailParamIds(hit.template)[0] : undefined;
}

function resolveTalentCooldownParameterId(
  talent: { cooldownParameter?: string; details?: readonly { label: string; template: string }[] },
  variant?: string,
  actionId?: string,
): string | undefined {
  const details = (talent.details ?? []).filter(entry => isPrimaryCooldownDetailLabel(entry.label));
  const v = (variant ?? '').toLowerCase();
  const id = (actionId ?? '').toLowerCase();
  const isSpecial = v === 'special-skill'
    || v === 'special-burst'
    || v === 'mortuary-rite'
    || /(?:^|[._-])(special|mortuary-rite)(?:[._-]|$)/.test(id);
  const isHold1 = /(?:^|[-_.])hold-1(?:[-_.]|$)/.test(v) || /(?:^|[-_.])hold-1(?:[-_.]|$)/.test(id);
  const isHold = !isSpecial && (/(?:^|[-_.])hold(?:[-_.]|$)/.test(v) || /(?:^|[-_.])hold(?:[-_.]|$)/.test(id));

  if (isSpecial) {
    const param = firstParamOf(details, l => !GENERIC_COOLDOWN_LABELS.has(l.trim()));
    if (param) return param;
  }
  if (isHold) {
    const param = firstParamOf(details, l => /长按|最大蓄力|最大画幅/.test(l));
    if (param) return param;
    const multiDetail = details.find(entry => extractDetailParamIds(entry.template).length > 1);
    if (multiDetail) {
      const params = extractDetailParamIds(multiDetail.template);
      return isHold1 && params.length >= 3 ? params[1] : params[params.length - 1];
    }
  }
  return talent.cooldownParameter
    ?? firstParamOf(details, l => /点按冷却|基础冷却/.test(l))
    ?? firstParamOf(details, l => {
      const t = l.trim();
      return t === '技能冷却时间' || t === '技能冷却' || t === '冷却时间';
    })
    ?? firstParamOf(details, () => true);
}

/** Estimate windup, cooldown, and cooldown-start offset for a timeline action or field-switch record. */
export function estimateActionTiming(
  project: Project,
  record: Project['timeline'][number],
  customDurations?: Readonly<Record<string, number>>,
  nextKind?: CancelActionKind,
): ActionTimingEstimate {
  const override = record.durationOverrideMs ?? customDurations?.[record.id];
  if (record.fieldSwitch) {
    const swapMs = project.timing?.mode === 'optimal'
      ? 0
      : (project.timing?.delaysMs.swap ?? DEFAULT_SWAP_INTERVAL_MS);
    return {
      kind: 'swap',
      windupMs: override ?? Math.max(0, swapMs),
      activeMs: 0,
      cooldownMs: 0,
      cooldownStartOffsetMs: 0,
      estimated: false,
      timingSource: override !== undefined ? 'override' : 'measured',
    };
  }

  const actor = project.candidate.actors.find(entry => entry.id === record.actor);
  const build = actor?.build;
  const weaponType = build?.character.identity.weaponType;
  const talent = build?.character.talents.find(entry => entry.id === record.skillId);

  const activeMs = 0;
  let cooldownMs = 0;

  const actionState = project.actionStates?.find(state => state.actorId === record.actor);
  const preliminaryKind = inferActionKind({
    actionKind: record.actionKind,
    actionVariant: record.actionVariant,
    talentCategory: talent?.category,
  });
  const actionResolution = resolveCharacterActionDef(actionState?.actions.actions, {
    actionId: record.actionId,
    skillId: record.skillId,
    kind: preliminaryKind,
    variant: record.actionVariant,
    ascension: build?.ascension,
    constellation: build?.constellation,
  });
  const matchedAction = actionResolution.action;
  const effectiveVariant = actionResolution.variantKey ?? record.actionVariant;

  const kind = inferActionKind({
    actionKind: record.actionKind,
    actionVariant: effectiveVariant,
    talentCategory: talent?.category,
    actionDefKind: matchedAction?.kind,
  });

  const resolvedTalent = talent
    ?? (matchedAction?.skillId ? build?.character.talents.find(entry => entry.id === matchedAction.skillId) : undefined)
    ?? (kind === 'skill' || kind === 'burst'
      ? build?.character.talents.find(entry => entry.category === kind)
      : undefined);

  if ((kind === 'skill' || kind === 'burst') && build && resolvedTalent) {
    const rankReader = createTalentRankReader(project.candidate.actors);
    const rank = rankReader(build, resolvedTalent.category);
    const cooldownParamId = resolveTalentCooldownParameterId(
      resolvedTalent,
      effectiveVariant,
      matchedAction?.id ?? record.actionId,
    );
    const cdSec = talentParameterAt(resolvedTalent, cooldownParamId, rank);
    if (typeof cdSec === 'number' && Number.isFinite(cdSec) && cdSec > 0) {
      cooldownMs = Math.round(cdSec * 1000);
    }
  }

  const mergedSpec = mergeActionVariantSpec(matchedAction, effectiveVariant);
  const rawCooldownOffset = mergedSpec.behavior?.cooldownStartOffsetMs;
  const cooldownStartOffsetMs = typeof rawCooldownOffset === 'number'
    && Number.isFinite(rawCooldownOffset)
    && rawCooldownOffset >= 0
    ? Math.round(rawCooldownOffset)
    : 0;

  const resolved = resolveActionTiming({
    weaponType,
    kind,
    variant: effectiveVariant,
    nextKind,
    actionDef: matchedAction,
    durationOverrideMs: override,
    holdDurationMs: record.holdDurationMs,
  });

  return {
    kind,
    windupMs: resolved.cancelMs,
    activeMs,
    cooldownMs,
    cooldownStartOffsetMs,
    estimated: resolved.timingSource === 'estimated',
    timingSource: resolved.timingSource,
    gapReason: resolved.gapReason,
  };
}

// ---------------------------------------------------------------------------
// Hit & damage summary projection
// ---------------------------------------------------------------------------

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
