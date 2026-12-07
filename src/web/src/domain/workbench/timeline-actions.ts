import { computeTransitionDelayMs, expandTimelineActions, inferActionKind, resolveActionTiming, resolveCharacterActionDef } from '@leyline/engine';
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
import { addFieldChange, addSkillAction } from './real-project';
import { clampTimeMs } from './timeline-scale';
import { nextRecordId } from './workbench-project';

export const DEFAULT_SWAP_INTERVAL_MS = 200;

export type QuickActionKind =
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

export function countNormalComboSteps(actor: Project['candidate']['actors'][number] | undefined): number {
  const normal = actor?.build?.character.talents.find(talent => talent.category === 'normal');
  if (!normal) return 4;
  const count = normal.hits.filter(hit => hit.category === 'normal').length;
  return Math.max(1, Math.min(6, count || 4));
}

export type FieldPresenceReader = ReturnType<typeof createFieldPresenceReader>;

export interface OnFieldResolution {
  actorId: string | undefined;
  source: 'switch' | 'interval' | 'action' | 'default' | 'none';
}

export interface OnFieldResolver {
  readonly boundaryTimesMs: readonly number[];
  resolveAt(timeMs: number): OnFieldResolution;
}

function lastRecordAtOrBefore<T extends { timeMs: number }>(records: readonly T[], timeMs: number): T | undefined {
  let left = 0;
  let right = records.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (records[mid].timeMs <= timeMs) left = mid + 1;
    else right = mid;
  }
  return records[left - 1];
}

/**
 * Unified on-field resolver shared by both timeline canvas spans and smart-switch inference.
 * Respects explicit `true`, `false`, `null` (unknown) vs missing records from createFieldPresenceReader.
 */
export function createOnFieldResolver(project: Project): OnFieldResolver {
  const actors = project.candidate.actors;
  const actorIds = new Set(actors.map(actor => actor.id));
  const firstActorId = actors[0]?.id;
  const reader = createFieldPresenceReader(project);

  const actions = project.timeline
    .filter(record => record.kind === 'action' || Boolean(record.fieldSwitch))
    .sort((a, b) => a.timeMs - b.timeMs || a.order - b.order || a.id.localeCompare(b.id));

  const boundarySet = new Set<number>([0]);
  for (const record of actions) {
    if (record.timeMs >= 0) boundarySet.add(record.timeMs);
  }
  for (const interval of project.combatStates ?? []) {
    if (interval.values.onField === undefined) continue;
    if (interval.startMs >= 0) boundarySet.add(interval.startMs);
    if (interval.endMs >= 0) boundarySet.add(interval.endMs);
  }
  const boundaryTimesMs = [...boundarySet].sort((a, b) => a - b);

  function resolveAt(timeMs: number): OnFieldResolution {
    if (!actors.length) return { actorId: undefined, source: 'none' };

    const readings = new Map<string, ReturnType<FieldPresenceReader>>();
    for (const actor of actors) {
      const reading = reader(actor.id, timeMs, Infinity, true);
      if (reading?.value === true) {
        return { actorId: actor.id, source: reading.source };
      }
      readings.set(actor.id, reading);
    }

    const latestAction = lastRecordAtOrBefore(actions, timeMs);
    if (latestAction) {
      // Only infer from an ordinary action when that actor has no explicit false/null presence record.
      if (actorIds.has(latestAction.actor) && readings.get(latestAction.actor) === undefined) {
        return { actorId: latestAction.actor, source: 'action' };
      }
      return { actorId: undefined, source: 'none' };
    }

    if (firstActorId && readings.get(firstActorId) === undefined) {
      return { actorId: firstActorId, source: 'default' };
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
    const durParam = talent.castWindow?.durationParameter ?? talent.summon?.durationParameter;
    const durSec = talentParameterAt(talent, durParam, rank);
    if (typeof durSec === 'number' && Number.isFinite(durSec) && durSec > 0) activeMs = Math.round(durSec * 1000);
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
  const labelMap = { dash: '闪避取消', jump: '跳跃取消' } as const;
  const definitionId = `${actorId}-action-${kind}`;
  const version = actor.build?.dataVersion ?? '1';
  const definition = {
    id: definitionId,
    name: labelMap[kind],
    version,
    source: { kind: 'user' as const, reference: `timeline-${kind}`, verified: false },
    nodes: [],
    effects: [],
  };
  const id = nextRecordId(project);
  const record: Project['timeline'][number] = {
    id,
    actor: actorId,
    kind: 'action',
    definition: definitionId,
    actionVariant: kind,
    timeMs: clampTimeMs(timeMs),
    order: Math.max(-1, ...project.timeline.map(entry => entry.order)) + 1,
  };
  const definitions = project.definitions.some(entry => entry.id === definitionId)
    ? project.definitions
    : [...project.definitions, definition];
  const parsed = projectSchema.parse({ ...project, definitions, timeline: [...project.timeline, record] });
  if (definitions !== project.definitions) project.definitions.push(parsed.definitions[parsed.definitions.length - 1]);
  project.timeline.push(parsed.timeline[parsed.timeline.length - 1]);
  return id;
}

export function formatActionVariantBadge(variant?: string): string {
  if (!variant) return '';
  if (/^[an]\d+$/i.test(variant)) return `A${variant.slice(1)}`;
  const map: Record<string, string> = {
    charged: '重击',
    plunge: '下落',
    tap: 'E',
    hold: '特殊E',
    'special-skill': '特殊E',
    burst: 'Q',
    'special-burst': '特殊Q',
    dash: '闪避',
    jump: '跳跃',
  };
  return map[variant] ?? '';
}

export interface AddQuickActionParams {
  actorId: string;
  kind: QuickActionKind;
  timeMs: number;
  comboStep: number;
  smartSwitch?: boolean;
  swapIntervalMs?: number;
  timing?: ProjectTimingSettings;
  /** True when user explicitly clicked/placed at a chosen timestamp rather than continuing from cursor. */
  explicitAnchor?: boolean;
}

function quickActionToActionKind(kind: QuickActionKind): ActionKind {
  if (kind === 'switch') return 'swap';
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
  const expanded = expandTimelineActions(project, {
    timing,
    materializeHits: false,
    settleResources: false,
    ...(nextCancelKind ? { nextKindOverrides: new Map([[actionRecordId, nextCancelKind]]) } : {}),
  });
  const summary = expanded.schedule.actions.find(entry => entry.actionRecordId === actionRecordId);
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

  const baseSchedule = expandTimelineActions(project, {
    timing,
    materializeHits: false,
    settleResources: false,
  }).schedule;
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
  const needsOnField = ['normal', 'charged', 'plunge', 'skill', 'skill-hold', 'special-skill', 'burst', 'special-burst'].includes(params.kind);
  const currentOnField = params.smartSwitch && needsOnField ? inferOnFieldActorAt(project, safeTime) : undefined;
  const willSmartSwitch = Boolean(params.smartSwitch && needsOnField && currentOnField && currentOnField !== actor.id);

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
    const switchTimeMs = preceding ? preceding.cancelReadyMs : safeTime;
    switchRecordId = addFieldChange(project, actor.id, switchTimeMs, { mode: { crit: null, reaction: null } });
    const switchRec = project.timeline.find(entry => entry.id === switchRecordId)!;
    switchRec.actionKind = 'swap';
    actionTimeMs = clampTimeMs(switchTimeMs + swapInterval);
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

  if (params.kind === 'dash' || params.kind === 'jump') {
    const recordId = addUtilityAction(project, actor.id, params.kind, actionTimeMs);
    const created = project.timeline.find(item => item.id === recordId)!;
    created.actionKind = params.kind;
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

  const category = params.kind === 'burst' || params.kind === 'special-burst'
    ? 'burst'
    : params.kind === 'skill' || params.kind === 'skill-hold' || params.kind === 'special-skill'
      ? 'skill'
      : 'normal';
  const talent = actor.build?.character.talents.find(item => item.category === category);
  if (!talent) {
    throw new Error('当前队员缺少对应技能定义，请先补全角色资料。');
  }

  const recordId = addSkillAction(project, actor.id, talent.id, actionTimeMs);
  const created = project.timeline.find(item => item.id === recordId)!;
  created.actionKind = incomingKind;

  const maxSteps = countNormalComboSteps(actor);
  let nextComboStep = 1;
  let notice: string | undefined;
  let requestedVariant: string | undefined;

  if (params.kind === 'normal') {
    const step = Math.max(1, Math.min(maxSteps, Math.round(params.comboStep) || 1));
    requestedVariant = `a${step}`;
    nextComboStep = step >= maxSteps ? 1 : step + 1;
  } else if (params.kind === 'charged') {
    requestedVariant = 'charged';
  } else if (params.kind === 'plunge') {
    requestedVariant = 'plunge';
  } else if (params.kind === 'skill') {
    requestedVariant = 'tap';
  } else if (params.kind === 'skill-hold') {
    requestedVariant = 'hold';
  } else if (params.kind === 'special-skill') {
    requestedVariant = 'special-skill';
  } else if (params.kind === 'burst') {
    requestedVariant = 'burst';
  } else if (params.kind === 'special-burst') {
    requestedVariant = 'special-burst';
  }

  const actionState = project.actionStates?.find(state => state.actorId === actor.id);
  const actionResolution = resolveCharacterActionDef(actionState?.actions.actions, {
    skillId: talent.id,
    kind: incomingKind,
    variant: requestedVariant,
    ascension: actor.build?.ascension,
    constellation: actor.build?.constellation,
  });

  if (actionResolution.action) {
    created.actionId = actionResolution.action.id;
    created.actionVariant = actionResolution.variantKey ?? actionResolution.action.variant ?? requestedVariant;
  } else {
    created.actionVariant = requestedVariant;
    if ((actionResolution.locked || actionResolution.ambiguous) && actionResolution.gapReason) {
      notice = actionResolution.gapReason;
    }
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
