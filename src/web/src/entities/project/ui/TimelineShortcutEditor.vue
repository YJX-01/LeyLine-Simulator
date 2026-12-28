<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import {
  eventToShortcutCombo,
  findShortcutConflicts,
  formatShortcutKeycap,
  inspectShortcutEvent,
  TIMELINE_SHORTCUT_DEFS,
  TIMELINE_SHORTCUT_GROUPS,
  type ShortcutDebugInspection,
  type TimelineShortcutActionId,
  type TimelineShortcutDef,
} from '../timeline';
import { useTimelinePreferencesStore } from '../stores/timeline-preferences';
import ChoiceGroup from '../../../shared/workbench/ChoiceGroup.vue';
import UiBadge from '../../../shared/ui/UiBadge.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import UiCard from '../../../shared/ui/UiCard.vue';

withDefaults(defineProps<{
  showDebugger?: boolean;
}>(), {
  showDebugger: true,
});

const preferences = useTimelinePreferencesStore();

const recordingId = ref<TimelineShortcutActionId | null>(null);
const debugActive = ref(false);
const lastInspection = ref<ShortcutDebugInspection | null>(null);
const filterQuery = ref('');

const conflicts = computed(() => findShortcutConflicts(preferences.timelineShortcuts.bindings));

const modifiedCount = computed(() =>
  TIMELINE_SHORTCUT_DEFS.filter(
    def => preferences.timelineShortcuts.bindings[def.id] !== def.defaultKey,
  ).length,
);

const groupedDefs = computed(() => {
  const q = filterQuery.value.trim().toLowerCase();
  return TIMELINE_SHORTCUT_GROUPS.map(group => {
    const items = TIMELINE_SHORTCUT_DEFS.filter(def => {
      if (def.group !== group.id) return false;
      if (!q) return true;
      const bound = preferences.timelineShortcuts.bindings[def.id] ?? '';
      return def.label.toLowerCase().includes(q)
        || bound.toLowerCase().includes(q)
        || formatShortcutKeycap(bound).toLowerCase().includes(q);
    });
    return { ...group, items };
  }).filter(group => group.items.length > 0);
});

function isModified(def: TimelineShortcutDef): boolean {
  return (preferences.timelineShortcuts.bindings[def.id] ?? '') !== def.defaultKey;
}

function conflictLabelsFor(def: TimelineShortcutDef): string[] {
  const combo = preferences.timelineShortcuts.bindings[def.id] ?? '';
  if (!combo) return [];
  const ids = conflicts.value.get(combo);
  if (!ids || ids.length <= 1) return [];
  return ids
    .filter(id => id !== def.id)
    .map(id => TIMELINE_SHORTCUT_DEFS.find(item => item.id === id)?.label ?? id);
}

function startRecording(actionId: TimelineShortcutActionId) {
  debugActive.value = false;
  recordingId.value = recordingId.value === actionId ? null : actionId;
}

function toggleDebugger() {
  recordingId.value = null;
  debugActive.value = !debugActive.value;
}

function onGlobalKeydown(event: KeyboardEvent) {
  if (recordingId.value) {
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') {
      recordingId.value = null;
      return;
    }
    const combo = eventToShortcutCombo(event);
    if (!combo) return;
    preferences.setTimelineShortcut(recordingId.value, combo);
    lastInspection.value = inspectShortcutEvent(event, preferences.timelineShortcuts.bindings);
    recordingId.value = null;
    return;
  }

  if (debugActive.value) {
    if (event.key === 'Escape') {
      debugActive.value = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    lastInspection.value = inspectShortcutEvent(event, preferences.timelineShortcuts.bindings);
  }
}

onMounted(() => window.addEventListener('keydown', onGlobalKeydown, true));
onBeforeUnmount(() => window.removeEventListener('keydown', onGlobalKeydown, true));
</script>

<template>
  <div class="tl-shortcut-editor ui-stack" data-gap="lg">
    <div class="ui-cluster shortcut-controls-row" data-gap="lg">
      <div class="ui-cluster" data-gap="md">
        <span class="control-lbl">快捷键响应</span>
        <ChoiceGroup
          joined
          small
          label="时间轴快捷键开关"
          tone="primary"
          :model-value="preferences.timelineShortcuts.enabled ? 'on' : 'off'"
          :options="[{ value: 'on', label: '开启' }, { value: 'off', label: '关闭' }]"
          @update:model-value="preferences.timelineShortcuts.enabled = $event === 'on'"
        />
      </div>
      <div class="ui-cluster" data-gap="md">
        <span class="control-lbl">按钮显示按键框</span>
        <ChoiceGroup
          joined
          small
          label="按钮显示快捷键框"
          tone="info"
          :model-value="preferences.timelineShortcuts.showBadges ? 'on' : 'off'"
          :options="[{ value: 'on', label: '显示' }, { value: 'off', label: '隐藏' }]"
          @update:model-value="preferences.timelineShortcuts.showBadges = $event === 'on'"
        />
      </div>
      <div class="ui-cluster control-actions" data-gap="md">
        <input
          v-model="filterQuery"
          class="shortcut-search"
          type="search"
          aria-label="搜索快捷键命令"
          placeholder="搜索命令或按键"
        >
        <UiButton
          variant="soft"
          size="md"
          :disabled="modifiedCount === 0"
          @click="preferences.resetTimelineShortcutBindings()"
        >
          恢复默认键位
        </UiButton>
      </div>
    </div>

    <UiCard
      v-if="showDebugger"
      surface="subtle"
      padding="sm"
      tone="info"
      :selected="debugActive"
      class="debug-panel"
    >
      <div class="ui-split" data-gap="md">
        <div class="ui-cluster" data-gap="md">
          <strong>按键实时调试</strong>
          <UiButton
            :variant="debugActive ? 'solid' : 'soft'"
            :tone="debugActive ? 'danger' : 'info'"
            size="sm"
            :pressed="debugActive"
            @click="toggleDebugger"
          >
            {{ debugActive ? '停止监听（Esc）' : '开始按键监听' }}
          </UiButton>
        </div>
        <UiBadge v-if="conflicts.size > 0" tone="danger" role="status">
          检测到 {{ conflicts.size }} 组键位冲突
        </UiBadge>
      </div>
      <div class="ui-cluster debug-readout" data-gap="md" role="status" aria-live="polite">
        <template v-if="lastInspection">
          <span class="ui-cluster debug-chip" data-gap="sm">
            识别键位
            <UiBadge variant="kbd" data-ui-badge="normal">
              {{ formatShortcutKeycap(lastInspection.combo) || lastInspection.rawKey }}
            </UiBadge>
          </span>
          <span class="debug-meta ui-tabular">key: {{ lastInspection.rawKey }} / code: {{ lastInspection.code }}</span>
          <span v-if="lastInspection.matches.length" class="debug-match">
            命中命令：{{ lastInspection.matches.map(item => item.label).join('、') }}
          </span>
          <span v-else class="debug-unmatched">未绑定命令</span>
        </template>
        <span v-else class="debug-placeholder">
          {{ debugActive ? '请直接按下任意键或组合键，实时查看键码与命中命令' : '点击「开始按键监听」检测键盘输入与键位映射' }}
        </span>
      </div>
    </UiCard>

    <div class="shortcut-groups">
      <UiCard
        v-for="group in groupedDefs"
        :key="group.id"
        surface="raised"
        padding="md"
        class="shortcut-group-card"
      >
        <h3>{{ group.title }}</h3>
        <ul class="ui-plain-list shortcut-list">
          <li
            v-for="def in group.items"
            :key="def.id"
            class="shortcut-row"
            :class="{
              recording: recordingId === def.id,
              conflicted: conflictLabelsFor(def).length > 0,
            }"
          >
            <div class="row-info">
              <span class="row-label">{{ def.label }}</span>
              <span v-if="conflictLabelsFor(def).length" class="row-conflict">
                冲突：{{ conflictLabelsFor(def).join('、') }}
              </span>
            </div>
            <div class="ui-cluster row-actions" data-gap="xs">
              <UiButton
                :variant="recordingId === def.id ? 'solid' : 'outline'"
                tone="info"
                size="sm"
                class="key-bind-btn"
                :class="{ recording: recordingId === def.id }"
                :aria-label="`修改 ${def.label} 快捷键`"
                :title="recordingId === def.id ? '请按下新按键（Esc 取消）' : '点击录制新快捷键'"
                @click="startRecording(def.id)"
              >
                <template v-if="recordingId === def.id">请按键…</template>
                <UiBadge
                  v-else-if="preferences.timelineShortcuts.bindings[def.id]"
                  variant="kbd"
                  data-ui-badge="normal"
                >
                  {{ formatShortcutKeycap(preferences.timelineShortcuts.bindings[def.id]) }}
                </UiBadge>
                <span v-else class="unbound-lbl">未绑定</span>
              </UiButton>
              <UiButton
                v-if="preferences.timelineShortcuts.bindings[def.id]"
                variant="ghost"
                tone="danger"
                size="sm"
                :aria-label="`清除 ${def.label} 快捷键`"
                title="清除绑定"
                @click="preferences.setTimelineShortcut(def.id, '')"
              >
                清除
              </UiButton>
              <UiButton
                v-if="isModified(def)"
                variant="ghost"
                tone="primary"
                size="sm"
                :aria-label="`重置 ${def.label} 为默认 ${def.defaultKey}`"
                :title="`恢复默认 ${formatShortcutKeycap(def.defaultKey)}`"
                @click="preferences.resetTimelineShortcut(def.id)"
              >
                默认
              </UiButton>
            </div>
          </li>
        </ul>
      </UiCard>
    </div>
  </div>
</template>
