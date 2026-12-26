export type AnalysisSourceKind = 'calculator' | 'timeline';
export type TimelineAnalysisScope = 'selection' | 'time-range' | 'objective' | 'all';

export interface TimelineAnalysisTimeRange {
  startMs: number;
  endMs: number;
}
