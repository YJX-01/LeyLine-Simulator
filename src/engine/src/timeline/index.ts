import { projectSchema, type EvaluationResult } from '@leyline/schema';
import { buildActionWarningsFromCombatChanges } from '../calculation/project/combat-changes';
import { evaluateDependencyGraph } from '../effects/graph';
import { evaluateNativeTimeline, hasCustomRuleDefinitions } from './evaluate';
import { summarizeTimelineSchedule, type SummarizeScheduleOptions } from './scheduler';

export { evaluateNativeTimeline, hasCustomRuleDefinitions } from './evaluate';

export interface EvaluateTimelineOptions {
  schedule?: SummarizeScheduleOptions;
}

export function evaluateTimeline(input: unknown, options: EvaluateTimelineOptions = {}): EvaluationResult {
  const parsed = projectSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: 'invalid',
      points: [],
      objectiveValue: null,
      totalValue: null,
      plan: null,
      diagnostics: parsed.error.issues.map(issue => ({
        code: 'invalid-input',
        path: issue.path.join('.'),
        message: issue.message,
      })),
    };
  }
  const project = parsed.data;
  const evaluated = hasCustomRuleDefinitions(project)
    ? evaluateDependencyGraph(project)
    : evaluateNativeTimeline(project);
  const hasTimelineSchedule = Array.isArray(project.buffs)
    || project.timeline.some(record => record.kind === 'action' || Boolean(record.fieldSwitch));
  if (!hasTimelineSchedule) {
    return evaluated;
  }
  const summary = summarizeTimelineSchedule(project, options.schedule);
  const warningsByAction = buildActionWarningsFromCombatChanges(evaluated.plan ?? project, evaluated.combatChanges);
  return {
    ...evaluated,
    schedule: {
      ...summary,
      actions: summary.actions.map(action => ({
        ...action,
        warnings: warningsByAction.get(action.actionRecordId) ?? [],
      })),
    },
  };
}
