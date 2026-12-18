import {
  combatContextSchema,
  definitionKey,
  projectSchema,
  type CalculationTraceNode,
  type CombatContext,
  type EvaluatedValue,
  type Project,
} from '@leyline/schema';
import { compiledData, type CompiledData } from '../../calculation/core/compile';
import {
  evaluateProjectStates,
  prepareProjectRuntime,
  runtimeEffectViews,
  updateHitOccurrences,
  type ProjectRuntime,
} from '../../calculation/project/project';
import { type PreparedBoundEvaluation } from '../../calculation/runtime/context';
import { validateContextDefinitions } from '../../calculation/runtime/context-validation';
import {
  applyForcedCritMode,
  buildHitEvaluator,
  checkHitOutcome,
  type AnalysisCritMode,
  type RecordEntry,
} from '../shared/hit-evaluator';

export const DELTA_EPSILON = 1e-6;

export type { AnalysisCritMode, RecordEntry };

export interface PrepareHitsOptions {
  /** Override crit mode across all prepared hits (e.g. 'expected' for dynamic timeline analysis). */
  forceCritMode?: AnalysisCritMode;
}

export interface PreparedHitsContext {
  expanded: Project;
  records: readonly RecordEntry[];
  runtime: ProjectRuntime;
  data: CompiledData;
  availableInstanceIds: Set<string>;
  setEffectRevisions: (revisions: CombatContext['effectRevisions']) => void;
  evaluateEach: () => (number | null)[];
  evaluate: () => number | null;
}

export interface PreparedHitContext extends PreparedHitsContext {
  record: RecordEntry;
}

function normalizeRecordIds(recordIdOrIds: string | readonly string[]): string[] {
  if (typeof recordIdOrIds === 'string') return [recordIdOrIds];
  return [...new Set(recordIdOrIds)];
}

export function prepareExpandedHits(
  project: Project,
  recordIdOrIds: string | readonly string[],
  options?: PrepareHitsOptions,
): PreparedHitsContext | null {
  const parsed = projectSchema.safeParse(project);
  if (!parsed.success) return null;

  const expanded = parsed.data;
  const ids = normalizeRecordIds(recordIdOrIds);
  if (!ids.length) return null;

  const recordById = new Map(expanded.timeline.map(entry => [entry.id, entry]));
  const rawRecords: RecordEntry[] = [];
  for (const id of ids) {
    const record = recordById.get(id);
    if (!record || record.kind !== 'damage' || (!record.damage && !record.sceneHit && !record.reactionEvent)) {
      return null;
    }
    rawRecords.push(record);
  }

  const prepared = prepareProjectRuntime(expanded);
  if (!prepared.ok) return null;
  const { runtime } = prepared;

  if (expanded.actionStates?.length) {
    evaluateProjectStates(runtime, expanded.actionStates);
    updateHitOccurrences(runtime, expanded.timeline);
  }

  const data = compiledData(runtime.team.program);
  if (!data) return null;

  const availableInstanceIds = new Set(runtimeEffectViews(runtime, () => true).map(view => view.id));
  if (expanded.effectRevisions?.length) {
    const filtered = expanded.effectRevisions
      .filter(item => availableInstanceIds.has(item.instanceId))
      .map(({ instanceId, disabled, value }) => ({
        instanceId,
        disabled,
        ...(value ? { value: { kind: 'quantity' as const, ...value } } : {}),
      }));
    runtime.context.effectRevisions = filtered.length ? filtered : undefined;
  } else {
    runtime.context.effectRevisions = undefined;
  }

  let validation: ReturnType<typeof validateContextDefinitions> | null = null;
  const needsContextValidation = rawRecords.some(record => !record.sceneHit && checkHitOutcome(record) === 'proceed');
  if (needsContextValidation) {
    const parsedContext = combatContextSchema.safeParse(runtime.context);
    if (parsedContext.success) {
      runtime.context = parsedContext.data;
      validation = validateContextDefinitions(data, runtime.context);
    }
  }

  const records = rawRecords.map(record => applyForcedCritMode(record, options?.forceCritMode));
  const boundEvaluators: PreparedBoundEvaluation[] = [];
  const evaluators = records.map(record =>
    buildHitEvaluator(runtime, data, record, validation, { boundEvaluators }) ?? (() => null),
  );

  const setEffectRevisions = (revisions: CombatContext['effectRevisions']) => {
    runtime.context.effectRevisions = revisions;
    for (let i = 0; i < boundEvaluators.length; i++) {
      boundEvaluators[i].setEffectRevisions(revisions);
    }
  };

  const evaluateEach = (): (number | null)[] => {
    const values: (number | null)[] = new Array(evaluators.length);
    for (let i = 0; i < evaluators.length; i++) {
      values[i] = evaluators[i]();
    }
    return values;
  };

  const evaluate = (): number | null => {
    let total = 0;
    for (let i = 0; i < evaluators.length; i++) {
      const value = evaluators[i]();
      if (value === null || !Number.isFinite(value)) return null;
      total += value;
    }
    return Number.isFinite(total) ? total : null;
  };

  return {
    expanded,
    records,
    runtime,
    data,
    availableInstanceIds,
    setEffectRevisions,
    evaluateEach,
    evaluate,
  };
}

export function prepareExpandedHit(
  project: Project,
  recordId: string,
  options?: PrepareHitsOptions,
): PreparedHitContext | null {
  const prepared = prepareExpandedHits(project, [recordId], options);
  if (!prepared) return null;
  return {
    ...prepared,
    record: prepared.records[0],
  };
}

export function evaluatedNumeric(value: EvaluatedValue | undefined): number | null {
  if (!value || value.state !== 'known' || value.value.kind !== 'quantity') {
    return null;
  }
  return Number.isFinite(value.value.value) ? value.value.value : null;
}

export function traceNodeNumeric(node: CalculationTraceNode | undefined): number | null {
  if (!node || node.state !== 'known' || node.value?.kind !== 'quantity') return null;
  return Number.isFinite(node.value.value) ? node.value.value : null;
}

export function collectFormulaNodes(
  rootId: string | undefined,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
): Map<string, CalculationTraceNode> {
  const map = new Map<string, CalculationTraceNode>();
  if (!rootId) return map;
  const root = traceById.get(rootId);
  if (!root) return map;
  const targetKey = definitionKey(root.definition);
  const seen = new Set<string>();
  const pending = [rootId];
  while (pending.length) {
    const id = pending.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = traceById.get(id);
    if (!node || definitionKey(node.definition) !== targetKey) continue;
    if (!map.has(node.nodeId)) map.set(node.nodeId, node);
    pending.push(...node.dependencies);
  }
  return map;
}

export function collectDependencyNodes(
  rootId: string | undefined,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
): CalculationTraceNode[] {
  if (!rootId) return [];
  const seen = new Set<string>();
  const pending = [rootId];
  const nodes: CalculationTraceNode[] = [];
  while (pending.length) {
    const id = pending.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = traceById.get(id);
    if (!node) continue;
    nodes.push(node);
    pending.push(...node.dependencies);
  }
  return nodes;
}
