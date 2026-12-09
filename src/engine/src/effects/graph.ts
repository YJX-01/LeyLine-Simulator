import { createTalentRankReader, type DamagePoint, type Diagnostic, type Project } from '@leyline/schema';
import { statUnit } from '../attributes/stat-dependencies';
import { accumulateHealingHits } from '../calculation/project/accumulated-hits';
import { expandCastExits } from '../calculation/project/combat-changes';
import { resolveTriggeredHits } from '../calculation/project/coordinated-hits';
import { prepareProjectRuntime } from '../calculation/project/project';
import { resolveSummons } from '../calculation/project/summons';
import { resolveTalentHealing } from '../calculation/project/talent-healing';
import { createGraphEvaluator } from './evaluator';
import { collectEffectInstances, reconcileRevisionsAndApplications, validateProjectStructure } from './instances';
import { buildGraphResult } from './summary';
import type { AttributeKey, GraphOptions, GraphResult, GraphState } from './types';

export type { AttributeKey, GraphResult } from './types';

/** Demand-driven graph for attributes, effects, captures and historical damage. */
export function evaluateDependencyGraph(input: Project, options: GraphOptions = {}): GraphResult {
  const summons = resolveSummons(expandCastExits(input));
  const healing = resolveTalentHealing(summons.project);
  const triggered = resolveTriggeredHits(accumulateHealingHits(healing.project));
  const project = triggered.project;
  const preparedRuntime = project.candidate.actors.some(actor => actor.build)
    || project.timeline.some(record => record.reactionEvent || record.sceneHit)
    ? prepareProjectRuntime(project)
    : undefined;
  const runtime = preparedRuntime?.ok ? preparedRuntime.runtime : undefined;
  const talentRank = runtime?.team.talentRank ?? createTalentRankReader(project.candidate.actors);
  const diagnostics: Diagnostic[] = [...summons.diagnostics, ...triggered.diagnostics];
  const timeline = [...project.timeline].sort((a, b) => a.timeMs - b.timeMs || a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const state: GraphState = {
    project,
    options,
    preparedRuntime,
    runtime,
    talentRank,
    diagnostics,
    definitions: new Map(project.definitions.map(d => [d.id, d])),
    actors: new Map(project.candidate.actors.map(a => [a.id, a])),
    timeline,
    records: new Map(timeline.map(r => [r.id, r])),
    positions: new Map(timeline.map((r, index) => [r.id, index])),
    revisions: new Map((project.effectRevisions ?? []).map(r => [r.instanceId, r])),
    visits: 0,
    exhausted: false,
    active: new Set<string>(),
    report(code, path, message) {
      if (!diagnostics.some(d => d.code === code && d.path === path && d.message === message)) {
        diagnostics.push({ code, path, message });
      }
    },
    missing(id, path) {
      state.report('missing-reference', path, `引用来源缺失：${id}`);
    },
    touch(path) {
      if (++state.visits > 100000 || state.active.size >= 128) {
        state.exhausted = true;
        state.report('budget', 'evaluation', '依赖求值超过预算（100000 次访问 / 128 层）。');
        return false;
      }
      return true;
    },
    withCycleGuard(key, path, run) {
      if (!state.touch(path)) return null;
      if (state.active.has(key)) {
        state.report('cycle', path, '依赖包含循环引用。');
        return null;
      }
      state.active.add(key);
      try {
        return run();
      } finally {
        state.active.delete(key);
      }
    },
  };

  validateProjectStructure(state);
  const instances = collectEffectInstances(state);
  const {
    actionStateRuns,
    combatChanges,
    unrecordedCount,
    contentViews,
    applications,
    staleApplications,
  } = reconcileRevisionsAndApplications(state, instances, healing.changes);

  const evaluator = createGraphEvaluator(state, {
    instances,
    contentViews,
    applications,
    staleApplications,
  });

  const attributes: GraphResult['attributes'] = {};
  if (options.attributeQuery) {
    const { actor, record, stats } = options.attributeQuery;
    const point: DamagePoint = { id: record.id, value: null, formula: { definition: record.definition ?? '', root: null, effects: [] }, sources: [] };
    for (const stat of stats) {
      attributes[stat] = evaluator.evaluateAttribute(
        actor,
        stat,
        stat === 'damageBonus' ? 'scalar' : statUnit(stat),
        { actor, record, phase: 'before', point },
      )?.value ?? null;
    }
  } else {
    for (const record of timeline) if (record.kind === 'damage') evaluator.evaluateDamage(record);
  }

  return buildGraphResult({
    state,
    instances,
    contentViews,
    reads: evaluator.reads,
    stateReads: evaluator.stateReads,
    points: evaluator.points,
    actionStateRuns,
    combatChanges,
    unrecordedCount,
    summonsDiagnosticCount: summons.diagnostics.length,
    triggeredDiagnosticCount: triggered.diagnostics.length,
    attributes,
  });
}
