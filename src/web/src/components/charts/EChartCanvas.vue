<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import '../../styles/domain-analysis.css';
import {
  loadEChartsEngine,
  optionNeedsAdvancedCharts,
  type ChartInstance,
  type ChartOption,
} from './echarts-engine';
import { chartFontFamily, prefersReducedMotion } from './echarts-theme';

const props = withDefaults(defineProps<{
  option: ChartOption | null;
  height?: number;
  label: string;
  notMerge?: boolean;
  advanced?: boolean;
}>(), {
  height: 320,
  notMerge: true,
  advanced: false,
});

const emit = defineEmits<{
  'chart-click': [params: Record<string, unknown>];
  'chart-mouseover': [params: Record<string, unknown>];
  'chart-globalout': [];
}>();

const hostEl = ref<HTMLDivElement | null>(null);
const ready = ref(false);
const loadError = ref('');

let instance: ChartInstance | null = null;
let advancedReady = false;
let renderSeq = 0;
let resizeObserver: ResizeObserver | null = null;
let resizeRaf = 0;
let destroyed = false;
let motionQuery: MediaQueryList | null = null;

function renderOption(option: ChartOption | null) {
  if (!instance) return;
  if (!option) {
    instance.clear();
    return;
  }
  const reduced = prefersReducedMotion();
  const hydrated: ChartOption = {
    animation: !reduced,
    animationDuration: reduced ? 0 : 720,
    animationDurationUpdate: reduced ? 0 : 480,
    animationEasing: 'cubicOut',
    animationEasingUpdate: 'cubicInOut',
    textStyle: {
      fontFamily: chartFontFamily(),
      fontSize: 13,
      ...(typeof option.textStyle === 'object' && option.textStyle !== null ? option.textStyle : {}),
    },
    ...option,
  };
  if (reduced) {
    hydrated.animation = false;
    hydrated.animationDuration = 0;
    hydrated.animationDurationUpdate = 0;
  }
  instance.setOption(hydrated, {
    notMerge: props.notMerge,
    lazyUpdate: false,
  });
}

async function applyOption(option: ChartOption | null) {
  const seq = ++renderSeq;
  if (!instance) return;
  if (option && !advancedReady && (props.advanced || optionNeedsAdvancedCharts(option))) {
    try {
      await loadEChartsEngine('advanced');
      advancedReady = true;
    } catch (err) {
      if (!destroyed && seq === renderSeq) {
        loadError.value = err instanceof Error ? err.message : '高级图表模块加载失败';
      }
      return;
    }
    if (destroyed || seq !== renderSeq) return;
  }
  renderOption(option);
}

function scheduleResize() {
  if (resizeRaf) cancelAnimationFrame(resizeRaf);
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = 0;
    if (!instance || !hostEl.value) return;
    const width = hostEl.value.clientWidth;
    const height = hostEl.value.clientHeight;
    if (width > 0 && height > 0) {
      instance.resize({ width, height, animation: { duration: prefersReducedMotion() ? 0 : 180 } });
    }
  });
}

function onMotionChange() {
  void applyOption(props.option);
}

onMounted(async () => {
  const needsAdvanced = props.advanced || optionNeedsAdvancedCharts(props.option);
  try {
    const engine = await loadEChartsEngine(needsAdvanced ? 'advanced' : 'basic');
    if (needsAdvanced) advancedReady = true;
    if (destroyed || !hostEl.value) return;

    instance = engine.init(hostEl.value, undefined, {
      renderer: 'canvas',
      useDirtyRect: false,
    });
  } catch (err) {
    if (!destroyed) {
      loadError.value = err instanceof Error ? err.message : '图表引擎加载失败';
      console.error('[EChartCanvas] failed to load echarts:', err);
    }
    return;
  }

  instance.on('click', (params: unknown) => {
    if (params && typeof params === 'object') emit('chart-click', params as Record<string, unknown>);
  });
  instance.on('mouseover', (params: unknown) => {
    if (params && typeof params === 'object') emit('chart-mouseover', params as Record<string, unknown>);
  });
  instance.on('globalout', () => emit('chart-globalout'));

  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(scheduleResize);
    resizeObserver.observe(hostEl.value);
  }

  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    motionQuery.addEventListener?.('change', onMotionChange);
  }

  ready.value = true;
  await applyOption(props.option);
});

watch(
  () => props.option,
  next => {
    if (!ready.value) return;
    void applyOption(next);
  },
  { flush: 'post' },
);

watch(() => props.height, scheduleResize);

function dispatchAction(payload: { type: string; [key: string]: unknown }) {
  instance?.dispatchAction(payload);
}

defineExpose({ dispatchAction });

onBeforeUnmount(() => {
  destroyed = true;
  if (resizeRaf) cancelAnimationFrame(resizeRaf);
  resizeObserver?.disconnect();
  resizeObserver = null;
  motionQuery?.removeEventListener?.('change', onMotionChange);
  motionQuery = null;
  if (instance) {
    instance.dispose();
    instance = null;
  }
});
</script>

<template>
  <div
    class="an-echart-frame"
    :style="{ height: `${height}px` }"
    role="img"
    :aria-label="label"
  >
    <div ref="hostEl" class="echart-host" />
    <div v-if="loadError" class="echart-error" role="status">图表加载失败：{{ loadError }}</div>
    <div v-else-if="!ready" class="echart-skeleton" aria-hidden="true" />
  </div>
</template>
