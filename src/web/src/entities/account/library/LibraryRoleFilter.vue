<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue';
import {
  accountConfigurations,
  filterLocalConfigCatalogCharacters,
  hasLocalConfiguration,
} from '../model/loadouts';
import { useAccountStore } from '../stores/account';
import { useCharacterLoadoutsStore } from '../stores/character-loadouts';
import { loadAccountGameData } from '../../../shared/lib/catalog-release';
import { useErrorToast } from '../../../shared/overlays/use-error-toast';
import GameIcon from '../../../shared/game/GameIcon.vue';
import OverlayDialog from '../../../shared/overlays/OverlayDialog.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import FilterActions from '../../../shared/workbench/FilterActions.vue';
import CatalogBrowser from './CatalogBrowser.vue';
import LibraryShortcuts from './LibraryShortcuts.vue';

const EXCLUDED_BASE_CHARACTER_IDS = new Set(['aether', 'lumine', 'manekin', 'manekina']);

type CatalogCharacter = Awaited<ReturnType<typeof loadAccountGameData>>['catalog']['characters'][number];

const props = withDefaults(defineProps<{
  modelValue: readonly string[];
  label: string;
  pickLabel?: string;
  dialogTitle?: string;
  searchLabel?: string;
  onlyLocalConfigs?: boolean;
}>(), {
  pickLabel: '选择角色',
  dialogTitle: '选择角色',
  searchLabel: '角色',
  onlyLocalConfigs: false,
});

const emit = defineEmits<{
  'update:modelValue': [names: string[]];
}>();

const account = useAccountStore();
const loadouts = useCharacterLoadoutsStore();
const catalogCharacters = shallowRef<CatalogCharacter[]>([]);
const catalogLoadFailed = ref(false);
const error = ref('');
const open = ref(false);

useErrorToast(error);

onMounted(async () => {
  try {
    catalogCharacters.value = (await loadAccountGameData()).catalog.characters
      .filter(entry => !EXCLUDED_BASE_CHARACTER_IDS.has(entry.id));
  } catch {
    catalogLoadFailed.value = true;
    error.value = '角色目录加载失败，请重新打开。';
  }
});

watch(() => account.account.id, () => {
  open.value = false;
});

const pickerOptions = computed(() =>
  props.onlyLocalConfigs
    ? filterLocalConfigCatalogCharacters(catalogCharacters.value, account.account, loadouts.loadouts)
    : catalogCharacters.value,
);

const hasLocalConfig = computed(() =>
  props.onlyLocalConfigs
    && accountConfigurations(account.account, loadouts.loadouts)
      .some(item => item.presetId || hasLocalConfiguration(item.character)),
);

watch(
  [
    () => props.modelValue,
    pickerOptions,
    hasLocalConfig,
    () => account.hydrated,
    () => catalogCharacters.value.length,
    () => props.onlyLocalConfigs,
  ],
  ([selected, options, hasLocal, hydrated, catalogCount, onlyLocal]) => {
    if (!onlyLocal || !hydrated || !selected.length) return;
    if (!hasLocal) {
      emit('update:modelValue', []);
      return;
    }
    if (!catalogCount) return;
    const available = new Set(options.map(entry => entry.name));
    const next = selected.filter(name => available.has(name));
    if (next.length !== selected.length) emit('update:modelValue', next);
  },
  { immediate: true },
);

function resolveIconId(name: string) {
  return pickerOptions.value.find(entry => entry.name === name)?.id
    ?? catalogCharacters.value.find(entry => entry.name === name)?.id
    ?? account.account.characters.find(character => character.name === name)?.build?.character.id;
}

const selectedItems = computed(() =>
  props.modelValue.map(name => ({ id: resolveIconId(name), name })),
);
const selectedNames = computed(() => selectedItems.value.map(item => item.name));
const selectedSummary = computed(() => selectedNames.value.join('、'));
const previewIcons = computed(() => selectedItems.value.slice(0, 3));
const buttonLabel = computed(() => {
  if (!selectedItems.value.length) return props.pickLabel;
  if (selectedItems.value.length === 1) return selectedItems.value[0].name;
  return `已选 ${selectedItems.value.length} 名角色`;
});

const selectedIds = computed(() =>
  props.modelValue.flatMap(name => {
    const match = pickerOptions.value.find(entry => entry.name === name);
    return match ? [match.id] : [];
  }),
);

const emptyMessage = computed(() => {
  if (catalogLoadFailed.value) return '角色目录加载失败，请重新打开。';
  return props.onlyLocalConfigs ? '当前账号暂无本地角色配置。' : undefined;
});

function clear() {
  emit('update:modelValue', []);
}

function toggleById(id: string) {
  const match = pickerOptions.value.find(entry => entry.id === id);
  if (!match) return;
  const next = props.modelValue.includes(match.name)
    ? props.modelValue.filter(name => name !== match.name)
    : [...props.modelValue, match.name];
  emit('update:modelValue', next);
}
</script>

<template>
  <div class="ui-cluster library-role-shortcuts" data-gap="md">
    <LibraryShortcuts
      :model-value="selectedNames"
      :label="label"
      all-label="全部角色"
      kind="characters"
      @update:model-value="clear"
    >
      <UiButton
        variant="outline"
        class="library-role-picker"
        :aria-label="pickLabel"
        aria-haspopup="dialog"
        :aria-description="selectedSummary || undefined"
        :title="selectedSummary || undefined"
        :data-active="selectedItems.length ? 'true' : undefined"
        @click="open = true"
      >
        <span v-if="selectedItems.length > 1" class="library-role-picker-icons" aria-hidden="true">
          <GameIcon
            v-for="item in previewIcons"
            :key="item.id ?? item.name"
            kind="characters"
            :id="item.id"
            :name="item.name"
            :size="24"
          />
        </span>
        <GameIcon
          v-else-if="selectedItems.length === 1"
          kind="characters"
          :id="selectedItems[0].id"
          :name="selectedItems[0].name"
          :size="24"
        />
        <span class="ui-truncate">{{ buttonLabel }}</span>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </UiButton>
    </LibraryShortcuts>
    <slot />
  </div>
  <OverlayDialog v-if="open" :title="dialogTitle" center-title sticky-footer @close="open = false">
    <CatalogBrowser
      kind="characters"
      multiple
      :label="searchLabel"
      :options="pickerOptions"
      :selected-ids="selectedIds"
      :empty-message="emptyMessage"
      @select="toggleById"
    />
    <template #footer>
      <FilterActions flush @reset="clear" @confirm="open = false" />
    </template>
  </OverlayDialog>
</template>
