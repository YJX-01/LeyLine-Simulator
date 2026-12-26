import { storageKeyFor } from '@leyline/schema/version';
import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import { purgeStalePreferences, readStorageJson, removeStorageKey, writeStorageJson } from '../../shared/platform/local-storage';

export type AnalysisPanelId =
  | 'composition'
  | 'evolution'
  | 'stat-gain'
  | 'buff-chord'
  | 'buff-contribution'
  | 'multiplier-diff';

interface AnalysisPanelDef {
  id: AnalysisPanelId;
  label: string;
  timelineOnly?: boolean;
}

export const ANALYSIS_PANEL_DEFS: readonly AnalysisPanelDef[] = [
  { id: 'composition', label: '伤害构成与流向' },
  { id: 'evolution', label: '时间演进与爆发节奏', timelineOnly: true },
  { id: 'stat-gain', label: '词条边际收益' },
  { id: 'buff-chord', label: '增益作用和弦图' },
  { id: 'buff-contribution', label: '增益边际贡献' },
  { id: 'multiplier-diff', label: '乘区归因与双暴明细' },
];

const VALID_IDS = new Set<string>(ANALYSIS_PANEL_DEFS.map(def => def.id));
const analysisPanelOrderKey = storageKeyFor('analysis-panel-order');

function defaultAnalysisPanelOrder(): AnalysisPanelId[] {
  return ANALYSIS_PANEL_DEFS.map(def => def.id);
}

/** Normalize a stored panel order array, discarding unknown entries and appending any missing defaults. */
function normalizeAnalysisPanelOrder(raw: unknown): AnalysisPanelId[] {
  const defaults = defaultAnalysisPanelOrder();
  if (!Array.isArray(raw)) return defaults;
  const seen = new Set<AnalysisPanelId>();
  const result: AnalysisPanelId[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && VALID_IDS.has(item) && !seen.has(item as AnalysisPanelId)) {
      const id = item as AnalysisPanelId;
      seen.add(id);
      result.push(id);
    }
  }
  for (const id of defaults) {
    if (!seen.has(id)) result.push(id);
  }
  return result;
}

/** Move a panel up (-1) or down (+1) in the order array. */
export function moveAnalysisPanel(
  order: readonly AnalysisPanelId[],
  id: AnalysisPanelId,
  delta: -1 | 1,
): AnalysisPanelId[] {
  const idx = order.indexOf(id);
  const target = idx + delta;
  if (idx < 0 || target < 0 || target >= order.length) return [...order];
  const next = [...order];
  [next[idx], next[target]] = [next[target], next[idx]];
  return next;
}

/** Reorder a panel from `fromIndex` to `toIndex`. */
export function reorderAnalysisPanel(
  order: readonly AnalysisPanelId[],
  fromIndex: number,
  toIndex: number,
): AnalysisPanelId[] {
  if (
    fromIndex === toIndex
    || fromIndex < 0
    || toIndex < 0
    || fromIndex >= order.length
    || toIndex >= order.length
  ) {
    return [...order];
  }
  const next = [...order];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

function readAnalysisPanelOrder(): AnalysisPanelId[] {
  const stored = readStorageJson(analysisPanelOrderKey);
  if (!stored.exists || !stored.valid) return defaultAnalysisPanelOrder();
  if (!Array.isArray(stored.value)) {
    removeStorageKey(analysisPanelOrderKey);
    return defaultAnalysisPanelOrder();
  }
  return normalizeAnalysisPanelOrder(stored.value);
}

export const useAnalysisPanelOrder = defineStore('analysis-panel-order', () => {
  purgeStalePreferences();
  const order = ref<AnalysisPanelId[]>(readAnalysisPanelOrder());
  watch(order, value => writeStorageJson(analysisPanelOrderKey, value), { flush: 'sync' });
  function setOrder(next: readonly AnalysisPanelId[]) {
    order.value = normalizeAnalysisPanelOrder(next);
  }
  function resetOrder() {
    order.value = defaultAnalysisPanelOrder();
  }
  return {
    order,
    setOrder,
    resetOrder,
  };
});
