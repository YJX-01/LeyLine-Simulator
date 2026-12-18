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
  inspectedRecordId: null,
  inspectedFormulaTree: null,
  timeUnit: 's',
  fps: 60,
  loading: false,
});

const emit = defineEmits<{
  'select-record': [recordId: string | null];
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

const hasContent = computed(() =>
  isMultiHit.value || Boolean(props.critBalance || props.diff?.buckets.length || props.formulaTree),
);

function formatShare(share: number): string {
  if (!Number.isFinite(share) || share <= 0) return '0%';
  return `${(share * 100).toFixed(1)}%`;
}

function shareWidth(share: number): string {
  if (!Number.isFinite(share) || share <= 0) return '0%';
  return `${Math.max(2, Math.min(100, share * 100))}%`;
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
      <div class="composition-grid">
        <div class="composition-block">
          <h3 class="subblock-title">按角色占比</h3>
          <ul class="share-list">
            <li v-for="row in composition.byActor" :key="row.actorId" class="share-row">
              <span class="share-name">{{ row.actorName }}</span>
              <span class="share-count">{{ row.hitCount }} 段</span>
              <span class="share-track" aria-hidden="true">
                <i class="is-anemo" :style="{ width: row.knownCount > 0 ? shareWidth(row.share) : '0%' }" />
              </span>
              <strong class="share-dmg">{{ row.knownCount > 0 ? formatExpected(row.expectedDamage) : '—' }}</strong>
              <span class="share-pct">{{ row.knownCount > 0 ? formatShare(row.share) : '—' }}</span>
            </li>
          </ul>
        </div>

        <div class="composition-block">
          <h3 class="subblock-title">按技能占比</h3>
          <ul class="share-list">
            <li v-for="row in composition.bySkill" :key="row.key" class="share-row">
              <span class="share-name" :title="`${row.actorName} ${row.label}`">{{ row.actorName }} {{ row.label }}</span>
              <span class="share-count">{{ row.hitCount }} 段</span>
              <span class="share-track" aria-hidden="true">
                <i class="is-hydro" :style="{ width: row.knownCount > 0 ? shareWidth(row.share) : '0%' }" />
              </span>
              <strong class="share-dmg">{{ row.knownCount > 0 ? formatExpected(row.expectedDamage) : '—' }}</strong>
              <span class="share-pct">{{ row.knownCount > 0 ? formatShare(row.share) : '—' }}</span>
            </li>
          </ul>
        </div>
      </div>

      <div class="analysis-subblock">
        <h3 class="subblock-title">逐条伤害明细</h3>
        <ul class="hit-drill-list">
          <li v-for="hit in composition.hits" :key="hit.recordId" class="hit-drill-item">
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

.composition-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
  min-width: 0;
}

.composition-block {
  display: grid;
  align-content: start;
  gap: 10px;
  min-width: 0;
}

.subblock-title {
  margin: 0;
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 700;
}

.share-list,
.hit-drill-list {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
  min-width: 0;
}

.share-row {
  display: grid;
  grid-template-columns: minmax(72px, 1.15fr) auto minmax(52px, 1fr) auto 52px;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  font-variant-numeric: tabular-nums;
  min-width: 0;
}

.share-name {
  color: var(--ink);
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.share-count,
.share-pct,
.hit-time,
.hit-pct {
  color: var(--muted);
  text-align: right;
  white-space: nowrap;
}

.share-track {
  height: 10px;
  border-radius: 5px;
  background: var(--surface-subtle);
  overflow: hidden;
  min-width: 0;
}

.share-track > i {
  display: block;
  height: 100%;
  border-radius: inherit;
}

.share-track > i.is-anemo {
  background: var(--element-anemo-primary);
}

.share-track > i.is-hydro {
  background: var(--element-hydro-primary);
}

.share-dmg,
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

@media (max-width: 820px) {
  .composition-grid {
    grid-template-columns: minmax(0, 1fr);
  }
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
