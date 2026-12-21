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
import { useLibraryPreferencesStore } from '../../../stores/library/library-preferences';
import ChoiceGroup from '../../ui/ChoiceGroup.vue';

const props = withDefaults(defineProps<{
  compact?: boolean;
  showDebugger?: boolean;
}>(), {
  compact: false,
  showDebugger: true,
});

const preferences = useLibraryPreferencesStore();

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
  <div class="shortcut-editor" :class="{ compact }">
    <div class="shortcut-controls-row">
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
      <div class="control-actions">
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

    <div v-if="showDebugger" class="debug-panel" :class="{ active: debugActive }">
      <div class="debug-head">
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
      <div class="debug-readout" role="status" aria-live="polite">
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
      <section v-for="group in groupedDefs" :key="group.id" class="shortcut-group-card">
        <h3>{{ group.title }}</h3>
        <ul class="shortcut-list">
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

<style scoped>
.shortcut-editor {
  display: grid;
  gap: 12px;
  min-width: 0;
}

.shortcut-controls-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
}

.control-item {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.control-lbl {
  font-weight: 700;
  color: var(--ink);
  white-space: nowrap;
}

.control-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.shortcut-search {
  width: 168px;
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  color: var(--ink);
  font-size: var(--font-body);
}

.debug-panel {
  display: grid;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-subtle);
}

.debug-panel.active {
  border-color: var(--element-hydro-primary);
  background: color-mix(in srgb, var(--element-hydro-light) 35%, var(--surface-raised));
}

.debug-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.debug-title-row {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}

.conflict-summary {
  color: var(--element-pyro-deep);
  font-weight: 700;
}

.debug-readout {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  min-height: 26px;
}

.debug-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 700;
  color: var(--ink);
}

.debug-meta {
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

.debug-match {
  color: var(--element-anemo-deep);
  font-weight: 700;
}

.debug-unmatched,
.debug-placeholder {
  color: var(--muted);
}

.shortcut-groups {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.shortcut-group-card {
  display: grid;
  gap: 8px;
  align-content: start;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  min-width: 0;
}

.shortcut-group-card h3 {
  margin: 0;
  font-size: var(--font-control);
  color: var(--element-hydro-deep);
}

.shortcut-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 4px;
}

.shortcut-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 6px;
  border-radius: 5px;
  border: 1px solid transparent;
}

.shortcut-row:hover {
  background: var(--surface-subtle);
}

.shortcut-row.recording {
  border-color: var(--element-hydro-primary);
  background: color-mix(in srgb, var(--element-hydro-light) 45%, var(--surface-raised));
}

.shortcut-row.conflicted {
  border-color: var(--element-pyro-primary);
  background: color-mix(in srgb, var(--element-pyro-light) 32%, var(--surface-raised));
}

.row-info {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.row-label {
  color: var(--ink);
  overflow-wrap: anywhere;
}

.row-conflict {
  color: var(--element-pyro-deep);
  font-weight: 700;
}

.row-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.key-bind-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 56px;
  height: 24px;
  min-height: 24px;
  padding: 0 6px;
  border: 1px solid var(--line);
  border-radius: 4px;
  background: var(--surface-subtle);
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 700;
  cursor: pointer;
}

.key-bind-btn:hover {
  border-color: var(--element-hydro-primary);
  background: var(--element-hydro-light);
}

.key-bind-btn.recording {
  border-color: var(--element-hydro-deep);
  background: var(--element-hydro-deep);
  color: var(--surface-raised);
}

.unbound-lbl {
  color: var(--muted);
  font-weight: 600;
}

.shortcut-kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 18px;
  padding: 0 5px;
  border: 1px solid color-mix(in srgb, var(--muted) 45%, var(--line));
  border-radius: 3px;
  background: var(--surface-raised);
  color: var(--ink);
  font-family: var(--font-ui);
  font-size: var(--font-badge);
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;
  box-shadow: inset 0 -1px 0 color-mix(in srgb, var(--ink) 12%, transparent);
}

.row-mini-btn {
  height: 24px;
  min-height: 24px;
  padding: 0 6px;
  border: 1px solid var(--line);
  border-radius: 4px;
  background: var(--surface-raised);
  color: var(--muted);
  font-size: var(--font-body);
  cursor: pointer;
}

.row-mini-btn:hover {
  border-color: var(--element-pyro-primary);
  color: var(--element-pyro-deep);
}

.row-mini-btn.reset:hover {
  border-color: var(--element-anemo-primary);
  color: var(--element-anemo-deep);
}

@media (max-width: 760px) {
  .shortcut-groups {
    grid-template-columns: minmax(0, 1fr);
  }

  .control-actions {
    margin-left: 0;
  }
}
</style>
