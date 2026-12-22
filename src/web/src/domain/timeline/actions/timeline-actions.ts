import { computeTransitionDelayMs, inferActionKind, mergeActionVariantSpec, resolveActionTiming, resolveCharacterActionDef, summarizeTimelineSchedule } from '@leyline/engine';
import {
  createFieldPresenceReader,
  createTalentRankReader,
  DEFAULT_PROJECT_TIMING,
  talentParameterAt,
  type ActionKind,
  type CancelActionKind,
  type Project,
  type ProjectTimingSettings,
  type TimingSource,
} from '@leyline/schema';
import { addFieldChange, addSkillAction } from '../../workbench/project-mutations';
import { nextRecordId } from '../../workbench/project-mutations';
import type { CharacterActionDef, QuickActionKind } from './timeline-action-types';
import { countNormalComboSteps, formatActionDefinitionBadge } from './action-badge-format';
import { clampTimeMs } from './timeline-scale';

export const DEFAULT_SWAP_INTERVAL_MS = 200;

export type { QuickActionKind } from './timeline-action-types';

export type ActionTimingEstimate = {
  kind: ActionKind;
  windupMs: number;
  activeMs: number;
  cooldownMs: number;
  cooldownStartOffsetMs: number;
  estimated: boolean;
  timingSource: TimingSource;
  gapReason?: string;
};

export type QuickActionResult = {
  recordId: string;
  switchRecordId?: string;
  nextCursorMs: number;
  nextComboStep: number;
  label: string;
  notice?: string;
};

export type OnFieldResolver = {
  readonly boundaryTimesMs: readonly number[];
  resolveAt(timeMs: number, record?: Project['timeline'][number]): {
    actorId: string | undefined;
    source: 'switch' | 'interval' | 'default' | 'override' | 'none';
  };
};

/**
 * Unified on-field resolver shared by both timeline canvas spans and explicit swap insertion.
 * Respects explicit `true`, `false`, `null` (unknown) vs missing records from createFieldPresenceReader.
 */
export function createOnFieldResolver(project: Project): OnFieldResolver {
  const actors = project.candidate.actors;
  const reader = createFieldPresenceReader(project);

  const switches = project.timeline
    .filter(record => Boolean(record.fieldSwitch))
    .sort((a, b) => a.timeMs - b.timeMs || a.order - b.order || a.id.localeCompare(b.id));

  const boundarySet = new Set<number>([0]);
  for (const record of switches) {
    if (record.timeMs >= 0) boundarySet.add(record.timeMs);
  }
  const boundaryTimesMs = [...boundarySet].sort((a, b) => a - b);

  function resolveAt(timeMs: number, record?: Project['timeline'][number]) {
    for (const actor of actors) {
      const reading = reader(actor.id, timeMs, record?.order, false, record?.damage?.facts ?? record?.reactionEvent?.facts);
      if (reading?.value === true) return { actorId: actor.id, source: reading.source };
    }
    return { actorId: undefined, source: 'none' as const };
  }

  return { boundaryTimesMs, resolveAt };
}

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
    if (match[1]) ids.push(match[1]);
  }
  return ids;
}

function isPrimaryCooldownDetailLabel(label: string): boolean {
  if (!label.includes('冷却')) return false;
  if (/间隔|协同|流涌之刃|灵息之刺/.test(label)) return false;
  return true;
}

function firstParamOf(details: readonly { label: string; template: string }[], match: (label: string) => boolean): string | undefined {
  const hit = details.find(entry => match(entry.label));
  return hit ? extractDetailParamIds(hit.template)[0] : undefined;
}

export function resolveTalentCooldownParameterId(
  talent: { cooldownParameter?: string; details?: readonly { label: string; template: string }[] },
  variant?: string,
  actionId?: string,
): string | undefined {
  const details = (talent.details ?? []).filter(entry => isPrimaryCooldownDetailLabel(entry.label));
  const v = (variant ?? '').toLowerCase();
  const id = (actionId ?? '').toLowerCase();
  const isSpecial = v === 'special-skill' || v === 'special-burst' || v === 'mortuary-rite' || /(?:^|[._-])(special|mortuary-rite)(?:[._-]|$)/.test(id);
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
    ?? firstParamOf(details, l => { const t = l.trim(); return t === '技能冷却时间' || t === '技能冷却' || t === '冷却时间'; })
    ?? firstParamOf(details, () => true);
}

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

  let activeMs = 0;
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
    ?? (kind === 'skill' || kind === 'burst' ? build?.character.talents.find(entry => entry.category === kind) : undefined);

  if ((kind === 'skill' || kind === 'burst') && build && resolvedTalent) {
    const rankReader = createTalentRankReader(project.candidate.actors);
    const rank = rankReader(build, resolvedTalent.category);
    const cooldownParamId = resolveTalentCooldownParameterId(
      resolvedTalent,
      effectiveVariant,
      matchedAction?.id ?? record.actionId,
    );
    const cdSec = talentParameterAt(resolvedTalent, cooldownParamId, rank);
    if (typeof cdSec === 'number' && Number.isFinite(cdSec) && cdSec > 0) cooldownMs = Math.round(cdSec * 1000);
  }

  const mergedSpec = mergeActionVariantSpec(matchedAction, effectiveVariant);
  const rawCooldownOffset = mergedSpec.behavior?.cooldownStartOffsetMs;
  const cooldownStartOffsetMs = typeof rawCooldownOffset === 'number' && Number.isFinite(rawCooldownOffset) && rawCooldownOffset >= 0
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

function addUtilityAction(
  project: Project,
  actorId: string,
  kind: 'dash' | 'jump',
  timeMs: number,
): string {
  const actor = project.candidate.actors.find(entry => entry.id === actorId);
  if (!actor) throw new Error('请选择队员。');
  const id = nextRecordId(project);
  const record: Project['timeline'][number] = {
    id,
    actor: actorId,
    kind: 'action',
    actionVariant: kind,
    timeMs: clampTimeMs(timeMs),
    order: Math.max(-1, ...project.timeline.map(entry => entry.order)) + 1,
  };
  project.timeline.push(record);
  return id;
}

export function formatActionVariantBadge(
  variant?: string,
  actionDef?: CharacterActionDef,
  holdDurationMs?: number,
): string {
  return formatActionDefinitionBadge(actionDef, variant, holdDurationMs);
}

export type AddQuickActionParams = {
  actorId: string;
  kind: QuickActionKind;
  timeMs: number;
  comboStep: number;
  actionId?: string;
  explicitAnchor?: boolean;
};

function quickActionToActionKind(kind: QuickActionKind): ActionKind {
  if (kind === 'switch') return 'swap';
  if (kind === 'entry') return 'other';
  if (kind === 'skill-hold' || kind === 'special-skill') return 'skill';
  if (kind === 'special-burst') return 'burst';
  return kind;
}

function querySchedulerCancelReadyMs(
  project: Project,
  actionRecordId: string,
  timing: ProjectTimingSettings,
  nextCancelKind?: CancelActionKind,
): { kind: ActionKind; cancelReadyMs: number } | undefined {
  const schedule = summarizeTimelineSchedule(project, {
    timing,
    ...(nextCancelKind ? { nextKindOverrides: new Map([[actionRecordId, nextCancelKind]]) } : {}),
  });
  const summary = schedule.actions.find(entry => entry.actionRecordId === actionRecordId);
  return summary ? { kind: summary.kind, cancelReadyMs: clampTimeMs(summary.cancelReadyMs) } : undefined;
}

function findPrecedingActionAtCursor(
  project: Project,
  cursorMs: number,
  nextKind: ActionKind,
  timing: ProjectTimingSettings,
) {
  const actions = project.timeline
    .filter(record => (record.kind === 'action' || Boolean(record.fieldSwitch)) && record.provenance !== 'derived')
    .sort((a, b) => a.timeMs - b.timeMs || a.order - b.order || a.id.localeCompare(b.id));
  if (!actions.length) return undefined;
  const summaryById = new Map(summarizeTimelineSchedule(project, { timing }).actions.map(entry => [entry.actionRecordId, entry]));
  const nextCancelKind: CancelActionKind | undefined = nextKind === 'other' ? undefined : nextKind;
  for (let i = actions.length - 1; i >= 0; i--) {
    const candidate = actions[i];
    if (candidate.timeMs > cursorMs) continue;
    const baseSummary = summaryById.get(candidate.id);
    const defaultEst = estimateActionTiming(project, candidate);
    const defaultReadyMs = clampTimeMs(candidate.timeMs + defaultEst.windupMs);
    const scheduledReadyMs = baseSummary ? clampTimeMs(baseSummary.cancelReadyMs) : defaultReadyMs;
    if (Math.abs(scheduledReadyMs - cursorMs) > 1 && Math.abs(defaultReadyMs - cursorMs) > 1) continue;
    const queried = nextCancelKind ? querySchedulerCancelReadyMs(project, candidate.id, timing, nextCancelKind) : undefined;
    return queried
      ? { prev: candidate, prevKind: queried.kind, cancelReadyMs: queried.cancelReadyMs }
      : { prev: candidate, prevKind: baseSummary?.kind ?? defaultEst.kind, cancelReadyMs: scheduledReadyMs };
  }
  return undefined;
}

const ON_FIELD_QUICK_KINDS = new Set<QuickActionKind>([
  'entry', 'normal', 'charged', 'plunge', 'skill', 'skill-hold', 'special-skill', 'burst', 'special-burst', 'dash', 'jump',
]);

const DEFAULT_VARIANT_BY_QUICK_KIND: Partial<Record<QuickActionKind, string>> = {
  charged: 'charged', plunge: 'plunge', skill: 'tap', 'skill-hold': 'hold',
  'special-skill': 'special-skill', burst: 'burst', 'special-burst': 'special-burst', entry: 'entry',
};

function insertFieldSwitchRecord(project: Project, actorId: string, switchTimeMs: number): string {
  const switchId = addFieldChange(project, actorId, switchTimeMs, { mode: { crit: null, reaction: null } });
  project.timeline.find(entry => entry.id === switchId)!.actionKind = 'swap';
  return switchId;
}

function resolveNextCursorMs(
  project: Project,
  recordId: string,
  created: Project['timeline'][number],
  actionTimeMs: number,
  effectiveTiming: ProjectTimingSettings,
): number {
  return querySchedulerCancelReadyMs(project, recordId, effectiveTiming)?.cancelReadyMs
    ?? clampTimeMs(actionTimeMs + estimateActionTiming(project, created).windupMs);
}

function resolveTalentAndVariant(
  actor: Project['candidate']['actors'][number],
  actionState: NonNullable<Project['actionStates']>[number] | undefined,
  params: AddQuickActionParams,
) {
  const explicitDef = params.actionId
    ? actionState?.actions.actions.find(entry => entry.id === params.actionId)
    : undefined;
  const category = params.kind === 'burst' || params.kind === 'special-burst'
    ? 'burst'
    : params.kind === 'skill' || params.kind === 'skill-hold' || params.kind === 'special-skill'
      ? 'skill'
      : 'normal';
  const talent = (explicitDef?.skillId ? actor.build?.character.talents.find(item => item.id === explicitDef.skillId) : undefined)
    ?? actor.build?.character.talents.find(item => item.category === category)
    ?? actor.build?.character.talents[0];
  if (!talent) throw new Error('当前队员缺少对应技能定义，请先补全角色资料。');

  const maxSteps = countNormalComboSteps(actor);
  let nextComboStep = 1;
  let requestedVariant = explicitDef?.variant;
  if (params.kind === 'normal') {
    const step = Math.max(1, Math.min(maxSteps, Math.round(params.comboStep) || 1));
    requestedVariant ??= `a${step}`;
    nextComboStep = step >= maxSteps ? 1 : step + 1;
  } else if (!requestedVariant) {
    requestedVariant = DEFAULT_VARIANT_BY_QUICK_KIND[params.kind];
  }
  return { explicitDef, talent, requestedVariant, nextComboStep };
}

function applyActionResolution(
  created: Project['timeline'][number],
  actor: Project['candidate']['actors'][number],
  actionState: NonNullable<Project['actionStates']>[number] | undefined,
  opts: { actionId?: string; skillId?: string; kind: ActionKind; variant?: string; holdDurationMs?: number },
): string | undefined {
  const resolution = resolveCharacterActionDef(actionState?.actions.actions, {
    actionId: opts.actionId,
    skillId: opts.skillId,
    kind: opts.kind,
    variant: opts.variant,
    ascension: actor.build?.ascension,
    constellation: actor.build?.constellation,
  });
  let notice: string | undefined;
  if (resolution.action) {
    created.actionId = resolution.action.id;
    created.actionKind = resolution.action.kind ?? created.actionKind;
    if (resolution.action.skillId) created.skillId = resolution.action.skillId;
    created.actionVariant = resolution.variantKey ?? resolution.action.variant ?? opts.variant;
  } else if (opts.variant !== undefined) {
    created.actionVariant = opts.variant;
    if ((resolution.locked || resolution.ambiguous) && resolution.gapReason) notice = resolution.gapReason;
  }
  if (opts.holdDurationMs !== undefined) created.holdDurationMs = clampTimeMs(opts.holdDurationMs);
  return notice;
}

export function addQuickAction(
  project: Project,
  params: AddQuickActionParams,
  holdDurationMs?: number,
): QuickActionResult {
  const actor = project.candidate.actors.find(entry => entry.id === params.actorId);
  if (!actor) throw new Error('请先准备队伍并选择队员。');
  const safeTime = clampTimeMs(params.timeMs);
  const effectiveTiming: ProjectTimingSettings = project.timing ?? {
    ...DEFAULT_PROJECT_TIMING,
    delaysMs: { ...DEFAULT_PROJECT_TIMING.delaysMs },
  };
  const swapInterval = Math.max(0, Math.round(effectiveTiming.mode === 'optimal' ? 0 : effectiveTiming.delaysMs.swap));
  const incomingKind = quickActionToActionKind(params.kind);
  const needsOnField = ON_FIELD_QUICK_KINDS.has(params.kind);
  const currentOnField = needsOnField ? inferOnFieldActorAt(project, safeTime) : undefined;
  const willSmartSwitch = Boolean(needsOnField && currentOnField && currentOnField !== actor.id);
  const preceding = params.explicitAnchor
    ? undefined
    : findPrecedingActionAtCursor(project, safeTime, willSmartSwitch ? 'swap' : incomingKind, effectiveTiming);

  if (params.kind === 'switch') {
    const switchTimeMs = preceding ? preceding.cancelReadyMs : safeTime;
    const switchId = insertFieldSwitchRecord(project, actor.id, switchTimeMs);
    return { recordId: switchId, switchRecordId: switchId, nextCursorMs: clampTimeMs(switchTimeMs + swapInterval), nextComboStep: 1, label: '切换上场' };
  }

  let switchRecordId: string | undefined;
  let actionTimeMs = safeTime;
  if (willSmartSwitch) {
    const backAnchor = Boolean(params.explicitAnchor && swapInterval > 0 && safeTime >= swapInterval);
    const switchTimeMs = backAnchor ? clampTimeMs(safeTime - swapInterval) : (preceding ? preceding.cancelReadyMs : safeTime);
    actionTimeMs = backAnchor ? safeTime : clampTimeMs(switchTimeMs + swapInterval);
    switchRecordId = insertFieldSwitchRecord(project, actor.id, switchTimeMs);
  } else if (preceding) {
    actionTimeMs = clampTimeMs(preceding.cancelReadyMs + computeTransitionDelayMs({
      timing: effectiveTiming,
      prevActorId: preceding.prev.actor,
      prevKind: preceding.prevKind,
      nextActorId: actor.id,
      nextKind: incomingKind,
    }));
  }

  const actionState = project.actionStates?.find(state => state.actorId === actor.id);
  if (params.kind === 'dash' || params.kind === 'jump') {
    const recordId = addUtilityAction(project, actor.id, params.kind, actionTimeMs);
    const created = project.timeline.find(item => item.id === recordId)!;
    created.actionKind = params.kind;
    applyActionResolution(created, actor, actionState, { actionId: params.actionId, kind: params.kind, variant: params.kind });
    return {
      recordId,
      switchRecordId,
      nextCursorMs: resolveNextCursorMs(project, recordId, created, actionTimeMs, effectiveTiming),
      nextComboStep: 1,
      label: params.kind === 'dash' ? '闪避' : '跳跃',
    };
  }

  const { explicitDef, talent, requestedVariant, nextComboStep } = resolveTalentAndVariant(actor, actionState, params);
  const recordId = addSkillAction(project, actor.id, talent.id, actionTimeMs);
  const created = project.timeline.find(item => item.id === recordId)!;
  const resolvedKind = explicitDef?.kind ?? incomingKind;
  created.actionKind = resolvedKind;
  const notice = applyActionResolution(created, actor, actionState, {
    actionId: params.actionId,
    skillId: talent.id,
    kind: resolvedKind,
    variant: requestedVariant,
    holdDurationMs,
  });

  return {
    recordId,
    switchRecordId,
    nextCursorMs: resolveNextCursorMs(project, recordId, created, actionTimeMs, effectiveTiming),
    nextComboStep,
    label: talent.name,
    notice,
  };
}
