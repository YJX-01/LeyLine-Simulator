import { buffScopeInfo, type CardTone } from '../../calculator';
import { formatTimelineRange, formatTimelineTime, type TimeUnit } from '../actions/timeline-scale';
import type { ProjectedBuffBar } from './buff-bars';

export function isBuffBarEditable(bar: ProjectedBuffBar, locked: boolean): boolean {
  return Boolean(!locked && !bar.meta.permanent && bar.meta.isConfirmedRecord && bar.recordId);
}

export function isBuffBarPending(bar: ProjectedBuffBar): boolean {
  return !bar.disabled && !bar.meta.permanent && Boolean(bar.meta.unconfirmed || (!bar.meta.isConfirmedRecord && bar.meta.requiresApplication));
}

export function buffBarScopeBadge(bar: ProjectedBuffBar): { label: string; tone: CardTone } | null {
  if (bar.globalKind) {
    if (bar.globalKind === 'field') return { label: '领域', tone: 'cryo' };
    if (bar.scope === 'target') return { label: '怪物', tone: 'pyro' };
    if (bar.globalKind === 'resonance') return { label: '共鸣', tone: 'anemo' };
    if (bar.globalKind === 'gleam') return { label: '满辉', tone: 'hydro' };
    return { label: '场景', tone: 'electro' };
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
