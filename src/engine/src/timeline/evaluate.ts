import {
  definitionKey,
  findBuildHit,
  findCharacterHit,
  hitEventFactIssues,
  loadoutCandidatesSchema,
  projectSchema,
  subjectFacts,
  type AttributeRead,
  type Build,
  type CombatStateRead,
  type DamagePoint,
  type Diagnostic,
  type EffectInstance,
  type EvaluationResult,
  type LoadoutCandidate,
  type LoadoutComparison,
  type Project,
} from '@leyline/schema';
import {
  evaluateProjectStates,
  prepareProjectRuntime,
} from '../calculation/project/project';
import {
  evaluateRuntimeHit,
  runtimeEffectViews,
  updateHitOccurrences,
} from '../calculation/project/project-eval';
import {
  checkHitOutcome,
  compareTimelineRecords,
  createCombatStateReader,
} from '../calculation/project/project-primitives';
import { spawnBuffsForRecords } from './buff-spawner';
import { summarizeTimelineSchedule, type SummarizeScheduleOptions } from './schedule-summary';

type RecordEntry = Project['timeline'][number];

const EVALUATION_VISIT_BUDGET = 100000;

/**
 * Native structured timeline evaluator that evaluates structured hits,
 * reactions, scene hits, and explicit Buff intervals directly via ProjectRuntime.
 */
export function evaluateNativeTimeline(input: Project): EvaluationResult {
  const project = input;

  const preparedRuntime = project.candidate.actors.some(actor => actor.build)
    || project.timeline.some(record => record.reactionEvent || record.sceneHit)
    ? prepareProjectRuntime(project)
    : undefined;
  const runtime = preparedRuntime?.ok ? preparedRuntime.runtime : undefined;

  const diagnostics: Diagnostic[] = [];
  const timeline = [...project.timeline].sort(compareTimelineRecords);
  const actors = new Map(project.candidate.actors.map(actor => [actor.id, actor]));
  const records = new Map(timeline.map(record => [record.id, record]));
  const revisions = new Map((project.effectRevisions ?? []).map(revision => [revision.instanceId, revision]));

  let visits = 0;
  let exhausted = false;

  const report = (code: Diagnostic['code'], path: string, message: string) => {
    if (!diagnostics.some(d => d.code === code && d.path === path && d.message === message)) {
      diagnostics.push({ code, path, message });
    }
  };
  const missing = (id: string, path: string) => {
    report('missing-reference', path, `引用来源缺失：${id}`);
  };
  const touch = (): boolean => {
    if (++visits > EVALUATION_VISIT_BUDGET) {
      exhausted = true;
      report('budget', 'evaluation', '依赖求值超过预算（100000 次访问 / 128 层）。');
      return false;
    }
    return true;
  };
  const unique = (ids: string[], path: string) => {
    if (new Set(ids).size !== ids.length) report('duplicate-id', path, '标识重复。');
  };

  unique(project.candidate.actors.map(actor => actor.id), 'candidate.actors');
  unique(timeline.map(record => record.id), 'timeline');
  unique((project.effectRevisions ?? []).map(revision => revision.instanceId), 'effectRevisions');

  for (const record of timeline) {
    if (!actors.has(record.actor)) missing(record.actor, `timeline.${record.id}.actor`);
  }
  for (const id of project.objective.damageIds ?? []) {
    if (records.get(id)?.kind !== 'damage') missing(id, 'objective.damageIds');
  }

  if (runtime) runtime.projectApplications = new Set();
  const actionStateRuns = runtime && project.actionStates?.length
    ? evaluateProjectStates(runtime, project.actionStates)
    : undefined;
  if (runtime && actionStateRuns) updateHitOccurrences(runtime, project.timeline);

  const contentViews = runtime ? runtimeEffectViews(runtime, () => touch()) : [];
  const contentIds = new Set(contentViews.map(view => view.id));
  const contentViewsById = new Map<string, EffectInstance>();
  for (const view of contentViews) {
    if (!contentViewsById.has(view.id)) contentViewsById.set(view.id, view);
  }

  if (runtime?.context.effectRevisions) {
    runtime.context.effectRevisions = runtime.context.effectRevisions.filter(item => contentIds.has(item.instanceId));
  }
  for (const view of contentViews) {
    const revision = revisions.get(view.id);
    view.disabled = Boolean(view.disabled || revision?.disabled);
    if (revision?.value && view.modifiers?.some(modifier => modifier.unit !== revision.value!.unit)) {
      report('unit', `effectRevisions.${view.id}`, '效果修订单位与原效果不匹配。');
    }
  }
  for (const revision of project.effectRevisions ?? []) {
    if (!contentIds.has(revision.instanceId)) {
      report('stale-revision', `effectRevisions.${revision.instanceId}`, '来源已删除、换装或版本变化，此修订待核对，未附着到其他实例。');
    }
  }

  const staleApplications = new Set<string>();
  applicationRecords: for (const record of timeline) {
    for (const application of record.damage?.effectApplications ?? []) {
      const path = `timeline.${record.id}.damage.effectApplications`;
      if (!touch()) break applicationRecords;
      if (contentIds.has(application.instanceId)) continue;
      staleApplications.add(record.id);
      report('stale-revision', path, '命中适用事实的来源已删除、换装或版本变化，保留待核对，未附着到其他实例。');
    }
  }

  const reads: AttributeRead[] = [];
  const readState = createCombatStateReader(project);
  const stateReads = new Map<string, CombatStateRead>();
  const orderedPoints: DamagePoint[] = [];

  const collectCombatState = (actorId: string, record: RecordEntry) => {
    const read = readState(actorId, record);
    for (const entry of read.reads) {
      stateReads.set(JSON.stringify([actorId, record.id, entry.field]), entry);
    }
  };

  for (const record of timeline) {
    if (record.kind !== 'damage') continue;
    const path = `timeline.${record.id}`;
    const formulaDefinition = record.definition ?? `${record.actor}-real-damage`;
    const actor = actors.get(record.actor);
    const point: DamagePoint = {
      id: record.id,
      value: null,
      formula: {
        definition: formulaDefinition,
        root: 'real-damage',
        effects: [],
      },
      sources: [],
    };
    orderedPoints.push(point);

    if (actor?.build) {
      point.sources.push({
        path: `timeline.${record.id}.native.${actor.build.character.id}`,
        definition: formulaDefinition,
        version: actor.build.dataVersion,
        source: {
          kind: actor.build.character.origin === 'builtin' ? 'preset' : 'user',
          reference: actor.build.dataVersion,
          verified: actor.build.character.origin === 'builtin',
        },
      });
    }

    if (!touch()) continue;

    if (!staleApplications.has(record.id)) {
      if (!runtime) {
        const issues = preparedRuntime && !preparedRuntime.ok
          ? preparedRuntime.issues
          : [{ code: 'unknown' as const, message: '角色配装尚未明确。' }];
        for (const issue of issues) report(issue.code, path, issue.message);
      } else {
        collectCombatState(record.actor, record);
        const real = evaluateRuntimeHit(runtime, record.actor, record, {});
        point.real = real;
        for (const issue of real.issues) report(issue.code, path, issue.message);

        const projected = real.structured?.trace.filter(
          node => node.context && ['attribute', 'effect', 'capture'].includes(node.kind),
        ) ?? [];
        const projectedIds = new Set(projected.map(node => node.id));
        for (const node of projected) {
          const location = node.context;
          if (!location || !['attribute', 'effect'].includes(node.kind)) continue;
          const sourceRecord = records.get(location.eventId);
          if (!sourceRecord) continue;
          reads.push({
            id: `structured:${record.id}:${node.id}`,
            actor: location.actorId ?? record.actor,
            key: node.nodeId.replace(/^attribute\./, ''),
            unit: node.value?.kind === 'quantity' ? node.value.unit : 'scalar',
            timeMs: sourceRecord.timeMs,
            phase: location.phase,
            recordId: sourceRecord.id,
            value: node.state === 'known' && node.value?.kind === 'quantity' ? node.value.value : null,
            dependencies: node.dependencies
              .filter(dependency => projectedIds.has(dependency))
              .map(dependency => `structured:${record.id}:${dependency}`),
            ...(location.effectInstanceId ? { instanceId: location.effectInstanceId } : {}),
          });
          if (location.effectInstanceId) {
            const view = contentViewsById.get(location.effectInstanceId);
            if (view && !point.formula.effects.some(effect => effect.effect === view.effect && effect.action === view.action)) {
              point.formula.effects.push({ definition: view.definition, effect: view.effect, action: view.action });
            }
          }
        }

        if (real.value !== null) {
          if (Number.isFinite(real.value)) point.value = real.value;
          else report('arithmetic', path, '伤害不是有限值。');
        }
      }
    }

    const outcome = checkHitOutcome(record);
    if (outcome === 'zero') {
      point.value = 0;
      if (point.real) {
        point.real = {
          ...point.real,
          value: 0,
          diagnostics: [...point.real.diagnostics, '已记录未命中或没有目标受到伤害；上方公式保留理论单次命中值。'],
        };
      }
    } else if (outcome === 'unknown') {
      point.value = null;
      report('unknown', path, '本次命中或受伤目标数尚未确认，无法统计实际伤害。');
    }

    if (point.value === null && point.real?.status === 'complete') {
      point.real = {
        ...point.real,
        status: 'partial',
        value: null,
        diagnostics: [...point.real.diagnostics, '属性依赖未能完整求值。'],
      };
    }
  }

  const invalid = diagnostics.some(d => !['unknown', 'unsupported', 'stale-revision', 'budget'].includes(d.code));
  const sum = (selected: DamagePoint[], hasMissing = false) => {
    if (invalid || exhausted) return { value: null };
    const known = selected.filter(point => point.value !== null);
    const subtotal = known.reduce((acc, point) => acc + point.value!, 0);
    if (!Number.isFinite(subtotal)) {
      report('arithmetic', 'objective', '统计结果不是有限值。');
      return { value: null };
    }
    return known.length === selected.length && !hasMissing ? { value: subtotal } : { value: null, subtotal };
  };

  const objective = sum(
    orderedPoints.filter(p => !project.objective.damageIds || project.objective.damageIds.includes(p.id)),
  );
  const total = sum(orderedPoints);

  const status: EvaluationResult['status'] = invalid || diagnostics.some(d => d.code === 'arithmetic')
    ? 'invalid'
    : exhausted
      || diagnostics.some(d => d.code === 'stale-revision' || d.code === 'unsupported')
      || orderedPoints.some(p => p.value === null || p.real?.status === 'partial')
      ? 'partial'
      : 'complete';

  return {
    status,
    points: orderedPoints,
    objectiveValue: objective.value,
    totalValue: total.value,
    ...(objective.subtotal !== undefined ? { objectiveKnownSubtotal: objective.subtotal } : {}),
    ...(total.subtotal !== undefined ? { knownSubtotal: total.subtotal } : {}),
    diagnostics,
    plan: project,
    effectInstances: contentViews,
    reads,
    stateReads: [...stateReads.values()],
    ...(runtime ? { feasibility: runtime.feasibility } : {}),
    ...(actionStateRuns ? { actionStateRuns } : {}),
  };
}

interface EvaluateTimelineOptions {
  schedule?: SummarizeScheduleOptions;
}

function evaluateValidatedTimeline(project: Project, options: EvaluateTimelineOptions = {}): EvaluationResult {
  const evaluated = evaluateNativeTimeline(project);
  const hasTimelineSchedule = Array.isArray(project.buffs)
    || project.timeline.some(record => record.kind === 'action' || Boolean(record.fieldSwitch));
  if (!hasTimelineSchedule) {
    return evaluated;
  }
  const summary = summarizeTimelineSchedule(project, options.schedule);
  return {
    ...evaluated,
    schedule: summary,
  };
}

function assertCandidateBuildCompatibility(next: Project, replacedActorIds: ReadonlySet<string>): void {
  const actors = new Map(next.candidate.actors.map(actor => [actor.id, actor]));
  const records = new Map(next.timeline.map(record => [record.id, record]));
  const partyBuilds = next.candidate.actors.flatMap(actor => actor.build ? [actor.build] : []);
  for (const state of next.actionStates ?? []) {
    if (!replacedActorIds.has(state.actorId)) continue;
    const build = actors.get(state.actorId)?.build;
    if (!build || definitionKey(build.character) !== definitionKey(state.actions.character)) {
      throw new Error('动作定义必须属于队员的当前角色快照。');
    }
  }
  for (const record of next.timeline) {
    const build = actors.get(record.actor)?.build;
    if (record.damage) {
      const found = findBuildHit(build, record.damage.hit);
      if (record.damage.hitOrdinal !== undefined && record.damage.hitOrdinal > (found?.hit.selection?.repetitions ?? 0)) {
        throw new Error('命中序号须在所选单击的重复次数内。');
      }
      if (found && build) {
        const eventFacts = subjectFacts(record.damage.facts, { kind: 'event' }) ?? {};
        const factIssues = hitEventFactIssues(found.entity, found.talent, eventFacts, build.constellation, partyBuilds);
        if (factIssues.length) throw new Error(factIssues[0]);
      }
      if (record.kind !== 'damage' || !found) {
        throw new Error('伤害必须引用当前角色快照中的技能和命中，所选输出须存在。');
      }
    }
    if (record.skillId !== undefined && replacedActorIds.has(record.actor)
      && (record.kind === 'damage' || !build?.character.talents.some(talent => talent.id === record.skillId))) {
      throw new Error('记录的技能引用必须属于当前队员快照。');
    }
    const capture = record.damage?.capture;
    if (!capture || !replacedActorIds.has(record.actor)) continue;
    const hit = findCharacterHit(build?.character, record.damage?.hit)?.hit;
    if (!hit?.snapshot) {
      throw new Error('此命中未声明属性捕获规则，不能附加捕获引用。');
    }
    if (capture.recordId === null) continue;
    const source = records.get(capture.recordId);
    if (hit.snapshot.sourceKind === 'capture-only' && source?.kind !== 'capture') {
      throw new Error('此命中的实际快照时刻必须使用单独记录的属性捕获点。');
    }
    if (hit.snapshot.sourceKind === 'action-or-capture' && source?.kind !== 'capture' && source?.kind !== 'action') {
      throw new Error('此命中的捕获来源须是对应技能施放或单独记录的属性捕获点。');
    }
    const skillId = source?.kind === 'damage'
      ? findCharacterHit(actors.get(source.actor)?.build?.character, source.damage?.hit)?.talent.id
      : source?.skillId;
    if (!source || source.actor !== record.actor || skillId !== hit.snapshot.sourceSkillId) {
      throw new Error('捕获来源必须是同一队员快照中指定技能的明确记录。');
    }
    if (source.timeMs > record.timeMs || (source.timeMs === record.timeMs && (source.order > record.order
      || (source.order === record.order && (source.id !== record.id || capture.phase === 'after'))))) {
      throw new Error('捕获来源须在命中之前；同刻依赖必须提供明确顺序。');
    }
  }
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
  return evaluateValidatedTimeline(parsed.data, options);
}

/** Rebuild every candidate's entire dependency graph, preserving the original records and account. */
export function compareTimelineLoadouts(input: Project, candidates: LoadoutCandidate[]): LoadoutComparison {
  const project = projectSchema.parse(input);
  const entries = loadoutCandidatesSchema.parse(candidates);
  const baseline = evaluateValidatedTimeline(project);
  const originalSources = new Set((baseline.effectInstances ?? []).map(instance => instance.id));
  const difference = (before: number | null, after: number | null) => ({ delta: before === null || after === null ? null : after - before });
  return { baseline, candidates: entries.map(candidate => {
    const next: Project = {
      ...project,
      candidate: {
        ...project.candidate,
        actors: project.candidate.actors.map(actor => ({ ...actor })),
      },
      ...(project.buffs !== undefined ? { buffs: [...project.buffs] } : {}),
    };
    const replacedActorIds = new Set<string>();
    const builds: LoadoutComparison['candidates'][number]['sources']['builds'] = [];
    for (const replacement of candidate.replacements) {
      const actor = next.candidate.actors.find(actor => actor.id === replacement.actorId);
      if (!actor?.build || actor.build.character.id !== replacement.build.character.id) throw new Error('候选须替换轴内同一角色的完整配装快照。');
      const before = actor.build;
      const fields = (Object.keys(replacement.build) as (keyof Build)[]).filter(key => JSON.stringify(before[key]) !== JSON.stringify(replacement.build[key]));
      if (fields.length) builds.push({ actorId: actor.id, fields });
      actor.build = replacement.build;
      delete actor.accountSnapshot;
      replacedActorIds.add(actor.id);
    }
    if (next.buffs !== undefined && candidate.replacements.length) {
      const recordIds = next.timeline.map(record => record.id);
      if (recordIds.length) {
        const scratch: Project = { ...next, buffs: [...next.buffs] };
        const spawned = spawnBuffsForRecords(scratch, recordIds)
          .filter(interval => replacedActorIds.has(interval.actorId));
        next.buffs.push(...spawned);
      }
    }
    if (replacedActorIds.size) assertCandidateBuildCompatibility(next, replacedActorIds);
    // Revisions/applications keep their identities. Changed sources remain stale, never silently rebound.
    const result = evaluateValidatedTimeline(next);
    const sources = new Set((result.effectInstances ?? []).map(instance => instance.id));
    const points = new Map(result.points.map(point => [point.id, point]));
    return { id: candidate.id, ...(candidate.name ? { name: candidate.name } : {}), result,
      ...difference(baseline.objectiveValue, result.objectiveValue),
      points: baseline.points.map(before => {
        const after = points.get(before.id);
        return { id: before.id, before: before.value, after: after?.value ?? null, ...difference(before.value, after?.value ?? null) };
      }),
      sources: { added: [...sources].filter(id => !originalSources.has(id)), removed: [...originalSources].filter(id => !sources.has(id)), builds } };
  }) };
}
