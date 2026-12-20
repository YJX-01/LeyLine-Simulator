import {
  DEFAULT_PROJECT_TIMING,
  OPTIMAL_ACTION_DELAYS_MS,
  type ActionDelayKey,
  type ActionKind,
  type ActionParticleDeclaration,
  type ActionSummonCadence,
  type CancelActionKind,
  type Project,
  type ProjectTimingSettings,
  type TimelineBuff,
  type TimelineTimingGap,
  type TimingSource,
} from '@leyline/schema';
import {
  inferActionKind,
  mergeActionVariantSpec,
  resolveRecordedAction,
  type ActionDefResolution,
  type CharacterActionEntry,
  type resolveActionParticleDeclaration,
} from '../calculation/project/action-resolution';

export const TIMELINE_MAX_MS = 3600000;
const MAX_ID_LEN = 160;

export const DELAY_KEYS: Partial<Record<ActionKind, ActionDelayKey>> = {
  swap: 'swap',
  skill: 'skill',
  burst: 'burst',
  normal: 'attack',
  charged: 'charge',
  aim: 'aim',
  dash: 'dash',
  jump: 'jump',
};

export type TimelineRecord = Project['timeline'][number];
export type ActorEntry = Project['candidate']['actors'][number];

export interface SpawnActionChildrenOptions {
  /** Optional timing settings override; defaults to project.timing or DEFAULT_PROJECT_TIMING. */
  timing?: ProjectTimingSettings;
  /** Whether to also spawn triggered TimelineBuff entries via spawnBuffsForRecords (defaults true). */
  spawnBuffs?: boolean;
}

export interface SpawnActionChildrenResult {
  spawnedRecords: Project['timeline'][number][];
  spawnedBuffs: TimelineBuff[];
  gaps: TimelineTimingGap[];
}

export interface SummarizeScheduleOptions {
  /** Optional timing settings override; defaults to project.timing or DEFAULT_PROJECT_TIMING. */
  timing?: ProjectTimingSettings;
  /** Optional per-action next-cancel-kind override for sequential quick-input timing queries. */
  nextKindOverrides?: ReadonlyMap<string, CancelActionKind>;
}

export interface ResolvedActionItem {
  record: TimelineRecord;
  actor?: ActorEntry;
  build?: ActorEntry['build'];
  resolution: ActionDefResolution;
  actionDef?: CharacterActionEntry;
  kind: ActionKind;
  actionId?: string;
  skillId?: string;
  startMs: number;
}

export type ResolvedParticleSuccess = Extract<ReturnType<typeof resolveActionParticleDeclaration>, { ok: true }>;

export interface ResolvedTickParticle {
  declIndex: number;
  decl: ActionParticleDeclaration;
  resolved: ResolvedParticleSuccess;
  icdKey: string;
}

export interface ActiveSummonInstance {
  summonKey: string;
  token: number;
  item: ResolvedActionItem;
  endMs: number;
  cadence: ActionSummonCadence;
  cap: number;
  tickIndex: number;
  rawIntervals?: readonly (number | null)[];
  fixedInterval?: number | null;
  nextTickMs: number | null;
  restartDelayMs: number;
  tickScheduled: boolean;
  reportedUnknownInterval: boolean;
  tickParticles: ResolvedTickParticle[];
}

export interface ValidSummonWindow {
  cadence: ActionSummonCadence;
  summonKey: string;
  spawnMs: number;
  endMs: number;
  firstTickMs: number;
}

export type MaterializeHitFn = (
  item: ResolvedActionItem,
  slotKey: string,
  ordinal: number,
  timeMs: number,
  hitId: string,
  timingSource: TimingSource,
  actionId?: string,
) => void;

export type MaterializeParticleFn = (
  item: ResolvedActionItem,
  slotKey: string,
  ordinal: number,
  spawnMs: number,
  arriveMs: number,
  decl: ActionParticleDeclaration,
  resolved: ResolvedParticleSuccess,
  effect: string,
) => void;

function hashIdPart(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ch, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(36)}-${h2.toString(36)}`;
}

export function boundedId(raw: string, reserveSuffixLen = 0): string {
  if (raw.length <= MAX_ID_LEN - reserveSuffixLen) return raw;
  const hash = hashIdPart(raw);
  return `${raw.slice(0, Math.max(8, MAX_ID_LEN - reserveSuffixLen - hash.length - 1))}-${hash}`;
}

export const clampMs = (ms: number): number =>
  Number.isFinite(ms) ? Math.max(0, Math.min(TIMELINE_MAX_MS, Math.round(ms))) : 0;

export const byTimelineOrder = (a: TimelineRecord, b: TimelineRecord): number =>
  a.timeMs - b.timeMs || a.order - b.order || a.id.localeCompare(b.id);

export const modeKey = (actorId: string, mode: string): string => JSON.stringify([actorId, mode]);

export const toCancelKind = (kind: ActionKind): CancelActionKind | undefined =>
  kind === 'other' ? undefined : kind;

export function resolveEffectiveTiming(project: Project, override?: ProjectTimingSettings): ProjectTimingSettings {
  const timing = override ?? project.timing ?? DEFAULT_PROJECT_TIMING;
  return {
    ...timing,
    delaysMs: timing.mode === 'optimal' ? { ...OPTIMAL_ACTION_DELAYS_MS } : { ...timing.delaysMs },
  };
}

export function resolveActionItem(
  record: TimelineRecord,
  actorsById: ReadonlyMap<string, ActorEntry>,
  actionStatesByActor: ReadonlyMap<string, readonly CharacterActionEntry[]>,
): ResolvedActionItem {
  const actor = actorsById.get(record.actor);
  const build = actor?.build;
  const talent = build?.character.talents.find(t => t.id === record.skillId);
  const resolution = resolveRecordedAction(record, build, actionStatesByActor.get(record.actor));
  const actionDef = resolution.action;
  const kind = inferActionKind({
    actionKind: record.actionKind,
    actionVariant: record.actionVariant,
    fieldSwitch: Boolean(record.fieldSwitch),
    talentCategory: talent?.category,
    actionDefKind: actionDef?.kind,
  });
  return {
    record,
    actor,
    build,
    resolution,
    actionDef,
    kind,
    actionId: record.actionId ?? actionDef?.id,
    skillId: record.skillId ?? actionDef?.skillId ?? talent?.id,
    startMs: clampMs(record.timeMs),
  };
}

export function resolveModeVariant(item: ResolvedActionItem, activeModes: Set<string>) {
  let variant = item.resolution.variantKey ?? item.record.actionVariant;
  const modeVariant = item.actionDef?.summonModeVariant;
  if (modeVariant && !item.resolution.locked) {
    const key = modeKey(item.record.actor, modeVariant.mode);
    if (variant === modeVariant.variant) activeModes.add(key);
    if (activeModes.has(key)) variant = modeVariant.variant;
  }
  return { variant, spec: mergeActionVariantSpec(item.actionDef, variant) };
}

export function pushGap(
  gaps: TimelineTimingGap[],
  item: ResolvedActionItem,
  area: NonNullable<TimelineTimingGap['area']>,
  reason: string,
): void {
  gaps.push({
    actorId: item.record.actor,
    actionRecordId: item.record.id,
    skillId: item.skillId,
    actionId: item.actionId,
    kind: item.kind,
    area,
    reason,
  });
}

export function missingSummonFields(cadence: ActionSummonCadence, overrideSpawnOffset?: number | null): string[] {
  const missing: string[] = [];
  if ((overrideSpawnOffset ?? cadence.spawnOffsetMs) === null) missing.push('spawnOffsetMs');
  if (cadence.firstTickOffsetMs === null) missing.push('firstTickOffsetMs');
  if (cadence.durationMs === null) missing.push('durationMs');
  return missing;
}
