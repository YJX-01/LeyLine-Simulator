<script setup lang="ts">
import { onUnmounted, ref, toRaw } from 'vue';
import type { StatKey } from '@leyline/schema';
import type { AccountArtifact, AccountCharacter, LocalAccount } from '../../../domain/account/account';
import { applyCombination, combinationSignature, type ArtifactCombination } from '../../../domain/account/artifact-combinations';
import { buildRollBasis, type EffectiveRollBasis } from '../../../domain/account/effective-roll-basis';
import { planShowcaseInventory } from '../../../domain/account/showcase-inventory';
import { useArtifactCombinationsStore } from '../../../stores/library/artifact-combinations';
import ConfirmationDialog from '../../ui/ConfirmationDialog.vue';
import WorkbenchDialog from '../../ui/WorkbenchDialog.vue';
import ArtifactCombinationEditor from '../../../pages/artifacts/ArtifactCombinationEditor.vue';
import ArtifactCombinationLibrary from '../../../pages/artifacts/ArtifactCombinationLibrary.vue';

const props = defineProps<{
  account: LocalAccount;
  draftAccount?: LocalAccount;
  character?: AccountCharacter;
  equipmentView: 'local' | 'showcase';
  equippedItems: readonly AccountArtifact[];
  effectiveStats: readonly StatKey[];
  baseSnapshot: string;
  getRollBasis: () => Promise<EffectiveRollBasis | undefined | null>;
}>();

const emit = defineEmits<{
  'apply-draft': [next: LocalAccount];
  'sync-imported': [];
  error: [message: string];
}>();

const combinationStore = useArtifactCombinationsStore();
const combinationPickerOpen = ref(false);
const combinationEditorId = ref('');
const combinationSeed = ref<{
  items: AccountArtifact[];
  stats: StatKey[];
  referenceName: string;
  basis?: EffectiveRollBasis;
}>();
const combinationPendingArtifacts = ref<AccountArtifact[]>([]);
const pendingCombination = ref<ArtifactCombination>();
let combinationBaseline = '';
let active = true;

onUnmounted(() => {
  active = false;
});

function openPicker() {
  combinationPickerOpen.value = true;
}

async function saveCurrentCombination() {
  if (!props.character) return;
  const target = props.character;
  const source = props.account;
  const sourceView = props.equipmentView;
  emit('error', '');
  try {
    let items: AccountArtifact[];
    let pending: AccountArtifact[] = [];
    if (props.equipmentView === 'showcase') {
      if (JSON.stringify(toRaw(props.account)) !== props.baseSnapshot) {
        throw new Error('账号已变化，请核对后还原草稿再保存组合。');
      }
      const plan = planShowcaseInventory(props.account, [props.character]);
      items = plan.items[props.character.id];
      pending = items.filter(item => !props.account.artifacts.some(current => current.id === item.id));
    } else {
      items = [...props.equippedItems];
    }
    const stats = [...props.effectiveStats];
    let basis: EffectiveRollBasis;
    if (props.equipmentView === 'showcase') {
      basis = buildRollBasis(props.character.showcase?.build);
    } else {
      const formBasis = await props.getRollBasis();
      if (formBasis === null) return;
      basis = formBasis ?? buildRollBasis(props.character.build);
    }
    if (!active || target !== props.character || source !== props.account || sourceView !== props.equipmentView) return;
    const existing = combinationStore.combinations.find(entry =>
      entry.accountId === props.account.id
      && combinationSignature(entry.items, entry.stats, entry.basis, entry.referenceName)
        === combinationSignature(items, stats, basis, props.character!.name),
    );
    combinationEditorId.value = existing?.id ?? '';
    combinationSeed.value = existing ? undefined : { items, stats, referenceName: props.character.name, basis };
    combinationPendingArtifacts.value = pending;
  } catch (cause) {
    emit('error', cause instanceof Error ? cause.message : '组合未打开。');
  }
}

function combinationSaved(id: string, duplicate: boolean) {
  if (combinationPendingArtifacts.value.length) emit('sync-imported');
  combinationSeed.value = undefined;
  combinationPendingArtifacts.value = [];
  combinationEditorId.value = duplicate ? id : '';
}

function closeCombination() {
  combinationSeed.value = undefined;
  combinationPendingArtifacts.value = [];
  combinationEditorId.value = '';
}

function useCombination(combination: ArtifactCombination, confirmed = false) {
  if (!props.character || !props.draftAccount) return;
  try {
    if (confirmed && combinationBaseline !== JSON.stringify(props.draftAccount)) {
      throw new Error('草稿已变化，请重新选择组合。');
    }
    const plan = applyCombination(props.draftAccount, props.character.id, combination);
    if (!confirmed && combination.items.length < 5) {
      pendingCombination.value = combination;
      combinationBaseline = JSON.stringify(props.draftAccount);
      return;
    }
    emit('apply-draft', plan.next);
    combinationPickerOpen.value = false;
    pendingCombination.value = undefined;
  } catch (cause) {
    emit('error', cause instanceof Error ? cause.message : '组合未应用。');
    pendingCombination.value = undefined;
  }
}

defineExpose({ openPicker, saveCurrentCombination });
</script>

<template>
  <WorkbenchDialog v-if="combinationPickerOpen && character" title="选择圣遗物组合" @close="combinationPickerOpen = false">
    <ArtifactCombinationLibrary pick :stats="[...effectiveStats]" :reference-name="character.name" @select="useCombination" />
  </WorkbenchDialog>
  <ArtifactCombinationEditor
    v-if="combinationEditorId || combinationSeed"
    :key="combinationEditorId || 'seed'"
    :combination="combinationStore.combinations.find(item => item.id === combinationEditorId)"
    :seed="combinationSeed"
    :pending-artifacts="combinationPendingArtifacts"
    @close="closeCombination"
    @saved="combinationSaved"
  />
  <ConfirmationDialog
    v-if="pendingCombination"
    title="应用圣遗物组合？"
    :danger="false"
    confirm-label="应用到草稿"
    @cancel="pendingCombination = undefined"
    @confirm="useCombination(pendingCombination!, true)"
  >
    <p v-if="pendingCombination.items.length < 5">组合未满五件，缺少的部位将卸下。</p>
    <p>保存角色后生效，库存物品保留。</p>
  </ConfirmationDialog>
</template>
