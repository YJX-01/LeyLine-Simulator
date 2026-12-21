import {
  TIMELINE_MAX_MS,
  type EditableLayerId,
  type ProjectedBuffBar,
  type ProjectedStateItem,
  type TimelineLayerId,
  type TimelineQuickBuffOption,
  type TimelineRecordEdit,
  type TimeUnit,
} from '../../domain/timeline';

export interface ContextMenuOption {
  id: string;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  accent?: 'anemo';
}

export interface ActiveContextMenu {
  x: number;
  y: number;
  label: string;
  options: ContextMenuOption[];
  onSelect: (actionId: string) => void;
}

export interface TimeRangeContextValue {
  startMs: number;
  endMs: number;
}

export interface TimeRangeContextHandlers {
  selectDamages: (damageIds: string[]) => void;
  openAnalysis?: (
    target: 'analysis' | 'optimizer',
    payload: { scope: 'time-range'; recordIds: string[]; timeRange: TimeRangeContextValue },
  ) => void;
  clearTimeRange: () => void;
}

export function appendTimeRangeContextOptions(
  menuOptions: ContextMenuOption[],
  activeRange: TimeRangeContextValue | null,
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

export function handleTimeRangeContextAction(
  actionId: string,
  activeRange: TimeRangeContextValue | null,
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

export interface RecordContextMenuParams {
  x: number;
  y: number;
  locked: boolean;
  hasDerivedFrom: boolean;
  hasParentRecord: boolean;
  hasDamage: boolean;
  inObjective: boolean;
  selectedDamageIds: string[];
  hasOpenAnalysis: boolean;
  onCopy: () => void;
  onClone: () => void;
  onAlign: () => void;
  onJumpParent: () => void;
  onUngroup: () => void;
  onEditDamage: (edit: TimelineRecordEdit) => void;
  onOpenAnalysis: (target: 'analysis' | 'optimizer', recordIds: string[]) => void;
  onDelete: () => void;
}

export function buildRecordContextMenu(params: RecordContextMenuParams): ActiveContextMenu {
  const {
    x, y, locked, hasDerivedFrom, hasParentRecord, hasDamage, inObjective,
    selectedDamageIds, hasOpenAnalysis,
  } = params;
  const options: ContextMenuOption[] = [
    { id: 'copy', label: '复制' },
    { id: 'clone', label: '紧接末尾克隆', accent: 'anemo', disabled: locked },
    { id: 'align', label: '对齐至播放头', disabled: locked },
  ];
  if (hasDerivedFrom) {
    if (hasParentRecord) {
      options.push({ id: 'jump-parent', label: '定位父动作' });
    }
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

  return {
    x,
    y,
    label: '记录快捷操作',
    options,
    onSelect: actionId => {
      if (actionId === 'copy') params.onCopy();
      else if (actionId === 'clone') params.onClone();
      else if (actionId === 'align') params.onAlign();
      else if (actionId === 'jump-parent' && hasParentRecord) params.onJumpParent();
      else if (actionId === 'ungroup') params.onUngroup();
      else if (actionId === 'crit-expected') params.onEditDamage({ field: 'crit', value: 'expected' });
      else if (actionId === 'crit-critical') params.onEditDamage({ field: 'crit', value: 'critical' });
      else if (actionId === 'toggle-target') params.onEditDamage({ field: 'target', value: !inObjective });
      else if (actionId === 'open-analysis' && hasOpenAnalysis) params.onOpenAnalysis('analysis', selectedDamageIds);
      else if (actionId === 'open-optimizer' && hasOpenAnalysis) params.onOpenAnalysis('optimizer', selectedDamageIds);
      else if (actionId === 'delete') params.onDelete();
    },
  };
}

export interface BuffContextMenuParams {
  x: number;
  y: number;
  bar: ProjectedBuffBar;
  locked: boolean;
  splitTargets: readonly { id: string; name: string }[];
  onToggleDisable: () => void;
  onJumpTrigger: () => void;
  onUngroup: () => void;
  onSplit: (targetRecipientId: string) => void;
  onAlign: () => void;
  onDelete: () => void;
}

export function buildBuffContextMenu(params: BuffContextMenuParams): ActiveContextMenu {
  const { x, y, bar, locked, splitTargets } = params;
  const options: ContextMenuOption[] = [
    {
      id: 'toggle-disable',
      label: bar.disabled ? '启用此增益' : '禁用此增益',
      accent: bar.disabled ? 'anemo' : undefined,
      danger: !bar.disabled,
      disabled: locked,
    },
  ];
  if (bar.parentId) {
    options.push(
      { id: 'jump-trigger', label: '定位父记录' },
      { id: 'ungroup', label: '解除组合', disabled: locked },
    );
  } else if (bar.recordId && !bar.isConfirmedRecord) {
    options.push({ id: 'jump-trigger', label: '定位触发动作' });
  }
  if (bar.isConfirmedRecord && bar.recordId) {
    for (const target of splitTargets) {
      options.push({
        id: `split:${target.id}`,
        label: `拆分后半段给 ${target.name}`,
        accent: 'anemo',
        disabled: locked,
      });
    }
    options.push(
      { id: 'align', label: '对齐至播放头', disabled: locked },
      { id: 'delete', label: '删除增益记录', danger: true, disabled: locked },
    );
  }
  return {
    x,
    y,
    label: '增益快捷操作',
    options,
    onSelect: actionId => {
      if (actionId === 'toggle-disable') params.onToggleDisable();
      else if (actionId === 'jump-trigger' && (bar.parentId || bar.recordId)) params.onJumpTrigger();
      else if (actionId === 'ungroup' && bar.recordId) params.onUngroup();
      else if (actionId.startsWith('split:') && bar.recordId) params.onSplit(actionId.slice('split:'.length));
      else if (actionId === 'align' && bar.recordId) params.onAlign();
      else if (actionId === 'delete' && bar.recordId) params.onDelete();
    },
  };
}

export interface StateContextMenuParams {
  x: number;
  y: number;
  item: ProjectedStateItem;
  locked: boolean;
  onAlign: () => void;
  onDeleteOverride: () => void;
}

export function buildStateContextMenu(params: StateContextMenuParams): ActiveContextMenu {
  const { x, y, item, locked } = params;
  const options: ContextMenuOption[] = [
    { id: 'align', label: '对齐至播放头', disabled: locked },
  ];
  if (item.overrideId) {
    options.push({ id: 'delete-override', label: '删除状态', danger: true, disabled: locked });
  }
  return {
    x,
    y,
    label: item.stateLabel,
    options,
    onSelect: actionId => {
      if (locked) return;
      if (actionId === 'align') params.onAlign();
      else if (actionId === 'delete-override' && item.overrideId) params.onDeleteOverride();
    },
  };
}

export interface GlobalBuffLaneContextMenuParams {
  x: number;
  y: number;
  locked: boolean;
  canPaste: boolean;
  globalOptions: readonly TimelineQuickBuffOption[];
  activeRange: TimeRangeContextValue | null;
  rangeDamageIds: string[];
  timeRangeHandlers: TimeRangeContextHandlers;
  onSeek: () => void;
  onAddGlobalOption: (option: TimelineQuickBuffOption) => void;
  onOpenGlobalPicker: () => void;
  onPaste: () => void;
  onAddMarker: () => void;
  onToggleLock: () => void;
}

export function buildGlobalBuffLaneContextMenu(params: GlobalBuffLaneContextMenuParams): ActiveContextMenu {
  const { x, y, locked, canPaste, globalOptions, activeRange, rangeDamageIds, timeRangeHandlers } = params;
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
  appendTimeRangeContextOptions(options, activeRange, rangeDamageIds, Boolean(timeRangeHandlers.openAnalysis));
  return {
    x,
    y,
    label: '全局增益轨操作',
    options,
    onSelect: actionId => {
      if (handleTimeRangeContextAction(actionId, activeRange, rangeDamageIds, timeRangeHandlers)) return;
      if (actionId === 'seek') params.onSeek();
      else if (actionId.startsWith('add-global:')) {
        const option = globalOptions[Number(actionId.slice('add-global:'.length))];
        if (option) params.onAddGlobalOption(option);
      } else if (actionId === 'open-global-picker') params.onOpenGlobalPicker();
      else if (actionId === 'paste') params.onPaste();
      else if (actionId === 'marker') params.onAddMarker();
      else if (actionId === 'lock') params.onToggleLock();
    },
  };
}

export interface ActorLaneContextMenuParams {
  x: number;
  y: number;
  actorId: string;
  layer: TimelineLayerId;
  editableLayer: EditableLayerId | null;
  locked: boolean;
  canPaste: boolean;
  activeRange: TimeRangeContextValue | null;
  rangeDamageIds: string[];
  timeRangeHandlers: TimeRangeContextHandlers;
  onSeek: () => void;
  onOpenBuffPicker: () => void;
  onOpenStatePicker: () => void;
  onQuickAction: (kind: 'skill' | 'burst' | 'normal' | 'switch') => void;
  onPaste: () => void;
  onAddMarker: () => void;
  onToggleLock: (layer: EditableLayerId) => void;
}

export function buildActorLaneContextMenu(params: ActorLaneContextMenuParams): ActiveContextMenu {
  const { x, y, actorId, layer, editableLayer, locked, canPaste, activeRange, rangeDamageIds, timeRangeHandlers } = params;
  const options: ContextMenuOption[] = [
    { id: 'seek', label: '定位播放头至此' },
    ...(layer === 'buffs' ? [{ id: 'open-buff-picker', label: '在此添加增益…', accent: 'anemo' as const, disabled: locked || !actorId }] : []),
    ...(layer === 'state' ? [
      { id: 'open-state-picker', label: '在此添加状态…', accent: 'anemo' as const, disabled: locked || !actorId },
    ] : []),
    { id: 'add-skill', label: '在此插入战技 E', accent: 'anemo', disabled: !actorId },
    { id: 'add-burst', label: '在此插入爆发 Q', accent: 'anemo', disabled: !actorId },
    { id: 'add-normal', label: '在此插入普攻 A', disabled: !actorId },
    { id: 'add-swap', label: '在此插入切人', disabled: !actorId },
    { id: 'paste', label: '在此粘贴', disabled: !canPaste },
    { id: 'marker', label: '在此添加时间标记' },
  ];
  if (editableLayer) {
    options.push({ id: 'lock', label: locked ? '解锁当前图层' : '锁定当前图层' });
  }
  appendTimeRangeContextOptions(options, activeRange, rangeDamageIds, Boolean(timeRangeHandlers.openAnalysis));
  return {
    x,
    y,
    label: '轨道快捷操作',
    options,
    onSelect: actionId => {
      if (handleTimeRangeContextAction(actionId, activeRange, rangeDamageIds, timeRangeHandlers)) return;
      if (actionId === 'seek') params.onSeek();
      else if (actionId === 'open-buff-picker') params.onOpenBuffPicker();
      else if (actionId === 'open-state-picker') params.onOpenStatePicker();
      else if (actionId === 'add-skill') params.onQuickAction('skill');
      else if (actionId === 'add-burst') params.onQuickAction('burst');
      else if (actionId === 'add-normal') params.onQuickAction('normal');
      else if (actionId === 'add-swap') params.onQuickAction('switch');
      else if (actionId === 'paste') params.onPaste();
      else if (actionId === 'marker') params.onAddMarker();
      else if (actionId === 'lock' && editableLayer) params.onToggleLock(editableLayer);
    },
  };
}

export interface RulerContextMenuParams {
  x: number;
  y: number;
  clampedMs: number;
  activeRange: TimeRangeContextValue | null;
  rangeDamageIds: string[];
  timeRangeHandlers: TimeRangeContextHandlers;
  onAddMarker: () => void;
  onSetRangeStart: () => void;
  onSetRangeEnd: () => void;
  onSetTimeUnit: (unit: TimeUnit) => void;
  onFitScale: () => void;
}

export function buildRulerContextMenu(params: RulerContextMenuParams): ActiveContextMenu {
  const { x, y, clampedMs, activeRange, rangeDamageIds, timeRangeHandlers } = params;
  const options: ContextMenuOption[] = [
    { id: 'marker', label: '在此添加时间标记', accent: 'anemo' },
    { id: 'range-start', label: '设为时间区间起点', accent: 'anemo', disabled: clampedMs >= TIMELINE_MAX_MS },
    { id: 'range-end', label: '设为时间区间终点', accent: 'anemo', disabled: clampedMs <= 0 },
  ];
  appendTimeRangeContextOptions(options, activeRange, rangeDamageIds, Boolean(timeRangeHandlers.openAnalysis));
  options.push(
    { id: 'unit-s', label: '标尺口径：秒' },
    { id: 'unit-ms', label: '标尺口径：毫秒' },
    { id: 'unit-frame', label: '标尺口径：帧' },
    { id: 'fit', label: '全览' },
  );
  return {
    x,
    y,
    label: '时间标尺操作',
    options,
    onSelect: actionId => {
      if (handleTimeRangeContextAction(actionId, activeRange, rangeDamageIds, timeRangeHandlers)) return;
      if (actionId === 'marker') params.onAddMarker();
      else if (actionId === 'range-start' && clampedMs < TIMELINE_MAX_MS) params.onSetRangeStart();
      else if (actionId === 'range-end' && clampedMs > 0) params.onSetRangeEnd();
      else if (actionId === 'unit-s') params.onSetTimeUnit('s');
      else if (actionId === 'unit-ms') params.onSetTimeUnit('ms');
      else if (actionId === 'unit-frame') params.onSetTimeUnit('frame');
      else if (actionId === 'fit') params.onFitScale();
    },
  };
}
