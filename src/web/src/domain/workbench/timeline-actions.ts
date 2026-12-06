import {
  createFieldPresenceReader,
  createTalentRankReader,
  projectSchema,
  talentParameterAt,
  type Project,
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
  windupMs: number;
  activeMs: number;
  cooldownMs: number;
  estimated: boolean;
}

export interface QuickActionResult {
  recordId: string;
  switchRecordId?: string;
  nextCursorMs: number;
  nextComboStep: number;
  label: string;
  notice?: string;
}

const weaponNormalWindupMs: Record<string, number> = {
  sword: 380,
  claymore: 580,
  polearm: 350,
  bow: 360,
  catalyst: 420,
};

const weaponChargedWindupMs: Record<string, number> = {
  sword: 650,
  claymore: 850,
  polearm: 680,
  bow: 1150,
  catalyst: 780,
};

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
): ActionTimingEstimate {
  const override = customDurations?.[record.id];
  if (record.fieldSwitch) {
    return { windupMs: override ?? DEFAULT_SWAP_INTERVAL_MS, activeMs: 0, cooldownMs: 0, estimated: false };
  }

  const variant = record.actionVariant;
  if (variant === 'dash') return { windupMs: override ?? 320, activeMs: 0, cooldownMs: 0, estimated: true };
  if (variant === 'jump') return { windupMs: override ?? 380, activeMs: 0, cooldownMs: 0, estimated: true };

  const actor = project.candidate.actors.find(entry => entry.id === record.actor);
  const build = actor?.build;
  const weaponType = build?.character.identity.weaponType ?? 'sword';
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
  const matchedAction = record.actionId
    ? actionState?.actions.actions.find(item => item.id === record.actionId)
    : undefined;
  const measuredWindup = matchedAction?.cancelAfterMs ?? matchedAction?.durationMs ?? null;
  const hasMeasuredFrame = typeof measuredWindup === 'number' && measuredWindup > 0;

  let defaultWindup = 500;
  if (variant === 'charged') defaultWindup = weaponChargedWindupMs[weaponType] ?? 700;
  else if (variant === 'plunge') defaultWindup = 760;
  else if (/^[an]\d+$/i.test(variant ?? '') || talent?.category === 'normal') defaultWindup = weaponNormalWindupMs[weaponType] ?? 400;
  else if (variant === 'hold' || variant === 'special-skill') defaultWindup = 950;
  else if (variant === 'special-burst') defaultWindup = 1200;
  else if (talent?.category === 'skill' || variant === 'tap') defaultWindup = 600;
  else if (talent?.category === 'burst' || variant === 'burst') defaultWindup = 1500;

  return {
    windupMs: override ?? (hasMeasuredFrame ? measuredWindup : defaultWindup),
    activeMs,
    cooldownMs,
    estimated: !hasMeasuredFrame && override === undefined,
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
}

export function addQuickAction(project: Project, params: AddQuickActionParams): QuickActionResult {
  const actor = project.candidate.actors.find(entry => entry.id === params.actorId);
  if (!actor) throw new Error('请先准备队伍并选择队员。');
  const safeTime = clampTimeMs(params.timeMs);
  const swapInterval = Math.max(0, Math.round(params.swapIntervalMs ?? DEFAULT_SWAP_INTERVAL_MS));

  if (params.kind === 'switch') {
    const switchId = addFieldChange(project, actor.id, safeTime, { mode: { crit: null, reaction: null } });
    return {
      recordId: switchId,
      switchRecordId: switchId,
      nextCursorMs: clampTimeMs(safeTime + swapInterval),
      nextComboStep: 1,
      label: '切换上场',
    };
  }

  let switchRecordId: string | undefined;
  let actionTimeMs = safeTime;
  const needsOnField = ['normal', 'charged', 'plunge', 'skill', 'skill-hold', 'special-skill', 'burst', 'special-burst'].includes(params.kind);
  if (params.smartSwitch && needsOnField) {
    const currentOnField = inferOnFieldActorAt(project, safeTime);
    if (currentOnField && currentOnField !== actor.id) {
      switchRecordId = addFieldChange(project, actor.id, safeTime, { mode: { crit: null, reaction: null } });
      actionTimeMs = clampTimeMs(safeTime + swapInterval);
    }
  }

  if (params.kind === 'dash' || params.kind === 'jump') {
    const recordId = addUtilityAction(project, actor.id, params.kind, actionTimeMs);
    const created = project.timeline.find(item => item.id === recordId)!;
    const timing = estimateActionTiming(project, created);
    return {
      recordId,
      switchRecordId,
      nextCursorMs: clampTimeMs(actionTimeMs + timing.windupMs),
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
  const maxSteps = countNormalComboSteps(actor);
  let nextComboStep = 1;
  let notice: string | undefined;

  if (params.kind === 'normal') {
    const step = Math.max(1, Math.min(maxSteps, Math.round(params.comboStep) || 1));
    created.actionVariant = `a${step}`;
    nextComboStep = step >= maxSteps ? 1 : step + 1;
  } else if (params.kind === 'charged') {
    created.actionVariant = 'charged';
  } else if (params.kind === 'plunge') {
    created.actionVariant = 'plunge';
  } else if (params.kind === 'skill') {
    created.actionVariant = 'tap';
  } else if (params.kind === 'skill-hold' || params.kind === 'special-skill') {
    created.actionVariant = 'special-skill';
  } else if (params.kind === 'burst') {
    created.actionVariant = 'burst';
  } else if (params.kind === 'special-burst') {
    created.actionVariant = 'special-burst';
  }

  const timing = estimateActionTiming(project, created);
  return {
    recordId,
    switchRecordId,
    nextCursorMs: clampTimeMs(actionTimeMs + timing.windupMs),
    nextComboStep,
    label: talent.name,
    notice,
  };
}
