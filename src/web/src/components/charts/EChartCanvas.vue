<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { loadEChartsEngine, type ChartInstance, type ChartOption } from './echarts-engine';
import { chartFontFamily, prefersReducedMotion } from './echarts-theme';

const props = withDefaults(defineProps<{
  option: ChartOption | null;
  height?: number;
  label: string;
  notMerge?: boolean;
}>(), {
  height: 320,
  notMerge: true,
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
let resizeObserver: ResizeObserver | null = null;
let resizeRaf = 0;
let destroyed = false;
let motionQuery: MediaQueryList | null = null;

function applyOption(option: ChartOption | null) {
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
  applyOption(props.option);
}

onMounted(async () => {
  try {
    const engine = await loadEChartsEngine();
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
    if (params && typeof params === 'object') {
      emit('chart-click', params as Record<string, unknown>);
    }
  });
  instance.on('mouseover', (params: unknown) => {
    if (params && typeof params === 'object') {
      emit('chart-mouseover', params as Record<string, unknown>);
    }
  });
  instance.on('globalout', () => {
    emit('chart-globalout');
  });

  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(scheduleResize);
    resizeObserver.observe(hostEl.value);
  }

  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    motionQuery.addEventListener?.('change', onMotionChange);
  }

  ready.value = true;
  applyOption(props.option);
});

watch(
  () => props.option,
  next => {
    if (!ready.value) return;
    applyOption(next);
  },
  { flush: 'post' },
);

watch(
  () => props.height,
  () => {
    scheduleResize();
  },
);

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
    class="echart-frame"
    :style="{ height: `${height}px` }"
    role="img"
    :aria-label="label"
  >
    <div ref="hostEl" class="echart-host" />
    <div v-if="loadError" class="echart-error" role="status">图表加载失败：{{ loadError }}</div>
    <div v-else-if="!ready" class="echart-skeleton" aria-hidden="true" />
  </div>
</template>

<style scoped>
.echart-frame {
  position: relative;
  width: 100%;
  min-width: 0;
  max-width: 100%;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  overflow: hidden;
}

.echart-host {
  width: 100%;
  height: 100%;
  min-width: 0;
}

.echart-error {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 16px;
  color: var(--element-pyro-deep);
  background: var(--surface);
  font-size: var(--font-body);
  text-align: center;
}

.echart-skeleton {
  position: absolute;
  inset: 0;
  background: linear-gradient(
    110deg,
    var(--surface) 25%,
    var(--surface-subtle) 50%,
    var(--surface) 75%
  );
  background-size: 220% 100%;
  animation: echart-shimmer 1.2s ease-in-out infinite;
}

@keyframes echart-shimmer {
  0% { background-position: 100% 0; }
  100% { background-position: -100% 0; }
}

@media (prefers-reduced-motion: reduce) {
  .echart-skeleton {
    animation: none;
  }
}
</style>
