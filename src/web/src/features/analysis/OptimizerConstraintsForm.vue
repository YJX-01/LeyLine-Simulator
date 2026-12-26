<script setup lang="ts">
import { computed } from 'vue';
import type { StatKey } from '@leyline/schema';
import ChoiceGroup from '../../components/ui/ChoiceGroup.vue';
import GameIcon from '../../components/ui/GameIcon.vue';
import StatLabel from '../../components/ui/StatLabel.vue';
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
  <section class="ui-panel-section config-block" aria-label="套装限定">
    <div class="ui-panel-head config-block-head">
      <h3>套装限定</h3>
      <ChoiceGroup
        joined
        small
        tone="anemo"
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

    <div v-else class="set22-list">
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
        <button
          type="button"
          class="ui-action soft"
          data-accent="pyro"
          data-size="md"
          :disabled="set22Pairs.length <= 1"
          :aria-label="`删除第 ${index + 1} 组 2+2 组合`"
          @click="emit('remove-pair', index)"
        >删除</button>
      </div>
      <div class="ui-control-row set22-actions">
        <button
          type="button"
          class="ui-action soft"
          data-accent="anemo"
          data-size="md"
          @click="emit('add-pair')"
        >添加 2+2 组合</button>
      </div>
    </div>
  </section>

  <section class="ui-panel-section config-block" aria-label="主词条筛选">
    <div class="ui-panel-head config-block-head">
      <h3>主词条筛选</h3>
    </div>
    <div class="main-filter-grid">
      <div
        v-for="slotCfg in variableSlotConfigs"
        :key="slotCfg.slot"
        class="main-filter-row"
      >
        <span class="slot-filter-label">{{ slotCfg.label }}</span>
        <div
          class="ui-control-row main-chip-group"
          role="group"
          :aria-label="`${slotCfg.label}主词条`"
        >
          <button
            type="button"
            class="main-chip"
            :aria-pressed="mainStatFilters[slotCfg.slot].length === 0"
            @click="emit('clear-slot-main-stats', slotCfg.slot)"
          >不限</button>
          <button
            v-for="stat in slotCfg.stats"
            :key="stat"
            type="button"
            class="main-chip"
            :aria-pressed="mainStatFilters[slotCfg.slot].includes(stat)"
            @click="emit('toggle-main-stat', slotCfg.slot, stat)"
          >
            <StatLabel :stat="stat" icon-only :size="16" />
            <StatLabel :stat="stat" short />
          </button>
        </div>
      </div>
    </div>
  </section>

  <section class="ui-panel-section config-block" aria-label="面板下限约束">
    <div class="ui-panel-head config-block-head">
      <h3>{{ panelConstraintTitle || '面板下限' }}</h3>
    </div>
    <div class="stat-constraints-grid">
      <label
        v-for="field in statConstraintFields"
        :key="field.key"
        class="ui-field-group constraint-field"
      >
        <span class="constraint-label">{{ field.label }}</span>
        <span class="constraint-input-box ui-control">
          <input
            :value="statConstraintInputs[field.key]"
            type="number"
            min="0"
            step="any"
            placeholder="不限"
            autocomplete="off"
            :aria-label="`${field.label}下限`"
            @input="emit('update-stat-constraint', field.key, readInputValue($event))"
          >
          <b v-if="field.unit" class="constraint-unit" aria-hidden="true">{{ field.unit }}</b>
        </span>
      </label>
    </div>
  </section>
</template>
