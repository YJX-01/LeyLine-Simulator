<script setup lang="ts">
import { estimateActionTiming } from '@leyline/engine';
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue';
import type {
  EvaluationResult,
  Project,
} from '@leyline/schema';
import { useFloatingPanelDrag } from '../../../shared/ui/use-floating-panel-drag';
import {
  buildActionGroupInspection,
  buildTimelineBuffInspection,
  buildTimelineDamageDiagnosis,
  editableRecordDefinitions,
  formatTimelineTime,
  recordLayerOf,
  stripSeparatorDot,
  type FocusLayerId,
  type ProjectedBuffBar,
  type ProjectedStateItem,
  type TimelineProjectBuffEdit,
  type TimelineRecordEdit,
  type TimeUnit,
} from '../../../domain/timeline';
import type { TimelineTimeRange } from '../../../entities/project/stores/timeline-editor';
import {
  actorLabel,
  definitionLabel,
  recordLabel,
  timelineLayerLabels,
} from '../../../shared/lib/workbench-labels';
import { useTimelinePreferencesStore } from '../../../entities/project/stores/timeline-preferences';
import CalculatorBuffPicker from '../../../entities/combat/ui/CalculatorBuffPicker.vue';
import CloseButton from '../../../shared/ui/CloseButton.vue';
import DisclosureHeading from '../../../shared/ui/DisclosureHeading.vue';
import StatusBadge from '../../../shared/ui/StatusBadge.vue';
import AxisActionGroupSection from './AxisActionGroupSection.vue';
import AxisBuffInspector from './AxisBuffInspector.vue';
import AxisCursorInspector from './AxisCursorInspector.vue';
import AxisDamageSummarySection from './AxisDamageSummarySection.vue';
import AxisMultiSelectInspector from './AxisMultiSelectInspector.vue';
import AxisRecordFormSection, { type ActionTimingSummary } from './AxisRecordFormSection.vue';
import AxisStateInspector, { type TimelineStateOverrideEdit } from './AxisStateInspector.vue';

const props = withDefaults(defineProps<{
  project: Project;
  result?: EvaluationResult;
  selected?: Project['timeline'][number];
  selectedIds?: readonly string[];
  selectedResult?: EvaluationResult['points'][number];
  selectedBuffBar?: ProjectedBuffBar;
  selectedStateItem?: ProjectedStateItem;
  timeRange?: TimelineTimeRange | null;
  selectedTarget: boolean;
  cursorMs?: number;
  actorId?: string;
  onFieldActorId?: string;
  focusLayer?: FocusLayerId;
  focusGlobalBuffs?: boolean;
  customDurations?: Readonly<Record<string, number>>;
  timeUnit?: TimeUnit;
  fps?: number;
  locked?: boolean;
  busy?: boolean;
  dock?: 'bottom' | 'right' | 'floating';
  collapsed?: boolean;
  initialPosition?: { x: number; y: number } | null;
}>(), {
  cursorMs: 0,
  focusLayer: 'action',
  focusGlobalBuffs: false,
  timeUnit: 's',
  fps: 60,
  busy: false,
  dock: 'floating',
  collapsed: false,
  initialPosition: null,
});

const emit = defineEmits<{
  'toggle-collapse': [];
  'update-position': [pos: { x: number; y: number }];
  close: [];
  edit: [id: string, edit: TimelineRecordEdit];
  'buff-edit': [edit: TimelineProjectBuffEdit];
  'state-edit': [edit: TimelineStateOverrideEdit];
  'move-time': [id: string, timeMs: number];
  remove: [id: string];
  'batch-shift': [deltaMs: number];
  'batch-clone': [];
  'batch-delete': [];
  'batch-target': [checked: boolean];
  'jump-record': [id: string];
  'select-buff': [bar: ProjectedBuffBar];
  'open-analysis': [payload: { scope: 'selection' | 'time-range'; recordIds: string[]; timeRange?: TimelineTimeRange }];
  'open-optimizer': [payload: { scope: 'selection' | 'time-range'; recordIds: string[]; timeRange?: TimelineTimeRange }];
  'select-range-damages': [recordIds: string[]];
  'clear-time-range': [];
}>();

const preferences = useTimelinePreferencesStore();
const deleteKey = computed(() => preferences.shortcutKeycap('delete'));
const collapseKey = computed(() => preferences.shortcutKeycap('toggleInspectorCollapse'));
const panelRef = ref<HTMLElement>();
const { dragging, floatingStyle, startDrag: startPanelDrag } = useFloatingPanelDrag(
  panelRef,
  () => props.dock === 'floating',
  {
    initialPosition: () => props.initialPosition,
    onPositionChange: pos => emit('update-position', pos),
  },
);

const multiSelection = computed(() => {
  const ids = new Set(props.selectedIds ?? []);
  if (ids.size <= 1) return null;
  const rows = props.project.timeline.filter(entry => ids.has(entry.id));
  const buffRows = (props.project.buffs ?? []).filter(entry => ids.has(entry.id));
  const matchedIds = new Set([
    ...rows.map(entry => entry.id),
    ...buffRows.map(entry => entry.id),
  ]);
  if (matchedIds.size <= 1) return null;
  const damageCount = rows.filter(entry => entry.kind === 'damage').length;
  return { count: matchedIds.size, damageCount };
});

const hasTimeRangeInspection = computed(() => Boolean(
  !multiSelection.value && !props.selectedBuffBar && !props.selectedStateItem && !props.selected
  && props.timeRange && props.timeRange.endMs > props.timeRange.startMs,
));

const buffInspection = computed(() => {
  if (multiSelection.value || !props.selectedBuffBar) return null;
  return buildTimelineBuffInspection(props.project, props.result, props.selectedBuffBar);
});

const damageDiagnosis = computed(() => {
  if (multiSelection.value || buffInspection.value) return null;
  if (!props.selected || props.selected.kind !== 'damage') return null;
  return buildTimelineDamageDiagnosis(props.project, props.result, props.selected, props.selectedResult);
});

const actionGroup = computed(() => {
  if (multiSelection.value || buffInspection.value) return null;
  if (!props.selected || props.selected.kind !== 'action') return null;
  return buildActionGroupInspection(props.project, props.selected, props.result);
});

const selectedDerivedParent = computed(() => {
  if (multiSelection.value || buffInspection.value || !props.selected?.derivedFrom) return undefined;
  const parentId = props.selected.derivedFrom.actionRecordId;
  return props.project.timeline.find(entry => entry.id === parentId);
});

const selectedDerivedParentExists = computed(() => Boolean(selectedDerivedParent.value));

const selectedDerivedParentLabel = computed(() =>
  selectedDerivedParent.value ? cleanText(recordLabel(props.project, selectedDerivedParent.value.id)) : undefined,
);

const scheduledActions = computed(() => new Map(props.result?.schedule?.actions.map(action => [action.actionRecordId, action])));
function actionTiming(record: Project['timeline'][number]): ActionTimingSummary {
  return scheduledActions.value.get(record.id) ?? estimateActionTiming(props.project, record);
}

const selectedTypeLabel = computed(() => (props.selected ? timelineLayerLabels[recordLayerOf(props.selected)] : ''));

const selectedDamageSnapshotHint = computed<string | null>(() => {
  const record = props.selected;
  if (!record || record.kind !== 'damage') return null;
  const captureNode = props.selectedResult?.real?.structured?.trace.find(node => node.kind === 'capture');
  const isSnap = Boolean(captureNode || damageDiagnosis.value?.controls.captureSpec || record.damage?.capture?.recordId);
  if (!isSnap) return null;
  const srcId = record.damage?.capture?.recordId
    ?? (captureNode?.context?.eventId && captureNode.context.eventId !== record.id ? captureNode.context.eventId : undefined);
  const src = srcId ? props.project.timeline.find(entry => entry.id === srcId) : undefined;
  return src
    ? `锁面板（取自 ${formatTimestampReadout(src.timeMs)} ${cleanText(recordLabel(props.project, src.id))}）`
    : '锁面板（按本击时刻面板即时锁面板）';
});

const definitions = computed(() => (props.selected ? editableRecordDefinitions(props.project, props.selected) : []));
const reactionValue = computed(() => {
  const reaction = props.selected?.damage?.reaction;
  return typeof reaction === 'object' ? reaction?.type ?? '' : reaction ?? '';
});

const selectedActionTiming = computed<ActionTimingSummary | null>(() => {
  if (!props.selected || recordLayerOf(props.selected) !== 'action') return null;
  return actionTiming(props.selected);
});

function formatTimestampReadout(ms: number): string {
  return formatTimelineTime(ms, props.timeUnit, props.fps);
}

const recordMetaItems = computed<readonly { label: string; value: string }[]>(() => {
  const record = props.selected;
  if (!record || record.kind === 'damage') return [];
  const items: { label: string; value: string }[] = [
    { label: '归属角色', value: actorLabel(props.project, record.actor) },
    { label: '开始时刻', value: formatTimestampReadout(record.timeMs) },
  ];
  const timing = selectedActionTiming.value;
  if (timing) {
    const endMs = record.timeMs + timing.windupMs;
    items.push(
      { label: '前摇时长', value: formatTimestampReadout(timing.windupMs) },
      { label: '结束时刻', value: formatTimestampReadout(endMs) },
    );
  }
  if (selectedDerivedParentLabel.value) {
    items.push({ label: '所属组合', value: selectedDerivedParentLabel.value });
  }
  return items;
});

const idPrefix = useId();
const recordInfoExpanded = ref(true);
const recordTimelineExpanded = ref(true);

const isWideContent = computed(() => Boolean(damageDiagnosis.value));
const isCollapsible = computed(() => props.dock === 'bottom' || props.dock === 'floating');
const buffsPanelOpen = ref(false);
watch(() => [props.selected?.id, props.collapsed, Boolean(damageDiagnosis.value)], () => {
  buffsPanelOpen.value = false;
});

function handleEmbeddedEscape(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !buffsPanelOpen.value) return;
  event.preventDefault();
  event.stopPropagation();
  buffsPanelOpen.value = false;
}

watch(buffsPanelOpen, open => {
  if (typeof window === 'undefined') return;
  if (open) window.addEventListener('keydown', handleEmbeddedEscape, true);
  else window.removeEventListener('keydown', handleEmbeddedEscape, true);
});

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleEmbeddedEscape, true);
  }
});

const damagePrimaryActorId = computed(() =>
  props.selected?.reactionEvent?.triggerActorId
  ?? props.selected?.reactionEvent?.contributors[0]?.actorId
  ?? props.selected?.actor
  ?? '',
);

function submit(edit: TimelineRecordEdit) {
  if (props.selected && !props.locked) emit('edit', props.selected.id, edit);
}

function moveSelectedTime(ms: number) {
  if (props.selected) emit('move-time', props.selected.id, ms);
}

const formatNumber = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '—'
    : value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 1 });

function cleanText(value: string): string {
  return stripSeparatorDot(value);
}

const deleteAction = computed<{ label: string; run: () => void } | null>(() => {
  if (buffInspection.value?.bar.meta.isConfirmedRecord && buffInspection.value.bar.recordId) {
    const id = buffInspection.value.bar.recordId;
    return { label: '删除所选增益记录', run: () => emit('remove', id) };
  }
  if (props.selectedStateItem?.overrideId) {
    const id = props.selectedStateItem.overrideId;
    return { label: '删除所选状态', run: () => emit('state-edit', { kind: 'delete', id }) };
  }
  if (props.selected && !multiSelection.value && !buffInspection.value) {
    const id = props.selected.id;
    return { label: '删除所选记录', run: () => emit('remove', id) };
  }
  return null;
});
</script>

<template>
  <aside
    ref="panelRef"
    class="record-inspector library-section"
    :class="[
      `dock-${dock}`,
      {
        collapsed: isCollapsible && collapsed,
        wide: dock === 'floating' && isWideContent && !collapsed,
        dragging,
      },
    ]"
    :style="floatingStyle"
    aria-label="所选记录详情"
  >
    <div
      class="ui-panel-head inspector-head"
      :class="{ draggable: dock === 'floating' }"
      @pointerdown="startPanelDrag"
    >
      <div class="ui-control-row head-lead">
        <span v-if="dock === 'floating'" class="drag-grip" aria-hidden="true" title="拖动悬浮栏">⋮⋮</span>
        <button
          v-if="isCollapsible"
          type="button"
          class="ui-action soft head-ic"
          data-size="sm"
          :aria-expanded="!collapsed"
          :aria-label="collapsed ? '展开详情面板' : '收起详情面板'"
          :title="`${collapsed ? '展开详情面板' : '收起详情面板'}${collapseKey ? ` (${collapseKey})` : ''}`"
          @click="emit('toggle-collapse')"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path :d="collapsed ? 'm9 6 6 6-6 6' : 'm6 9 6 6 6-6'" />
          </svg>
        </button>

        <StatusBadge v-if="multiSelection" class="subtle-tag" :label="`已选 ${multiSelection.count} 项`" state="complete" tone="hydro" description="当前批量选中的记录数量" :accessible-name="`已选 ${multiSelection.count} 项`" />
        <StatusBadge v-else-if="buffInspection" class="subtle-tag" label="增益" :state="buffInspection.bar.disabled ? 'missing' : 'complete'" description="所选增益条" accessible-name="增益" />
        <StatusBadge v-else-if="selectedStateItem" class="subtle-tag" label="状态" state="complete" tone="hydro" :description="selectedStateItem.label" accessible-name="状态" />
        <template v-else-if="selected">
          <StatusBadge class="subtle-tag" :label="selectedTypeLabel" state="complete" tone="hydro" :description="`记录类型：${selectedTypeLabel}`" :accessible-name="selectedTypeLabel" />
          <StatusBadge v-if="selectedDamageSnapshotHint" class="subtle-tag" label="锁面板" state="complete" tone="electro" :description="selectedDamageSnapshotHint" :accessible-name="selectedDamageSnapshotHint" />
          <span v-if="isCollapsible && collapsed && selected.kind === 'damage'" class="head-dmg-inline">{{ formatNumber(selectedResult?.value) }}</span>
        </template>
        <template v-else-if="hasTimeRangeInspection && timeRange">
          <StatusBadge class="subtle-tag" label="时间区间" state="complete" tone="hydro" description="时间轴框选的时间区间伤害汇总" accessible-name="时间区间" />
          <span class="head-cursor-time">{{ formatTimestampReadout(timeRange.startMs) }} – {{ formatTimestampReadout(timeRange.endMs) }}</span>
        </template>
        <template v-else>
          <StatusBadge class="subtle-tag" :label="focusLayer === 'buffs' ? '当前增益' : '实时面板'" state="complete" :tone="focusLayer === 'buffs' ? 'hydro' : undefined" :description="focusLayer === 'buffs' ? '当前播放头时刻生效的增益' : '当前播放头时刻角色实时面板'" :accessible-name="focusLayer === 'buffs' ? '当前增益' : '实时面板'" />
          <span class="head-cursor-time">{{ formatTimestampReadout(cursorMs) }}</span>
        </template>
      </div>

      <div class="ui-control-row head-actions">
        <template v-if="selected && selected.kind === 'damage' && !multiSelection && !buffInspection && !selectedStateItem">
          <button type="button" class="ui-action soft" data-size="sm" data-accent="anemo" aria-label="转到伤害分析" title="转到伤害分析" @click="emit('open-analysis', { scope: 'selection', recordIds: [selected.id] })">分析</button>
          <button type="button" class="ui-action soft" data-size="sm" data-accent="anemo" aria-label="转到圣遗物优化" title="转到圣遗物优化" @click="emit('open-optimizer', { scope: 'selection', recordIds: [selected.id] })">优化</button>
        </template>
        <button v-if="buffInspection?.triggerRecordId" type="button" class="ui-action soft" data-size="sm" data-accent="anemo" @click="emit('jump-record', buffInspection.triggerRecordId)">定位上级</button>
        <template v-else-if="selected && !multiSelection && !buffInspection && selected.derivedFrom">
          <button v-if="selectedDerivedParentExists" type="button" class="ui-action soft" data-size="sm" data-accent="anemo" aria-label="定位上级" @click="emit('jump-record', selected.derivedFrom.actionRecordId)">定位上级</button>
          <button type="button" class="ui-action soft" data-size="sm" data-accent="hydro" :disabled="locked" aria-label="移出组" title="解除与上级的联动，改为独立记录" @click="submit({ field: 'ungroup' })">移出组</button>
        </template>
        <button
          v-if="deleteAction"
          type="button"
          class="ui-action soft head-del-btn"
          data-size="sm"
          data-accent="pyro"
          :disabled="locked"
          :aria-label="deleteAction.label"
          :title="`${deleteAction.label}${deleteKey ? ` (${deleteKey})` : ''}`"
          @click="deleteAction.run()"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></svg>
        </button>
        <CloseButton
          v-if="dock === 'floating'"
          class="head-close"
          label="关闭详情悬浮栏"
          @click="emit('close')"
        />
      </div>
    </div>

    <div v-if="!(isCollapsible && collapsed)" class="inspector-body">
      <AxisMultiSelectInspector
        v-if="multiSelection || hasTimeRangeInspection"
        :mode="multiSelection ? 'selection' : 'time-range'"
        :project="project"
        :result="result"
        :selected-ids="selectedIds"
        :damage-count="multiSelection?.damageCount ?? 0"
        :time-range="timeRange"
        :time-unit="timeUnit"
        :fps="fps"
        :dock="dock"
        @batch-shift="deltaMs => emit('batch-shift', deltaMs)"
        @batch-clone="emit('batch-clone')"
        @batch-delete="emit('batch-delete')"
        @batch-target="checked => emit('batch-target', checked)"
        @open-analysis="payload => emit('open-analysis', payload)"
        @open-optimizer="payload => emit('open-optimizer', payload)"
        @select-range-damages="ids => emit('select-range-damages', ids)"
        @clear-time-range="emit('clear-time-range')"
      />

      <AxisBuffInspector
        v-else-if="buffInspection"
        :inspection="buffInspection"
        :time-unit="timeUnit"
        :fps="fps"
        :dock="dock"
        :locked="locked"
        @edit="(id, edit) => emit('edit', id, edit)"
        @buff-edit="edit => emit('buff-edit', edit)"
        @move-time="(id, ms) => emit('move-time', id, ms)"
      />

      <AxisStateInspector
        v-else-if="selectedStateItem"
        :project="project"
        :result="result"
        :item="selectedStateItem"
        :time-unit="timeUnit"
        :fps="fps"
        :dock="dock"
        :locked="locked"
        @state-edit="edit => emit('state-edit', edit)"
      />

      <div v-else-if="selected && selected.kind === 'damage' && damageDiagnosis" class="damage-inspector-stack">
        <AxisDamageSummarySection
          :project="project"
          :selected="selected"
          :selected-result="selectedResult"
          :diagnosis="damageDiagnosis"
          :selected-target="selectedTarget"
          :selected-derived-parent-label="selectedDerivedParentLabel"
          :reaction-value="reactionValue"
          :time-unit="timeUnit"
          :fps="fps"
          :locked="locked"
          :busy="busy"
          @edit="submit"
          @move-time="moveSelectedTime"
          @open-buffs="buffsPanelOpen = true"
        />
      </div>

      <div v-else-if="selected" class="record-inspector-stack">
        <!-- 1. 基础信息 -->
        <section class="library-section record-summary-card" :aria-labelledby="`${idPrefix}-record-info-title`">
          <header class="ui-panel-head inspector-section-head">
            <DisclosureHeading
              title="基础信息"
              :title-id="`${idPrefix}-record-info-title`"
              :controls="`${idPrefix}-record-info-body`"
              :expanded="recordInfoExpanded"
              @toggle="recordInfoExpanded = !recordInfoExpanded"
            />
            <span v-if="selectedActionTiming" class="summary-source-tag">
              {{ selectedActionTiming.timingSource === 'measured' ? '实测帧' : selectedActionTiming.timingSource === 'override' ? '已覆写' : '通用帧表' }}
            </span>
          </header>
          <div :id="`${idPrefix}-record-info-body`" v-show="recordInfoExpanded" class="inspector-section-body">
            <div class="ui-control-row record-title-row">
              <strong class="record-body-title">{{ cleanText(recordLabel(project, selected.id)) }}</strong>
              <span v-if="selected.definition" class="axis-muted def-name">{{ cleanText(definitionLabel(project, selected.definition)) }}</span>
            </div>
            <div v-if="recordMetaItems.length" class="inspector-meta-grid">
              <div v-for="item in recordMetaItems" :key="item.label" class="inspector-meta-item">
                <span>{{ item.label }}</span>
                <strong>{{ item.value }}</strong>
              </div>
            </div>
          </div>
        </section>

        <!-- 2. 时间轴记录（与伤害/增益浮窗统一版式并排第二） -->
        <section class="library-section timeline-record-section" :aria-labelledby="`${idPrefix}-record-timeline-title`">
          <header class="ui-panel-head inspector-section-head">
            <DisclosureHeading
              title="时间轴记录"
              :title-id="`${idPrefix}-record-timeline-title`"
              :controls="`${idPrefix}-record-timeline-body`"
              :expanded="recordTimelineExpanded"
              @toggle="recordTimelineExpanded = !recordTimelineExpanded"
            />
            <button
              v-if="selected.provenance === 'derived' && selected.timeOverrideMs !== undefined"
              type="button"
              class="ui-action soft meta-act-btn"
              data-size="sm"
              data-accent="hydro"
              :disabled="locked"
              @click="submit({ field: 'resetTimeOverride' })"
            >
              恢复自动时刻
            </button>
          </header>
          <div :id="`${idPrefix}-record-timeline-body`" v-show="recordTimelineExpanded" class="inspector-section-body">
            <AxisRecordFormSection
              :project="project"
              :selected="selected"
              :action-timing="selectedActionTiming"
              :definitions="definitions"
              :time-unit="timeUnit"
              :fps="fps"
              :locked="locked"
              @edit="submit"
              @move-time="moveSelectedTime"
            />
          </div>
        </section>

        <!-- 3. 组合子项 -->
        <AxisActionGroupSection
          v-if="actionGroup"
          :action-group="actionGroup"
          :time-unit="timeUnit"
          :fps="fps"
          :locked="locked"
          @replace-derived-hit="(hitRecordId, hitId) => submit({ field: 'replace-derived-hit', hitRecordId, hitId })"
          @append-derived-hit="hitId => submit({ field: 'append-derived-hit', hitId })"
          @jump-record="id => emit('jump-record', id)"
          @ungroup="id => emit('edit', id, { field: 'ungroup' })"
          @remove="id => emit('remove', id)"
        />
      </div>

      <AxisCursorInspector
        v-else
        :project="project"
        :result="result"
        :cursor-ms="cursorMs"
        :actor-id="actorId"
        :on-field-actor-id="onFieldActorId"
        :focus-layer="focusLayer"
        :focus-global-buffs="focusGlobalBuffs"
        :custom-durations="customDurations"
        :time-unit="timeUnit"
        :fps="fps"
        @select-buff="bar => emit('select-buff', bar)"
      />
    </div>

    <div
      v-if="buffsPanelOpen && selected?.kind === 'damage' && damageDiagnosis?.damageRequest"
      class="inspector-embedded-backdrop"
      @click.self="buffsPanelOpen = false"
    >
      <section
        class="inspector-embedded-dialog"
        data-tone="hydro"
        role="dialog"
        aria-modal="false"
        aria-label="本击生效增益"
      >
        <header class="ui-panel-head subpanel-head">
          <div class="subpanel-lead">
            <strong class="subpanel-title">本击生效增益</strong>
            <span class="subpanel-count">{{ damageDiagnosis.activeBuffIcons.length }} 项</span>
          </div>
          <CloseButton
            class="head-close"
            label="关闭本击生效增益"
            @click="buffsPanelOpen = false"
          />
        </header>
        <div class="subpanel-body">
          <CalculatorBuffPicker
            inline
            readonly
            active-only
            :choices="damageDiagnosis.buffs"
            :damage="damageDiagnosis.damageRequest"
            :actor-id="damagePrimaryActorId"
            :actor-names="damageDiagnosis.context.actorNames"
            :intervals="damageDiagnosis.context.intervals"
            :fields="damageDiagnosis.context.factFields"
            :hit-facts="damageDiagnosis.context.hitFacts"
            :main-page-fact-keys="damageDiagnosis.context.mainPageFactKeys"
            :real-result="selectedResult?.real"
            :actor-panels="damageDiagnosis.context.actorPanels"
            @close="buffsPanelOpen = false"
          />
        </div>
      </section>
    </div>
  </aside>
</template>
