import {
  TIMELINE_MAX_MS,
  type EditableLayerId,
  type ProjectedBuffBar,
  type ProjectedStateItem,
  type TimelineLayerId,
  type TimelineQuickBuffOption,
  type TimelineTimeRange,
} from '../../domain/timeline';

type ContextMenuOption = {
  id: string;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  accent?: 'anemo';
};

export type ActiveContextMenu = {
  x: number;
  y: number;
  label: string;
  options: ContextMenuOption[];
  onSelect: (actionId: string) => void;
};

export type TimeRangeContextHandlers = {
  selectDamages: (damageIds: string[]) => void;
  openAnalysis?: (
    target: 'analysis' | 'optimizer',
    payload: { scope: 'time-range'; recordIds: string[]; timeRange: TimelineTimeRange },
  ) => void;
  clearTimeRange: () => void;
};

type MenuRangeState = {
  activeRange: TimelineTimeRange | null;
  rangeDamageIds: string[];
  handlers: TimeRangeContextHandlers;
};

function appendTimeRangeContextOptions(
  menuOptions: ContextMenuOption[],
  activeRange: TimelineTimeRange | null,
  rangeDamageIds: string[],
  hasOpenAnalysis: boolean,
): void {
  if (!activeRange || activeRange.endMs <= activeRange.startMs) return;
  if (rangeDamageIds.length > 0) {
    menuOptions.push({ id: 'range-select-damages', label: `选中区间伤害（${rangeDamageIds.length}）` });
    if (hasOpenAnalysis) {
      menuOptions.push(
        { id: 'range-analysis', label: '区间转到伤害分析', accent: 'anemo' },
        { id: 'range-optimizer', label: '区间转到圣遗物优化', accent: 'anemo' },
      );
    }
  }
  menuOptions.push({ id: 'range-clear', label: '清除时间区间', danger: true });
}

function handleTimeRangeContextAction(
  actionId: string,
  activeRange: TimelineTimeRange | null,
  rangeDamageIds: string[],
  handlers: TimeRangeContextHandlers,
): boolean {
  if (actionId === 'range-select-damages' && rangeDamageIds.length > 0) {
    handlers.selectDamages(rangeDamageIds);
    return true;
  }
  if (actionId === 'range-analysis' && activeRange && rangeDamageIds.length > 0 && handlers.openAnalysis) {
    handlers.openAnalysis('analysis', { scope: 'time-range', recordIds: rangeDamageIds, timeRange: { ...activeRange } });
    return true;
  }
  if (actionId === 'range-optimizer' && activeRange && rangeDamageIds.length > 0 && handlers.openAnalysis) {
    handlers.openAnalysis('optimizer', { scope: 'time-range', recordIds: rangeDamageIds, timeRange: { ...activeRange } });
    return true;
  }
  if (actionId === 'range-clear') {
    handlers.clearTimeRange();
    return true;
  }
  return false;
}

export function buildRecordContextMenu(
  pos: { x: number; y: number },
  state: {
    locked: boolean;
    hasDerivedFrom: boolean;
    hasParentRecord: boolean;
    hasDamage: boolean;
    inObjective: boolean;
    selectedDamageIds: string[];
    hasOpenAnalysis: boolean;
  },
  onSelect: (actionId: string) => void,
): ActiveContextMenu {
  const { locked, hasDerivedFrom, hasParentRecord, hasDamage, inObjective, selectedDamageIds, hasOpenAnalysis } = state;
  const options: ContextMenuOption[] = [
    { id: 'copy', label: '复制' },
    { id: 'clone', label: '紧接末尾克隆', accent: 'anemo', disabled: locked },
    { id: 'align', label: '对齐至播放头', disabled: locked },
  ];
  if (hasDerivedFrom) {
    if (hasParentRecord) options.push({ id: 'jump-parent', label: '定位父动作' });
    options.push({ id: 'ungroup', label: '解除组合', disabled: locked });
  }
  if (hasDamage) {
    options.push(
      { id: 'crit-expected', label: '暴击：静态期望', disabled: locked },
      { id: 'crit-critical', label: '暴击：明确暴击', disabled: locked },
      { id: 'toggle-target', label: inObjective ? '移出目标伤害' : '计入目标伤害', disabled: locked },
    );
  }
  if (selectedDamageIds.length > 0 && hasOpenAnalysis) {
    const prefix = selectedDamageIds.length > 1 ? `所选 ${selectedDamageIds.length} 段` : '';
    options.push(
      { id: 'open-analysis', label: `${prefix}转到伤害分析`, accent: 'anemo' },
      { id: 'open-optimizer', label: `${prefix}转到圣遗物优化`, accent: 'anemo' },
    );
  }
  options.push({ id: 'delete', label: '删除', danger: true, disabled: locked });
  return { x: pos.x, y: pos.y, label: '记录快捷操作', options, onSelect };
}

export function buildBuffContextMenu(
  pos: { x: number; y: number },
  state: { bar: ProjectedBuffBar; locked: boolean; splitTargets: readonly { id: string; name: string }[] },
  onSelect: (actionId: string) => void,
): ActiveContextMenu {
  const { bar, locked, splitTargets } = state;
  const options: ContextMenuOption[] = [{
    id: 'toggle-disable',
    label: bar.disabled ? '启用此增益' : '禁用此增益',
    accent: bar.disabled ? 'anemo' : undefined,
    danger: !bar.disabled,
    disabled: locked,
  }];
  if (bar.meta.parentId) {
    options.push({ id: 'jump-trigger', label: '定位父记录' }, { id: 'ungroup', label: '解除组合', disabled: locked });
  } else if (bar.recordId && !bar.meta.isConfirmedRecord) {
    options.push({ id: 'jump-trigger', label: '定位触发动作' });
  }
  if (bar.meta.isConfirmedRecord && bar.recordId) {
    for (const target of splitTargets) {
      options.push({ id: `split:${target.id}`, label: `拆分后半段给 ${target.name}`, accent: 'anemo', disabled: locked });
    }
    options.push(
      { id: 'align', label: '对齐至播放头', disabled: locked },
      { id: 'delete', label: '删除增益记录', danger: true, disabled: locked },
    );
  }
  return { x: pos.x, y: pos.y, label: '增益快捷操作', options, onSelect };
}

export function buildStateContextMenu(
  pos: { x: number; y: number },
  state: { item: ProjectedStateItem; locked: boolean },
  onSelect: (actionId: string) => void,
): ActiveContextMenu {
  const { item, locked } = state;
  const options: ContextMenuOption[] = [{ id: 'align', label: '对齐至播放头', disabled: locked }];
  if (item.overrideId) options.push({ id: 'delete-override', label: '删除状态', danger: true, disabled: locked });
  return {
    x: pos.x,
    y: pos.y,
    label: item.variable.label,
    options,
    onSelect: actionId => {
      if (!locked) onSelect(actionId);
    },
  };
}

export function buildGlobalBuffLaneContextMenu(
  pos: { x: number; y: number },
  state: { locked: boolean; canPaste: boolean; globalOptions: readonly TimelineQuickBuffOption[]; range: MenuRangeState },
  onSelect: (actionId: string) => void,
): ActiveContextMenu {
  const { locked, canPaste, globalOptions, range } = state;
  const options: ContextMenuOption[] = [
    { id: 'seek', label: '定位播放头至此' },
    ...globalOptions.slice(0, 6).map((option, index) => ({
      id: `add-global:${index}`,
      label: `在此添加 ${option.label}`,
      accent: 'anemo' as const,
      disabled: locked,
    })),
    { id: 'open-global-picker', label: '选择更多全局增益…', accent: 'anemo', disabled: locked },
    { id: 'paste', label: '在此粘贴', disabled: !canPaste },
    { id: 'marker', label: '在此添加时间标记' },
    { id: 'lock', label: locked ? '解锁当前图层' : '锁定当前图层' },
  ];
  appendTimeRangeContextOptions(options, range.activeRange, range.rangeDamageIds, Boolean(range.handlers.openAnalysis));
  return {
    x: pos.x,
    y: pos.y,
    label: '全局增益轨操作',
    options,
    onSelect: actionId => {
      if (handleTimeRangeContextAction(actionId, range.activeRange, range.rangeDamageIds, range.handlers)) return;
      onSelect(actionId);
    },
  };
}

export function buildActorLaneContextMenu(
  pos: { x: number; y: number },
  state: { actorId: string; layer: TimelineLayerId; editableLayer: EditableLayerId | null; locked: boolean; canPaste: boolean; range: MenuRangeState },
  onSelect: (actionId: string) => void,
): ActiveContextMenu {
  const { actorId, layer, editableLayer, locked, canPaste, range } = state;
  const options: ContextMenuOption[] = [
    { id: 'seek', label: '定位播放头至此' },
    ...(layer === 'buffs' ? [{ id: 'open-buff-picker', label: '在此添加增益…', accent: 'anemo' as const, disabled: locked || !actorId }] : []),
    ...(layer === 'state' ? [{ id: 'open-state-picker', label: '在此添加状态…', accent: 'anemo' as const, disabled: locked || !actorId }] : []),
    { id: 'add-skill', label: '在此插入战技 E', accent: 'anemo', disabled: !actorId },
    { id: 'add-burst', label: '在此插入爆发 Q', accent: 'anemo', disabled: !actorId },
    { id: 'add-normal', label: '在此插入普攻 A', accent: 'anemo', disabled: !actorId },
    { id: 'add-swap', label: '在此插入切人', disabled: !actorId },
    { id: 'paste', label: '在此粘贴', disabled: !canPaste },
    { id: 'marker', label: '在此添加时间标记' },
  ];
  if (editableLayer) options.push({ id: 'lock', label: locked ? '解锁当前图层' : '锁定当前图层' });
  appendTimeRangeContextOptions(options, range.activeRange, range.rangeDamageIds, Boolean(range.handlers.openAnalysis));
  return {
    x: pos.x,
    y: pos.y,
    label: '轨道快捷操作',
    options,
    onSelect: actionId => {
      if (handleTimeRangeContextAction(actionId, range.activeRange, range.rangeDamageIds, range.handlers)) return;
      onSelect(actionId);
    },
  };
}

export function buildRulerContextMenu(
  pos: { x: number; y: number },
  state: { clampedMs: number; range: MenuRangeState },
  onSelect: (actionId: string) => void,
): ActiveContextMenu {
  const { clampedMs, range } = state;
  const options: ContextMenuOption[] = [
    { id: 'marker', label: '在此添加时间标记', accent: 'anemo' },
    { id: 'range-start', label: '设为时间区间起点', accent: 'anemo', disabled: clampedMs >= TIMELINE_MAX_MS },
    { id: 'range-end', label: '设为时间区间终点', accent: 'anemo', disabled: clampedMs <= 0 },
  ];
  appendTimeRangeContextOptions(options, range.activeRange, range.rangeDamageIds, Boolean(range.handlers.openAnalysis));
  options.push(
    { id: 'unit-s', label: '标尺口径：秒' },
    { id: 'unit-ms', label: '标尺口径：毫秒' },
    { id: 'unit-frame', label: '标尺口径：帧' },
    { id: 'fit', label: '全览' },
  );
  return {
    x: pos.x,
    y: pos.y,
    label: '时间标尺操作',
    options,
    onSelect: actionId => {
      if (handleTimeRangeContextAction(actionId, range.activeRange, range.rangeDamageIds, range.handlers)) return;
      onSelect(actionId);
    },
  };
}
