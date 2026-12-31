<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, reactive, ref, shallowRef, watch } from 'vue';
import FavoriteFilter from '../../account/library/FavoriteFilter.vue';
import LibraryFilterDialog from '../../../shared/workbench/LibraryFilterDialog.vue';
import LibraryRoleFilter from '../../account/library/LibraryRoleFilter.vue';
import TeamCard from './TeamCard.vue';
import LibraryEmptyState from '../../../shared/workbench/LibraryEmptyState.vue';
import LibraryListHeader from '../../account/library/LibraryListHeader.vue';
import LibraryPagination from '../../account/library/LibraryPagination.vue';
import LibraryToolbar from '../../../shared/workbench/LibraryToolbar.vue';
import SortPanel from '../../../shared/workbench/SortPanel.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import { useErrorToast } from '../../../shared/overlays/use-error-toast';
import { useLibraryBrowse } from '../../account/library/use-library-browse';
import { useGridPageSize } from '../../account/library/use-library-pagination';
import { teamMemberName } from '../../account/model/team-members';
import { useAccountStore } from '../../account/stores/account';
import {
  teamSortDefaults,
  useLibraryPreferencesStore,
  type TeamLibraryViewState,
} from '../../account/stores/library-preferences';
import { useSavedTeamsStore, type SavedTeam } from '../../account/stores/saved-teams';

const TeamEditorDialog = defineAsyncComponent(() => import('./TeamEditorDialog.vue'));
const props = defineProps<{ pick?: boolean; selectedId?: string }>();
const emit = defineEmits<{ inspect: [characterId: string, presetId: string]; select: [team: SavedTeam] }>();

const toolbar = ref<InstanceType<typeof LibraryToolbar>>();
const teamList = ref<HTMLElement>();
const saved = useSavedTeamsStore();
useErrorToast(() => saved.error, { key: 'saved-teams-error' });
const accounts = useAccountStore();
const preferences = useLibraryPreferencesStore();
const accountTeams = computed(() => saved.teamsForAccount(accounts.account.id));
const pickerView = reactive<TeamLibraryViewState>({
  query: '',
  members: [],
  favorites: [],
  order: { sort: teamSortDefaults.key, direction: teamSortDefaults.direction },
  page: 1,
});
const viewState = computed(() => (props.pick ? pickerView : preferences.forAccount(accounts.account.id).teams));
const teamDensity = ref<'compact'>('compact');
const teamRows = computed(() => ({
  relaxed: props.pick ? 5 : preferences.rows.teams,
  compact: props.pick ? 5 : preferences.rows.teams,
}));
const pageSize = useGridPageSize(teamList, teamDensity, teamRows);
const sortOptions = [
  { value: teamSortDefaults.key, label: '保存顺序' },
  { value: 'name', label: '队伍名称' },
  { value: 'favorite', label: '收藏等级' },
];
const directionLabels = computed(() =>
  viewState.value.order.sort === 'saved'
    ? { asc: '从早到晚', desc: '从晚到早' }
    : viewState.value.order.sort === 'name'
      ? { asc: '名称正序', desc: '名称倒序' }
      : undefined,
);

const query = computed({
  get: () => viewState.value.query,
  set: value => {
    viewState.value.query = value;
  },
});

const sort = computed({
  get: () => viewState.value.order.sort,
  set: value => {
    viewState.value.order.sort = value;
  },
});

const direction = computed({
  get: () => viewState.value.order.direction,
  set: value => {
    viewState.value.order.direction = value;
  },
});

const storedPage = computed({
  get: () => viewState.value.page,
  set: value => {
    viewState.value.page = value;
  },
});

const matches = computed(() => {
  const term = query.value.trim().toLowerCase();
  const { members: selectedMembers, favorites, order } = viewState.value;
  const filtered = accountTeams.value
    .map((team, index) => ({ team, index }))
    .filter(({ team }) => {
      const actors = team.project.candidate.actors;
      if (selectedMembers.length && !actors.some(entry => selectedMembers.includes(teamMemberName(entry)))) return false;
      if (favorites.length && !favorites.includes(String(team.favorite ?? 0))) return false;
      return team.name.toLowerCase().includes(term)
        || actors.some(entry => teamMemberName(entry).toLowerCase().includes(term));
    });
  if (order.sort === 'saved') {
    const list = order.direction === 'asc' ? filtered : [...filtered].reverse();
    return list.map(entry => entry.team);
  }
  const sign = order.direction === 'asc' ? 1 : -1;
  if (order.sort === 'favorite') {
    return filtered
      .sort((a, b) => sign * ((a.team.favorite ?? 0) - (b.team.favorite ?? 0)) || b.index - a.index)
      .map(entry => entry.team);
  }
  return filtered
    .sort((a, b) =>
      sign * a.team.name.localeCompare(b.team.name, 'zh-CN', { numeric: true })
      || (b.team.favorite ?? 0) - (a.team.favorite ?? 0)
      || b.index - a.index,
    )
    .map(entry => entry.team);
});

const browse = useLibraryBrowse({
  items: matches,
  pageSize,
  page: storedPage,
  query,
  sort,
  direction,
  defaultSort: teamSortDefaults,
  filterCount: () => viewState.value.members.length + viewState.value.favorites.length,
  resetFilters: () => {
    viewState.value.members = [];
    viewState.value.favorites = [];
  },
  resetOn: [
    query,
    () => viewState.value.members,
    () => viewState.value.favorites,
    sort,
    direction,
  ],
  accountId: () => accounts.account.id,
  anchor: () => (toolbar.value?.$el instanceof HTMLElement ? toolbar.value.$el : undefined),
});

function changeSort(key: string) {
  if (sort.value === key) return;
  sort.value = key;
  direction.value = key === 'name' ? 'asc' : 'desc';
}

const activeTeam = shallowRef<SavedTeam | 'new'>();
const editor = ref<InstanceType<typeof import('./TeamEditorDialog.vue')['default']>>();
watch(() => accounts.account.id, () => {
  activeTeam.value = undefined;
});

function requestLeave(action: () => void) {
  if (editor.value) editor.value.requestLeave(action);
  else action();
}
defineExpose({ requestLeave });

function closeDeleted() {
  activeTeam.value = undefined;
  void nextTick(() => toolbar.value?.focusSearch());
}
</script>

<template>
  <LibraryToolbar
    ref="toolbar"
    v-model="query"
    label="搜索队伍"
    placeholder="搜索队伍名或队员名…"
    :filter-count="browse.filterCount.value"
    :sorted="browse.isSorted.value"
    @filter="browse.openFilters"
    @sort="browse.openSort"
    @reset="browse.clearConditions"
  >
    <template #actions>
      <UiButton class="library-primary-action" @click="activeTeam = 'new'">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>新建队伍
      </UiButton>
    </template>
  </LibraryToolbar>
  <LibraryRoleFilter
    v-if="!pick"
    v-model="viewState.members"
    label="按包含角色筛选"
    only-local-configs
  />
  <LibraryListHeader
    v-model:page="browse.pagination.page.value"
    :pages="browse.pagination.pages.value"
    :count="matches.length"
    :total="accountTeams.length"
    unit="支队伍"
  />
  <ul v-if="browse.pagination.visible.value.length" ref="teamList" class="ui-plain-list team-list">
    <li v-for="team in browse.pagination.visible.value" :key="team.id">
      <TeamCard
        :class="{ 'equipment-slot-card': pick }"
        :data-density="pick ? 'compact' : undefined"
        :data-current="pick && team.id === selectedId"
        :action="pick ? 'select' : 'detail'"
        :name="team.name"
        :members="team.project.candidate.actors"
        :favorite="team.favorite"
        :selected="pick && team.id === selectedId"
        :data-team-id="team.id"
        :aria-label="`${pick ? '选择' : '查看'}队伍 ${team.name}`"
        @click="pick ? emit('select', team) : activeTeam = team"
      />
    </li>
  </ul>
  <LibraryEmptyState
    v-else
    title="还没有保存的队伍"
    filtered-title="没有匹配的队伍"
    :filtered="!!accountTeams.length"
    create-label="新建队伍"
    @create="activeTeam = 'new'"
    @clear="browse.clearSearchAndFilters"
  />
  <LibraryPagination
    v-model:page="browse.pagination.page.value"
    :pages="browse.pagination.pages.value"
    always
    position="底部"
    full
  />

  <LibraryFilterDialog v-if="browse.filterOpen.value" title="筛选队伍" @reset="browse.clearFilters" @close="browse.closeFilters">
    <section>
      <h3>收藏</h3>
      <FavoriteFilter v-model="viewState.favorites" label="队伍收藏等级" />
    </section>
  </LibraryFilterDialog>
  <LibraryFilterDialog v-if="browse.sortOpen.value" title="队伍排序" :footer="false" @close="browse.closeSort">
    <SortPanel
      :model-value="sort"
      v-model:direction="direction"
      :options="sortOptions"
      :direction-labels="directionLabels"
      @update:model-value="changeSort"
      @reset="browse.resetSort"
      @confirm="browse.closeSort"
    />
  </LibraryFilterDialog>
  <TeamEditorDialog
    v-if="activeTeam"
    ref="editor"
    :team="activeTeam === 'new' ? undefined : activeTeam"
    @close="activeTeam = undefined"
    @inspect="(characterId, presetId) => emit('inspect', characterId, presetId)"
    @deleted="closeDeleted"
  />
</template>
