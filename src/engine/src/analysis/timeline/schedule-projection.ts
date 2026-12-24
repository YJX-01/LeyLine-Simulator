import {
  createFieldPresenceReader,
  createTalentRankReader,
  talentParameterAt,
  type ActionKind,
  type CancelActionKind,
  type Project,
  type TimingSource,
} from '@leyline/schema';
import {
  inferActionKind,
  mergeActionVariantSpec,
  resolveCharacterActionDef,
} from '../../calculation/project/action-resolution';
import { resolveActionTiming } from '../../timeline/generic-timing';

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
