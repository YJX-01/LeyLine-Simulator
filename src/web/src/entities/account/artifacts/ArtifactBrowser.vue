<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef, watch } from 'vue';
import type { StatKey } from '@leyline/schema';
import {
  accountSlots,
  accountSlotLabels,
  artifactOwners,
  type AccountArtifact,
  type AccountSlot,
  type LocalAccount,
} from '../model/account';
import { accountStatLabels } from '../../../shared/lib/workbench-labels';
import { accountConfigurations } from '../model/loadouts';
import { artifactReferences } from '../model/artifacts';
import { compareReleaseWithFavorite, loadAccountGameData, releaseMetadata } from '../../../shared/lib/catalog-release';
import { useAccountStore } from '../stores/account';
import { useCharacterLoadoutsStore } from '../stores/character-loadouts';
import { useArtifactCombinationsStore } from '../stores/artifact-combinations';
import { bindLibraryFilter, useLibraryPreferencesStore } from '../stores/library-preferences';
import { useGridPageSize } from '../library/use-library-pagination';
import { useLibraryBrowse } from '../library/use-library-browse';
import { useContextMenu } from '../../../shared/overlays/use-context-menu';
import { useErrorToast } from '../../../shared/overlays/use-error-toast';
import { useArtifactRemoval } from '../library/use-inventory-mutations';
import ArtifactDetail from './ArtifactDetailDialog.vue';
import ArtifactDensitySwitch from './ArtifactDensitySwitch.vue';
import ArtifactFilterDialogs from './ArtifactFilterDialogs.vue';
import ArtifactSummary from './ArtifactSummary.vue';
import LibraryToolbar from '../../../shared/workbench/LibraryToolbar.vue';
import LibraryShortcuts from '../library/LibraryShortcuts.vue';
import LibraryEmptyState from '../../../shared/workbench/LibraryEmptyState.vue';
import LibraryPagination from '../library/LibraryPagination.vue';
import LibraryListHeader from '../library/LibraryListHeader.vue';
import ContextMenu from '../../../shared/overlays/ContextMenu.vue';
import ConfirmationDialog from '../../../shared/overlays/ConfirmationDialog.vue';
import UiButton from '../../../shared/ui/UiButton.vue';

const props = defineProps<{
  slot?: AccountSlot;
  pick?: boolean;
  inline?: boolean;
  account?: LocalAccount;
  density?: 'relaxed' | 'compact';
  effectiveStats?: readonly StatKey[];
}>();
const emit = defineEmits<{ select: [item: AccountArtifact]; create: [] }>();

const store = useAccountStore();
const loadouts = useCharacterLoadoutsStore();
const combinations = useArtifactCombinationsStore();
const preferences = useLibraryPreferencesStore();
const inventory = computed(() => props.account ?? store.account);
const inventoryItems = computed(() => inventory.value.artifacts.filter(item => item.inventoryId !== null));
const inventoryState = computed(() => preferences.forAccount(inventory.value.id).inventory);
const facetState = computed(() => inventoryState.value.facets);
const orderState = computed(() => inventoryState.value.order);
const density = computed(() => props.density ?? preferences.inventoryDensity);
const pick = Boolean(props.pick);

const query = bindLibraryFilter(inventoryState, 'query', pick, '');
const slotFilter = bindLibraryFilter(facetState, 'slots', pick, []);
const statFilter = bindLibraryFilter(facetState, 'stats', pick, []);
const ownerFilter = bindLibraryFilter(facetState, 'owners', pick, []);
const favoriteFilter = bindLibraryFilter(facetState, 'favorites', pick, []);
const setFilter = bindLibraryFilter(facetState, 'sets', pick, []);
const subFilter = bindLibraryFilter(facetState, 'substats', pick, []);
const levelFilter = bindLibraryFilter(facetState, 'levels', pick, []);
const subMatch = bindLibraryFilter(facetState, 'subMatch', pick, 'all');
const sort = bindLibraryFilter(orderState, 'sort', pick, 'release');
const sortDirection = bindLibraryFilter(orderState, 'direction', pick, 'desc');
const storedPage = bindLibraryFilter(inventoryState, 'page', pick, 1);
const inventoryPageSize = bindLibraryFilter(inventoryState, 'pageSize', pick, 30);

const root = ref<HTMLElement>();
const selectedId = ref('');
const grid = ref<HTMLElement>();
const rows = computed(() => ({
  relaxed: preferences.rows.artifactRelaxed,
  compact: preferences.rows.artifactCompact,
}));
const pageSize = props.pick ? ref(30) : useGridPageSize(grid, density, rows, inventoryPageSize);
const activeFilters = computed(() =>
  [statFilter, ownerFilter, setFilter, subFilter, levelFilter, favoriteFilter]
    .reduce((count, filter) => count + filter.value.length, 0),
);
const slotOptions = accountSlots.map(slot => ({ value: slot, label: accountSlotLabels[slot] }));

function resetFilters() {
  slotFilter.value = [];
  statFilter.value = [];
  ownerFilter.value = [];
  favoriteFilter.value = [];
  setFilter.value = [];
  subFilter.value = [];
  levelFilter.value = [];
  subMatch.value = 'all';
}

const artifactDetail = ref<InstanceType<typeof ArtifactDetail>>();
function requestLeave(action: () => void) {
  if (artifactDetail.value) artifactDetail.value.requestLeave(action);
  else action();
}
defineExpose({ requestLeave });

const catalogSets = shallowRef<{ id: string; name: string; rarity: number }[]>([]);
onMounted(async () => {
  try {
    catalogSets.value = (await loadAccountGameData()).catalog.sets;
  } catch {
    store.error = '套装目录加载失败，请重新打开库存。';
  }
});

const sets = computed(() => [
  ...catalogSets.value,
  ...[...new Set(inventoryItems.value.map(item => item.real?.setId ?? 'legacy'))]
    .filter(id => !catalogSets.value.some(set => set.id === id))
    .map(id => ({
      id,
      name: id.startsWith('mona-unresolved-') ? '套装身份待核对' : '旧版 / 散件',
      rarity: 0,
    })),
]);
const ownerOptions = computed(() => [
  { id: 'free', name: '未装备' },
  { id: 'equipped', name: '已装备' },
  ...inventory.value.characters.map(character => ({
    id: character.id,
    name: character.name,
    icon: character.build?.character.id,
  })),
]);
const selected = computed(() => inventory.value.artifacts.find(item => item.id === selectedId.value));
const owner = (item: AccountArtifact) => artifactOwners(inventory.value, item.id).map(character => character.name).join('、');
const statOptions = Object.entries(accountStatLabels)
  .filter(([stat]) => !stat.endsWith('Percent'))
  .map(([stat, label]) => ({ stat, label: stat === 'energyRecharge' ? '元素充能效率' : label }));
const mainOptions = computed(() =>
  statOptions.filter(option =>
    inventoryItems.value.some(item =>
      (!props.slot || item.slot === props.slot) && statMatches(item.real?.mainStat, option.stat),
    ),
  ),
);
const subOptions = statOptions.filter(option =>
  ['hp', 'attack', 'defense', 'elementalMastery', 'energyRecharge', 'critRate', 'critDamage'].includes(option.stat),
);

function statMatches(value: string | undefined, filter: string) {
  return value === filter || (['hp', 'attack', 'defense'].includes(filter) && value === `${filter}Percent`);
}

const filtered = computed(() => {
  const term = query.value.trim();
  return inventoryItems.value.filter(item => {
    const hasSub = (stat: string) => item.real?.substats.some(sub => statMatches(sub.stat, stat));
    const matchesSlot = props.slot
      ? item.slot === props.slot
      : !slotFilter.value.length || slotFilter.value.includes(item.slot);
    const matchesStat = !statFilter.value.length
      || statFilter.value.some(stat => statMatches(item.real?.mainStat, stat));
    const matchesOwner = !ownerFilter.value.length
      || ownerFilter.value.some(id =>
        id === 'free'
          ? !owner(item)
          : id === 'equipped'
            ? Boolean(owner(item))
            : artifactOwners(inventory.value, item.id).some(character => character.id === id),
      );
    const matchesSet = !setFilter.value.length || setFilter.value.includes(item.real?.setId ?? 'legacy');
    const matchesSub = !subFilter.value.length
      || (subMatch.value === 'all' ? subFilter.value.every(hasSub) : subFilter.value.some(hasSub));
    const matchesLevel = !levelFilter.value.length || levelFilter.value.includes(String(item.real?.level));
    const matchesFavorite = !favoriteFilter.value.length
      || favoriteFilter.value.includes(String(combinations.artifactFavoriteLevel(inventory.value.id, item.id)));
    return matchesSlot && matchesStat && matchesOwner && matchesSet && matchesSub && matchesLevel && matchesFavorite
      && `${item.name} ${item.alias ?? ''} ${owner(item) ?? ''}`.includes(term);
  });
});

const sortedItems = computed(() => {
  const items = filtered.value.map((item, index) => ({
    item,
    index,
    favorite: combinations.artifactFavoriteLevel(inventory.value.id, item.id),
  }));
  const sign = sortDirection.value === 'asc' ? 1 : -1;
  items.sort((a, b) => {
    if (sort.value === 'release') {
      return compareReleaseWithFavorite(
        releaseMetadata('artifacts', a.item.real?.setId),
        releaseMetadata('artifacts', b.item.real?.setId),
        sortDirection.value,
        a.favorite,
        b.favorite,
      ) || a.index - b.index;
    }
    if (sort.value === 'favorite') {
      return sign * (a.favorite - b.favorite) || a.index - b.index;
    }
    if (sort.value === 'level') {
      return sign * ((a.item.real?.level ?? 0) - (b.item.real?.level ?? 0))
        || b.favorite - a.favorite
        || a.index - b.index;
    }
    return sign * (a.index - b.index);
  });
  return items.map(entry => entry.item);
});

const browse = useLibraryBrowse({
  items: sortedItems,
  pageSize,
  page: storedPage,
  query,
  sort,
  direction: sortDirection,
  defaultSort: { key: 'release', direction: 'desc' },
  filterCount: () => activeFilters.value + slotFilter.value.length,
  resetFilters,
  resetOn: [
    query,
    slotFilter,
    statFilter,
    ownerFilter,
    favoriteFilter,
    setFilter,
    subFilter,
    levelFilter,
    subMatch,
    sort,
    sortDirection,
    () => props.slot,
  ],
  accountId: () => inventory.value.id,
  anchor: root,
});

const deleteArtifact = useArtifactRemoval();
const contextMenu = useContextMenu<AccountArtifact>({ accountId: () => inventory.value.id });
const deleting = ref<AccountArtifact>();
const menuError = ref('');
let deleteBaseline = '';
let deleteFocus: HTMLButtonElement | undefined;
useErrorToast(menuError);

const deleteReferences = computed(() =>
  deleting.value
    ? artifactReferences(
      inventory.value,
      accountConfigurations(inventory.value, loadouts.loadouts),
      combinations.combinations,
      deleting.value.id,
    )
    : [],
);

const menuOptions = computed(() => {
  const item = contextMenu.menu.value?.target;
  if (!item) return [];
  const favorited = Boolean(combinations.artifactFavoriteLevel(inventory.value.id, item.id));
  return [
    { id: 'details', label: '查看详情' },
    { id: favorited ? 'favorite-0' : 'favorite-1', label: favorited ? '取消收藏' : '收藏' },
    ...(!pick ? [{ id: 'delete', label: '删除', danger: true }] : []),
  ];
});

function menuAction(action: string) {
  const item = contextMenu.consume();
  if (!item) return;
  try {
    if (action === 'details') {
      selectedId.value = item.id;
    } else if (action === 'delete') {
      deleteFocus = Array.from(grid.value?.querySelectorAll<HTMLButtonElement>('.inventory-card') ?? [])
        .find(button => button.dataset.artifactId === item.id);
      deleting.value = item;
      deleteBaseline = JSON.stringify(inventory.value);
    } else {
      combinations.setArtifactFavorite(inventory.value.id, item.id, Number(action.slice(9)));
    }
  } catch {
    menuError.value = '收藏未保存，请检查本地存储。';
  }
}

function cancelDelete() {
  deleting.value = undefined;
  void nextTick(() => deleteFocus?.isConnected && deleteFocus.focus({ preventScroll: true }));
}

function remove() {
  try {
    if (JSON.stringify(inventory.value) !== deleteBaseline) throw new Error('库存已变化，请重新确认。');
    deleteArtifact(deleting.value!.id);
    deleting.value = undefined;
    void nextTick(() => grid.value?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true }));
  } catch (cause) {
    menuError.value = cause instanceof Error ? cause.message : '未删除，请重试。';
    deleting.value = undefined;
  }
}

watch(() => inventory.value.id, () => {
  deleting.value = undefined;
});
</script>

<template>
  <section ref="root" class="artifact-browser" aria-label="圣遗物库存浏览" :data-page-size="pageSize">
    <template v-if="!inline || !selected">
      <LibraryToolbar
        v-model="query"
        label="搜索圣遗物"
        placeholder="查找圣遗物或装备角色"
        :filter-count="browse.filterCount.value"
        :sorted="browse.isSorted.value"
        @filter="browse.openFilters"
        @sort="browse.openSort"
        @reset="browse.clearConditions"
      >
        <template v-if="$slots.actions" #actions>
          <slot name="actions" />
        </template>
      </LibraryToolbar>
      <div v-if="!slot || !props.density || browse.hasActiveFilters.value || query" class="ui-cluster inventory-options" data-gap="lg">
        <LibraryShortcuts
          v-if="!slot"
          v-model="slotFilter"
          class="slot-tabs"
          label="筛选圣遗物部位"
          all-label="全部部位"
          kind="artifactSlots"
          :mobile-columns="3"
          :options="slotOptions"
        />
        <UiButton
          v-if="browse.hasActiveFilters.value || query"
          tone="neutral"
          variant="ghost"
          class="inventory-reset"
          @click="browse.clearSearchAndFilters"
        >
          清除筛选
        </UiButton>
        <ArtifactDensitySwitch
          v-if="!props.density"
          class="density-options"
          :model-value="density"
          @update:model-value="preferences.inventoryDensity = $event"
        />
      </div>
      <ArtifactFilterDialogs
        v-model:filter-open="browse.filterOpen.value"
        v-model:sort-open="browse.sortOpen.value"
        v-model:set-filter="setFilter"
        v-model:stat-filter="statFilter"
        v-model:sub-filter="subFilter"
        v-model:sub-match="subMatch"
        v-model:level-filter="levelFilter"
        v-model:favorite-filter="favoriteFilter"
        v-model:owner-filter="ownerFilter"
        v-model:sort="sort"
        v-model:sort-direction="sortDirection"
        :slot="slot"
        :sets="sets"
        :main-options="mainOptions"
        :sub-options="subOptions"
        :owner-options="ownerOptions"
        @reset-filters="browse.clearFilters"
      />
      <LibraryListHeader
        v-model:page="browse.pagination.page.value"
        :pages="browse.pagination.pages.value"
        :count="filtered.length"
        :total="inventoryItems.length"
        unit="件圣遗物"
      />
      <div v-if="browse.pagination.visible.value.length" ref="grid" class="inventory-cards" :class="density">
        <button
          v-for="item in browse.pagination.visible.value"
          :key="item.id"
          class="inventory-card artifact-item-card"
          data-testid="inventory-card"
          :data-card-action="pick ? 'select' : 'detail'"
          :data-artifact-id="item.id"
          :data-rarity="item.real?.rarity"
          :data-density="density"
          :aria-label="`${pick ? '选择' : '查看'} ${item.alias ?? item.name} ${item.id.slice(-6)}`"
          @contextmenu.prevent="contextMenu.openAtEvent($event, item)"
          @keydown="contextMenu.openAtKeyboard($event, item)"
          @click="props.pick ? emit('select', item) : selectedId = item.id"
        >
          <ArtifactSummary :account="inventory" :item="item" :variant="density" :effective-stats="props.effectiveStats" />
        </button>
      </div>
      <ContextMenu
        v-if="contextMenu.menu.value"
        :x="contextMenu.menu.value.x"
        :y="contextMenu.menu.value.y"
        label="圣遗物操作"
        :options="menuOptions"
        @close="contextMenu.closeMenu()"
        @select="menuAction"
      />
      <ConfirmationDialog v-if="deleting" title="删除圣遗物？" confirm-label="删除" @cancel="cancelDelete" @confirm="remove">
        <p>删除「{{ deleting.alias ?? deleting.name }}」。</p>
        <p v-if="deleteReferences.length">
          {{ deleteReferences.filter(item => item.kind === 'character').length }}个角色、
          {{ deleteReferences.filter(item => item.kind === 'configuration').length }}份配置、
          {{ deleteReferences.filter(item => item.kind === 'combination').length }}组组合引用此物品。佩戴、配置与组合保留内容并标为未入库。
        </p>
      </ConfirmationDialog>
      <LibraryEmptyState
        v-if="!filtered.length"
        :title="slot ? '这个部位还没有圣遗物' : '圣遗物库还是空的'"
        filtered-title="没有符合条件的圣遗物"
        :filtered="inventoryItems.some(item => !slot || item.slot === slot)"
        :create-label="pick ? undefined : '新建圣遗物'"
        @create="emit('create')"
        @clear="browse.clearSearchAndFilters"
      />
      <LibraryPagination v-model:page="browse.pagination.page.value" :pages="browse.pagination.pages.value" always position="底部" full />
    </template>
    <ArtifactDetail v-if="selected" ref="artifactDetail" :item="selected" :account="props.account" @close="selectedId = ''" />
  </section>
</template>
