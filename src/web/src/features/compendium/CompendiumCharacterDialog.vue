<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { CharacterActionsDefinition, CharacterDefinition } from '@leyline/schema';
import {
  asCompendiumElement,
  buildCharacterCompendiumView,
  formatCompendiumSeconds,
} from './compendium-model';
import CompendiumActionList from './CompendiumActionList.vue';
import CompendiumBuffGrid from './CompendiumBuffGrid.vue';
import CompendiumHitList from './CompendiumHitList.vue';
import LevelPicker from '../../entities/account/characters/LevelPicker.vue';
import GameIcon from '../../shared/game/GameIcon.vue';
import OverlayDialog from '../../shared/overlays/OverlayDialog.vue';
import UiBadge from '../../shared/ui/UiBadge.vue';
import UiCard from '../../shared/ui/UiCard.vue';
import UiDisclosureHeading from '../../shared/ui/UiDisclosureHeading.vue';
import UiNumberStepper from '../../shared/ui/UiNumberStepper.vue';
import UiPanel from '../../shared/ui/UiPanel.vue';
import UiRichText from '../../shared/ui/UiRichText.vue';
import UiTable from '../../shared/ui/UiTable.vue';

const props = defineProps<{
  character: CharacterDefinition;
  actions: CharacterActionsDefinition | null;
}>();

const emit = defineEmits<{ close: [] }>();

function defaultExpandedState(): Record<string, boolean> {
  return {
    normal: true,
    skill: true,
    burst: true,
    passives: true,
    constellations: true,
    other: true,
  };
}

const level = ref(90);
const ascension = ref(6);
const talentLevels = ref<{ normal: number; skill: number; burst: number }>({
  normal: 10,
  skill: 10,
  burst: 10,
});
const expanded = ref<Record<string, boolean>>(defaultExpandedState());

watch(
  () => props.character.id,
  () => {
    level.value = 90;
    ascension.value = 6;
    talentLevels.value = { normal: 10, skill: 10, burst: 10 };
    expanded.value = defaultExpandedState();
  },
);

const view = computed(() =>
  buildCharacterCompendiumView(
    props.character,
    props.actions,
    level.value,
    ascension.value,
    talentLevels.value,
  ),
);

const idPrefix = computed(() => `compendium-${view.value.header.id}`);

function onLevelChange(nextLevel: number, nextAscension: number) {
  level.value = nextLevel;
  ascension.value = nextAscension;
}
</script>

<template>
  <OverlayDialog
    editor
    center-title
    class="compendium-dialog"
    :title="view.header.name"
    @close="emit('close')"
  >
    <div class="ui-stack" data-gap="xl">
      <UiPanel class="compendium-hero">
        <div class="compendium-hero-top">
          <div class="compendium-hero-main">
            <GameIcon
              kind="characters"
              :id="view.header.portraitId"
              :name="view.header.name"
              :size="88"
              :rarity="view.header.rarity ?? undefined"
            />
            <div class="compendium-hero-identity">
              <div class="ui-cluster">
                <h3>{{ view.header.name }}</h3>
                <span v-if="view.header.title" class="compendium-subtitle">{{ view.header.title }}</span>
              </div>
              <div class="ui-cluster">
                <UiBadge
                  :element="asCompendiumElement(view.header.element)"
                  variant="soft"
                  size="sm"
                >{{ view.header.elementLabel }}</UiBadge>
                <UiBadge tone="neutral" variant="outline" size="sm">{{ view.header.weaponTypeLabel }}</UiBadge>
                <UiBadge
                  v-if="view.header.rarity !== null"
                  tone="warning"
                  variant="soft"
                  size="sm"
                >{{ view.header.rarity }}星</UiBadge>
                <UiBadge
                  v-if="view.header.region"
                  tone="neutral"
                  variant="outline"
                  size="sm"
                >{{ view.header.region }}</UiBadge>
                <UiBadge
                  v-if="view.header.hexerei"
                  tone="special"
                  variant="soft"
                  size="sm"
                >魔导</UiBadge>
              </div>
              <UiRichText v-if="view.header.description" :text="view.header.description" class-name="compendium-rich-text" />
            </div>
          </div>
          <div class="compendium-hero-controls">
            <LevelPicker
              :level="level"
              :ascension="ascension"
              label="角色等级"
              :maximum="100"
              @change="onLevelChange"
            />
          </div>
        </div>
        <div class="compendium-stat-grid">
          <div
            v-for="stat in view.stats"
            :key="stat.key"
            class="compendium-stat-cell"
            :class="{ 'is-specialized': stat.isSpecialized }"
          >
            <span>{{ stat.label }}</span>
            <strong class="ui-tabular">{{ stat.value }}</strong>
          </div>
        </div>
      </UiPanel>

      <UiPanel
        v-for="skill in view.talents"
        :key="skill.id"
        class="compendium-section compendium-skill-section"
        :data-element="asCompendiumElement(skill.element)"
        :data-testid="`compendium-skill-${skill.category}`"
      >
        <div class="compendium-section-head">
          <div class="ui-cluster">
            <GameIcon kind="skills" :id="skill.iconId" :size="36" />
            <UiBadge tone="info" variant="soft" size="sm">{{ skill.shortLabel }}</UiBadge>
            <UiDisclosureHeading
              :title="skill.name"
              :expanded="expanded[skill.category]"
              :controls="`${idPrefix}-skill-${skill.category}`"
              @toggle="expanded[skill.category] = !expanded[skill.category]"
            />
          </div>
          <div class="ui-cluster">
            <UiBadge
              v-if="skill.cooldownText"
              tone="neutral"
              variant="outline"
              size="sm"
            >冷却 {{ skill.cooldownText }}</UiBadge>
            <UiBadge
              v-if="skill.energyText"
              tone="neutral"
              variant="outline"
              size="sm"
            >能量 {{ skill.energyText }}</UiBadge>
            <UiBadge
              v-if="skill.charges"
              tone="neutral"
              variant="outline"
              size="sm"
            >次数 {{ skill.charges }}</UiBadge>
            <UiNumberStepper
              v-model="talentLevels[skill.category]"
              :minimum="1"
              :maximum="15"
              :label="`${skill.name}等级`"
            />
          </div>
        </div>

        <div
          v-show="expanded[skill.category]"
          :id="`${idPrefix}-skill-${skill.category}`"
          class="ui-stack"
          data-gap="md"
        >
          <UiRichText v-if="skill.description" :text="skill.description" class-name="compendium-rich-text" />
          <UiRichText
            v-if="skill.flavorText"
            :text="skill.flavorText"
            class-name="compendium-flavor-text"
          />

          <UiTable
            v-if="skill.details.length"
            class="compendium-detail-table"
            compact
            :label="`${skill.name}数值`"
          >
            <tbody>
              <tr v-for="(row, index) in skill.details" :key="`${row.label}-${index}`">
                <th scope="row">{{ row.label }}</th>
                <td>{{ row.value }}</td>
              </tr>
            </tbody>
          </UiTable>

          <div v-if="skill.actions.length" class="ui-stack" data-gap="sm">
            <h4 class="compendium-subsection-title">动作衍生与帧数</h4>
            <CompendiumActionList
              :actions="skill.actions"
              :section-id="`${idPrefix}-${skill.category}`"
            />
          </div>

          <div v-if="skill.buffs.length" class="ui-stack" data-gap="sm">
            <h4 class="compendium-subsection-title">关联增益</h4>
            <CompendiumBuffGrid :buffs="skill.buffs" />
          </div>
        </div>
      </UiPanel>

      <UiPanel v-if="view.passives.length" class="compendium-section">
        <div class="compendium-section-head">
          <UiDisclosureHeading
            title="固有天赋"
            :expanded="expanded.passives"
            :controls="`${idPrefix}-passives`"
            @toggle="expanded.passives = !expanded.passives"
          />
        </div>
        <div
          v-show="expanded.passives"
          :id="`${idPrefix}-passives`"
          class="ui-stack"
          data-gap="md"
        >
          <UiCard
            v-for="passive in view.passives"
            :key="passive.id"
            as="article"
            class="compendium-entry-card"
          >
            <div class="compendium-entry-head ui-cluster">
              <GameIcon kind="skills" :id="passive.iconId" :size="36" />
              <strong>{{ passive.name }}</strong>
              <UiBadge tone="neutral" variant="outline" size="sm">{{ passive.unlockLabel }}</UiBadge>
            </div>
            <UiRichText v-if="passive.description" :text="passive.description" class-name="compendium-rich-text" />
            <div v-if="passive.hits.length" class="ui-stack" data-gap="sm">
              <h4 class="compendium-subsection-title">派生命中</h4>
              <CompendiumHitList :hits="passive.hits" />
            </div>
            <CompendiumBuffGrid v-if="passive.buffs.length" :buffs="passive.buffs" />
          </UiCard>
        </div>
      </UiPanel>

      <UiPanel v-if="view.constellations.length" class="compendium-section">
        <div class="compendium-section-head">
          <UiDisclosureHeading
            title="命之座"
            :expanded="expanded.constellations"
            :controls="`${idPrefix}-constellations`"
            @toggle="expanded.constellations = !expanded.constellations"
          />
        </div>
        <div
          v-show="expanded.constellations"
          :id="`${idPrefix}-constellations`"
          class="ui-stack"
          data-gap="md"
        >
          <UiCard
            v-for="constellation in view.constellations"
            :key="constellation.rank"
            as="article"
            class="compendium-entry-card"
            :data-element="asCompendiumElement(view.header.element)"
          >
            <div class="compendium-entry-head ui-cluster">
              <GameIcon kind="constellations" :id="constellation.iconId" :size="36" monochrome />
              <strong>{{ constellation.rank }}命 {{ constellation.name }}</strong>
              <UiBadge
                v-for="tag in constellation.bonusTags"
                :key="tag"
                size="sm"
                tone="primary"
                variant="soft"
              >{{ tag }}</UiBadge>
            </div>
            <UiRichText v-if="constellation.description" :text="constellation.description" class-name="compendium-rich-text" />
            <div v-if="constellation.hits.length" class="ui-stack" data-gap="sm">
              <h4 class="compendium-subsection-title">派生命中</h4>
              <CompendiumHitList :hits="constellation.hits" />
            </div>
            <CompendiumBuffGrid v-if="constellation.buffs.length" :buffs="constellation.buffs" />
          </UiCard>
        </div>
      </UiPanel>

      <UiPanel v-if="view.hasOtherDerivatives" class="compendium-section">
        <div class="compendium-section-head">
          <UiDisclosureHeading
            title="其他衍生"
            :expanded="expanded.other"
            :controls="`${idPrefix}-other`"
            @toggle="expanded.other = !expanded.other"
          />
        </div>
        <div
          v-show="expanded.other"
          :id="`${idPrefix}-other`"
          class="ui-stack"
          data-gap="md"
        >
          <div v-if="view.otherDerivatives.actions.length" class="ui-stack" data-gap="sm">
            <h4 class="compendium-subsection-title">动作衍生与帧数</h4>
            <CompendiumActionList
              :actions="view.otherDerivatives.actions"
              :section-id="`${idPrefix}-other`"
            />
          </div>
          <div v-if="view.otherDerivatives.buffs.length" class="ui-stack" data-gap="sm">
            <h4 class="compendium-subsection-title">关联增益</h4>
            <CompendiumBuffGrid :buffs="view.otherDerivatives.buffs" />
          </div>
          <div v-if="view.otherDerivatives.states.length" class="ui-stack" data-gap="sm">
            <h4 class="compendium-subsection-title">其他状态</h4>
            <div class="ui-cluster">
              <UiBadge
                v-for="state in view.otherDerivatives.states"
                :key="state.key"
                size="sm"
                tone="warning"
                variant="soft"
              >{{ state.durationMs !== null ? `${state.label} ${formatCompendiumSeconds(state.durationMs)}` : state.label }}</UiBadge>
            </div>
          </div>
        </div>
      </UiPanel>
    </div>
  </OverlayDialog>
</template>
