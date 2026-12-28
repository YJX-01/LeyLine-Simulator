<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue';
import type { StatKey } from '@leyline/schema';
import { unwrapReactivePlain } from '../../../shared/lib/clone-reactive';
import { useUnsavedChanges } from '../../../shared/overlays/use-unsaved-changes';
import { useErrorToast } from '../../../shared/overlays/use-error-toast';
import { useContextMenu } from '../../../shared/overlays/use-context-menu';
import { buildRollBasis, defaultRollBasis, type EffectiveRollBasis } from '../model/artifacts';
import { accountSlots, cloneAccount, type AccountArtifact, type AccountSlot } from '../model/account';
import {
  defaultCombinationName,
  combinationName,
  usesAutomaticCombinationName,
  type ArtifactCombination,
} from '../model/artifact-combinations';
import { canonicalJson as fileSignature } from '@leyline/schema';
import { defaultEffectiveStats, effectiveStatGroups } from '../model/loadouts';
import { loadAccountGameData } from '../../../shared/lib/catalog-release';
import { useAccountStore } from '../stores/account';
import { useCharacterLoadoutsStore } from '../stores/character-loadouts';
import { useArtifactCombinationsStore } from '../stores/artifact-combinations';
import OverlayDialog from '../../../shared/overlays/OverlayDialog.vue';
import EditorActions from '../../../shared/workbench/EditorActions.vue';
import EditorNameField from '../../../shared/workbench/EditorNameField.vue';
import FavoriteControl from '../library/FavoriteControl.vue';
import ArtifactEquipmentGrid from './ArtifactEquipmentGrid.vue';
import EffectiveRollSummary from './EffectiveRollSummary.vue';
import EffectiveReferencePicker from './EffectiveReferencePicker.vue';
import ConfirmationDialog from '../../../shared/overlays/ConfirmationDialog.vue';
import UnsavedChangesDialog from '../../../shared/overlays/UnsavedChangesDialog.vue';
import ComparisonPanel from './ComparisonPanel.vue';
import ArtifactDetail from './ArtifactDetailDialog.vue';
import ContextMenu from '../../../shared/overlays/ContextMenu.vue';
import ArtifactPickerDialog from './ArtifactPickerDialog.vue';
import UiButton from '../../../shared/ui/UiButton.vue';

const props = defineProps<{
  combination?: ArtifactCombination;
  seed?: {
    items: AccountArtifact[];
    stats: StatKey[];
    referenceName: string;
    name?: string;
    basis?: EffectiveRollBasis;
  };
  pendingArtifacts?: AccountArtifact[];
}>();
const emit = defineEmits<{ close: [deleted?: boolean]; saved: [id: string, duplicate: boolean] }>();

const account = useAccountStore();
const combinations = useArtifactCombinationsStore();
const loadouts = useCharacterLoadoutsStore();
const owner = account.account.id;
const inventoryBaseline = JSON.stringify(account.account);
const initial = {
  items: props.combination?.items ?? props.seed?.items ?? [],
  stats: props.combination?.stats ?? props.seed?.stats ?? [],
  referenceName: props.combination?.referenceName ?? props.seed?.referenceName ?? '',
  name: props.combination && !usesAutomaticCombinationName(props.combination)
    ? props.combination.name
    : props.combination
      ? undefined
      : props.seed?.name,
  basis: props.combination?.basis ?? props.seed?.basis ?? defaultRollBasis(),
};
const draft = ref(unwrapReactivePlain(initial));
const baseline = JSON.stringify(initial);
const error = ref('');
useErrorToast(error);
const sets = ref<{ id: string; name: string }[]>([]);
const slot = ref<AccountSlot>('flower');
const pickerOpen = ref(false);
const detailItem = ref<AccountArtifact>();
const equipmentMenu = useContextMenu<AccountSlot>({ restoreFocus: false });

function inspect(targetSlot: AccountSlot) {
  const item = draft.value.items.find(entry => entry.slot === targetSlot);
  if (item) detailItem.value = item;
}

function equipmentContext(targetSlot: AccountSlot, event: MouseEvent | KeyboardEvent) {
  if (event instanceof MouseEvent) equipmentMenu.openAtEvent(event, targetSlot);
  else equipmentMenu.openAtKeyboard(event, targetSlot);
}

function equipmentAction(action: string) {
  const target = equipmentMenu.consume();
  if (!target) return;
  if (action === 'details') {
    inspect(target);
  } else {
    slot.value = target;
    pickerOpen.value = true;
  }
}

const importOpen = ref(false);
let saveBaseline = '';
let pendingCopy = false;
onMounted(async () => {
  try {
    sets.value = (await loadAccountGameData()).catalog.sets;
  } catch {
    error.value = '套装目录加载失败，请重新打开。';
  }
});

const comparisonOptions = computed(() =>
  combinations.combinations
    .filter(item => item.accountId === owner && item.id !== props.combination?.id)
    .map(item => ({
      id: item.id,
      title: combinationName(item, sets.value),
      items: item.items,
      basis: item.basis,
    })),
);
const automaticName = computed(() => defaultCombinationName(draft.value, sets.value));
const modified = computed(() => JSON.stringify(draft.value) !== baseline);
const dirty = computed(() => modified.value || (!props.combination && draft.value.items.length > 0));
const canGenerateName = computed(() => !!draft.value.items.length && !!draft.value.stats.length);
const canSave = computed(() =>
  !!draft.value.items.length && !!draft.value.stats.length && (!props.combination || modified.value),
);
const guard = useUnsavedChanges(dirty);
defineExpose({ requestLeave: guard.requestLeave });

const inventory = computed(() => {
  const next = cloneAccount(account.account);
  next.artifacts.push(
    ...(props.pendingArtifacts ?? []).filter(item => !next.artifacts.some(current => current.id === item.id)),
  );
  return next;
});
const imports = computed(() =>
  draft.value.items.filter(
    item => item.inventoryId !== null && !account.account.artifacts.some(current => current.id === item.id),
  ),
);
const savedCombination = computed(() =>
  combinations.combinations.find(item => item.id === props.combination?.id && item.accountId === owner),
);

function savedContent(item?: ArtifactCombination) {
  if (!item) return undefined;
  const { favorite, ...content } = item;
  return fileSignature(content);
}

const savedBaseline = savedContent(props.combination);
const favorite = computed(() => savedCombination.value?.favorite ?? 0);
const deleting = shallowRef<ArtifactCombination>();

function requestDelete() {
  if (!savedCombination.value) {
    error.value = '组合已不存在，请重新打开。';
    return;
  }
  deleting.value = savedCombination.value;
}

function remove() {
  const target = deleting.value;
  deleting.value = undefined;
  if (!target) return;
  try {
    if (account.account.id !== owner || savedCombination.value !== target) {
      throw new Error('组合已变化，请重新确认删除。');
    }
    combinations.removeCombination(owner, target.id);
    emit('close', true);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '组合未能删除，请重试。';
  }
}

function setFavorite(value: number) {
  try {
    if (props.combination) combinations.setFavorite(owner, props.combination.id, value);
    error.value = '';
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '收藏未保存。';
  }
}

function restore() {
  draft.value = JSON.parse(baseline);
  error.value = '';
}

function chooseReference(name: string) {
  draft.value.referenceName = name;
  const character = account.account.characters.find(item => item.name === name);
  if (name) {
    draft.value.stats = character
      ? loadouts.effectiveStats(owner, character.id, name)
      : defaultEffectiveStats(name);
  }
  draft.value.basis = buildRollBasis(character?.build);
}

function toggle(stat: StatKey) {
  const group = effectiveStatGroups.find(item => item.stat === stat)!;
  draft.value.stats = group.members.some(item => draft.value.stats.includes(item))
    ? draft.value.stats.filter(item => !group.members.includes(item))
    : [...draft.value.stats, ...group.members];
}

function save(confirmed = false, copy = false) {
  try {
    error.value = '';
    if (account.account.id !== owner) throw new Error('账号已切换，请重新打开。');
    if (props.combination && !copy && savedContent(savedCombination.value) !== savedBaseline) {
      throw new Error('原组合已变化，请重新打开核对。');
    }
    if (draft.value.name !== undefined && !draft.value.name.trim()) {
      throw new Error('请输入组合名称，或使用自动命名。');
    }
    if (confirmed && saveBaseline !== JSON.stringify(draft.value)) {
      throw new Error('组合草稿已变化，请重新保存。');
    }
    if (imports.value.length) {
      if (JSON.stringify(account.account) !== inventoryBaseline) {
        throw new Error('库存已变化，请重新打开组合草稿。');
      }
      if (
        imports.value.some(
          item =>
            !(props.pendingArtifacts ?? []).some(
              source => source.id === item.id && JSON.stringify(source) === JSON.stringify(item),
            ),
        )
      ) {
        throw new Error('组合实物已缺失，请重新选择。');
      }
      if (!confirmed) {
        saveBaseline = JSON.stringify(draft.value);
        pendingCopy = copy;
        importOpen.value = true;
        return 'pending' as const;
      }
    }
    const next = cloneAccount(account.account);
    next.artifacts.push(...imports.value);
    const result = combinations.saveCombination(
      next,
      draft.value.items,
      draft.value.stats,
      draft.value.referenceName,
      copy ? '' : props.combination?.id,
      imports.value.length ? () => account.commitEdit(next) : undefined,
      draft.value.name,
      draft.value.basis,
      copy,
    );
    importOpen.value = false;
    emit('saved', result.id, result.duplicate);
    return true;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '组合保存失败。';
    importOpen.value = false;
    return false;
  }
}

function confirmImport() {
  if (save(true, pendingCopy)) guard.finishSave();
  else guard.cancelDiscard();
}

function cancelImport() {
  importOpen.value = false;
  guard.cancelDiscard();
}

function select(item: AccountArtifact) {
  draft.value.items = [
    ...draft.value.items.filter(entry => entry.slot !== item.slot),
    unwrapReactivePlain(item),
  ];
  pickerOpen.value = false;
}
</script>

<template>
  <OverlayDialog
    editor
    class="combination-editor-dialog"
    :title="combination ? '编辑组合' : seed ? '保存组合' : '新建组合'"
    :dirty="dirty"
    :before-close="guard.requestLeave"
    @close="emit('close')"
  >
    <template #header-leading>
      <EditorActions
        :dirty="modified"
        :can-save="canSave"
        :allow-save-as="!!combination"
        :can-save-as="canGenerateName"
        @save-as="save(false, true)"
        @save="save()"
        @restore="restore"
      />
      <UiButton v-if="combination" tone="danger" variant="soft" size="md" @click="requestDelete">
        删除
      </UiButton>
    </template>
    <template v-if="combination" #header-trailing>
      <FavoriteControl :level="favorite" label="设置组合收藏" @change="setFavorite" />
    </template>
    <EditorNameField
      class="combination-name-row"
      label="组合名称"
      :model-value="draft.name ?? automaticName"
      :automatic="draft.name === undefined"
      :can-generate="canGenerateName"
      @update:model-value="draft.name = $event"
      @generate="draft.name = undefined"
    />
    <ArtifactEquipmentGrid
      density="compact"
      :effective-stats="draft.stats"
      :entries="accountSlots.map(target => ({ slot: target, item: draft.items.find(item => item.slot === target) }))"
      :account="inventory"
      context-menu
      @inspect="inspect"
      @menu="equipmentContext"
      @change="slot = $event; pickerOpen = true"
    />
    <div class="ui-stack combination-effective">
      <div class="ui-cluster combination-reference-row">
        <EffectiveReferencePicker :name="draft.referenceName" @select="chooseReference" />
      </div>
      <section class="ui-stack combination-rolls" data-gap="md" aria-label="有效词条">
        <h3>有效词条</h3>
        <EffectiveRollSummary :basis="draft.basis" :items="draft.items" :selected-stats="draft.stats" selectable @toggle="toggle" />
      </section>
    </div>
    <ComparisonPanel
      kind="组合"
      :current="{ title: draft.name ?? automaticName, items: draft.items, basis: draft.basis }"
      :options="comparisonOptions"
      :stats="draft.stats"
      :reference-name="draft.referenceName"
    />
    <ContextMenu
      v-if="equipmentMenu.menu.value"
      :x="equipmentMenu.menu.value.x"
      :y="equipmentMenu.menu.value.y"
      label="组合圣遗物操作"
      :options="[{ id: 'details', label: '查看详情' }, { id: 'replace', label: '替换' }]"
      @close="equipmentMenu.closeMenu()"
      @select="equipmentAction"
    />
    <ArtifactDetail v-if="detailItem" :item="detailItem" readonly @close="detailItem = undefined" />
    <ArtifactPickerDialog
      v-if="pickerOpen"
      :slot="slot"
      :account="inventory"
      :current="draft.items.find(item => item.slot === slot)"
      @close="pickerOpen = false"
      @remove="draft.items = draft.items.filter(item => item.slot !== slot); pickerOpen = false"
      @select="select"
    />
    <ConfirmationDialog
      v-if="importOpen"
      title="入库并保存组合？"
      :danger="false"
      confirm-label="保存组合"
      @cancel="cancelImport"
      @confirm="confirmImport"
    >
      <p>圣遗物新增 {{ imports.length }} 件，随后保存组合。</p>
      <p>已有物品和当前穿戴保持不变。</p>
    </ConfirmationDialog>
    <ConfirmationDialog v-if="deleting" title="删除组合？" confirm-label="删除" @cancel="deleting = undefined" @confirm="remove">
      <p>将删除已保存的「{{ combinationName(deleting, sets) }}」。</p>
      <p v-if="dirty">此组合的编辑草稿也会一并删除。</p>
    </ConfirmationDialog>
    <UnsavedChangesDialog
      v-if="guard.discardOpen.value"
      @save="guard.saveAndLeave(() => save())"
      @continue="guard.cancelDiscard"
      @discard="guard.discardChanges"
    />
  </OverlayDialog>
</template>
