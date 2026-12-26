import {
  computeTransitionDelayMs,
  createOnFieldResolver,
  estimateActionTiming,
  inferOnFieldActorAt,
  nextTimelineRecordId,
  resolveCharacterActionDef,
  summarizeTimelineSchedule,
  type OnFieldResolver,
} from '@leyline/engine';
import {
  DEFAULT_PROJECT_TIMING,
  type ActionKind,
  type CancelActionKind,
  type Project,
  type ProjectTimingSettings,
} from '@leyline/schema';
import { addFieldChange, addSkillAction } from '../../combat/project/mutations';
import type { CharacterActionDef, QuickActionKind } from './timeline-action-types';
import { countNormalComboSteps, formatActionDefinitionBadge } from './action-badge-format';
import { clampTimeMs } from './timeline-scale';

export function newTimelineTiming(template?: ProjectTimingSettings): ProjectTimingSettings {
  const timing = template ?? DEFAULT_PROJECT_TIMING;
  return { ...timing, delaysMs: { ...timing.delaysMs }, autoExpand: template?.autoExpand ?? true };
}

export type { QuickActionKind } from './timeline-action-types';

type QuickActionResult = {
  recordId: string;
  switchRecordId?: string;
  nextCursorMs: number;
  nextComboStep: number;
  label: string;
  notice?: string;
};

function addUtilityAction(
  project: Project,
  actorId: string,
  kind: 'dash' | 'jump',
  timeMs: number,
): string {
  const actor = project.candidate.actors.find(entry => entry.id === actorId);
  if (!actor) throw new Error('请选择队员。');
  const id = nextTimelineRecordId(project);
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

type AddQuickActionParams = {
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
