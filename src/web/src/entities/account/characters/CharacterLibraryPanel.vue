<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef, watch } from 'vue';
import { storeToRefs } from 'pinia';
import type { GameCatalog } from '@leyline/game-data';
import { cloneAccount, accountSlots, type AccountCharacter } from '../model/account';
import { buildRollBasis, showcaseArtifact } from '../model/artifacts';
import {
  effectiveRollBreakdown,
  hasLocalConfiguration,
  hasCharacterInformation,
  localConfigurationComplete as configurationReady,
} from '../model/loadouts';
import { teamArtifactEntries, teamMemberName, type TeamMember } from '../model/team-members';
import { characterListGroup, releaseMetadata, compareReleaseNewest, loadAccountGameData } from '../../../shared/lib/catalog-release';
import { useAccountStore } from '../stores/account';
import { useCharacterLoadoutsStore } from '../stores/character-loadouts';
import { bindLibraryFilter, useLibraryPreferencesStore } from '../stores/library-preferences';
import { useContextMenu } from '../../../shared/overlays/use-context-menu';
import { useGridPageSize } from '../library/use-library-pagination';
import { useLibraryBrowse } from '../library/use-library-browse';
import CharacterDetailDialog from './CharacterDetailDialog.vue';
import CharacterCardPortraits from './CharacterCardPortraits.vue';
import ManualCharacterImport from './ManualCharacterImport.vue';
import CharacterLibraryTools from '../library/CharacterLibraryTools.vue';
import LibraryEmptyState from '../../../shared/workbench/LibraryEmptyState.vue';
import LibraryListHeader from '../library/LibraryListHeader.vue';
import LibraryPagination from '../library/LibraryPagination.vue';
import LibraryImportActions from '../library/LibraryImportActions.vue';
import ContextMenu from '../../../shared/overlays/ContextMenu.vue';
import ConfirmationDialog from '../../../shared/overlays/ConfirmationDialog.vue';
import UiStatusBadge from '../../../shared/ui/UiStatusBadge.vue';
import FavoriteMark from '../library/FavoriteMark.vue';

const props = defineProps<{
  pick?: boolean;
  selectedId?: string;
  pickMembers?: readonly TeamMember[];
  pickShowcase?: boolean;
}>();
const emit = defineEmits<{ select: [id: string]; showcase: [] }>();

const store = useAccountStore();
const { account, error, notice } = storeToRefs(store);
const loadouts = useCharacterLoadoutsStore();
const preferences = useLibraryPreferencesStore();
const pickMode = Boolean(props.pick);
const characterState = computed(() => preferences.forAccount(account.value.id).characters);
const orderState = computed(() => characterState.value.order);

const characterId = bindLibraryFilter(characterState, 'selectedId', pickMode, '');
const query = bindLibraryFilter(characterState, 'query', pickMode, '');
const elementFilter = bindLibraryFilter(characterState, 'elements', pickMode, []);
const weaponFilter = bindLibraryFilter(characterState, 'weapons', pickMode, []);
const rarityFilter = bindLibraryFilter(characterState, 'rarities', pickMode, []);
const favoriteFilter = bindLibraryFilter(characterState, 'favorites', pickMode, []);
const sort = bindLibraryFilter(orderState, 'sort', pickMode, 'release');
const sortDirection = bindLibraryFilter(orderState, 'direction', pickMode, 'desc');
const storedPage = bindLibraryFilter(characterState, 'page', pickMode, 1);

const listRoot = ref<HTMLElement>();
const characterGrid = ref<HTMLElement>();
const characterDensity = ref<'relaxed' | 'compact'>('relaxed');
const characterRows = computed(() => ({
  relaxed: preferences.rows.characters,
  compact: preferences.rows.characters,
}));
const characterPageSize = useGridPageSize(characterGrid, characterDensity, characterRows);
const inventoryIndex = computed(() =>
  new Map(account.value.artifacts.map((item, index) => [item.id, { item, index }])),
);

const characterMenu = useContextMenu<string>({
  accountId: () => account.value.id,
  keyboardOffset: 24,
});
const deleteCharacterId = ref('');
let deleteCharacterBaseline = '';
const deletingCharacter = computed(() =>
  account.value.characters.find(item => item.id === deleteCharacterId.value),
);

function openCharacterMenu(event: MouseEvent, id: string) {
  if (props.pick) return;
  characterMenu.openAtEvent(event, id);
}

function openCharacterMenuKey(event: KeyboardEvent, id: string) {
  if (props.pick) return;
  characterMenu.openAtKeyboard(event, id);
}

function characterMenuAction(action: string) {
  const selected = characterMenu.consume();
  if (!selected) return;
  if (action === 'details') {
    openCharacter(selected);
  } else {
    deleteCharacterId.value = selected;
    deleteCharacterBaseline = JSON.stringify(account.value);
  }
}

function deleteCharacter() {
  const target = deletingCharacter.value;
  if (!target) return;
  try {
    if (JSON.stringify(account.value) !== deleteCharacterBaseline) {
      throw new Error('账号已变化，请重新核对后删除。');
    }
    const next = cloneAccount(account.value);
    next.characters = next.characters.filter(item => item.id !== target.id);
    loadouts.removeCharacter(account.value.id, target.id, () => store.commitEdit(next));
    if (characterId.value === target.id) characterId.value = '';
    deleteCharacterId.value = '';
    error.value = '';
    notice.value = `已彻底删除「${target.name}」，圣遗物保留在库中。`;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '角色未删除。';
    deleteCharacterId.value = '';
  }
}

const creating = ref(false);
const detail = shallowRef<{ id: string; presetId: string }>();
const editor = ref<InstanceType<typeof CharacterDetailDialog>>();
const manual = ref<InstanceType<typeof ManualCharacterImport>>();

function openCharacter(id: string, presetId = '') {
  characterId.value = id;
  detail.value = { id, presetId };
}

function closeCharacter() {
  detail.value = undefined;
}

function requestLeave(action: () => void) {
  const current = editor.value ?? manual.value;
  if (current) current.requestLeave(action);
  else action();
}

watch(
  () => account.value.id,
  () => {
    deleteCharacterId.value = '';
    closeCharacter();
    creating.value = false;
  },
);

const catalog = shallowRef<GameCatalog>();
onMounted(async () => {
  try {
    catalog.value = (await loadAccountGameData()).catalog;
  } catch {
    error.value = '目录加载失败，角色资料仍保留。';
  }
});

const sortOptions = [
  { value: 'release', label: '实装版本' },
  { value: 'favorite', label: '收藏等级' },
  { value: 'name', label: '名称' },
  { value: 'level', label: '等级' },
  { value: 'constellation', label: '命座' },
  { value: 'rolls', label: '有效词条数' },
];

const metadata = (entry: AccountCharacter) =>
  entry.build?.character.identity ?? catalog.value?.characters.find(item => item.name === entry.name);

const characterRelease = (entry: AccountCharacter) =>
  releaseMetadata('characters', entry.build?.character.id, entry.name);

function inventoryEquipment(entry: AccountCharacter) {
  return Object.values(entry.equipment)
    .flatMap(id => inventoryIndex.value.get(id) ?? [])
    .sort((a, b) => a.index - b.index)
    .map(({ item }) => item);
}

function roleRolls(entry: AccountCharacter) {
  const stats = loadouts.effectiveStats(account.value.id, entry.id, entry.name);
  const items = props.pickMembers || props.pickShowcase
    ? teamArtifactEntries(entry.build).flatMap(slot => slot.item ?? [])
    : inventoryEquipment(entry);
  const basisBuild = Object.values(entry.equipment).some(Boolean)
    ? entry.build
    : (entry.showcase?.build ?? entry.build);
  return effectiveRollBreakdown(items, buildRollBasis(basisBuild))
    .filter(group => group.members.some(stat => stats.includes(stat)))
    .reduce((sum, row) => sum + (row.value ?? 0), 0);
}

const availableCharacters = computed(() => {
  const characters: AccountCharacter[] = props.pickMembers?.map(member => ({
    id: member.id,
    name: teamMemberName(member),
    attack: 0,
    weapon: member.build?.weapon?.name ?? '',
    equipment: {},
    build: member.build,
  })) ?? (props.pickShowcase
    ? account.value.characters.flatMap(entry =>
      entry.showcase ? [{ ...entry, equipment: {}, build: entry.showcase.build }] : [],
    )
    : account.value.characters);
  if (props.pickMembers) return characters;
  return characters.filter(entry =>
    hasCharacterInformation(entry)
    || loadouts.loadouts.some(item =>
      item.accountId === account.value.id
      && item.characterId === entry.id
      && hasLocalConfiguration(item.snapshot.characters[0]),
    ),
  );
});

const visibleCharacters = computed(() => {
  const term = query.value.trim();
  const items = availableCharacters.value.filter(entry => {
    const meta = metadata(entry);
    const matchesFav = !favoriteFilter.value.length
      || favoriteFilter.value.includes(String(loadouts.favoriteLevel(account.value.id, entry.id)));
    const matchesElement = !elementFilter.value.length || Boolean(meta && elementFilter.value.includes(meta.element));
    const matchesRarity = !rarityFilter.value.length
      || rarityFilter.value.includes(String(characterRelease(entry)?.rarity));
    const matchesWeapon = !weaponFilter.value.length || Boolean(meta && weaponFilter.value.includes(meta.weaponType));
    return matchesFav && entry.name.includes(term) && matchesElement && matchesRarity && matchesWeapon;
  });
  const sign = sortDirection.value === 'desc' ? 1 : -1;
  return items.sort((a, b) => {
    const idA = a.build?.character.id ?? catalog.value?.characters.find(item => item.name === a.name)?.id;
    const idB = b.build?.character.id ?? catalog.value?.characters.find(item => item.name === b.name)?.id;
    const groupDiff = characterListGroup(idA) - characterListGroup(idB);
    if (groupDiff) return groupDiff;
    let orderDiff = 0;
    if (sort.value === 'favorite') {
      orderDiff = loadouts.favoriteLevel(account.value.id, b.id) - loadouts.favoriteLevel(account.value.id, a.id);
    } else if (sort.value === 'release') {
      orderDiff = compareReleaseNewest(characterRelease(a), characterRelease(b));
    } else if (sort.value === 'level') {
      orderDiff = (b.build?.level ?? -1) - (a.build?.level ?? -1);
    } else if (sort.value === 'constellation') {
      orderDiff = (b.build?.constellation ?? -1) - (a.build?.constellation ?? -1);
    } else if (sort.value === 'rolls') {
      orderDiff = roleRolls(b) - roleRolls(a);
    } else if (sort.value === 'name') {
      orderDiff = b.name.localeCompare(a.name, 'zh-CN');
    }
    return sign * orderDiff || a.name.localeCompare(b.name, 'zh-CN');
  });
});

const browse = useLibraryBrowse({
  items: visibleCharacters,
  pageSize: characterPageSize,
  page: storedPage,
  query,
  sort,
  direction: sortDirection,
  defaultSort: { key: 'release', direction: 'desc' },
  filterCount: () =>
    elementFilter.value.length + weaponFilter.value.length + rarityFilter.value.length + favoriteFilter.value.length,
  resetFilters,
  resetOn: pickMode ? [] : [query, elementFilter, weaponFilter, rarityFilter, favoriteFilter, sort, sortDirection],
  accountId: () => account.value.id,
  anchor: listRoot,
});

const galleryEntries = computed(() => {
  const slice = props.pick ? visibleCharacters.value : browse.pagination.visible.value;
  return slice.map(entry => ({
    ...entry,
    presetId: '',
    galleryKey: entry.id,
    ready: props.pickMembers || props.pickShowcase
      ? entry.build?.artifacts.length === accountSlots.length
      : configurationReady(account.value, entry),
    artifacts: props.pickMembers || props.pickShowcase
      ? teamArtifactEntries(entry.build).flatMap(slot => slot.item ?? [])
      : Object.keys(entry.equipment).length
        ? inventoryEquipment(entry)
        : accountSlots.flatMap(slot => showcaseArtifact(entry, slot) ?? []),
  }));
});

function openGallery(entry: { id: string; presetId: string }) {
  if (props.pick) emit('select', entry.id);
  else openCharacter(entry.id, entry.presetId);
}

function resetFilters() {
  elementFilter.value = [];
  weaponFilter.value = [];
  rarityFilter.value = [];
  favoriteFilter.value = [];
}

function showImportedCharacter(id: string) {
  browse.clearSearchAndFilters();
  characterId.value = id;
  void nextTick(() => {
    const index = visibleCharacters.value.findIndex(entry => entry.id === id);
    if (index >= 0) browse.pagination.page.value = Math.floor(index / characterPageSize.value) + 1;
  });
}

function badgeDescription(ready: boolean) {
  if (props.pickShowcase || props.pickMembers) {
    return ready ? '配装快照的培养资料和五件圣遗物齐全' : '配装快照的培养资料或圣遗物尚未齐全';
  }
  return ready ? '培养资料与五个部位的本地实物配置齐全' : '本地培养资料或五个部位的实物配置尚未齐全';
}

function badgeAccessibleName(ready: boolean) {
  const prefix = props.pickShowcase ? '展柜配置' : props.pickMembers ? '队员配置' : '本地配置';
  return `${prefix}${ready ? '就绪' : '缺失'}`;
}

defineExpose({ requestLeave, showImportedCharacter });
</script>

<template>
  <div ref="listRoot" class="character-library-list">
    <CharacterLibraryTools
      v-model:query="query"
      v-model:elements="elementFilter"
      v-model:weapons="weaponFilter"
      v-model:rarities="rarityFilter"
      v-model:favorites="favoriteFilter"
      v-model:sort="sort"
      v-model:direction="sortDirection"
      v-model:filter-open="browse.filterOpen.value"
      v-model:sort-open="browse.sortOpen.value"
      :filter-count="browse.filterCount.value"
      :sorted="browse.isSorted.value"
      label="搜索账号角色"
      :sort-options="sortOptions"
      @reset-filters="browse.clearFilters"
      @reset-sort="browse.resetSort"
      @reset="browse.clearConditions"
    >
      <template v-if="!props.pick" #actions>
        <LibraryImportActions :mona="false" showcase @showcase="emit('showcase')" @create="creating = true" />
      </template>
    </CharacterLibraryTools>

    <LibraryListHeader
      v-if="!props.pick"
      v-model:page="browse.pagination.page.value"
      :pages="browse.pagination.pages.value"
      :count="visibleCharacters.length"
      :total="availableCharacters.length"
      unit="名角色"
    />
    <div v-if="galleryEntries.length" ref="characterGrid" class="character-cards">
      <button
        v-for="entry in galleryEntries"
        :key="entry.galleryKey"
        type="button"
        class="character-card"
        data-testid="character-card"
        :data-density="pick ? 'compact' : undefined"
        :data-current="pick && selectedId === entry.id"
        :data-card-action="pick ? 'select' : 'detail'"
        :class="{
          'equipment-slot-card': pick,
          selected: props.pick
            ? props.selectedId === entry.id
            : characterId === entry.id && (detail?.presetId ?? '') === entry.presetId,
        }"
        :aria-label="props.pick ? `选择${entry.name}` : `查看${entry.name}详情`"
        @click="openGallery(entry)"
        @contextmenu="openCharacterMenu($event, entry.id)"
        @keydown="openCharacterMenuKey($event, entry.id)"
      >
        <span class="character-card-header">
          <span class="character-card-status">
            <UiStatusBadge
              :label="entry.ready ? '就绪' : '缺失'"
              :state="entry.ready ? 'complete' : 'missing'"
              :description="badgeDescription(entry.ready)"
              :accessible-name="badgeAccessibleName(entry.ready)"
            />
            <UiStatusBadge
              v-if="entry.showcase"
              label="展柜"
              tone="special"
              state="complete"
              description="有独立展柜快照"
              accessible-name="有展柜信息"
            />
          </span>
          <strong>{{ entry.name }}</strong>
          <span
            v-if="loadouts.favoriteLevel(account.id, entry.id)"
            class="card-favorite"
            :aria-label="`${loadouts.favoriteLevel(account.id, entry.id)}级收藏`"
          >
            <FavoriteMark :level="loadouts.favoriteLevel(account.id, entry.id)" />
          </span>
        </span>
        <CharacterCardPortraits :build="entry.build" :name="entry.name" :artifacts="entry.artifacts" />
      </button>
    </div>
    <LibraryEmptyState
      v-if="!visibleCharacters.length && pickMembers"
      title="没有符合条件的队员"
      action="清除搜索与筛选"
      @action="browse.clearSearchAndFilters"
    />
    <LibraryEmptyState
      v-else-if="!visibleCharacters.length"
      title="角色库还是空的"
      filtered-title="没有符合条件的角色"
      :filtered="!!availableCharacters.length"
      create-label="手动添加角色"
      @create="creating = true"
      @clear="browse.clearSearchAndFilters"
    />
    <LibraryPagination
      v-if="!props.pick"
      v-model:page="browse.pagination.page.value"
      :pages="browse.pagination.pages.value"
      always
      position="底部"
      full
    />
  </div>
  <ContextMenu
    v-if="characterMenu.menu.value && !props.pick"
    :x="characterMenu.menu.value.x"
    :y="characterMenu.menu.value.y"
    label="角色操作"
    :options="[{ id: 'details', label: '查看详情' }, { id: 'delete', label: '彻底删除', danger: true }]"
    @close="characterMenu.closeMenu()"
    @select="characterMenuAction"
  />
  <ConfirmationDialog
    v-if="deletingCharacter"
    title="彻底删除角色？"
    confirm-label="彻底删除"
    @cancel="deleteCharacterId = ''"
    @confirm="deleteCharacter"
  >
    <p>清除「{{ deletingCharacter.name }}」的本地、展柜、全部配装和收藏。</p>
    <p>圣遗物保留在库中。</p>
  </ConfirmationDialog>
  <ManualCharacterImport v-if="creating" ref="manual" @saved="openCharacter" @close="creating = false" />
  <CharacterDetailDialog
    v-if="detail"
    ref="editor"
    :key="detail.id"
    :character-id="detail.id"
    :preset-id="detail.presetId"
    @close="closeCharacter"
  />
</template>
