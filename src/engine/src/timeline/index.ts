import { projectSchema, type EvaluationResult } from '@leyline/schema';
import { buildActionWarningsFromCombatChanges } from '../calculation/project/combat-changes';
import { evaluateDependencyGraph } from '../effects/graph';
import { expandTimelineActions, type ExpandTimelineOptions } from './scheduler';

export interface EvaluateTimelineOptions {
  expandActions?: boolean;
  scheduler?: ExpandTimelineOptions;
}

export function evaluateTimeline(input: unknown, options: EvaluateTimelineOptions = {}): EvaluationResult {
  const parsed = projectSchema.safeParse(input);
  if (!parsed.success) return { status:'invalid',points:[],objectiveValue:null,totalValue:null,plan:null,
    diagnostics:parsed.error.issues.map(issue=>({code:'invalid-input',path:issue.path.join('.'),message:issue.message})) };
  const project = parsed.data;
  const shouldExpand = Boolean(options.expandActions || project.timing?.autoExpand);
  if (!shouldExpand) {
    return evaluateDependencyGraph(project);
  }
  const expanded = expandTimelineActions(project, {
    ...options.scheduler,
    // Warnings are projected from evaluateDependencyGraph's authoritative combatChanges pass below.
    settleResources: false,
  });
  if (expanded.schedule.conflicts.length) {
    return {
      status: 'invalid',
      plan: null,
      points: [],
      objectiveValue: null,
      totalValue: null,
      schedule: expanded.schedule,
      diagnostics: expanded.schedule.conflicts.map(conflict => ({
        code: conflict.kind === 'missing-reference' ? 'missing-reference' : 'invalid-input',
        path: `timeline.${conflict.recordId}`,
        message: conflict.message,
      })),
    };
  }
  const evaluated = evaluateDependencyGraph(expanded.project);
  const warningsByAction = buildActionWarningsFromCombatChanges(evaluated.plan ?? expanded.project, evaluated.combatChanges);
  const schedule = {
    ...expanded.schedule,
    actions: expanded.schedule.actions.map(action => ({
      ...action,
      warnings: warningsByAction.get(action.actionRecordId) ?? [],
    })),
  };
  return {
    ...evaluated,
    schedule,
  };
}
