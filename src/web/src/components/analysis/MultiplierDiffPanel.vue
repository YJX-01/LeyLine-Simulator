<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { CritBalanceSummary as CritBalanceData, MultiplierDiffResult } from '@leyline/engine';
import { formatExpected, type DamageNumberVisual } from '../../domain/calculator';
import type { FormulaNode } from '../../domain/shared/formula-tree';
import {
  formatTimelineTime,
  type TimelineDamageSelectionHitRow,
  type TimelineDamageSelectionSummary,
  type TimeUnit,
} from '../../domain/timeline';
import DisclosureHeading from '../ui/DisclosureHeading.vue';
import FormulaDrilldown from '../calculator/FormulaDrilldown.vue';
import CritBalanceSummary from './CritBalanceSummary.vue';
import MultiplierDiffTable from './MultiplierDiffTable.vue';

const props = withDefaults(defineProps<{
  critBalance?: CritBalanceData | null;
  damageVisual?: DamageNumberVisual;
  diff?: MultiplierDiffResult | null;
  formulaTree?: FormulaNode | null;
  composition?: TimelineDamageSelectionSummary | null;
  selectedActorId?: string | null;
  inspectedRecordId?: string | null;
  inspectedFormulaTree?: FormulaNode | null;
  timeUnit?: TimeUnit;
  fps?: number;
  loading?: boolean;
}>(), {
  critBalance: null,
  diff: null,
  formulaTree: null,
  composition: null,
  selectedActorId: null,
  inspectedRecordId: null,
  inspectedFormulaTree: null,
  timeUnit: 's',
  fps: 60,
  loading: false,
});

const emit = defineEmits<{
  'select-record': [recordId: string | null];
  'clear-actor-filter': [];
}>();

const formulaExpanded = ref(false);
const selectedIds = ref<string[]>([]);
const drillSelectedIds = ref<string[]>([]);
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

watch(
  () => props.inspectedRecordId,
  () => {
    drillSelectedIds.value = [];
  },
);

const isMultiHit = computed(() => (props.composition?.hitCount ?? 0) > 1);

const filteredHits = computed(() => {
  const hits = props.composition?.hits ?? [];
  if (!props.selectedActorId) return hits;
  return hits.filter(hit => hit.actorId === props.selectedActorId);
});

const selectedActorName = computed(() => {
  if (!props.selectedActorId || !props.composition) return '';
  return props.composition.byActor.find(a => a.actorId === props.selectedActorId)?.actorName ?? '';
});

const hasContent = computed(() =>
  isMultiHit.value || Boolean(props.critBalance || props.diff?.buckets.length || props.formulaTree),
);

function formatShare(share: number): string {
  if (!Number.isFinite(share) || share <= 0) return '0%';
  return `${(share * 100).toFixed(1)}%`;
}

function formulaCritNote(hit: TimelineDamageSelectionHitRow): string {
  const tree = props.inspectedFormulaTree;
  if (!tree || tree.value == null || hit.expectedDamage == null) return '';
  if (hit.evaluatedCritMode !== 'critical' && hit.evaluatedCritMode !== 'noncritical') return '';
  if (Math.abs(tree.value - hit.expectedDamage) <= 0.5) return '';
  const modeLabel = hit.evaluatedCritMode === 'critical' ? '暴击' : '未暴击';
  return `该记录在时间轴中按「${modeLabel}」口径评估，公式树总值与上方期望伤害口径不同。`;
}
</script>

<template>
  <section class="library-section analysis-panel" :aria-label="isMultiHit ? '伤害构成与单段明细' : '乘区归因与双暴'">
    <header class="analysis-panel-head">
      <h2>{{ isMultiHit ? '伤害构成与单段明细' : '乘区归因与双暴' }}</h2>
      <div class="head-badges">
        <span v-if="loading" class="library-page-status" role="status">计算中</span>
        <span v-if="isMultiHit && composition" class="analysis-badge is-hydro">{{ composition.hitCount }} 段伤害</span>
        <template v-else>
          <span v-if="diff?.buckets.length" class="analysis-badge is-hydro">对比基准已启用</span>
          <template v-if="critBalance">
            <span v-if="!critBalance.crittable" class="analysis-badge">不参与暴击</span>
            <span v-else-if="critBalance.guaranteedCrit" class="analysis-badge is-geo">必定暴击</span>
          </template>
        </template>
      </div>
    </header>

    <p v-if="!hasContent" class="analysis-empty" :role="loading ? 'status' : undefined">
      {{ loading ? '正在计算…' : '暂无乘区归因数据' }}
    </p>

    <template v-else-if="isMultiHit && composition">
      <div class="analysis-subblock">
        <div class="subblock-head">
          <h3 class="subblock-title">
            {{ selectedActorName ? `${selectedActorName} 逐条伤害明细 (${filteredHits.length} 段)` : '逐条伤害明细' }}
          </h3>
          <button
            v-if="selectedActorId"
            type="button"
            class="ui-action soft"
            data-accent="hydro"
            data-size="sm"
            @click="emit('clear-actor-filter')"
          >显示全部角色</button>
        </div>
        <ul class="hit-drill-list">
          <li v-for="hit in filteredHits" :key="hit.recordId" class="hit-drill-item">
            <button
              type="button"
              class="hit-drill-trigger"
              :class="{ 'is-expanded': inspectedRecordId === hit.recordId }"
              :aria-expanded="inspectedRecordId === hit.recordId"
              @click="emit('select-record', hit.recordId)"
            >
              <span class="hit-time">{{ formatTimelineTime(hit.timeMs, timeUnit, fps) }}</span>
              <span class="hit-actor">{{ hit.actorName }}</span>
              <span class="hit-label">{{ hit.label }}</span>
              <strong class="hit-dmg">{{ hit.expectedDamage != null ? formatExpected(hit.expectedDamage) : '—' }}</strong>
              <span class="hit-pct">{{ hit.expectedDamage != null ? formatShare(hit.share) : '—' }}</span>
              <span class="hit-chevron" aria-hidden="true">{{ inspectedRecordId === hit.recordId ? '▾' : '▸' }}</span>
            </button>
            <div v-if="inspectedRecordId === hit.recordId" class="hit-formula-body">
              <p v-if="formulaCritNote(hit)" class="hit-formula-note">{{ formulaCritNote(hit) }}</p>
              <FormulaDrilldown
                v-if="inspectedFormulaTree"
                :node="inspectedFormulaTree"
                v-model:selected-ids="drillSelectedIds"
              />
              <p v-else class="analysis-empty">该伤害记录暂无可展开的乘区公式</p>
            </div>
          </li>
        </ul>
      </div>
    </template>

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

.subblock-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.subblock-title {
  margin: 0;
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 700;
}

.hit-drill-list {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
  min-width: 0;
}

.hit-time,
.hit-pct {
  color: var(--muted);
  text-align: right;
  white-space: nowrap;
}

.hit-dmg {
  color: var(--ink);
  font-weight: 700;
  text-align: right;
  white-space: nowrap;
}

.hit-drill-item {
  display: grid;
  gap: 8px;
  min-width: 0;
}

.hit-drill-trigger {
  display: grid;
  grid-template-columns: 58px minmax(64px, auto) minmax(0, 1fr) auto 54px 16px;
  align-items: center;
  gap: 8px 10px;
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  color: var(--ink);
  font-size: var(--font-body);
  font-variant-numeric: tabular-nums;
  text-align: left;
  cursor: pointer;
}

.hit-drill-trigger:hover {
  border-color: var(--element-anemo-primary);
}

.hit-drill-trigger.is-expanded {
  border-color: var(--element-hydro-primary);
  background: color-mix(in srgb, var(--element-hydro-light) 35%, var(--surface));
}

.hit-actor {
  font-weight: 600;
  white-space: nowrap;
}

.hit-label {
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hit-chevron {
  color: var(--muted);
  text-align: center;
}

.hit-formula-body {
  display: grid;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-subtle);
  min-width: 0;
}

.hit-formula-note {
  margin: 0;
  color: var(--muted);
  font-size: var(--font-body);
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

@media (max-width: 560px) {
  .hit-drill-trigger {
    grid-template-columns: 48px minmax(44px, auto) minmax(0, 1fr) auto 16px;
    gap: 6px 8px;
  }

  .hit-pct {
    display: none;
  }
}
</style>
