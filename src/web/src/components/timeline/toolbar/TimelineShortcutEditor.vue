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
} from '../../../domain/timeline/actions/timeline-shortcuts';
import { useTimelinePreferencesStore } from '../../../stores/axis/timeline-preferences';
import ChoiceGroup from '../../ui/ChoiceGroup.vue';
import '../../../styles/domain-settings.css';

const props = withDefaults(defineProps<{
  compact?: boolean;
  showDebugger?: boolean;
}>(), {
  compact: false,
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
  <div class="tl-shortcut-editor shortcut-editor" :class="{ compact }">
    <div class="ui-control-row shortcut-controls-row">
      <div class="control-item">
        <span class="control-lbl">快捷键响应</span>
        <ChoiceGroup
          joined
          small
          label="时间轴快捷键开关"
          tone="anemo"
          :model-value="preferences.timelineShortcuts.enabled ? 'on' : 'off'"
          :options="[{ value: 'on', label: '开启' }, { value: 'off', label: '关闭' }]"
          @update:model-value="preferences.timelineShortcuts.enabled = $event === 'on'"
        />
      </div>
      <div class="control-item">
        <span class="control-lbl">按钮显示按键框</span>
        <ChoiceGroup
          joined
          small
          label="按钮显示快捷键框"
          tone="hydro"
          :model-value="preferences.timelineShortcuts.showBadges ? 'on' : 'off'"
          :options="[{ value: 'on', label: '显示' }, { value: 'off', label: '隐藏' }]"
          @update:model-value="preferences.timelineShortcuts.showBadges = $event === 'on'"
        />
      </div>
      <div class="ui-control-row control-actions">
        <input
          v-model="filterQuery"
          class="shortcut-search"
          type="search"
          aria-label="搜索快捷键命令"
          placeholder="搜索命令或按键"
        >
        <button
          type="button"
          class="ui-action soft"
          data-size="md"
          :disabled="modifiedCount === 0"
          @click="preferences.resetTimelineShortcutBindings()"
        >
          恢复默认键位
        </button>
      </div>
    </div>

    <div v-if="showDebugger" class="ui-panel-section debug-panel" :class="{ active: debugActive }">
      <div class="ui-panel-head debug-head">
        <div class="debug-title-row">
          <strong>按键实时调试</strong>
          <button
            type="button"
            class="ui-action"
            :class="debugActive ? '' : 'soft'"
            data-size="sm"
            :data-accent="debugActive ? 'pyro' : 'hydro'"
            :aria-pressed="debugActive"
            @click="toggleDebugger"
          >
            {{ debugActive ? '停止监听（Esc）' : '开始按键监听' }}
          </button>
        </div>
        <span v-if="conflicts.size > 0" class="conflict-summary" role="status">
          检测到 {{ conflicts.size }} 组键位冲突
        </span>
      </div>
      <div class="ui-control-row debug-readout" role="status" aria-live="polite">
        <template v-if="lastInspection">
          <span class="debug-chip">
            识别键位
            <kbd class="shortcut-kbd" data-ui-badge="normal">{{ formatShortcutKeycap(lastInspection.combo) || lastInspection.rawKey }}</kbd>
          </span>
          <span class="debug-meta">key: {{ lastInspection.rawKey }} / code: {{ lastInspection.code }}</span>
          <span v-if="lastInspection.matches.length" class="debug-match">
            命中命令：{{ lastInspection.matches.map(item => item.label).join('、') }}
          </span>
          <span v-else class="debug-unmatched">未绑定命令</span>
        </template>
        <span v-else class="debug-placeholder">
          {{ debugActive ? '请直接按下任意键或组合键，实时查看键码与命中命令' : '点击「开始按键监听」检测键盘输入与键位映射' }}
        </span>
      </div>
    </div>

    <div class="shortcut-groups">
      <section v-for="group in groupedDefs" :key="group.id" class="ui-panel-section shortcut-group-card">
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
            <div class="row-actions">
              <button
                type="button"
                class="key-bind-btn"
                :class="{ recording: recordingId === def.id, empty: !preferences.timelineShortcuts.bindings[def.id] }"
                :aria-label="`修改 ${def.label} 快捷键`"
                :title="recordingId === def.id ? '请按下新按键（Esc 取消）' : '点击录制新快捷键'"
                @click="startRecording(def.id)"
              >
                <template v-if="recordingId === def.id">请按键…</template>
                <kbd v-else-if="preferences.timelineShortcuts.bindings[def.id]" class="shortcut-kbd" data-ui-badge="normal">
                  {{ formatShortcutKeycap(preferences.timelineShortcuts.bindings[def.id]) }}
                </kbd>
                <span v-else class="unbound-lbl">未绑定</span>
              </button>
              <button
                v-if="preferences.timelineShortcuts.bindings[def.id]"
                type="button"
                class="row-mini-btn"
                :aria-label="`清除 ${def.label} 快捷键`"
                title="清除绑定"
                @click="preferences.setTimelineShortcut(def.id, '')"
              >
                清除
              </button>
              <button
                v-if="isModified(def)"
                type="button"
                class="row-mini-btn reset"
                :aria-label="`重置 ${def.label} 为默认 ${def.defaultKey}`"
                :title="`恢复默认 ${formatShortcutKeycap(def.defaultKey)}`"
                @click="preferences.resetTimelineShortcut(def.id)"
              >
                默认
              </button>
            </div>
          </li>
        </ul>
      </section>
    </div>
  </div>
</template>
