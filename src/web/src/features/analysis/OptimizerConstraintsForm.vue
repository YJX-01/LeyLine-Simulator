<script setup lang="ts">
import { computed } from 'vue';
import type { StatKey } from '@leyline/schema';
import ChoiceGroup from '../../shared/workbench/ChoiceGroup.vue';
import GameIcon from '../../shared/game/GameIcon.vue';
import StatLabel from '../../shared/game/StatLabel.vue';
import UiButton from '../../shared/ui/UiButton.vue';
import UiCard from '../../shared/ui/UiCard.vue';
import UiField from '../../shared/ui/UiField.vue';
import {
  setModeOptions,
  setOptionLabel,
  statConstraintFields,
  variableSlotConfigs,
  type ConstraintFieldKey,
  type SetChoiceOption,
  type SetConstraintMode,
  type SetPairRow,
  type VariableMainSlot,
} from './optimizer-view-model';

const props = defineProps<{
  setMode: SetConstraintMode;
  set4Id: string;
  set22Pairs: readonly SetPairRow[];
  availableSetChoices: readonly SetChoiceOption[];
  mainStatFilters: Readonly<Record<VariableMainSlot, readonly StatKey[]>>;
  statConstraintInputs: Readonly<Record<ConstraintFieldKey, string>>;
  panelConstraintTitle?: string;
}>();

const fourPieceSetChoices = computed(() =>
  props.availableSetChoices.filter(choice => choice.supports4pc !== false),
);

const emit = defineEmits<{
  'update:setMode': [value: SetConstraintMode];
  'update:set4Id': [value: string];
  'update-pair': [index: number, side: 'a' | 'b', value: string];
  'add-pair': [];
  'remove-pair': [index: number];
  'toggle-main-stat': [slot: VariableMainSlot, stat: StatKey];
  'clear-slot-main-stats': [slot: VariableMainSlot];
  'update-stat-constraint': [key: ConstraintFieldKey, value: string];
}>();

function readSelectValue(event: Event): string {
  return (event.target as HTMLSelectElement).value;
}

function readInputValue(event: Event): string {
  return (event.target as HTMLInputElement).value;
}
</script>

<template>
  <UiCard role="region" surface="base" padding="md" class="config-block" aria-label="套装限定">
    <div class="ui-split">
      <h3 class="subblock-title">套装限定</h3>
      <ChoiceGroup
        joined
        small
        tone="primary"
        label="套装限定模式"
        :model-value="setMode"
        :options="setModeOptions"
        @update:model-value="emit('update:setMode', $event as SetConstraintMode)"
      />
    </div>

    <div v-if="setMode === 'set4'" class="set4-row">
      <GameIcon
        v-if="set4Id"
        kind="artifacts"
        :id="set4Id"
        :size="36"
        class="set-preview-icon"
      />
      <select
        :value="set4Id"
        class="ui-control"
        aria-label="指定 4 件套"
        @change="emit('update:set4Id', readSelectValue($event))"
      >
        <option
          v-for="choice in fourPieceSetChoices"
          :key="choice.id"
          :value="choice.id"
        >{{ setOptionLabel(choice) }}</option>
      </select>
    </div>

    <div v-else class="ui-stack" data-gap="md">
      <div
        v-for="(row, index) in set22Pairs"
        :key="row.id"
        class="set22-row"
      >
        <div class="set22-pick">
          <GameIcon
            v-if="row.a"
            kind="artifacts"
            :id="row.a"
            :size="32"
            class="set-preview-icon"
          />
          <select
            :value="row.a"
            class="ui-control"
            :aria-label="`第 ${index + 1} 组套装 A`"
            @change="emit('update-pair', index, 'a', readSelectValue($event))"
          >
            <option
              v-for="choice in availableSetChoices"
              :key="choice.id"
              :value="choice.id"
            >{{ setOptionLabel(choice) }}</option>
          </select>
        </div>
        <span class="pair-join-tag">2件 +</span>
        <div class="set22-pick">
          <GameIcon
            v-if="row.b"
            kind="artifacts"
            :id="row.b"
            :size="32"
            class="set-preview-icon"
          />
          <select
            :value="row.b"
            class="ui-control"
            :aria-label="`第 ${index + 1} 组套装 B`"
            @change="emit('update-pair', index, 'b', readSelectValue($event))"
          >
            <option
              v-for="choice in availableSetChoices"
              :key="choice.id"
              :value="choice.id"
            >{{ setOptionLabel(choice) }}</option>
          </select>
        </div>
        <span class="pair-join-tag">2件</span>
        <UiButton
          variant="soft"
          tone="danger"
          size="md"
          :disabled="set22Pairs.length <= 1"
          :aria-label="`删除第 ${index + 1} 组 2+2 组合`"
          @click="emit('remove-pair', index)"
        >删除</UiButton>
      </div>
      <div class="ui-cluster">
        <UiButton
          variant="soft"
          tone="primary"
          size="md"
          @click="emit('add-pair')"
        >添加 2+2 组合</UiButton>
      </div>
    </div>
  </UiCard>

  <UiCard role="region" surface="base" padding="md" class="config-block" aria-label="主词条筛选">
    <div class="ui-split">
      <h3 class="subblock-title">主词条筛选</h3>
    </div>
    <div class="ui-stack" data-gap="md">
      <div
        v-for="slotCfg in variableSlotConfigs"
        :key="slotCfg.slot"
        class="main-filter-row"
      >
        <span class="slot-filter-label">{{ slotCfg.label }}</span>
        <div
          class="ui-cluster"
          data-gap="sm"
          role="group"
          :aria-label="`${slotCfg.label}主词条`"
        >
          <UiButton
            variant="outline"
            tone="primary"
            size="md"
            :pressed="mainStatFilters[slotCfg.slot].length === 0"
            class="main-chip"
            @click="emit('clear-slot-main-stats', slotCfg.slot)"
          >不限</UiButton>
          <UiButton
            v-for="stat in slotCfg.stats"
            :key="stat"
            variant="outline"
            tone="primary"
            size="md"
            :pressed="mainStatFilters[slotCfg.slot].includes(stat)"
            class="main-chip"
            @click="emit('toggle-main-stat', slotCfg.slot, stat)"
          >
            <StatLabel :stat="stat" icon-only :size="16" />
            <StatLabel :stat="stat" short />
          </UiButton>
        </div>
      </div>
    </div>
  </UiCard>

  <UiCard role="region" surface="base" padding="md" class="config-block" aria-label="面板下限约束">
    <div class="ui-split">
      <h3 class="subblock-title">{{ panelConstraintTitle || '面板下限' }}</h3>
    </div>
    <div class="ui-auto-grid stat-constraints-grid" data-gap="md">
      <UiField
        v-for="field in statConstraintFields"
        :key="field.key"
        :label="field.label"
        :for-id="`opt-stat-${field.key}`"
        :unit="field.unit"
        class="constraint-field"
      >
        <input
          :id="`opt-stat-${field.key}`"
          :value="statConstraintInputs[field.key]"
          type="number"
          min="0"
          step="any"
          placeholder="不限"
          autocomplete="off"
          :aria-label="`${field.label}下限`"
          @input="emit('update-stat-constraint', field.key, readInputValue($event))"
        >
      </UiField>
    </div>
  </UiCard>
</template>
