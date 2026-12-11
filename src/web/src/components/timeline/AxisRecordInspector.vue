<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  subjectFacts,
  type EvaluationResult,
  type Project,
} from '@leyline/schema';
import { ordinaryReactions } from '@leyline/schema/hit-bindings';
import { useFloatingPanelDrag } from '../../composables/use-floating-panel-drag';
import {
  buildActionGroupInspection,
  buildTimelineBuffInspection,
  buildTimelineDamageDiagnosis,
  editableRecordDefinitions,
  estimateActionTiming,
  recordLayerOf,
  stripSeparatorDot,
  type ProjectedBuffBar,
  type TimelineProjectBuffEdit,
  type TimelineRecordEdit,
} from '../../domain/timeline';
import {
  definitionLabel,
  recordLabel,
  timelineLayerLabels,
} from '../../domain/shared/workbench-labels';
import { useLibraryPreferencesStore } from '../../stores/library-preferences';
import StatusBadge from '../ui/StatusBadge.vue';
import AxisActionGroupSection from './AxisActionGroupSection.vue';
import AxisBuffInspector from './AxisBuffInspector.vue';
import AxisDamageBuffsColumn from './AxisDamageBuffsColumn.vue';
import AxisDamageDiagnosisSection from './AxisDamageDiagnosisSection.vue';
import AxisDamageFactsColumn from './AxisDamageFactsColumn.vue';
import AxisMultiSelectInspector from './AxisMultiSelectInspector.vue';
import AxisOverviewSection from './AxisOverviewSection.vue';
import AxisRecordFormSection, { type ActionTimingSummary, type SelectedHitMeta } from './AxisRecordFormSection.vue';

const props = withDefaults(defineProps<{
  project: Project;
  result?: EvaluationResult;
  selected?: Project['timeline'][number];
  selectedIds?: readonly string[];
  selectedResult?: EvaluationResult['points'][number];
  selectedBuffBar?: ProjectedBuffBar;
  selectedTarget: boolean;
  locked?: boolean;
  dock?: 'bottom' | 'right' | 'floating';
  collapsed?: boolean;
  initialPosition?: { x: number; y: number } | null;
}>(), {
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

const selectedDerivedParentExists = computed(() => {
  if (multiSelection.value || buffInspection.value || !props.selected?.derivedFrom) return false;
  const parentId = props.selected.derivedFrom.actionRecordId;
  return props.project.timeline.some(entry => entry.id === parentId);
});

const scheduledActions = computed(() => new Map(props.result?.schedule?.actions.map(action => [action.actionRecordId, action])));
function actionTiming(record: Project['timeline'][number]): ActionTimingSummary {
  return scheduledActions.value.get(record.id) ?? estimateActionTiming(props.project, record);
}

const axisCounts = computed(() => ({
  actionCount: props.project.timeline.filter(entry => recordLayerOf(entry) === 'action').length,
  damageCount: props.project.timeline.filter(entry => entry.kind === 'damage').length,
}));

const selectedTypeLabel = computed(() => (props.selected ? timelineLayerLabels[recordLayerOf(props.selected)] : ''));

const selectedHitMeta = computed<SelectedHitMeta | null>(() => {
  const record = props.selected;
  if (!record?.damage) return null;
  const actor = props.project.candidate.actors.find(entry => entry.id === record.actor);
  const build = actor?.build;
  const facts = subjectFacts(record.damage.facts, { kind: 'event' });
  const contacts = facts?.targetsHit?.value;
  const reactions = ordinaryReactions(build?.character.identity.element ?? actor?.element);
  return {
    reactions,
    contacts: contacts?.kind === 'quantity' ? contacts.value : '',
  };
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

const isWideContent = computed(() => Boolean(damageDiagnosis.value));
const isCollapsible = computed(() => props.dock === 'bottom' || props.dock === 'floating');

function submit(edit: TimelineRecordEdit) {
  if (props.selected && !props.locked) emit('edit', props.selected.id, edit);
}

function moveSelectedTime(ms: number) {
  if (props.selected) emit('move-time', props.selected.id, ms);
}

const formatNumber = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '待确认'
    : value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 4 });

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
          <strong class="head-title">{{ (multiSelection.minMs / 1000).toFixed(2) }}s 至 {{ (multiSelection.maxMs / 1000).toFixed(2) }}s</strong>
        </template>
        <template v-else-if="buffInspection">
          <StatusBadge
            class="subtle-tag"
            label="增益"
            :state="buffInspection.disabled ? 'missing' : 'complete'"
            description="所选增益条"
            accessible-name="增益"
          />
          <strong class="head-title">{{ buffInspection.label }}</strong>
          <StatusBadge
            class="subtle-tag"
            :label="buffInspection.disabled ? '已禁用' : buffInspection.bar.unconfirmed ? '待确认' : '生效中'"
            :state="buffInspection.disabled ? 'missing' : buffInspection.bar.unconfirmed ? 'pending' : 'complete'"
            :tone="buffInspection.disabled || buffInspection.bar.unconfirmed ? undefined : 'hydro'"
            description="增益生效状态"
            :accessible-name="buffInspection.disabled ? '已禁用' : buffInspection.bar.unconfirmed ? '待确认' : '生效中'"
          />
        </template>
        <template v-else-if="selected">
          <StatusBadge class="subtle-tag" :label="selectedTypeLabel" state="complete" tone="hydro" :description="`记录类型：${selectedTypeLabel}`" :accessible-name="selectedTypeLabel" />
          <strong class="head-title">{{ cleanText(recordLabel(project, selected.id)) }}</strong>
          <span v-if="isCollapsible && collapsed && selected.kind === 'damage'" class="head-dmg-inline">
            {{ formatNumber(selectedResult?.value) }}
          </span>
        </template>
        <template v-else>
          <StatusBadge class="subtle-tag" label="轴概览" state="complete" description="当前时间轴整体概览" accessible-name="轴概览" />
          <strong class="head-title">{{ axisCounts.actionCount }} 动作 / {{ axisCounts.damageCount }} 伤害</strong>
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
          定位触发 ↗
        </button>
        <template v-else-if="selected && !multiSelection && !buffInspection && selected.derivedFrom">
          <button
            v-if="selectedDerivedParentExists"
            type="button"
            class="ui-action soft"
            data-size="sm"
            data-accent="anemo"
            aria-label="定位父动作"
            @click="emit('jump-record', selected.derivedFrom.actionRecordId)"
          >
            定位父动作 ↗
          </button>
          <button
            type="button"
            class="ui-action soft"
            data-size="sm"
            data-accent="hydro"
            :disabled="locked"
            aria-label="解除组合"
            title="解除与父动作的联动，改为独立记录"
            @click="submit({ field: 'ungroup' })"
          >
            解组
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
          <kbd v-if="deleteKey" class="axis-kbd" data-ui-badge="mini">{{ deleteKey }}</kbd>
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
          <kbd v-if="deleteKey" class="axis-kbd" data-ui-badge="mini">{{ deleteKey }}</kbd>
        </button>
        <button
          type="button"
          class="ui-action soft"
          data-size="sm"
          data-accent="hydro"
          title="录入战斗事件、角色附着、场景效果与状态区间"
          @click="emit('open-observations')"
        >补充观测</button>
        <button
          v-if="dock === 'floating'"
          type="button"
          class="ui-action soft head-ic"
          data-size="sm"
          aria-label="关闭详情悬浮栏"
          title="关闭详情悬浮栏 (Esc)"
          @click="emit('close')"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6 18 18M18 6 6 18" /></svg>
        </button>
      </div>
    </div>

    <div v-if="!(isCollapsible && collapsed)" class="inspector-body">
      <AxisMultiSelectInspector
        v-if="multiSelection"
        :damage-count="multiSelection.damageCount"
        :dock="dock"
        @batch-shift="deltaMs => emit('batch-shift', deltaMs)"
        @batch-clone="emit('batch-clone')"
        @batch-delete="emit('batch-delete')"
        @batch-target="checked => emit('batch-target', checked)"
      />

      <AxisBuffInspector
        v-else-if="buffInspection"
        :inspection="buffInspection"
        :dock="dock"
        :locked="locked"
        @edit="(id, edit) => emit('edit', id, edit)"
        @buff-edit="edit => emit('buff-edit', edit)"
        @move-time="(id, ms) => emit('move-time', id, ms)"
      />

      <div v-else-if="selected && selected.kind === 'damage' && damageDiagnosis" class="damage-inspector-stack">
        <AxisDamageDiagnosisSection
          :project="project"
          :selected="selected"
          :selected-result="selectedResult"
          :diagnosis="damageDiagnosis"
          :reactions="selectedHitMeta?.reactions ?? []"
          :reaction-value="reactionValue"
          :locked="locked"
          @edit="submit"
          @open-target="emit('open-target')"
        />
        <div class="axis-dock-grid">
          <AxisDamageBuffsColumn
            :active-buffs="damageDiagnosis.activeBuffs"
            :inactive-buffs="damageDiagnosis.inactiveBuffs"
            :locked="locked"
            @edit="submit"
            @buff-edit="edit => emit('buff-edit', edit)"
          />
          <AxisRecordFormSection
            :project="project"
            :selected="selected"
            :diagnosis="damageDiagnosis"
            :hit-meta="selectedHitMeta"
            :reaction-value="reactionValue"
            :selected-target="selectedTarget"
            :locked="locked"
            @edit="submit"
            @move-time="moveSelectedTime"
          />
          <AxisDamageFactsColumn
            :diagnosis="damageDiagnosis"
            :selected-result="selectedResult"
            :locked="locked"
            @edit="submit"
          />
        </div>
      </div>

      <div v-else-if="selected" class="axis-dock-grid" :class="{ 'action-group-grid': Boolean(actionGroup) }">
        <div class="axis-dock-col">
          <AxisActionGroupSection
            v-if="actionGroup"
            :action-group="actionGroup"
            :locked="locked"
            @replace-derived-hit="(hitRecordId, hitId) => submit({ field: 'replace-derived-hit', hitRecordId, hitId })"
            @append-derived-hit="hitId => submit({ field: 'append-derived-hit', hitId })"
            @jump-record="id => emit('jump-record', id)"
            @ungroup="id => emit('edit', id, { field: 'ungroup' })"
            @remove="id => emit('remove', id)"
          />
          <p v-if="selected.definition" class="axis-muted def-name">{{ cleanText(definitionLabel(project, selected.definition)) }}</p>
          <details v-if="selectedResult?.sources?.length" class="axis-details">
            <summary>节点来源</summary>
            <code v-for="source in selectedResult.sources" :key="source.path" class="axis-source-path">{{ source.path }}</code>
          </details>
        </div>

        <AxisRecordFormSection
          :project="project"
          :selected="selected"
          :selected-target="selectedTarget"
          :action-timing="selectedActionTiming"
          :definitions="definitions"
          :locked="locked"
          @edit="submit"
          @move-time="moveSelectedTime"
        />
      </div>

      <AxisOverviewSection
        v-else
        :project="project"
        :result="result"
        :dock="dock"
        @open-target="emit('open-target')"
        @jump-record="id => emit('jump-record', id)"
      />
    </div>
  </aside>
</template>

<style scoped>
.record-inspector,
.record-inspector * {
  box-sizing: border-box;
}

.record-inspector.library-section {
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
  padding: 8px 10px 10px;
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

.head-title {
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  overflow-wrap: anywhere;
}

.head-dmg-inline {
  color: var(--element-anemo-deep);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.record-inspector .head-ic {
  width: var(--control-height-sm);
  padding: 0;
}

.record-inspector .head-del-btn {
  padding: 0 6px;
  gap: 4px;
}

.record-inspector .head-del-btn svg,
.record-inspector .head-ic svg {
  width: 13px;
  height: 13px;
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

.damage-inspector-stack {
  display: grid;
  gap: 8px;
  min-width: 0;
}

.def-name {
  overflow-wrap: anywhere;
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
