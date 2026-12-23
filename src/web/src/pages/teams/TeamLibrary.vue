<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, reactive, ref, shallowRef, watch } from 'vue';
import '../../styles/domain-account.css';
import FilterActions from '../../components/ui/FilterActions.vue';
import FilterPanel from '../../components/ui/FilterPanel.vue';
import FavoriteFilter from '../../components/library/FavoriteFilter.vue';
import TeamCard from '../../components/account/characters/TeamCard.vue';
import WorkspacePageLayout from '../../components/layout/WorkspacePageLayout.vue';
import LibraryEmptyState from '../../components/library/LibraryEmptyState.vue';
import LibraryListHeader from '../../components/library/LibraryListHeader.vue';
import LibraryPagination from '../../components/library/LibraryPagination.vue';
import LibraryToolbar from '../../components/library/LibraryToolbar.vue';
import SingleSelectPicker from '../../components/ui/SingleSelectPicker.vue';
import SortPanel from '../../components/ui/SortPanel.vue';
import WorkbenchDialog from '../../components/ui/WorkbenchDialog.vue';
import { useLibraryScroll } from '../../composables/ui/use-library-scroll';
import { useErrorToast } from '../../composables/ui/use-error-toast';
import { useLibraryPagination } from '../../composables/ui/use-library-pagination';
import { teamMemberName, teamMemberPortrait } from '../../domain/account/team-members';
import { useAccountStore } from '../../stores/account/account';
import {
  teamSortDefaults,
  useLibraryPreferencesStore,
  type TeamLibraryViewState,
} from '../../stores/library/library-preferences';
import { useSavedTeamsStore, type SavedTeam } from '../../stores/library/saved-teams';

const TeamEditorDialog = defineAsyncComponent(() => import('../../components/account/characters/TeamEditorDialog.vue'));
const props = defineProps<{ pick?: boolean; selectedId?: string }>();
const emit = defineEmits<{ inspect: [characterId: string, presetId: string]; select: [team: SavedTeam] }>();

const library = ref<InstanceType<typeof WorkspacePageLayout>>();
const saved = useSavedTeamsStore();
useErrorToast(() => saved.error, { key: 'saved-teams-error' });
const accounts = useAccountStore();
const preferences = useLibraryPreferencesStore();
const accountTeams = computed(() => saved.teamsForAccount(accounts.account.id));
const pickerView = reactive<TeamLibraryViewState>({
  query: '',
  member: '',
  favorites: [],
  order: { sort: teamSortDefaults.key, direction: teamSortDefaults.direction },
  page: 1,
});
const browse = computed(() => (props.pick ? pickerView : preferences.forAccount(accounts.account.id).teams));
const pageSize = computed(() => (props.pick ? 5 : preferences.rows.teams));
const filterOpen = ref(false);
const sortOpen = ref(false);
const sortOptions = [
  { value: teamSortDefaults.key, label: '保存顺序' },
  { value: 'name', label: '队伍名称' },
  { value: 'favorite', label: '收藏等级' },
];
const filterCount = computed(() => Number(Boolean(browse.value.member)) + browse.value.favorites.length);
const sorted = computed(() =>
  browse.value.order.sort !== teamSortDefaults.key || browse.value.order.direction !== teamSortDefaults.direction,
);
const memberOptions = computed(() => {
  const options = new Map(accountTeams.value.flatMap(team => team.project.candidate.actors.map(member => {
    const name = teamMemberName(member);
    return [name, { id: name, name, icon: teamMemberPortrait(member) }] as const;
  })));
  const selected = browse.value.member;
  if (selected && !options.has(selected)) options.set(selected, { id: selected, name: selected, icon: undefined });
  return [...options.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
});
const directionLabels = computed(() =>
  browse.value.order.sort === 'saved'
    ? { asc: '从早到晚', desc: '从晚到早' }
    : browse.value.order.sort === 'name'
      ? { asc: '名称正序', desc: '名称倒序' }
      : undefined,
);

const query = computed({
  get: () => browse.value.query,
  set: value => {
    browse.value.query = value;
  },
});

const storedPage = computed({
  get: () => browse.value.page,
  set: value => {
    browse.value.page = value;
  },
});

const matches = computed(() => {
  const term = query.value.trim().toLowerCase();
  const { member, favorites, order } = browse.value;
  const filtered = accountTeams.value.filter(team => {
    const members = team.project.candidate.actors;
    if (member && !members.some(entry => teamMemberName(entry) === member)) return false;
    if (favorites.length && !favorites.includes(String(team.favorite ?? 0))) return false;
    return team.name.toLowerCase().includes(term)
      || members.some(entry => teamMemberName(entry).toLowerCase().includes(term));
  });
  if (order.sort === 'saved') return order.direction === 'asc' ? filtered : [...filtered].reverse();
  const sign = order.direction === 'asc' ? 1 : -1;
  if (order.sort === 'favorite') {
    return filtered.sort((a, b) => sign * ((a.favorite ?? 0) - (b.favorite ?? 0)));
  }
  return filtered.sort((a, b) => sign * a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
});

const pagination = useLibraryPagination({
  items: matches,
  pageSize,
  page: storedPage,
  resetOn: [
    query,
    () => browse.value.member,
    () => browse.value.favorites,
    () => browse.value.order.sort,
    () => browse.value.order.direction,
  ],
});

function resetFilters() {
  browse.value.member = '';
  browse.value.favorites = [];
}

function changeSort(key: string) {
  if (browse.value.order.sort === key) return;
  browse.value.order.sort = key;
  browse.value.order.direction = key === 'favorite' ? 'desc' : teamSortDefaults.direction;
}

function resetSort() {
  browse.value.order.sort = teamSortDefaults.key;
  browse.value.order.direction = teamSortDefaults.direction;
}

const activeTeam = shallowRef<SavedTeam | 'new'>();
const editor = ref<InstanceType<typeof import('../../components/account/characters/TeamEditorDialog.vue')['default']>>();
useLibraryScroll(() => 'teams', !props.pick);
watch(() => accounts.account.id, () => {
  activeTeam.value = undefined;
  filterOpen.value = false;
  sortOpen.value = false;
});

function requestLeave(action: () => void) {
  if (editor.value) editor.value.requestLeave(action);
  else action();
}
defineExpose({ requestLeave });

function closeDeleted() {
  activeTeam.value = undefined;
  pagination.page.value = pagination.page.value;
  void nextTick(() =>
    library.value?.root?.querySelector<HTMLInputElement>('input[name=library-search]')?.focus({ preventScroll: true }),
  );
}
</script>

<template>
  <WorkspacePageLayout ref="library" variant="library" :bare="Boolean(pick)" class="team-library" label="队伍">
    <LibraryToolbar
      v-model="query"
      label="搜索队伍"
      placeholder="搜索队伍名或队员名…"
      :filter-count="filterCount"
      :sorted="sorted"
      @filter="filterOpen = true"
      @sort="sortOpen = true"
      @reset="resetFilters(); resetSort()"
    >
      <template #actions>
        <button type="button" class="ui-action library-primary-action" @click="activeTeam = 'new'">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>新建队伍
        </button>
      </template>
    </LibraryToolbar>
    <LibraryListHeader
      v-model:page="pagination.page.value"
      :pages="pagination.pages.value"
      :count="matches.length"
      :total="accountTeams.length"
      unit="支队伍"
    />
    <ul v-if="pagination.visible.value.length" class="team-list">
      <li v-for="team in pagination.visible.value" :key="team.id">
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
      @clear="query = ''; resetFilters()"
    />
    <LibraryPagination
      v-model:page="pagination.page.value"
      class="team-pagination"
      :pages="pagination.pages.value"
      always
      position="底部"
      full
    />

    <WorkbenchDialog v-if="filterOpen" title="筛选队伍" size="filter" @close="filterOpen = false">
      <FilterPanel>
        <section>
          <h3>包含角色</h3>
          <SingleSelectPicker
            v-model="browse.member"
            class="team-member-filter"
            label="包含角色"
            empty-label="全部角色"
            image-kind="characters"
            :options="memberOptions"
            allow-empty
            @clear="browse.member = ''"
          />
        </section>
        <section>
          <h3>收藏</h3>
          <FavoriteFilter v-model="browse.favorites" label="队伍收藏等级" />
        </section>
      </FilterPanel>
      <template #footer>
        <FilterActions flush @reset="resetFilters" @confirm="filterOpen = false" />
      </template>
    </WorkbenchDialog>
    <WorkbenchDialog v-if="sortOpen" title="队伍排序" size="filter" @close="sortOpen = false">
      <SortPanel
        :model-value="browse.order.sort"
        v-model:direction="browse.order.direction"
        :options="sortOptions"
        :direction-labels="directionLabels"
        @update:model-value="changeSort"
        @reset="resetSort"
        @confirm="sortOpen = false"
      />
    </WorkbenchDialog>
    <TeamEditorDialog
      v-if="activeTeam"
      ref="editor"
      :team="activeTeam === 'new' ? undefined : activeTeam"
      @close="activeTeam = undefined"
      @inspect="(characterId, presetId) => emit('inspect', characterId, presetId)"
      @deleted="closeDeleted"
    />
  </WorkspacePageLayout>
</template>
