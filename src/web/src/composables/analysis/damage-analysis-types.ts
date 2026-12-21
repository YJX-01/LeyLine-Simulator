import type { ComputedRef, Ref, ShallowRef } from 'vue';
import type { RollTierMode } from '@leyline/engine';
import type { AxisResponse, Build, DamageCalculatorDocument, EvaluationResult, Project } from '@leyline/schema';
import type { useCalculatorEvaluation } from '../calculator/use-calculator-evaluation';
import type { AccountCharacter } from '../../domain/account/account';
import type {
  OptimizationCandidateView,
  TimelineAnalysisScope,
  TimelineAnalysisTimeRange,
  VisualizationAnalysisResult,
} from '../../domain/analysis/types';
import type { useAccountStore } from '../../stores/account/account';
import type { useArtifactCombinationsStore } from '../../stores/library/artifact-combinations';
import type { useAxisEditorStore } from '../../stores/axis/axis-editor';
import type { useAxisWorkspaceStore } from '../../stores/axis/axis-workspace';
import type { CalculatorSessionSnapshot, useCalculatorSessionStore } from '../../stores/workspace/calculator-session';
import type { useCharacterLoadoutsStore } from '../../stores/library/character-loadouts';

type DocumentTimelineRecord = DamageCalculatorDocument['project']['timeline'][number];
type DocumentActor = DamageCalculatorDocument['project']['candidate']['actors'][number];

export type AnalysisViewMode = 'visualization' | 'optimizer';

export interface PreviewCandidateState {
  candidate: OptimizationCandidateView;
  document: DamageCalculatorDocument;
}

export interface PreviewTimelineProjectState {
  candidate: OptimizationCandidateView;
  project: Project;
  evalResult: EvaluationResult;
}

export interface LoadedSavedDamageState {
  id: string;
  document: DamageCalculatorDocument;
}

export interface ActionFeedback {
  kind: 'success' | 'error';
  text: string;
}

export interface UseDamageAnalysisPageOptions {
  initialMode?: AnalysisViewMode;
  getMode?: () => AnalysisViewMode;
  getAxisStore?: () => ReturnType<typeof useAxisWorkspaceStore> | undefined;
  getAxisEditorStore?: () => ReturnType<typeof useAxisEditorStore> | undefined;
  onShowVisualization?: () => void;
  onRequestAxis?: () => void;
}

export interface AnalysisPageSession {
  stores: {
    account: ReturnType<typeof useAccountStore>;
    ownerAccountId: string;
    combinations: ReturnType<typeof useArtifactCombinationsStore>;
    loadouts: ReturnType<typeof useCharacterLoadoutsStore>;
    calculatorSession: ReturnType<typeof useCalculatorSessionStore>;
  };
  axis: {
    getAxisStore?: () => ReturnType<typeof useAxisWorkspaceStore> | undefined;
    getAxisEditorStore?: () => ReturnType<typeof useAxisEditorStore> | undefined;
    onRequestAxis?: () => void;
    onShowVisualization?: () => void;
  };
  ui: {
    isPageActive: Ref<boolean>;
    viewMode: Ref<AnalysisViewMode>;
    rollTier: Ref<RollTierMode>;
    critMode: Ref<'expected' | 'critical'>;
    feedback: Ref<ActionFeedback | undefined>;
    preview: {
      candidate: ShallowRef<PreviewCandidateState | undefined>;
      timelineProject: ShallowRef<PreviewTimelineProjectState | undefined>;
      clear: () => void;
      nextToken: () => number;
      isCurrentToken: (token: number) => boolean;
    };
  };
  services: {
    calc: {
      working: Ref<boolean>;
      criticalResult: ShallowRef<AxisResponse['result'] | undefined>;
      expectedResult: ShallowRef<AxisResponse['result'] | undefined>;
      invalidate: () => void;
      evaluate: ReturnType<typeof useCalculatorEvaluation>['evaluate'];
    };
    viz: {
      loading: Ref<boolean>;
      result: ShallowRef<VisualizationAnalysisResult | null>;
      analyzedTimelineKey: Ref<string>;
      clearMatch: () => void;
      reset: () => void;
    };
  };
  getMode?: () => AnalysisViewMode;
}

export interface AnalysisTargetContext {
  timeline: {
    isTimelineSource: ComputedRef<boolean>;
    scope: Ref<TimelineAnalysisScope>;
    recordIds: ComputedRef<string[]>;
    activeTimeRange: ComputedRef<TimelineAnalysisTimeRange | null>;
    targetSignature: ComputedRef<string>;
    targetKey: ComputedRef<string>;
  };
  project: {
    axisStore: ComputedRef<ReturnType<typeof useAxisWorkspaceStore> | undefined>;
    axisProject: ComputedRef<Project | undefined>;
    axisResult: ComputedRef<EvaluationResult | undefined>;
    effectiveProject: ComputedRef<Project | undefined>;
    effectiveResult: ComputedRef<EvaluationResult | undefined>;
    singleRecord: ComputedRef<DocumentTimelineRecord | undefined>;
  };
  saved: {
    liveSnapshot: ComputedRef<CalculatorSessionSnapshot | undefined>;
    loadedSaved: ShallowRef<LoadedSavedDamageState | undefined>;
    loadingSaved: Ref<boolean>;
    isViewingSaved: ComputedRef<boolean>;
    loadError: Ref<string>;
    syncWithCalculator: () => void;
  };
  active: {
    document: ComputedRef<DamageCalculatorDocument | undefined>;
    displayDocument: ComputedRef<DamageCalculatorDocument | undefined>;
    record: ComputedRef<DocumentTimelineRecord | undefined>;
    actor: ComputedRef<DocumentActor | undefined>;
    hitOwner: ComputedRef<DocumentActor | undefined>;
    standalone: ComputedRef<DocumentTimelineRecord['reactionEvent']>;
  };
  role: {
    selectedLabel: ComputedRef<string>;
    roleName: ComputedRef<string | undefined>;
    accountCharacter: ComputedRef<AccountCharacter | undefined>;
    baseActor: ComputedRef<{ id: string; build?: Build } | undefined>;
  };
}
