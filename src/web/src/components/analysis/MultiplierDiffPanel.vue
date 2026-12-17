<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { CritBalanceSummary as CritBalanceData, MultiplierDiffResult } from '@leyline/engine';
import type { DamageNumberVisual } from '../../domain/calculator';
import type { FormulaNode } from '../../domain/shared/formula-tree';
import DisclosureHeading from '../ui/DisclosureHeading.vue';
import FormulaDrilldown from '../calculator/FormulaDrilldown.vue';
import CritBalanceSummary from './CritBalanceSummary.vue';
import MultiplierDiffTable from './MultiplierDiffTable.vue';

const props = withDefaults(defineProps<{
  critBalance?: CritBalanceData | null;
  damageVisual?: DamageNumberVisual;
  diff?: MultiplierDiffResult | null;
  formulaTree?: FormulaNode | null;
  loading?: boolean;
}>(), {
  critBalance: null,
  diff: null,
  formulaTree: null,
  loading: false,
});

const formulaExpanded = ref(false);
const selectedIds = ref<string[]>([]);
const lastRootId = ref('');

watch(
  () => props.formulaTree?.id,
  nextId => {
    if (!nextId) return;
    if (lastRootId.value && lastRootId.value !== nextId) {
      selectedIds.value = [];
    }
    lastRootId.value = nextId;
  },
);

const hasContent = computed(() =>
  Boolean(props.critBalance || props.diff?.buckets.length || props.formulaTree),
);
</script>

<template>
  <section class="library-section analysis-panel" aria-label="乘区归因与双暴">
    <header class="analysis-panel-head">
      <h2>乘区归因与双暴</h2>
      <div class="head-badges">
        <span v-if="loading" class="library-page-status" role="status">计算中</span>
        <span v-if="diff?.buckets.length" class="analysis-badge is-hydro">对比基准已启用</span>
        <template v-if="critBalance">
          <span v-if="!critBalance.crittable" class="analysis-badge">不参与暴击</span>
          <span v-else-if="critBalance.guaranteedCrit" class="analysis-badge is-geo">必定暴击</span>
        </template>
      </div>
    </header>

    <p v-if="!hasContent" class="analysis-empty" :role="loading ? 'status' : undefined">
      {{ loading ? '正在计算…' : '暂无乘区归因数据' }}
    </p>

    <template v-else>
      <CritBalanceSummary v-if="critBalance" :crit-balance="critBalance" :damage-visual="damageVisual" />

      <MultiplierDiffTable v-if="diff?.buckets.length" :diff="diff" />

      <div v-if="formulaTree" class="analysis-subblock">
        <DisclosureHeading
          title="乘区明细"
          controls="analysis-formula-tree"
          :expanded="formulaExpanded"
          @toggle="formulaExpanded = !formulaExpanded"
        />
        <div v-show="formulaExpanded" id="analysis-formula-tree" class="formula-wrap">
          <FormulaDrilldown :node="formulaTree" v-model:selected-ids="selectedIds" />
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.analysis-panel {
  display: grid;
  gap: 14px;
  align-content: start;
  min-width: 0;
}

.analysis-panel-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  min-width: 0;
}

.analysis-panel-head h2 {
  margin: 0;
  font-size: var(--font-control);
  font-weight: 700;
}

.head-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.analysis-badge {
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.analysis-badge.is-hydro {
  border-color: var(--element-hydro-primary);
  background: var(--element-hydro-light);
  color: var(--element-hydro-deep);
}

.analysis-badge.is-geo {
  border-color: var(--element-geo-primary);
  background: var(--element-geo-light);
  color: var(--element-geo-deep);
}

.analysis-empty {
  margin: 0;
  padding: 16px;
  border: 1px dashed var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  color: var(--muted);
  font-size: var(--font-body);
  text-align: center;
}

.analysis-subblock {
  display: grid;
  gap: 10px;
  min-width: 0;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}

.formula-wrap {
  min-width: 0;
}
</style>
