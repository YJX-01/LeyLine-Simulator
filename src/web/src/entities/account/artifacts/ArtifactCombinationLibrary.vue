<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import type { StatKey } from '@leyline/schema';
import { accountSlots } from '../model/account';
import {
  combinationName,
  effectiveTotal,
  validateCombinationItems,
  type ArtifactCombination,
} from '../model/artifact-combinations';
import { loadAccountGameData } from '../../../shared/lib/catalog-release';
import { useAccountStore } from '../stores/account';
import { useArtifactCombinationsStore } from '../stores/artifact-combinations';
import { useLibraryPreferencesStore } from '../stores/library-preferences';
import { useLibraryBrowse } from '../library/use-library-browse';
import { useContextMenu } from '../../../shared/overlays/use-context-menu';
import { useErrorToast } from '../../../shared/overlays/use-error-toast';
import ArtifactCombinationEditor from './ArtifactCombinationEditor.vue';
import ArtifactSetFilter from './ArtifactSetFilter.vue';
import EffectiveRollSummary from './EffectiveRollSummary.vue';
import EquipmentStrip from './EquipmentStrip.vue';
import LibraryToolbar from '../../../shared/workbench/LibraryToolbar.vue';
import LibraryEmptyState from '../../../shared/workbench/LibraryEmptyState.vue';
import LibraryRoleFilter from '../library/LibraryRoleFilter.vue';
import LibraryPagination from '../library/LibraryPagination.vue';
import LibraryListHeader from '../library/LibraryListHeader.vue';
import LibraryFilterDialog from '../../../shared/workbench/LibraryFilterDialog.vue';
import FavoriteFilter from '../library/FavoriteFilter.vue';
import FavoriteMark from '../library/FavoriteMark.vue';
import ContextMenu from '../../../shared/overlays/ContextMenu.vue';
import SortPanel from '../../../shared/workbench/SortPanel.vue';
import ConfirmationDialog from '../../../shared/overlays/ConfirmationDialog.vue';
import GameIcon from '../../../shared/game/GameIcon.vue';
import UiBadge from '../../../shared/ui/UiBadge.vue';
import UiButton from '../../../shared/ui/UiButton.vue';

const props = defineProps<{ pick?: boolean; stats?: StatKey[]; referenceName?: string }>();
const emit = defineEmits<{ select: [combination: ArtifactCombination] }>();

const editorView = ref<InstanceType<typeof ArtifactCombinationEditor>>();
defineExpose({
  requestLeave: (action: () => void) => (editorView.value ? editorView.value.requestLeave(action) : action()),
});

const account = useAccountStore();
const store = useArtifactCombinationsStore();
const preferences = useLibraryPreferencesStore();
const combinationState = computed(() => preferences.forAccount(account.account.id).combinations);
const localQuery = ref('');
const localReferenceNames = ref<string[]>([]);
const localPage = ref(1);
const query = computed({
  get: () => (props.pick ? localQuery.value : combinationState.value.query),
  set: value => {
    if (props.pick) localQuery.value = value;
    else combinationState.value.query = value;
  },
});
const referenceFilter = computed<string[]>({
  get: () => (props.pick ? localReferenceNames.value : combinationState.value.referenceNames),
  set: value => {
    if (props.pick) localReferenceNames.value = value;
    else combinationState.value.referenceNames = value;
  },
});
const storedPage = computed({
  get: () => (props.pick ? localPage.value : combinationState.value.page),
  set: value => {
    if (props.pick) localPage.value = value;
    else combinationState.value.page = value;
  },
});

const characters = ref<Awaited<ReturnType<typeof loadAccountGameData>>['catalog']['characters']>([]);
const sets = ref<{ id: string; name: string; rarity: number }[]>([]);
const error = ref('');
useErrorToast(error);
useErrorToast(() => store.error, { key: 'artifact-combinations-error' });

const editor = ref<ArtifactCombination>();
const creating = ref(false);
const deleteId = ref('');
const selectedSets = ref<string[]>([]);
const favoriteFilter = ref<string[]>([]);
const sort = ref('rolls');
const direction = ref<'asc' | 'desc'>('desc');
const pageSize = computed(() => (props.pick ? 5 : preferences.rows.combinations));
const library = ref<HTMLElement>();
let deleteFocus: HTMLButtonElement | undefined;

const all = computed(() => store.combinations.filter(combination => combination.accountId === account.account.id));
const name = (combination: ArtifactCombination) => combinationName(combination, sets.value);
const stats = (combination: ArtifactCombination) => props.stats ?? combination.stats;

const shown = computed(() => {
  const term = query.value.trim();
  const indexById = new Map(all.value.map((item, index) => [item.id, index]));
  const entries = all.value
    .filter(combination => name(combination).includes(term) || combination.referenceName.includes(term))
    .filter(combination =>
      (!referenceFilter.value.length || referenceFilter.value.includes(combination.referenceName))
      && (!selectedSets.value.length || combination.items.some(item => selectedSets.value.includes(item.real?.setId ?? '')))
      && (!favoriteFilter.value.length || favoriteFilter.value.includes(String(combination.favorite ?? 0))),
    )
    .map(combination => ({
      combination,
      index: indexById.get(combination.id) ?? 0,
      rolls: sort.value === 'rolls' ? (effectiveTotal(combination.items, stats(combination), combination.basis) ?? -1) : 0,
    }));
  const sign = direction.value === 'asc' ? 1 : -1;
  entries.sort((a, b) => {
    if (sort.value === 'rolls') {
      const rollDiff = a.rolls - b.rolls;
      return (Math.abs(rollDiff) <= 1e-9 ? 0 : sign * rollDiff)
        || (b.combination.favorite ?? 0) - (a.combination.favorite ?? 0)
        || b.index - a.index;
    }
    if (sort.value === 'favorite') {
      return sign * ((a.combination.favorite ?? 0) - (b.combination.favorite ?? 0)) || b.index - a.index;
    }
    return sign * (a.index - b.index);
  });
  return entries.map(entry => entry.combination);
});

const browse = useLibraryBrowse({
  items: shown,
  pageSize,
  page: storedPage,
  query,
  sort,
  direction,
  defaultSort: { key: 'rolls', direction: 'desc' },
  filterCount: () => referenceFilter.value.length + selectedSets.value.length + favoriteFilter.value.length,
  resetFilters: () => {
    referenceFilter.value = [];
    selectedSets.value = [];
    favoriteFilter.value = [];
  },
  resetOn: [query, referenceFilter, selectedSets, favoriteFilter, sort, direction],
  accountId: () => account.account.id,
  anchor: library,
});

const contextMenu = useContextMenu<ArtifactCombination>({ accountId: () => account.account.id });
watch(() => account.account.id, () => {
  editor.value = undefined;
  creating.value = false;
  deleteId.value = '';
});

onMounted(async () => {
  try {
    const data = await loadAccountGameData();
    sets.value = data.catalog.sets;
    characters.value = data.catalog.characters;
  } catch {
    error.value = '套装目录加载失败，请重新打开。';
  }
});

function saved(id: string, duplicate: boolean) {
  creating.value = false;
  editor.value = duplicate ? store.combinations.find(item => item.id === id) : undefined;
}

function stale(combination: ArtifactCombination) {
  try {
    validateCombinationItems(account.account, combination.items);
    return false;
  } catch {
    return true;
  }
}

function referenceId(combination: ArtifactCombination) {
  return characters.value.find(character => character.name === combination.referenceName)?.id;
}

function open(combination: ArtifactCombination) {
  if (props.pick) {
    if (!stale(combination)) emit('select', combination);
  } else {
    editor.value = combination;
    creating.value = false;
  }
}

function openRowMenu(event: MouseEvent, combination: ArtifactCombination) {
  (event.currentTarget as HTMLElement).querySelector<HTMLButtonElement>('.combination-open')?.focus({ preventScroll: true });
  contextMenu.openAtEvent(event, combination);
}

const menuOptions = computed(() => {
  const combination = contextMenu.menu.value?.target;
  if (!combination) return [];
  if (props.pick) return [{ id: 'details', label: '查看详情' }];
  return [
    { id: 'details', label: '查看详情' },
    { id: 'favorite', label: combination.favorite ? '取消收藏' : '收藏' },
    { id: 'delete', label: '删除', danger: true },
  ];
});

function menuAction(action: string) {
  const combination = contextMenu.consume();
  if (!combination) return;
  if (action === 'details') {
    editor.value = combination;
    creating.value = false;
  } else if (action === 'favorite') {
    try {
      store.setFavorite(account.account.id, combination.id, combination.favorite ? 0 : 1);
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '收藏未保存。';
    }
  } else {
    deleteFocus = Array.from(library.value?.querySelectorAll<HTMLElement>('.combination-row') ?? [])
      .find(row => row.dataset.combinationId === combination.id)
      ?.querySelector<HTMLButtonElement>('.combination-open') ?? undefined;
    deleteId.value = combination.id;
  }
}

function cancelDelete() {
  deleteId.value = '';
  void nextTick(() => {
    if (deleteFocus?.isConnected) deleteFocus.focus({ preventScroll: true });
  });
}

function focusSearch() {
  void nextTick(() =>
    library.value?.querySelector<HTMLInputElement>('input[name=library-search]')?.focus({ preventScroll: true }),
  );
}

function remove() {
  try {
    store.removeCombination(account.account.id, deleteId.value);
    deleteId.value = '';
    focusSearch();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '删除失败。';
    deleteId.value = '';
  }
}

function closeEditor(deleted = false) {
  creating.value = false;
  editor.value = undefined;
  if (deleted) focusSearch();
}
</script>

<template>
  <section ref="library" class="combination-library" aria-label="圣遗物组合库">
    <LibraryToolbar
      v-model="query"
      label="搜索圣遗物组合"
      placeholder="查找组合或参考角色…"
      :filter-count="browse.filterCount.value"
      :sorted="browse.isSorted.value"
      @filter="browse.openFilters"
      @sort="browse.openSort"
      @reset="browse.clearConditions"
    >
      <template #actions>
        <UiButton tone="primary" class="library-primary-action" aria-label="新建组合" @click="creating = true; editor = undefined">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>新建组合
        </UiButton>
      </template>
    </LibraryToolbar>
    <LibraryRoleFilter
      v-if="!pick"
      v-model="referenceFilter"
      label="按参考角色筛选"
      search-label="参考角色"
    />
    <LibraryListHeader
      v-model:page="browse.pagination.page.value"
      :pages="browse.pagination.pages.value"
      :count="shown.length"
      :total="all.length"
      unit="组组合"
    />
    <p v-if="pick && referenceName" class="pick-reference">按{{ referenceName }}统计</p>
    <div v-if="browse.pagination.visible.value.length" class="combination-list">
      <article
        v-for="combination in browse.pagination.visible.value"
        :key="combination.id"
        class="combination-row"
        data-testid="combination-row"
        :data-card-action="pick ? 'select' : 'detail'"
        :data-combination-id="combination.id"
        @contextmenu.prevent="openRowMenu($event, combination)"
      >
        <div class="combination-heading">
          <h3>{{ name(combination) }}</h3>
          <UiBadge v-if="stale(combination)" tone="danger">
            {{ combination.items.some(item => item.inventoryId === null) ? '含未入库' : '库存已变化' }}
          </UiBadge>
          <span
            v-if="combination.referenceName"
            class="combination-reference"
            role="img"
            :title="`参考角色：${combination.referenceName}`"
            :aria-label="`参考角色：${combination.referenceName}`"
          >
            <GameIcon kind="characters" :id="referenceId(combination)" :name="combination.referenceName" :size="32" />
          </span>
          <span
            v-if="combination.favorite"
            class="combination-favorite"
            data-testid="combination-favorite"
            :title="`${combination.favorite}级收藏`"
            :aria-label="`${combination.favorite}级收藏`"
          >
            <FavoriteMark :level="combination.favorite" />
          </span>
        </div>
        <EquipmentStrip
          :effective-stats="stats(combination)"
          :entries="accountSlots.map(slot => ({ slot, item: combination.items.find(item => item.slot === slot) }))"
        />
        <EffectiveRollSummary inline :basis="combination.basis" :items="combination.items" :selected-stats="stats(combination)" />
        <button
          class="combination-open card-detail-target"
          data-testid="combination-open"
          :aria-label="pick ? '应用组合' : `查看组合：${name(combination)}`"
          :disabled="pick && stale(combination)"
          @click="open(combination)"
          @keydown="contextMenu.openAtKeyboard($event, combination)"
        />
      </article>
    </div>
    <LibraryEmptyState
      v-if="!shown.length"
      title="还没有保存的组合"
      filtered-title="没有匹配的组合"
      :filtered="!!all.length"
      create-label="新建组合"
      @create="creating = true; editor = undefined"
      @clear="browse.clearSearchAndFilters"
    />
    <LibraryPagination v-model:page="browse.pagination.page.value" :pages="browse.pagination.pages.value" always position="底部" full />
    <ContextMenu
      v-if="contextMenu.menu.value"
      :x="contextMenu.menu.value.x"
      :y="contextMenu.menu.value.y"
      label="组合操作"
      :options="menuOptions"
      @close="contextMenu.closeMenu()"
      @select="menuAction"
    />
    <LibraryFilterDialog v-if="browse.filterOpen.value" title="筛选组合" @reset="browse.clearFilters" @close="browse.closeFilters">
      <section>
        <h3>套装</h3>
        <ArtifactSetFilter v-model="selectedSets" label="组合套装" :options="sets" />
      </section>
      <section>
        <h3>收藏</h3>
        <FavoriteFilter v-model="favoriteFilter" label="组合收藏等级" />
      </section>
    </LibraryFilterDialog>
    <LibraryFilterDialog v-if="browse.sortOpen.value" title="组合排序" :footer="false" @close="browse.closeSort">
      <SortPanel
        v-model="sort"
        v-model:direction="direction"
        :direction-labels="sort === 'saved' ? { asc: '从早到晚', desc: '从晚到早' } : undefined"
        :options="[
          { value: 'rolls', label: '有效词条数' },
          { value: 'favorite', label: '收藏等级' },
          { value: 'saved', label: '保存顺序' },
        ]"
        @reset="browse.resetSort"
        @confirm="browse.closeSort"
      />
    </LibraryFilterDialog>
    <ArtifactCombinationEditor
      v-if="creating || editor"
      ref="editorView"
      :key="editor?.id ?? 'new'"
      :combination="editor"
      @close="closeEditor"
      @saved="saved"
    />
    <ConfirmationDialog v-if="deleteId" title="删除组合？" confirm-label="删除" @cancel="cancelDelete" @confirm="remove">
      <p>只删除保存的组合，库存和角色穿戴不变。</p>
    </ConfirmationDialog>
  </section>
</template>
