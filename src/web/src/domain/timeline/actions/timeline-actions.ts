import { computeTransitionDelayMs, inferActionKind, resolveActionTiming, resolveCharacterActionDef, summarizeTimelineSchedule } from '@leyline/engine';
import {
  createFieldPresenceReader,
  createTalentRankReader,
  DEFAULT_PROJECT_TIMING,
  projectSchema,
  talentParameterAt,
  type ActionKind,
  type CancelActionKind,
  type Project,
  type ProjectTimingSettings,
  type TimingSource,
} from '@leyline/schema';
import { addFieldChange, addSkillAction } from '../../workbench/real-project';
import { nextRecordId } from '../../workbench/workbench-project';
import { countNormalComboSteps, formatActionDefinitionBadge, type CharacterActionDef } from './action-palette';
import { clampTimeMs } from './timeline-scale';

export const DEFAULT_SWAP_INTERVAL_MS = 200;

export type QuickActionKind =
  | 'entry'
  | 'normal'
  | 'charged'
  | 'plunge'
  | 'skill'
  | 'skill-hold'
  | 'special-skill'
  | 'burst'
  | 'special-burst'
  | 'dash'
  | 'jump'
  | 'switch';

export interface ActionTimingEstimate {
  kind: ActionKind;
  windupMs: number;
  activeMs: number;
  cooldownMs: number;
  estimated: boolean;
  timingSource: TimingSource;
  gapReason?: string;
}

export interface QuickActionResult {
  recordId: string;
  switchRecordId?: string;
  nextCursorMs: number;
  nextComboStep: number;
  label: string;
  notice?: string;
}

export type FieldPresenceReader = ReturnType<typeof createFieldPresenceReader>;

export interface OnFieldResolution {
  actorId: string | undefined;
  source: 'switch' | 'interval' | 'default' | 'override' | 'none';
}

export interface OnFieldResolver {
  readonly boundaryTimesMs: readonly number[];
  resolveAt(timeMs: number, record?: Project['timeline'][number]): OnFieldResolution;
}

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

  function resolveAt(timeMs: number, record?: Project['timeline'][number]): OnFieldResolution {
    for (const actor of actors) {
      const reading = reader(actor.id, timeMs, record?.order, false, record?.damage?.facts ?? record?.reactionEvent?.facts);
      if (reading?.value === true) return { actorId: actor.id, source: reading.source };
    }
    return { actorId: undefined, source: 'none' };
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
  if (build && talent) {
    const rankReader = createTalentRankReader(project.candidate.actors);
    const rank = rankReader(build, talent.category);
    const cdSec = talentParameterAt(talent, talent.cooldownParameter, rank);
    if (typeof cdSec === 'number' && Number.isFinite(cdSec) && cdSec > 0) cooldownMs = Math.round(cdSec * 1000);
  }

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
  const parsed = projectSchema.parse({ ...project, timeline: [...project.timeline, record] });
  project.timeline.push(parsed.timeline[parsed.timeline.length - 1]);
  return id;
}

export function formatActionVariantBadge(
  variant?: string,
  actionDef?: CharacterActionDef,
  holdDurationMs?: number,
): string {
  return formatActionDefinitionBadge(actionDef, variant, holdDurationMs);
}

export interface AddQuickActionParams {
  actorId: string;
  kind: QuickActionKind;
  timeMs: number;
  comboStep: number;
  normalMaxSteps?: number;
  actionId?: string;
  actionVariant?: string;
  holdDurationMs?: number;
  smartSwitch?: boolean;
  swapIntervalMs?: number;
  timing?: ProjectTimingSettings;
  /** True when user explicitly clicked/placed at a chosen timestamp rather than continuing from cursor. */
  explicitAnchor?: boolean;
}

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
  if (!summary) return undefined;
  return { kind: summary.kind, cancelReadyMs: clampTimeMs(summary.cancelReadyMs) };
}

function findPrecedingActionAtCursor(
  project: Project,
  cursorMs: number,
  nextKind: ActionKind,
  timing: ProjectTimingSettings,
): { prev: Project['timeline'][number]; prevKind: ActionKind; cancelReadyMs: number } | undefined {
  const actions = project.timeline
    .filter(record => (record.kind === 'action' || Boolean(record.fieldSwitch)) && record.provenance !== 'derived')
    .sort((a, b) => a.timeMs - b.timeMs || a.order - b.order || a.id.localeCompare(b.id));
  if (!actions.length) return undefined;

  const baseSchedule = summarizeTimelineSchedule(project, { timing });
  const summaryById = new Map(baseSchedule.actions.map(entry => [entry.actionRecordId, entry]));

  const nextCancelKind: CancelActionKind | undefined = nextKind === 'other' ? undefined : nextKind;
  for (let i = actions.length - 1; i >= 0; i--) {
    const candidate = actions[i];
    if (candidate.timeMs > cursorMs) continue;
    const baseSummary = summaryById.get(candidate.id);
    const defaultEst = estimateActionTiming(project, candidate);
    const defaultReadyMs = clampTimeMs(candidate.timeMs + defaultEst.windupMs);
    const scheduledReadyMs = baseSummary ? clampTimeMs(baseSummary.cancelReadyMs) : defaultReadyMs;
    if (Math.abs(scheduledReadyMs - cursorMs) > 1 && Math.abs(defaultReadyMs - cursorMs) > 1) continue;

    if (nextCancelKind) {
      const queried = querySchedulerCancelReadyMs(project, candidate.id, timing, nextCancelKind);
      if (queried) {
        return {
          prev: candidate,
          prevKind: queried.kind,
          cancelReadyMs: queried.cancelReadyMs,
        };
      }
    }
    return {
      prev: candidate,
      prevKind: baseSummary?.kind ?? defaultEst.kind,
      cancelReadyMs: scheduledReadyMs,
    };
  }
  return undefined;
}

export function addQuickAction(project: Project, params: AddQuickActionParams): QuickActionResult {
  const actor = project.candidate.actors.find(entry => entry.id === params.actorId);
  if (!actor) throw new Error('请先准备队伍并选择队员。');
  const safeTime = clampTimeMs(params.timeMs);
  const effectiveTiming: ProjectTimingSettings = params.timing ?? project.timing ?? {
    ...DEFAULT_PROJECT_TIMING,
    delaysMs: { ...DEFAULT_PROJECT_TIMING.delaysMs },
  };
  const projectSwapDelay = effectiveTiming.mode === 'optimal'
    ? 0
    : effectiveTiming.delaysMs.swap;
  const swapInterval = Math.max(0, Math.round(params.swapIntervalMs ?? projectSwapDelay));

  const incomingKind = quickActionToActionKind(params.kind);
  const needsOnField = ['entry', 'normal', 'charged', 'plunge', 'skill', 'skill-hold', 'special-skill', 'burst', 'special-burst', 'dash', 'jump'].includes(params.kind);
  const autoSwap = params.smartSwitch !== false;
  const currentOnField = autoSwap && needsOnField ? inferOnFieldActorAt(project, safeTime) : undefined;
  const willSmartSwitch = Boolean(autoSwap && needsOnField && currentOnField && currentOnField !== actor.id);

  const preceding = params.explicitAnchor
    ? undefined
    : findPrecedingActionAtCursor(project, safeTime, willSmartSwitch ? 'swap' : incomingKind, effectiveTiming);

  if (params.kind === 'switch') {
    const switchTimeMs = preceding ? preceding.cancelReadyMs : safeTime;
    const switchId = addFieldChange(project, actor.id, switchTimeMs, { mode: { crit: null, reaction: null } });
    const switchRec = project.timeline.find(entry => entry.id === switchId)!;
    switchRec.actionKind = 'swap';
    return {
      recordId: switchId,
      switchRecordId: switchId,
      nextCursorMs: clampTimeMs(switchTimeMs + swapInterval),
      nextComboStep: 1,
      label: '切换上场',
    };
  }

  let switchRecordId: string | undefined;
  let actionTimeMs = safeTime;

  if (willSmartSwitch) {
    let switchTimeMs: number;
    if (params.explicitAnchor && swapInterval > 0 && safeTime >= swapInterval) {
      switchTimeMs = clampTimeMs(safeTime - swapInterval);
      actionTimeMs = safeTime;
    } else {
      switchTimeMs = preceding ? preceding.cancelReadyMs : safeTime;
      actionTimeMs = clampTimeMs(switchTimeMs + swapInterval);
    }
    switchRecordId = addFieldChange(project, actor.id, switchTimeMs, { mode: { crit: null, reaction: null } });
    const switchRec = project.timeline.find(entry => entry.id === switchRecordId)!;
    switchRec.actionKind = 'swap';
  } else if (preceding) {
    const transitionDelayMs = computeTransitionDelayMs({
      timing: effectiveTiming,
      prevActorId: preceding.prev.actor,
      prevKind: preceding.prevKind,
      nextActorId: actor.id,
      nextKind: incomingKind,
    });
    actionTimeMs = clampTimeMs(preceding.cancelReadyMs + transitionDelayMs);
  }

  const actionState = project.actionStates?.find(state => state.actorId === actor.id);

  if (params.kind === 'dash' || params.kind === 'jump') {
    const recordId = addUtilityAction(project, actor.id, params.kind, actionTimeMs);
    const created = project.timeline.find(item => item.id === recordId)!;
    created.actionKind = params.kind;
    const utilityResolution = resolveCharacterActionDef(actionState?.actions.actions, {
      actionId: params.actionId,
      kind: params.kind,
      variant: params.actionVariant ?? params.kind,
      ascension: actor.build?.ascension,
      constellation: actor.build?.constellation,
    });
    if (utilityResolution.action) {
      created.actionId = utilityResolution.action.id;
      if (utilityResolution.action.skillId) created.skillId = utilityResolution.action.skillId;
      created.actionVariant = utilityResolution.variantKey ?? utilityResolution.action.variant ?? params.kind;
    }
    const queried = querySchedulerCancelReadyMs(project, recordId, effectiveTiming);
    const fallbackTiming = estimateActionTiming(project, created);
    return {
      recordId,
      switchRecordId,
      nextCursorMs: queried ? queried.cancelReadyMs : clampTimeMs(actionTimeMs + fallbackTiming.windupMs),
      nextComboStep: 1,
      label: params.kind === 'dash' ? '闪避' : '跳跃',
    };
  }

  const explicitDef = params.actionId
    ? actionState?.actions.actions.find(entry => entry.id === params.actionId)
    : undefined;
  const category = params.kind === 'burst' || params.kind === 'special-burst'
    ? 'burst'
    : params.kind === 'skill' || params.kind === 'skill-hold' || params.kind === 'special-skill'
      ? 'skill'
      : 'normal';
  const talent = (explicitDef?.skillId
    ? actor.build?.character.talents.find(item => item.id === explicitDef.skillId)
    : undefined)
    ?? actor.build?.character.talents.find(item => item.category === category)
    ?? actor.build?.character.talents[0];
  if (!talent) {
    throw new Error('当前队员缺少对应技能定义，请先补全角色资料。');
  }

  const recordId = addSkillAction(project, actor.id, talent.id, actionTimeMs);
  const created = project.timeline.find(item => item.id === recordId)!;
  created.actionKind = explicitDef?.kind ?? incomingKind;

  const maxSteps = Math.max(1, params.normalMaxSteps ?? countNormalComboSteps(actor));
  let nextComboStep = 1;
  let notice: string | undefined;
  let requestedVariant: string | undefined = params.actionVariant;

  if (params.kind === 'normal') {
    const step = Math.max(1, Math.min(maxSteps, Math.round(params.comboStep) || 1));
    requestedVariant ??= `a${step}`;
    nextComboStep = step >= maxSteps ? 1 : step + 1;
  } else if (!requestedVariant) {
    if (params.kind === 'charged') requestedVariant = 'charged';
    else if (params.kind === 'plunge') requestedVariant = 'plunge';
    else if (params.kind === 'skill') requestedVariant = 'tap';
    else if (params.kind === 'skill-hold') requestedVariant = 'hold';
    else if (params.kind === 'special-skill') requestedVariant = 'special-skill';
    else if (params.kind === 'burst') requestedVariant = 'burst';
    else if (params.kind === 'special-burst') requestedVariant = 'special-burst';
    else if (params.kind === 'entry') requestedVariant = 'entry';
  }

  const actionResolution = resolveCharacterActionDef(actionState?.actions.actions, {
    actionId: params.actionId,
    skillId: talent.id,
    kind: explicitDef?.kind ?? incomingKind,
    variant: requestedVariant,
    ascension: actor.build?.ascension,
    constellation: actor.build?.constellation,
  });

  if (actionResolution.action) {
    created.actionId = actionResolution.action.id;
    created.actionKind = actionResolution.action.kind ?? created.actionKind;
    if (actionResolution.action.skillId) created.skillId = actionResolution.action.skillId;
    created.actionVariant = actionResolution.variantKey ?? actionResolution.action.variant ?? requestedVariant;
  } else {
    created.actionVariant = requestedVariant;
    if ((actionResolution.locked || actionResolution.ambiguous) && actionResolution.gapReason) {
      notice = actionResolution.gapReason;
    }
  }
  if (params.holdDurationMs !== undefined) {
    created.holdDurationMs = clampTimeMs(params.holdDurationMs);
  }

  const queried = querySchedulerCancelReadyMs(project, recordId, effectiveTiming);
  const timing = estimateActionTiming(project, created);
  return {
    recordId,
    switchRecordId,
    nextCursorMs: queried ? queried.cancelReadyMs : clampTimeMs(actionTimeMs + timing.windupMs),
    nextComboStep,
    label: talent.name,
    notice,
  };
}
