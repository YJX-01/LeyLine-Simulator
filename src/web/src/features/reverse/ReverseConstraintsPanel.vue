<script setup lang="ts">
import { computed } from 'vue';
import type { Element, PartyInfusionElement } from '@leyline/schema';
import type {
  ReverseDamageGroupFilter,
  ReverseLockedHit,
  ReverseOrdinaryReaction,
  ReverseSearchEstimate,
} from '../../domain/analysis/types';
import { damageGroupNames, reactionNames } from '../../domain/calculator';
import { realElementLabel } from '../../domain/shared/workbench-labels';
import ChoiceGroup from '../../components/ui/ChoiceGroup.vue';
import DisclosureHeading from '../../components/ui/DisclosureHeading.vue';
import GameIcon from '../../components/ui/GameIcon.vue';
import SingleSelectPicker from '../../components/ui/SingleSelectPicker.vue';

const props = defineProps<{
  expanded: boolean;
  running: boolean;
  hasCharacter: boolean;
  lockedHit?: ReverseLockedHit;
  includeStandaloneReactions: boolean;
  damageGroups: readonly ReverseDamageGroupFilter[];
  reactions: readonly ReverseOrdinaryReaction[];
  elements: readonly Element[];
  partyInfusion: 'any' | 'none' | PartyInfusionElement;
  personalInfusion: 'any' | 'true' | 'false';
  absorbedElement: 'any' | 'none' | Element;
  enableBinarySearchStacks: boolean;
  availableReactions: readonly ReverseOrdinaryReaction[];
  availableElements: readonly Element[];
  availableInfusionOptions: {
    party: readonly [PartyInfusionElement, readonly string[]][];
    personal?: { element: string };
    absorbed?: { allowNone: boolean; options: readonly Element[] };
  };
  searchEstimate: ReverseSearchEstimate;
}>();

const emit = defineEmits<{
  toggle: [];
  'update:includeStandaloneReactions': [value: boolean];
  'update:damageGroups': [value: ReverseDamageGroupFilter[]];
  'update:reactions': [value: ReverseOrdinaryReaction[]];
  'update:elements': [value: Element[]];
  'update:partyInfusion': [value: 'any' | 'none' | PartyInfusionElement];
  'update:personalInfusion': [value: 'any' | 'true' | 'false'];
  'update:absorbedElement': [value: 'any' | 'none' | Element];
  'update:enableBinarySearchStacks': [value: boolean];
}>();

const groupOptions = computed<{ value: ReverseDamageGroupFilter; label: string }[]>(() => [
  { value: 'normal', label: damageGroupNames.normal },
  { value: 'charged', label: damageGroupNames.charged },
  { value: 'plunge', label: damageGroupNames.plunge },
  { value: 'skill', label: damageGroupNames.skill },
  { value: 'burst', label: damageGroupNames.burst },
  { value: 'other', label: damageGroupNames.other },
  { value: 'weapon', label: damageGroupNames.weapon },
  { value: 'set', label: damageGroupNames.set },
  ...(props.includeStandaloneReactions
    ? [
      { value: 'reaction' as const, label: '剧变反应' },
      { value: 'lunar-reaction' as const, label: '月曜反应' },
      { value: 'stellar-reaction' as const, label: '星烁反应' },
    ]
    : []),
]);

const reactionOptions = computed(() =>
  props.availableReactions.map(r => ({ value: r, label: reactionNames[r] })),
);
const elementOptions = computed(() =>
  props.availableElements.map(el => ({ value: el, label: realElementLabel(el) })),
);
const partyInfusionOptions = computed(() => [
  { id: 'any', name: '不限' },
  { id: 'none', name: '无附魔' },
  ...props.availableInfusionOptions.party.map(([el, srcs]) => ({
    id: el,
    name: `${realElementLabel(el)}（${srcs.join('、')}）`,
    icon: el,
  })),
]);
const personalInfusionOptions = computed(() => (props.availableInfusionOptions.personal
  ? [
    { id: 'any', name: '不限' },
    { id: 'false', name: '未开启' },
    {
      id: 'true',
      name: `${realElementLabel(props.availableInfusionOptions.personal.element)}附魔`,
      icon: props.availableInfusionOptions.personal.element,
    },
  ]
  : []));
const absorbedOptions = computed(() => {
  const spec = props.availableInfusionOptions.absorbed;
  if (!spec) return [];
  return [
    { id: 'any', name: '不限' },
    ...(spec.allowNone ? [{ id: 'none', name: '无转化' }] : []),
    ...spec.options.map(el => ({ id: el, name: realElementLabel(el), icon: el })),
  ];
});

const estimateText = computed(() => {
  const c = props.searchEstimate.estimatedCombinations;
  if (!props.hasCharacter) return '';
  return c >= 1_000_000 ? '预计组合 >100万' : `预计组合 ${c.toLocaleString('zh-CN')}`;
});
const estimateTone = computed(() => {
  const c = props.searchEstimate.estimatedCombinations;
  return c <= 500 ? 'anemo' : c <= 10_000 ? 'hydro' : 'geo';
});

function readChecked(event: Event): boolean {
  return (event.target as HTMLInputElement).checked;
}
</script>

<template>
  <section
    class="library-section workspace-page-stack workspace-page-stack--md"
    aria-labelledby="reverse-constraints-title"
  >
    <header class="workspace-page-section-head">
      <DisclosureHeading
        title="缩小范围"
        title-id="reverse-constraints-title"
        controls="reverse-constraints-body"
        :expanded="expanded"
        @toggle="emit('toggle')"
      />
      <div class="workspace-page-row workspace-page-row--tight">
        <span class="workspace-page-chip" data-tone="neutral">分段 {{ searchEstimate.candidateHits }}</span>
        <span class="workspace-page-chip" data-tone="neutral">未知增益 {{ searchEstimate.unknownBuffCount }}</span>
        <span class="workspace-page-chip" :data-tone="estimateTone">{{ estimateText }}</span>
      </div>
    </header>

    <div
      id="reverse-constraints-body"
      v-show="expanded"
      class="workspace-page-stack workspace-page-stack--md"
    >
      <div class="workspace-page-stack workspace-page-stack--md constraint-rows">
        <div v-if="!lockedHit" class="workspace-page-stack workspace-page-stack--tight">
          <div class="workspace-page-section-head">
            <span class="workspace-page-label">伤害分组</span>
            <label class="inline-toggle">
              <input
                type="checkbox"
                :checked="includeStandaloneReactions"
                :disabled="running"
                @change="emit('update:includeStandaloneReactions', readChecked($event))"
              >
              <span>包含独立反应</span>
            </label>
          </div>
          <ChoiceGroup
            small
            tone="hydro"
            label="限定伤害分组"
            :model-value="[...damageGroups]"
            :options="groupOptions"
            @update:model-value="emit('update:damageGroups', $event as ReverseDamageGroupFilter[])"
          />
        </div>

        <div
          v-if="availableReactions.length > 1 && lockedHit?.kind !== 'reaction'"
          class="workspace-page-stack workspace-page-stack--tight"
        >
          <span class="workspace-page-label">元素反应</span>
          <ChoiceGroup
            small
            tone="anemo"
            label="限定元素反应"
            :model-value="[...reactions]"
            :options="reactionOptions"
            @update:model-value="emit('update:reactions', $event as ReverseOrdinaryReaction[])"
          />
        </div>

        <div
          v-if="availableElements.length > 1 && !lockedHit"
          class="workspace-page-stack workspace-page-stack--tight"
        >
          <span class="workspace-page-label">伤害元素</span>
          <ChoiceGroup
            small
            tone="electro"
            label="限定伤害元素"
            :model-value="[...elements]"
            :options="elementOptions"
            @update:model-value="emit('update:elements', $event as Element[])"
          />
        </div>

        <div
          v-if="availableInfusionOptions.party.length || availableInfusionOptions.personal || availableInfusionOptions.absorbed"
          class="infusion-grid"
        >
          <div
            v-if="availableInfusionOptions.party.length"
            class="workspace-page-stack workspace-page-stack--tight"
          >
            <span class="workspace-page-label">队伍附魔</span>
            <SingleSelectPicker
              label="队伍附魔"
              :model-value="partyInfusion"
              :options="partyInfusionOptions"
              :disabled="running"
              @update:model-value="emit('update:partyInfusion', $event as 'any' | 'none' | PartyInfusionElement)"
            >
              <template #selected-icon="{ option }">
                <GameIcon v-if="option?.icon" kind="elements" :id="option.icon" :name="option.name" :size="20" />
              </template>
              <template #option-icon="{ option }">
                <GameIcon v-if="option.icon" kind="elements" :id="option.icon" :name="option.name" :size="20" />
              </template>
            </SingleSelectPicker>
          </div>

          <div
            v-if="availableInfusionOptions.personal"
            class="workspace-page-stack workspace-page-stack--tight"
          >
            <span class="workspace-page-label">自身附魔</span>
            <SingleSelectPicker
              label="自身附魔"
              :model-value="personalInfusion"
              :options="personalInfusionOptions"
              :disabled="running"
              @update:model-value="emit('update:personalInfusion', $event as 'any' | 'true' | 'false')"
            >
              <template #selected-icon="{ option }">
                <GameIcon v-if="option?.icon" kind="elements" :id="option.icon" :name="option.name" :size="20" />
              </template>
              <template #option-icon="{ option }">
                <GameIcon v-if="option.icon" kind="elements" :id="option.icon" :name="option.name" :size="20" />
              </template>
            </SingleSelectPicker>
          </div>

          <div
            v-if="availableInfusionOptions.absorbed"
            class="workspace-page-stack workspace-page-stack--tight"
          >
            <span class="workspace-page-label">转化元素</span>
            <SingleSelectPicker
              label="转化元素"
              :model-value="absorbedElement"
              :options="absorbedOptions"
              :disabled="running"
              @update:model-value="emit('update:absorbedElement', $event as 'any' | 'none' | Element)"
            >
              <template #selected-icon="{ option }">
                <GameIcon v-if="option?.icon" kind="elements" :id="option.icon" :name="option.name" :size="20" />
              </template>
              <template #option-icon="{ option }">
                <GameIcon v-if="option.icon" kind="elements" :id="option.icon" :name="option.name" :size="20" />
              </template>
            </SingleSelectPicker>
          </div>
        </div>

        <label class="inline-toggle">
          <input
            type="checkbox"
            :checked="enableBinarySearchStacks"
            :disabled="running"
            @change="emit('update:enableBinarySearchStacks', readChecked($event))"
          >
          <span>大范围层数增益二分反解精确层数</span>
        </label>
      </div>
    </div>
  </section>
</template>
