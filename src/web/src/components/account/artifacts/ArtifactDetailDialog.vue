<script setup lang="ts">
import { computed, ref,inject,onMounted } from 'vue';
import type { AccountArtifact, LocalAccount } from '../../../domain/account/account';
import { cloneAccount,accountSlotLabels } from '../../../domain/account/account';
import { applyAccountArtifact,loadAccountGameData } from '../../../domain/account/account-presentation';
import { useAccountStore } from '../../../stores/account/account';
import { unwrapReactivePlain } from '../../../composables/ui/clone-reactive';
import WorkbenchDialog from '../../ui/WorkbenchDialog.vue';
import ArtifactForm from './ArtifactForm.vue';
import EditorActions from '../../ui/EditorActions.vue';
import UnsavedChangesDialog from '../../ui/UnsavedChangesDialog.vue';
import { useUnsavedChanges } from '../../../composables/ui/use-unsaved-changes';
import { useErrorToast } from '../../../composables/ui/use-error-toast';
import {useCharacterLoadoutsStore} from '../../../stores/library/character-loadouts';
import {useArtifactCombinationsStore} from '../../../stores/library/artifact-combinations';
import {accountConfigurations} from '../../../domain/account/account-configurations';
import {combinationName} from '../../../domain/account/artifact-combinations';
import {characterLoadoutLabel} from '../../../domain/account/character-loadout-name';
import {artifactReferences,copyArtifact,type ArtifactReferenceTarget} from '../../../domain/account/artifact-references';
import {artifactReferenceNavigation} from '../../../composables/ui/use-artifact-reference-navigation';
import ArtifactPortrait from './ArtifactPortrait.vue';
import ArtifactFavorite from './ArtifactFavorite.vue';
import ConfirmationDialog from '../../ui/ConfirmationDialog.vue';
import {useArtifactRemoval} from '../../../composables/ui/use-artifact-removal';
const props=defineProps<{item:AccountArtifact;account?:LocalAccount;readonly?:boolean;referenceItemId?:string}>();
const emit=defineEmits<{close:[]}>();
const store=useAccountStore(),loadouts=useCharacterLoadoutsStore(),combinations=useArtifactCombinationsStore();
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
useErrorToast(error, { onDismiss: () => { error.value = ''; } });
const { discardOpen, requestLeave, cancelDiscard, discardChanges, saveAndLeave } = useUnsavedChanges(dirty);
let baseline = JSON.stringify(props.item);
const inventory = computed(() => props.account ?? store.account);
const accountId = inventory.value.id;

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
  <WorkbenchDialog editor class="artifact-detail-dialog" :title="display.name" :dirty="dirty" :before-close="requestLeave" @close="emit('close')">
    <template #header-leading><div class="artifact-edit-actions"><EditorActions v-if="!readonly" :dirty="dirty" :busy="busy" allow-save-as :can-save-as="!!display.real" @save="save()" @save-as="save(true)" @restore="restore" /><button v-if="!readonly && !account && display.inventoryId!==null" class="ui-action soft" data-size="md" data-accent="pyro" @click="requestDelete">删除</button><slot name="actions" /></div></template>
    <template #header-trailing><ArtifactFavorite v-if="!readonly" :account-id="inventory.id" :item-id="display.id" /></template>
    <div class="artifact-detail-body"><ArtifactPortrait class="artifact-portrait" :item="display" main /><fieldset class="artifact-editor-fields" :disabled="readonly"><ArtifactForm ref="form" :key="revision" details inline :item="display" :target-account="props.account" @dirty-change="dirty=$event" /></fieldset></div>
    <section v-if="references.length" class="artifact-references" aria-label="引用关系">
      <h3>引用关系</h3>
      <div v-for="group in [{kind:'character',title:'角色'},{kind:'configuration',title:'角色配置'},{kind:'combination',title:'圣遗物组合'}]" :key="group.kind" class="reference-row" role="group" :aria-label="group.title">
        <h4>{{ group.title }}</h4>
        <div>
          <button v-for="reference in references.filter(item=>item.kind===group.kind)" :key="reference.key"
            :title="reference.name" class="ui-action soft" data-size="md" data-accent="anemo" :disabled="!navigate" @click="jump(reference.target)">
            <span class="reference-name">{{ reference.name }}</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M7 7h10v10"/></svg>
          </button>
        </div>
      </div>
    </section>
  </WorkbenchDialog>
  <ConfirmationDialog v-if="deleting" title="删除圣遗物？" confirm-label="删除" @cancel="deleting=false" @confirm="remove"><p>仅删除库存身份，保留佩戴和装备内容。</p><p>配置和组合保留装备内容，改为未入库快照。</p></ConfirmationDialog>
  <UnsavedChangesDialog v-if="discardOpen" :busy="busy" @save="saveAndLeave(()=>save())" @continue="cancelDiscard" @discard="discardChanges" />
</template>
<style scoped>
.artifact-edit-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.artifact-detail-body {
  width: 100%;
  max-width: 640px;
  margin-inline: auto;
}
.artifact-portrait {
  margin: 0 auto 20px;
}
.artifact-editor-fields {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}
.artifact-references {
  margin-top: 24px;
  padding-top: 16px;
  border-top: 1px solid var(--line);
}
.artifact-references h3 {
  margin: 0 0 12px;
  font-size: var(--font-control);
}
.reference-row {
  display: grid;
  grid-template-columns: 88px minmax(0,1fr);
  align-items: start;
  gap: 12px;
  padding: 8px 0;
}
.reference-row h4 {
  font-size: var(--font-body);
  font-weight: 700;
  line-height: 32px;
  margin: 0;
  color: var(--muted);
}
.reference-row > div {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}
.artifact-references button {
  max-width: 100%;
  height: 32px;
  min-height: 32px;
  white-space: nowrap;
  text-align: left;
}
.artifact-references .reference-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.artifact-references button > svg {
  flex: none;
}
</style>
