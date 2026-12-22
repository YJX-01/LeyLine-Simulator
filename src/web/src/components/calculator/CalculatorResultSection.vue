<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import type { AxisResponse, Build, DamageRequest, Project } from '@leyline/schema';
import type { CalculatorBuff } from '../../domain/calculator/buffs';
import { damageNumber } from '../../domain/calculator/factors';
import {
  damageVisualAttrs,
  formatCritical,
  formatExpected,
  type DamageNumberVisual,
} from '../../domain/calculator';
import CalculatorFactorCards from './CalculatorFactorCards.vue';
import DisclosureHeading from '../ui/DisclosureHeading.vue';

type EvaluationPoint = AxisResponse['result']['points'][number];

const props = defineProps<{
  expanded: boolean;
  working: boolean;
  hasBaseline: boolean;
  selectedLabel: string;
  result?: AxisResponse['result'];
  criticalResult?: AxisResponse['result'];
  expectedResult?: AxisResponse['result'];
  baselineCriticalResult?: AxisResponse['result'];
  baselineExpectedResult?: AxisResponse['result'];
  point?: EvaluationPoint;
  criticalPoint?: EvaluationPoint;
  expectedPoint?: EvaluationPoint;
  baselineCriticalPoint?: EvaluationPoint;
  baselineExpectedPoint?: EvaluationPoint;
  criticalDelta?: number;
  expectedDelta?: number;
  teamRequirement?: string;
  guaranteedCrit: boolean;
  damage: DamageRequest;
  damageVisual?: DamageNumberVisual;
  buffs: CalculatorBuff[];
  build?: Build;
  actors?: Project['candidate']['actors'];
  formatUnavailable: (assessment: AxisResponse['result'] | undefined, record: EvaluationPoint | undefined) => string;
}>();

const showWorking = ref(false);
let workingTimer = 0;
watch(() => props.working, active => {
  if (workingTimer) {
    window.clearTimeout(workingTimer);
    workingTimer = 0;
  }
  if (!active) {
    showWorking.value = false;
    return;
  }
  workingTimer = window.setTimeout(() => {
    workingTimer = 0;
    if (props.working) showWorking.value = true;
  }, 200);
}, { immediate: true });
onBeforeUnmount(() => {
  if (workingTimer) window.clearTimeout(workingTimer);
});

const emit = defineEmits<{
  'toggle-expanded': [];
  'pin-baseline': [];
  'end-comparison': [];
  calculate: [];
}>();
</script>

<template>
  <section class="library-section calculator-result" aria-label="计算结果">
    <header class="result-heading">
      <DisclosureHeading title="伤害结果" controls="calculator-result-details" :expanded="expanded" @toggle="emit('toggle-expanded')" />
      <div class="library-page-actions">
        <span v-if="showWorking" class="library-page-status" role="status">计算中…</span>
        <button class="ui-action soft" v-if="!hasBaseline && point?.value != null" data-accent="anemo" :disabled="working" @click="emit('pin-baseline')">设为比较基准</button>
        <button v-if="hasBaseline" class="ui-action soft" data-accent="pyro" @click="emit('end-comparison')">结束对照</button>
        <button v-if="!working && !result && selectedLabel" class="ui-action soft" data-accent="anemo" @click="emit('calculate')">重新计算</button>
      </div>
    </header>
    <div class="damage-totals" :class="{ 'is-updating': showWorking }">
      <div class="critical-total"><span class="damage-label-styled" :data-damage-element="damageVisual?.element">暴击伤害</span>
        <output
          v-if="result"
          data-testid="calculator-critical"
          :class="criticalPoint?.value != null ? 'damage-number-styled' : undefined"
          v-bind="criticalPoint?.value != null ? damageVisualAttrs(damageVisual) : {}"
          :title="criticalPoint?.value != null ? '精确值：' + damageNumber(criticalPoint.value) : undefined"
          :data-exact-value="criticalPoint?.value != null ? damageNumber(criticalPoint.value) : undefined"
        >{{ criticalPoint?.value != null ? formatCritical(criticalPoint.value) : formatUnavailable(criticalResult, criticalPoint) }}</output><strong v-else>—</strong></div>
      <div class="expected-total"><span>期望伤害</span>
        <output
          v-if="result"
          data-testid="calculator-expected"
          class="damage-expected-value"
          :title="expectedPoint?.value != null ? '精确值：' + damageNumber(expectedPoint.value) : undefined"
          :data-exact-value="expectedPoint?.value != null ? damageNumber(expectedPoint.value) : undefined"
        >{{ expectedPoint?.value != null ? formatExpected(expectedPoint.value) : formatUnavailable(expectedResult, expectedPoint) }}</output><strong v-else>—</strong></div>
    </div>
    <div v-if="teamRequirement" class="library-page-actions" role="status" data-testid="calculator-team-requirement">
      配队前提未满足：{{ teamRequirement }}
    </div>
    <div id="calculator-result-details" v-show="result && expanded" class="result-details">
      <CalculatorFactorCards :real="criticalPoint?.real" :expected="expectedPoint?.real" :guaranteed-crit="guaranteedCrit" :damage="damage" :buffs="buffs" :build="build" :actors="actors" />
      <template v-if="result">
        <table v-if="hasBaseline && (baselineCriticalResult || baselineExpectedResult)">
          <thead>
            <tr><th>指标</th><th>基准</th><th>当前候选</th><th>差值</th></tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">暴击伤害</th>
              <td>{{ formatCritical(baselineCriticalPoint?.value) }}</td>
              <td>{{ formatCritical(criticalPoint?.value) }}</td>
              <td data-testid="calculator-critical-delta">{{ formatCritical(criticalDelta) }}</td>
            </tr>
            <tr>
              <th scope="row">期望伤害</th>
              <td>{{ formatExpected(baselineExpectedPoint?.value) }}</td>
              <td>{{ formatExpected(expectedPoint?.value) }}</td>
              <td data-testid="calculator-expected-delta">{{ formatExpected(expectedDelta) }}</td>
            </tr>
          </tbody>
        </table>
      </template>
    </div>
  </section>
</template>

<style scoped>
.calculator-result {
  display: grid;
  grid-template-columns: minmax(0,1fr);
  min-width: 0;
  gap: 12px;
}
.result-heading {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: space-between;
}
.result-heading > :deep(.disclosure-heading):only-child { flex:1; }
.damage-totals {
  display: grid;
  grid-template-columns: 1fr 1fr;
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--surface);
  transition: opacity 120ms ease;
}
.damage-totals.is-updating { opacity:.72; }
.damage-totals > div {
  display: grid;
  gap: 4px;
  min-width: 0;
  padding-inline: 8px;
  justify-items: start;
}
.damage-totals > div > span { font-size:var(--font-body); font-weight:600; }
.expected-total > span { color:var(--muted); }
.damage-totals > div + div { padding-left:24px; border-left:1px solid var(--line); }
.damage-totals output, .damage-totals strong {
  font-size: var(--font-title);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.critical-total strong,.expected-total strong { color:var(--muted); }
.expected-total output { color:var(--ink); }
.result-details {
  display: grid;
  gap: 12px;
  min-width: 0;
}
.calculator-result table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
  font-variant-numeric: tabular-nums;
}
th, td {
  padding: 8px 4px;
  border-bottom: 1px solid var(--line);
  text-align: left;
  overflow-wrap: anywhere;
  font-size: var(--font-body);
}
@media (max-width:600px) {
  .damage-totals { padding:10px 4px; }
  .damage-totals > div + div { padding-left:8px; }
}
</style>
