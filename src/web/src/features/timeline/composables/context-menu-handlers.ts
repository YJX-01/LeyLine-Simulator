import { resolveDamageRecordIdsInRange, resolveSelectedDamageRecordIds, splitTimelineBuffInterval } from '@leyline/engine';
import type { StateOverride, TimelineBuff } from '@leyline/schema';
import type { Ref } from 'vue';
import type { QuickBuffOption } from '../../../entities/combat';
import {
  editTimelineRecord,
  isBuffBarEditable,
  type ProjectedBuffBar,
  type ProjectedStateItem,
  type TimelineRecordEdit,
} from '../domain';
import { applyTimelineStateOverrideEdit } from './timeline-command-context';
import {
  editProjectBuff,
  formatTimelineTime,
  TIMELINE_MAX_MS,
  type EditableLayerId,
  type TimelineLayerId,
  type TimelineTimeRange,
} from '../../../entities/project/timeline';
import type { TimelineEditorCommandActions, TimelineEditorSession, TimelineKeyboardShortcutsContext } from './keyboard-shortcuts';

type ContextMenuOption = {
  id: string;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  tone?: 'primary';
};

export type ActiveContextMenu = {
  x: number;
  y: number;
  label: string;
  options: ContextMenuOption[];
  onSelect: (actionId: string) => void;
};

type TimelineContextMenuNleActions = {
  onOpenRepeatDialog: (ids?: ReadonlySet<string>) => void;
  onOpenSaveSnippetDialog: (ids: ReadonlySet<string>) => void;
  onOpenInsertSnippetDialog: (targetMs: number) => void;
  onSplitStateAtCursor: (item: ProjectedStateItem) => void;
  onSplitBuffAtCursor: (bar: ProjectedBuffBar, recipientId?: string) => void;
  onTrimStateToCursor: (item: ProjectedStateItem) => void;
};

type TimeRangeContextHandlers = {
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
        { id: 'range-analysis', label: '区间转到伤害分析', tone: 'primary' },
        { id: 'range-optimizer', label: '区间转到圣遗物优化', tone: 'primary' },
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

function buildRecordContextMenu(
  pos: { x: number; y: number },
  state: {
    locked: boolean;
    hasDerivedFrom: boolean;
    hasParentRecord: boolean;
    hasDamage: boolean;
    inObjective: boolean;
    selectedDamageIds: string[];
    hasOpenAnalysis: boolean;
    hasNleActions: boolean;
  },
  onSelect: (actionId: string) => void,
): ActiveContextMenu {
  const {
    locked,
    hasDerivedFrom,
    hasParentRecord,
    hasDamage,
    inObjective,
    selectedDamageIds,
    hasOpenAnalysis,
    hasNleActions,
  } = state;
  const options: ContextMenuOption[] = [
    { id: 'copy', label: '复制' },
    { id: 'clone', label: '紧接末尾克隆', tone: 'primary', disabled: locked },
    { id: 'align', label: '对齐至播放头', disabled: locked },
  ];
  if (hasNleActions) {
    options.push(
      { id: 'repeat-selection', label: '重复轮次…', disabled: locked },
      { id: 'save-snippet', label: '存为轴片段' },
    );
  }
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
      { id: 'open-analysis', label: `${prefix}转到伤害分析`, tone: 'primary' },
      { id: 'open-optimizer', label: `${prefix}转到圣遗物优化`, tone: 'primary' },
    );
  }
  options.push({ id: 'delete', label: '删除', danger: true, disabled: locked });
  return { x: pos.x, y: pos.y, label: '记录快捷操作', options, onSelect };
}

function buildBuffContextMenu(
  pos: { x: number; y: number },
  state: {
    bar: ProjectedBuffBar;
    locked: boolean;
    canSplitAtCursor: boolean;
    splitTargets: readonly { id: string; name: string }[];
    hasSaveSnippet: boolean;
  },
  onSelect: (actionId: string) => void,
): ActiveContextMenu {
  const { bar, locked, canSplitAtCursor, splitTargets, hasSaveSnippet } = state;
  const options: ContextMenuOption[] = [{
    id: 'toggle-disable',
    label: bar.disabled ? '启用此增益' : '禁用此增益',
    tone: bar.disabled ? 'primary' : undefined,
    danger: !bar.disabled,
    disabled: locked,
  }];
  if (bar.meta.parentId) {
    options.push({ id: 'jump-trigger', label: '定位父记录' }, { id: 'ungroup', label: '解除组合', disabled: locked });
  } else if (bar.recordId && !bar.meta.isConfirmedRecord) {
    options.push({ id: 'jump-trigger', label: '定位触发动作' });
  }
  if (bar.meta.isConfirmedRecord && bar.recordId) {
    options.push({ id: 'split-at-cursor', label: '在播放头拆分（S）', tone: 'primary', disabled: !canSplitAtCursor });
    for (const target of splitTargets) {
      options.push({ id: `split:${target.id}`, label: `拆分后半段给 ${target.name}`, tone: 'primary', disabled: locked });
    }
    if (hasSaveSnippet) {
      options.push({ id: 'save-snippet', label: '存为轴片段' });
    }
    options.push(
      { id: 'align', label: '对齐至播放头', disabled: locked },
      { id: 'delete', label: '删除增益记录', danger: true, disabled: locked },
    );
  }
  return { x: pos.x, y: pos.y, label: '增益快捷操作', options, onSelect };
}

function buildStateContextMenu(
  pos: { x: number; y: number },
  state: {
    item: ProjectedStateItem;
    locked: boolean;
    canSplitAtCursor: boolean;
    canTrimEnd: boolean;
    hasSaveSnippet: boolean;
  },
  onSelect: (actionId: string) => void,
): ActiveContextMenu {
  const { item, locked, canSplitAtCursor, canTrimEnd, hasSaveSnippet } = state;
  const options: ContextMenuOption[] = [
    { id: 'copy', label: '复制' },
    { id: 'split-at-cursor', label: '在播放头拆分（S）', tone: 'primary', disabled: locked || !canSplitAtCursor },
  ];
  if (canTrimEnd) {
    options.push({ id: 'trim-end', label: '右边界截断至播放头', disabled: locked });
  }
  options.push({ id: 'align', label: '对齐至播放头', disabled: locked });
  if (hasSaveSnippet) {
    options.push({ id: 'save-snippet', label: '存为轴片段' });
  }
  if (item.parentId) {
    options.push(
      { id: 'jump-parent', label: '定位父动作' },
      { id: 'ungroup', label: '解除组合', disabled: locked },
    );
  }
  options.push({ id: 'delete', label: '删除', danger: true, disabled: locked });
  return {
    x: pos.x,
    y: pos.y,
    label: item.variable.label,
    options,
    onSelect: actionId => {
      if (actionId === 'copy' || actionId === 'save-snippet' || actionId === 'jump-parent' || !locked) onSelect(actionId);
    },
  };
}

function buildGlobalBuffLaneContextMenu(
  pos: { x: number; y: number },
  state: { locked: boolean; canPaste: boolean; hasInsertSnippet: boolean; globalOptions: readonly QuickBuffOption[]; range: MenuRangeState },
  onSelect: (actionId: string) => void,
): ActiveContextMenu {
  const { locked, canPaste, hasInsertSnippet, globalOptions, range } = state;
  const options: ContextMenuOption[] = [
    { id: 'seek', label: '定位播放头至此' },
    ...globalOptions.slice(0, 6).map((option, index) => ({
      id: `add-global:${index}`,
      label: `在此添加 ${option.label}`,
      tone: 'primary' as const,
      disabled: locked,
    })),
    { id: 'open-global-picker', label: '选择更多全局增益…', tone: 'primary', disabled: locked },
    { id: 'paste', label: '在此粘贴', disabled: !canPaste },
    ...(hasInsertSnippet ? [{ id: 'insert-snippet', label: '在此处插入片段…' }] : []),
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

function buildActorLaneContextMenu(
  pos: { x: number; y: number },
  state: { actorId: string; layer: TimelineLayerId; editableLayer: EditableLayerId | null; locked: boolean; canPaste: boolean; hasInsertSnippet: boolean; range: MenuRangeState },
  onSelect: (actionId: string) => void,
): ActiveContextMenu {
  const { actorId, layer, editableLayer, locked, canPaste, hasInsertSnippet, range } = state;
  const options: ContextMenuOption[] = [
    { id: 'seek', label: '定位播放头至此' },
    ...(layer === 'buffs' ? [{ id: 'open-buff-picker', label: '在此添加增益…', tone: 'primary' as const, disabled: locked || !actorId }] : []),
    ...(layer === 'state' ? [{ id: 'open-state-picker', label: '在此添加状态…', tone: 'primary' as const, disabled: locked || !actorId }] : []),
    { id: 'add-skill', label: '在此插入战技 E', tone: 'primary', disabled: !actorId },
    { id: 'add-burst', label: '在此插入爆发 Q', tone: 'primary', disabled: !actorId },
    { id: 'add-normal', label: '在此插入普攻 A', tone: 'primary', disabled: !actorId },
    { id: 'add-swap', label: '在此插入切人', disabled: !actorId },
    { id: 'paste', label: '在此粘贴', disabled: !canPaste },
    ...(hasInsertSnippet ? [{ id: 'insert-snippet', label: '在此处插入片段…' }] : []),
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

function buildRulerContextMenu(
  pos: { x: number; y: number },
  state: { clampedMs: number; range: MenuRangeState },
  onSelect: (actionId: string) => void,
): ActiveContextMenu {
  const { clampedMs, range } = state;
  const options: ContextMenuOption[] = [
    { id: 'marker', label: '在此添加时间标记', tone: 'primary' },
    { id: 'range-start', label: '设为时间区间起点', tone: 'primary', disabled: clampedMs >= TIMELINE_MAX_MS },
    { id: 'range-end', label: '设为时间区间终点', tone: 'primary', disabled: clampedMs <= 0 },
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

function findNextStateStartMs(
  overrides: readonly StateOverride[] | undefined,
  entry: StateOverride,
): number | undefined {
  let nextStart: number | undefined;
  for (const item of overrides ?? []) {
    if (item.actor !== entry.actor || item.stateKey !== entry.stateKey || item.startMs <= entry.startMs) continue;
    if (nextStart === undefined || item.startMs < nextStart) nextStart = item.startMs;
  }
  return nextStart;
}

function splitBuffAtCursorFallback(
  ctx: Parameters<typeof createTimelineContextMenuHandlers>[0],
  bar: ProjectedBuffBar,
): void {
  const { axis, editor, feedback } = ctx.session;
  if (editor.lockedLayers.buffs || !bar.meta.isConfirmedRecord || !bar.recordId) return;
  const existing = axis.project.buffs?.find(entry => entry.id === bar.recordId);
  if (!existing) return;
  const cutMs = Math.round(editor.cursorMs);
  if (!(cutMs > existing.startMs && cutMs < existing.endMs)) return;
  try {
    let created = null as TimelineBuff | null;
    axis.command(draft => {
      created = splitTimelineBuffInterval(draft, existing.id, cutMs);
    }, { skipSpawn: true, skipBuffSpawn: true, skipStateSpawn: true });
    const createdBuff = created as TimelineBuff | null;
    if (createdBuff) {
      const targetLaneId = createdBuff.recipientId ?? createdBuff.actorId;
      const createdBar = bar.globalKind
        ? ctx.choices.projection.value.globalBuffs.find(b => b.recordId === createdBuff.id)
        : ctx.choices.projection.value.byActor.get(targetLaneId)?.buffs.find(b => b.recordId === createdBuff.id);
      if (createdBar) editor.selectBuffBar(createdBar.id, [createdBuff.id]);
      else editor.setSelection([createdBuff.id]);
      axis.selectedId = createdBuff.id;
      feedback.statusHint.value = '已拆分增益条';
      feedback.error.value = '';
    }
  } catch (cause) {
    feedback.error.value = cause instanceof Error ? cause.message : '拆分增益失败。';
  }
}

function splitBuffToActor(ctx: Parameters<typeof createTimelineContextMenuHandlers>[0], bar: ProjectedBuffBar, targetRecipientId: string): void {
  const { axis, editor, feedback } = ctx.session;
  if (editor.lockedLayers.buffs) {
    feedback.statusHint.value = '已取消操作：增益层已锁定';
    return;
  }
  if (!bar.meta.isConfirmedRecord || !bar.recordId) return;
  const existing = axis.project.buffs?.find(entry => entry.id === bar.recordId);
  if (!existing) return;
  const cutMs = Math.round(editor.cursorMs);
  const cursorInside = cutMs > existing.startMs && cutMs < existing.endMs;
  if (cursorInside && ctx.nleActions?.onSplitBuffAtCursor) {
    ctx.nleActions.onSplitBuffAtCursor(bar, targetRecipientId);
    return;
  }
  const splitMs = cursorInside ? cutMs : Math.round((existing.startMs + existing.endMs) / 2);
  try {
    let created = null as TimelineBuff | null;
    axis.command(draft => {
      created = splitTimelineBuffInterval(draft, existing.id, splitMs, { recipientId: targetRecipientId });
    }, { skipSpawn: true, skipBuffSpawn: true, skipStateSpawn: true });
    const createdBuff = created as TimelineBuff | null;
    if (!createdBuff) return;
    axis.actorId = targetRecipientId;
    const createdBar = ctx.choices.projection.value.byActor.get(targetRecipientId)?.buffs.find(b => b.recordId === createdBuff.id);
    if (createdBar) editor.selectBuffBar(createdBar.id, [createdBuff.id]);
    else editor.setSelection([createdBuff.id]);
    axis.selectedId = createdBuff.id;
    const targetActor = axis.project.candidate.actors.find(a => a.id === targetRecipientId);
    const targetName = targetActor?.name ?? targetActor?.build?.character.identity.name ?? targetRecipientId;
    feedback.statusHint.value = `已于 ${formatTimelineTime(splitMs, editor.timeUnit, editor.fps)} 拆出后半段至 ${targetName} 轨`;
    feedback.error.value = '';
  } catch (cause) {
    feedback.error.value = cause instanceof Error ? cause.message : '拆分增益失败。';
  }
}

function alignStateItemToCursor(ctx: Parameters<typeof createTimelineContextMenuHandlers>[0], item: ProjectedStateItem): void {
  const { axis, editor, feedback } = ctx.session;
  const existing = axis.project.stateOverrides?.find(entry => entry.id === item.overrideId);
  if (!existing) return;
  const nextStart = Math.max(0, Math.round(editor.cursorMs));
  const nextEnd = existing.endMs === undefined
    ? undefined
    : nextStart + Math.max(10, existing.endMs - existing.startMs);
  try {
    applyTimelineStateOverrideEdit(axis, editor, {
      kind: 'update',
      id: existing.id,
      patch: { startMs: nextStart, endMs: nextEnd },
    }, { checkLocked: false });
    feedback.error.value = '';
  } catch (cause) {
    feedback.error.value = cause instanceof Error ? cause.message : '对齐状态失败。';
  }
}

function createLaneContextMenu(
  ctx: Parameters<typeof createTimelineContextMenuHandlers>[0],
  timeRangeHandlers: TimeRangeContextHandlers,
  target: { event: MouseEvent; actorId: string; layer: TimelineLayerId; timeMs: number },
): ActiveContextMenu {
  const { axis, editor } = ctx.session;
  const { event, actorId, layer, timeMs } = target;
  const editableLayer: EditableLayerId | null = layer === 'auras' || layer === 'monster' ? null : layer;
  const locked = editableLayer ? editor.lockedLayers[editableLayer] : false;
  const range = {
    activeRange: editor.timeRange,
    rangeDamageIds: resolveDamageRecordIdsInRange(axis.project, editor.timeRange),
    handlers: timeRangeHandlers,
  };
  const pos = { x: event.clientX, y: event.clientY };
  const { pause } = ctx.transport;
  const { records, inserts, clipboard } = ctx.actions;

  if (actorId === '__global__' && layer === 'buffs') {
    const globalOptions = ctx.choices.buffChoices.value.all.filter(option => Boolean(option.globalKind));
    return buildGlobalBuffLaneContextMenu(pos, {
      locked,
      canPaste: Boolean(editor.clipboard),
      hasInsertSnippet: Boolean(ctx.nleActions),
      globalOptions,
      range,
    }, actionId => {
      if (actionId === 'seek') {
        pause();
        editor.setCursor(timeMs);
      } else if (actionId.startsWith('add-global:')) {
        const option = globalOptions[Number(actionId.slice('add-global:'.length))];
        if (option) inserts.recordBuffChoice(option, { startMs: timeMs });
      } else if (actionId === 'open-global-picker') {
        pause();
        editor.setCursor(timeMs);
        editor.setFocusLayer('buffs', { global: true });
        editor.buffPickerOpen = true;
      } else if (actionId === 'paste') {
        clipboard.pasteClipboard(timeMs);
      } else if (actionId === 'insert-snippet') {
        ctx.nleActions?.onOpenInsertSnippetDialog(Number.isFinite(timeMs) ? timeMs : editor.cursorMs);
      } else if (actionId === 'marker') {
        editor.setCursor(timeMs);
        editor.addOrJumpMarker();
      } else if (actionId === 'lock') {
        editor.toggleLayerLock('buffs');
      }
    });
  }
  return buildActorLaneContextMenu(pos, {
    actorId,
    layer,
    editableLayer,
    locked,
    canPaste: Boolean(editor.clipboard),
    hasInsertSnippet: Boolean(ctx.nleActions),
    range,
  }, actionId => {
    if (actionId === 'seek') {
      pause();
      editor.setCursor(timeMs);
    } else if (actionId === 'open-buff-picker') {
      pause();
      editor.setCursor(timeMs);
      if (actorId) axis.actorId = actorId;
      editor.setFocusLayer('buffs');
      editor.buffPickerOpen = true;
    } else if (actionId === 'open-state-picker') {
      pause();
      editor.setCursor(timeMs);
      if (actorId) axis.actorId = actorId;
      editor.setFocusLayer('state');
      editor.openStateOverrideDialog({ actorId, startMs: timeMs });
    } else if (actionId === 'add-skill') {
      records.handleQuickAction('skill', timeMs, actorId);
    } else if (actionId === 'add-burst') {
      records.handleQuickAction('burst', timeMs, actorId);
    } else if (actionId === 'add-normal') {
      records.handleQuickAction('normal', timeMs, actorId);
    } else if (actionId === 'add-swap') {
      records.handleQuickAction('switch', timeMs, actorId);
    } else if (actionId === 'paste') {
      clipboard.pasteClipboard(timeMs);
    } else if (actionId === 'insert-snippet') {
      ctx.nleActions?.onOpenInsertSnippetDialog(Number.isFinite(timeMs) ? timeMs : editor.cursorMs);
    } else if (actionId === 'marker') {
      editor.setCursor(timeMs);
      editor.addOrJumpMarker();
    } else if (actionId === 'lock' && editableLayer) {
      editor.toggleLayerLock(editableLayer);
    }
  });
}

export function createTimelineContextMenuHandlers(ctx: {
  session: TimelineEditorSession;
  choices: Pick<TimelineKeyboardShortcutsContext['choices'], 'projection' | 'buffChoices'>;
  contextMenu: Ref<ActiveContextMenu | null>;
  transport: { pause: () => void; fitScale: () => void; locateRecord: (targetId: string, fallbackActorId: string) => void };
  actions: TimelineEditorCommandActions;
  onOpenAnalysis?: (
    target: 'analysis' | 'optimizer',
    payload: { scope: 'selection' | 'time-range'; recordIds: string[]; timeRange?: TimelineTimeRange },
  ) => void;
  nleActions?: TimelineContextMenuNleActions;
}) {
  const { axis, editor, feedback } = ctx.session;
  const { error, statusHint } = feedback;
  const { contextMenu, transport, actions, onOpenAnalysis, nleActions } = ctx;
  const { fitScale, locateRecord } = transport;
  const { records, inserts, clipboard } = actions;

  const timeRangeHandlers: TimeRangeContextHandlers = {
    selectDamages: damageIds => {
      editor.setSelection(damageIds);
      axis.selectedId = damageIds[0];
      statusHint.value = `已选中区间内 ${damageIds.length} 条伤害`;
    },
    openAnalysis: onOpenAnalysis,
    clearTimeRange: () => editor.clearTimeRange(),
  };

  function openRecordContextMenu(event: MouseEvent, id: string) {
    const rec = axis.project.timeline.find(entry => entry.id === id);
    if (!rec) return;
    if (!editor.selectedIds.includes(id)) {
      editor.setSelection([id]);
      axis.selectedId = id;
      axis.actorId = rec.actor;
    }
    const parentId = rec.derivedFrom?.actionRecordId;
    const parentRecord = parentId ? axis.project.timeline.find(entry => entry.id === parentId) : undefined;
    const activeSelectionIds = editor.selectedIds.includes(id) ? editor.selectedIds : [id];
    const selectedDamageIds = resolveSelectedDamageRecordIds(axis.project, activeSelectionIds);
    const inObjective = !axis.project.objective.damageIds || axis.project.objective.damageIds.includes(id);
    const editDamage = (edit: TimelineRecordEdit) => {
      if (editor.lockedLayers.damage) {
        statusHint.value = '伤害层已锁定，解锁后再编辑';
        return;
      }
      try {
        axis.command(draft => editTimelineRecord(draft, id, edit));
      } catch (cause) {
        error.value = cause instanceof Error ? cause.message : '伤害记录修改失败。';
      }
    };

    contextMenu.value = buildRecordContextMenu(
      { x: event.clientX, y: event.clientY },
      {
        locked: records.isRecordLocked(rec),
        hasDerivedFrom: Boolean(rec.derivedFrom),
        hasParentRecord: Boolean(parentRecord),
        hasDamage: Boolean(rec.damage),
        inObjective,
        selectedDamageIds,
        hasOpenAnalysis: Boolean(onOpenAnalysis),
        hasNleActions: Boolean(nleActions),
      },
      actionId => {
        if (actionId === 'copy') {
          clipboard.copySelection();
        } else if (actionId === 'clone') {
          clipboard.cloneSelection();
        } else if (actionId === 'repeat-selection') {
          nleActions?.onOpenRepeatDialog(new Set(activeSelectionIds));
        } else if (actionId === 'save-snippet') {
          nleActions?.onOpenSaveSnippetDialog(new Set(activeSelectionIds));
        } else if (actionId === 'align') {
          records.handleMoveRecord(id, editor.cursorMs);
        } else if (actionId === 'jump-parent' && parentRecord) {
          locateRecord(parentRecord.id, parentRecord.actor);
        } else if (actionId === 'ungroup') {
          try {
            axis.command(draft => editTimelineRecord(draft, id, { field: 'ungroup' }));
            statusHint.value = '已解除与父动作的组合联动';
            error.value = '';
          } catch (cause) {
            error.value = cause instanceof Error ? cause.message : '解组失败。';
          }
        } else if (actionId === 'crit-expected') {
          editDamage({ field: 'crit', value: 'expected' });
        } else if (actionId === 'crit-critical') {
          editDamage({ field: 'crit', value: 'critical' });
        } else if (actionId === 'toggle-target') {
          editDamage({ field: 'target', value: !inObjective });
        } else if (actionId === 'open-analysis' && onOpenAnalysis) {
          onOpenAnalysis('analysis', { scope: 'selection', recordIds: selectedDamageIds });
        } else if (actionId === 'open-optimizer' && onOpenAnalysis) {
          onOpenAnalysis('optimizer', { scope: 'selection', recordIds: selectedDamageIds });
        } else if (actionId === 'delete') {
          clipboard.deleteSelection();
        }
      },
    );
  }

  function openBuffContextMenu(event: MouseEvent, bar: ProjectedBuffBar) {
    inserts.selectBuffBar(bar, false, false);
    const existing = bar.recordId ? axis.project.buffs?.find(entry => entry.id === bar.recordId) : undefined;
    const cutMs = Math.round(editor.cursorMs);
    const editable = isBuffBarEditable(bar, editor.lockedLayers.buffs);
    const canSplitAtCursor = Boolean(editable && existing && cutMs > existing.startMs && cutMs < existing.endMs);
    const canSplit = Boolean(bar.meta.isConfirmedRecord && bar.recordId && bar.meta.supportsRecipient && bar.endMs - bar.startMs >= 2);
    const splitTargets = canSplit
      ? axis.project.candidate.actors
        .filter(actor => actor.id !== bar.recipientId)
        .map(actor => ({ id: actor.id, name: actor.name ?? actor.build?.character.identity.name ?? actor.id }))
      : [];

    contextMenu.value = buildBuffContextMenu(
      { x: event.clientX, y: event.clientY },
      {
        bar,
        locked: editor.lockedLayers.buffs,
        canSplitAtCursor,
        splitTargets,
        hasSaveSnippet: Boolean(nleActions),
      },
      actionId => {
        if (actionId === 'toggle-disable') {
          try {
            axis.command(draft => editProjectBuff(draft, {
              kind: 'toggle-revision',
              instanceIds: bar.instanceIds,
              disabled: !bar.disabled,
              recordId: bar.meta.isConfirmedRecord ? bar.recordId : undefined,
            }));
            error.value = '';
          } catch (cause) { error.value = cause instanceof Error ? cause.message : '增益状态切换失败。'; }
        } else if (actionId === 'jump-trigger' && (bar.meta.parentId || bar.recordId)) {
          locateRecord(bar.meta.parentId ?? bar.recordId!, bar.ownerId);
        } else if (actionId === 'ungroup' && bar.recordId) {
          try {
            axis.command(draft => editProjectBuff(draft, { kind: 'ungroup', id: bar.recordId! }));
            statusHint.value = '已解除增益与父记录的联动';
            error.value = '';
          } catch (cause) {
            error.value = cause instanceof Error ? cause.message : '解组失败。';
          }
        } else if (actionId === 'split-at-cursor' && bar.recordId) {
          if (nleActions) nleActions.onSplitBuffAtCursor(bar);
          else splitBuffAtCursorFallback(ctx, bar);
        } else if (actionId.startsWith('split:') && bar.recordId) {
          splitBuffToActor(ctx, bar, actionId.slice('split:'.length));
        } else if (actionId === 'save-snippet' && bar.recordId) {
          const ids = editor.selectedIds.includes(bar.recordId) ? editor.selectedIds : [bar.recordId];
          nleActions?.onOpenSaveSnippetDialog(new Set(ids));
        } else if (actionId === 'align' && bar.recordId) {
          records.handleMoveRecord(bar.recordId, editor.cursorMs);
        } else if (actionId === 'delete' && bar.recordId) {
          clipboard.deleteSelection();
        }
      },
    );
  }

  function openStateContextMenu(event: MouseEvent, item: ProjectedStateItem) {
    const stateId = item.overrideId;
    if (!editor.selectedIds.includes(stateId)) {
      axis.actorId = item.actorId;
      axis.selectedId = stateId;
      editor.selectStateItem(stateId, [stateId]);
    }
    const existing = axis.project.stateOverrides?.find(entry => entry.id === stateId);
    const cutMs = Math.round(editor.cursorMs);
    const nextStart = existing?.endMs === undefined
      ? (existing ? findNextStateStartMs(axis.project.stateOverrides, existing) : undefined)
      : existing.endMs;
    const canSplitAtCursor = Boolean(existing && cutMs > existing.startMs && cutMs < (nextStart ?? TIMELINE_MAX_MS));
    const canTrimEnd = Boolean(existing && cutMs > existing.startMs && (existing.endMs === undefined || cutMs < existing.endMs));
    contextMenu.value = buildStateContextMenu(
      { x: event.clientX, y: event.clientY },
      {
        item,
        locked: editor.lockedLayers.state,
        canSplitAtCursor,
        canTrimEnd,
        hasSaveSnippet: Boolean(nleActions),
      },
      actionId => {
        if (actionId === 'copy') {
          clipboard.copySelection();
        } else if (actionId === 'split-at-cursor') {
          if (nleActions) nleActions.onSplitStateAtCursor(item);
          else if (canSplitAtCursor) {
            try {
              const outcome = applyTimelineStateOverrideEdit(axis, editor, {
                kind: 'split',
                id: stateId,
                splitMs: cutMs,
              });
              if (outcome.status === 'applied' && outcome.createdId) error.value = '';
            } catch (cause) {
              error.value = cause instanceof Error ? cause.message : '拆分状态条失败。';
            }
          }
        } else if (actionId === 'trim-end') {
          if (nleActions) nleActions.onTrimStateToCursor(item);
          else if (canTrimEnd) {
            try {
              const outcome = applyTimelineStateOverrideEdit(axis, editor, {
                kind: 'trim-end',
                id: stateId,
                endMs: cutMs,
              });
              if (outcome.status === 'applied' && outcome.changed !== false) error.value = '';
            } catch (cause) {
              error.value = cause instanceof Error ? cause.message : '截断状态条失败。';
            }
          }
        } else if (actionId === 'save-snippet') {
          const ids = editor.selectedIds.includes(stateId) ? editor.selectedIds : [stateId];
          nleActions?.onOpenSaveSnippetDialog(new Set(ids));
        } else if (actionId === 'align') {
          alignStateItemToCursor(ctx, item);
        } else if (actionId === 'jump-parent' && item.parentId) {
          const parentRecord = axis.project.timeline.find(entry => entry.id === item.parentId);
          locateRecord(item.parentId, parentRecord?.actor ?? item.actorId);
        } else if (actionId === 'ungroup') {
          const outcome = applyTimelineStateOverrideEdit(axis, editor, { kind: 'ungroup', id: stateId }, {
            checkLocked: false,
          });
          if (outcome.status === 'applied') {
            statusHint.value = '已解除状态与父动作的联动';
            error.value = '';
          }
        } else if (actionId === 'delete') {
          clipboard.deleteSelection();
        }
      },
    );
  }

  function openLaneContextMenu(event: MouseEvent, actorId: string, layer: TimelineLayerId, timeMs: number) {
    contextMenu.value = createLaneContextMenu(ctx, timeRangeHandlers, { event, actorId, layer, timeMs });
  }

  function openRulerContextMenu(event: MouseEvent, timeMs: number) {
    const clampedMs = Math.max(0, Math.min(TIMELINE_MAX_MS, Math.round(timeMs)));
    const activeRange = editor.timeRange;
    const range = {
      activeRange,
      rangeDamageIds: resolveDamageRecordIdsInRange(axis.project, activeRange),
      handlers: timeRangeHandlers,
    };
    const focusTimeRange = (next: TimelineTimeRange) => {
      editor.setTimeRange(next);
      editor.setSelection([]);
      axis.selectedId = '';
      editor.inspectorOpen = true;
    };
    contextMenu.value = buildRulerContextMenu({ x: event.clientX, y: event.clientY }, { clampedMs, range }, actionId => {
      if (actionId === 'marker') {
        editor.setCursor(clampedMs);
        editor.addOrJumpMarker();
      } else if (actionId === 'range-start' && clampedMs < TIMELINE_MAX_MS) {
        const fallbackEnd = Math.min(TIMELINE_MAX_MS, Math.max(clampedMs + 5000, ...axis.project.timeline.map(entry => entry.timeMs)));
        const nextEnd = activeRange && clampedMs < activeRange.endMs ? activeRange.endMs : fallbackEnd;
        if (nextEnd > clampedMs) focusTimeRange({ startMs: clampedMs, endMs: nextEnd });
      } else if (actionId === 'range-end' && clampedMs > 0) {
        if (activeRange && clampedMs > activeRange.startMs) focusTimeRange({ startMs: activeRange.startMs, endMs: clampedMs });
        else focusTimeRange({ startMs: editor.cursorMs < clampedMs ? editor.cursorMs : 0, endMs: clampedMs });
      } else if (actionId === 'unit-s') editor.setTimeUnit('s');
      else if (actionId === 'unit-ms') editor.setTimeUnit('ms');
      else if (actionId === 'unit-frame') editor.setTimeUnit('frame');
      else if (actionId === 'fit') fitScale();
    });
  }

  function handleContextMenuSelect(actionId: string) {
    const active = contextMenu.value;
    contextMenu.value = null;
    active?.onSelect(actionId);
  }

  return {
    openRecordContextMenu,
    openBuffContextMenu,
    openStateContextMenu,
    openLaneContextMenu,
    openRulerContextMenu,
    handleContextMenuSelect,
  };
}
