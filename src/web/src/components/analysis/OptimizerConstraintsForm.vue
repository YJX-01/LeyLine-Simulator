<script setup lang="ts">
import { computed } from 'vue';
import type { StatKey } from '@leyline/schema';
import ChoiceGroup from '../ui/ChoiceGroup.vue';
import GameIcon from '../ui/GameIcon.vue';
import StatLabel from '../ui/StatLabel.vue';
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
  <section class="config-block" aria-label="套装限定">
    <div class="config-block-head">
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
      <div class="set22-actions">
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

  <section class="config-block" aria-label="主词条筛选">
    <div class="config-block-head">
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
          class="main-chip-group"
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

  <section class="config-block" aria-label="面板下限约束">
    <div class="config-block-head">
      <h3>{{ panelConstraintTitle || '面板下限' }}</h3>
    </div>
    <div class="stat-constraints-grid">
      <label
        v-for="field in statConstraintFields"
        :key="field.key"
        class="constraint-field"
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

<style scoped>
.config-block {
  display: grid;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  min-width: 0;
}

.config-block-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  min-width: 0;
}

.config-block-head h3 {
  margin: 0;
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 700;
}

.set4-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.set4-row select {
  flex: 1 1 auto;
  min-width: 0;
}

.set-preview-icon {
  flex: none;
}

.set22-list {
  display: grid;
  gap: 8px;
  min-width: 0;
}

.set22-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.set22-pick {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.set22-pick select {
  flex: 1 1 auto;
  min-width: 0;
}

.pair-join-tag {
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 700;
  white-space: nowrap;
}

.set22-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.main-filter-grid {
  display: grid;
  gap: 10px;
  min-width: 0;
}

.main-filter-row {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr);
  align-items: start;
  gap: 8px 10px;
  min-width: 0;
}

.slot-filter-label {
  display: inline-flex;
  align-items: center;
  min-height: var(--control-height-md);
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 700;
  white-space: nowrap;
}

.main-chip-group {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.main-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 600;
  white-space: nowrap;
}

.main-chip[aria-pressed='true'] {
  border-color: var(--element-anemo-primary);
  background: var(--element-anemo-light);
  color: var(--element-anemo-deep);
  font-weight: 700;
}

.stat-constraints-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 148px), 1fr));
  gap: 8px 10px;
  min-width: 0;
}

.constraint-field {
  display: grid;
  gap: 5px;
  min-width: 0;
}

.constraint-label {
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 600;
}

.constraint-input-box {
  display: flex;
  align-items: center;
  gap: 4px;
  height: var(--control-height-lg);
  min-height: var(--control-height-lg);
  padding: 0 10px;
  background: var(--surface-raised);
}

.constraint-input-box:has(input:focus-visible) {
  outline: 2px solid var(--focus);
  outline-offset: -2px;
}

.constraint-input-box input {
  min-width: 0;
  width: 100%;
  height: 36px;
  min-height: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--ink);
  font-size: var(--font-control);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  appearance: textfield;
}

.constraint-input-box input:focus-visible {
  outline: none;
}

.constraint-input-box input::-webkit-inner-spin-button,
.constraint-input-box input::-webkit-outer-spin-button {
  appearance: none;
}

.constraint-unit {
  flex: none;
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 700;
}

@media (max-width: 720px) {
  .set22-row {
    grid-template-columns: minmax(0, 1fr);
    padding: 8px;
    border: 1px solid var(--line);
    border-radius: var(--control-radius);
    background: var(--surface-raised);
  }

  .main-filter-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
  }
}
</style>
