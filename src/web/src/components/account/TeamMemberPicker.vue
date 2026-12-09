<script setup lang="ts">
import { computed, defineAsyncComponent, ref, shallowRef, watch } from 'vue';
import type { Build, StatKey } from '@leyline/schema';
import ChoiceGroup from '../ui/ChoiceGroup.vue';
import WorkbenchDialog from '../ui/WorkbenchDialog.vue';
import { cloneAccount, type LocalAccount } from '../../domain/account/account';
import { hasLocalConfiguration } from '../../domain/account/account-configurations';
import { defaultEffectiveStats } from '../../domain/account/character-loadout-name';
import { resolveSnapshotDraftBuild } from '../../domain/calculator';
import { useAccountStore } from '../../stores/account';
import { useCharacterLoadoutsStore } from '../../stores/character-loadouts';

const CharacterCatalogBrowser = defineAsyncComponent(() => import('../library/CharacterCatalogBrowser.vue'));
const CharacterDetailDialog = defineAsyncComponent(() => import('../../pages/characters/CharacterDetailDialog.vue'));
const ManualCharacterImport = defineAsyncComponent(() => import('../../pages/imports/ManualCharacterImport.vue'));
const CharacterConfigurationList = defineAsyncComponent(() => import('../../pages/characters/CharacterConfigurationList.vue'));

export type TeamMemberSource = 'local' | 'catalog';

const props = defineProps<{
  occupiedName?: string;
  characterId?: string;
  occupiedCharacterIds: readonly string[];
  error?: string;
  detachedCatalog?: boolean;
}>();

const emit = defineEmits<{
  select: [characterId: string, presetId: string, source?: TeamMemberSource];
  selectDetached: [build: Build, name: string, source?: TeamMemberSource];
  remove: [];
  close: [];
  clearError: [];
}>();

const accounts = useAccountStore();
const loadouts = useCharacterLoadoutsStore();

const sourceChoices = [
  { value: 'local', label: '本地' },
  { value: 'catalog', label: '全部角色' },
];

const memberSource = ref<TeamMemberSource>();
const catalogCharacter = shallowRef<{ id: string; name: string }>();
const detachedCatalogSession = shallowRef<{
  character: { id: string; name: string };
  characterId: string;
  snapshot: LocalAccount;
  linked: boolean;
}>();
const localError = ref('');

const displayError = computed(() => localError.value || props.error || '');

function defaultSource(): TeamMemberSource {
  const account = accounts.account;
  const local = account.characters.some(hasLocalConfiguration)
    || loadouts.loadouts.some(entry => entry.accountId === account.id);
  return local ? 'local' : 'catalog';
}

watch(
  () => [props.occupiedName, props.characterId] as const,
  ([occupiedName]) => {
    localError.value = '';
    catalogCharacter.value = undefined;
    detachedCatalogSession.value = undefined;
    memberSource.value = occupiedName ? undefined : defaultSource();
  },
  { immediate: true },
);

function openMemberBrowser() {
  localError.value = '';
  emit('clearError');
  memberSource.value = defaultSource();
}

function changeSource(source: unknown) {
  if (source !== 'local' && source !== 'catalog') return;
  localError.value = '';
  emit('clearError');
  memberSource.value = source;
}

function configureCharacter(entry: { id: string; name: string }) {
  if (props.occupiedCharacterIds.includes(entry.id)) {
    localError.value = '队伍已经有这位角色。';
    return;
  }
  localError.value = '';
  emit('clearError');
  if (props.detachedCatalog) {
    const owner = accounts.account;
    const existing = owner.characters.find(member => {
      const identity = member.build?.character.id ?? member.showcase?.build.character.id;
      return identity ? identity === entry.id : member.name === entry.name;
    });
    const characterId = existing?.id ?? crypto.randomUUID();
    const snapshot = cloneAccount(owner);
    if (!existing) {
      snapshot.characters.push({ id: characterId, name: entry.name, attack: 0, weapon: '', equipment: {} });
    }
    detachedCatalogSession.value = { character: entry, characterId, snapshot, linked: Boolean(existing?.build) };
    return;
  }
  catalogCharacter.value = entry;
}

async function applyDetachedCatalogDraft(draft: LocalAccount, _stats: readonly StatKey[]) {
  const session = detachedCatalogSession.value;
  const owner = accounts.account;
  if (!session) throw new Error('请重新选择游戏角色。');
  const build = await resolveSnapshotDraftBuild(draft, session.snapshot, session.characterId, owner);
  if (session !== detachedCatalogSession.value || owner !== accounts.account) {
    throw new Error('编辑对象已变化，未保存。');
  }
  const src = memberSource.value;
  detachedCatalogSession.value = undefined;
  emit('selectDetached', build, build.character.identity.name, src);
}

function handleDetachedCatalogSaved(characterId: string, presetId: string) {
  const src = memberSource.value;
  detachedCatalogSession.value = undefined;
  emit('select', characterId, presetId, src);
}

function closeMemberBrowser() {
  memberSource.value = undefined;
  catalogCharacter.value = undefined;
  detachedCatalogSession.value = undefined;
  localError.value = '';
  emit('clearError');
  if (!props.occupiedName) emit('close');
}

function handleSelect(characterId: string, presetId = '') {
  localError.value = '';
  emit('select', characterId, presetId, memberSource.value);
}

defineExpose({
  currentSource: () => memberSource.value,
});
</script>

<template>
  <WorkbenchDialog
    v-if="occupiedName"
    class="team-configuration-picker"
    title="选择角色配置"
    center-title
    @close="emit('close')"
  >
    <template #header-leading>
      <button type="button" class="ui-action soft member-switch" data-size="md" data-accent="hydro" @click="openMemberBrowser">
        切换其他角色
      </button>
      <button type="button" class="ui-action soft" data-size="md" data-accent="pyro" @click="emit('remove')">
        移除队员
      </button>
    </template>
    <p v-if="displayError && !memberSource" class="team-pick-error" role="alert">{{ displayError }}</p>
    <CharacterConfigurationList
      v-if="characterId"
      :character-id="characterId"
      selectable
      selection-only
      @select="handleSelect"
    />
    <p v-else>当前账号没有{{ occupiedName }}的配置。</p>
  </WorkbenchDialog>

  <WorkbenchDialog
    v-if="memberSource"
    title="选择队员"
    center-title
    @close="closeMemberBrowser"
  >
    <template #header-leading>
      <ChoiceGroup
        joined
        small
        tone="hydro"
        label="角色资料来源"
        :model-value="memberSource"
        :options="sourceChoices"
        @update:model-value="changeSource"
      />
    </template>
    <p v-if="displayError" class="team-pick-error" role="alert">{{ displayError }}</p>
    <KeepAlive>
      <CharacterCatalogBrowser v-if="memberSource === 'catalog'" @select="configureCharacter" />
      <CharacterConfigurationList v-else selectable selection-only @select="handleSelect" />
    </KeepAlive>
    <CharacterDetailDialog
      v-if="detachedCatalogSession"
      :key="detachedCatalogSession.characterId"
      :character-id="detachedCatalogSession.characterId"
      :catalog-character="detachedCatalogSession.character"
      :detached="{
        account: detachedCatalogSession.snapshot,
        effectiveStats: defaultEffectiveStats(detachedCatalogSession.character.name),
        linked: detachedCatalogSession.linked,
        apply: applyDetachedCatalogDraft,
      }"
      @back="detachedCatalogSession = undefined"
      @close="detachedCatalogSession = undefined"
      @configuration-saved="handleDetachedCatalogSaved"
    />
    <ManualCharacterImport
      v-else-if="catalogCharacter"
      :initial-character="catalogCharacter"
      select-on-save
      @saved="handleSelect"
      @close="catalogCharacter = undefined"
    />
  </WorkbenchDialog>
</template>

<style scoped>
.team-pick-error {
  padding-bottom: 8px;
}

@media (max-width: 850px) {
  .team-configuration-picker > :deep(header) {
    grid-template-columns: minmax(max-content, 1fr) minmax(0, max-content) minmax(var(--control-height-md), 1fr);
  }

  .team-configuration-picker > :deep(header .dialog-leading) {
    grid-column: 1;
    grid-row: 1;
    flex-wrap: nowrap;
  }
}

@media (max-width: 480px) {
  .team-configuration-picker {
    width: calc(100vw - 16px);
    max-width: calc(100vw - 16px);
  }

  .team-configuration-picker > :deep(header) {
    grid-template-columns: max-content minmax(0, 1fr) var(--control-height-md);
    padding: 8px;
    gap: 4px;
  }

  .team-configuration-picker > :deep(header .dialog-leading) {
    gap: 4px;
  }

  .team-configuration-picker > :deep(header .dialog-leading button) {
    padding-inline: 5px;
  }
}
</style>
