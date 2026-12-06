<script setup lang="ts">
import { computed, ref } from 'vue';
import type { TimelineQuickBuffOption } from '../../domain/workbench/timeline-quick-options';
import LibraryToolbar from '../LibraryToolbar.vue';
import WorkbenchDialog from '../WorkbenchDialog.vue';

const props = defineProps<{
  choices: readonly TimelineQuickBuffOption[];
  activeActorId: string;
}>();

const emit = defineEmits<{
  select: [choice: TimelineQuickBuffOption];
  close: [];
}>();

const query = ref('');
const filter = ref<'all' | 'owner' | 'equipment' | 'team'>('all');

const filtered = computed(() => {
  const term = query.value.trim().toLowerCase();
  return props.choices.filter(item => {
    if (filter.value === 'owner' && (item.actorId !== props.activeActorId || item.originKind !== 'character')) return false;
    if (filter.value === 'equipment' && item.originKind === 'character') return false;
    if (filter.value === 'team' && item.actorId === props.activeActorId) return false;
    if (!term) return true;
    return `${item.label} ${item.actorName} ${item.originLabel} ${item.summary}`.toLowerCase().includes(term);
  });
});

const filterTabs: { id: typeof filter.value; label: string }[] = [
  { id: 'all', label: '全部增益' },
  { id: 'owner', label: '当前角色' },
  { id: 'equipment', label: '武器与圣遗物' },
  { id: 'team', label: '队友增益' },
];
</script>

<template>
  <WorkbenchDialog title="选择增益（在播放头记录触发）" center-title @close="emit('close')">
    <div class="buff-picker">
      <LibraryToolbar v-model="query" label="搜索增益" placeholder="搜索增益名称、角色、武器或套装…" search-only />
      <div class="buff-filters" role="group" aria-label="筛选增益来源">
        <button
          v-for="tab in filterTabs"
          :key="tab.id"
          type="button"
          class="ui-action soft"
          data-size="md"
          :data-accent="filter === tab.id ? 'anemo' : 'hydro'"
          :aria-pressed="filter === tab.id"
          @click="filter = tab.id"
        >
          {{ tab.label }}
        </button>
      </div>
      <div v-if="filtered.length" class="buff-grid">
        <button
          v-for="item in filtered"
          :key="item.key"
          type="button"
          class="buff-card"
          data-card-action="select"
          :data-element="item.element"
          @click="emit('select', item)"
        >
          <span class="buff-head">
            <strong>{{ item.label }}</strong>
            <span class="buff-origin">{{ item.originLabel }}</span>
          </span>
          <span class="buff-meta">{{ item.summary }}</span>
        </button>
      </div>
      <p v-else class="buff-empty">当前筛选条件下暂无可记录的限时或事件增益。</p>
    </div>
  </WorkbenchDialog>
</template>

<style scoped>
.buff-picker {
  display: grid;
  gap: 12px;
  min-width: 0;
}

.buff-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.buff-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 8px;
  max-height: 55vh;
  overflow: auto;
}

.buff-card {
  display: grid;
  gap: 4px;
  padding: 10px 12px;
  background: var(--surface-raised);
  text-align: left;
  cursor: pointer;
}

.buff-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--font-body);
  color: var(--ink);
}

.buff-origin {
  color: var(--el-deep, var(--element-hydro-deep));
  font-weight: 700;
  white-space: nowrap;
}

.buff-meta {
  color: var(--muted);
  font-size: var(--font-body);
}

.buff-empty {
  margin: 12px 0;
  color: var(--muted);
  text-align: center;
}
</style>
