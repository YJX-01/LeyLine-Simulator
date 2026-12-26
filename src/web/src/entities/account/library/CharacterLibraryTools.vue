<script setup lang="ts">
import { computed, ref } from 'vue';
import '../../../shared/styles/domain-library.css';
import { elementPalette } from '../../../shared/styles/palette';
import LibraryToolbar from '../../../shared/ui/LibraryToolbar.vue';
import LibraryShortcuts from './LibraryShortcuts.vue';
import WorkbenchDialog from '../../../shared/ui/WorkbenchDialog.vue';
import SortPanel from '../../../shared/ui/SortPanel.vue';
import FilterActions from '../../../shared/ui/FilterActions.vue';
import GameIcon from '../../../shared/ui/GameIcon.vue';
import RarityFilter from '../../../shared/ui/RarityFilter.vue';
import FavoriteFilter from './FavoriteFilter.vue';

const props = defineProps<{
  query: string;
  elements: string[];
  weapons: string[];
  rarities: string[];
  favorites?: string[];
  sort: string;
  direction: 'asc' | 'desc';
  label: string;
  sortOptions: { value: string; label: string }[];
}>();
const emit = defineEmits<{
  'update:query': [value: string];
  'update:elements': [value: string[]];
  'update:weapons': [value: string[]];
  'update:rarities': [value: string[]];
  'update:favorites': [value: string[]];
  'update:sort': [value: string];
  'update:direction': [value: 'asc' | 'desc'];
}>();

const filterOpen = ref(false);
const sortOpen = ref(false);
type Group = 'elements' | 'weapons' | 'rarities' | 'favorites';

function set(id: Group, value: string[]) {
  if (id === 'elements') emit('update:elements', value);
  else if (id === 'weapons') emit('update:weapons', value);
  else if (id === 'rarities') emit('update:rarities', value);
  else emit('update:favorites', value);
}

function clear() {
  set('elements', []);
  set('weapons', []);
  set('rarities', []);
  if (props.favorites) set('favorites', []);
}

const count = computed(() =>
  props.elements.length + props.weapons.length + props.rarities.length + (props.favorites?.length ?? 0),
);

const elementShortcutOptions = elementPalette.map(item => ({
  value: item.id,
  label: item.name,
  light: item.light,
  deep: item.deep,
}));

const groups = computed<{
  id: Group;
  title: string;
  selected: string[];
  options: { id: string; name: string; icon?: string }[];
}[]>(() => [
  { id: 'elements', title: '元素', selected: props.elements, options: elementPalette.map(item => ({ id: item.id, name: item.name })) },
  ...(props.favorites
    ? [{
      id: 'favorites' as const,
      title: '收藏',
      selected: props.favorites,
      options: [
        { id: '0', name: '未收藏' },
        { id: '1', name: '1级收藏' },
        { id: '2', name: '2级收藏' },
        { id: '3', name: '3级收藏' },
      ],
    }]
    : []),
  { id: 'rarities', title: '星级', selected: props.rarities, options: [{ id: '5', name: '五星' }, { id: '4', name: '四星' }] },
  {
    id: 'weapons',
    title: '武器类型',
    selected: props.weapons,
    options: [
      { id: 'WEAPON_SWORD_ONE_HAND', name: '单手剑', icon: 'dullblade' },
      { id: 'WEAPON_CLAYMORE', name: '双手剑', icon: 'wastergreatsword' },
      { id: 'WEAPON_POLE', name: '长柄武器', icon: 'beginnersprotector' },
      { id: 'WEAPON_BOW', name: '弓', icon: 'huntersbow' },
      { id: 'WEAPON_CATALYST', name: '法器', icon: 'apprenticesnotes' },
    ],
  },
]);

function toggleGroupOption(group: { id: Group; selected: string[] }, id: string) {
  const next = group.selected.includes(id)
    ? group.selected.filter(value => value !== id)
    : [...group.selected, id];
  set(group.id, next);
}

function sortKey(value: string) {
  emit('update:sort', value);
  emit('update:direction', value === 'name' ? 'asc' : 'desc');
}

function resetSort() {
  emit('update:sort', 'release');
  emit('update:direction', 'desc');
}
</script>

<template>
  <div class="character-library-tools">
    <LibraryToolbar
      :model-value="query"
      :label="label"
      placeholder="查找角色…"
      :filter-count="count"
      :sorted="sort !== 'release' || direction !== 'desc'"
      @update:model-value="emit('update:query', $event)"
      @filter="filterOpen = true"
      @sort="sortOpen = true"
      @reset="clear(); resetSort()"
    >
      <template v-if="$slots.actions" #actions>
        <slot name="actions" />
      </template>
    </LibraryToolbar>
    <div class="character-shortcut-row">
      <LibraryShortcuts
        :model-value="elements"
        label="按元素筛选"
        all-label="全部元素"
        kind="elements"
        :mobile-columns="4"
        :options="elementShortcutOptions"
        @update:model-value="set('elements', $event)"
      />
    </div>
    <WorkbenchDialog v-if="filterOpen" title="筛选角色" size="filter" @close="filterOpen = false">
      <div class="filter-panel character-filter-panel">
        <section v-for="group in groups" :key="group.id" :aria-label="group.title">
          <h3>{{ group.title }}</h3>
          <RarityFilter
            v-if="group.id === 'rarities'"
            :model-value="group.selected"
            :rarities="group.options.map(item => Number(item.id))"
            @update:model-value="set(group.id, $event)"
          />
          <FavoriteFilter
            v-else-if="group.id === 'favorites'"
            :model-value="group.selected"
            label="角色收藏等级"
            @update:model-value="set(group.id, $event)"
          />
          <div v-else class="filter-options">
            <button :aria-pressed="!group.selected.length" @click="set(group.id, [])">全部</button>
            <button
              v-for="item in group.options"
              :key="item.id"
              :aria-pressed="group.selected.includes(item.id)"
              @click="toggleGroupOption(group, item.id)"
            >
              <GameIcon v-if="group.id === 'elements'" kind="elements" :id="item.id" :size="24" />
              <GameIcon v-else-if="group.id === 'weapons'" kind="weapons" :id="item.icon" :size="24" />
              <svg v-else viewBox="0 0 24 24" aria-hidden="true">
                <path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9Z" />
              </svg>
              {{ item.name }}
            </button>
          </div>
        </section>
      </div>
      <template #footer>
        <FilterActions flush @reset="clear" @confirm="filterOpen = false" />
      </template>
    </WorkbenchDialog>
    <WorkbenchDialog v-if="sortOpen" title="角色排序" size="filter" @close="sortOpen = false">
      <SortPanel
        :model-value="sort"
        :direction="direction"
        :options="sortOptions"
        @update:model-value="sortKey"
        @update:direction="emit('update:direction', $event)"
        @reset="resetSort"
        @confirm="sortOpen = false"
      />
    </WorkbenchDialog>
  </div>
</template>
