<script setup lang="ts">
import { computed, ref } from 'vue';
import { TIMELINE_SHORTCUT_DEFS } from '../../../domain/timeline/actions/timeline-shortcuts';
import { useLibraryPreferencesStore } from '../../../stores/library/library-preferences';
import ChoiceGroup from '../../ui/ChoiceGroup.vue';
import TimelineShortcutEditor from './TimelineShortcutEditor.vue';
import TimelineShortcutsDialog from './TimelineShortcutsDialog.vue';

const preferences = useLibraryPreferencesStore();
const dialogOpen = ref(false);
const inlineExpanded = ref(false);

const modifiedCount = computed(() =>
  TIMELINE_SHORTCUT_DEFS.filter(
    def => preferences.timelineShortcuts.bindings[def.id] !== def.defaultKey,
  ).length,
);
</script>

<template>
  <section id="timeline-shortcut-settings" class="shortcut-settings" aria-labelledby="timeline-shortcut-settings-title">
    <header>
      <h2 id="timeline-shortcut-settings-title">时间轴快捷键</h2>
      <div class="header-actions">
        <button
          type="button"
          class="ui-action soft"
          data-size="md"
          data-accent="hydro"
          @click="dialogOpen = true"
        >
          快捷键调试窗口
        </button>
        <button
          type="button"
          class="ui-action soft"
          data-size="md"
          @click="preferences.resetTimelineShortcuts()"
        >
          恢复默认设置
        </button>
      </div>
    </header>

    <div class="shortcut-settings-rows">
      <div class="shortcut-settings-row">
        <h3>快捷键响应</h3>
        <ChoiceGroup
          joined
          small
          label="时间轴快捷键响应开关"
          tone="anemo"
          :model-value="preferences.timelineShortcuts.enabled ? 'on' : 'off'"
          :options="[{ value: 'on', label: '开启' }, { value: 'off', label: '关闭' }]"
          @update:model-value="preferences.timelineShortcuts.enabled = $event === 'on'"
        />
      </div>

      <div class="shortcut-settings-row">
        <h3>按钮快捷键框</h3>
        <ChoiceGroup
          joined
          small
          label="按钮快捷键框显示开关"
          tone="hydro"
          :model-value="preferences.timelineShortcuts.showBadges ? 'on' : 'off'"
          :options="[{ value: 'on', label: '显示' }, { value: 'off', label: '隐藏' }]"
          @update:model-value="preferences.timelineShortcuts.showBadges = $event === 'on'"
        />
      </div>

      <div class="shortcut-settings-row">
        <h3>自定义键位</h3>
        <div class="shortcut-summary-line">
          <span>{{ modifiedCount > 0 ? `已自定义 ${modifiedCount} 项键位` : '全部使用默认键位' }}</span>
          <button
            type="button"
            class="ui-action soft"
            data-size="sm"
            :aria-expanded="inlineExpanded"
            @click="inlineExpanded = !inlineExpanded"
          >
            {{ inlineExpanded ? '收起键位表' : '展开键位表' }}
          </button>
        </div>
      </div>
    </div>

    <div v-if="inlineExpanded" class="inline-editor-wrap">
      <TimelineShortcutEditor compact />
    </div>

    <TimelineShortcutsDialog
      v-if="dialogOpen"
      :show-settings-link="false"
      @close="dialogOpen = false"
    />
  </section>
</template>

<style scoped>
.shortcut-settings {
  display: grid;
  gap: 14px;
  padding-top: 16px;
  margin-top: 16px;
  border-top: 1px solid var(--line);
}

.shortcut-settings header {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 12px;
}

.header-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.shortcut-settings h2,
.shortcut-settings h3 {
  margin: 0;
  font-size: var(--font-control);
}

.shortcut-settings-rows {
  display: grid;
  gap: 12px;
}

.shortcut-settings-row {
  display: grid;
  grid-template-columns: minmax(100px, 160px) minmax(0, 1fr);
  align-items: center;
  gap: 12px;
}

.shortcut-summary-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.inline-editor-wrap {
  padding-top: 8px;
}

@media (max-width: 500px) {
  .shortcut-settings-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
  }
}
</style>
