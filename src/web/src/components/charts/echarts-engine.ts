import type { EChartsCoreOption, EChartsType } from 'echarts/core';

export type ChartOption = EChartsCoreOption;
export type ChartInstance = EChartsType;
export type ChartEngineMode = 'basic' | 'advanced';

interface LoadedECharts {
  init: typeof import('echarts/core')['init'];
}

const ADVANCED_SERIES_TYPES = new Set(['chord', 'sankey', 'sunburst', 'treemap', 'heatmap']);

let basicPromise: Promise<LoadedECharts> | null = null;
let advancedPromise: Promise<LoadedECharts> | null = null;

/** Detect whether an ECharts option requires the lazily-loaded advanced series chunk. */
export function optionNeedsAdvancedCharts(option: ChartOption | null | undefined): boolean {
  if (!option || typeof option !== 'object') return false;
  if ('visualMap' in option && option.visualMap) return true;
  const series = (option as { series?: unknown }).series;
  const list = Array.isArray(series) ? series : series ? [series] : [];
  return list.some(item => {
    if (!item || typeof item !== 'object') return false;
    return ADVANCED_SERIES_TYPES.has(String((item as { type?: unknown }).type ?? ''));
  });
}

function loadBasicEngine(): Promise<LoadedECharts> {
  if (!basicPromise) {
    basicPromise = import('./echarts-bundle')
      .then(base => ({ init: base.init }))
      .catch(err => {
        basicPromise = null;
        throw err;
      });
  }
  return basicPromise;
}

/**
 * Lazily load the tree-shaken ECharts core bundle, pulling the advanced chart chunk
 * (Chord / Sankey / Sunburst / Treemap / Heatmap / VisualMap) only when requested.
 */
export function loadEChartsEngine(mode: ChartEngineMode = 'basic'): Promise<LoadedECharts> {
  if (mode === 'basic') return loadBasicEngine();
  if (!advancedPromise) {
    advancedPromise = Promise.all([loadBasicEngine(), import('./echarts-advanced')])
      .then(([base]) => base)
      .catch(err => {
        advancedPromise = null;
        throw err;
      });
  }
  return advancedPromise;
}
