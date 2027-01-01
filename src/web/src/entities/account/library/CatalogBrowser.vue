<script setup lang="ts">
import { computed, ref } from 'vue';
import { characterListGroup, compareReleaseNewest, releaseMetadata } from '../../../shared/lib/catalog-release';
import { weaponTypeOptions } from '../../../shared/lib/workbench-labels';
import GameIcon from '../../../shared/game/GameIcon.vue';
import LibraryToolbar from '../../../shared/workbench/LibraryToolbar.vue';
import LibraryShortcuts from './LibraryShortcuts.vue';
import CharacterLibraryTools from './CharacterLibraryTools.vue';
import LibraryFilterDialog from '../../../shared/workbench/LibraryFilterDialog.vue';
import SortPanel from '../../../shared/workbench/SortPanel.vue';
import RarityFilter from '../../../shared/game/RarityFilter.vue';

interface CatalogOption {
  id: string;
  name: string;
  element?: string;
  rarity?: number;
  weaponType?: string;
}

const props = defineProps<{
  options: readonly CatalogOption[];
  kind: 'characters' | 'weapons' | 'artifacts';
  label: string;
  selectedId?: string;
  multiple?: boolean;
  selectedIds?: readonly string[];
  emptyMessage?: string;
  itemLabelPrefix?: string;
  showCount?: boolean;
  countUnit?: string;
}>();
const emit = defineEmits<{ select: [id: string] }>();

function isSelected(id: string) {
  return props.multiple
    ? Boolean(props.selectedIds?.includes(id))
    : id === props.selectedId;
}

const query = ref('');
const sort = ref('release');
const direction = ref<'asc' | 'desc'>('desc');
const rarity = ref<string[]>([]);
const weaponTypes = ref<string[]>([]);
const sortOpen = ref(false);
const filterOpen = ref(false);
const characterElements = ref<string[]>([]);
const characterWeapons = ref<string[]>([]);
const characterRarities = ref<string[]>([]);

function entryRarity(entry: CatalogOption) {
  return entry.rarity ?? releaseMetadata(props.kind, entry.id, entry.name)?.rarity;
}

const rarities = computed(() =>
  [...new Set(props.options.map(entryRarity).filter((value): value is number => value !== undefined))]
    .sort((a, b) => b - a),
);
const availableWeaponTypes = computed(() =>
  weaponTypeOptions.filter(opt => props.options.some(entry => entry.weaponType === opt.id)),
);
const showWeaponTypeFilter = computed(() => props.kind === 'weapons' && availableWeaponTypes.value.length > 1);
const weaponShortcutOptions = computed(() =>
  availableWeaponTypes.value.map(item => ({ value: item.id, label: item.name, icon: item.icon })),
);

const entries = computed(() => {
  const term = query.value.trim();
  const filtered = props.options.filter(entry => {
    if (!entry.name.includes(term)) return false;
    if (props.kind === 'characters') {
      const matchesElement = !characterElements.value.length || characterElements.value.includes(entry.element ?? '');
      const matchesWeapon = !characterWeapons.value.length || characterWeapons.value.includes(entry.weaponType ?? '');
      const matchesRarity = !characterRarities.value.length
        || characterRarities.value.includes(String(entryRarity(entry)));
      return matchesElement && matchesWeapon && matchesRarity;
    }
    const matchesRarity = !rarity.value.length || rarity.value.includes(String(entryRarity(entry)));
    const matchesWeapon = !showWeaponTypeFilter.value
      || !weaponTypes.value.length
      || weaponTypes.value.includes(entry.weaponType ?? '');
    return matchesRarity && matchesWeapon;
  });
  const sign = direction.value === 'desc' ? 1 : -1;
  return filtered.sort((a, b) => {
    const groupDiff = props.kind === 'characters' ? characterListGroup(a.id) - characterListGroup(b.id) : 0;
    if (groupDiff) return groupDiff;
    const orderDiff = sort.value === 'release'
      ? compareReleaseNewest(
        releaseMetadata(props.kind, a.id, a.name),
        releaseMetadata(props.kind, b.id, b.name),
      )
      : b.name.localeCompare(a.name, 'zh-CN');
    return sign * orderDiff || a.name.localeCompare(b.name, 'zh-CN');
  });
});

const characterFilterCount = computed(() =>
  characterElements.value.length + characterWeapons.value.length + characterRarities.value.length,
);
const catalogFilterCount = computed(() =>
  rarity.value.length + (showWeaponTypeFilter.value ? weaponTypes.value.length : 0),
);
const isSorted = computed(() => sort.value !== 'release' || direction.value !== 'desc');

function resetCharacterFilters() {
  characterElements.value = [];
  characterWeapons.value = [];
  characterRarities.value = [];
}

function resetSort() {
  sort.value = 'release';
  direction.value = 'desc';
}

function resetCharacterConditions() {
  query.value = '';
  resetCharacterFilters();
  resetSort();
}

function toggleWeaponType(id: string) {
  weaponTypes.value = weaponTypes.value.includes(id)
    ? weaponTypes.value.filter(value => value !== id)
    : [...weaponTypes.value, id];
}

function resetCatalogDialogFilters() {
  rarity.value = [];
  weaponTypes.value = [];
}

function resetCatalogFilters() {
  query.value = '';
  resetCatalogDialogFilters();
  resetSort();
}
</script>

<template>
  <section class="catalog-browser">
    <CharacterLibraryTools
      v-if="kind === 'characters'"
      v-model:query="query"
      v-model:elements="characterElements"
      v-model:weapons="characterWeapons"
      v-model:rarities="characterRarities"
      v-model:sort="sort"
      v-model:direction="direction"
      v-model:filter-open="filterOpen"
      v-model:sort-open="sortOpen"
      :filter-count="characterFilterCount"
      :sorted="isSorted"
      :label="`搜索${label}`"
      :sort-options="[{ value: 'release', label: '实装版本' }, { value: 'name', label: '名称' }]"
      @reset-filters="resetCharacterFilters"
      @reset-sort="resetSort"
      @reset="resetCharacterConditions"
    />
    <LibraryToolbar
      v-else
      v-model="query"
      :label="`搜索${label}`"
      :placeholder="kind === 'weapons' ? '查找武器…' : `查找${label}…`"
      :filter-count="catalogFilterCount"
      :sorted="isSorted"
      @sort="sortOpen = true"
      @filter="filterOpen = true"
      @reset="resetCatalogFilters"
    />
    <LibraryShortcuts
      v-if="showWeaponTypeFilter"
      v-model="weaponTypes"
      label="按武器类型筛选"
      all-label="全部武器"
      kind="weapons"
      :mobile-columns="3"
      :options="weaponShortcutOptions"
    />
    <p v-if="showCount" class="catalog-browser-count" data-testid="catalog-browser-count" role="status">
      {{ entries.length }} {{ countUnit ?? '项' }}<span v-if="entries.length !== options.length"> / 共 {{ options.length }} {{ countUnit ?? '项' }}</span>
    </p>
    <div class="catalog-browser-options">
      <button
        v-for="entry in entries"
        :key="entry.id"
        class="catalog-browser-item equipment-slot-card"
        data-density="compact"
        data-card-action="select"
        :data-rarity="entryRarity(entry)"
        :style="{
          '--card-rest-edge': `var(--rarity-${entryRarity(entry)}-border, var(--line))`,
        }"
        :class="{ selected: isSelected(entry.id) }"
        :aria-label="`${itemLabelPrefix ?? '选择'}${entry.name}`"
        :aria-pressed="multiple ? isSelected(entry.id) : undefined"
        @click="emit('select', entry.id)"
      >
        <GameIcon :kind="kind" :id="entry.id" :name="entry.name" :size="64" :rarity="entryRarity(entry)" />
        <strong :title="entry.name">{{ entry.name }}</strong>
      </button>
    </div>
    <p v-if="!entries.length">{{ !options.length && emptyMessage ? emptyMessage : '没有符合条件的内容。' }}</p>
    <LibraryFilterDialog
      v-if="kind !== 'characters' && sortOpen"
      center-title
      title="目录排序"
      :footer="false"
      @close="sortOpen = false"
    >
      <SortPanel
        v-model="sort"
        v-model:direction="direction"
        :options="[{ value: 'release', label: '实装版本' }, { value: 'name', label: '名称' }]"
        @reset="resetSort"
        @confirm="sortOpen = false"
      />
    </LibraryFilterDialog>
    <LibraryFilterDialog
      v-if="kind !== 'characters' && filterOpen"
      center-title
      title="筛选目录"
      :panel-class="showWeaponTypeFilter ? 'character-filter-panel' : undefined"
      @reset="resetCatalogDialogFilters"
      @close="filterOpen = false"
    >
      <section v-if="rarities.length" aria-label="星级">
        <h3>星级</h3>
        <RarityFilter v-model="rarity" :rarities="rarities" />
      </section>
      <section v-if="showWeaponTypeFilter" aria-label="武器类型">
        <h3>武器类型</h3>
        <div class="filter-options">
          <button type="button" :aria-pressed="!weaponTypes.length" @click="weaponTypes = []">全部</button>
          <button
            v-for="item in availableWeaponTypes"
            :key="item.id"
            type="button"
            :aria-pressed="weaponTypes.includes(item.id)"
            @click="toggleWeaponType(item.id)"
          >
            <GameIcon kind="weapons" :id="item.icon" :size="24" />
            {{ item.name }}
          </button>
        </div>
      </section>
    </LibraryFilterDialog>
  </section>
</template>
