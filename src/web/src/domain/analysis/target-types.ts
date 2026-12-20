import type { Project } from '@leyline/schema';

export type AnalysisSourceKind = 'calculator' | 'timeline';

/** Unified target for damage visualization analysis (static calculator is the 1-hit special case). */
export interface VisualizationTargetInput {
  source: AnalysisSourceKind;
  project: Project;
  recordIds: readonly string[];
  baseline?: Project;
  actorId?: string;
}
