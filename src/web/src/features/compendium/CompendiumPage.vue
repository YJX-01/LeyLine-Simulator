<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import {
  getArtifactSet,
  getCharacter,
  getCharacterActions,
  getWeapon,
  loadCatalog,
  type GameCatalog,
} from '@leyline/game-data';
import type {
  ArtifactSetDefinition,
  CharacterActionsDefinition,
  CharacterDefinition,
  WeaponDefinition,
} from '@leyline/schema';
import CatalogBrowser from '../../entities/account/library/CatalogBrowser.vue';
import { useErrorToast } from '../../shared/overlays/use-error-toast';
import ChoiceGroup from '../../shared/workbench/ChoiceGroup.vue';
import WorkspacePageLayout from '../../shared/workbench/WorkspacePageLayout.vue';
import CompendiumCharacterDialog from './CompendiumCharacterDialog.vue';
import CompendiumEquipmentDialog from './CompendiumEquipmentDialog.vue';

type CompendiumTab = 'characters' | 'weapons' | 'artifacts';
type CompendiumDetailState =
  | { kind: 'character'; character: CharacterDefinition; actions: CharacterActionsDefinition | null }
  | { kind: 'weapon'; weapon: WeaponDefinition }
  | { kind: 'artifact'; artifactSet: ArtifactSetDefinition };

const EXCLUDED_CHARACTER_IDS = new Set(['aether', 'lumine', 'manekin', 'manekina']);
const tabOptions: { value: CompendiumTab; label: string }[] = [
  { value: 'characters', label: '角色' },
  { value: 'weapons', label: '武器' },
  { value: 'artifacts', label: '圣遗物' },
];

const activeTab = ref<CompendiumTab>('characters');
const visitedTabs = ref<Set<CompendiumTab>>(new Set(['characters']));
const characters = shallowRef<GameCatalog['characters']>([]);
const weapons = shallowRef<GameCatalog['weapons']>([]);
const sets = shallowRef<GameCatalog['sets']>([]);
const activeDetail = shallowRef<CompendiumDetailState>();
const error = ref('');

let requestSeq = 0;
let mounted = true;

useErrorToast(error, { onDismiss: () => { error.value = ''; } });

watch(activeTab, tab => {
  if (visitedTabs.value.has(tab)) return;
  const next = new Set(visitedTabs.value);
  next.add(tab);
  visitedTabs.value = next;
});

onMounted(async () => {
  try {
    const catalog = await loadCatalog();
    if (!mounted) return;
    characters.value = catalog.characters.filter(entry => !EXCLUDED_CHARACTER_IDS.has(entry.id));
    weapons.value = catalog.weapons;
    sets.value = catalog.sets;
  } catch {
    if (mounted) error.value = '图鉴目录加载失败，请刷新重试。';
  }
});

onBeforeUnmount(() => {
  mounted = false;
  requestSeq += 1;
});

function onTabChange(value: string | number | (string | number)[]) {
  if (value === 'characters' || value === 'weapons' || value === 'artifacts') {
    activeTab.value = value;
  }
}

async function openCharacter(id: string) {
  const seq = ++requestSeq;
  error.value = '';
  try {
    const [character, actions] = await Promise.all([
      getCharacter(id),
      getCharacterActions({ namespace: 'builtin', id }),
    ]);
    if (seq !== requestSeq) return;
    activeDetail.value = { kind: 'character', character, actions };
  } catch {
    if (seq !== requestSeq) return;
    error.value = '角色详情加载失败，请重新选择。';
  }
}

async function openWeapon(id: string) {
  const seq = ++requestSeq;
  error.value = '';
  try {
    const weapon = await getWeapon(id);
    if (seq !== requestSeq) return;
    activeDetail.value = { kind: 'weapon', weapon };
  } catch {
    if (seq !== requestSeq) return;
    error.value = '武器详情加载失败，请重新选择。';
  }
}

async function openArtifactSet(id: string) {
  const seq = ++requestSeq;
  error.value = '';
  try {
    const artifactSet = await getArtifactSet(id);
    if (seq !== requestSeq) return;
    activeDetail.value = { kind: 'artifact', artifactSet };
  } catch {
    if (seq !== requestSeq) return;
    error.value = '圣遗物详情加载失败，请重新选择。';
  }
}
</script>

<template>
  <WorkspacePageLayout variant="library" label="图鉴" class="compendium-page">
    <template #toolbar>
      <div class="compendium-tabs">
        <ChoiceGroup
          :model-value="activeTab"
          :options="tabOptions"
          label="图鉴分类"
          joined
          tone="primary"
          @update:model-value="onTabChange"
        />
      </div>
    </template>

    <CatalogBrowser
      v-if="visitedTabs.has('characters')"
      v-show="activeTab === 'characters'"
      :options="characters"
      kind="characters"
      label="角色"
      show-count
      count-unit="角色"
      item-label-prefix="查看"
      @select="openCharacter"
    />
    <CatalogBrowser
      v-if="visitedTabs.has('weapons')"
      v-show="activeTab === 'weapons'"
      :options="weapons"
      kind="weapons"
      label="武器"
      show-count
      count-unit="武器"
      item-label-prefix="查看"
      @select="openWeapon"
    />
    <CatalogBrowser
      v-if="visitedTabs.has('artifacts')"
      v-show="activeTab === 'artifacts'"
      :options="sets"
      kind="artifacts"
      label="圣遗物"
      show-count
      count-unit="套装"
      item-label-prefix="查看"
      @select="openArtifactSet"
    />

    <CompendiumCharacterDialog
      v-if="activeDetail?.kind === 'character'"
      :character="activeDetail.character"
      :actions="activeDetail.actions"
      @close="activeDetail = undefined"
    />
    <CompendiumEquipmentDialog
      v-else-if="activeDetail?.kind === 'weapon'"
      kind="weapon"
      :weapon="activeDetail.weapon"
      @close="activeDetail = undefined"
    />
    <CompendiumEquipmentDialog
      v-else-if="activeDetail?.kind === 'artifact'"
      kind="artifact"
      :artifact-set="activeDetail.artifactSet"
      @close="activeDetail = undefined"
    />
  </WorkspacePageLayout>
</template>
