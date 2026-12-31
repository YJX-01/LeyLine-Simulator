import {
  estimateActionTiming,
  projectActorBuffSpans,
  projectGlobalBuffSpans,
  type ProjectedBuffSpan,
} from '@leyline/engine';
import {
  definitionKey,
  type EffectInstance,
  type EvaluationResult,
  type Project,
} from '@leyline/schema';
import {
  buffOriginTone,
  buffScopeInfo,
  resolveBuiltinEffectMeta,
  resolveGlobalBuffLabel,
  resolveGrantMeta,
  type CardTone,
} from '../../../../entities/combat';
import {
  clampTimeMs,
  formatTimelineRange,
  formatTimelineTime,
  recordLayerOf,
  resolveTimelineBuff,
  stripSeparatorDot,
  type TimeUnit,
} from '../../../../entities/project/timeline';

export interface ProjectedBuffBar extends Omit<ProjectedBuffSpan, 'matchedGrant' | 'sourceInstance' | 'meta'> {
  laneId: string;
  label: string;
  row: number;
  meta: ProjectedBuffSpan['meta'] & {
    ownerName: string;
    recipientName?: string;
  };
}

function findActorName(project: Project, id: string | undefined): string | undefined {
  if (!id) return undefined;
  const actor = project.candidate.actors.find(entry => entry.id === id);
  return actor?.name ?? actor?.build?.character.identity.name ?? id;
}

function resolveSpanDisplay(
  project: Project,
  span: ProjectedBuffSpan,
): { label: string; ownerName: string } {
  const owner = project.candidate.actors.find(actor => actor.id === span.ownerId);
  const ownerName = owner?.name ?? owner?.build?.character.identity.name ?? span.ownerId;
  const buffEntry = span.recordId ? project.buffs?.find(entry => entry.id === span.recordId) : undefined;
  const instance = span.sourceInstance;

  if (span.globalKind) {
    const buffMeta = buffEntry ? resolveTimelineBuff(project, buffEntry) : null;
    if (span.matchedGrant && owner?.build) {
      const meta = resolveGrantMeta(
        { ...span.matchedGrant, build: owner.build },
        { ownerName, includeGleamOwner: span.globalKind === 'gleam', globalKind: span.globalKind },
      );
      return {
        label: stripSeparatorDot(buffMeta?.globalLabel ?? meta.name),
        ownerName: meta.originLabel,
      };
    }
    const entityId = instance?.content?.entity;
    const scene = project.sceneEffects?.find(
      entry => entry.definition.id === entityId || entry.definition.id === instance?.definition,
    );
    const fallbackId = span.meta.effectRef?.id ?? buffEntry?.buff.id ?? instance?.effect ?? span.id;
    const builtin = resolveBuiltinEffectMeta(fallbackId);
    const fallbackOwner = builtin?.source ?? (
      span.globalKind === 'resonance' ? '元素共鸣'
        : span.globalKind === 'gleam' ? '月兆满辉'
          : span.globalKind === 'field' ? '星超导'
            : '场景效果'
    );
    if (buffMeta?.globalLabel) {
      return { label: stripSeparatorDot(buffMeta.globalLabel), ownerName: fallbackOwner };
    }
    if (scene) {
      return { label: stripSeparatorDot(scene.definition.name), ownerName: '场景效果' };
    }
    const fallbackLabel = instance?.globalLabel
      || resolveGlobalBuffLabel(fallbackId, instance?.effect ?? fallbackId, ownerName, span.globalKind);
    return { label: stripSeparatorDot(fallbackLabel), ownerName: fallbackOwner };
  }

  if (span.matchedGrant && owner?.build) {
    const meta = resolveGrantMeta({ ...span.matchedGrant, build: owner.build }, { ownerName });
    return { label: stripSeparatorDot(meta.alias ?? meta.name), ownerName };
  }
  const entityId = instance?.content?.entity;
  if (owner?.build && entityId) {
    if (owner.build.character.id === entityId) return { label: `${ownerName} 增益`, ownerName };
    if (owner.build.weapon?.id === entityId) return { label: stripSeparatorDot(owner.build.weapon.name), ownerName };
    const set = owner.build.sets.find(entry => entry.id === entityId);
    if (set) return { label: stripSeparatorDot(set.name), ownerName };
  }
  const scene = project.sceneEffects?.find(
    entry => entry.definition.id === entityId || entry.definition.id === instance?.definition,
  );
  if (scene) return { label: stripSeparatorDot(scene.definition.name), ownerName: '场景效果' };
  return {
    label: stripSeparatorDot(buffEntry?.buff.id ?? instance?.effect ?? span.meta.effectRef?.id ?? span.id),
    ownerName,
  };
}

interface TimeInterval {
  startMs: number;
  endMs: number;
}

function intervalsOverlap(a: TimeInterval, b: TimeInterval): boolean {
  return a.startMs < b.endMs && b.startMs < a.endMs;
}

function fitsInRow(candidate: TimeInterval, existing: readonly TimeInterval[]): boolean {
  return !existing.some(interval => intervalsOverlap(candidate, interval));
}

const BUFF_CATEGORY_ORDER: Record<ProjectedBuffBar['category'], number> = {
  character: 0,
  weapon: 1,
  artifact: 2,
  resonance: 3,
  gleam: 4,
  scene: 5,
};

function compareBuffCategory(a: ProjectedBuffBar, b: ProjectedBuffBar): number {
  return BUFF_CATEGORY_ORDER[a.category] - BUFF_CATEGORY_ORDER[b.category];
}

function buffOwnRank(bar: ProjectedBuffBar): number {
  return bar.globalKind || bar.ownerId === bar.laneId ? 0 : 1;
}

function compareBuffSemantic(a: ProjectedBuffBar, b: ProjectedBuffBar): number {
  const rankDiff = buffOwnRank(a) - buffOwnRank(b);
  if (rankDiff) return rankDiff;
  const categoryDiff = compareBuffCategory(a, b);
  if (categoryDiff) return categoryDiff;
  // On the global lane, ownerId is an arbitrary first contributing actor ID.
  if (a.globalKind || b.globalKind) {
    return a.label.localeCompare(b.label, 'zh-CN') || a.ownerId.localeCompare(b.ownerId);
  }
  return a.ownerId.localeCompare(b.ownerId) || a.label.localeCompare(b.label, 'zh-CN');
}

function packBuffBarRows(bars: ProjectedBuffBar[]): { bars: ProjectedBuffBar[]; rowCount: number } {
  const timed = bars
    .filter(bar => !bar.meta.permanent)
    .sort((a, b) => a.startMs - b.startMs || b.endMs - a.endMs || a.id.localeCompare(b.id));
  const permanent = bars
    .filter(bar => bar.meta.permanent)
    .sort((a, b) => compareBuffSemantic(a, b) || a.id.localeCompare(b.id));

  const groupsByKey = new Map<string, ProjectedBuffBar[]>();
  for (const bar of timed) {
    const buffKey = `${bar.ownerId}|${bar.recipientId}|${bar.meta.effectRef ? definitionKey(bar.meta.effectRef) : bar.label}`;
    const list = groupsByKey.get(buffKey);
    if (list) list.push(bar);
    else groupsByKey.set(buffKey, [bar]);
  }

  // Sort strictly by semantic identity so dragging intervals never swaps rows.
  const groups = [...groupsByKey.entries()]
    .map(([buffKey, groupBars]) => ({
      buffKey,
      first: groupBars[0],
      bars: groupBars,
    }))
    .sort((a, b) => compareBuffSemantic(a.first, b.first) || a.buffKey.localeCompare(b.buffKey));

  // Keep every buffKey group on its own dedicated row(s); never mix distinct buffs.
  let nextRow = 0;
  for (const group of groups) {
    const localRows: TimeInterval[][] = [];
    for (const bar of group.bars) {
      let localIdx = localRows.findIndex(existing => fitsInRow(bar, existing));
      if (localIdx === -1) {
        localIdx = localRows.length;
        localRows.push([]);
      }
      bar.row = nextRow + localIdx;
      localRows[localIdx].push({ startMs: bar.startMs, endMs: bar.endMs });
    }
    nextRow += Math.max(1, localRows.length);
  }

  for (const bar of permanent) bar.row = nextRow++;
  return { bars: [...timed, ...permanent], rowCount: Math.max(1, nextRow) };
}

function spanToProjectedBar(project: Project, span: ProjectedBuffSpan, laneId: string): ProjectedBuffBar {
  const { label, ownerName } = resolveSpanDisplay(project, span);
  const needsRecipientName = !span.globalKind
    && (span.meta.supportsRecipient || span.scope === 'on-field' || span.scope === 'specific');
  const { matchedGrant: _g, sourceInstance: _i, meta, ...rest } = span;
  return {
    ...rest,
    laneId,
    label,
    row: 0,
    meta: { ownerName, ...(needsRecipientName ? { recipientName: findActorName(project, span.recipientId) } : {}), ...meta },
  };
}

/** Projects team-wide global effects (resonances, moonsign gleam, scene effects) onto the top-level Global Buffs lane. */
export function projectGlobalBuffBars(
  project: Project,
  instances: readonly EffectInstance[],
  durationMs: number,
  showPermanent = false,
): { bars: ProjectedBuffBar[]; rowCount: number } {
  const spans = projectGlobalBuffSpans(project, instances, durationMs, showPermanent);
  return packBuffBarRows(spans.map(span => spanToProjectedBar(project, span, 'global')));
}

/** Projects character/equipment buffs onto provider (`ownerId`) or recipient (`recipientId`) lanes. */
export function mergeBuffInstances(
  project: Project,
  instances: readonly EffectInstance[],
  laneActorId: string,
  options: { durationMs?: number; showPermanent?: boolean } = {},
): { bars: ProjectedBuffBar[]; rowCount: number } {
  const spans = projectActorBuffSpans(project, instances, laneActorId, options);
  return packBuffBarRows(spans.map(span => spanToProjectedBar(project, span, laneActorId)));
}

type ScheduledActionEntry = NonNullable<NonNullable<EvaluationResult['schedule']>['actions']>[number];

export function computeTimelineBounds(
  project: Project,
  result: EvaluationResult,
  customDurations?: Readonly<Record<string, number>>,
  scheduledActionsById?: ReadonlyMap<string, ScheduledActionEntry>,
): { activeSpanMs: number; durationMs: number } {
  const scheduled = scheduledActionsById
    ?? new Map((result.schedule?.actions ?? []).map(item => [item.actionRecordId, item]));
  let maxEventMs = 0;
  for (const record of project.timeline) {
    const timing = recordLayerOf(record) === 'action'
      ? (record.durationOverrideMs ?? scheduled.get(record.id)?.windupMs ?? estimateActionTiming(project, record, customDurations).windupMs)
      : 0;
    maxEventMs = Math.max(maxEventMs, record.timeMs + timing);
  }
  for (const buff of project.buffs ?? []) maxEventMs = Math.max(maxEventMs, buff.endMs);
  for (const override of project.stateOverrides ?? []) maxEventMs = Math.max(maxEventMs, override.endMs ?? override.startMs);
  for (const seg of project.enemySegments ?? []) maxEventMs = Math.max(maxEventMs, seg.endMs);
  return {
    activeSpanMs: maxEventMs,
    durationMs: clampTimeMs(Math.max(15000, maxEventMs + 3000)),
  };
}

export function computeTimelineDurationMs(
  project: Project,
  result: EvaluationResult,
  customDurations?: Readonly<Record<string, number>>,
): number {
  return computeTimelineBounds(project, result, customDurations).durationMs;
}

/** Lightweight buff-only projection skipping action/damage/energy/state lane construction. */
export function projectTimelineBuffBars(
  project: Project,
  result: EvaluationResult,
  options: { showPermanentBuffs?: boolean; durationMs?: number; customDurations?: Readonly<Record<string, number>> } = {},
): { durationMs: number; globalBuffs: ProjectedBuffBar[]; byActor: Map<string, ProjectedBuffBar[]> } {
  const durationMs = options.durationMs ?? computeTimelineDurationMs(project, result, options.customDurations);
  const showPermanent = Boolean(options.showPermanentBuffs);
  const instances = result.effectInstances ?? [];
  const { bars: globalBuffs } = projectGlobalBuffBars(project, instances, durationMs, showPermanent);
  const byActor = new Map<string, ProjectedBuffBar[]>();
  for (const actor of project.candidate.actors) {
    const { bars } = mergeBuffInstances(project, instances, actor.id, { durationMs, showPermanent });
    byActor.set(actor.id, bars);
  }
  return { durationMs, globalBuffs, byActor };
}

export function isBuffBarEditable(bar: ProjectedBuffBar, locked: boolean): boolean {
  return Boolean(!locked && !bar.meta.permanent && bar.meta.isConfirmedRecord && bar.recordId);
}

export function isBuffBarPending(bar: ProjectedBuffBar): boolean {
  return !bar.disabled && !bar.meta.permanent && Boolean(bar.meta.unconfirmed || (!bar.meta.isConfirmedRecord && bar.meta.requiresApplication));
}

const GLOBAL_SCOPE_LABELS = { field: '领域', resonance: '共鸣', gleam: '满辉', scene: '场景' } as const;

export function buffBarScopeBadge(bar: ProjectedBuffBar): { label: string; tone: CardTone } | null {
  if (bar.globalKind) {
    if (bar.globalKind !== 'field' && bar.scope === 'target') return buffScopeInfo('target') ?? null;
    return {
      label: GLOBAL_SCOPE_LABELS[bar.globalKind],
      tone: buffOriginTone({ category: bar.globalKind }),
    };
  }
  if (bar.scope === 'owner') return null;
  return buffScopeInfo(bar.scope) ?? null;
}

export function buffBarDisplayLabel(bar: ProjectedBuffBar): string {
  if (!bar.globalKind && bar.laneId !== 'global' && bar.ownerId !== bar.laneId && bar.meta.ownerName && !bar.label.startsWith(bar.meta.ownerName)) {
    return `${bar.meta.ownerName} ${bar.label}`;
  }
  return bar.label;
}

export function formatBuffBarTooltip(
  bar: ProjectedBuffBar,
  range: { startMs: number; endMs: number },
  locked: boolean,
  unit: TimeUnit = 's',
  fps = 60,
): string {
  const badge = buffBarScopeBadge(bar);
  const scopeText = badge ? badge.label : '自身';
  const stateText = bar.disabled ? '已禁用' : bar.meta.permanent ? '常驻生效' : isBuffBarPending(bar) ? '未启用' : '生效中';
  const stackText = bar.meta.stacks !== undefined ? ` ${bar.meta.stacks}${bar.meta.maxStacks ? `/${bar.meta.maxStacks}` : ''}层` : '';
  const providerLine = !bar.globalKind && bar.ownerId !== bar.laneId
    ? `来源：${bar.meta.ownerName} → 受益者：${bar.meta.recipientName ?? bar.laneId}`
    : '';
  const editable = isBuffBarEditable(bar, locked);
  return [
    `${buffBarDisplayLabel(bar)}（${scopeText} ${stateText}${stackText}）`,
    ...(providerLine ? [providerLine] : []),
    bar.meta.permanent
      ? '常驻全轴覆盖'
      : `${formatTimelineRange(range.startMs, range.endMs, unit, fps)}（${formatTimelineTime(Math.max(0, range.endMs - range.startMs), unit, fps)}）`,
    editable
      ? (bar.meta.supportsRecipient ? '拖动平移或拖至其他队员轨切换受益人，拖动边缘调时，右键拆分/快捷操作' : '拖动移动，拖动边缘调整作用时间，右键快捷操作')
      : '点击查看详情 / 右键快捷操作',
  ].join('\n');
}
