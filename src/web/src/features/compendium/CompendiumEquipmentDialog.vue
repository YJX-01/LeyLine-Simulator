<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { ArtifactSetDefinition, WeaponDefinition } from '@leyline/schema';
import LevelPicker from '../../entities/account/characters/LevelPicker.vue';
import GameIcon from '../../shared/game/GameIcon.vue';
import OverlayDialog from '../../shared/overlays/OverlayDialog.vue';
import UiBadge from '../../shared/ui/UiBadge.vue';
import UiPanel from '../../shared/ui/UiPanel.vue';
import type { UiTone } from '../../shared/ui/ui-types';
import ChoiceGroup from '../../shared/workbench/ChoiceGroup.vue';
import {
  buildArtifactSetCompendiumView,
  buildWeaponCompendiumView,
  type CompendiumBuffItem,
  type CompendiumHitItem,
} from './compendium-model';
import CompendiumBuffGrid from './CompendiumBuffGrid.vue';
import CompendiumHitList from './CompendiumHitList.vue';

const props = defineProps<
  | { kind: 'weapon'; weapon: WeaponDefinition }
  | { kind: 'artifact'; artifactSet: ArtifactSetDefinition }
>();

const emit = defineEmits<{ close: [] }>();

interface CompendiumEquipmentSection {
  key: string;
  title: string;
  hitTitle: string;
  buffs: CompendiumBuffItem[];
  hits: CompendiumHitItem[];
  emptyText?: string;
}

const level = ref(90);
const ascension = ref(6);
const refinement = ref(1);

function resetWeaponState(weapon: WeaponDefinition) {
  level.value = weapon.rarity < 3 ? 70 : 90;
  ascension.value = weapon.promotion.length - 1;
  refinement.value = 1;
}

watch(
  () => (props.kind === 'weapon' ? props.weapon.id : undefined),
  () => {
    if (props.kind === 'weapon') resetWeaponState(props.weapon);
  },
  { immediate: true },
);

const weaponView = computed(() =>
  props.kind === 'weapon'
    ? buildWeaponCompendiumView(props.weapon, level.value, ascension.value, refinement.value)
    : null,
);

const setView = computed(() =>
  props.kind === 'artifact'
    ? buildArtifactSetCompendiumView(props.artifactSet)
    : null,
);

const dialogTitle = computed(() => weaponView.value?.name ?? setView.value?.name ?? '');

const refinementOptions = computed(() => {
  const max = weaponView.value?.maxRefinement ?? 1;
  return Array.from({ length: max }, (_, index) => {
    const rank = index + 1;
    return {
      value: rank,
      label: `精${rank}`,
      accessibleLabel: `精炼${rank}阶`,
    };
  });
});

const effectSections = computed<CompendiumEquipmentSection[]>(() => {
  if (weaponView.value) {
    return [
      {
        key: 'weapon',
        title: '武器效果',
        hitTitle: '特效伤害',
        buffs: weaponView.value.buffs,
        hits: weaponView.value.hits,
        emptyText: '该武器无额外特效。',
      },
    ];
  }
  if (setView.value) {
    return setView.value.effectGroups.map(group => ({
      key: String(group.pieces),
      title: group.label,
      hitTitle: '套装伤害',
      buffs: group.buffs,
      hits: group.hits,
    }));
  }
  return [];
});

function onLevelChange(nextLevel: number, nextAscension: number) {
  level.value = nextLevel;
  ascension.value = nextAscension;
}

function onRefinementChange(value: string | number | (string | number)[]) {
  if (Array.isArray(value)) return;
  const next = Number(value);
  if (Number.isFinite(next)) refinement.value = next;
}

function rarityTone(rarity: number): UiTone {
  if (rarity >= 5) return 'warning';
  if (rarity === 4) return 'special';
  if (rarity === 3) return 'info';
  return 'neutral';
}
</script>

<template>
  <OverlayDialog
    editor
    center-title
    class="compendium-dialog"
    :title="dialogTitle"
    @close="emit('close')"
  >
    <div class="ui-stack" data-gap="xl">
      <UiPanel v-if="weaponView" class="compendium-hero">
        <div class="compendium-hero-top">
          <div class="compendium-hero-main">
            <GameIcon
              kind="weapons"
              :id="weaponView.id"
              :name="weaponView.name"
              :size="88"
              :rarity="weaponView.rarity"
              :level="level"
              :refinement="refinement"
            />
            <div class="compendium-hero-identity">
              <h3>{{ weaponView.name }}</h3>
              <div class="ui-cluster">
                <UiBadge size="sm" :tone="rarityTone(weaponView.rarity)">{{ weaponView.rarity }}星</UiBadge>
                <UiBadge size="sm" tone="neutral">{{ weaponView.weaponTypeLabel }}</UiBadge>
              </div>
            </div>
          </div>
          <div class="compendium-hero-controls">
            <LevelPicker
              :level="level"
              :ascension="ascension"
              label="武器等级"
              :maximum="weaponView.maxLevel"
              @change="onLevelChange"
            />
            <ChoiceGroup
              v-if="weaponView.maxRefinement > 1"
              :model-value="refinement"
              :options="refinementOptions"
              label="武器精炼"
              joined
              tone="info"
              @update:model-value="onRefinementChange"
            />
          </div>
        </div>
        <dl class="compendium-stat-grid">
          <div class="compendium-stat-cell">
            <dt>基础攻击力</dt>
            <dd class="ui-tabular">{{ weaponView.baseAttack }}</dd>
          </div>
          <div v-if="weaponView.substat" class="compendium-stat-cell">
            <dt>{{ weaponView.substat.label }}</dt>
            <dd class="ui-tabular">{{ weaponView.substat.valueText }}</dd>
          </div>
        </dl>
      </UiPanel>

      <UiPanel v-else-if="setView" class="compendium-hero">
        <div class="compendium-hero-top">
          <div class="compendium-hero-main">
            <GameIcon
              kind="artifacts"
              :id="setView.id"
              :name="setView.name"
              :size="88"
              :rarity="setView.rarity"
            />
            <div class="compendium-hero-identity">
              <h3>{{ setView.name }}</h3>
              <div class="ui-cluster">
                <UiBadge
                  v-for="rarity in setView.rarities"
                  :key="rarity"
                  size="sm"
                  :tone="rarityTone(rarity)"
                >{{ rarity }}星</UiBadge>
              </div>
            </div>
          </div>
        </div>
        <div class="compendium-piece-strip">
          <div
            v-for="piece in setView.pieces"
            :key="piece.slot"
            class="compendium-piece-chip"
          >
            <GameIcon
              kind="artifacts"
              :id="piece.iconId"
              :name="piece.label"
              :size="48"
              :rarity="setView.rarity"
            />
            <span>{{ piece.label }}</span>
          </div>
        </div>
      </UiPanel>

      <UiPanel
        v-for="section in effectSections"
        :key="section.key"
        class="compendium-section"
      >
        <h3>{{ section.title }}</h3>
        <CompendiumBuffGrid v-if="section.buffs.length" :buffs="section.buffs" />

        <div v-if="section.hits.length" class="ui-stack" data-gap="sm">
          <h4 class="compendium-subsection-title">{{ section.hitTitle }}</h4>
          <CompendiumHitList :hits="section.hits" />
        </div>

        <p
          v-if="section.emptyText && !section.buffs.length && !section.hits.length"
          class="compendium-empty"
        >{{ section.emptyText }}</p>
      </UiPanel>
    </div>
  </OverlayDialog>
</template>
