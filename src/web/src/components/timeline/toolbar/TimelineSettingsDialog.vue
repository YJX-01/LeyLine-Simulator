<script setup lang="ts">
import { ref, watch } from 'vue';
import {
  DEFAULT_PRACTICAL_DELAYS_MS,
  HUMAN_FAST_DELAYS_MS,
  OPTIMAL_ACTION_DELAYS_MS,
  type ActionDelayKey,
  type ProjectTimingSettings,
  type TimingMode,
} from '@leyline/schema';
import ChoiceGroup from '../../ui/ChoiceGroup.vue';
import WorkbenchDialog from '../../ui/WorkbenchDialog.vue';
import TimelineShortcutEditor from './TimelineShortcutEditor.vue';

export type TimelineSettingsTab = 'delay' | 'shortcuts';

const props = withDefaults(defineProps<{
  initialTab?: TimelineSettingsTab;
  projectTiming: ProjectTimingSettings;
  localDefaultTiming: ProjectTimingSettings;
  hasProjectTiming: boolean;
}>(), {
  initialTab: 'delay',
});

const emit = defineEmits<{
  'save-project': [timing: ProjectTimingSettings];
  'save-default': [timing: ProjectTimingSettings];
  'reset-default': [];
  'open-app-settings': [];
  close: [];
}>();

const activeTab = ref<TimelineSettingsTab>(props.initialTab);
watch(() => props.initialTab, next => { activeTab.value = next; });

function cloneTiming(source: ProjectTimingSettings): ProjectTimingSettings {
  return {
    mode: source.mode,
    delaysMs: { ...source.delaysMs },
    enableHitlag: false,
    inputBufferExemptions: source.inputBufferExemptions !== false,
    ...(source.autoExpand !== undefined ? { autoExpand: source.autoExpand } : {}),
  };
}

const draft = ref<ProjectTimingSettings>(cloneTiming(props.projectTiming));

watch(() => props.projectTiming, next => {
  draft.value = cloneTiming(next);
}, { deep: true });

const delayFields: { key: ActionDelayKey; label: string }[] = [
  { key: 'swap', label: '切人延迟' },
  { key: 'skill', label: '战技延迟' },
  { key: 'burst', label: '爆发延迟' },
  { key: 'attack', label: '普攻延迟' },
  { key: 'charge', label: '重击延迟' },
  { key: 'aim', label: '瞄准延迟' },
  { key: 'dash', label: '闪避延迟' },
  { key: 'jump', label: '跳跃延迟' },
];

function applyPreset(preset: 'optimal' | 'standard' | 'fast') {
  if (preset === 'optimal') {
    draft.value.mode = 'optimal';
    draft.value.delaysMs = { ...OPTIMAL_ACTION_DELAYS_MS };
  } else if (preset === 'fast') {
    draft.value.mode = 'practical';
    draft.value.delaysMs = { ...HUMAN_FAST_DELAYS_MS };
  } else {
    draft.value.mode = 'practical';
    draft.value.delaysMs = { ...DEFAULT_PRACTICAL_DELAYS_MS };
  }
}

function loadLocalDefault() {
  draft.value = cloneTiming(props.localDefaultTiming);
}

function updateDelay(key: ActionDelayKey, event: Event) {
  const raw = Number((event.target as HTMLInputElement).value);
  if (!Number.isFinite(raw)) return;
  draft.value.delaysMs[key] = Math.max(0, Math.min(3600000, Math.round(raw)));
}

function handleResetDefault() {
  applyPreset('standard');
  draft.value.inputBufferExemptions = true;
  emit('reset-default');
}

function handleSaveProject() {
  emit('save-project', cloneTiming(draft.value));
  emit('close');
}

function handleSaveDefault() {
  const next = cloneTiming(draft.value);
  emit('save-project', next);
  emit('save-default', next);
  emit('close');
}
</script>

<template>
  <WorkbenchDialog title="时间轴设置" :size="activeTab === 'shortcuts' ? undefined : 'filter'" sticky-footer @close="emit('close')">
    <div class="settings-shell">
      <ChoiceGroup
        joined
        small
        class="settings-tab-group"
        label="时间轴设置分类"
        tone="anemo"
        :model-value="activeTab"
        :options="[{ value: 'delay', label: '操作延迟' }, { value: 'shortcuts', label: '快捷键' }]"
        @update:model-value="activeTab = $event as TimelineSettingsTab"
      />

      <div v-if="activeTab === 'delay'" class="timing-body">
        <div class="timing-row">
          <span class="timing-label">延迟模式</span>
          <ChoiceGroup
            joined
            small
            label="操作延迟模式"
            tone="anemo"
            :model-value="draft.mode"
            :options="[{ value: 'optimal', label: '理论帧' }, { value: 'practical', label: '实战延迟' }]"
            @update:model-value="draft.mode = $event as TimingMode"
          />
        </div>

        <div class="timing-row">
          <span class="timing-label">预设模板</span>
          <div class="preset-strip">
            <button type="button" class="ui-action soft" data-size="md" @click="applyPreset('optimal')">理论 0ms</button>
            <button type="button" class="ui-action soft" data-size="md" data-accent="hydro" @click="applyPreset('standard')">常规实战</button>
            <button type="button" class="ui-action soft" data-size="md" data-accent="anemo" @click="applyPreset('fast')">紧凑手操</button>
            <button type="button" class="ui-action soft" data-size="md" @click="loadLocalDefault">本地默认</button>
          </div>
        </div>

        <div class="delay-grid" :class="{ muted: draft.mode === 'optimal' }">
          <label v-for="field in delayFields" :key="field.key" class="delay-field">
            <span>{{ field.label }} (ms)</span>
            <input
              type="number"
              min="0"
              max="5000"
              step="1"
              :disabled="draft.mode === 'optimal'"
              :value="draft.mode === 'optimal' ? 0 : draft.delaysMs[field.key]"
              @change="updateDelay(field.key, $event)"
            >
          </label>
        </div>

        <div class="option-checks">
          <label class="check-item" title="普攻连段（N→N 与 N→C）不额外叠加动作延迟">
            <input v-model="draft.inputBufferExemptions" type="checkbox">
            <span>启用普攻连段缓冲豁免</span>
          </label>
        </div>
      </div>

      <div v-else>
        <TimelineShortcutEditor />
      </div>
    </div>

    <template #footer>
      <div v-if="activeTab === 'delay'" class="settings-foot">
        <span class="foot-note">{{ hasProjectTiming ? '当前轴已保存独立延迟' : '当前轴沿用默认延迟' }}</span>
        <div class="foot-actions">
          <button type="button" class="ui-action soft" data-size="md" @click="handleResetDefault">重置默认</button>
          <button type="button" class="ui-action soft" data-size="md" data-accent="hydro" @click="handleSaveDefault">设为默认并应用</button>
          <button type="button" class="ui-action" data-size="md" data-accent="anemo" @click="handleSaveProject">保存到当前轴</button>
        </div>
      </div>
      <div v-else class="settings-foot shortcuts-foot">
        <button
          type="button"
          class="ui-action soft"
          data-size="md"
          data-accent="hydro"
          @click="emit('open-app-settings')"
        >
          前往设置页
        </button>
        <button
          type="button"
          class="ui-action"
          data-size="md"
          data-accent="anemo"
          @click="emit('close')"
        >
          完成
        </button>
      </div>
    </template>
  </WorkbenchDialog>
</template>

<style scoped>
.settings-shell {
  display: grid;
  gap: 14px;
  min-width: 0;
}

.settings-tab-group {
  justify-self: start;
}

.timing-body {
  display: grid;
  gap: 14px;
  min-width: 0;
}

.timing-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.timing-label {
  font-size: var(--font-body);
  font-weight: 700;
  color: var(--ink);
}

.preset-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.preset-strip .ui-action,
.foot-actions .ui-action {
  font-size: var(--font-body);
}

.delay-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(112px, 1fr));
  gap: 10px;
}

.delay-grid.muted {
  opacity: 0.65;
}

.delay-field {
  display: grid;
  gap: 4px;
  font-size: var(--font-body);
  color: var(--muted);
}

.delay-field input {
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.option-checks {
  display: grid;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--line);
}

.check-item {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--font-body);
  color: var(--ink);
  cursor: pointer;
}

.settings-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.shortcuts-foot {
  justify-content: flex-end;
}

.foot-note {
  font-size: var(--font-body);
  color: var(--muted);
}

.foot-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-inline-start: auto;
}
</style>
