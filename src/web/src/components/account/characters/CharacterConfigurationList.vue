<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import '../../../styles/domain-account.css';
import { accountSlots } from '../../../domain/account/account';
import {
  accountConfigurations,
  hasLocalConfiguration,
  planConfigurationRemoval,
  type AccountConfiguration,
} from '../../../domain/account/account-configurations';
import { effectiveTotal } from '../../../domain/account/artifact-combinations';
import { equipmentConfigurationLabel } from '../../../domain/account/character-loadout-name';
import { buildRollBasis } from '../../../domain/account/effective-roll-basis';
import { loadAccountGameData } from '../../../domain/account/account-presentation';
import { useAccountStore } from '../../../stores/account/account';
import { useCharacterLoadoutsStore } from '../../../stores/library/character-loadouts';
import {
  configurationSortDefaults,
  useLibraryPreferencesStore,
} from '../../../stores/library/library-preferences';
import { useGridPageSize } from '../../../composables/ui/use-grid-page-size';
import { useLibraryPagination } from '../../../composables/ui/use-library-pagination';
import { useContextMenu } from '../../../composables/ui/use-context-menu';
import { useErrorToast } from '../../../composables/ui/use-error-toast';
import ArtifactDensitySwitch from '../artifacts/ArtifactDensitySwitch.vue';
import PreferredConfigurationButton from './PreferredConfigurationButton.vue';
import CharacterConfigurationCard from './CharacterConfigurationCard.vue';
import LibraryEmptyState from '../../library/LibraryEmptyState.vue';
import LibraryToolbar from '../../library/LibraryToolbar.vue';
import LibraryShortcuts from '../../library/LibraryShortcuts.vue';
import LibraryPagination from '../../library/LibraryPagination.vue';
import LibraryListHeader from '../../library/LibraryListHeader.vue';
import FavoriteFilter from '../../library/FavoriteFilter.vue';
import GameIcon from '../../ui/GameIcon.vue';
import WorkbenchDialog from '../../ui/WorkbenchDialog.vue';
import ChoiceGroup from '../../ui/ChoiceGroup.vue';
import FilterPanel from '../../ui/FilterPanel.vue';
import SortPanel from '../../ui/SortPanel.vue';
import FilterActions from '../../ui/FilterActions.vue';
import ContextMenu from '../../ui/ContextMenu.vue';
import ConfirmationDialog from '../../ui/ConfirmationDialog.vue';

const props = defineProps<{
  characterId?: string;
  selectable?: boolean;
  selectionOnly?: boolean;
  currentPresetId?: string;
  beforeDelete?: (action: () => void) => void;
}>();
const emit = defineEmits<{
  select: [characterId: string, presetId: string];
  pickRole: [];
  create: [];
  prefer: [presetId: string];
  deleted: [characterId: string, presetId: string];
}>();

const account = useAccountStore();
const loadouts = useCharacterLoadoutsStore();
const preferences = useLibraryPreferencesStore();
const data = ref<Awaited<ReturnType<typeof loadAccountGameData>>>();
const error = ref('');
useErrorToast(error);
useErrorToast(() => loadouts.error, { key: 'character-loadouts-error' });

onMounted(async () => {
  try {
    data.value = await loadAccountGameData();
  } catch {
    error.value = '套装目录加载失败，请重新打开。';
  }
});

const listRoot = ref<HTMLElement>();
const grid = ref<HTMLElement>();
const configState = computed(() => preferences.forAccount(account.account.id).configurations);
const localQuery = ref('');
const localFilter = ref('all');
const localSort = ref<string>(configurationSortDefaults.key);
const localDirection = ref<'asc' | 'desc'>(configurationSortDefaults.direction);
const localPage = ref(1);
const localFavorites = ref<string[]>([]);

const favorites = computed({
  get: () => (props.selectable ? localFavorites.value : configState.value.favorites),
  set: value => {
    if (props.selectable) localFavorites.value = value;
    else configState.value.favorites = value;
  },
});
const query = computed({
  get: () => (props.selectable ? localQuery.value : configState.value.query),
  set: value => {
    if (props.selectable) localQuery.value = value;
    else configState.value.query = value;
  },
});
const filter = computed({
  get: () => (props.selectable ? localFilter.value : configState.value.filter),
  set: value => {
    if (props.selectable) localFilter.value = value;
    else configState.value.filter = value;
  },
});
const sort = computed({
  get: () => (props.selectable ? localSort.value : configState.value.order.sort),
  set: value => {
    if (props.selectable) localSort.value = value;
    else configState.value.order.sort = value;
  },
});
const direction = computed({
  get: () => (props.selectable ? localDirection.value : configState.value.order.direction),
  set: value => {
    if (props.selectable) localDirection.value = value;
    else configState.value.order.direction = value;
  },
});
const storedPage = computed({
  get: () => (props.selectable ? localPage.value : configState.value.page),
  set: value => {
    if (props.selectable) localPage.value = value;
    else configState.value.page = value;
  },
});

const filterOpen = ref(false);
const sortOpen = ref(false);
const selectedRole = computed(() => (props.selectable ? '' : configState.value.roleId));
const density = computed(() => (props.selectable ? 'compact' : configState.value.density));
const rows = computed(() =>
  props.selectable
    ? { relaxed: 5, compact: 5 }
    : {
      relaxed: preferences.rows.configurationRelaxed,
      compact: preferences.rows.configurationCompact,
    },
);
const pageSize = useGridPageSize(grid, density, rows);
const selectedCharacter = computed(() =>
  account.account.characters.find(character => character.id === selectedRole.value),
);

watch([selectedRole, selectedCharacter], ([id, character]) => {
  if (id && !character) configState.value.roleId = '';
}, { immediate: true });

const favoriteLevel = (item: AccountConfiguration) =>
  loadouts.favoriteLevel(account.account.id, item.character.id, item.presetId);

function resetSort() {
  sort.value = configurationSortDefaults.key;
  direction.value = configurationSortDefaults.direction;
}

function resetFilters() {
  filter.value = 'all';
  favorites.value = [];
  if (!props.selectable) configState.value.roleId = '';
}

function resetConditions() {
  resetFilters();
  resetSort();
}

const allConfigurations = computed(() =>
  accountConfigurations(account.account, loadouts.loadouts, props.characterId)
    .filter(item => item.presetId || hasLocalConfiguration(item.character)),
);

const presentations = computed(() => {
  const sets = data.value?.catalog.sets ?? [];
  const fullSetNames = new Map(sets.map(set => [set.id, set.name]));
  const indexes = new Map<object, Map<string, typeof account.account.artifacts[number]>>();
  const masks = new Map<string, ReturnType<typeof loadouts.effectiveStats>>();
  return new Map(allConfigurations.value.map(configuration => {
    let index = indexes.get(configuration.source);
    if (!index) {
      index = new Map(configuration.source.artifacts.map(item => [item.id, item]));
      indexes.set(configuration.source, index);
    }
    const entries = accountSlots.map(slot => ({
      slot,
      item: index!.get(configuration.character.equipment[slot] ?? ''),
    }));
    const items = entries.flatMap(entry => (entry.item ? [entry.item] : []));
    let selected = masks.get(configuration.character.id);
    if (!selected) {
      selected = loadouts.effectiveStats(account.account.id, configuration.character.id, configuration.character.name);
      masks.set(configuration.character.id, selected);
    }
    const basis = buildRollBasis(configuration.character.build);
    const total = effectiveTotal(items, selected, basis) ?? -1;
    const label = equipmentConfigurationLabel(
      items,
      selected,
      sets,
      basis,
      configuration.character.build?.weapon?.name ?? '未配武器',
      Math.max(0, total),
    );
    const equippedSets = items.map(item =>
      item.real && !item.mona?.setIdentityPending ? fullSetNames.get(item.real.setId) : undefined,
    );
    const searchText = [configuration.character.name, label, ...equippedSets].join(' ');
    return [configuration.id, { entries, stats: selected, basis, total, name: label, searchText }] as const;
  }));
});

const configurations = computed(() => {
  const search = query.value.trim();
  const matches = allConfigurations.value.filter(item =>
    (!selectedRole.value || item.character.id === selectedRole.value)
    && (!search || presentations.value.get(item.id)!.searchText.includes(search))
    && (!favorites.value.length || favorites.value.includes(String(favoriteLevel(item))))
    && (filter.value === 'all' || (filter.value === 'preferred') === !item.presetId),
  );
  const sign = direction.value === 'asc' ? 1 : -1;
  return matches.sort((a, b) => {
    const byPreference = Number(!!a.presetId) - Number(!!b.presetId);
    if (sort.value === 'preferred') return byPreference;
    if (sort.value === 'favorite') return sign * (favoriteLevel(a) - favoriteLevel(b)) || byPreference;
    const byRolls = sign * (presentations.value.get(a.id)!.total - presentations.value.get(b.id)!.total);
    return byRolls || byPreference;
  });
});

const pagination = useLibraryPagination({
  items: configurations,
  pageSize,
  page: storedPage,
  resetOn: [query, filter, favorites, sort, direction, selectedRole, () => props.characterId],
  syncOffsetOnResize: false,
});

const visible = computed(() =>
  pagination.visible.value.map(configuration => ({
    configuration,
    presentation: presentations.value.get(configuration.id)!,
  })),
);

const contextMenu = useContextMenu<AccountConfiguration>({ accountId: () => account.account.id });
watch([query, filter, favorites, sort, direction, selectedRole, () => props.characterId], () => {
  contextMenu.close({ restoreFocus: false });
});

function open(configuration: AccountConfiguration) {
  if (!(props.selectable && props.currentPresetId === configuration.presetId)) {
    emit('select', configuration.character.id, configuration.presetId);
  }
}

function openMenu(event: MouseEvent, configuration: AccountConfiguration) {
  if (!props.selectionOnly) contextMenu.openAtEvent(event, configuration);
}

function menuKey(event: KeyboardEvent, configuration: AccountConfiguration) {
  if (!props.selectionOnly) contextMenu.openAtKeyboard(event, configuration);
}

function menuAction(id: string) {
  const configuration = contextMenu.consume();
  if (!configuration) return;
  if (id === 'details') emit('select', configuration.character.id, configuration.presetId);
  if (id === 'delete') requestDelete(configuration);
  if (id === 'prefer' && configuration.presetId) {
    if (props.selectable) {
      emit('prefer', configuration.presetId);
    } else {
      try {
        account.setPreferredConfiguration(configuration.character.id, configuration.presetId, data.value?.catalog.sets ?? []);
        error.value = '';
      } catch (cause) {
        error.value = cause instanceof Error ? cause.message : '设置首选配置失败。';
      }
    }
  }
}

const deleting = ref<AccountConfiguration>();
const deletePlan = ref<ReturnType<typeof planConfigurationRemoval>>();
let deleteBaseline = '';
let deleteFocus: HTMLButtonElement | undefined;

function cancelDelete() {
  deleting.value = undefined;
  void nextTick(() => {
    if (deleteFocus?.isConnected) deleteFocus.focus();
  });
}

function requestDelete(configuration: AccountConfiguration) {
  const action = () => {
    try {
      deleteFocus = Array.from(listRoot.value?.querySelectorAll<HTMLElement>('.configuration-row') ?? [])
        .find(row => row.dataset.configurationId === configuration.id)
        ?.querySelector<HTMLButtonElement>('.configuration-open') ?? undefined;
      deletePlan.value = planConfigurationRemoval(
        account.account,
        loadouts.loadouts,
        configuration.character.id,
        configuration.presetId,
      );
      deleteBaseline = JSON.stringify([account.account, loadouts.loadouts]);
      deleting.value = configuration;
      error.value = '';
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '配置无法清除。';
    }
  };
  if (props.beforeDelete) props.beforeDelete(action);
  else action();
}

function confirmDelete() {
  const configuration = deleting.value;
  if (!configuration) return;
  try {
    if (JSON.stringify([account.account, loadouts.loadouts]) !== deleteBaseline) {
      throw new Error('资料已变化，请重新确认清除。');
    }
    const plan = planConfigurationRemoval(
      account.account,
      loadouts.loadouts,
      configuration.character.id,
      configuration.presetId,
    );
    loadouts.removeConfigurations(
      account.account.id,
      configuration.character.id,
      configuration.presetId,
      plan,
      () => {
        if (plan.accountChanged) account.commitEdit(plan.next);
      },
    );
    deleting.value = undefined;
    emit('deleted', configuration.character.id, configuration.presetId);
    void nextTick(() => listRoot.value?.querySelector<HTMLInputElement>('[aria-label="搜索角色配置"]')?.focus());
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '清除失败，原配置保持不变。';
    deleting.value = undefined;
  }
}
</script>

<template>
  <div ref="listRoot" class="character-configuration-list">
    <LibraryToolbar
      v-model="query"
      label="搜索角色配置"
      placeholder="查找角色、套装或武器…"
      :filter-count="Number(filter !== 'all') + Number(!!selectedRole) + favorites.length"
      :sorted="sort !== configurationSortDefaults.key || direction !== configurationSortDefaults.direction"
      @filter="filterOpen = true"
      @sort="sortOpen = true"
      @reset="resetConditions"
    />
    <div v-if="!selectable" class="configuration-shortcuts">
      <LibraryShortcuts
        :model-value="selectedRole ? [selectedRole] : []"
        label="按角色筛选"
        all-label="全部角色"
        kind="characters"
        @update:model-value="configState.roleId = ''"
      >
        <button
          type="button"
          class="configuration-role-picker"
          aria-label="选择角色"
          aria-haspopup="dialog"
          :aria-description="selectedCharacter?.name"
          :title="selectedCharacter?.name"
          :data-active="selectedRole || undefined"
          @click="emit('pickRole')"
        >
          <GameIcon
            v-if="selectedCharacter"
            kind="characters"
            :id="selectedCharacter.build?.character.id"
            :name="selectedCharacter.name"
            :size="24"
          />
          <span>{{ selectedCharacter?.name ?? '选择角色' }}</span>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
        </button>
      </LibraryShortcuts>
      <ArtifactDensitySwitch v-model="configState.density" class="configuration-density" />
    </div>
    <LibraryListHeader
      v-model:page="pagination.page.value"
      :pages="pagination.pages.value"
      :count="configurations.length"
      :total="allConfigurations.length"
      unit="套配置"
    />
    <div v-if="visible.length" ref="grid" class="configuration-cards" :class="{ compact: density === 'compact' }">
      <CharacterConfigurationCard
        v-for="{ configuration, presentation } in visible"
        :key="configuration.id"
        :class="{ 'equipment-slot-card': selectionOnly }"
        :data-density="selectionOnly ? 'compact' : undefined"
        :character-name="configuration.character.name"
        :build="configuration.character.build"
        :configuration-name="presentation.name"
        :truncate-name="selectable && !selectionOnly"
        :entries="presentation.entries"
        :basis="presentation.basis"
        :effective-stats="presentation.stats"
        :favorite="favoriteLevel(configuration)"
        :preferred="!configuration.presetId"
        :compact="density === 'compact'"
        :current="selectable && currentPresetId === configuration.presetId"
        :action="selectable ? 'select' : 'detail'"
        :open-label="`${selectable ? '选择' : '查看'}${configuration.character.name}${configuration.presetId ? '备选' : '首选'}配置`"
        :data-preset-id="configuration.presetId"
        :data-configuration-id="configuration.id"
        @open="open(configuration)"
        @open-keydown="menuKey($event, configuration)"
        @contextmenu.prevent="openMenu($event, configuration)"
      >
        <template v-if="selectable && !selectionOnly && configuration.presetId" #actions>
          <PreferredConfigurationButton
            :name="configuration.character.name"
            @keydown="menuKey($event, configuration)"
            @click="emit('prefer', configuration.presetId)"
          />
        </template>
      </CharacterConfigurationCard>
    </div>
    <LibraryEmptyState
      v-else
      title="还没有本地角色配置"
      filtered-title="没有匹配的配置"
      :filtered="!!allConfigurations.length"
      :create-label="selectable ? undefined : '新建角色配置'"
      @create="emit('create')"
      @clear="query = ''; resetFilters()"
    />
    <LibraryPagination v-model:page="pagination.page.value" :pages="pagination.pages.value" always position="底部" full />
    <ContextMenu
      v-if="contextMenu.menu.value"
      :x="contextMenu.menu.value.x"
      :y="contextMenu.menu.value.y"
      label="配置操作"
      :options="[
        { id: 'details', label: '查看详情' },
        {
          id: 'prefer',
          label: contextMenu.menu.value.target.presetId ? '设为首选' : '已是首选',
          disabled: !contextMenu.menu.value.target.presetId,
        },
        { id: 'delete', label: '删除', danger: true },
      ]"
      @close="contextMenu.close()"
      @select="menuAction"
    />
    <ConfirmationDialog v-if="deleting" title="清除配置？" confirm-label="确认清除" @cancel="cancelDelete" @confirm="confirmDelete">
      <p>清除「{{ deleting.character.name }}」的{{ deleting.presetId ? '这份备选' : '首选' }}配置。</p>
      <p v-if="deletePlan?.promotedId">下一份备选将接替首选。</p>
      <p>圣遗物库存与展柜信息保留。</p>
    </ConfirmationDialog>
    <WorkbenchDialog v-if="filterOpen" title="筛选角色配置" size="filter" @close="filterOpen = false">
      <FilterPanel>
        <section>
          <h3>配置类型</h3>
          <ChoiceGroup
            stretch
            v-model="filter"
            label="配置类型"
            :options="[{ value: 'all', label: '全部' }, { value: 'preferred', label: '首选' }, { value: 'alternate', label: '备选' }]"
          />
        </section>
        <section>
          <h3>收藏</h3>
          <FavoriteFilter v-model="favorites" label="配置收藏等级" />
        </section>
      </FilterPanel>
      <template #footer>
        <FilterActions flush @reset="filter = 'all'; favorites = []" @confirm="filterOpen = false" />
      </template>
    </WorkbenchDialog>
    <WorkbenchDialog v-if="sortOpen" title="配置排序" size="filter" @close="sortOpen = false">
      <SortPanel
        v-model="sort"
        v-model:direction="direction"
        :fixed-order="sort === 'preferred'"
        :options="[{ value: 'rolls', label: '有效词条数' }, { value: 'preferred', label: '首选优先' }, { value: 'favorite', label: '收藏等级' }]"
        @reset="resetSort"
        @confirm="sortOpen = false"
      />
    </WorkbenchDialog>
  </div>
</template>
