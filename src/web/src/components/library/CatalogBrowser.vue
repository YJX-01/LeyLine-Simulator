<script setup lang="ts">
import { computed, ref } from 'vue';
import '../../styles/domain-library.css';
import { characterListGroup } from '../../domain/shared/elemental-forms';
import { compareReleaseNewest, releaseMetadata } from '../../domain/shared/catalog-release';
import GameIcon from '../ui/GameIcon.vue';
import LibraryToolbar from './LibraryToolbar.vue';
import CharacterLibraryTools from './CharacterLibraryTools.vue';
import SortPanel from '../ui/SortPanel.vue';
import RarityFilter from '../ui/RarityFilter.vue';
import FilterActions from '../ui/FilterActions.vue';
import FilterPanel from '../ui/FilterPanel.vue';
import WorkbenchDialog from '../ui/WorkbenchDialog.vue';

interface CatalogOption {
  id: string;
  name: string;
  element?: string;
  rarity?: number;
  weaponType?: string;
}

const props = defineProps<{
  options: CatalogOption[];
  kind: 'characters' | 'weapons' | 'artifacts';
  label: string;
  selectedId?: string;
  imageSize?: number;
  itemLabelPrefix?: string;
}>();
const emit = defineEmits<{ select: [id: string] }>();

const query = ref('');
const sort = ref('release');
const direction = ref<'asc' | 'desc'>('desc');
const rarity = ref<string[]>([]);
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
    return !rarity.value.length || rarity.value.includes(String(entryRarity(entry)));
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

function resetCatalogFilters() {
  rarity.value = [];
  sort.value = 'release';
  direction.value = 'desc';
}
</script>

<template>
  <section class="catalog-browser" :class="{ 'character-catalog': kind === 'characters' }">
    <CharacterLibraryTools
      v-if="kind === 'characters'"
      v-model:query="query"
      v-model:elements="characterElements"
      v-model:weapons="characterWeapons"
      v-model:rarities="characterRarities"
      v-model:sort="sort"
      v-model:direction="direction"
      :label="`搜索${label}`"
      :sort-options="[{ value: 'release', label: '实装版本' }, { value: 'name', label: '名称' }]"
    />
    <LibraryToolbar
      v-else
      v-model="query"
      :label="`搜索${label}`"
      placeholder="查找名称…"
      :filter-count="rarity.length"
      :sorted="sort !== 'release' || direction !== 'desc'"
      @sort="sortOpen = true"
      @filter="filterOpen = true"
      @reset="resetCatalogFilters"
    />
    <div class="catalog-browser-options">
      <button
        v-for="entry in entries"
        :key="entry.id"
        class="catalog-browser-item"
        :data-density="kind === 'characters' ? 'compact' : undefined"
        data-card-action="select"
        :data-rarity="entryRarity(entry)"
        :style="{
          '--catalog-image-size': `${imageSize ?? 64}px`,
          '--card-rest-edge': `var(--rarity-${entryRarity(entry)}-border, var(--line))`,
        }"
        :class="{ 'equipment-slot-card': kind === 'characters', selected: entry.id === selectedId }"
        :aria-label="`${itemLabelPrefix ?? '选择'}${entry.name}`"
        @click="emit('select', entry.id)"
      >
        <GameIcon :kind="kind" :id="entry.id" :name="entry.name" :size="imageSize ?? 64" :rarity="entryRarity(entry)" />
        <strong :title="entry.name">{{ entry.name }}</strong>
      </button>
    </div>
    <p v-if="!entries.length">没有符合条件的内容。</p>
    <WorkbenchDialog v-if="sortOpen" center-title title="目录排序" size="filter" @close="sortOpen = false">
      <SortPanel
        v-model="sort"
        v-model:direction="direction"
        :options="[{ value: 'release', label: '实装版本' }, { value: 'name', label: '名称' }]"
        @reset="sort = 'release'; direction = 'desc'"
        @confirm="sortOpen = false"
      />
    </WorkbenchDialog>
    <WorkbenchDialog v-if="filterOpen" center-title title="筛选目录" size="filter" @close="filterOpen = false">
      <FilterPanel>
        <section v-if="rarities.length" aria-label="星级">
          <h3>星级</h3>
          <RarityFilter v-model="rarity" :rarities="rarities" />
        </section>
      </FilterPanel>
      <template #footer>
        <FilterActions flush @reset="rarity = []" @confirm="filterOpen = false" />
      </template>
    </WorkbenchDialog>
  </section>
</template>
