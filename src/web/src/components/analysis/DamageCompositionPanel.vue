<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { EffectAttributionResult } from '@leyline/engine';
import {
  buildSingleHitSankey,
  buildSingleHitZoneSlices,
  buildTimelineCompositionSlices,
  buildTimelineHierarchy,
  buildTimelineSankey,
  type TimelineCompositionDimension,
} from '../../domain/analysis/chart-data';
import { formatExpected } from '../../domain/calculator';
import type { FormulaNode } from '../../domain/shared/formula-tree';
import type { TimelineDamageSelectionSummary } from '../../domain/timeline';
import EChartCanvas from '../charts/EChartCanvas.vue';
import {
  buildDonutOption,
  buildSankeyOption,
  buildSunburstOption,
  buildTreemapOption,
  formatZoneCenterValue,
} from '../charts/composition-options';
import { formatCompactDamage } from '../charts/echarts-theme';
import ChoiceGroup from '../ui/ChoiceGroup.vue';

type MultiChartView = 'donut' | 'sunburst' | 'sankey' | 'treemap' | 'list';
type SingleChartView = 'sankey' | 'donut' | 'treemap';

const props = withDefaults(defineProps<{
  composition?: TimelineDamageSelectionSummary | null;
  formulaTree?: FormulaNode | null;
  attributions?: EffectAttributionResult | null;
  selectedActorId?: string | null;
  loading?: boolean;
}>(), {
  composition: null,
  formulaTree: null,
  attributions: null,
  selectedActorId: null,
  loading: false,
});

const emit = defineEmits<{
  'select-actor': [actorId: string | null];
}>();

const isMultiHit = computed(() => (props.composition?.hitCount ?? 0) > 1);

const multiView = ref<MultiChartView>('donut');
const dimension = ref<TimelineCompositionDimension>('actor');
const singleView = ref<SingleChartView>('sankey');
const selectedZoneId = ref<string>('');

const multiViewOptions = [
  { value: 'donut', label: '环形图' },
  { value: 'sunburst', label: '旭日图' },
  { value: 'sankey', label: '桑基图' },
  { value: 'treemap', label: '矩形树图' },
  { value: 'list', label: '列表' },
];

const dimensionOptions = [
  { value: 'actor', label: '按角色' },
  { value: 'element', label: '按元素' },
  { value: 'reaction', label: '按反应' },
];

const singleZones = computed(() => buildSingleHitZoneSlices(props.formulaTree));

watch(
  singleZones,
  zones => {
    if (!zones.length) {
      selectedZoneId.value = '';
      return;
    }
    if (!zones.some(z => z.id === selectedZoneId.value)) {
      selectedZoneId.value = zones[0].id;
    }
  },
  { immediate: true },
);

const activeSingleZone = computed(() =>
  singleZones.value.find(z => z.id === selectedZoneId.value) ?? singleZones.value[0] ?? null,
);

const singleViewOptions = computed(() => {
  const base = [{ value: 'sankey', label: '来源桑基' }];
  if (singleZones.value.length > 0) {
    base.push(
      { value: 'donut', label: '环形图' },
      { value: 'treemap', label: '矩形树图' },
    );
  }
  return base;
});

watch(singleViewOptions, opts => {
  if (!opts.some(opt => opt.value === singleView.value)) {
    singleView.value = (opts[0]?.value as SingleChartView) ?? 'sankey';
  }
});

const singleZoneOptions = computed(() =>
  singleZones.value.map(zone => ({ value: zone.id, label: zone.label })),
);

const multiSlices = computed(() => buildTimelineCompositionSlices(props.composition, dimension.value));
const multiHierarchy = computed(() => buildTimelineHierarchy(props.composition));
const multiSankey = computed(() => buildTimelineSankey(props.composition));

const singleSankey = computed(() => buildSingleHitSankey(props.formulaTree, props.attributions));

const hasMultiContent = computed(() =>
  isMultiHit.value && Boolean(props.composition && props.composition.totalExpectedDamage > 0),
);

const hasSingleContent = computed(() =>
  !isMultiHit.value && (singleSankey.value.links.length > 0 || singleZones.value.length > 0),
);

const hasContent = computed(() => hasMultiContent.value || hasSingleContent.value);

const chartHeight = computed(() => {
  if (isMultiHit.value) {
    if (multiView.value === 'sankey') return 360;
    if (multiView.value === 'sunburst' || multiView.value === 'treemap') return 350;
    return 320;
  }
  if (singleView.value === 'sankey') return 320;
  return 300;
});

const chartAriaLabel = computed(() => {
  if (isMultiHit.value) {
    const labels: Record<MultiChartView, string> = {
      donut: '伤害构成环形图',
      sunburst: '角色与技能双层旭日图',
      sankey: '伤害流向桑基图',
      treemap: '伤害占比矩形树图',
      list: '伤害占比列表',
    };
    return labels[multiView.value];
  }
  const labels: Record<SingleChartView, string> = {
    sankey: '单段伤害来源桑基图',
    donut: '乘区来源构成环形图',
    treemap: '乘区来源矩形树图',
  };
  return labels[singleView.value];
});

const chartOption = computed(() => {
  if (isMultiHit.value && props.composition) {
    if (multiView.value === 'donut') {
      const totalText = formatCompactDamage(props.composition.totalExpectedDamage);
      const dpsSub = props.composition.dps != null ? `DPS ${formatCompactDamage(props.composition.dps)}/s` : undefined;
      return buildDonutOption(multiSlices.value, '期望总伤', totalText, dpsSub);
    }
    if (multiView.value === 'sunburst') {
      return buildSunburstOption(multiHierarchy.value);
    }
    if (multiView.value === 'sankey') {
      return buildSankeyOption(multiSankey.value);
    }
    if (multiView.value === 'treemap') {
      return buildTreemapOption(multiHierarchy.value);
    }
    return null;
  }

  if (singleView.value === 'sankey') {
    return singleSankey.value.links.length ? buildSankeyOption(singleSankey.value) : null;
  }
  const zone = activeSingleZone.value;
  if (!zone) return null;
  if (singleView.value === 'donut') {
    return buildDonutOption(zone.slices, zone.label, formatZoneCenterValue(zone.total, zone.format), undefined, zone.format);
  }
  return buildTreemapOption([], zone.slices, zone.format);
});

function onChartClick(params: Record<string, unknown>) {
  if (!isMultiHit.value) return;
  const data = params.data as { actorId?: string } | undefined;
  if (data?.actorId) {
    emit('select-actor', props.selectedActorId === data.actorId ? null : data.actorId);
  }
}

function formatShare(share: number): string {
  if (!Number.isFinite(share) || share <= 0) return '0%';
  return `${(share * 100).toFixed(1)}%`;
}

function shareWidth(share: number): string {
  if (!Number.isFinite(share) || share <= 0) return '0%';
  return `${Math.max(2, Math.min(100, share * 100))}%`;
}

const showDimensionSwitch = computed(() =>
  isMultiHit.value && (multiView.value === 'donut' || multiView.value === 'list'),
);
</script>

<template>
  <section v-if="hasContent || loading" class="library-section analysis-panel" aria-label="伤害构成与流向">
    <header class="analysis-panel-head">
      <div class="head-title-group">
        <h2>{{ isMultiHit ? '伤害构成与流向' : '单段来源构成与流向' }}</h2>
        <span v-if="loading" class="library-page-status" role="status">计算中</span>
        <button
          v-if="isMultiHit && selectedActorId"
          type="button"
          class="ui-action soft"
          data-accent="hydro"
          data-size="sm"
          @click="emit('select-actor', null)"
        >清除角色筛选</button>
      </div>
      <div class="head-controls">
        <ChoiceGroup
          v-if="isMultiHit"
          joined
          small
          tone="anemo"
          label="构成视图"
          :model-value="multiView"
          :options="multiViewOptions"
          @update:model-value="multiView = $event as MultiChartView"
        />
        <ChoiceGroup
          v-else-if="singleViewOptions.length > 1"
          joined
          small
          tone="anemo"
          label="单段构成视图"
          :model-value="singleView"
          :options="singleViewOptions"
          @update:model-value="singleView = $event as SingleChartView"
        />
        <ChoiceGroup
          v-if="showDimensionSwitch"
          joined
          small
          tone="hydro"
          label="统计维度"
          :model-value="dimension"
          :options="dimensionOptions"
          @update:model-value="dimension = $event as TimelineCompositionDimension"
        />
        <ChoiceGroup
          v-if="!isMultiHit && singleView !== 'sankey' && singleZoneOptions.length > 1"
          joined
          small
          tone="hydro"
          label="拆解乘区"
          :model-value="selectedZoneId"
          :options="singleZoneOptions"
          @update:model-value="selectedZoneId = String($event)"
        />
      </div>
    </header>

    <p v-if="!hasContent" class="analysis-empty" :role="loading ? 'status' : undefined">
      {{ loading ? '正在计算…' : '暂无可展示的伤害构成' }}
    </p>

    <template v-else-if="isMultiHit && multiView === 'list' && composition">
      <div class="composition-list-wrap">
        <ul class="share-list">
          <li v-for="slice in multiSlices" :key="slice.key" class="share-row">
            <button
              v-if="slice.actorId"
              type="button"
              class="share-actor-btn"
              :class="{ 'is-active': selectedActorId === slice.actorId }"
              @click="emit('select-actor', selectedActorId === slice.actorId ? null : slice.actorId)"
            >{{ slice.label }}</button>
            <span v-else class="share-name">{{ slice.label }}</span>
            <span v-if="slice.hitCount != null" class="share-count">{{ slice.hitCount }} 段</span>
            <span class="share-track" aria-hidden="true">
              <i :class="`tone-${slice.tone}`" :style="{ width: shareWidth(slice.share) }" />
            </span>
            <strong class="share-dmg">{{ formatExpected(slice.value) }}</strong>
            <span class="share-pct">{{ formatShare(slice.share) }}</span>
          </li>
        </ul>
      </div>
    </template>

    <EChartCanvas
      v-else-if="chartOption"
      :option="chartOption"
      :height="chartHeight"
      :label="chartAriaLabel"
      @chart-click="onChartClick"
    />
  </section>
</template>

<style scoped>
.analysis-panel {
  display: grid;
  gap: 12px;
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

.head-title-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.analysis-panel-head h2 {
  margin: 0;
  font-size: var(--font-control);
  font-weight: 700;
}

.head-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
  max-width: 100%;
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

.composition-list-wrap {
  padding-top: 10px;
  border-top: 1px solid var(--line);
  min-width: 0;
}

.share-list {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
  min-width: 0;
}

.share-row {
  display: grid;
  grid-template-columns: minmax(76px, 1.15fr) auto minmax(56px, 1fr) auto 52px;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  font-variant-numeric: tabular-nums;
  min-width: 0;
}

.share-actor-btn {
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 600;
  text-align: left;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.share-actor-btn.is-active {
  border-color: var(--element-hydro-primary);
  background: var(--element-hydro-light);
  color: var(--element-hydro-deep);
}

.share-name {
  color: var(--ink);
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.share-count,
.share-pct {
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
  background: var(--element-anemo-primary);
}

.share-track > i.tone-anemo { background: var(--element-anemo-primary); }
.share-track > i.tone-geo { background: var(--element-geo-primary); }
.share-track > i.tone-electro { background: var(--element-electro-primary); }
.share-track > i.tone-dendro { background: var(--element-dendro-primary); }
.share-track > i.tone-hydro { background: var(--element-hydro-primary); }
.share-track > i.tone-pyro { background: var(--element-pyro-primary); }
.share-track > i.tone-cryo { background: var(--element-cryo-primary); }
.share-track > i.tone-neutral { background: var(--muted); }

.share-dmg {
  color: var(--ink);
  font-weight: 700;
  text-align: right;
  white-space: nowrap;
}
</style>
