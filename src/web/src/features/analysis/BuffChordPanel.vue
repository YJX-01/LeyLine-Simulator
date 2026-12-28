<script setup lang="ts">
import { computed, ref } from 'vue';
import type { EffectAttributionResult } from '@leyline/engine';
import { buildBuffChordGraph, type BuffChordMode } from './charts/chart-series';
import type { TimelineDamageSelectionSummary } from '../../entities/project/timeline';
import EChartCanvas from '../../shared/charts/EChartCanvas.vue';
import { buildBuffChordOption } from './charts/matrix-options';
import ChoiceGroup from '../../shared/workbench/ChoiceGroup.vue';
import UiBanner from '../../shared/ui/UiBanner.vue';
import UiPanel from '../../shared/ui/UiPanel.vue';

const props = withDefaults(defineProps<{
  result?: EffectAttributionResult | null;
  composition?: TimelineDamageSelectionSummary | null;
  roleName?: string;
  loading?: boolean;
}>(), {
  result: null,
  composition: null,
  roleName: undefined,
  loading: false,
});

const mode = ref<BuffChordMode>('source');

const modeOptions = [
  { value: 'source', label: '按来源' },
  { value: 'buff', label: '按增益项' },
];

const chordGraph = computed(() =>
  buildBuffChordGraph(props.result, props.composition, {
    mode: mode.value,
    fallbackRecipientName: props.roleName,
  }),
);

const hasContent = computed(() =>
  chordGraph.value.nodes.length >= 2 && chordGraph.value.links.length > 0,
);

const chartOption = computed(() =>
  hasContent.value ? buildBuffChordOption(chordGraph.value) : null,
);
</script>

<template>
  <UiPanel v-if="hasContent || loading" title="增益作用和弦图" class="an-panel" aria-label="增益作用和弦图">
    <template #title-extra>
      <span v-if="loading" class="library-page-status" role="status">计算中</span>
    </template>
    <template v-if="hasContent" #actions>
      <ChoiceGroup
        joined
        small
        tone="primary"
        label="和弦维度"
        :model-value="mode"
        :options="modeOptions"
        @update:model-value="mode = $event as BuffChordMode"
      />
    </template>

    <UiBanner v-if="!hasContent" variant="empty" as="p" class="an-empty" :role="loading ? 'status' : undefined">
      {{ loading ? '正在计算…' : '暂无可绘制的增益作用关系' }}
    </UiBanner>

    <EChartCanvas
      v-else-if="chartOption"
      advanced
      :option="chartOption"
      :height="360"
      label="增益作用关系和弦图"
    />
  </UiPanel>
</template>
