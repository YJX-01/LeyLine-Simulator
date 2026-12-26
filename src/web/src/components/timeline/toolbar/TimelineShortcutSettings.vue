<script setup lang="ts">
import { computed, ref } from 'vue';
import { TIMELINE_SHORTCUT_DEFS } from '../../../entities/project/timeline/timeline-shortcuts';
import { useTimelinePreferencesStore } from '../../../entities/project/stores/timeline-preferences';
import ChoiceGroup from '../../../shared/ui/ChoiceGroup.vue';
import TimelineShortcutEditor from '../../../entities/project/ui/TimelineShortcutEditor.vue';
import TimelineShortcutsDialog from './TimelineShortcutsDialog.vue';
import '../../../shared/styles/domain-settings.css';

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
  <section id="timeline-shortcut-settings" class="ui-section-stack tl-shortcut-settings shortcut-settings" aria-labelledby="timeline-shortcut-settings-title">
    <header class="ui-panel-head">
      <h2 id="timeline-shortcut-settings-title">时间轴快捷键</h2>
      <div class="ui-control-row header-actions">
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
        <div class="ui-control-row shortcut-summary-line">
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
