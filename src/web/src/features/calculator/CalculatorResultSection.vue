<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import type { AxisResponse, Build, DamageRequest, Project } from '@leyline/schema';
import { damageNumber } from '../../shared/lib/formula-tree';
import {
  damageVisualAttrs,
  formatCritical,
  formatExpected,
  type CalculatorBuff,
  type DamageNumberVisual,
} from '../../entities/combat';
import CalculatorFactorCards from '../../entities/combat/ui/CalculatorFactorCards.vue';
import UiDisclosureHeading from '../../shared/ui/UiDisclosureHeading.vue';
import UiBanner from '../../shared/ui/UiBanner.vue';
import UiButton from '../../shared/ui/UiButton.vue';
import UiTable from '../../shared/ui/UiTable.vue';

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
    <header class="ui-panel-head result-heading">
      <UiDisclosureHeading title="伤害结果" controls="calculator-result-details" :expanded="expanded" @toggle="emit('toggle-expanded')" />
      <div class="library-page-actions">
        <span v-if="showWorking" class="library-page-status" role="status">计算中…</span>
        <UiButton v-if="!hasBaseline && point?.value != null" tone="primary" variant="soft" :disabled="working" @click="emit('pin-baseline')">设为比较基准</UiButton>
        <UiButton v-if="hasBaseline" tone="danger" variant="soft" @click="emit('end-comparison')">结束对照</UiButton>
        <UiButton v-if="!working && !result && selectedLabel" tone="primary" variant="soft" @click="emit('calculate')">重新计算</UiButton>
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
    <UiBanner v-if="teamRequirement" tone="warning" variant="status" role="status" data-testid="calculator-team-requirement">
      配队前提未满足：{{ teamRequirement }}
    </UiBanner>
    <div id="calculator-result-details" v-show="result && expanded" class="result-details">
      <CalculatorFactorCards :real="criticalPoint?.real" :expected="expectedPoint?.real" :guaranteed-crit="guaranteedCrit" :damage="damage" :buffs="buffs" :build="build" :actors="actors" />
      <template v-if="result">
        <UiTable v-if="hasBaseline && (baselineCriticalResult || baselineExpectedResult)" label="伤害基准对照">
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
        </UiTable>
      </template>
    </div>
  </section>
</template>
