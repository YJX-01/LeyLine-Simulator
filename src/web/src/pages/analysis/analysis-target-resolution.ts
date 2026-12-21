import type { DamageCalculatorDocument, Project } from '@leyline/schema';
import { recordLabel } from '../../domain/shared/workbench-labels';
import { stripSeparatorDot } from '../../domain/timeline';
import type { TimelineTimeRange } from '../../stores/axis/axis-editor';
import type { TimelineAnalysisScope } from '../../stores/workspace/calculator-session';

type DocumentTimelineRecord = DamageCalculatorDocument['project']['timeline'][number];
type DocumentActor = DamageCalculatorDocument['project']['candidate']['actors'][number];

const TIMELINE_SCOPE_LABELS: Record<TimelineAnalysisScope, string> = {
  selection: '当前框选',
  'time-range': '时间区间',
  objective: '轴目标',
  all: '全轴伤害',
};

export interface SavedContextSummary {
  selectedLabel: string;
  roleName?: string;
  teamName?: string;
  standalone?: DocumentTimelineRecord['reactionEvent'];
}

export interface LiveContextSummary {
  selectedLabel: string;
  roleName?: string;
  teamName?: string;
  standalone?: DocumentTimelineRecord['reactionEvent'];
}

export interface ActiveDocumentActors {
  record: DocumentTimelineRecord | undefined;
  actor: DocumentActor | undefined;
  hitOwner: DocumentActor | undefined;
}

export function resolveTimelineScopeCounts(
  recordIds: Record<TimelineAnalysisScope, readonly string[]>,
): Record<TimelineAnalysisScope, number> {
  return {
    selection: recordIds.selection.length,
    'time-range': recordIds['time-range'].length,
    objective: recordIds.objective.length,
    all: recordIds.all.length,
  };
}

export function resolveAutoFallbackTimelineScope(
  currentScope: TimelineAnalysisScope,
  counts: Record<TimelineAnalysisScope, number>,
): TimelineAnalysisScope {
  if (currentScope !== 'selection' || counts.selection > 0) return currentScope;
  if (counts['time-range'] > 0) return 'time-range';
  if (counts.objective > 0) return 'objective';
  return 'all';
}

export function resolveActiveDocumentActors(
  doc: DamageCalculatorDocument | undefined,
): ActiveDocumentActors {
  if (!doc) return { record: undefined, actor: undefined, hitOwner: undefined };
  const record = doc.recordId
    ? doc.project.timeline.find(entry => entry.id === doc.recordId)
    : undefined;
  const actor = doc.project.candidate.actors.find(entry => entry.id === doc.actorId);
  const hitOwner = record
    ? doc.project.candidate.actors.find(entry => entry.id === record.actor)
    : actor;
  return { record, actor, hitOwner };
}

export function resolveTimelineTargetDisplay(input: {
  project: Project | undefined;
  singleRecord: DocumentTimelineRecord | undefined;
  scope: TimelineAnalysisScope;
  recordIds: readonly string[];
}): { selectedLabel: string; roleName: string | undefined; teamName: string | undefined } {
  const { project, singleRecord, scope, recordIds } = input;
  if (!project) return { selectedLabel: '', roleName: undefined, teamName: undefined };

  const selectedLabel = !recordIds.length
    ? ''
    : singleRecord
      ? stripSeparatorDot(recordLabel(project, singleRecord.id))
      : `${TIMELINE_SCOPE_LABELS[scope]} ${recordIds.length} 段伤害`;

  const roleName = singleRecord
    ? (() => {
        const actor = project.candidate.actors.find(entry => entry.id === singleRecord.actor);
        return actor?.name ?? actor?.build?.character.identity.name ?? project.name;
      })()
    : project.name || '未命名轴项目';

  const teamName = singleRecord ? (project.name || '时间轴') : undefined;
  return { selectedLabel, roleName, teamName };
}

export function resolveAnalysisDisplayLabels(input: {
  isTimelineSource: boolean;
  timelineDisplay: { selectedLabel: string; roleName: string | undefined; teamName: string | undefined };
  savedContext: SavedContextSummary | undefined;
  liveSummary: LiveContextSummary | undefined;
  hasLoadedSaved: boolean;
}): {
  selectedLabel: string;
  roleName: string | undefined;
  teamName: string | undefined;
} {
  if (input.isTimelineSource) return input.timelineDisplay;
  if (input.hasLoadedSaved) {
    return {
      selectedLabel: input.savedContext?.selectedLabel ?? '',
      roleName: input.savedContext?.roleName,
      teamName: input.savedContext?.teamName,
    };
  }
  return {
    selectedLabel: input.liveSummary?.selectedLabel ?? '',
    roleName: input.liveSummary?.roleName,
    teamName: input.liveSummary?.teamName,
  };
}

export function buildTimelineTargetKey(input: {
  projectId: string;
  axisSig: string;
  previewKey: string;
  scope: TimelineAnalysisScope;
  activeTimeRange: TimelineTimeRange | null;
  recordIds: readonly string[];
}): string {
  return JSON.stringify({
    projectId: input.projectId,
    axisSig: input.axisSig,
    previewKey: input.previewKey,
    scope: input.scope,
    startMs: input.scope === 'time-range' ? (input.activeTimeRange?.startMs ?? null) : null,
    endMs: input.scope === 'time-range' ? (input.activeTimeRange?.endMs ?? null) : null,
    recordIds: input.recordIds,
  });
}

export function resolveFavoriteLevelsMap(
  artifactIds: readonly string[],
  getFavoriteLevel: (artifactId: string) => number,
): Record<string, number> {
  const map: Record<string, number> = {};
  for (const id of artifactIds) {
    const level = getFavoriteLevel(id);
    if (level > 0) map[id] = level;
  }
  return map;
}

export function resolvePendingTimelineHandoff(intent: {
  scope: TimelineAnalysisScope;
  recordIds?: readonly string[];
  timeRange?: TimelineTimeRange;
}): {
  selection: string[] | null;
  timeRange: TimelineTimeRange | null;
} {
  return {
    selection: intent.scope === 'selection' && intent.recordIds?.length ? [...intent.recordIds] : null,
    timeRange: intent.timeRange ? { ...intent.timeRange } : null,
  };
}
