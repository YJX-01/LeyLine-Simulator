<script setup lang="ts">
import type { AccountSlot } from '../model/account';
import OverlayDialog from '../../../shared/overlays/OverlayDialog.vue';
import ChoiceGroup from '../../../shared/workbench/ChoiceGroup.vue';
import MultiSelectPicker from '../../../shared/workbench/MultiSelectPicker.vue';
import StatFilterChoices from './StatFilterChoices.vue';
import FilterActions from '../../../shared/workbench/FilterActions.vue';
import SortPanel from '../../../shared/workbench/SortPanel.vue';
import FavoriteFilter from '../library/FavoriteFilter.vue';
import ArtifactSetFilter from './ArtifactSetFilter.vue';
import UiButton from '../../../shared/ui/UiButton.vue';

interface StatChoice {
  stat: string;
  label: string;
}

interface OwnerOption {
  id: string;
  name: string;
  icon?: string;
}

const props = defineProps<{
  filterOpen: boolean;
  sortOpen: boolean;
  slot?: AccountSlot;
  sets: { id: string; name: string; rarity: number }[];
  mainOptions: StatChoice[];
  subOptions: StatChoice[];
  ownerOptions: OwnerOption[];
  setFilter: string[];
  statFilter: string[];
  subFilter: string[];
  subMatch: string;
  levelFilter: string[];
  favoriteFilter: string[];
  ownerFilter: string[];
  sort: string;
  sortDirection: 'asc' | 'desc';
}>();

const emit = defineEmits<{
  'update:filterOpen': [open: boolean];
  'update:sortOpen': [open: boolean];
  'update:setFilter': [value: string[]];
  'update:statFilter': [value: string[]];
  'update:subFilter': [value: string[]];
  'update:subMatch': [value: string];
  'update:levelFilter': [value: string[]];
  'update:favoriteFilter': [value: string[]];
  'update:ownerFilter': [value: string[]];
  'update:sort': [value: string];
  'update:sortDirection': [value: 'asc' | 'desc'];
  resetFilters: [];
}>();

const levelOptions = Array.from({ length: 21 }, (_, index) => ({ id: String(index), name: `+${index}` }));

function toggleLevel(value: string) {
  const next = props.levelFilter.includes(value)
    ? props.levelFilter.filter(item => item !== value)
    : [...props.levelFilter, value];
  emit('update:levelFilter', next);
}

const sortOptions = [
  { value: 'release', label: '实装版本' },
  { value: 'favorite', label: '收藏等级' },
  { value: 'level', label: '等级' },
  { value: 'default', label: '导入顺序' },
];

function setSortKey(key: string) {
  if (props.sort === key) return;
  emit('update:sort', key);
  emit('update:sortDirection', key === 'default' ? 'asc' : 'desc');
}

function resetSort() {
  emit('update:sort', 'release');
  emit('update:sortDirection', 'desc');
}
</script>

<template>
  <OverlayDialog v-if="filterOpen" title="筛选圣遗物" size="filter" @close="emit('update:filterOpen', false)">
    <div class="filter-panel artifact-filter-panel">
      <section>
        <h3>套装</h3>
        <ArtifactSetFilter
          :model-value="setFilter"
          label="筛选套装"
          :options="sets"
          @update:model-value="emit('update:setFilter', $event)"
        />
      </section>
      <section>
        <h3>主词条</h3>
        <StatFilterChoices
          :model-value="statFilter"
          label="筛选主词条"
          :options="mainOptions"
          @update:model-value="emit('update:statFilter', $event)"
        />
      </section>
      <section>
        <div class="filter-heading">
          <h3>副词条</h3>
          <ChoiceGroup
            :model-value="subMatch"
            small
            joined
            :options="[{ value: 'any', label: '任一' }, { value: 'all', label: '全部' }]"
            label="副词条匹配方式"
            @update:model-value="emit('update:subMatch', String($event))"
          />
        </div>
        <StatFilterChoices
          :model-value="subFilter"
          label="筛选副词条"
          :options="subOptions"
          @update:model-value="emit('update:subFilter', $event)"
        />
      </section>
      <section>
        <h3>强化等级</h3>
        <div class="artifact-level-filter">
          <UiButton tone="primary" variant="outline" :pressed="!levelFilter.length" @click="emit('update:levelFilter', [])">全部</UiButton>
          <div class="artifact-level-presets" role="group" aria-label="常用强化等级">
            <UiButton
              v-for="level in ['16', '20']"
              :key="level"
              tone="primary"
              variant="outline"
              :pressed="levelFilter.includes(level)"
              @click="toggleLevel(level)"
            >
              +{{ level }}
            </UiButton>
          </div>
          <MultiSelectPicker
            class="all-levels"
            :model-value="levelFilter"
            label="筛选强化等级"
            placeholder="更多等级"
            :options="levelOptions"
            @update:model-value="emit('update:levelFilter', $event)"
          />
        </div>
      </section>
      <section>
        <h3>收藏</h3>
        <FavoriteFilter
          :model-value="favoriteFilter"
          label="圣遗物收藏等级"
          @update:model-value="emit('update:favoriteFilter', $event)"
        />
      </section>
      <section>
        <h3>装备占用</h3>
        <MultiSelectPicker
          :model-value="ownerFilter"
          label="指定角色或装备占用"
          :options="ownerOptions"
          image-kind="characters"
          searchable
          @update:model-value="emit('update:ownerFilter', $event)"
        />
      </section>
    </div>
    <template #footer>
      <FilterActions flush @reset="emit('resetFilters')" @confirm="emit('update:filterOpen', false)" />
    </template>
  </OverlayDialog>

  <OverlayDialog v-if="sortOpen" title="圣遗物排序" size="filter" @close="emit('update:sortOpen', false)">
    <SortPanel
      :model-value="sort"
      :direction="sortDirection"
      :options="sortOptions"
      @update:model-value="setSortKey"
      @update:direction="emit('update:sortDirection', $event)"
      @reset="resetSort"
      @confirm="emit('update:sortOpen', false)"
    />
  </OverlayDialog>
</template>
