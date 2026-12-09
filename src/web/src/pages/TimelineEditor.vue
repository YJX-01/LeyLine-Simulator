<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { DEFAULT_PROJECT_TIMING, type Enemy, type Project, type ProjectTimingSettings } from '@leyline/schema';
import { getReactionCalculationBundle, stellarSwirlCoefficients } from '@leyline/game-data';
import { defaultTransformativeElement } from '../domain/calculator/presentation';
import type { CalculatorHitChoice } from '../domain/calculator/hits';
import {
  addTimelineBuff,
  editProjectBuff,
  editTimelineRecord,
  type TimelineRecordEdit,
} from '../domain/workbench/timeline-record-edit';
import { defaultEnemy } from '../domain/workbench/axis-input';
import {
  addFieldChange,
  addParticlePickup,
  addSelectedHit,
  addSingleContributorReaction,
  singleContributorLunarElements,
  type SingleContributorReaction,
} from '../domain/workbench/real-project';
import { setCombatStateInterval } from '../domain/workbench/combat-state';
import {
  createOnFieldResolver,
  type QuickActionKind,
} from '../domain/workbench/timeline-actions';
import {
  copyTimelineRecords,
  isEditableLayer,
  prepareProjectFromTeam,
  recordLayerOf,
  runBatchCloneSelection,
  runBatchDeleteSelection,
  runBatchShiftSelection,
  runExpandProjectActions,
  runMoveRecord,
  runPasteClipboard,
  runQuickAddAction,
  runUpdateProjectTiming,
  sortTimelineRecords,
  type EditableLayerId,
  type TimelineLayerId,
} from '../domain/workbench/timeline-nle';
import {
  buildTimelineBuffChoices,
  buildTimelineDamageChoices,
  QUICK_SLOT_KEYS,
  type TimelineQuickBuffOption,
  type TimelineQuickDamageOption,
} from '../domain/workbench/timeline-quick-options';
import { projectTimelineView, type ProjectedBuffBar } from '../domain/workbench/timeline-projection';
import { clampScale, stepMsForNavigation } from '../domain/workbench/timeline-scale';
import { useAxisEditorStore } from '../stores/axis-editor';
import { useAxisWorkspaceStore } from '../stores/axis-workspace';
import { useLibraryPreferencesStore } from '../stores/library-preferences';
import type { SavedTeam } from '../stores/saved-teams';
import CalculatorDamagePicker from '../components/CalculatorDamagePicker.vue';
import CalculatorEnemySettings from '../components/CalculatorEnemySettings.vue';
import ContextMenu from '../components/ContextMenu.vue';
import WorkbenchDialog from '../components/WorkbenchDialog.vue';
import TimelineBuffPickerDialog, { type BuffPickerInsertOptions } from '../components/timeline/TimelineBuffPickerDialog.vue';
import TimelineCanvas from '../components/timeline/TimelineCanvas.vue';
import TimelineObservationDrawer from '../components/timeline/TimelineObservationDrawer.vue';
import TimelineQuickBar from '../components/timeline/TimelineQuickBar.vue';
import TimelineShortcutsDialog from '../components/timeline/TimelineShortcutsDialog.vue';
import TimelineTeamPickerDialog from '../components/timeline/TimelineTeamPickerDialog.vue';
import TimelineTimingDialog from '../components/timeline/TimelineTimingDialog.vue';

const emit = defineEmits<{
  'navigate-team': [];
}>();

const axis = useAxisWorkspaceStore();
const editor = useAxisEditorStore();
const preferences = useLibraryPreferencesStore();
const canvasRef = ref<InstanceType<typeof TimelineCanvas>>();

const effectiveProjectTiming = computed<ProjectTimingSettings>(() =>
  axis.project.timing ?? DEFAULT_PROJECT_TIMING,
);

const selectedSkillId = ref('');
const hitIndex = ref(0);
const error = ref('');
const statusHint = computed({
  get: () => editor.statusHint,
  set: (value: string) => { editor.statusHint = value; },
});
const playing = ref(false);
let frame = 0;

interface ActiveContextMenu {
  x: number;
  y: number;
  label: string;
  options: { id: string; label: string; danger?: boolean; disabled?: boolean; accent?: 'anemo' }[];
  onSelect: (actionId: string) => void;
}
const contextMenu = ref<ActiveContextMenu | null>(null);

const skills = computed(() => axis.actor?.build?.character.talents ?? []);

watch(skills, list => {
  if (!list.some(item => item.id === selectedSkillId.value)) {
    selectedSkillId.value = list[0]?.id ?? '';
    hitIndex.value = 0;
  }
}, { immediate: true });

const damageChoicesBundle = computed(() => buildTimelineDamageChoices(axis.project, axis.actorId));
const buffChoicesBundle = computed(() => buildTimelineBuffChoices(axis.project, axis.actorId));


watch(() => axis.project.id, id => {
  editor.syncProject(id, { resetCursor: true });
});

watch(() => axis.selectedId, id => {
  if (!id) {
    if (editor.selectedIds.length <= 1 && !editor.selectedBuffBarId) editor.setSelection([]);
    return;
  }
  const isTimelineBuff = Boolean(axis.project.buffs?.some(entry => entry.id === id));
  const preserveBuffBar = Boolean(isTimelineBuff && editor.selectedBuffBarId);
  if (!editor.selectedIds.includes(id)) {
    editor.setSelection([id], { preserveBuffBar });
  } else if (!preserveBuffBar && editor.selectedBuffBarId) {
    editor.clearBuffBarSelection();
  }
}, { immediate: true });

const onFieldResolver = computed(() => createOnFieldResolver(axis.project));

const projection = computed(() =>
  projectTimelineView(axis.project, axis.result, editor.customDurations, onFieldResolver.value),
);

const onFieldActorId = computed(() => onFieldResolver.value.resolveAt(editor.cursorMs).actorId);

function pause() {
  playing.value = false;
  cancelAnimationFrame(frame);
}

function togglePlay() {
  if (playing.value) {
    pause();
    return;
  }
  const origin = performance.now();
  const start = editor.cursorMs;
  playing.value = true;
  const tick = () => {
    editor.setCursor(start + performance.now() - origin);
    if (editor.cursorMs >= 3600000) {
      pause();
      return;
    }
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
}

function selectActorSmart(actorId: string) {
  axis.actorId = actorId;
  editor.comboStep = 1;
  editor.pendingSmartSwitch = Boolean(onFieldActorId.value && onFieldActorId.value !== actorId);
  statusHint.value = editor.pendingSmartSwitch ? '已切换目标队员，按下技能键时将自动衔接切人' : '';
}

function handleQuickAction(kind: QuickActionKind, atMs = editor.cursorMs, actorOverride?: string) {
  if (editor.lockedLayers.action) {
    statusHint.value = '动作层已锁定，解锁后再编辑';
    return;
  }
  const actorId = actorOverride ?? axis.actor?.id;
  if (!actorId) {
    error.value = '请先准备队伍并选择队员。';
    return;
  }
  try {
    const outcome = runQuickAddAction(batchContext(), {
      actorId,
      kind,
      timeMs: atMs,
      comboStep: editor.comboStep,
      smartSwitch: actorOverride ? false : editor.pendingSmartSwitch,
      timing: effectiveProjectTiming.value,
      explicitAnchor: Boolean(actorOverride),
    });
    if (outcome.status === 'conflict') {
      error.value = outcome.message;
      statusHint.value = outcome.message;
      return;
    }
    if (outcome.status !== 'applied' || !outcome.result) {
      if (outcome.message) statusHint.value = outcome.message;
      return;
    }
    const { recordId: createdId, nextCursorMs: nextCursor, nextComboStep: nextCombo, notice = '' } = outcome.result;
    editor.setSelection([createdId]);
    axis.selectedId = createdId;
    const createdRecord = axis.project.timeline.find(entry => entry.id === createdId);
    if (createdRecord?.skillId) {
      selectedSkillId.value = createdRecord.skillId;
      hitIndex.value = 0;
    }
    editor.setCursor(nextCursor);
    editor.comboStep = nextCombo;
    editor.pendingSmartSwitch = false;
    statusHint.value = notice;
    error.value = '';
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '动作记录无效。';
  }
}

function handleRecordDamageChoice(choice: CalculatorHitChoice, atMs = editor.cursorMs) {
  if (editor.lockedLayers.damage) {
    statusHint.value = '伤害层已锁定，解锁后再编辑';
    return;
  }
  const owner = axis.actor;
  if (!owner) {
    error.value = '请先选择队员。';
    return;
  }
  try {
    let id = '';
    axis.command(draft => {
      id = addSelectedHit(draft, owner.id, choice.ref, Math.round(atMs));
    });
    editor.setSelection([id]);
    axis.selectedId = id;
    editor.damagePickerOpen = false;
    statusHint.value = `已记录伤害：${choice.alias || choice.name}`;
    error.value = '';
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '伤害记录无效。';
  }
}

async function handleRecordStandaloneReaction(family: SingleContributorReaction) {
  if (editor.lockedLayers.damage) {
    statusHint.value = '伤害层已锁定，解锁后再编辑';
    return;
  }
  const owner = axis.actor;
  if (!owner?.build) {
    error.value = '请先选择队员。';
    return;
  }
  const projectId = axis.project.id;
  const ownerId = owner.id;
  const atMs = Math.round(editor.cursorMs);
  try {
    const rules = axis.project.reactionRules ?? await getReactionCalculationBundle();
    if (axis.project.id !== projectId) return;
    const element = family === 'lunar-charged' || family === 'lunar-crystallize'
      ? singleContributorLunarElements[family]
      : family === 'stellar-swirl'
        ? 'pyro'
        : defaultTransformativeElement(axis.project.candidate.actors, family);
    const coefficient = family === 'stellar-swirl' ? stellarSwirlCoefficients.initialAnemo : undefined;
    let id = '';
    axis.command(draft => {
      id = addSingleContributorReaction(draft, ownerId, family, element, atMs, rules, undefined, coefficient);
    });
    editor.setSelection([id]);
    axis.selectedId = id;
    editor.damagePickerOpen = false;
    error.value = '';
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法记录独立反应伤害。';
  }
}

function handleRecordBuffChoice(option: TimelineQuickBuffOption, insertOptions?: BuffPickerInsertOptions) {
  try {
    let id = '';
    const atMs = Math.round(insertOptions?.startMs ?? editor.cursorMs);
    axis.command(draft => {
      id = addTimelineBuff(draft, {
        actorId: option.actorId,
        ref: option.ref,
        startMs: atMs,
        durationMs: insertOptions?.durationMs,
      });
    });
    editor.setLayerVisible('buffs', true);
    const createdBar = projection.value.byActor.get(axis.actorId)?.buffs.find(bar => bar.recordId === id)
      ?? [...projection.value.byActor.values()].flatMap(lane => lane.buffs).find(bar => bar.recordId === id);
    if (createdBar) editor.selectBuffBar(createdBar.id, [id]);
    else editor.setSelection([id]);
    axis.selectedId = id;
    editor.buffPickerOpen = false;
    statusHint.value = `已添加增益：${option.label}`;
    error.value = '';
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法记录增益触发。';
  }
}

function handleUpdateEnemy(nextEnemy: Enemy) {
  axis.command(draft => {
    draft.enemy = nextEnemy;
  });
}

function openMonsterEditor() {
  editor.setLayerVisible('monster', true);
  editor.setFocusLayer('monster');
  editor.monsterEditorOpen = true;
}

function handleParticlePickup(source: string, effect?: string) {
  if (editor.lockedLayers.energy) {
    statusHint.value = '充能层已锁定，解锁后再编辑';
    return;
  }
  const owner = axis.actor;
  if (!owner) return;
  try {
    let id = '';
    axis.command(draft => {
      id = addParticlePickup(draft, owner.id, source, editor.cursorMs, effect);
    });
    axis.selectedId = id;
    editor.setSelection([id]);
    error.value = '';
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法记录微粒拾取。';
  }
}

function handleEnergyReading(energy: number) {
  if (editor.lockedLayers.energy) {
    statusHint.value = '充能层已锁定，解锁后再编辑';
    return;
  }
  const owner = axis.actor;
  if (!owner) return;
  try {
    let id = '';
    axis.command(draft => {
      id = addFieldChange(draft, owner.id, editor.cursorMs, { energy });
    });
    axis.selectedId = id;
    editor.setSelection([id]);
    error.value = '';
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法记录能量读数。';
  }
}

function handleSelectRecord(id: string, actorId: string, additive: boolean, range: boolean) {
  axis.actorId = actorId;
  if (range && axis.selectedId) {
    const sorted = sortTimelineRecords(axis.project.timeline);
    const startIdx = sorted.findIndex(item => item.id === axis.selectedId);
    const endIdx = sorted.findIndex(item => item.id === id);
    if (startIdx >= 0 && endIdx >= 0) {
      const [lo, hi] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
      editor.setSelection(sorted.slice(lo, hi + 1).map(item => item.id));
      axis.selectedId = id;
      return;
    }
  }
  if (additive) {
    editor.toggleSelection(id);
    axis.selectedId = id;
  } else {
    editor.setSelection([id]);
    axis.selectedId = id;
  }
}

function handleSelectBuffBar(bar: ProjectedBuffBar, additive: boolean, range: boolean) {
  axis.actorId = bar.ownerId;
  if (bar.isConfirmedRecord && bar.recordId) {
    if (additive) {
      editor.toggleSelection(bar.recordId);
      axis.selectedId = bar.recordId;
    } else if (range && axis.selectedId) {
      const sorted = sortTimelineRecords(axis.project.timeline);
      const startIdx = sorted.findIndex(item => item.id === axis.selectedId);
      const endIdx = sorted.findIndex(item => item.id === bar.recordId);
      if (startIdx >= 0 && endIdx >= 0) {
        const [lo, hi] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
        editor.setSelection(sorted.slice(lo, hi + 1).map(item => item.id));
        axis.selectedId = bar.recordId;
        return;
      }
      editor.selectBuffBar(bar.id, [bar.recordId]);
      axis.selectedId = bar.recordId;
    } else {
      editor.selectBuffBar(bar.id, [bar.recordId]);
      axis.selectedId = bar.recordId;
    }
  } else {
    editor.selectBuffBar(bar.id, []);
    axis.selectedId = '';
  }
}

function handleSelectMany(ids: string[]) {
  editor.setSelection(ids);
  if (ids.length) axis.selectedId = ids[0];
}

function handleClearSelection() {
  editor.setSelection([]);
  axis.selectedId = '';
}

function isRecordLocked(record: typeof axis.project.timeline[number]): boolean {
  const layer = recordLayerOf(record);
  return isEditableLayer(layer) && editor.lockedLayers[layer];
}

function handleMoveRecord(id: string, nextMs: number) {
  const outcome = runMoveRecord(batchContext(), id, nextMs);
  if (outcome.status === 'conflict') error.value = outcome.message;
  else if (outcome.status === 'applied') error.value = '';
  if (outcome.message) statusHint.value = outcome.message;
}

function batchContext() {
  return {
    project: axis.project,
    selectedIds: editor.selectedIds,
    fallbackSelectedId: axis.selectedId,
    lockedLayers: editor.lockedLayers,
    customDurations: editor.customDurations,
    timing: axis.project.timing,
    command: (edit: (draft: Project) => void, options?: { skipSpawn?: boolean; skipBuffSpawn?: boolean }) =>
      axis.command(edit, { alreadyExpanded: true, ...options }),
    setSelection: editor.setSelection,
    setSelectedId: (id: string) => { axis.selectedId = id; },
  };
}

function handleShiftSelection(deltaMs: number) {
  const outcome = runBatchShiftSelection(batchContext(), deltaMs);
  if (outcome.status === 'conflict') error.value = outcome.message;
  else if (outcome.status === 'applied') error.value = '';
  if (outcome.message) statusHint.value = outcome.message;
}

function handleResizeInterval(intervalId: string, edge: 'start' | 'end', nextMs: number) {
  if (editor.lockedLayers.state) {
    statusHint.value = '已取消操作：状态层已锁定';
    return;
  }
  const existing = axis.project.combatStates?.find(item => item.id === intervalId);
  if (!existing) return;
  const startMs = edge === 'start' ? Math.min(nextMs, existing.endMs - 1) : existing.startMs;
  const endMs = edge === 'end' ? Math.max(nextMs, existing.startMs + 1) : existing.endMs;
  try {
    axis.command(draft => {
      setCombatStateInterval(draft, { ...existing, startMs, endMs });
    });
    error.value = '';
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '状态区间调整失败。';
  }
}

function deleteActiveSelection(): boolean {
  const outcome = runBatchDeleteSelection(batchContext());
  if (outcome.status === 'conflict') error.value = outcome.message;
  else if (outcome.status === 'applied') {
    editor.clearBuffBarSelection();
    error.value = '';
  }
  if (outcome.message) statusHint.value = outcome.message;
  return outcome.status === 'applied';
}

function cutActiveSelection(): boolean {
  const outcome = runBatchDeleteSelection(batchContext(), 'cut');
  if (outcome.status === 'conflict') error.value = outcome.message;
  else if (outcome.status === 'applied') {
    editor.clearBuffBarSelection();
    error.value = '';
  }
  if (outcome.message) statusHint.value = outcome.message;
  if (!outcome.clipboard) return false;
  editor.clipboard = outcome.clipboard;
  return true;
}

function copyActiveSelection(): boolean {
  const activeIds = editor.selectedIds.length
    ? editor.selectedIds
    : axis.selectedId ? [axis.selectedId] : [];
  const copied = copyTimelineRecords(axis.project, new Set(activeIds));
  if (!copied) return false;
  editor.clipboard = copied;
  const totalCount = copied.records.length + (copied.buffs?.length ?? 0);
  statusHint.value = `已复制 ${totalCount} 条记录`;
  return true;
}

function pasteClipboard(targetMs = editor.cursorMs) {
  const clipboard = editor.clipboard;
  if (!clipboard) return;
  try {
    const outcome = runPasteClipboard(batchContext(), clipboard, targetMs);
    if (outcome.status === 'conflict') {
      error.value = outcome.message;
      statusHint.value = outcome.message;
      return;
    }
    if (outcome.message) statusHint.value = outcome.message;
    if (outcome.status === 'applied') error.value = '';
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '粘贴失败。';
  }
}

function cloneActiveSelection() {
  try {
    const outcome = runBatchCloneSelection(batchContext());
    if (outcome.status === 'conflict') error.value = outcome.message;
    else if (outcome.status === 'applied') error.value = '';
    if (outcome.message) statusHint.value = outcome.message;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '克隆失败。';
  }
}

function locateRecord(targetId: string, fallbackActorId: string) {
  const targetRecord = axis.project.timeline.find(entry => entry.id === targetId);
  handleSelectRecord(targetId, targetRecord?.actor ?? fallbackActorId, false, false);
  if (targetRecord) {
    pause();
    editor.setCursor(targetRecord.timeMs);
  }
  const root = canvasRef.value?.$el as HTMLElement | undefined;
  const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(targetId)
    : targetId.replace(/"/g, '\\"');
  root?.querySelector<HTMLElement>(`[data-record-id="${escaped}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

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
  const options: ActiveContextMenu['options'] = [
    { id: 'copy', label: '复制' },
    { id: 'clone', label: '紧接末尾克隆', accent: 'anemo', disabled: locked },
    { id: 'align', label: '对齐至播放头', disabled: locked },
  ];
  if (rec.derivedFrom) {
    if (parentRecord) {
      options.push({ id: 'jump-parent', label: '定位父动作' });
    }
    options.push({ id: 'ungroup', label: '解除组合', disabled: locked });
  }
  if (rec.damage) {
    options.push(
      { id: 'crit-expected', label: '暴击：静态期望', disabled: locked },
      { id: 'crit-critical', label: '暴击：明确暴击', disabled: locked },
      { id: 'toggle-target', label: inObjective ? '移出目标伤害' : '计入目标伤害', disabled: locked },
    );
  }
  options.push({ id: 'delete', label: '删除', danger: true, disabled: locked });
  contextMenu.value = {
    x: event.clientX,
    y: event.clientY,
    label: '记录快捷操作',
    options,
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
  const options: ActiveContextMenu['options'] = [
    {
      id: 'toggle-disable',
      label: bar.disabled ? '启用此增益' : '禁用此增益',
      accent: bar.disabled ? 'anemo' : undefined,
      danger: !bar.disabled,
    },
  ];
  if (bar.parentId) {
    options.push(
      { id: 'jump-trigger', label: '定位父记录' },
      { id: 'ungroup', label: '解除组合' },
    );
  } else if (bar.recordId && !bar.isConfirmedRecord) {
    options.push({ id: 'jump-trigger', label: '定位触发动作' });
  }
  if (bar.isConfirmedRecord && bar.recordId) {
    options.push(
      { id: 'align', label: '对齐至播放头' },
      { id: 'delete', label: '删除增益记录', danger: true },
    );
  }
  contextMenu.value = {
    x: event.clientX,
    y: event.clientY,
    label: '增益快捷操作',
    options,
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

function openLaneContextMenu(event: MouseEvent, actorId: string, layer: TimelineLayerId, timeMs: number) {
  const editableLayer: EditableLayerId | null = layer === 'buffs' || layer === 'auras' || layer === 'monster' ? null : layer;
  const locked = editableLayer ? editor.lockedLayers[editableLayer] : false;
  const options: ActiveContextMenu['options'] = [
    { id: 'seek', label: '定位播放头至此' },
    { id: 'add-skill', label: '在此插入战技 E', accent: 'anemo', disabled: !actorId },
    { id: 'add-burst', label: '在此插入爆发 Q', accent: 'anemo', disabled: !actorId },
    { id: 'add-normal', label: '在此插入普攻 A', disabled: !actorId },
    { id: 'add-swap', label: '在此插入切人', disabled: !actorId },
    { id: 'paste', label: '在此粘贴', disabled: !editor.clipboard },
    { id: 'marker', label: '在此添加时间标记' },
  ];
  if (editableLayer) {
    options.push({ id: 'lock', label: locked ? '解锁当前图层' : '锁定当前图层' });
  }
  contextMenu.value = {
    x: event.clientX,
    y: event.clientY,
    label: '轨道快捷操作',
    options,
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

function fitScale() {
  if (canvasRef.value) {
    editor.setScale(canvasRef.value.computeFitScale());
  }
}

function handleExpandActions() {
  try {
    const outcome = runExpandProjectActions(batchContext(), {
      timing: effectiveProjectTiming.value,
    });
    if (outcome.status === 'conflict') {
      error.value = outcome.message;
      statusHint.value = outcome.message;
      return;
    }
    if (outcome.message) statusHint.value = outcome.message;
    if (outcome.status === 'applied') error.value = '';
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '动作展开失败。';
  }
}

function handleSaveProjectTiming(next: ProjectTimingSettings) {
  try {
    const outcome = runUpdateProjectTiming(batchContext(), next);
    if (outcome.status === 'conflict') {
      error.value = outcome.message;
      statusHint.value = outcome.message;
      return;
    }
    if (outcome.message) statusHint.value = outcome.message;
    if (outcome.status === 'applied') error.value = '';
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '保存节奏设置失败。';
  }
}

function handleSaveDefaultTiming(next: ProjectTimingSettings) {
  preferences.setTimelineTiming(next);
  statusHint.value = '已更新本地默认延迟模板，新建轴将自动带入';
}

function handleResetDefaultTiming() {
  preferences.resetTimelineTiming();
  statusHint.value = '已恢复本地默认延迟模板';
}

async function loadSavedTeam(team: SavedTeam) {
  const next = await prepareProjectFromTeam(team.name, team.project, preferences.timelineTiming);
  axis.replaceProject(next);
  editor.resetProjectScopedState({ projectId: next.id, linkedTeamId: team.id, resetCursor: true });
  statusHint.value = `已载入队伍「${team.name}」`;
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
  const fnLayerMap: Record<string, TimelineLayerId> = {
    F1: 'action',
    F2: 'damage',
    F3: 'buffs',
    F4: 'energy',
    F5: 'auras',
    F6: 'monster',
    F7: 'state',
  };
  if (Object.hasOwn(fnLayerMap, event.key)) {
    editor.toggleLayerChip(fnLayerMap[event.key]);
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
</script>

<template>
  <section class="editing-desk" aria-label="剪辑式时间轴编辑">
    <TimelineQuickBar
      :project="axis.project"
      :actor-id="axis.actorId"
      :on-field-actor-id="onFieldActorId"
      :focus-layer="editor.focusLayer"
      :visible-layers="editor.visibleLayers"
      :snap-enabled="editor.snapEnabled"
      :orientation="editor.orientation"
      :time-unit="editor.timeUnit"
      :fps="editor.fps"
      :cursor-ms="editor.cursorMs"
      :scale="editor.scale"
      :playing="playing"
      :combo-step="editor.comboStep"
      :quick-damages="damageChoicesBundle.quick"
      :quick-buffs="buffChoicesBundle.quick"
      :changes="axis.result.combatChanges"
      :timing-mode="effectiveProjectTiming.mode"
      @select-actor="selectActorSmart"
      @quick-action="handleQuickAction"
      @expand-actions="handleExpandActions"
      @open-timing="editor.timingDialogOpen = true"
      @record-damage-choice="handleRecordDamageChoice($event.choice)"
      @open-damage-picker="editor.damagePickerOpen = true"
      @record-buff-choice="handleRecordBuffChoice"
      @open-buff-picker="editor.buffPickerOpen = true"
      @open-monster-editor="openMonsterEditor"
      @record-particle-pickup="handleParticlePickup"
      @record-energy="handleEnergyReading"
      @open-observation="editor.openObservations($event)"
      @toggle-layer="editor.toggleLayerChip($event)"
      @focus-layer="editor.setFocusLayer($event)"
      @toggle-snap="editor.setSnapEnabled(!editor.snapEnabled)"
      @update-orientation="editor.setOrientation($event)"
      @update-time-unit="editor.setTimeUnit($event)"
      @update-fps="editor.setFps($event)"
      @update-cursor="pause(); editor.setCursor($event)"
      @update-scale="editor.setScale($event)"
      @fit-scale="fitScale"
      @open-shortcuts="editor.shortcutsOpen = true"
      @toggle-play="togglePlay"
      @add-marker="editor.addOrJumpMarker()"
      @open-team-picker="editor.teamPickerOpen = true"
    />

    <p v-if="error" class="desk-alert" role="alert">{{ error }}</p>

    <TimelineCanvas
      v-if="axis.project.candidate.actors.length"
      ref="canvasRef"
      :project="axis.project"
      :projection="projection"
      :orientation="editor.orientation"
      :dock-collapsed="editor.dockCollapsed"
      :focus-layer="editor.focusLayer"
      :visible-layers="editor.visibleLayers"
      :locked-layers="editor.lockedLayers"
      :collapsed-actors="editor.collapsedActors"
      :selected-ids="editor.selectedIds"
      :selected-buff-bar-id="editor.selectedBuffBarId"
      :markers="editor.markers"
      :cursor-ms="editor.cursorMs"
      :scale="editor.scale"
      :time-unit="editor.timeUnit"
      :fps="editor.fps"
      :snap-enabled="editor.snapEnabled"
      @seek="pause(); editor.setCursor($event)"
      @select-record="handleSelectRecord"
      @select-buff="handleSelectBuffBar"
      @select-many="handleSelectMany"
      @clear-selection="handleClearSelection"
      @move-record="handleMoveRecord"
      @shift-selection="handleShiftSelection"
      @resize-interval="handleResizeInterval"
      @toggle-collapse="editor.toggleActorCollapse($event)"
      @toggle-lock="editor.toggleLayerLock($event)"
      @focus-layer="editor.setFocusLayer($event)"
      @open-monster-editor="openMonsterEditor"
      @zoom-scale="editor.setScale($event)"
      @context-record="openRecordContextMenu"
      @context-buff="openBuffContextMenu"
      @context-lane="openLaneContextMenu"
      @context-ruler="openRulerContextMenu"
    />
    <div v-else class="empty-team-stage">
      <p>载入一支队伍后即可开始多轨排轴</p>
      <div class="empty-team-actions">
        <button type="button" class="ui-action" data-accent="hydro" @click="editor.teamPickerOpen = true">从队伍载入</button>
        <button type="button" class="ui-action soft" @click="emit('navigate-team')">前往队伍</button>
      </div>
    </div>

    <CalculatorDamagePicker
      v-if="editor.damagePickerOpen"
      :choices="damageChoicesBundle.all"
      :group-settings="axis.actor?.build?.character.metadata.calculator?.groups"
      :reaction-rules="axis.project.reactionRules"
      @select="handleRecordDamageChoice($event)"
      @reaction="handleRecordStandaloneReaction($event)"
      @close="editor.damagePickerOpen = false"
    />

    <TimelineBuffPickerDialog
      v-if="editor.buffPickerOpen"
      :choices="buffChoicesBundle.all"
      :active-actor-id="axis.actorId"
      :cursor-ms="editor.cursorMs"
      @select="handleRecordBuffChoice"
      @close="editor.buffPickerOpen = false"
    />

    <WorkbenchDialog
      v-if="editor.monsterEditorOpen"
      title="怪物状态与元素抗性"
      @close="editor.monsterEditorOpen = false"
    >
      <CalculatorEnemySettings
        v-if="axis.project.enemy"
        :enemy="axis.project.enemy"
        @change="handleUpdateEnemy"
      />
      <button v-if="axis.project.enemy" type="button" class="ui-action soft" data-size="md" @click="axis.command(draft => { delete draft.enemy; })">清空目标配置</button>
      <button v-else type="button" class="ui-action" data-size="md" @click="handleUpdateEnemy(defaultEnemy(100))">使用默认目标（Lv.100）</button>
    </WorkbenchDialog>

    <ContextMenu
      v-if="contextMenu"
      :x="contextMenu.x"
      :y="contextMenu.y"
      :label="contextMenu.label"
      :options="contextMenu.options"
      @select="handleContextMenuSelect"
      @close="contextMenu = null"
    />

    <TimelineObservationDrawer
      v-if="editor.observationDrawerOpen"
      :tab="editor.observationTab"
      :cursor-ms="editor.cursorMs"
      :selected-skill-id="selectedSkillId"
      :hit-index="hitIndex"
      @update:tab="editor.observationTab = $event"
      @close="editor.observationDrawerOpen = false"
    />

    <TimelineTeamPickerDialog
      v-if="editor.teamPickerOpen"
      :has-existing-timeline="axis.project.timeline.length > 0 || (axis.project.buffs?.length ?? 0) > 0 || axis.project.candidate.actors.length > 0"
      @load="loadSavedTeam"
      @navigate-team="emit('navigate-team')"
      @close="editor.teamPickerOpen = false"
    />

    <TimelineShortcutsDialog
      v-if="editor.shortcutsOpen"
      @close="editor.shortcutsOpen = false"
    />

    <TimelineTimingDialog
      v-if="editor.timingDialogOpen"
      :project-timing="effectiveProjectTiming"
      :local-default-timing="preferences.timelineTiming"
      :has-project-timing="Boolean(axis.project.timing)"
      @save-project="handleSaveProjectTiming"
      @save-default="handleSaveDefaultTiming"
      @reset-default="handleResetDefaultTiming"
      @close="editor.timingDialogOpen = false"
    />
  </section>
</template>

<style scoped>
.editing-desk {
  display: grid;
  min-width: 0;
}

.desk-alert {
  padding: 5px 12px;
  border-bottom: 1px solid var(--line);
  background: var(--element-pyro-light);
  color: var(--element-pyro-deep);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.empty-team-stage {
  display: grid;
  place-items: center;
  gap: 12px;
  padding: 40px 16px;
  color: var(--muted);
  text-align: center;
}

.empty-team-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
}
</style>
