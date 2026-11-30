import type { AttributeRead, CombatStateRead, DamagePoint, Diagnostic, EffectInstance } from '@leyline/schema';
import type { ActionStateRuns, CombatChangeEntry, GraphResult, GraphState, Instance } from './types';

export interface BuildGraphResultOptions {
  state: GraphState;
  instances: Instance[];
  contentViews: EffectInstance[];
  reads: AttributeRead[];
  stateReads: Map<string, CombatStateRead>;
  points: Map<string, DamagePoint>;
  actionStateRuns: ActionStateRuns | undefined;
  combatChanges: CombatChangeEntry[];
  unrecordedCount: number;
  summonsDiagnosticCount: number;
  triggeredDiagnosticCount: number;
  attributes: GraphResult['attributes'];
}

/** Aggregate evaluated damage points, status flags, and provenance metadata into a GraphResult. */
export function buildGraphResult(params: BuildGraphResultOptions): GraphResult {
  const {
    state,
    instances,
    contentViews,
    reads,
    stateReads,
    points,
    actionStateRuns,
    combatChanges,
    unrecordedCount,
    summonsDiagnosticCount,
    triggeredDiagnosticCount,
    attributes,
  } = params;
  const { project, options, runtime, diagnostics, definitions, timeline, exhausted, report } = state;

  const orderedPoints = timeline
    .filter(r => r.kind === 'damage')
    .map(record => points.get(record.id) ?? {
      id: record.id,
      value: null,
      formula: { definition: record.definition, root: definitions.get(record.definition)?.damage ?? null, effects: [] },
      sources: [],
    });

  const invalid = diagnostics.some((d: Diagnostic) => !['unknown', 'unsupported', 'stale-revision', 'budget'].includes(d.code));
  const sum = (selected: DamagePoint[], missing = false) => {
    if (invalid || exhausted) return { value: null };
    const known = selected.filter(point => point.value !== null);
    const subtotal = known.reduce((total, point) => total + point.value!, 0);
    if (!Number.isFinite(subtotal)) { report('arithmetic', 'objective', '统计结果不是有限值。'); return { value: null }; }
    return known.length === selected.length && !missing ? { value: subtotal } : { value: null, subtotal };
  };
  const objective = sum(
    orderedPoints.filter(p => !project.objective.damageIds || project.objective.damageIds.includes(p.id)),
    !project.objective.damageIds && unrecordedCount > 0,
  );
  const total = sum(orderedPoints, unrecordedCount > 0);
  const partial = invalid || diagnostics.some(d => d.code === 'arithmetic')
    ? 'invalid'
    : exhausted
      || summonsDiagnosticCount > 0
      || triggeredDiagnosticCount > 0
      || diagnostics.some(d => d.code === 'stale-revision' || d.code === 'unsupported')
      || orderedPoints.some(p => p.value === null || p.real?.status === 'partial')
      || unrecordedCount > 0
      || combatChanges.some(change => change.status === 'unknown' || change.missing?.length)
      || (options.attributeQuery && Object.values(attributes ?? {}).some(value => value === null))
      ? 'partial'
      : 'complete';

  return {
    status: partial,
    points: orderedPoints,
    objectiveValue: objective.value,
    totalValue: total.value,
    ...(objective.subtotal !== undefined ? { objectiveKnownSubtotal: objective.subtotal } : {}),
    ...(total.subtotal !== undefined ? { knownSubtotal: total.subtotal } : {}),
    diagnostics,
    plan: project,
    effectInstances: [...instances.map(i => i.view), ...contentViews],
    reads,
    stateReads: [...stateReads.values()],
    ...(runtime ? { feasibility: runtime.feasibility } : {}),
    ...(actionStateRuns ? { actionStateRuns } : {}),
    ...(combatChanges.length ? { combatChanges } : {}),
    ...(options.attributeQuery ? { attributes } : {}),
  };
}
