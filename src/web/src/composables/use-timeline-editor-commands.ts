import { onBeforeUnmount, onMounted, ref, type ComputedRef, type Ref, type WritableComputedRef } from 'vue';
import type { CalculatorHitChoice } from '../domain/calculator';
import {
  clampScale,
  editProjectBuff,
  editTimelineRecord,
  formatTimelineTime,
  matchesShortcutEvent,
  resolveDamageRecordIdsInRange,
  resolveSelectedDamageRecordIds,
  stepMsForNavigation,
  TIMELINE_MAX_MS,
  type EditableLayerId,
  type PaletteSlotId,
  type ProjectedBuffBar,
  type ProjectedStateItem,
  type QuickActionKind,
  type TimelineLayerId,
  type TimelineProjection,
  type TimelineQuickBuffOption,
  type TimelineQuickDamageOption,
  type TimelineRecordEdit,
  type TimelineShortcutActionId,
} from '../domain/timeline';
import {
  nextStateOverrideId,
  removeStateOverride,
  updateStateOverride,
  upsertStateOverrideInterval,
} from '../domain/workbench/state-override';
import { defaultOverrideValueForVariable, listActorStateVariables } from '../domain/timeline';
import type { useAxisEditorStore } from '../stores/axis-editor';
import type { useAxisWorkspaceStore } from '../stores/axis-workspace';
import type { useLibraryPreferencesStore } from '../stores/library-preferences';

export interface ActiveContextMenu {
  x: number;
  y: number;
  label: string;
  options: { id: string; label: string; danger?: boolean; disabled?: boolean; accent?: 'anemo' }[];
  onSelect: (actionId: string) => void;
}

export interface UseTimelineEditorCommandsOptions {
  axis: ReturnType<typeof useAxisWorkspaceStore>;
  editor: ReturnType<typeof useAxisEditorStore>;
  preferences: ReturnType<typeof useLibraryPreferencesStore>;
  projection: ComputedRef<TimelineProjection>;
  damageChoicesBundle: ComputedRef<{ quick: TimelineQuickDamageOption[] }>;
  buffChoicesBundle: ComputedRef<{ all: TimelineQuickBuffOption[]; quick: TimelineQuickBuffOption[] }>;
  error: Ref<string>;
  statusHint: WritableComputedRef<string>;
  pause: () => void;
  togglePlay: () => void;
  fitScale: () => void;
  ensureCursorVisible?: () => void;
  locateRecord: (targetId: string, fallbackActorId: string) => void;
  selectActorSmart: (actorId: string) => void;
  handleQuickAction: (kind: QuickActionKind, atMs?: number, actorOverride?: string) => void;
  triggerActionSlotShortcut?: (slotId: PaletteSlotId) => boolean;
  handleRecordDamageChoice: (choice: CalculatorHitChoice, atMs?: number) => void;
  handleRecordBuffChoice: (option: TimelineQuickBuffOption, insertOptions?: { startMs?: number; durationMs?: number }) => void;
  handleQuickStateChoice: (option: import('../domain/timeline').ActorStateVariableOption, insertOptions?: { actorId?: string; startMs?: number; durationMs?: number }) => void;
  handleSelectBuffBar: (bar: ProjectedBuffBar, additive: boolean, range: boolean) => void;
  handleClearSelection: () => void;
  isRecordLocked: (record: ReturnType<typeof useAxisWorkspaceStore>['project']['timeline'][number]) => boolean;
  handleMoveRecord: (id: string, nextMs: number) => void;
  deleteActiveSelection: () => boolean;
  cutActiveSelection: () => boolean;
  copyActiveSelection: () => boolean;
  pasteClipboard: (targetMs?: number) => void;
  cloneActiveSelection: () => void;
  onOpenAnalysis?: (
    target: 'analysis' | 'optimizer',
    payload: { scope: 'selection' | 'time-range'; recordIds: string[]; timeRange?: { startMs: number; endMs: number } },
  ) => void;
}

const LAYER_SHORTCUT_ENTRIES: readonly [TimelineShortcutActionId, TimelineLayerId][] = [
  ['layerAction', 'action'],
  ['layerDamage', 'damage'],
  ['layerBuffs', 'buffs'],
  ['layerEnergy', 'energy'],
  ['layerAuras', 'auras'],
  ['layerMonster', 'monster'],
  ['layerState', 'state'],
];

const ACTOR_SHORTCUT_IDS: readonly TimelineShortcutActionId[] = ['actor1', 'actor2', 'actor3', 'actor4'];

const QUICK_SLOT_SHORTCUT_IDS: readonly TimelineShortcutActionId[] = [
  'quickSlot1',
  'quickSlot2',
  'quickSlot3',
  'quickSlot4',
  'quickSlot5',
  'quickSlot6',
];

const ACTION_SHORTCUT_ENTRIES: readonly [TimelineShortcutActionId, PaletteSlotId, QuickActionKind][] = [
  ['actionEntry', 'entry', 'entry'],
  ['actionSpecialSkill', 'special-skill', 'special-skill'],
  ['actionSpecialBurst', 'special-burst', 'special-burst'],
  ['actionNormal', 'normal', 'normal'],
  ['actionCharged', 'charged', 'charged'],
  ['actionSkill', 'skill', 'skill'],
  ['actionBurst', 'burst', 'burst'],
  ['actionSwitch', 'switch', 'switch'],
  ['actionDash', 'dash', 'dash'],
  ['actionJump', 'jump', 'jump'],
  ['actionPlunge', 'plunge', 'plunge'],
];

export function useTimelineEditorCommands(options: UseTimelineEditorCommandsOptions) {
  const {
    axis,
    editor,
    preferences,
    projection,
    damageChoicesBundle,
    buffChoicesBundle,
    error,
    statusHint,
    pause,
    togglePlay,
    fitScale,
    ensureCursorVisible,
    locateRecord,
    selectActorSmart,
    handleQuickAction,
    triggerActionSlotShortcut,
    handleRecordDamageChoice,
    handleRecordBuffChoice,
    handleQuickStateChoice,
    handleSelectBuffBar,
    handleClearSelection,
    isRecordLocked,
    handleMoveRecord,
    deleteActiveSelection,
    cutActiveSelection,
    copyActiveSelection,
    pasteClipboard,
    cloneActiveSelection,
    onOpenAnalysis,
  } = options;

  const contextMenu = ref<ActiveContextMenu | null>(null);

  function openRecordContextMenu(event: MouseEvent, id: string) {
    const rec = axis.project.timeline.find(entry => entry.id === id);
    if (!rec) return;
    if (!editor.selectedIds.includes(id)) {
      editor.setSelection([id]);
      axis.selectedId = id;
      axis.actorId = rec.actor;
    }
    const locked = isRecordLocked(rec);
    const parentId = rec.derivedFrom?.actionRecordId;
    const parentRecord = parentId ? axis.project.timeline.find(entry => entry.id === parentId) : undefined;

    function editDamage(edit: TimelineRecordEdit) {
      if (editor.lockedLayers.damage) {
        statusHint.value = '伤害层已锁定，解锁后再编辑';
        return;
      }
      try {
        axis.command(draft => editTimelineRecord(draft, id, edit));
      } catch (cause) {
        error.value = cause instanceof Error ? cause.message : '伤害记录修改失败。';
      }
    }

    const inObjective = !axis.project.objective.damageIds || axis.project.objective.damageIds.includes(id);
    const menuOptions: ActiveContextMenu['options'] = [
      { id: 'copy', label: '复制' },
      { id: 'clone', label: '紧接末尾克隆', accent: 'anemo', disabled: locked },
      { id: 'align', label: '对齐至播放头', disabled: locked },
    ];
    if (rec.derivedFrom) {
      if (parentRecord) {
        menuOptions.push({ id: 'jump-parent', label: '定位父动作' });
      }
      menuOptions.push({ id: 'ungroup', label: '解除组合', disabled: locked });
    }
    if (rec.damage) {
      menuOptions.push(
        { id: 'crit-expected', label: '暴击：静态期望', disabled: locked },
        { id: 'crit-critical', label: '暴击：明确暴击', disabled: locked },
        { id: 'toggle-target', label: inObjective ? '移出目标伤害' : '计入目标伤害', disabled: locked },
      );
    }
    const activeSelectionIds = editor.selectedIds.includes(id) ? editor.selectedIds : [id];
    const selectedDamageIds = resolveSelectedDamageRecordIds(axis.project, activeSelectionIds);
    if (selectedDamageIds.length > 0 && onOpenAnalysis) {
      const prefix = selectedDamageIds.length > 1 ? `所选 ${selectedDamageIds.length} 段` : '';
      menuOptions.push(
        { id: 'open-analysis', label: `${prefix}转到伤害分析`, accent: 'anemo' },
        { id: 'open-optimizer', label: `${prefix}转到圣遗物优化`, accent: 'anemo' },
      );
    }
    menuOptions.push({ id: 'delete', label: '删除', danger: true, disabled: locked });
    contextMenu.value = {
      x: event.clientX,
      y: event.clientY,
      label: '记录快捷操作',
      options: menuOptions,
      onSelect: actionId => {
        if (actionId === 'copy') copyActiveSelection();
        else if (actionId === 'clone') cloneActiveSelection();
        else if (actionId === 'align') handleMoveRecord(id, editor.cursorMs);
        else if (actionId === 'jump-parent' && parentRecord) {
          locateRecord(parentRecord.id, parentRecord.actor);
        } else if (actionId === 'ungroup') {
          try {
            axis.command(draft => editTimelineRecord(draft, id, { field: 'ungroup' }));
            statusHint.value = '已解除与父动作的组合联动';
            error.value = '';
          } catch (cause) {
            error.value = cause instanceof Error ? cause.message : '解组失败。';
          }
        }
        else if (actionId === 'crit-expected') editDamage({ field: 'crit', value: 'expected' });
        else if (actionId === 'crit-critical') editDamage({ field: 'crit', value: 'critical' });
        else if (actionId === 'toggle-target') editDamage({ field: 'target', value: !inObjective });
        else if (actionId === 'open-analysis' && onOpenAnalysis) {
          onOpenAnalysis('analysis', { scope: 'selection', recordIds: selectedDamageIds });
        } else if (actionId === 'open-optimizer' && onOpenAnalysis) {
          onOpenAnalysis('optimizer', { scope: 'selection', recordIds: selectedDamageIds });
        }
        else if (actionId === 'delete') deleteActiveSelection();
      },
    };
  }

  function openBuffContextMenu(event: MouseEvent, bar: ProjectedBuffBar) {
    handleSelectBuffBar(bar, false, false);
    const locked = editor.lockedLayers.buffs;
    const menuOptions: ActiveContextMenu['options'] = [
      {
        id: 'toggle-disable',
        label: bar.disabled ? '启用此增益' : '禁用此增益',
        accent: bar.disabled ? 'anemo' : undefined,
        danger: !bar.disabled,
        disabled: locked,
      },
    ];
    if (bar.parentId) {
      menuOptions.push(
        { id: 'jump-trigger', label: '定位父记录' },
        { id: 'ungroup', label: '解除组合', disabled: locked },
      );
    } else if (bar.recordId && !bar.isConfirmedRecord) {
      menuOptions.push({ id: 'jump-trigger', label: '定位触发动作' });
    }
    if (bar.isConfirmedRecord && bar.recordId) {
      const canSplit = Boolean(bar.supportsRecipient && bar.endMs - bar.startMs >= 2);
      const splitTargets = canSplit
        ? axis.project.candidate.actors.filter(actor => actor.id !== bar.recipientId)
        : [];
      for (const target of splitTargets) {
        const name = target.name ?? target.build?.character.identity.name ?? target.id;
        menuOptions.push({
          id: `split:${target.id}`,
          label: `拆分后半段给 ${name}`,
          accent: 'anemo',
          disabled: locked,
        });
      }
      menuOptions.push(
        { id: 'align', label: '对齐至播放头', disabled: locked },
        { id: 'delete', label: '删除增益记录', danger: true, disabled: locked },
      );
    }
    contextMenu.value = {
      x: event.clientX,
      y: event.clientY,
      label: '增益快捷操作',
      options: menuOptions,
      onSelect: actionId => {
        if (actionId === 'toggle-disable') {
          try {
            axis.command(draft => editProjectBuff(draft, {
              kind: 'toggle-revision',
              instanceIds: bar.instanceIds,
              disabled: !bar.disabled,
              recordId: bar.isConfirmedRecord ? bar.recordId : undefined,
            }));
            error.value = '';
          } catch (cause) {
            error.value = cause instanceof Error ? cause.message : '增益状态切换失败。';
          }
        } else if (actionId === 'jump-trigger' && (bar.parentId || bar.recordId)) {
          const targetId = bar.parentId ?? bar.recordId!;
          locateRecord(targetId, bar.ownerId);
        } else if (actionId === 'ungroup' && bar.recordId) {
          try {
            axis.command(draft => editProjectBuff(draft, { kind: 'ungroup', id: bar.recordId! }));
            statusHint.value = '已解除增益与父记录的联动';
            error.value = '';
          } catch (cause) {
            error.value = cause instanceof Error ? cause.message : '解组失败。';
          }
        } else if (actionId.startsWith('split:') && bar.recordId) {
          const targetRecipientId = actionId.slice('split:'.length);
          const splitMs = editor.cursorMs > bar.startMs && editor.cursorMs < bar.endMs
            ? editor.cursorMs
            : Math.round((bar.startMs + bar.endMs) / 2);
          try {
            const beforeIds = new Set((axis.project.buffs ?? []).map(entry => entry.id));
            axis.command(draft => editProjectBuff(draft, {
              kind: 'split',
              id: bar.recordId!,
              splitMs,
              recipientId: targetRecipientId,
            }));
            const created = (axis.project.buffs ?? []).find(entry => !beforeIds.has(entry.id));
            if (created) {
              axis.actorId = targetRecipientId;
              const createdBar = projection.value.byActor.get(targetRecipientId)?.buffs.find(b => b.recordId === created.id);
              if (createdBar) editor.selectBuffBar(createdBar.id, [created.id]);
              else editor.setSelection([created.id]);
              axis.selectedId = created.id;
            }
            const targetActor = axis.project.candidate.actors.find(a => a.id === targetRecipientId);
            const targetName = targetActor?.name ?? targetActor?.build?.character.identity.name ?? targetRecipientId;
            statusHint.value = `已于 ${formatTimelineTime(splitMs, editor.timeUnit, editor.fps)} 拆出后半段至 ${targetName} 轨`;
            error.value = '';
          } catch (cause) {
            error.value = cause instanceof Error ? cause.message : '拆分增益失败。';
          }
        } else if (actionId === 'align' && bar.recordId) {
          handleMoveRecord(bar.recordId, editor.cursorMs);
        } else if (actionId === 'delete' && bar.recordId) {
          deleteActiveSelection();
        }
      },
    };
  }

  function openStateContextMenu(event: MouseEvent, item: ProjectedStateItem) {
    axis.actorId = item.actorId;
    axis.selectedId = '';
    editor.selectStateItem(item.id);
    const locked = editor.lockedLayers.state;
    const menuOptions: ActiveContextMenu['options'] = [
      { id: 'align', label: '对齐至播放头', disabled: locked },
    ];
    if (item.overrideId) {
      menuOptions.push({ id: 'delete-override', label: '删除状态', danger: true, disabled: locked });
    }
    contextMenu.value = {
      x: event.clientX,
      y: event.clientY,
      label: item.stateLabel,
      options: menuOptions,
      onSelect: actionId => {
        if (locked) return;
        if (actionId === 'align') {
          const nextStart = Math.max(0, Math.round(editor.cursorMs));
          const durationMs = Math.max(10, item.endMs - item.startMs);
          try {
            if (item.overrideId) {
              axis.command(draft => {
                updateStateOverride(draft, item.overrideId!, { startMs: nextStart, endMs: nextStart + durationMs });
              }, { skipSpawn: true, skipBuffSpawn: true });
            } else {
              const vars = listActorStateVariables(axis.project, axis.projectionResult, item.actorId);
              const info = vars.find(v => v.key === item.stateKey);
              const val = item.value ?? (info ? defaultOverrideValueForVariable(info) : { kind: 'boolean' as const, value: true });
              let createdId = '';
              axis.command(draft => {
                createdId = nextStateOverrideId(draft);
                upsertStateOverrideInterval(draft, {
                  id: createdId,
                  actor: item.actorId,
                  stateKey: item.stateKey,
                  startMs: nextStart,
                  endMs: nextStart + durationMs,
                  value: val,
                });
              }, { skipSpawn: true, skipBuffSpawn: true });
              if (createdId) editor.selectStateItem(`state-override:${createdId}`);
            }
            error.value = '';
          } catch (cause) {
            error.value = cause instanceof Error ? cause.message : '对齐状态失败。';
          }
        } else if (actionId === 'delete-override' && item.overrideId) {
          axis.command(draft => {
            removeStateOverride(draft, item.overrideId!);
          }, { skipSpawn: true, skipBuffSpawn: true });
          if (editor.selectedStateItemId === item.id) editor.clearStateItemSelection();
          statusHint.value = '已删除状态';
          error.value = '';
        }
      },
    };
  }

  function appendTimeRangeContextOptions(
    menuOptions: ActiveContextMenu['options'],
    activeRange: { startMs: number; endMs: number } | null,
    rangeDamageIds: string[],
  ) {
    if (!activeRange || activeRange.endMs <= activeRange.startMs) return;
    if (rangeDamageIds.length > 0) {
      menuOptions.push({ id: 'range-select-damages', label: `选中区间伤害（${rangeDamageIds.length}）` });
      if (onOpenAnalysis) {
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
    activeRange: { startMs: number; endMs: number } | null,
    rangeDamageIds: string[],
  ): boolean {
    if (actionId === 'range-select-damages' && rangeDamageIds.length > 0) {
      editor.setSelection(rangeDamageIds);
      axis.selectedId = rangeDamageIds[0];
      statusHint.value = `已选中区间内 ${rangeDamageIds.length} 条伤害`;
      return true;
    }
    if (actionId === 'range-analysis' && activeRange && rangeDamageIds.length > 0 && onOpenAnalysis) {
      onOpenAnalysis('analysis', { scope: 'time-range', recordIds: rangeDamageIds, timeRange: { ...activeRange } });
      return true;
    }
    if (actionId === 'range-optimizer' && activeRange && rangeDamageIds.length > 0 && onOpenAnalysis) {
      onOpenAnalysis('optimizer', { scope: 'time-range', recordIds: rangeDamageIds, timeRange: { ...activeRange } });
      return true;
    }
    if (actionId === 'range-clear') {
      editor.clearTimeRange();
      return true;
    }
    return false;
  }

  function openLaneContextMenu(event: MouseEvent, actorId: string, layer: TimelineLayerId, timeMs: number) {
    const editableLayer: EditableLayerId | null = layer === 'auras' || layer === 'monster' ? null : layer;
    const locked = editableLayer ? editor.lockedLayers[editableLayer] : false;
    const activeRange = editor.timeRange;
    const rangeDamageIds = resolveDamageRecordIdsInRange(axis.project, activeRange);
    if (actorId === '__global__' && layer === 'buffs') {
      const globalOptions = buffChoicesBundle.value.all.filter(option => Boolean(option.globalKind));
      const menuOptions: ActiveContextMenu['options'] = [
        { id: 'seek', label: '定位播放头至此' },
        ...globalOptions.slice(0, 6).map((option, index) => ({
          id: `add-global:${index}`,
          label: `在此添加 ${option.label}`,
          accent: 'anemo' as const,
          disabled: locked,
        })),
        { id: 'open-global-picker', label: '选择更多全局增益…', accent: 'anemo', disabled: locked },
        { id: 'paste', label: '在此粘贴', disabled: !editor.clipboard },
        { id: 'marker', label: '在此添加时间标记' },
        { id: 'lock', label: locked ? '解锁当前图层' : '锁定当前图层' },
      ];
      appendTimeRangeContextOptions(menuOptions, activeRange, rangeDamageIds);
      contextMenu.value = {
        x: event.clientX,
        y: event.clientY,
        label: '全局增益轨操作',
        options: menuOptions,
        onSelect: actionId => {
          if (handleTimeRangeContextAction(actionId, activeRange, rangeDamageIds)) return;
          if (actionId === 'seek') { pause(); editor.setCursor(timeMs); }
          else if (actionId.startsWith('add-global:')) {
            const option = globalOptions[Number(actionId.slice('add-global:'.length))];
            if (option) handleRecordBuffChoice(option, { startMs: timeMs });
          } else if (actionId === 'open-global-picker') {
            pause();
            editor.setCursor(timeMs);
            editor.setFocusLayer('buffs', { global: true });
            editor.buffPickerOpen = true;
          } else if (actionId === 'paste') pasteClipboard(timeMs);
          else if (actionId === 'marker') { editor.setCursor(timeMs); editor.addOrJumpMarker(); }
          else if (actionId === 'lock') editor.toggleLayerLock('buffs');
        },
      };
      return;
    }
    const menuOptions: ActiveContextMenu['options'] = [
      { id: 'seek', label: '定位播放头至此' },
      ...(layer === 'buffs' ? [{ id: 'open-buff-picker', label: '在此添加增益…', accent: 'anemo' as const, disabled: locked || !actorId }] : []),
      ...(layer === 'state' ? [
        { id: 'open-state-picker', label: '在此添加状态…', accent: 'anemo' as const, disabled: locked || !actorId },
      ] : []),
      { id: 'add-skill', label: '在此插入战技 E', accent: 'anemo', disabled: !actorId },
      { id: 'add-burst', label: '在此插入爆发 Q', accent: 'anemo', disabled: !actorId },
      { id: 'add-normal', label: '在此插入普攻 A', disabled: !actorId },
      { id: 'add-swap', label: '在此插入切人', disabled: !actorId },
      { id: 'paste', label: '在此粘贴', disabled: !editor.clipboard },
      { id: 'marker', label: '在此添加时间标记' },
    ];
    if (editableLayer) {
      menuOptions.push({ id: 'lock', label: locked ? '解锁当前图层' : '锁定当前图层' });
    }
    appendTimeRangeContextOptions(menuOptions, activeRange, rangeDamageIds);
    contextMenu.value = {
      x: event.clientX,
      y: event.clientY,
      label: '轨道快捷操作',
      options: menuOptions,
      onSelect: actionId => {
        if (handleTimeRangeContextAction(actionId, activeRange, rangeDamageIds)) return;
        if (actionId === 'seek') { pause(); editor.setCursor(timeMs); }
        else if (actionId === 'open-buff-picker') {
          pause();
          editor.setCursor(timeMs);
          if (actorId) axis.actorId = actorId;
          editor.setFocusLayer('buffs');
          editor.buffPickerOpen = true;
        }
        else if (actionId === 'open-state-picker') {
          pause();
          editor.setCursor(timeMs);
          if (actorId) axis.actorId = actorId;
          editor.setFocusLayer('state');
          editor.openStateOverrideDialog({
            actorId,
            startMs: timeMs,
          });
        }
        else if (actionId === 'add-skill') handleQuickAction('skill', timeMs, actorId);
        else if (actionId === 'add-burst') handleQuickAction('burst', timeMs, actorId);
        else if (actionId === 'add-normal') handleQuickAction('normal', timeMs, actorId);
        else if (actionId === 'add-swap') handleQuickAction('switch', timeMs, actorId);
        else if (actionId === 'paste') pasteClipboard(timeMs);
        else if (actionId === 'marker') { editor.setCursor(timeMs); editor.addOrJumpMarker(); }
        else if (actionId === 'lock' && editableLayer) editor.toggleLayerLock(editableLayer);
      },
    };
  }

  function openRulerContextMenu(event: MouseEvent, timeMs: number) {
    const clampedMs = Math.max(0, Math.min(TIMELINE_MAX_MS, Math.round(timeMs)));
    const activeRange = editor.timeRange;
    const rangeDamageIds = resolveDamageRecordIdsInRange(axis.project, activeRange);
    const menuOptions: ActiveContextMenu['options'] = [
      { id: 'marker', label: '在此添加时间标记', accent: 'anemo' },
      { id: 'range-start', label: '设为时间区间起点', accent: 'anemo', disabled: clampedMs >= TIMELINE_MAX_MS },
      { id: 'range-end', label: '设为时间区间终点', accent: 'anemo', disabled: clampedMs <= 0 },
    ];
    appendTimeRangeContextOptions(menuOptions, activeRange, rangeDamageIds);
    menuOptions.push(
      { id: 'unit-s', label: '标尺口径：秒' },
      { id: 'unit-ms', label: '标尺口径：毫秒' },
      { id: 'unit-frame', label: '标尺口径：帧' },
      { id: 'fit', label: '全览' },
    );
    const focusTimeRange = (next: { startMs: number; endMs: number }) => {
      editor.setTimeRange(next);
      editor.setSelection([]);
      axis.selectedId = '';
      editor.inspectorOpen = true;
    };
    contextMenu.value = {
      x: event.clientX,
      y: event.clientY,
      label: '时间标尺操作',
      options: menuOptions,
      onSelect: actionId => {
        if (handleTimeRangeContextAction(actionId, activeRange, rangeDamageIds)) return;
        if (actionId === 'marker') { editor.setCursor(clampedMs); editor.addOrJumpMarker(); }
        else if (actionId === 'range-start' && clampedMs < TIMELINE_MAX_MS) {
          const fallbackEnd = Math.min(
            TIMELINE_MAX_MS,
            Math.max(
              clampedMs + 5000,
              ...axis.project.timeline.map(entry => entry.timeMs),
            ),
          );
          const nextEnd = activeRange && clampedMs < activeRange.endMs ? activeRange.endMs : fallbackEnd;
          if (nextEnd > clampedMs) focusTimeRange({ startMs: clampedMs, endMs: nextEnd });
        } else if (actionId === 'range-end' && clampedMs > 0) {
          if (activeRange && clampedMs > activeRange.startMs) {
            focusTimeRange({ startMs: activeRange.startMs, endMs: clampedMs });
          } else {
            const nextStart = editor.cursorMs < clampedMs ? editor.cursorMs : 0;
            focusTimeRange({ startMs: nextStart, endMs: clampedMs });
          }
        }
        else if (actionId === 'unit-s') editor.setTimeUnit('s');
        else if (actionId === 'unit-ms') editor.setTimeUnit('ms');
        else if (actionId === 'unit-frame') editor.setTimeUnit('frame');
        else if (actionId === 'fit') fitScale();
      },
    };
  }

  function handleContextMenuSelect(actionId: string) {
    const active = contextMenu.value;
    contextMenu.value = null;
    active?.onSelect(actionId);
  }

  function isKeyboardFocusedControl(element: HTMLElement): boolean {
    try {
      return element.matches(':focus-visible');
    } catch {
      return false;
    }
  }

  function isSpaceYieldedToTarget(target: HTMLElement | null): boolean {
    if (!target) return false;
    const control = target.closest<HTMLElement>('button, summary');
    if (!control) return false;
    // Only yield Space to a native button/summary when explicitly keyboard-focused (:focus-visible).
    // Pointer-clicked buttons, links, and non-native [role="button"] elements must not hijack Space.
    return isKeyboardFocusedControl(control);
  }

  function handlePointerClickRelease(event: MouseEvent) {
    // Only release focus for pointer-triggered clicks (event.detail > 0);
    // preserve focus for keyboard activation (Tab + Enter/Space, event.detail === 0).
    if (event.detail === 0) return;
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (target.closest('dialog, [role="menu"]')) return;
    const control = target.closest<HTMLElement>('button, [role="button"], input[type="range"], input[type="checkbox"], input[type="radio"]');
    if (!control) return;
    queueMicrotask(() => {
      if (document.activeElement === control) control.blur();
    });
  }

  function handleKeydown(event: KeyboardEvent) {
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, select, [contenteditable], dialog, [role="menu"]')) return;
    if (editor.settingsOpen) return;
    if (document.querySelector('dialog[open]')) return;

    if (event.key === 'Escape') {
      contextMenu.value = null;
      const hadSelection = editor.selectedIds.length > 0 || Boolean(editor.selectedBuffBarId || editor.selectedStateItemId || axis.selectedId);
      handleClearSelection();
      if (!hadSelection && editor.timeRange) editor.clearTimeRange();
      editor.inspectorOpen = false;
      statusHint.value = '';
      return;
    }

    const shortcutSettings = preferences.timelineShortcuts;
    if (!shortcutSettings.enabled) return;
    const bindings = shortcutSettings.bindings;

    const match = (id: TimelineShortcutActionId, opts?: { allowShiftModifier?: boolean }) =>
      matchesShortcutEvent(event, bindings[id] ?? '', opts);

    const run = (action: () => void, repeatable = false): void => {
      event.preventDefault();
      if (!event.repeat || repeatable) action();
    };

    if (event.key === 'Enter' && target?.closest('button, a, summary, [role="button"]')) return;
    if ((event.code === 'Space' || event.key === ' ') && isSpaceYieldedToTarget(target)) return;

    // Undo / Redo (allow repeat)
    if (match('undo')) { run(() => axis.undo(), true); return; }
    if (match('redo') || (bindings.redo === 'Ctrl+Y' && matchesShortcutEvent(event, 'Ctrl+Shift+Z'))) {
      run(() => axis.redo(), true);
      return;
    }

    // Clipboard / Clone (prevent repeat spam while blocking default browser behavior when active)
    if (match('copy')) {
      if (event.repeat) { event.preventDefault(); return; }
      if (copyActiveSelection()) event.preventDefault();
      return;
    }
    if (match('cut')) {
      if (event.repeat) { event.preventDefault(); return; }
      if (cutActiveSelection()) event.preventDefault();
      return;
    }
    if (match('paste')) {
      if (editor.clipboard) { run(() => pasteClipboard()); }
      return;
    }
    if (match('clone')) { run(() => cloneActiveSelection()); return; }

    if (match('openShortcuts')) {
      run(() => {
        if (editor.settingsOpen && editor.settingsTab === 'shortcuts') editor.settingsOpen = false;
        else editor.openSettings('shortcuts');
      });
      return;
    }
    if (match('playPause')) {
      run(() => togglePlay());
      return;
    }

    const isBackward = match('stepBack', { allowShiftModifier: true })
      || (editor.orientation === 'vertical' && bindings.stepBack === 'ArrowLeft' && event.key === 'ArrowUp' && !event.ctrlKey && !event.metaKey && !event.altKey);
    const isForward = match('stepForward', { allowShiftModifier: true })
      || (editor.orientation === 'vertical' && bindings.stepForward === 'ArrowRight' && event.key === 'ArrowDown' && !event.ctrlKey && !event.metaKey && !event.altKey);
    if (isBackward || isForward) {
      run(() => {
        pause();
        const step = stepMsForNavigation(editor.timeUnit, editor.fps, event.shiftKey);
        editor.setCursor(editor.cursorMs + (isBackward ? -step : step));
        ensureCursorVisible?.();
      }, true);
      return;
    }
    if (match('jumpStart')) { run(() => { pause(); editor.setCursor(0); ensureCursorVisible?.(); }); return; }
    if (match('jumpEnd')) { run(() => { pause(); editor.setCursor(projection.value.activeSpanMs); ensureCursorVisible?.(); }); return; }
    if (match('zoomIn')) { run(() => editor.setScale(clampScale(editor.scale * 1.15)), true); return; }
    if (match('zoomOut')) { run(() => editor.setScale(clampScale(editor.scale * 0.87)), true); return; }
    if (match('fitScale')) { run(() => fitScale()); return; }
    if (match('toggleInspectorCollapse')) {
      run(() => {
        const inspectorOpen = Boolean(
          axis.selectedId
          || editor.selectedIds.length > 0
          || editor.selectedBuffBarId
          || editor.selectedStateItemId
          || editor.inspectorOpen,
        );
        if (inspectorOpen) editor.toggleDockCollapsed();
      });
      return;
    }
    if (match('togglePermanentBuffs')) {
      run(() => {
        editor.toggleShowPermanentBuffs();
        statusHint.value = editor.showPermanentBuffs ? '已显示常驻增益' : '已隐藏常驻增益';
      });
      return;
    }
    if (match('addMarker')) { run(() => { editor.addOrJumpMarker(); }); return; }

    if (match('cycleInputMode')) {
      run(() => {
        const next = editor.cycleFocusLayer();
        if (!next) {
          statusHint.value = '请在输入模式下拉中勾选循环项';
        }
      });
      return;
    }

    for (const [actionId, layerId] of LAYER_SHORTCUT_ENTRIES) {
      if (match(actionId)) {
        run(() => editor.toggleLayerChip(layerId));
        return;
      }
    }

    for (let i = 0; i < ACTOR_SHORTCUT_IDS.length; i++) {
      if (match(ACTOR_SHORTCUT_IDS[i])) {
        run(() => {
          const actor = axis.project.candidate.actors[i];
          if (actor) selectActorSmart(actor.id);
        });
        return;
      }
    }

    if (axis.project.candidate.actors.length) {
      for (let slotIndex = 0; slotIndex < QUICK_SLOT_SHORTCUT_IDS.length; slotIndex++) {
        if (!match(QUICK_SLOT_SHORTCUT_IDS[slotIndex])) continue;
        if (editor.focusLayer === 'buffs') {
          run(() => {
            const option = buffChoicesBundle.value.quick[slotIndex];
            if (option) handleRecordBuffChoice(option);
          });
          return;
        }
        if (editor.focusLayer === 'damage') {
          run(() => {
            const option = damageChoicesBundle.value.quick[slotIndex];
            if (option) handleRecordDamageChoice(option.choice);
          });
          return;
        }
        if (editor.focusLayer === 'state') {
          run(() => {
            const actorId = axis.actorId || axis.project.candidate.actors[0]?.id;
            if (!actorId) return;
            const option = listActorStateVariables(axis.project, axis.projectionResult, actorId)[slotIndex];
            if (option) handleQuickStateChoice(option, { actorId });
          });
          return;
        }
      }
    }

    if (match('delete') || (bindings.delete === 'Delete' && event.key === 'Backspace' && !event.ctrlKey && !event.metaKey && !event.altKey)) {
      run(() => { deleteActiveSelection(); });
      return;
    }

    if (editor.focusLayer === 'action') {
      for (const [actionId, slotId, quickKind] of ACTION_SHORTCUT_ENTRIES) {
        if (match(actionId)) {
          run(() => {
            if (triggerActionSlotShortcut?.(slotId)) return;
            handleQuickAction(quickKind);
          });
          return;
        }
      }
      if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        run(() => {
          if (triggerActionSlotShortcut?.('skill')) return;
          handleQuickAction('skill');
        });
        return;
      }
    } else if (editor.focusLayer === 'damage' && event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      run(() => {
        const first = damageChoicesBundle.value.quick[0];
        if (first) handleRecordDamageChoice(first.choice);
      });
    }
  }

  onMounted(() => {
    // If the user navigated here by pointer-clicking a sidebar/nav button, release focus from that button
    // so Space immediately starts playback instead of re-activating the nav button.
    const active = document.activeElement;
    if (
      active instanceof HTMLElement
      && active.matches('button, [role="button"]')
      && !active.closest('dialog, [role="menu"]')
      && !isKeyboardFocusedControl(active)
    ) {
      active.blur();
    }
    window.addEventListener('keydown', handleKeydown);
    window.addEventListener('click', handlePointerClickRelease, true);
  });
  onBeforeUnmount(() => {
    pause();
    window.removeEventListener('keydown', handleKeydown);
    window.removeEventListener('click', handlePointerClickRelease, true);
  });

  return {
    contextMenu,
    openRecordContextMenu,
    openBuffContextMenu,
    openStateContextMenu,
    openLaneContextMenu,
    openRulerContextMenu,
    handleContextMenuSelect,
  };
}
