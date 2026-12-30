<script setup lang="ts">
import { computed, ref } from 'vue';
import { TIMELINE_SHORTCUT_DEFS } from '../../entities/project/timeline';
import { useTimelinePreferencesStore } from '../../entities/project/stores/timeline-preferences';
import ChoiceGroup from '../../shared/workbench/ChoiceGroup.vue';
import UiButton from '../../shared/ui/UiButton.vue';
import TimelineShortcutEditor from '../../entities/project/ui/TimelineShortcutEditor.vue';
import TimelineShortcutsDialog from '../../entities/project/ui/TimelineShortcutsDialog.vue';

const preferences = useTimelinePreferencesStore();
const dialogOpen = ref(false);
const inlineExpanded = ref(false);

const modifiedCount = computed(() =>
  TIMELINE_SHORTCUT_DEFS.filter(
    def => preferences.timelineShortcuts.bindings[def.id] !== def.defaultKey,
  ).length,
);
</script>

<template>
  <section id="timeline-shortcut-settings" class="ui-section-stack" aria-labelledby="timeline-shortcut-settings-title">
    <header class="ui-panel-head">
      <h2 id="timeline-shortcut-settings-title">时间轴快捷键</h2>
      <div class="ui-cluster" data-gap="md">
        <UiButton variant="soft" tone="info" size="md" @click="dialogOpen = true">
          快捷键调试窗口
        </UiButton>
        <UiButton variant="soft" size="md" @click="preferences.resetTimelineShortcuts()">
          恢复默认设置
        </UiButton>
      </div>
    </header>

    <div class="ui-stack" data-gap="lg">
      <div class="settings-form-row">
        <h3>快捷键响应</h3>
        <ChoiceGroup
          joined
          small
          label="时间轴快捷键响应开关"
          tone="primary"
          :model-value="preferences.timelineShortcuts.enabled ? 'on' : 'off'"
          :options="[{ value: 'on', label: '开启' }, { value: 'off', label: '关闭' }]"
          @update:model-value="preferences.timelineShortcuts.enabled = $event === 'on'"
        />
      </div>

      <div class="settings-form-row">
        <h3>按钮快捷键框</h3>
        <ChoiceGroup
          joined
          small
          label="按钮快捷键框显示开关"
          tone="info"
          :model-value="preferences.timelineShortcuts.showBadges ? 'on' : 'off'"
          :options="[{ value: 'on', label: '显示' }, { value: 'off', label: '隐藏' }]"
          @update:model-value="preferences.timelineShortcuts.showBadges = $event === 'on'"
        />
      </div>

      <div class="settings-form-row">
        <h3>自定义键位</h3>
        <div class="ui-cluster" data-gap="md">
          <span>{{ modifiedCount > 0 ? `已自定义 ${modifiedCount} 项键位` : '全部使用默认键位' }}</span>
          <UiButton
            variant="soft"
            size="sm"
            :aria-expanded="inlineExpanded"
            @click="inlineExpanded = !inlineExpanded"
          >
            {{ inlineExpanded ? '收起键位表' : '展开键位表' }}
          </UiButton>
        </div>
      </div>
    </div>

    <TimelineShortcutEditor v-if="inlineExpanded" />

    <TimelineShortcutsDialog
      v-if="dialogOpen"
      title="快捷键调试与设置"
      :show-settings-link="false"
      @close="dialogOpen = false"
    />
  </section>
</template>
