<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { CritBalanceSummary as CritBalanceData, MultiplierDiffResult } from '@leyline/engine';
import { formatExpected, type DamageNumberVisual } from '../../entities/combat';
import type { FormulaNode } from '../../shared/lib/formula-tree';
import {
  formatTimelineTime,
  type TimelineDamageSelectionHitRow,
  type TimelineDamageSelectionSummary,
  type TimeUnit,
} from '../../entities/project/timeline';
import UiDisclosureHeading from '../../shared/ui/UiDisclosureHeading.vue';
import FormulaDrilldown from '../../shared/game/FormulaDrilldown.vue';
import UiBadge from '../../shared/ui/UiBadge.vue';
import UiBanner from '../../shared/ui/UiBanner.vue';
import UiButton from '../../shared/ui/UiButton.vue';
import UiPanel from '../../shared/ui/UiPanel.vue';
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
  <UiPanel
    :title="isMultiHit ? '伤害构成与单段明细' : '乘区归因与双暴'"
    class="an-panel an-panel--spacious"
    :aria-label="isMultiHit ? '伤害构成与单段明细' : '乘区归因与双暴'"
  >
    <template #actions>
      <span v-if="loading" class="library-page-status" role="status">计算中</span>
      <UiBadge v-if="isMultiHit && composition" variant="outline" tone="info">{{ composition.hitCount }} 段伤害</UiBadge>
      <template v-else>
        <UiBadge v-if="diff?.buckets.length" variant="outline" tone="info">对比基准已启用</UiBadge>
        <template v-if="critBalance">
          <UiBadge v-if="!critBalance.crittable">不参与暴击</UiBadge>
          <UiBadge v-else-if="critBalance.guaranteedCrit" variant="outline" tone="warning">必定暴击</UiBadge>
        </template>
      </template>
    </template>

    <UiBanner v-if="!hasContent" variant="empty" as="p" class="an-empty" :role="loading ? 'status' : undefined">
      {{ loading ? '正在计算…' : '暂无乘区归因数据' }}
    </UiBanner>

    <template v-else-if="isMultiHit && composition">
      <div class="ui-section-stack ui-stack" data-gap="md">
        <div class="ui-split">
          <h3 class="subblock-title">
            {{ selectedActorName ? `${selectedActorName} 逐条伤害明细 (${filteredHits.length} 段)` : '逐条伤害明细' }}
          </h3>
          <UiButton
            v-if="selectedActorId"
            variant="soft"
            tone="info"
            size="sm"
            @click="emit('clear-actor-filter')"
          >显示全部角色</UiButton>
        </div>
        <ul class="ui-plain-list">
          <li v-for="hit in filteredHits" :key="hit.recordId" class="ui-stack" data-gap="md">
            <button
              type="button"
              class="ui-tabular hit-drill-trigger"
              :class="{ 'is-expanded': inspectedRecordId === hit.recordId }"
              :data-tone="inspectedRecordId === hit.recordId ? 'info' : undefined"
              :aria-expanded="inspectedRecordId === hit.recordId"
              @click="emit('select-record', hit.recordId)"
            >
              <span class="hit-time">{{ formatTimelineTime(hit.timeMs, timeUnit, fps) }}</span>
              <span class="hit-actor">{{ hit.actorName }}</span>
              <span class="ui-truncate hit-label">{{ hit.label }}</span>
              <strong class="hit-dmg">{{ hit.expectedDamage != null ? formatExpected(hit.expectedDamage) : '—' }}</strong>
              <span class="hit-pct">{{ hit.expectedDamage != null ? formatShare(hit.share) : '—' }}</span>
              <span class="hit-chevron" aria-hidden="true">{{ inspectedRecordId === hit.recordId ? '▾' : '▸' }}</span>
            </button>
            <div v-if="inspectedRecordId === hit.recordId" class="ui-stack hit-formula-body" data-gap="md">
              <p v-if="formulaCritNote(hit)" class="hit-formula-note">{{ formulaCritNote(hit) }}</p>
              <FormulaDrilldown
                v-if="inspectedFormulaTree"
                :node="inspectedFormulaTree"
                v-model:selected-ids="drillSelectedIds"
              />
              <UiBanner v-else variant="empty" as="p" class="an-empty">该伤害记录暂无可展开的乘区公式</UiBanner>
            </div>
          </li>
        </ul>
      </div>
    </template>

    <template v-else>
      <CritBalanceSummary v-if="critBalance" :crit-balance="critBalance" :damage-visual="damageVisual" />

      <MultiplierDiffTable v-if="diff?.buckets.length" :diff="diff" />

      <div v-if="formulaTree" class="ui-section-stack ui-stack" data-gap="md">
        <UiDisclosureHeading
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
  </UiPanel>
</template>
