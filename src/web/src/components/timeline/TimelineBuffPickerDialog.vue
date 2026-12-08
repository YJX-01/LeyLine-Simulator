<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { TimelineQuickBuffOption } from '../../domain/workbench/timeline-quick-options';
import LibraryToolbar from '../LibraryToolbar.vue';
import WorkbenchDialog from '../WorkbenchDialog.vue';

export interface BuffPickerInsertOptions {
  startMs?: number;
  durationMs?: number;
}

const props = withDefaults(defineProps<{
  choices: readonly TimelineQuickBuffOption[];
  activeActorId: string;
  cursorMs?: number;
}>(), {
  cursorMs: 0,
});

const emit = defineEmits<{
  select: [choice: TimelineQuickBuffOption, options?: BuffPickerInsertOptions];
  close: [];
}>();

const query = ref('');
const filter = ref<'all' | 'owner' | 'equipment' | 'team'>('all');
const triggerFilter = ref<'all' | 'event' | 'conditional'>('all');
const startSec = ref(Number((props.cursorMs / 1000).toFixed(2)));
const customDurationSec = ref<number | ''>('');

watch(() => props.cursorMs, ms => {
  startSec.value = Number((ms / 1000).toFixed(2));
});

const filtered = computed(() => {
  const term = query.value.trim().toLowerCase();
  return props.choices.filter(item => {
    if (filter.value === 'owner' && (item.actorId !== props.activeActorId || item.originKind !== 'character')) return false;
    if (filter.value === 'equipment' && item.originKind === 'character') return false;
    if (filter.value === 'team' && item.actorId === props.activeActorId) return false;
    if (triggerFilter.value !== 'all' && item.triggerKind !== triggerFilter.value) return false;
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

const triggerTabs: { id: typeof triggerFilter.value; label: string }[] = [
  { id: 'all', label: '全部类型' },
  { id: 'event', label: '限时事件' },
  { id: 'conditional', label: '常驻条件' },
];

const scopeBadges: Record<TimelineQuickBuffOption['recipientScope'], string> = {
  owner: '自身',
  team: '全队',
  'on-field': '前台',
  target: '目标',
  specific: '指定队员',
};

function selectChoice(item: TimelineQuickBuffOption) {
  const parsedStart = Number.isFinite(startSec.value) && startSec.value >= 0
    ? Math.round(startSec.value * 1000)
    : Math.round(props.cursorMs);
  const parsedDur = customDurationSec.value !== '' && Number.isFinite(Number(customDurationSec.value)) && Number(customDurationSec.value) > 0
    ? Math.round(Number(customDurationSec.value) * 1000)
    : undefined;
  emit('select', item, {
    startMs: parsedStart,
    ...(parsedDur !== undefined ? { durationMs: parsedDur } : {}),
  });
}
</script>

<template>
  <WorkbenchDialog title="选择增益（在播放头记录触发）" center-title @close="emit('close')">
    <div class="buff-picker">
      <LibraryToolbar v-model="query" label="搜索增益" placeholder="搜索增益名称、角色、武器或套装…" search-only />

      <div class="buff-controls">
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

        <div class="buff-filters" role="group" aria-label="筛选触发类型">
          <button
            v-for="tab in triggerTabs"
            :key="tab.id"
            type="button"
            class="ui-action soft"
            data-size="sm"
            :data-accent="triggerFilter === tab.id ? 'electro' : 'hydro'"
            :aria-pressed="triggerFilter === tab.id"
            @click="triggerFilter = tab.id"
          >
            {{ tab.label }}
          </button>
        </div>
      </div>

      <div class="interval-bar" role="group" aria-label="覆盖区间设置">
        <label class="interval-field">
          <span>起始（秒）</span>
          <input
            v-model.number="startSec"
            type="number"
            min="0"
            max="3600"
            step="0.1"
            aria-label="增益起始时间（秒）"
          >
        </label>
        <label class="interval-field">
          <span>持续时长（秒）</span>
          <input
            v-model="customDurationSec"
            type="number"
            min="0.1"
            max="3600"
            step="0.5"
            placeholder="默认"
            aria-label="增益持续时长（秒）"
          >
        </label>
      </div>

      <div v-if="filtered.length" class="buff-grid">
        <button
          v-for="item in filtered"
          :key="item.key"
          type="button"
          class="buff-card"
          data-card-action="select"
          :data-element="item.element"
          @click="selectChoice(item)"
        >
          <span class="buff-head">
            <strong>{{ item.label }}</strong>
            <span class="buff-origin">{{ item.originLabel }}</span>
          </span>
          <span class="buff-tags">
            <span
              class="buff-chip"
              :class="item.triggerKind === 'conditional' ? 'chip-cond' : 'chip-event'"
              data-ui-badge="normal"
            >{{ item.triggerKind === 'conditional' ? '常驻条件' : '限时事件' }}</span>
            <span
              class="buff-chip"
              :class="item.recipientScope === 'target' ? 'chip-target' : item.recipientScope === 'team' ? 'chip-team' : 'chip-self'"
              data-ui-badge="normal"
            >{{ scopeBadges[item.recipientScope] }}</span>
            <span v-if="item.maxStacks" class="buff-chip chip-self" data-ui-badge="normal">至多 {{ item.maxStacks }} 层</span>
          </span>
          <span class="buff-meta">{{ item.summary }}</span>
        </button>
      </div>
      <p v-else class="buff-empty">当前筛选条件下暂无可记录增益。</p>
    </div>
  </WorkbenchDialog>
</template>

<style scoped>
.buff-picker {
  display: grid;
  gap: 10px;
  min-width: 0;
}

.buff-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.buff-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.interval-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-subtle);
}

.interval-field {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--font-body);
  color: var(--ink);
}

.interval-field input {
  width: 96px;
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0 8px;
}

.buff-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr));
  gap: 8px;
  max-height: 52vh;
  overflow: auto;
}

.buff-card {
  display: grid;
  gap: 5px;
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

.buff-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.buff-chip {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: var(--font-badge);
  font-weight: 700;
}

.chip-event {
  background: var(--element-anemo-light);
  color: var(--element-anemo-deep);
}

.chip-cond {
  background: var(--element-electro-light);
  color: var(--element-electro-deep);
}

.chip-team {
  background: var(--element-hydro-light);
  color: var(--element-hydro-deep);
}

.chip-target {
  background: var(--element-pyro-light);
  color: var(--element-pyro-deep);
}

.chip-self {
  background: var(--surface-subtle);
  color: var(--muted);
}

.buff-meta {
  color: var(--muted);
  font-size: var(--font-body);
  overflow-wrap: anywhere;
}

.buff-empty {
  margin: 12px 0;
  color: var(--muted);
  text-align: center;
}
</style>
