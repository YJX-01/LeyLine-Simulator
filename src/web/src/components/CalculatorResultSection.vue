<script setup lang="ts">
import type { AxisResponse, Build, DamageRequest, Project } from '@leyline/schema';
import type { CalculatorBuff } from '../domain/calculator/buffs';
import { damageNumber } from '../domain/calculator/factors';
import { formatCritical, formatExpected } from '../domain/calculator/presentation';
import CalculatorFactorCards from './CalculatorFactorCards.vue';
import DisclosureHeading from './DisclosureHeading.vue';

type EvaluationPoint = AxisResponse['result']['points'][number];

defineProps<{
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
  radianceStatus?: string;
  teamRequirement?: string;
  builtinUpdateInfo?: { name: string };
  guaranteedCrit: boolean;
  damage: DamageRequest;
  buffs: CalculatorBuff[];
  build?: Build;
  actors?: Project['candidate']['actors'];
  formatUnavailable: (assessment: AxisResponse['result'] | undefined, record: EvaluationPoint | undefined) => string;
}>();

const emit = defineEmits<{
  'toggle-expanded': [];
  'pin-baseline': [];
  'end-comparison': [];
  calculate: [];
  'review-content': [];
}>();
</script>

<template>
  <section class="library-section calculator-result" aria-label="计算结果">
    <header class="result-heading">
      <DisclosureHeading title="伤害结果" controls="calculator-result-details" :expanded="expanded" @toggle="emit('toggle-expanded')" />
      <div class="library-page-actions">
        <button class="ui-action soft" v-if="!hasBaseline && point?.value != null" data-accent="anemo" :disabled="working" @click="emit('pin-baseline')">设为比较基准</button>
        <button v-if="hasBaseline" class="ui-action soft" data-accent="pyro" @click="emit('end-comparison')">结束对照</button>
        <button class="ui-action" data-accent="anemo" :disabled="working || !selectedLabel" @click="emit('calculate')">{{ working ? '计算中' : hasBaseline ? '重算候选' : '计算伤害' }}</button>
      </div>
    </header>
    <div class="damage-totals">
      <div class="critical-total"><span>暴击伤害值</span>
        <output
          v-if="result"
          data-testid="calculator-critical"
          :title="criticalPoint?.value != null ? '精确值：' + damageNumber(criticalPoint.value) : undefined"
          :data-exact-value="criticalPoint?.value != null ? damageNumber(criticalPoint.value) : undefined"
        >{{ criticalPoint?.value != null ? formatCritical(criticalPoint.value) : formatUnavailable(criticalResult, criticalPoint) }}</output><strong v-else>—</strong></div>
      <div class="expected-total"><span>期望伤害值</span>
        <output
          v-if="result"
          data-testid="calculator-expected"
          :title="expectedPoint?.value != null ? '精确值：' + damageNumber(expectedPoint.value) : undefined"
          :data-exact-value="expectedPoint?.value != null ? damageNumber(expectedPoint.value) : undefined"
        >{{ expectedPoint?.value != null ? formatExpected(expectedPoint.value) : formatUnavailable(expectedResult, expectedPoint) }}</output><strong v-else>—</strong></div>
    </div>
    <div v-if="radianceStatus" class="library-page-actions" data-testid="calculator-radiance">
      星辉状态：{{ radianceStatus }}
    </div>
    <div v-if="teamRequirement" class="library-page-actions" role="status" data-testid="calculator-team-requirement">
      配队前提未满足：{{ teamRequirement }}
    </div>
    <div id="calculator-result-details" v-show="result && expanded" class="result-details">
      <div v-if="builtinUpdateInfo" class="content-update-notice" role="status">
        <span>当前计算副本使用旧版角色定义（{{ builtinUpdateInfo.name }}），可能影响乘区拆分与数值。</span>
        <button type="button" class="ui-action soft" data-accent="hydro" data-size="sm" :disabled="working" @click="emit('review-content')">更新计算副本</button>
      </div>
      <CalculatorFactorCards :real="criticalPoint?.real" :expected="expectedPoint?.real" :guaranteed-crit="guaranteedCrit" :damage="damage" :buffs="buffs" :build="build" :actors="actors" />
      <template v-if="result">
        <table v-if="hasBaseline && (baselineCriticalResult || baselineExpectedResult)">
          <thead>
            <tr><th>指标</th><th>基准</th><th>当前候选</th><th>差值</th></tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">暴击伤害值</th>
              <td>{{ formatCritical(baselineCriticalPoint?.value) }}</td>
              <td>{{ formatCritical(criticalPoint?.value) }}</td>
              <td data-testid="calculator-critical-delta">{{ formatCritical(criticalDelta) }}</td>
            </tr>
            <tr>
              <th scope="row">期望伤害值</th>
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
.calculator-result { display:grid; grid-template-columns:minmax(0,1fr); min-width:0; gap:12px; }
.result-heading { display:flex; align-items:center; flex-wrap:wrap; gap:8px; justify-content:space-between; }
.result-heading > :deep(.disclosure-heading):only-child { flex:1; }
.damage-totals { display:grid; grid-template-columns:1fr 1fr; padding:16px; border:1px solid var(--line); border-radius:7px; background:var(--surface); }
.damage-totals > div { display:grid; gap:4px; min-width:0; padding-inline:8px; }
.damage-totals > div + div { padding-left:24px; border-left:1px solid var(--line); }
.damage-totals output,.damage-totals strong { font-size:var(--font-title); font-weight:700; font-variant-numeric:tabular-nums; color:inherit; overflow-wrap:anywhere; }
.critical-total { color:var(--element-pyro-deep); }
.expected-total { color:var(--element-anemo-deep); }
.result-details { display:grid; gap:12px; min-width:0; }
.content-update-notice { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px 12px; padding:10px 12px; border:1px solid color-mix(in srgb,var(--element-hydro-primary) 35%,var(--line)); border-radius:7px; background:var(--element-hydro-light); color:var(--ink); font-size:var(--font-body); }
.content-update-notice span { min-width:0; overflow-wrap:anywhere; }
.calculator-result table { width:100%; border-collapse:collapse; table-layout:fixed; font-variant-numeric:tabular-nums; }
th,td { padding:8px 4px; border-bottom:1px solid var(--line); text-align:left; overflow-wrap:anywhere; font-size:var(--font-body); }
@media (max-width:600px) {
  .damage-totals { padding:10px 4px; }
  .damage-totals > div + div { padding-left:8px; }
}
</style>
