import { watch, type ComputedRef, type Ref, type ShallowRef } from 'vue';
import type { RollTierMode } from '@leyline/engine';
import type { DamageCalculatorDocument } from '@leyline/schema';
import type {
  VisualizationAnalysisResult,
  VisualizationOptions,
  VisualizationTargetInput,
} from '../../domain/analysis/types';
import type { useAccountStore } from '../../stores/account';
import type { useAxisWorkspaceStore } from '../../stores/axis-workspace';
import type { AnalysisViewMode } from './damage-analysis-types';

export interface UseAnalysisVisualizationSyncOptions {
  account: ReturnType<typeof useAccountStore>;
  ownerAccountId: string;
  isPageActive: Ref<boolean>;
  viewMode: Ref<AnalysisViewMode>;
  getMode?: () => AnalysisViewMode;
  isTimelineSource: ComputedRef<boolean>;
  effectiveDisplayDocument: ComputedRef<DamageCalculatorDocument | undefined>;
  activeSelectedLabel: ComputedRef<string>;
  activeTimelineTarget: ComputedRef<VisualizationTargetInput | undefined>;
  currentTimelineTargetKey: ComputedRef<string>;
  axisStore: ComputedRef<ReturnType<typeof useAxisWorkspaceStore> | undefined>;
  rollTier: Ref<RollTierMode>;
  analysisCritMode: Ref<'expected' | 'critical'>;
  analysisLoading: Ref<boolean>;
  analysisResult: ShallowRef<VisualizationAnalysisResult | null>;
  analyzedTimelineKey: Ref<string>;
  runVisualization: (
    target: DamageCalculatorDocument | VisualizationTargetInput,
    options: VisualizationOptions,
  ) => Promise<VisualizationAnalysisResult | null>;
  clearPreview: () => void;
  resetVisualization: () => void;
  clearVisualizationMatch: () => void;
  getLastAnalyzedKey: () => string;
  setLastAnalyzedKey: (key: string) => void;
}

/**
 * Bind reactive watchers that keep the damage-analysis visualization worker in sync with
 * active page visibility, mode, timeline signature, target document, and roll-tier settings.
 */
export function useAnalysisVisualizationSync(options: UseAnalysisVisualizationSyncOptions): void {
  const {
    account,
    ownerAccountId,
    isPageActive,
    viewMode,
    getMode,
    isTimelineSource,
    effectiveDisplayDocument,
    activeSelectedLabel,
    activeTimelineTarget,
    currentTimelineTargetKey,
    axisStore,
    rollTier,
    analysisCritMode,
    analysisLoading,
    analysisResult,
    analyzedTimelineKey,
    runVisualization,
    clearPreview,
    resetVisualization,
    clearVisualizationMatch,
    getLastAnalyzedKey,
    setLastAnalyzedKey,
  } = options;

  watch(currentTimelineTargetKey, (next, prev) => {
    if (next === prev) return;
    const mode = getMode?.() ?? viewMode.value;
    if (!isPageActive.value || mode !== 'visualization') {
      resetVisualization();
    }
  });

  watch(
    [
      isPageActive,
      () => getMode?.() ?? viewMode.value,
      isTimelineSource,
      effectiveDisplayDocument,
      activeSelectedLabel,
      activeTimelineTarget,
      () => axisStore.value?.currentSignature,
      rollTier,
      analysisCritMode,
    ],
    ([active, mode, timelineMode, doc, label, timelineTarget, _axisSig, tier, critMode]) => {
      if (account.account.id !== ownerAccountId) return;
      if (timelineMode) {
        if (!timelineTarget) {
          resetVisualization();
          return;
        }
        if (!active || mode !== 'visualization') {
          if (analysisLoading.value) {
            resetVisualization();
          }
          return;
        }
        const targetKey = currentTimelineTargetKey.value;
        const key = JSON.stringify({ targetKey, tier });
        if (key === getLastAnalyzedKey() && (analysisResult.value || analysisLoading.value)) return;
        setLastAnalyzedKey(key);
        analyzedTimelineKey.value = '';
        void runVisualization(timelineTarget, { tier, critMode: 'expected' }).then(res => {
          if (res && getLastAnalyzedKey() === key && currentTimelineTargetKey.value === targetKey) {
            analyzedTimelineKey.value = targetKey;
          }
        });
        return;
      }
      if (!doc?.recordId || !label) {
        resetVisualization();
        return;
      }
      if (!active || mode !== 'visualization') {
        if (analysisLoading.value) {
          resetVisualization();
        }
        return;
      }
      const key = JSON.stringify({ doc, tier, critMode });
      if (key === getLastAnalyzedKey() && (analysisResult.value || analysisLoading.value)) return;
      setLastAnalyzedKey(key);
      analyzedTimelineKey.value = '';
      void runVisualization(doc, { tier, critMode });
    },
    { immediate: true },
  );

  watch(
    () => axisStore.value?.currentSignature,
    () => {
      clearPreview();
      const mode = getMode?.() ?? viewMode.value;
      if (!isPageActive.value || mode !== 'visualization') {
        resetVisualization();
      } else {
        clearVisualizationMatch();
      }
    },
  );
}
