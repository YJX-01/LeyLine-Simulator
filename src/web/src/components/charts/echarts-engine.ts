import type { EChartsCoreOption, EChartsType } from 'echarts/core';

export type ChartOption = EChartsCoreOption;
export type ChartInstance = EChartsType;

interface LoadedECharts {
  init: typeof import('echarts/core')['init'];
}

let loaderPromise: Promise<LoadedECharts> | null = null;

/** Lazily load the tree-shaken ECharts chunks in parallel while keeping strict acyclic module order. */
export function loadEChartsEngine(): Promise<LoadedECharts> {
  if (!loaderPromise) {
    loaderPromise = Promise.all([
      import('./echarts-bundle'),
      import('./echarts-advanced'),
    ])
      .then(([base]) => ({ init: base.init }))
      .catch(err => {
        loaderPromise = null;
        throw err;
      });
  }
  return loaderPromise;
}
