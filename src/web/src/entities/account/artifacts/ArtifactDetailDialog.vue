<script setup lang="ts">
import { computed, ref, inject, onMounted } from 'vue';
import '../../../shared/styles/domain-account.css';
import { type AccountArtifact, type LocalAccount, cloneAccount, applyAccountArtifact } from '../model/account';
import { loadAccountGameData } from '../../../shared/lib/catalog-release';
import { useAccountStore } from '../stores/account';
import { unwrapReactivePlain } from '../../../shared/lib/clone-reactive';
import WorkbenchDialog from '../../../shared/ui/WorkbenchDialog.vue';
import ArtifactForm from './ArtifactForm.vue';
import EditorActions from '../../../shared/ui/EditorActions.vue';
import UnsavedChangesDialog from '../../../shared/ui/UnsavedChangesDialog.vue';
import { useUnsavedChanges } from '../../../shared/ui/use-unsaved-changes';
import { useErrorToast } from '../../../shared/ui/use-error-toast';
import {useCharacterLoadoutsStore} from '../stores/character-loadouts';
import {useArtifactCombinationsStore} from '../stores/artifact-combinations';
import { accountConfigurations, characterLoadoutLabel } from '../model/loadouts';
import {combinationName} from '../model/artifact-combinations';
import { artifactReferences, copyArtifact, type ArtifactReferenceTarget } from '../model/artifacts';
import {artifactReferenceNavigation} from '../library/use-artifact-reference-navigation';
import ArtifactPortrait from './ArtifactPortrait.vue';
import FavoriteControl from '../library/FavoriteControl.vue';
import { useToastStore } from '../../../shared/ui/toast-store';
import ConfirmationDialog from '../../../shared/ui/ConfirmationDialog.vue';
import { useArtifactRemoval } from '../library/use-inventory-mutations';
const props=defineProps<{item:AccountArtifact;account?:LocalAccount;readonly?:boolean;referenceItemId?:string}>();
const emit=defineEmits<{close:[]}>();
const store=useAccountStore(),loadouts=useCharacterLoadoutsStore(),combinations=useArtifactCombinationsStore();
const toast = useToastStore();
const navigate=inject(artifactReferenceNavigation,undefined),sets=ref<{id:string;name:string}[]>([]);
onMounted(async()=>{try{sets.value=(await loadAccountGameData()).catalog.sets;}catch{ /* Keep known item identity visible. */ }});
const deleteArtifact=useArtifactRemoval(),deleting=ref(false);
let deleteBaseline='';
function requestDelete() {
  requestLeave(() => {
    deleteBaseline = JSON.stringify(store.account);
    deleting.value = true;
  });
}

function remove() {
  try {
    if (JSON.stringify(store.account) !== deleteBaseline) {
      throw new Error('库存已变化，请重新确认。');
    }
    deleteArtifact(display.value.id);
    deleting.value = false;
    emit('close');
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '未删除，请重试。';
    deleting.value = false;
  }
}

const form = ref<InstanceType<typeof ArtifactForm>>();
const display = ref<AccountArtifact>(unwrapReactivePlain(props.item));
const revision = ref(0);
const dirty = ref(false);
const busy = ref(false);
const error = ref('');
useErrorToast(error);
const { discardOpen, requestLeave, cancelDiscard, discardChanges, saveAndLeave } = useUnsavedChanges(dirty);
let baseline = JSON.stringify(props.item);
const inventory = computed(() => props.account ?? store.account);
const accountId = inventory.value.id;
const favoriteLevel = computed(() => combinations.artifactFavoriteLevel(inventory.value.id, display.value.id));

function setArtifactFavorite(value: number) {
  try {
    combinations.setArtifactFavorite(inventory.value.id, display.value.id, value);
  } catch {
    toast.show('收藏未保存，请检查本地存储。');
  }
}

function restore() {
  display.value = unwrapReactivePlain(props.item);
  baseline = JSON.stringify(props.item);
  revision.value++;
  dirty.value = false;
  error.value = '';
}

async function save(asCopy = false) {
  if (busy.value) return false;
  const item = form.value?.prepare();
  if (!item) return false;
  busy.value = true;
  error.value = '';
  try {
    const current = inventory.value.artifacts.find(entry => entry.id === item.id);
    if (inventory.value.id !== accountId || JSON.stringify(current) !== baseline) {
      throw new Error('原物品已变化，请还原后重新核对，未覆盖现有资料。');
    }
    const next = cloneAccount(inventory.value);
    const result = asCopy ? copyArtifact(item, inventory.value.artifacts) : item;
    applyAccountArtifact(next, result, asCopy ? undefined : item.id);
    if (props.account) props.account.artifacts = next.artifacts;
    else store.commitEdit(next);
    if (asCopy) {
      emit('close');
      return true;
    }
    display.value = item;
    baseline = JSON.stringify(item);
    revision.value++;
    dirty.value = false;
    return true;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '保存失败，原物品保持不变。';
    return false;
  } finally {
    busy.value = false;
  }
}

const references = computed(() => {
  const account = store.account;
  if (account.id !== accountId) return [];
  const configurations = accountConfigurations(account, loadouts.loadouts);
  return artifactReferences(
    account,
    configurations,
    combinations.combinations,
    props.referenceItemId ?? display.value.id,
  ).map(reference => {
    if (reference.target.kind === 'combination') {
      const target = reference.target;
      const item = combinations.combinations.find(entry => entry.id === target.id);
      return { ...reference, name: item ? combinationName(item, sets.value) : reference.name };
    }
    if (reference.target.kind === 'configuration') {
      const target = reference.target;
      const configuration = configurations.find(
        entry => entry.character.id === target.characterId && entry.presetId === target.presetId,
      );
      if (configuration) {
        const character = configuration.character;
        const stats = loadouts.effectiveStats(inventory.value.id, character.id, character.name);
        const roleState = configuration.presetId ? '备选' : '首选';
        const buildState = character.build ? `${character.build.constellation}命` : '培养待补全';
        const label = characterLoadoutLabel(character, configuration.source, stats, sets.value);
        return { ...reference, name: `${character.name} | ${roleState} | ${buildState} | ${label}` };
      }
    }
    return reference;
  });
});
function jump(target:ArtifactReferenceTarget){navigate?.(target);}
defineExpose({requestLeave});
</script>
<template>
  <WorkbenchDialog
    editor
    class="artifact-detail-dialog"
    data-testid="artifact-detail-dialog"
    :title="display.name"
    :dirty="dirty"
    :before-close="requestLeave"
    @close="emit('close')"
  >
    <template #header-leading>
      <div class="ui-control-row">
        <EditorActions
          v-if="!readonly"
          :dirty="dirty"
          :busy="busy"
          allow-save-as
          :can-save-as="!!display.real"
          @save="save()"
          @save-as="save(true)"
          @restore="restore"
        />
        <button
          v-if="!readonly && !account && display.inventoryId !== null"
          class="ui-action soft"
          data-size="md"
          data-accent="pyro"
          @click="requestDelete"
        >
          删除
        </button>
        <slot name="actions" />
      </div>
    </template>
    <template #header-trailing>
      <span v-if="!readonly" class="artifact-favorite">
        <FavoriteControl :level="favoriteLevel" label="设置圣遗物收藏" @change="setArtifactFavorite" />
      </span>
    </template>
    <div class="artifact-detail-body">
      <ArtifactPortrait class="artifact-portrait" :item="display" main />
      <fieldset class="artifact-editor-fields" :disabled="readonly">
        <ArtifactForm
          ref="form"
          :key="revision"
          details
          inline
          :item="display"
          :target-account="props.account"
          @dirty-change="dirty = $event"
        />
      </fieldset>
    </div>
    <section v-if="references.length" class="ui-section-stack artifact-references" aria-label="引用关系">
      <h3>引用关系</h3>
      <div
        v-for="group in [
          { kind: 'character', title: '角色' },
          { kind: 'configuration', title: '角色配置' },
          { kind: 'combination', title: '圣遗物组合' },
        ]"
        :key="group.kind"
        class="reference-row"
        role="group"
        :aria-label="group.title"
      >
        <h4>{{ group.title }}</h4>
        <div>
          <button
            v-for="reference in references.filter(item => item.kind === group.kind)"
            :key="reference.key"
            :title="reference.name"
            class="ui-action soft"
            data-size="md"
            data-accent="anemo"
            :disabled="!navigate"
            @click="jump(reference.target)"
          >
            <span class="ui-truncate reference-name">{{ reference.name }}</span>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M7 7h10v10" /></svg>
          </button>
        </div>
      </div>
    </section>
  </WorkbenchDialog>
  <ConfirmationDialog v-if="deleting" title="删除圣遗物？" confirm-label="删除" @cancel="deleting = false" @confirm="remove">
    <p>仅删除库存身份，保留佩戴和装备内容。</p>
    <p>配置和组合保留装备内容，改为未入库快照。</p>
  </ConfirmationDialog>
  <UnsavedChangesDialog
    v-if="discardOpen"
    :busy="busy"
    @save="saveAndLeave(() => save())"
    @continue="cancelDiscard"
    @discard="discardChanges"
  />
</template>
