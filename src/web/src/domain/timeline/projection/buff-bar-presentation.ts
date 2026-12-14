import { buffScopeInfo, type CardTone } from '../../calculator';
import { formatTimelineRange, formatTimelineTime, type TimeUnit } from '../actions/timeline-scale';
import type { ProjectedBuffBar } from './buff-bars';

export function isBuffBarEditable(bar: ProjectedBuffBar, locked: boolean): boolean {
  return Boolean(!locked && !bar.permanent && bar.isConfirmedRecord && bar.recordId);
}

export function isBuffBarPending(bar: ProjectedBuffBar): boolean {
  return !bar.disabled && !bar.permanent && (bar.unconfirmed || (!bar.isConfirmedRecord && bar.requiresApplication));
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
  if (
    !bar.globalKind
    && bar.laneId !== 'global'
    && bar.ownerId !== bar.laneId
    && bar.ownerName
    && !bar.label.startsWith(bar.ownerName)
  ) {
    return `${bar.ownerName} ${bar.label}`;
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
  const stateText = bar.disabled
    ? '已禁用'
    : bar.permanent
      ? '常驻生效'
      : isBuffBarPending(bar)
        ? '待确认'
        : '生效中';
  const stackText = bar.stacks !== undefined
    ? ` ${bar.stacks}${bar.maxStacks ? `/${bar.maxStacks}` : ''}层`
    : '';
  const snapText = bar.snapshot ? ' 锁面板' : '';
  const providerLine = !bar.globalKind && bar.ownerId !== bar.laneId
    ? `来源：${bar.ownerName} → 受益者：${bar.recipientName ?? bar.laneId}`
    : '';
  const editable = isBuffBarEditable(bar, locked);
  const lines = [
    `${buffBarDisplayLabel(bar)}（${scopeText} ${stateText}${stackText}${snapText}）`,
    ...(providerLine ? [providerLine] : []),
    bar.permanent
      ? '常驻全轴覆盖'
      : `${formatTimelineRange(range.startMs, range.endMs, unit, fps)}（${formatTimelineTime(Math.max(0, range.endMs - range.startMs), unit, fps)}）`,
    editable
      ? (bar.supportsRecipient ? '拖动平移或拖至其他队员轨切换受益人，拖动边缘调时，右键拆分/快捷操作' : '拖动移动，拖动边缘调整作用时间，右键快捷操作')
      : '点击查看详情 / 右键快捷操作',
  ];
  return lines.join('\n');
}
