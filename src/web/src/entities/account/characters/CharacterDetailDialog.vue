<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, toRaw, watch } from 'vue';
import { storeToRefs } from 'pinia';
import type { StatKey } from '@leyline/schema';
import type { GameCatalog } from '@leyline/game-data';
import {
  cloneAccount, parseAccount, accountSlots, equipArtifact,
  type AccountSlot, type AccountCharacter, type AccountArtifact, type LocalAccount,
} from '../model/account';
import {
  hasLocalConfiguration,
  planClearedConfiguration,
  effectiveStatGroups,
  characterLoadoutName,
  equipmentConfigurationLabel,
  displaySnapshotArtifact,
  relinkSnapshotInventory,
} from '../model/loadouts';
import { artifactValueSignature, buildRollBasis, showcaseArtifact } from '../model/artifacts';
import { markAccountDefinitionsRaw, useAccountStore } from '../stores/account';
import { localDataErrorLabel } from '../../../shared/lib/workbench-labels';
import { loadAccountGameData } from '../../../shared/lib/catalog-release';
import CharacterCombinationDialogs from './CharacterCombinationDialogs.vue';
import CharacterDetailBuildSections from './CharacterDetailBuildSections.vue';
import CharacterDetailConfigDialogs from './CharacterDetailConfigDialogs.vue';
import CharacterDetailEquipmentDialogs from './CharacterDetailEquipmentDialogs.vue';
import FavoriteControl from '../library/FavoriteControl.vue';
import PreferredConfigurationButton from './PreferredConfigurationButton.vue';
import CharacterDetailHeaderTools from './CharacterDetailHeaderTools.vue';
import { unwrapReactivePlain } from '../../../shared/lib/clone-reactive';
import OverlayDialog from '../../../shared/overlays/OverlayDialog.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import UnsavedChangesDialog from '../../../shared/overlays/UnsavedChangesDialog.vue';
import CharacterForm from './CharacterForm.vue';
import { useUnsavedChanges } from '../../../shared/overlays/use-unsaved-changes';
import { useErrorToast } from '../../../shared/overlays/use-error-toast';
import { useToastStore } from '../../../shared/overlays/toast-store';
import { useCharacterLoadoutsStore, type CharacterLoadout } from '../stores/character-loadouts';

const props = defineProps<{
  characterId: string;
  presetId?: string;
  configurationDetail?: boolean;
  catalogCharacter?: { id: string; name: string };
  selectOnSave?: boolean;
  complete?: boolean;
  detached?: {
    account: LocalAccount;
    effectiveStats: readonly StatKey[];
    linked?: boolean;
    apply: (draft: LocalAccount, stats: readonly StatKey[]) => Promise<void>;
  };
}>();
const emit = defineEmits<{ close: []; back: []; saved: [id: string]; configurationSaved: [id: string, presetId: string] }>();
const store = useAccountStore();
const { account } = storeToRefs(store);
const characterId = computed(() => props.characterId);
const loadouts = useCharacterLoadoutsStore();
const toast = useToastStore();
const catalog = shallowRef<GameCatalog>();
onMounted(async () => {
  try { catalog.value = (await loadAccountGameData()).catalog; }
  catch { detailError.value = '目录加载失败。'; }
});

const draftAccount = ref<LocalAccount>();
const editingAccount = computed(() => draftAccount.value ?? account.value);
const character = computed(() => editingAccount.value.characters.find(entry => entry.id === characterId.value));
const characterForm = ref<InstanceType<typeof CharacterForm>>();
const headerTools = ref<InstanceType<typeof CharacterDetailHeaderTools>>();
const equipmentDialogs = ref<InstanceType<typeof CharacterDetailEquipmentDialogs>>();
const combinationDialogs = ref<InstanceType<typeof CharacterCombinationDialogs>>();
const configDialogs = ref<InstanceType<typeof CharacterDetailConfigDialogs>>();
const cultivationDirty = ref(false);
const formRevision = ref(0);
const detailError = ref('');
useErrorToast(detailError);
useErrorToast(() => loadouts.error, { key: 'character-loadouts-error' });
useErrorToast(() => store.error, { key: 'account-store-error', format: localDataErrorLabel });
const detailBusy = ref(false);
const saveAsOpen = ref(false);
const configurationPickerOpen = ref(false);
const clearShowcaseOpen = ref(false);
const clearTarget = ref<'local' | 'showcase'>('local');
const equipmentView = ref<'local' | 'showcase'>('local');
const editingPresetId = ref('');
const draftStats = shallowRef<StatKey[]>();
const baseSnapshot = ref('');
let baselineCharacter = '';
let baselineArtifacts: AccountArtifact[] = [];
let presetBaseline: CharacterLoadout | undefined;
let active = true;
onUnmounted(() => { active = false; });

const detailDirty = computed(() => {
  const draft = draftAccount.value;
  if (!draft) return false;
  // Equipment edits replace the draft inventory array. Cultivation lives in CharacterForm until save.
  return cultivationDirty.value || !!draftStats.value || JSON.stringify(character.value) !== baselineCharacter
    || (toRaw(draft.artifacts) !== baselineArtifacts && JSON.stringify(toRaw(draft.artifacts)) !== JSON.stringify(baselineArtifacts));
});
const availableLoadouts = computed(() => loadouts.loadouts.filter(item => item.accountId === account.value.id && item.characterId === characterId.value));
const savedStats = computed(() => props.detached ? [...props.detached.effectiveStats]
  : loadouts.effectiveStats(account.value.id, characterId.value, character.value?.name));
const effectiveStats = computed(() => draftStats.value ?? savedStats.value);
const savedCharacter = computed(() => account.value.characters.find(entry => entry.id === characterId.value));
const hasPreferred = computed(() => !!savedCharacter.value && hasLocalConfiguration(savedCharacter.value));
const useCurrent = computed(() => !!savedCharacter.value?.build && !detailDirty.value);
const canPrefer = computed(() => !props.detached && !props.catalogCharacter && equipmentView.value === 'local' && !!editingPresetId.value);
const favoritePresetId = computed(() => (props.configurationDetail || editingPresetId.value ? editingPresetId.value : undefined));
const favoriteLevel = computed(() => loadouts.favoriteLevel(account.value.id, characterId.value, favoritePresetId.value));
function setFavoriteLevel(value: number) {
  try {
    loadouts.setFavorite(account.value.id, characterId.value, value, favoritePresetId.value);
  } catch {
    toast.show('收藏未能保存。');
  }
}
const effectiveBasis = computed(() => equipmentView.value === 'showcase'
  ? buildRollBasis(character.value?.showcase?.build)
  : characterForm.value?.rollBasis ?? buildRollBasis(character.value?.build));
const rawEquipmentEntries = computed(() => accountSlots.map(slot => {
  const entry = character.value;
  const item = equipmentView.value === 'showcase' && entry ? showcaseArtifact(entry, slot, account.value)
    : editingAccount.value.artifacts.find(piece => piece.id === entry?.equipment[slot]);
  return { slot, item };
}));
const equipmentEntries = computed(() => rawEquipmentEntries.value.map(({ slot, item }) => ({
  slot,
  item: item && equipmentView.value !== 'showcase' && props.detached
    ? displaySnapshotArtifact(item, account.value, character.value?.build?.artifactMain, savedCharacter.value?.equipment[slot])
    : item,
})));
const equippedItems = computed(() => equipmentEntries.value.flatMap(({ item }) => item ? [item] : []));
const draftLabel = computed(() => character.value
  ? equipmentConfigurationLabel(equippedItems.value, effectiveStats.value, catalog.value?.sets ?? [], effectiveBasis.value, effectiveBasis.value.weaponName ?? '未配武器')
  : '');

const { discardOpen, requestLeave: protectDraft, cancelDiscard, discardChanges, saveAndLeave } = useUnsavedChanges(detailDirty);
function requestLeave(action: () => void, canceled?: () => void) {
  if (detailBusy.value) canceled?.();
  else protectDraft(action, canceled);
}
watch(() => account.value.id, () => emit('close'));
function closeCharacter() { emit('close'); }

function toggleEffectiveStat(stat: StatKey) {
  const current = effectiveStatGroups.filter(group => effectiveStats.value.includes(group.stat)).map(group => group.stat);
  const nextGroups = current.includes(stat) ? current.filter(value => value !== stat) : [...current, stat];
  const stats = effectiveStatGroups.filter(group => nextGroups.includes(group.stat)).flatMap(group => group.members);
  if (props.catalogCharacter || props.detached) {
    draftStats.value = stats.length === savedStats.value.length && stats.every(item => savedStats.value.includes(item)) ? undefined : stats;
    return;
  }
  try { loadouts.setEffectiveStats(account.value.id, characterId.value, stats); }
  catch { detailError.value = '有效属性选择未能保存，请检查本地存储。'; }
}

async function openSaveAs() {
  if (cultivationDirty.value && !await characterForm.value?.prepare()) return;
  saveAsOpen.value = true;
}

function syncDetachedPresetBaseline() {
  if (!props.detached?.linked || !props.presetId) return;
  editingPresetId.value = props.presetId;
  presetBaseline = availableLoadouts.value.find(item => item.id === props.presetId);
}

function restoreConfiguration() {
  const id = editingPresetId.value;
  resetDraft();
  if (props.detached) {
    syncDetachedPresetBaseline();
    return;
  }
  if (id) tryPreset(id);
}

function selectConfiguration(id: string) {
  if (id === editingPresetId.value && equipmentView.value === 'local') return;
  requestLeave(() => {
    equipmentView.value = 'local';
    resetDraft();
    if (id) tryPreset(id);
  });
}

function setCleanDraft(next: LocalAccount) {
  baselineCharacter = JSON.stringify(next.characters.find(entry => entry.id === characterId.value));
  baselineArtifacts = toRaw(next.artifacts);
  draftAccount.value = markAccountDefinitionsRaw(next);
}

function resetDraft() {
  equipmentDialogs.value?.closePicker();
  baseSnapshot.value = JSON.stringify(toRaw(account.value));
  const next: LocalAccount = props.detached ? cloneAccount(props.detached.account) : JSON.parse(baseSnapshot.value);
  if (props.catalogCharacter && !next.characters.some(entry => entry.id === characterId.value)) {
    next.characters.push({ id: characterId.value, name: props.catalogCharacter.name, attack: 0, weapon: '', equipment: {} });
  }
  draftStats.value = undefined;
  setCleanDraft(next);
  editingPresetId.value = '';
  presetBaseline = undefined;
  cultivationDirty.value = false;
  formRevision.value++;
  detailError.value = '';
}

async function saveDetail(mode: 'local' | 'save-as' | 'stage' = 'local') {
  if (!draftAccount.value || !character.value || detailBusy.value) return false;
  const asPreset = mode === 'save-as';
  const draft = draftAccount.value;
  detailBusy.value = true;
  detailError.value = '';
  try {
    if (JSON.stringify(toRaw(account.value)) !== baseSnapshot.value) throw new Error('账号资料已在其他操作中变化，请先核对并还原草稿后重试。');
    if (props.catalogCharacter && !props.detached && useCurrent.value) return true;
    const next = cloneAccount(draft);
    let entry = next.characters.find(item => item.id === characterId.value)!;
    if (cultivationDirty.value || ((props.catalogCharacter || props.complete) && !entry.build)) {
      const prepared = await characterForm.value?.prepare();
      if (!prepared) return false;
      entry = prepared;
      next.characters[next.characters.findIndex(item => item.id === entry.id)] = entry;
    }
    if (draftAccount.value !== draft || !active || JSON.stringify(toRaw(account.value)) !== baseSnapshot.value) throw new Error('编辑对象已变化，未保存。');
    if (mode !== 'stage' && !asPreset && presetBaseline && availableLoadouts.value.find(item => item.id === presetBaseline?.id) !== presetBaseline) {
      throw new Error('原配置已变化，请还原并核对后再保存。');
    }
    if (props.detached && mode === 'stage') {
      await props.detached.apply(next, effectiveStats.value);
      return true;
    }
    if (props.detached) {
      relinkSnapshotInventory(next, entry.id, entry.build?.artifactMain, savedCharacter.value?.equipment);
      entry = next.characters.find(item => item.id === entry.id)!;
    }
    const valid = parseAccount(next);
    if (asPreset && !hasLocalConfiguration(entry)) throw new Error('没有本地配置可另存。');
    if (!hasLocalConfiguration(entry) && !asPreset) {
      const plan = planClearedConfiguration(account.value, valid, loadouts.loadouts, entry.id, editingPresetId.value);
      loadouts.removeConfigurations(account.value.id, entry.id, editingPresetId.value, plan, () => store.commitEdit(plan.next));
      if (plan.removedCharacter) {
        closeCharacter();
        await nextTick();
        document.querySelector<HTMLInputElement>('[aria-label="搜索账号角色"]')?.focus();
      } else { resetDraft(); }
      return true;
    }
    if ((asPreset && (!props.detached || hasPreferred.value)) || editingPresetId.value) {
      if (!effectiveStats.value.length) throw new Error('请选择用于命名的有效词条。');
      const name = characterLoadoutName(entry, valid, effectiveStats.value, catalog.value?.sets ?? []);
      if (asPreset) editingPresetId.value = loadouts.saveLoadout(name, valid, entry);
      else loadouts.update(editingPresetId.value, name, valid, entry);
      presetBaseline = availableLoadouts.value.find(item => item.id === editingPresetId.value);
      setCleanDraft(valid);
      cultivationDirty.value = false;
      formRevision.value++;
      saveAsOpen.value = false;
    } else {
      if (draftStats.value) loadouts.setEffectiveStats(account.value.id, entry.id, draftStats.value, () => store.commitEdit(valid));
      else store.commitEdit(valid);
      saveAsOpen.value = false;
      resetDraft();
    }
    emit('configurationSaved', entry.id, editingPresetId.value);
    if (props.detached) closeCharacter();
    return true;
  } catch (cause) {
    detailError.value = cause instanceof Error ? cause.message : '保存失败，原配置保持不变。';
    return false;
  } finally {
    detailBusy.value = false;
  }
}

async function saveCatalogCharacter() {
  if (await saveDetail()) emit('saved', characterId.value);
}

function tryPreset(id: string) {
  if (!id || !draftAccount.value || !character.value) return;
  detailError.value = '';
  try {
    if (detailDirty.value) throw new Error('请先保存或还原当前修改，再载入其他方案。');
    const preset = availableLoadouts.value.find(item => item.id === id);
    if (!preset) throw new Error('配装方案不存在或不属于当前账号角色。');
    const entry = preset.snapshot.characters[0];
    for (const item of preset.snapshot.artifacts) {
      const current = draftAccount.value.artifacts.find(candidate => candidate.id === item.id);
      if (item.inventoryId !== null && (!current || artifactValueSignature(current) !== artifactValueSignature(item))) {
        throw new Error('方案中的实物已缺失或词条发生变化，请先核对库存。');
      }
    }
    const source = toRaw(draftAccount.value);
    const next = { ...source, characters: [...source.characters], artifacts: [...source.artifacts] };
    next.artifacts.push(...preset.snapshot.artifacts.filter(item => item.inventoryId === null && !next.artifacts.some(current => current.id === item.id)));
    const original = next.characters.find(item => item.id === entry.id)!;
    const snapshot = unwrapReactivePlain(entry) as AccountCharacter;
    const equipment = { ...snapshot.equipment };
    snapshot.equipment = {};
    snapshot.showcase = original.showcase;
    next.characters[next.characters.findIndex(item => item.id === snapshot.id)] = snapshot;
    for (const artifact of Object.values(equipment)) equipArtifact(next, snapshot.id, artifact!);
    setCleanDraft(next);
    editingPresetId.value = id;
    presetBaseline = preset;
    formRevision.value++;
    cultivationDirty.value = false;
  } catch (cause) {
    detailError.value = cause instanceof Error ? cause.message : '方案未载入。';
  }
}

function syncImportedArtifacts() {
  if (!draftAccount.value) return;
  baseSnapshot.value = JSON.stringify(toRaw(account.value));
  const { artifacts } = JSON.parse(baseSnapshot.value) as LocalAccount;
  baselineArtifacts = artifacts;
  draftAccount.value.artifacts = artifacts;
}

async function readLocalRollBasis() {
  const form = characterForm.value;
  const basis = await form?.getRollBasis();
  if (form !== characterForm.value) return null;
  return basis;
}

function guardDraftReset(action: () => void) {
  const preset = editingPresetId.value;
  requestLeave(() => {
    if (detailDirty.value) {
      resetDraft();
      if (preset) tryPreset(preset);
    }
    action();
  });
}

function restoreAfterInspect() {
  const preset = editingPresetId.value;
  resetDraft();
  if (preset) tryPreset(preset);
}

function equip(item: AccountArtifact): boolean {
  if (!character.value) return false;
  try {
    equipArtifact(editingAccount.value, character.value.id, item.id);
    return true;
  } catch (cause) {
    detailError.value = cause instanceof Error ? cause.message : '装备未更新。';
    return false;
  }
}

function unequipSlot(slot: AccountSlot) {
  if (character.value) delete character.value.equipment[slot];
}

function requestPreferred(id: string) {
  requestLeave(() => {
    try {
      store.setPreferredConfiguration(characterId.value, id, catalog.value?.sets ?? []);
      equipmentView.value = 'local';
      configurationPickerOpen.value = false;
      resetDraft();
      emit('configurationSaved', characterId.value, '');
    } catch (cause) { detailError.value = cause instanceof Error ? cause.message : '设置首选配置失败。'; }
  });
}

function requestClearShowcase() {
  const target = equipmentView.value;
  const open = () => {
    if (target === 'showcase' && editingPresetId.value) {
      resetDraft();
      equipmentView.value = 'showcase';
    }
    clearTarget.value = target;
    clearShowcaseOpen.value = true;
  };
  if (target === 'showcase' && editingPresetId.value) requestLeave(open);
  else open();
}

function clearShowcase() {
  if (!character.value) return;
  if (clearTarget.value === 'showcase') {
    delete character.value.showcase;
  } else {
    delete character.value.build;
    character.value.attack = 0;
    character.value.weapon = '';
    character.value.equipment = {};
    cultivationDirty.value = false;
    formRevision.value++;
  }
  equipmentView.value = 'local';
  clearShowcaseOpen.value = false;
  void nextTick(() => headerTools.value?.focusLocalViewTab());
}

function configurationDeleted(id: string, presetId: string) {
  configurationPickerOpen.value = false;
  if (id !== characterId.value) return;
  if (presetId && presetId !== editingPresetId.value) return;
  const entry = account.value.characters.find(item => item.id === id);
  if (!entry || (props.configurationDetail && !hasLocalConfiguration(entry))) {
    closeCharacter();
    return;
  }
  resetDraft();
}

function chooseConfiguration(_characterId: string, presetId: string) {
  configurationPickerOpen.value = false;
  selectConfiguration(presetId);
}

resetDraft();
if (props.detached) syncDetachedPresetBaseline();
else if (props.presetId) tryPreset(props.presetId);
defineExpose({ requestLeave });
</script>

<template>
  <OverlayDialog editor class="character-detail-dialog" data-testid="character-detail-dialog" v-if="character" :title="character.name" :dirty="detailDirty" :before-close="requestLeave" @close="closeCharacter">
    <template #title><h2 class="character-detail-title" @contextmenu="configDialogs?.showPreferredMenu($event)">{{ character.name }}</h2></template>
    <template v-if="!catalogCharacter && !detached" #header-secondary>
      <div class="configuration-actions">
        <div class="character-favorite">
          <FavoriteControl
            :level="favoriteLevel"
            :label="favoritePresetId === undefined ? `设置${character.name}收藏` : '设置配置收藏'"
            @change="setFavoriteLevel"
          />
        </div>
        <PreferredConfigurationButton
          v-if="canPrefer"
          :name="character.name"
          @click="requestPreferred(editingPresetId)"
          @keydown="configDialogs?.showPreferredMenu($event)"
          @contextmenu="configDialogs?.showPreferredMenu($event)"
        />
        <UiButton
          variant="outline"
          size="md"
          tone="info"
          class="configuration-title-button"
          :aria-label="`选择${character.name}配置`"
          :aria-description="draftLabel"
          :title="draftLabel"
          aria-haspopup="dialog"
          @contextmenu="configDialogs?.showPreferredMenu($event)"
          @keydown="configDialogs?.showPreferredMenu($event)"
          @click="configurationPickerOpen = true"
        >
          <span class="ui-truncate">{{ draftLabel }}</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
        </UiButton>
      </div>
    </template>
    <template #header-leading>
      <CharacterDetailHeaderTools
        ref="headerTools" v-model:equipment-view="equipmentView"
        :detached="!!detached" :detached-linked="detached?.linked" :catalog-character="!!catalogCharacter"
        :select-on-save="selectOnSave" :use-current="useCurrent" :complete="complete"
        :has-build="!!character.build" :has-showcase="!!character.showcase"
        :dirty="detailDirty" :busy="detailBusy" :form-can-save="!!characterForm?.canSave"
        @back="requestLeave(() => emit('back'))" @save="saveDetail('local')" @save-catalog="saveCatalogCharacter"
        @save-as="openSaveAs" @restore="restoreConfiguration" @stage="saveDetail('stage')" @clear="requestClearShowcase"
      />
    </template>
    <div class="account-editor character-detail-sections">
      <CharacterForm ref="characterForm" v-show="equipmentView === 'local'" details detached :key="`${character.id}-${formRevision}`" :character="character" :initial-character-id="catalogCharacter?.id" :candidate="!!detached" :resolve-identity="complete" @dirty-change="cultivationDirty = $event" />
      <CharacterForm v-if="equipmentView === 'showcase'" details :character="character" showcase />
      <CharacterDetailBuildSections
        :account="account" :editing-account="editingAccount" :character="character"
        :draft-build="characterForm?.draftBuild" :catalog="catalog"
        :equipment-view="equipmentView" :equipment-entries="equipmentEntries" :equipped-items="equippedItems"
        :effective-basis="effectiveBasis" :effective-stats="effectiveStats" :draft-label="draftLabel"
        :editing-preset-id="editingPresetId" :catalog-character="!!catalogCharacter"
        @open-combination-picker="combinationDialogs?.openPicker()" @save-combination="combinationDialogs?.saveCurrentCombination()"
        @equipment-menu="(slot, event) => equipmentDialogs?.openContext(slot, event)"
        @equipment-inspect="equipmentDialogs?.openInspect($event)" @equipment-change="equipmentDialogs?.openPicker($event)"
        @toggle-effective-stat="toggleEffectiveStat"
      />
    </div>
  </OverlayDialog>
  <CharacterDetailEquipmentDialogs
    ref="equipmentDialogs"
    :account="account" :editing-account="editingAccount" :character="character" :saved-character="savedCharacter"
    :equipment-view="equipmentView" :equipment-entries="equipmentEntries" :raw-equipment-entries="rawEquipmentEntries"
    :effective-stats="effectiveStats" :catalog-character="!!catalogCharacter" :detached="!!detached"
    :guard-inspect="guardDraftReset" :equip-item="equip"
    @unequip="unequipSlot" @sync-imported="syncImportedArtifacts" @restore-after-inspect="restoreAfterInspect" @error="detailError = $event"
  />
  <CharacterCombinationDialogs ref="combinationDialogs" :account="account" :draft-account="draftAccount" :character="character" :equipment-view="equipmentView" :equipped-items="equippedItems" :effective-stats="effectiveStats" :base-snapshot="baseSnapshot" :get-roll-basis="readLocalRollBasis" @apply-draft="draftAccount = $event" @sync-imported="syncImportedArtifacts" @error="detailError = $event" />
  <CharacterDetailConfigDialogs
    ref="configDialogs"
    :account="account" :draft-account="draftAccount" :character="character" :equipment-view="equipmentView"
    :editing-preset-id="editingPresetId" :draft-label="draftLabel" :detached="!!detached"
    :has-preferred="hasPreferred" :has-effective-stats="effectiveStats.length > 0"
    :detail-dirty="detailDirty" :detail-busy="detailBusy"
    :configuration-picker-open="configurationPickerOpen" :can-prefer="canPrefer"
    :can-show-preferred-menu="!detached && !catalogCharacter && equipmentView === 'local' && (hasPreferred || !!editingPresetId)"
    :clear-showcase-open="clearShowcaseOpen" :clear-target="clearTarget" :save-as-open="saveAsOpen"
    :before-delete-configuration="guardDraftReset"
    @close-config-picker="configurationPickerOpen = false"
    @close-clear="clearShowcaseOpen = false" @close-save-as="saveAsOpen = false"
    @prefer="requestPreferred" @configuration-deleted="configurationDeleted" @select-configuration="chooseConfiguration"
    @confirm-clear="clearShowcase" @confirm-save-as="saveDetail('save-as')"
  />
  <UnsavedChangesDialog v-if="discardOpen" :busy="detailBusy" @save="saveAndLeave(() => saveDetail(detached ? 'stage' : 'local'))" @continue="cancelDiscard" @discard="discardChanges" />
</template>
