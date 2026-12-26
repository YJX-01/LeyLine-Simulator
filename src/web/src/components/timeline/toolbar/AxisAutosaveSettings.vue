<script setup lang="ts">
import { computed } from 'vue';
import ChoiceGroup from '../../../shared/ui/ChoiceGroup.vue';
import NumberStepper from '../../../shared/ui/NumberStepper.vue';
import {
  maxAxisAutosaveSeconds,
  minAxisAutosaveSeconds,
  useTimelinePreferencesStore,
} from '../../../entities/project/stores/timeline-preferences';
import '../../../shared/styles/domain-settings.css';

const preferences = useTimelinePreferencesStore();
const minMinutes = Math.round(minAxisAutosaveSeconds / 60);
const maxMinutes = Math.round(maxAxisAutosaveSeconds / 60);

const intervalMinutes = computed({
  get: () => Math.max(minMinutes, Math.min(maxMinutes, Math.round(preferences.axisAutosave.intervalSeconds / 60))),
  set: (minutes: number) => {
    const safe = Math.max(minMinutes, Math.min(maxMinutes, Math.round(minutes)));
    preferences.axisAutosave.intervalSeconds = safe * 60;
  },
});
</script>

<template>
  <section class="ui-section-stack tl-autosave-settings autosave-settings" aria-labelledby="axis-autosave-settings-title">
    <header class="ui-panel-head">
      <h2 id="axis-autosave-settings-title">时间轴自动保存</h2>
      <button type="button" class="ui-action soft" data-size="md" @click="preferences.resetAxisAutosave()">
        恢复默认设置
      </button>
    </header>
    <div class="autosave-rows">
      <div class="autosave-row">
        <h3>自动保存开关</h3>
        <ChoiceGroup
          joined
          small
          label="时间轴自动保存开关"
          tone="anemo"
          :model-value="preferences.axisAutosave.enabled ? 'on' : 'off'"
          :options="[{ value: 'on', label: '开启' }, { value: 'off', label: '关闭' }]"
          @update:model-value="preferences.axisAutosave.enabled = $event === 'on'"
        />
      </div>
      <div class="autosave-row">
        <h3>自动保存间隔</h3>
        <div class="ui-control-row autosave-field">
          <NumberStepper
            input-id="axis-autosave-interval"
            :model-value="intervalMinutes"
            :minimum="minMinutes"
            :maximum="maxMinutes"
            :disabled="!preferences.axisAutosave.enabled"
            label="时间轴自动保存间隔分钟数"
            @update:model-value="intervalMinutes = $event"
          />
          <span>分钟（{{ minMinutes }} ~ {{ maxMinutes }} 分钟）</span>
        </div>
      </div>
    </div>
  </section>
</template>
