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
} from './charts/chart-composition';
import { formatExpected } from '../../entities/combat';
import type { FormulaNode } from '../../shared/lib/formula-tree';
import type { TimelineDamageSelectionSummary } from '../../entities/project/timeline';
import EChartCanvas from '../../shared/charts/EChartCanvas.vue';
import {
  buildDonutOption,
  buildSankeyOption,
  buildSunburstOption,
  buildTreemapOption,
  formatZoneCenterValue,
} from './charts/composition-options';
import { formatCompactDamage } from '../../shared/charts/echarts-theme';
import ChoiceGroup from '../../shared/workbench/ChoiceGroup.vue';
import type { UiCategory } from '../../shared/ui/ui-types';
import UiBanner from '../../shared/ui/UiBanner.vue';
import UiButton from '../../shared/ui/UiButton.vue';
import UiPanel from '../../shared/ui/UiPanel.vue';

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

const chartToneToCategory: Record<string, UiCategory> = {
  anemo: 'cat-1',
  hydro: 'cat-2',
  pyro: 'cat-3',
  electro: 'cat-4',
  geo: 'cat-5',
  dendro: 'cat-6',
  cryo: 'cat-7',
};

function sliceCategory(tone: string): UiCategory | undefined {
  return Object.hasOwn(chartToneToCategory, tone) ? chartToneToCategory[tone] : undefined;
}

const showDimensionSwitch = computed(() =>
  isMultiHit.value && (multiView.value === 'donut' || multiView.value === 'list'),
);
</script>

<template>
  <UiPanel
    v-if="hasContent || loading"
    :title="isMultiHit ? '伤害构成与流向' : '单段来源构成与流向'"
    class="an-panel"
    aria-label="伤害构成与流向"
  >
    <template #title-extra>
      <span v-if="loading" class="library-page-status" role="status">计算中</span>
      <UiButton
        v-if="isMultiHit && selectedActorId"
        variant="soft"
        tone="info"
        size="sm"
        @click="emit('select-actor', null)"
      >清除角色筛选</UiButton>
    </template>
    <template #actions>
      <ChoiceGroup
        v-if="isMultiHit"
        joined
        small
        tone="primary"
        label="构成视图"
        :model-value="multiView"
        :options="multiViewOptions"
        @update:model-value="multiView = $event as MultiChartView"
      />
      <ChoiceGroup
        v-else-if="singleViewOptions.length > 1"
        joined
        small
        tone="primary"
        label="单段构成视图"
        :model-value="singleView"
        :options="singleViewOptions"
        @update:model-value="singleView = $event as SingleChartView"
      />
      <ChoiceGroup
        v-if="showDimensionSwitch"
        joined
        small
        tone="info"
        label="统计维度"
        :model-value="dimension"
        :options="dimensionOptions"
        @update:model-value="dimension = $event as TimelineCompositionDimension"
      />
      <ChoiceGroup
        v-if="!isMultiHit && singleView !== 'sankey' && singleZoneOptions.length > 1"
        joined
        small
        tone="info"
        label="拆解乘区"
        :model-value="selectedZoneId"
        :options="singleZoneOptions"
        @update:model-value="selectedZoneId = String($event)"
      />
    </template>

    <UiBanner v-if="!hasContent" variant="empty" as="p" class="an-empty" :role="loading ? 'status' : undefined">
      {{ loading ? '正在计算…' : '暂无可展示的伤害构成' }}
    </UiBanner>

    <template v-else-if="isMultiHit && multiView === 'list' && composition">
      <div class="ui-section-stack composition-list-wrap">
        <ul class="ui-plain-list">
          <li v-for="slice in multiSlices" :key="slice.key" class="ui-tabular share-row">
            <UiButton
              v-if="slice.actorId"
              variant="outline"
              tone="info"
              size="sm"
              :pressed="selectedActorId === slice.actorId"
              class="ui-truncate share-actor-btn"
              @click="emit('select-actor', selectedActorId === slice.actorId ? null : slice.actorId)"
            >{{ slice.label }}</UiButton>
            <span v-else class="ui-truncate share-name">{{ slice.label }}</span>
            <span v-if="slice.hitCount != null" class="share-count">{{ slice.hitCount }} 段</span>
            <span class="share-track" aria-hidden="true">
              <i
                :data-category="sliceCategory(slice.tone)"
                :data-tone="sliceCategory(slice.tone) ? undefined : 'neutral'"
                :style="{ width: shareWidth(slice.share) }"
              />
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
  </UiPanel>
</template>
