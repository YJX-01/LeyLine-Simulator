<script setup lang="ts">
import { computed } from 'vue';
import ChoiceGroup from '../../shared/workbench/ChoiceGroup.vue';
import UiNumberStepper from '../../shared/ui/UiNumberStepper.vue';
import UiButton from '../../shared/ui/UiButton.vue';
import {
  maxTimelineAutosaveSeconds,
  minTimelineAutosaveSeconds,
  useTimelinePreferencesStore,
} from '../../entities/project/stores/timeline-preferences';

const preferences = useTimelinePreferencesStore();
const minMinutes = Math.round(minTimelineAutosaveSeconds / 60);
const maxMinutes = Math.round(maxTimelineAutosaveSeconds / 60);

const intervalMinutes = computed({
  get: () => Math.max(minMinutes, Math.min(maxMinutes, Math.round(preferences.timelineAutosave.intervalSeconds / 60))),
  set: (minutes: number) => {
    const safe = Math.max(minMinutes, Math.min(maxMinutes, Math.round(minutes)));
    preferences.timelineAutosave.intervalSeconds = safe * 60;
  },
});
</script>

<template>
  <section class="ui-section-stack" aria-labelledby="timeline-autosave-settings-title">
    <header class="ui-panel-head">
      <h2 id="timeline-autosave-settings-title">时间轴自动保存</h2>
      <UiButton variant="soft" size="md" @click="preferences.resetTimelineAutosave()">
        恢复默认设置
      </UiButton>
    </header>
    <div class="ui-stack" data-gap="lg">
      <div class="settings-form-row">
        <h3>自动保存开关</h3>
        <ChoiceGroup
          joined
          small
          label="时间轴自动保存开关"
          tone="primary"
          :model-value="preferences.timelineAutosave.enabled ? 'on' : 'off'"
          :options="[{ value: 'on', label: '开启' }, { value: 'off', label: '关闭' }]"
          @update:model-value="preferences.timelineAutosave.enabled = $event === 'on'"
        />
      </div>
      <div class="settings-form-row">
        <h3>自动保存间隔</h3>
        <div class="ui-cluster settings-stepper-field" data-gap="md">
          <UiNumberStepper
            input-id="timeline-autosave-interval"
            :model-value="intervalMinutes"
            :minimum="minMinutes"
            :maximum="maxMinutes"
            :disabled="!preferences.timelineAutosave.enabled"
            label="时间轴自动保存间隔分钟数"
            @update:model-value="intervalMinutes = $event"
          />
          <span>分钟（{{ minMinutes }} ~ {{ maxMinutes }} 分钟）</span>
        </div>
      </div>
    </div>
  </section>
</template>
