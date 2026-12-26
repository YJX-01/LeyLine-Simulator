import type { ComputedRef, Ref, ShallowRef } from 'vue';
import type { DamageAnalysisWorkflowResult, RollTierMode } from '@leyline/engine';
import type { AxisResponse, Build, DamageCalculatorDocument, EvaluationResult, Project } from '@leyline/schema';
import type { useCalculatorEvaluation } from '../../entities/combat/ui/use-calculator-evaluation';
import type { AccountCharacter } from '../../entities/account/model/account';
import type {
  TimelineAnalysisScope,
  TimelineAnalysisTimeRange,
} from '../../entities/project/analysis/types';
import type { OptimizationCandidateView } from './types';
import type { TimelineDamageSelectionSummary } from '../../entities/project/timeline';
import type { useAccountStore } from '../../entities/account/stores/account';
import type { useArtifactCombinationsStore } from '../../entities/account/stores/artifact-combinations';
import type { useTimelineProjectStore } from '../../entities/project/stores/timeline-project';
import type { CalculatorSessionSnapshot, useCalculatorSessionStore } from '../../entities/project/stores/calculator-session';
import type { useCharacterLoadoutsStore } from '../../entities/account/stores/character-loadouts';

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

interface LoadedSavedDamageState {
  id: string;
  document: DamageCalculatorDocument;
}

export interface ActionFeedback {
  kind: 'success' | 'error';
  text: string;
}

export interface AnalysisPageSession {
  stores: {
    account: ReturnType<typeof useAccountStore>;
    ownerAccountId: string;
    combinations: ReturnType<typeof useArtifactCombinationsStore>;
    loadouts: ReturnType<typeof useCharacterLoadoutsStore>;
    calculatorSession: ReturnType<typeof useCalculatorSessionStore>;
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
      result: ShallowRef<DamageAnalysisWorkflowResult | null>;
      analyzedTimelineKey: Ref<string>;
      clearMatch: () => void;
      reset: () => void;
    };
  };
  getMode?: () => AnalysisViewMode;
  onShowVisualization?: () => void;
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
    axisStore: ComputedRef<ReturnType<typeof useTimelineProjectStore> | undefined>;
    axisProject: ComputedRef<Project | undefined>;
    baseSummary: ComputedRef<TimelineDamageSelectionSummary | null>;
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
