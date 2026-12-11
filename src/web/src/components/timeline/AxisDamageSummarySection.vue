<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { EvaluationResult, Project } from '@leyline/schema';
import {
  buildTimelineDamageChoices,
  type TimelineDamageDiagnosis,
} from '../../domain/timeline';
import { damageNumber, formatCritical, formatExpected } from '../../domain/calculator';
import { realPartsLabels } from '../../domain/shared/workbench-labels';
import CalculatorBuffSummaryCard from '../calculator/CalculatorBuffSummaryCard.vue';
import CalculatorDamageCard from '../calculator/CalculatorDamageCard.vue';
import FormulaDrilldown from '../calculator/FormulaDrilldown.vue';

const props = defineProps<{
  project: Project;
  selected: Project['timeline'][number];
  selectedResult?: EvaluationResult['points'][number];
  diagnosis: TimelineDamageDiagnosis;
}>();

const selectedFactorIds = ref<string[]>([]);
watch(() => props.selected.id, () => { selectedFactorIds.value = []; });

const matchedHitChoice = computed(() => {
  if (!props.selected.damage) return undefined;
  const target = props.selected.damage.hit;
  const bundle = buildTimelineDamageChoices(props.project, props.selected.actor);
  return bundle.all.find(choice =>
    choice.ref.hitId === target.hitId
    && choice.ref.definition.id === target.definition.id
    && choice.ref.definition.namespace === target.definition.namespace,
  );
});

const critMode = computed(() => props.selected.damage?.crit ?? 'expected');
const critModeLabel = computed(() => {
  if (props.selected.reactionEvent) return '反应伤害值';
  if (critMode.value === 'critical') return '暴击伤害值';
  if (critMode.value === 'noncritical') return '未暴击伤害';
  return '期望伤害值';
});

const formattedCalculatorDamage = computed(() => {
  const val = props.selectedResult?.value;
  if (val === null || val === undefined || !Number.isFinite(val)) return '待确认';
  return critMode.value === 'critical' ? formatCritical(val) : formatExpected(val);
});

const exactDamageTitle = computed(() => {
  const val = props.selectedResult?.value;
  return val != null && Number.isFinite(val) ? `精确值：${damageNumber(val)}` : undefined;
});

const formatNumber = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '待确认'
    : value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 4 });
</script>

<template>
  <div class="damage-hero-band">
    <div class="damage-hero-top-row" :class="{ 'single-col': !(matchedHitChoice || selected.reactionEvent) }">
      <div v-if="matchedHitChoice || selected.reactionEvent" class="calc-damage-card-shell">
        <CalculatorDamageCard
          v-if="matchedHitChoice"
          class="equipment-slot-card"
          data-density="compact"
          :hit="matchedHitChoice"
        />
        <CalculatorDamageCard
          v-else-if="selected.reactionEvent"
          class="equipment-slot-card"
          data-density="compact"
          :family="selected.reactionEvent.family"
          :element="selected.reactionEvent.element"
          :rules="project.reactionRules"
          :coefficient="selected.reactionEvent.coefficient"
          single-contributor
        />
      </div>
      <CalculatorBuffSummaryCard
        class="calc-buff-card-shell"
        :buff-icons="diagnosis.activeBuffIcons"
        heading="生效增益"
        empty-label="暂无生效增益"
        tooltip-id="timeline-damage-buff-summary"
        :interactive="false"
        compact
      />
    </div>
    <div class="damage-totals">
      <div class="inspector-damage" :class="critMode === 'critical' ? 'critical-total' : 'expected-total'">
        <span>{{ critModeLabel }}</span>
        <strong :title="exactDamageTitle">{{ formattedCalculatorDamage }}</strong>
      </div>
      <div class="damage-meta-total">
        <span>命中时刻</span>
        <strong class="meta-total-val">{{ (selected.timeMs / 1000).toFixed(2) }}s（{{ selected.timeMs }}ms）</strong>
      </div>
    </div>
    <div v-if="diagnosis.formulaTree" class="inspector-formula-wrap">
      <FormulaDrilldown :node="diagnosis.formulaTree" v-model:selected-ids="selectedFactorIds" show-header compact />
    </div>
    <div v-else-if="selectedResult?.real" class="axis-kv-grid">
      <div v-if="selectedResult.real.baseDamage != null" class="axis-kv-line">
        <span>技能基数</span>
        <strong>{{ formatNumber(selectedResult.real.baseDamage) }}</strong>
      </div>
      <div v-if="selectedResult.real.baseDamageBonus != null && selectedResult.real.baseDamageBonus !== 0" class="axis-kv-line">
        <span>附加基础</span>
        <strong>{{ formatNumber(selectedResult.real.baseDamageBonus) }}</strong>
      </div>
      <div v-for="(value, key) in selectedResult.real.parts" :key="key" class="axis-kv-line">
        <span>{{ realPartsLabels[key] }}</span>
        <strong>{{ formatNumber(value) }}</strong>
      </div>
    </div>
  </div>

  <div
    v-if="selectedResult?.value == null && diagnosis.blockingErrors.length"
    class="missing-panel"
    role="region"
    aria-label="计算阻断"
  >
    <span class="axis-block-label missing-title">
      无法计算（{{ diagnosis.blockingErrors.length }}）
    </span>
    <ul class="blocking-error-list">
      <li v-for="message in diagnosis.blockingErrors" :key="message">{{ message }}</li>
    </ul>
  </div>
</template>

<style scoped>
.damage-hero-band {
  display: grid;
  gap: 8px;
  min-width: 0;
}

.damage-hero-top-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  align-items: stretch;
  min-width: 0;
}

.damage-hero-top-row.single-col {
  grid-template-columns: minmax(0, 1fr);
}

.calc-damage-card-shell {
  min-width: 0;
  display: grid;
  align-items: stretch;
}

.calc-damage-card-shell :deep(.choice-card.equipment-slot-card) {
  box-sizing: border-box;
  min-height: 0;
  padding: 10px 12px;
}

.calc-damage-card-shell :deep(.details) {
  gap: 5px;
}

.calc-damage-card-shell :deep(.choice-head) {
  grid-template-columns: 40px minmax(0, 1fr);
  gap: 8px;
}

.calc-damage-card-shell :deep(.portrait) {
  width: 40px;
  height: 40px;
}

.calc-damage-card-shell :deep(.portrait > *) {
  transform: scale(0.86);
}

.calc-damage-card-shell :deep(.title),
.calc-damage-card-shell :deep(.title strong) {
  font-size: var(--font-body);
  line-height: 1.3;
}

.calc-damage-card-shell :deep(.official),
.calc-damage-card-shell :deep(.source),
.calc-damage-card-shell :deep(.meta-tag),
.calc-damage-card-shell :deep(.meta-row),
.calc-damage-card-shell :deep(.note),
.calc-damage-card-shell :deep(.value),
.calc-damage-card-shell :deep(.code),
.calc-damage-card-shell :deep(.scope-tag),
.calc-damage-card-shell :deep(.origin-tag) {
  font-size: var(--font-timeline-compact);
  line-height: 1.3;
}

.calc-damage-card-shell :deep(.code),
.calc-damage-card-shell :deep(.origin-tag) {
  min-height: 20px;
  padding: 0 6px;
}

.calc-damage-card-shell :deep(.note) {
  -webkit-line-clamp: 1;
  line-clamp: 1;
}

.calc-damage-card-shell :deep(.value) {
  -webkit-line-clamp: 1;
  line-clamp: 1;
  padding: 3px 7px;
}

.calc-buff-card-shell {
  min-width: 0;
  height: 100%;
}

@media (max-width: 480px) {
  .damage-hero-top-row {
    grid-template-columns: minmax(0, 1fr);
  }
}

.damage-totals {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  padding: 9px 12px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  font-variant-numeric: tabular-nums;
}

.damage-totals > div {
  display: grid;
  gap: 2px;
  min-width: 0;
  padding-inline: 4px;
}

.damage-totals > div + div {
  padding-left: 14px;
  border-left: 1px solid var(--line);
}

.inspector-damage strong {
  font-size: 20px;
  font-weight: 700;
  line-height: 1.15;
  overflow-wrap: anywhere;
}

.critical-total {
  color: var(--element-pyro-deep);
}

.expected-total {
  color: var(--element-anemo-deep);
}

.damage-meta-total {
  color: var(--muted);
  align-content: center;
}

.meta-total-val {
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 700;
}

.inspector-formula-wrap {
  min-width: 0;
  max-width: 100%;
}

.inspector-formula-wrap :deep(.formula-cascade) {
  font-size: var(--font-timeline-compact);
}

.inspector-formula-wrap :deep(.formula-card) {
  padding: 5px 8px;
  font-size: var(--font-timeline-compact);
}

.inspector-formula-wrap :deep(.card-value),
.inspector-formula-wrap :deep(.card-inline-note),
.inspector-formula-wrap :deep(.layer-title),
.inspector-formula-wrap :deep(.layer-value),
.inspector-formula-wrap :deep(.layer-inline-note),
.inspector-formula-wrap :deep(.formula-op),
.inspector-formula-wrap :deep(.weight-tag),
.inspector-formula-wrap :deep(.layer-collapse),
.inspector-formula-wrap :deep(.state-pill) {
  font-size: var(--font-timeline-compact);
}

.missing-panel {
  display: grid;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--control-radius);
  border: 1px solid var(--element-pyro-primary);
  background: color-mix(in srgb, var(--element-pyro-light) 42%, var(--surface));
  min-width: 0;
}

.missing-title {
  color: var(--element-pyro-deep);
}

.blocking-error-list {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 4px;
  color: var(--element-pyro-deep);
}
</style>
