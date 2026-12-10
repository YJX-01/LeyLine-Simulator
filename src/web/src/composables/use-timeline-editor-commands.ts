import { onBeforeUnmount, onMounted, ref, type ComputedRef, type Ref, type WritableComputedRef } from 'vue';
import type { CalculatorHitChoice } from '../domain/calculator';
import {
  clampScale,
  editProjectBuff,
  editTimelineRecord,
  QUICK_SLOT_KEYS,
  stepMsForNavigation,
  type EditableLayerId,
  type ProjectedBuffBar,
  type QuickActionKind,
  type TimelineLayerId,
  type TimelineProjection,
  type TimelineQuickBuffOption,
  type TimelineQuickDamageOption,
  type TimelineRecordEdit,
} from '../domain/timeline';
import type { useAxisEditorStore } from '../stores/axis-editor';
import type { useAxisWorkspaceStore } from '../stores/axis-workspace';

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
  projection: ComputedRef<TimelineProjection>;
  damageChoicesBundle: ComputedRef<{ quick: TimelineQuickDamageOption[] }>;
  buffChoicesBundle: ComputedRef<{ quick: TimelineQuickBuffOption[] }>;
  error: Ref<string>;
  statusHint: WritableComputedRef<string>;
  pause: () => void;
  togglePlay: () => void;
  fitScale: () => void;
  locateRecord: (targetId: string, fallbackActorId: string) => void;
  selectActorSmart: (actorId: string) => void;
  handleQuickAction: (kind: QuickActionKind, atMs?: number, actorOverride?: string) => void;
  handleRecordDamageChoice: (choice: CalculatorHitChoice, atMs?: number) => void;
  handleRecordBuffChoice: (option: TimelineQuickBuffOption) => void;
  handleSelectBuffBar: (bar: ProjectedBuffBar, additive: boolean, range: boolean) => void;
  handleClearSelection: () => void;
  isRecordLocked: (record: ReturnType<typeof useAxisWorkspaceStore>['project']['timeline'][number]) => boolean;
  handleMoveRecord: (id: string, nextMs: number) => void;
  deleteActiveSelection: () => boolean;
  cutActiveSelection: () => boolean;
  copyActiveSelection: () => boolean;
  pasteClipboard: (targetMs?: number) => void;
  cloneActiveSelection: () => void;
}

const FN_LAYER_MAP: Record<string, TimelineLayerId> = {
  F1: 'action',
  F2: 'damage',
  F3: 'buffs',
  F4: 'energy',
  F5: 'auras',
  F6: 'monster',
  F7: 'state',
};

export function useTimelineEditorCommands(options: UseTimelineEditorCommandsOptions) {
  const {
    axis,
    editor,
    projection,
    damageChoicesBundle,
    buffChoicesBundle,
    error,
    statusHint,
    pause,
    togglePlay,
    fitScale,
    locateRecord,
    selectActorSmart,
    handleQuickAction,
    handleRecordDamageChoice,
    handleRecordBuffChoice,
    handleSelectBuffBar,
    handleClearSelection,
    isRecordLocked,
    handleMoveRecord,
    deleteActiveSelection,
    cutActiveSelection,
    copyActiveSelection,
    pasteClipboard,
    cloneActiveSelection,
  } = options;

  const contextMenu = ref<ActiveContextMenu | null>(null);

  // Right-Click Context Menus (Reusing shared ContextMenu.vue)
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
        else if (actionId === 'delete') deleteActiveSelection();
      },
    };
  }

  function openBuffContextMenu(event: MouseEvent, bar: ProjectedBuffBar) {
    handleSelectBuffBar(bar, false, false);
    const menuOptions: ActiveContextMenu['options'] = [
      {
        id: 'toggle-disable',
        label: bar.disabled ? '启用此增益' : '禁用此增益',
        accent: bar.disabled ? 'anemo' : undefined,
        danger: !bar.disabled,
      },
    ];
    if (bar.parentId) {
      menuOptions.push(
        { id: 'jump-trigger', label: '定位父记录' },
        { id: 'ungroup', label: '解除组合' },
      );
    } else if (bar.recordId && !bar.isConfirmedRecord) {
      menuOptions.push({ id: 'jump-trigger', label: '定位触发动作' });
    }
    if (bar.isConfirmedRecord && bar.recordId) {
      menuOptions.push(
        { id: 'align', label: '对齐至播放头' },
        { id: 'delete', label: '删除增益记录', danger: true },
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
        } else if (actionId === 'align' && bar.recordId) {
          handleMoveRecord(bar.recordId, editor.cursorMs);
        } else if (actionId === 'delete' && bar.recordId) {
          deleteActiveSelection();
        }
      },
    };
  }

  function openIntervalContextMenu(event: MouseEvent, intervalId: string) {
    const locked = editor.lockedLayers.state;
    contextMenu.value = {
      x: event.clientX,
      y: event.clientY,
      label: '状态区间操作',
      options: [
        { id: 'delete-interval', label: '删除状态区间', danger: true, disabled: locked },
      ],
      onSelect: actionId => {
        if (actionId === 'delete-interval' && !locked) {
          axis.command(draft => {
            if (!draft.combatStates) return;
            draft.combatStates = draft.combatStates.filter(entry => entry.id !== intervalId);
          });
          statusHint.value = '已删除状态区间';
          error.value = '';
        }
      },
    };
  }

  function openLaneContextMenu(event: MouseEvent, actorId: string, layer: TimelineLayerId, timeMs: number) {
    const editableLayer: EditableLayerId | null = layer === 'buffs' || layer === 'auras' || layer === 'monster' ? null : layer;
    const locked = editableLayer ? editor.lockedLayers[editableLayer] : false;
    const menuOptions: ActiveContextMenu['options'] = [
      { id: 'seek', label: '定位播放头至此' },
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
    contextMenu.value = {
      x: event.clientX,
      y: event.clientY,
      label: '轨道快捷操作',
      options: menuOptions,
      onSelect: actionId => {
        if (actionId === 'seek') { pause(); editor.setCursor(timeMs); }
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
    contextMenu.value = {
      x: event.clientX,
      y: event.clientY,
      label: '时间标尺操作',
      options: [
        { id: 'marker', label: '在此添加时间标记', accent: 'anemo' },
        { id: 'unit-s', label: '标尺口径：秒' },
        { id: 'unit-ms', label: '标尺口径：毫秒' },
        { id: 'unit-frame', label: '标尺口径：帧' },
        { id: 'fit', label: '适配全轴宽度' },
      ],
      onSelect: actionId => {
        if (actionId === 'marker') { editor.setCursor(timeMs); editor.addOrJumpMarker(); }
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

  function handleKeydown(event: KeyboardEvent) {
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, select, [contenteditable], dialog, [role="menu"]')) return;

    const ctrl = event.ctrlKey || event.metaKey;
    const lower = event.key.toLowerCase();

    if (ctrl && !event.altKey) {
      if (lower === 'z' && !event.shiftKey) { axis.undo(); event.preventDefault(); return; }
      if (lower === 'y' || (lower === 'z' && event.shiftKey)) { axis.redo(); event.preventDefault(); return; }
      if (lower === 'c') { if (copyActiveSelection()) event.preventDefault(); return; }
      if (lower === 'x') { if (cutActiveSelection()) event.preventDefault(); return; }
      if (lower === 'v') { if (editor.clipboard) { pasteClipboard(); event.preventDefault(); } return; }
      if (lower === 'd') { cloneActiveSelection(); event.preventDefault(); return; }
      return;
    }

    if (event.repeat || event.altKey) return;
    if ((event.key === 'Enter' || event.code === 'Space') && target?.closest('button, a, summary, [role="button"]')) return;

    if (event.key === '?' || (event.shiftKey && event.key === '/')) {
      editor.shortcutsOpen = !editor.shortcutsOpen;
      event.preventDefault();
      return;
    }
    if (event.key === 'Escape') {
      contextMenu.value = null;
      handleClearSelection();
      statusHint.value = '';
      return;
    }
    if (event.code === 'Space') {
      togglePlay();
      event.preventDefault();
      return;
    }

    const isBackward = event.key === 'ArrowLeft' || (editor.orientation === 'vertical' && event.key === 'ArrowUp');
    const isForward = event.key === 'ArrowRight' || (editor.orientation === 'vertical' && event.key === 'ArrowDown');
    if (isBackward || isForward) {
      pause();
      const step = stepMsForNavigation(editor.timeUnit, editor.fps, event.shiftKey);
      editor.setCursor(editor.cursorMs + (isBackward ? -step : step));
      event.preventDefault();
      return;
    }
    if (event.key === 'Home') { pause(); editor.setCursor(0); event.preventDefault(); return; }
    if (event.key === 'End') { pause(); editor.setCursor(projection.value.activeSpanMs); event.preventDefault(); return; }
    if (event.key === '+' || event.key === '=') { editor.setScale(clampScale(editor.scale * 1.15)); event.preventDefault(); return; }
    if (event.key === '-' || event.key === '_') { editor.setScale(clampScale(editor.scale * 0.87)); event.preventDefault(); return; }

    // Cycle Row 3 input mode dropdown with Backquote (`)
    if (event.code === 'Backquote' && !event.shiftKey) {
      const cycle: ('action' | 'damage' | 'buffs')[] = ['action', 'damage', 'buffs'];
      const idx = cycle.indexOf(editor.focusLayer as 'action' | 'damage' | 'buffs');
      editor.setFocusLayer(cycle[(idx + 1) % cycle.length]);
      event.preventDefault();
      return;
    }

    // Layer Filter Toggle shortcuts (F1 ~ F7)
    if (Object.hasOwn(FN_LAYER_MAP, event.key)) {
      editor.toggleLayerChip(FN_LAYER_MAP[event.key]);
      event.preventDefault();
      return;
    }

    // Squad switch (1 ~ 4)
    if (/^[1-4]$/.test(event.key)) {
      const actor = axis.project.candidate.actors[Number(event.key) - 1];
      if (actor) selectActorSmart(actor.id);
      event.preventDefault();
      return;
    }

    // Quick Damage / Quick Buff slots (5 ~ 9, 0)
    const slotIndex = QUICK_SLOT_KEYS.indexOf(event.key as (typeof QUICK_SLOT_KEYS)[number]);
    if (slotIndex >= 0 && axis.project.candidate.actors.length) {
      if (editor.focusLayer === 'buffs') {
        const option = buffChoicesBundle.value.quick[slotIndex];
        if (option) handleRecordBuffChoice(option);
        event.preventDefault();
        return;
      }
      if (editor.focusLayer === 'damage' || (editor.focusLayer === 'action' && editor.visibleLayers.damage)) {
        const option = damageChoicesBundle.value.quick[slotIndex];
        if (option) handleRecordDamageChoice(option.choice);
        event.preventDefault();
        return;
      }
    }

    if (event.key === 'Delete' || event.key === 'Backspace') {
      deleteActiveSelection();
      event.preventDefault();
      return;
    }

    if (editor.focusLayer === 'action') {
      if (lower === 'a') { handleQuickAction('normal'); event.preventDefault(); return; }
      if (lower === 'z') { handleQuickAction('charged'); event.preventDefault(); return; }
      if (lower === 'e') { handleQuickAction(event.shiftKey ? 'special-skill' : 'skill'); event.preventDefault(); return; }
      if (lower === 'q') { handleQuickAction(event.shiftKey ? 'special-burst' : 'burst'); event.preventDefault(); return; }
      if (lower === 'c' && !event.shiftKey) { handleQuickAction('switch'); event.preventDefault(); return; }
      if (lower === 'd') { handleQuickAction('dash'); event.preventDefault(); return; }
      if (lower === 'j') { handleQuickAction('jump'); event.preventDefault(); return; }
      if (lower === 'p') { handleQuickAction('plunge'); event.preventDefault(); return; }
      if (event.key === 'Enter') { handleQuickAction('skill'); event.preventDefault(); return; }
    } else if (editor.focusLayer === 'damage' && event.key === 'Enter') {
      const first = damageChoicesBundle.value.quick[0];
      if (first) handleRecordDamageChoice(first.choice);
      event.preventDefault();
    }
  }

  onMounted(() => window.addEventListener('keydown', handleKeydown));
  onBeforeUnmount(() => {
    pause();
    window.removeEventListener('keydown', handleKeydown);
  });

  return {
    contextMenu,
    openRecordContextMenu,
    openBuffContextMenu,
    openIntervalContextMenu,
    openLaneContextMenu,
    openRulerContextMenu,
    handleContextMenuSelect,
  };
}
