<script setup lang="ts">
import { computed } from 'vue';
import ChoiceGroup from '../../ui/ChoiceGroup.vue';
import NumberStepper from '../../ui/NumberStepper.vue';
import {
  maxAxisAutosaveSeconds,
  minAxisAutosaveSeconds,
  useLibraryPreferencesStore,
} from '../../../stores/library/library-preferences';

const preferences = useLibraryPreferencesStore();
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
  <section class="autosave-settings" aria-labelledby="axis-autosave-settings-title">
    <header>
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
        <div class="autosave-field">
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

<style scoped>
.autosave-settings {
  display: grid;
  gap: 14px;
  padding-top: 16px;
  margin-top: 16px;
  border-top: 1px solid var(--line);
}

.autosave-settings header {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 12px;
}

.autosave-settings h2,
.autosave-settings h3 {
  margin: 0;
  font-size: var(--font-control);
}

.autosave-rows {
  display: grid;
  gap: 12px;
}

.autosave-row {
  display: grid;
  grid-template-columns: minmax(100px, 160px) minmax(0, 1fr);
  align-items: center;
  gap: 12px;
}

.autosave-field {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: var(--font-control);
}

.autosave-field :deep(.number-stepper) {
  width: 128px;
}

@media (max-width: 500px) {
  .autosave-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
  }
}
</style>
