import type { DamageCalculatorDocument, EvaluationResult, Project } from '@leyline/schema';
import type { OptimizationCandidateView } from '../../domain/analysis/types';
import type { useAxisEditorStore } from '../../stores/axis-editor';
import type { useAxisWorkspaceStore } from '../../stores/axis-workspace';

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
