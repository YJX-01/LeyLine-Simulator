<script setup lang="ts">
import { ref, useId, watch } from 'vue';
import {
  DEFAULT_PRACTICAL_DELAYS_MS,
  HUMAN_FAST_DELAYS_MS,
  OPTIMAL_ACTION_DELAYS_MS,
  type ActionDelayKey,
  type ProjectTimingSettings,
  type TimingMode,
} from '@leyline/schema';
import ChoiceGroup from '../../../shared/workbench/ChoiceGroup.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import UiField from '../../../shared/ui/UiField.vue';
import OverlayDialog from '../../../shared/overlays/OverlayDialog.vue';
import TimelineShortcutEditor from '../../../entities/project/ui/TimelineShortcutEditor.vue';

const props = withDefaults(defineProps<{
  initialTab?: 'delay' | 'shortcuts';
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

const delayIdPrefix = useId();
const activeTab = ref<'delay' | 'shortcuts'>(props.initialTab);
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
  <OverlayDialog title="时间轴设置" :size="activeTab === 'shortcuts' ? undefined : 'filter'" sticky-footer @close="emit('close')">
    <div class="tl-settings-dialog ui-stack">
      <ChoiceGroup
        joined
        small
        class="settings-tab-group"
        label="时间轴设置分类"
        tone="primary"
        :model-value="activeTab"
        :options="[{ value: 'delay', label: '操作延迟' }, { value: 'shortcuts', label: '快捷键' }]"
        @update:model-value="activeTab = $event as 'delay' | 'shortcuts'"
      />

      <div v-if="activeTab === 'delay'" class="timing-body ui-stack">
        <div class="ui-split">
          <span class="timing-label">延迟模式</span>
          <ChoiceGroup
            joined
            small
            label="操作延迟模式"
            tone="primary"
            :model-value="draft.mode"
            :options="[{ value: 'optimal', label: '理论帧' }, { value: 'practical', label: '实战延迟' }]"
            @update:model-value="draft.mode = $event as TimingMode"
          />
        </div>

        <div class="ui-split">
          <span class="timing-label">预设模板</span>
          <div class="ui-cluster preset-strip" data-gap="sm">
            <UiButton variant="soft" size="md" @click="applyPreset('optimal')">理论 0ms</UiButton>
            <UiButton variant="soft" size="md" tone="info" @click="applyPreset('standard')">常规实战</UiButton>
            <UiButton variant="soft" size="md" tone="primary" @click="applyPreset('fast')">紧凑手操</UiButton>
            <UiButton variant="soft" size="md" @click="loadLocalDefault">本地默认</UiButton>
          </div>
        </div>

        <div class="delay-grid" :class="{ muted: draft.mode === 'optimal' }">
          <UiField
            v-for="field in delayFields"
            :key="field.key"
            :label="`${field.label} (ms)`"
            :for-id="`${delayIdPrefix}-${field.key}`"
            class="delay-field"
          >
            <input
              :id="`${delayIdPrefix}-${field.key}`"
              type="number"
              min="0"
              max="5000"
              step="1"
              :disabled="draft.mode === 'optimal'"
              :value="draft.mode === 'optimal' ? 0 : draft.delaysMs[field.key]"
              @change="updateDelay(field.key, $event)"
            >
          </UiField>
        </div>

        <div class="ui-stack option-checks" data-gap="sm">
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
      <div v-if="activeTab === 'delay'" class="ui-split tl-settings-dialog-foot">
        <span class="foot-note">{{ hasProjectTiming ? '当前轴已保存独立延迟' : '当前轴沿用默认延迟' }}</span>
        <div class="ui-cluster foot-actions">
          <UiButton variant="soft" size="md" @click="handleResetDefault">重置默认</UiButton>
          <UiButton variant="soft" size="md" tone="info" @click="handleSaveDefault">设为默认并应用</UiButton>
          <UiButton size="md" tone="primary" @click="handleSaveProject">保存到当前轴</UiButton>
        </div>
      </div>
      <div v-else class="ui-cluster tl-settings-dialog-foot" data-justify="end">
        <UiButton
          variant="soft"
          size="md"
          tone="info"
          @click="emit('open-app-settings')"
        >
          前往设置页
        </UiButton>
        <UiButton
          size="md"
          tone="primary"
          @click="emit('close')"
        >
          完成
        </UiButton>
      </div>
    </template>
  </OverlayDialog>
</template>
