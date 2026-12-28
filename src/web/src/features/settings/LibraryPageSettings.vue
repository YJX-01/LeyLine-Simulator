<script setup lang="ts">
import UiNumberStepper from '../../shared/ui/UiNumberStepper.vue';
import UiButton from '../../shared/ui/UiButton.vue';
import {
  maximumLibraryPageRows,
  useLibraryPreferencesStore,
  type LibraryPageRows,
} from '../../entities/account/stores/library-preferences';

const preferences = useLibraryPreferencesStore();
const groups: { title: string; fields: { key: keyof LibraryPageRows; label: string }[] }[] = [
  { title: '角色', fields: [{ key: 'characters', label: '每页' }] },
  {
    title: '角色配置',
    fields: [
      { key: 'configurationRelaxed', label: '疏松' },
      { key: 'configurationCompact', label: '紧凑' },
    ],
  },
  {
    title: '圣遗物',
    fields: [
      { key: 'artifactRelaxed', label: '疏松' },
      { key: 'artifactCompact', label: '紧凑' },
    ],
  },
  { title: '圣遗物组合', fields: [{ key: 'combinations', label: '每页' }] },
  { title: '队伍', fields: [{ key: 'teams', label: '每页' }] },
];
</script>

<template>
  <section class="ui-stack" data-gap="xl" aria-labelledby="library-page-settings-title">
    <header class="ui-panel-head">
      <h2 id="library-page-settings-title">库列表每页行数</h2>
      <UiButton variant="soft" size="md" @click="preferences.resetRows()">恢复默认行数</UiButton>
    </header>
    <div class="ui-stack" data-gap="lg">
      <div v-for="group in groups" :key="group.title" class="settings-form-row">
        <h3>{{ group.title }}</h3>
        <div class="ui-cluster" data-gap="xl">
          <div v-for="field in group.fields" :key="field.key" class="ui-cluster settings-stepper-field" data-gap="md">
            <label :for="`library-rows-${field.key}`">{{ field.label }}</label>
            <UiNumberStepper
              :input-id="`library-rows-${field.key}`"
              :model-value="preferences.rows[field.key]"
              :maximum="maximumLibraryPageRows"
              :label="`${group.title}${field.label === '每页' ? '' : field.label}每页行数`"
              @update:model-value="preferences.rows[field.key] = $event"
            />
            <span>行</span>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
