import type { ComputedRef, Ref, ShallowRef } from 'vue';
import type { RollTierMode } from '@leyline/engine';
import type { AxisResponse, Build, DamageCalculatorDocument, EvaluationResult, Project } from '@leyline/schema';
import type { useCalculatorEvaluation } from '../../composables/calculator/use-calculator-evaluation';
import type { AccountCharacter } from '../../domain/account/account';
import type { OptimizationCandidateView, VisualizationAnalysisResult } from '../../domain/analysis/types';
import type { useAccountStore } from '../../stores/account/account';
import type { useArtifactCombinationsStore } from '../../stores/library/artifact-combinations';
import type { TimelineTimeRange, useAxisEditorStore } from '../../stores/axis/axis-editor';
import type { useAxisWorkspaceStore } from '../../stores/axis/axis-workspace';
import type {
  CalculatorSessionSnapshot,
  TimelineAnalysisScope,
  useCalculatorSessionStore,
} from '../../stores/workspace/calculator-session';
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

export interface AnalysisStores {
  account: ReturnType<typeof useAccountStore>;
  ownerAccountId: string;
  combinations: ReturnType<typeof useArtifactCombinationsStore>;
  loadouts: ReturnType<typeof useCharacterLoadoutsStore>;
  calculatorSession: ReturnType<typeof useCalculatorSessionStore>;
}

export interface AnalysisAxisAccess {
  getAxisStore?: () => ReturnType<typeof useAxisWorkspaceStore> | undefined;
  getAxisEditorStore?: () => ReturnType<typeof useAxisEditorStore> | undefined;
  onRequestAxis?: () => void;
  onShowVisualization?: () => void;
}

export interface AnalysisPreviewState {
  candidate: ShallowRef<PreviewCandidateState | undefined>;
  timelineProject: ShallowRef<PreviewTimelineProjectState | undefined>;
  clear: () => void;
  nextToken: () => number;
  isCurrentToken: (token: number) => boolean;
}

export interface AnalysisPageUiState {
  isPageActive: Ref<boolean>;
  viewMode: Ref<AnalysisViewMode>;
  rollTier: Ref<RollTierMode>;
  critMode: Ref<'expected' | 'critical'>;
  feedback: Ref<ActionFeedback | undefined>;
  preview: AnalysisPreviewState;
}

export interface AnalysisCalculatorService {
  working: Ref<boolean>;
  criticalResult: ShallowRef<AxisResponse['result'] | undefined>;
  expectedResult: ShallowRef<AxisResponse['result'] | undefined>;
  invalidate: () => void;
  evaluate: ReturnType<typeof useCalculatorEvaluation>['evaluate'];
}

export interface AnalysisVisualizationService {
  loading: Ref<boolean>;
  result: ShallowRef<VisualizationAnalysisResult | null>;
  analyzedTimelineKey: Ref<string>;
  clearMatch: () => void;
  reset: () => void;
}

export interface AnalysisPageServices {
  calc: AnalysisCalculatorService;
  viz: AnalysisVisualizationService;
}

export interface AnalysisPageSession {
  stores: AnalysisStores;
  axis: AnalysisAxisAccess;
  ui: AnalysisPageUiState;
  services: AnalysisPageServices;
  getMode?: () => AnalysisViewMode;
}

export interface AnalysisTimelineTarget {
  isTimelineSource: ComputedRef<boolean>;
  scope: Ref<TimelineAnalysisScope>;
  recordIds: ComputedRef<string[]>;
  activeTimeRange: ComputedRef<TimelineTimeRange | null>;
  targetSignature: ComputedRef<string>;
  targetKey: ComputedRef<string>;
}

export interface AnalysisTimelineProjectView {
  axisStore: ComputedRef<ReturnType<typeof useAxisWorkspaceStore> | undefined>;
  axisProject: ComputedRef<Project | undefined>;
  axisResult: ComputedRef<EvaluationResult | undefined>;
  effectiveProject: ComputedRef<Project | undefined>;
  effectiveResult: ComputedRef<EvaluationResult | undefined>;
  singleRecord: ComputedRef<DocumentTimelineRecord | undefined>;
}

export interface AnalysisSavedTargetView {
  liveSnapshot: ComputedRef<CalculatorSessionSnapshot | undefined>;
  loadedSaved: ShallowRef<LoadedSavedDamageState | undefined>;
  loadingSaved: Ref<boolean>;
  isViewingSaved: ComputedRef<boolean>;
  loadError: Ref<string>;
  syncWithCalculator: () => void;
}

export interface AnalysisActiveDocumentView {
  document: ComputedRef<DamageCalculatorDocument | undefined>;
  displayDocument: ComputedRef<DamageCalculatorDocument | undefined>;
  record: ComputedRef<DocumentTimelineRecord | undefined>;
  actor: ComputedRef<DocumentActor | undefined>;
  hitOwner: ComputedRef<DocumentActor | undefined>;
  standalone: ComputedRef<DocumentTimelineRecord['reactionEvent']>;
}

export interface AnalysisRoleView {
  selectedLabel: ComputedRef<string>;
  roleName: ComputedRef<string | undefined>;
  accountCharacter: ComputedRef<AccountCharacter | undefined>;
  baseActor: ComputedRef<{ id: string; build?: Build } | undefined>;
}

export interface AnalysisTargetContext {
  timeline: AnalysisTimelineTarget;
  project: AnalysisTimelineProjectView;
  saved: AnalysisSavedTargetView;
  active: AnalysisActiveDocumentView;
  role: AnalysisRoleView;
}
