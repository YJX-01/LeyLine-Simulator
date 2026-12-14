<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type {
  EvaluationResult,
  Project,
} from '@leyline/schema';
import { useFloatingPanelDrag } from '../../composables/use-floating-panel-drag';
import {
  buildActionGroupInspection,
  buildTimelineBuffInspection,
  buildTimelineDamageDiagnosis,
  editableRecordDefinitions,
  estimateActionTiming,
  formatTimelineTime,
  recordLayerOf,
  stripSeparatorDot,
  type ProjectedBuffBar,
  type TimelineProjectBuffEdit,
  type TimelineRecordEdit,
  type TimeUnit,
} from '../../domain/timeline';
import {
  actorLabel,
  definitionLabel,
  recordLabel,
  timelineLayerLabels,
} from '../../domain/shared/workbench-labels';
import { useLibraryPreferencesStore } from '../../stores/library-preferences';
import CalculatorChoiceCard from '../calculator/CalculatorChoiceCard.vue';
import CloseButton from '../ui/CloseButton.vue';
import GameIcon from '../ui/GameIcon.vue';
import StatusBadge from '../ui/StatusBadge.vue';
import AxisActionGroupSection from './AxisActionGroupSection.vue';
import AxisBuffInspector from './AxisBuffInspector.vue';
import AxisDamageSummarySection from './AxisDamageSummarySection.vue';
import AxisInspectorMetaCard, { type InspectorMetaItem } from './AxisInspectorMetaCard.vue';
import AxisMultiSelectInspector from './AxisMultiSelectInspector.vue';
import AxisOverviewSection from './AxisOverviewSection.vue';
import AxisRecordFormSection, { type ActionTimingSummary } from './AxisRecordFormSection.vue';

const props = withDefaults(defineProps<{
  project: Project;
  result?: EvaluationResult;
  selected?: Project['timeline'][number];
  selectedIds?: readonly string[];
  selectedResult?: EvaluationResult['points'][number];
  selectedBuffBar?: ProjectedBuffBar;
  selectedTarget: boolean;
  timeUnit?: TimeUnit;
  fps?: number;
  locked?: boolean;
  dock?: 'bottom' | 'right' | 'floating';
  collapsed?: boolean;
  initialPosition?: { x: number; y: number } | null;
}>(), {
  timeUnit: 's',
  fps: 60,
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
  'move-time': [id: string, timeMs: number];
  remove: [id: string];
  'batch-shift': [deltaMs: number];
  'batch-clone': [];
  'batch-delete': [];
  'batch-target': [checked: boolean];
  'open-observations': [];
  'open-target': [];
  'jump-record': [id: string];
}>();

const preferences = useLibraryPreferencesStore();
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
  if (rows.length <= 1) return null;
  const minMs = Math.min(...rows.map(entry => entry.timeMs));
  const maxMs = Math.max(...rows.map(entry => entry.timeMs));
  const damageCount = rows.filter(entry => entry.kind === 'damage').length;
  return { count: rows.length, minMs, maxMs, damageCount };
});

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

const damageMetaItems = computed<InspectorMetaItem[]>(() => {
  const record = props.selected;
  if (!record || record.kind !== 'damage') return [];
  const items: InspectorMetaItem[] = [
    { label: '归属角色', value: actorLabel(props.project, record.actor) },
    { label: '命中时刻', value: formatTimestampReadout(record.timeMs) },
  ];
  if (selectedDerivedParentLabel.value) {
    items.push({ label: '所属组合', value: selectedDerivedParentLabel.value });
  }
  return items;
});

const recordMetaItems = computed<InspectorMetaItem[]>(() => {
  const record = props.selected;
  if (!record || record.kind === 'damage') return [];
  const items: InspectorMetaItem[] = [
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

const isWideContent = computed(() => Boolean(damageDiagnosis.value));
const isCollapsible = computed(() => props.dock === 'bottom' || props.dock === 'floating');
const buffsPanelOpen = ref(false);
watch(() => [props.selected?.id, props.collapsed, Boolean(damageDiagnosis.value)], () => {
  buffsPanelOpen.value = false;
});

function submit(edit: TimelineRecordEdit) {
  if (props.selected && !props.locked) emit('edit', props.selected.id, edit);
}

function moveSelectedTime(ms: number) {
  if (props.selected) emit('move-time', props.selected.id, ms);
}

const formatNumber = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '待确认'
    : value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 1 });

function cleanText(value: string): string {
  return stripSeparatorDot(value);
}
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
      class="inspector-head"
      :class="{ draggable: dock === 'floating' }"
      @pointerdown="startPanelDrag"
    >
      <div class="head-lead">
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

        <template v-if="multiSelection">
          <StatusBadge class="subtle-tag" :label="`已选 ${multiSelection.count} 项`" state="complete" tone="hydro" description="当前批量选中的记录数量" :accessible-name="`已选 ${multiSelection.count} 项`" />
        </template>
        <template v-else-if="buffInspection">
          <StatusBadge
            class="subtle-tag"
            label="增益"
            :state="buffInspection.disabled ? 'missing' : 'complete'"
            description="所选增益条"
            accessible-name="增益"
          />
        </template>
        <template v-else-if="selected">
          <StatusBadge class="subtle-tag" :label="selectedTypeLabel" state="complete" tone="hydro" :description="`记录类型：${selectedTypeLabel}`" :accessible-name="selectedTypeLabel" />
          <span v-if="isCollapsible && collapsed && selected.kind === 'damage'" class="head-dmg-inline">
            {{ formatNumber(selectedResult?.value) }}
          </span>
        </template>
        <template v-else>
          <StatusBadge class="subtle-tag" label="轴概览" state="complete" description="当前时间轴整体概览" accessible-name="轴概览" />
        </template>
      </div>

      <div class="head-actions">
        <button
          v-if="buffInspection?.triggerRecordId"
          type="button"
          class="ui-action soft"
          data-size="sm"
          data-accent="anemo"
          @click="emit('jump-record', buffInspection.triggerRecordId)"
        >
          定位上级
        </button>
        <template v-else-if="selected && !multiSelection && !buffInspection && selected.derivedFrom">
          <button
            v-if="selectedDerivedParentExists"
            type="button"
            class="ui-action soft"
            data-size="sm"
            data-accent="anemo"
            aria-label="定位上级"
            @click="emit('jump-record', selected.derivedFrom.actionRecordId)"
          >
            定位上级
          </button>
          <button
            type="button"
            class="ui-action soft"
            data-size="sm"
            data-accent="hydro"
            :disabled="locked"
            aria-label="移出组"
            title="解除与上级的联动，改为独立记录"
            @click="submit({ field: 'ungroup' })"
          >
            移出组
          </button>
        </template>
        <button
          v-if="buffInspection?.isConfirmedRecord && buffInspection.bar.recordId"
          type="button"
          class="ui-action soft head-del-btn"
          data-size="sm"
          data-accent="pyro"
          :disabled="locked"
          aria-label="删除所选增益记录"
          :title="`删除所选增益记录${deleteKey ? ` (${deleteKey})` : ''}`"
          @click="emit('remove', buffInspection.bar.recordId)"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></svg>
        </button>
        <button
          v-else-if="selected && !multiSelection && !buffInspection"
          type="button"
          class="ui-action soft head-del-btn"
          data-size="sm"
          data-accent="pyro"
          :disabled="locked"
          aria-label="删除所选记录"
          :title="`删除所选记录${deleteKey ? ` (${deleteKey})` : ''}`"
          @click="emit('remove', selected.id)"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></svg>
        </button>
        <button
          type="button"
          class="ui-action soft"
          data-size="sm"
          data-accent="hydro"
          title="录入战斗事件、角色附着、场景效果与状态区间"
          @click="emit('open-observations')"
        >补充观测</button>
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
        v-if="multiSelection"
        :damage-count="multiSelection.damageCount"
        :time-unit="timeUnit"
        :fps="fps"
        :dock="dock"
        @batch-shift="deltaMs => emit('batch-shift', deltaMs)"
        @batch-clone="emit('batch-clone')"
        @batch-delete="emit('batch-delete')"
        @batch-target="checked => emit('batch-target', checked)"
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

      <div v-else-if="selected && selected.kind === 'damage' && damageDiagnosis" class="damage-inspector-stack">
        <AxisDamageSummarySection
          :project="project"
          :selected="selected"
          :selected-result="selectedResult"
          :diagnosis="damageDiagnosis"
          :reaction-value="reactionValue"
          :locked="locked"
          @edit="submit"
          @open-buffs="buffsPanelOpen = true"
        />
        <AxisInspectorMetaCard class="damage-info-card" title="命中信息" :items="damageMetaItems">
          <template #actions>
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
            <label
              class="meta-target-toggle"
              title="勾选后，本击会计入轴目标伤害（用于目标总伤统计与圣遗物优化）；取消勾选仍保留该记录但不计入目标"
            >
              <input
                aria-label="计入当前目标"
                type="checkbox"
                :checked="selectedTarget"
                :disabled="locked"
                @change="submit({ field: 'target', value: ($event.target as HTMLInputElement).checked })"
              >
              <span>计入当前目标</span>
            </label>
          </template>
        </AxisInspectorMetaCard>
        <AxisRecordFormSection
          :project="project"
          :selected="selected"
          :diagnosis="damageDiagnosis"
          :time-unit="timeUnit"
          :fps="fps"
          :locked="locked"
          @edit="submit"
          @move-time="moveSelectedTime"
        />
      </div>

      <div v-else-if="selected" class="record-inspector-stack">
        <AxisInspectorMetaCard class="record-summary-card" :items="recordMetaItems">
          <template #title>
            <strong class="record-body-title">{{ cleanText(recordLabel(project, selected.id)) }}</strong>
            <span v-if="selected.definition" class="axis-muted def-name">{{ cleanText(definitionLabel(project, selected.definition)) }}</span>
          </template>
          <template v-if="selectedActionTiming || (selected.provenance === 'derived' && selected.timeOverrideMs !== undefined)" #actions>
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
            <span v-if="selectedActionTiming" class="summary-source-tag">
              {{ selectedActionTiming.timingSource === 'measured' ? '实测帧' : selectedActionTiming.timingSource === 'override' ? '已覆写' : '参考估算' }}
            </span>
          </template>
        </AxisInspectorMetaCard>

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

      <AxisOverviewSection
        v-else
        :project="project"
        :result="result"
        :time-unit="timeUnit"
        :fps="fps"
        :dock="dock"
        @open-target="emit('open-target')"
        @jump-record="id => emit('jump-record', id)"
      />
    </div>

    <section
      v-if="buffsPanelOpen && damageDiagnosis && !(isCollapsible && collapsed)"
      class="inspector-subpanel"
      role="dialog"
      aria-modal="false"
      aria-label="本击生效增益"
      tabindex="-1"
      @keydown.esc.prevent.stop="buffsPanelOpen = false"
    >
      <header class="subpanel-head" :class="{ draggable: dock === 'floating' }" @pointerdown="startPanelDrag">
        <div class="subpanel-lead">
          <button
            type="button"
            class="ui-action soft subpanel-back-btn"
            data-size="sm"
            data-accent="hydro"
            @click="buffsPanelOpen = false"
          >
            返回
          </button>
          <strong class="subpanel-title">本击生效增益</strong>
          <span class="subpanel-count">{{ damageDiagnosis.activeBuffDetails.length }} 项</span>
        </div>
        <CloseButton
          class="head-close"
          label="关闭本击生效增益"
          @click="buffsPanelOpen = false"
        />
      </header>
      <div class="subpanel-body">
        <div class="active-buff-detail-list">
          <div
            v-for="buff in damageDiagnosis.activeBuffDetails"
            :key="buff.id"
            class="active-buff-detail-card"
          >
            <CalculatorChoiceCard
              :name="buff.name"
              :alias="buff.alias"
              :code="buff.code"
              :origin-tag="buff.originTag"
              :origin-tone="buff.originTone"
              :portrait-tone="buff.originTone"
              :source="buff.source"
              :scope-tag="buff.scopeTag"
              :scope-tone="buff.scopeTone"
              :note="buff.note"
              :note-tone="buff.valueTone"
              :value="buff.valueText"
              :value-tone="buff.valueTone"
            >
              <template #icon>
                <GameIcon
                  :kind="buff.icon.kind"
                  :id="buff.icon.id"
                  :monochrome="buff.icon.kind === 'constellations' || buff.icon.kind === 'buffs'"
                  :size="buff.icon.kind === 'elements' ? 24 : 34"
                >
                  <template #fallback><GameIcon kind="stats" id="elementalMastery" :size="26" /></template>
                </GameIcon>
              </template>
            </CalculatorChoiceCard>
          </div>
        </div>
      </div>
    </section>
  </aside>
</template>

<style scoped>
.record-inspector,
.record-inspector * {
  box-sizing: border-box;
}

.record-inspector.library-section {
  position: relative;
  padding: 8px 10px;
  display: grid;
  gap: 8px;
  min-width: 0;
  font-size: var(--font-timeline-compact);
}

.record-inspector :deep(.ui-action) {
  font-size: var(--font-timeline-compact);
  line-height: 1;
}

.record-inspector.dock-floating {
  position: fixed;
  right: 16px;
  bottom: 14px;
  z-index: 35;
  width: min(500px, calc(100vw - 24px));
  max-height: min(64dvh, 480px);
  display: flex;
  flex-direction: column;
  gap: 0;
  padding: 0;
  border: 1px solid color-mix(in srgb, var(--element-hydro-primary) 42%, var(--line));
  border-radius: 10px;
  background: color-mix(in srgb, var(--surface-raised) 96%, var(--surface));
  box-shadow: 0 12px 32px color-mix(in srgb, var(--ink) 20%, transparent);
  overflow: hidden;
}

.record-inspector.dock-floating.wide {
  width: min(640px, calc(100vw - 24px));
}

.record-inspector.dock-floating.collapsed {
  width: auto;
  max-width: min(500px, calc(100vw - 24px));
}

.record-inspector.dock-floating.dragging {
  user-select: none;
  -webkit-user-select: none;
  box-shadow: 0 16px 40px color-mix(in srgb, var(--ink) 26%, transparent);
}

.record-inspector.dock-floating .inspector-head {
  padding: 6px 9px;
  background: var(--surface-subtle);
  flex-shrink: 0;
}

.record-inspector.dock-floating .inspector-body {
  padding: 10px;
  overflow-y: auto;
  overscroll-behavior: contain;
  flex: 1 1 auto;
}

.record-inspector.dock-right {
  align-self: start;
  position: sticky;
  top: 12px;
}

.record-inspector.library-section.dock-bottom.collapsed {
  padding: 6px 12px;
  gap: 0;
}

.inspector-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.inspector-head.draggable {
  cursor: grab;
}

.record-inspector.dragging .inspector-head.draggable {
  cursor: grabbing;
}

.drag-grip {
  color: var(--muted);
  font-weight: 700;
  letter-spacing: -1px;
  line-height: 1;
  user-select: none;
}

.head-lead,
.head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.head-dmg-inline {
  color: var(--element-anemo-deep);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}

.record-inspector .inspector-head button.ui-action[data-size="sm"] {
  font-size: var(--font-timeline-compact);
  line-height: 1;
  padding: 0 7px;
}

.record-inspector .inspector-head button.ui-action[data-size="sm"].head-ic,
.record-inspector .inspector-head button.ui-action[data-size="sm"].head-del-btn {
  width: var(--control-height-sm);
  padding: 0;
}

.record-inspector .head-del-btn svg,
.record-inspector .head-ic svg {
  width: 13px;
  height: 13px;
}

.record-inspector .head-close.head-close {
  width: var(--control-height-sm);
  height: var(--control-height-sm);
  min-height: var(--control-height-sm);
  padding: 4px;
}

.record-inspector .head-close :deep(.ui-close-mark) {
  width: 16px;
  height: 16px;
}

.record-body-title {
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 700;
  line-height: 1.3;
  overflow-wrap: anywhere;
}

.inspector-head :deep(.status-badge) {
  padding-inline: 6px;
  font-size: var(--font-timeline-compact);
}

.inspector-body {
  border-top: 1px solid var(--neutral-line);
  padding-top: 8px;
  min-width: 0;
}

.damage-inspector-stack,
.record-inspector-stack {
  display: grid;
  gap: 10px;
  min-width: 0;
}

.meta-act-btn {
  padding-inline: 8px;
}

.meta-target-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--ink);
  font-size: var(--font-timeline-compact);
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.summary-source-tag {
  display: inline-flex;
  align-items: center;
  min-height: 20px;
  padding: 0 7px;
  border-radius: 5px;
  background: var(--element-anemo-light);
  color: var(--element-anemo-deep);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  white-space: nowrap;
}

.def-name {
  overflow-wrap: anywhere;
}

.inspector-subpanel {
  position: absolute;
  inset: 0;
  z-index: 30;
  display: flex;
  flex-direction: column;
  background: color-mix(in srgb, var(--surface-raised) 98%, var(--surface));
  min-width: 0;
  min-height: 0;
}

.subpanel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 9px;
  background: var(--surface-subtle);
  border-bottom: 1px solid var(--neutral-line);
  flex-shrink: 0;
}

.subpanel-head.draggable {
  cursor: grab;
}

.record-inspector.dragging .subpanel-head.draggable {
  cursor: grabbing;
}

.subpanel-lead {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.subpanel-back-btn {
  padding-inline: 8px;
}

.subpanel-title {
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 700;
  line-height: 1.2;
}

.subpanel-count {
  display: inline-flex;
  align-items: center;
  min-height: 20px;
  padding: 0 7px;
  border-radius: 5px;
  background: var(--element-anemo-light);
  color: var(--element-anemo-deep);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
}

.subpanel-body {
  padding: 10px;
  overflow-y: auto;
  overscroll-behavior: contain;
  flex: 1 1 auto;
  min-width: 0;
}

.active-buff-detail-list {
  display: grid;
  gap: 8px;
  min-width: 0;
}

.active-buff-detail-card {
  padding: 9px 11px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  min-width: 0;
}

.active-buff-detail-card :deep(.choice-card) {
  min-height: 0;
}

.active-buff-detail-card :deep(.choice-head) {
  grid-template-columns: 38px minmax(0, 1fr);
  gap: 8px;
}

.active-buff-detail-card :deep(.portrait) {
  width: 38px;
  height: 38px;
}

.active-buff-detail-card :deep(.title),
.active-buff-detail-card :deep(.title strong) {
  font-size: var(--font-body);
  line-height: 1.3;
}

.active-buff-detail-card :deep(.official),
.active-buff-detail-card :deep(.source),
.active-buff-detail-card :deep(.meta-tag),
.active-buff-detail-card :deep(.meta-row),
.active-buff-detail-card :deep(.note),
.active-buff-detail-card :deep(.value),
.active-buff-detail-card :deep(.code),
.active-buff-detail-card :deep(.scope-tag),
.active-buff-detail-card :deep(.origin-tag) {
  font-size: var(--font-timeline-compact);
  line-height: 1.4;
}

.active-buff-detail-card :deep(.note),
.active-buff-detail-card :deep(.value) {
  display: block;
  -webkit-line-clamp: unset;
  line-clamp: unset;
  overflow: visible;
}

@media (max-width: 700px) {
  .record-inspector.dock-floating,
  .record-inspector.dock-floating.wide,
  .record-inspector.dock-floating.collapsed {
    left: 6px;
    right: 6px;
    bottom: 6px;
    top: auto;
    width: auto;
    max-width: none;
    max-height: 54dvh;
  }

  .drag-grip {
    display: none;
  }
}
</style>
