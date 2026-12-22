import {
  DEFAULT_COMBAT_BASELINE,
  damageCalculatorSchema,
  definitionKey,
  enemySchema,
  findBuildHit,
  matchingSceneHits,
  projectSchema,
  type AxisRequest,
  type Build,
  type DamageCalculatorDocument,
  type DamageRequest,
  type Enemy,
  type Project,
  type SceneHitRequest,
} from '@leyline/schema';
import { prepareStructuredBuilds } from '@leyline/engine';
import { clonePlain } from '../../shared/clone';
import { readWorkbenchDocument } from '../../shared/content-document';
import { addActorFromBuild, createEmptyProject, nextRecordId, pruneObsoleteProjectFacts } from '../../workbench/project-mutations';
import { withoutAutoExpand } from '../hits/conditions';

export {
  addCalculatorCapture,
  calculatorCritProject,
  evaluateCalculatorSingleHit,
  prepareCalculatorEvaluationProject,
  reconcileCalculatorHitState,
} from './evaluation-project';

export type PrepareCalculatorDocumentOptions = {
  document: DamageCalculatorDocument;
  damage: DamageRequest;
  enemy: Enemy;
  hitTimeSec: number;
};

/** Create an empty single-hit damage request used when initializing or clearing the calculator. */
export function emptyDamageRequest(): DamageRequest {
  return {
    hit: { definition: { group: 'characters', namespace: 'builtin', id: '' }, hitId: '' },
    crit: 'critical',
    reaction: 'none',
  };
}

/** Synchronize editable calculator draft state onto the target record without re-parsing the full document schema. */
export function syncCalculatorDocumentDraft(options: PrepareCalculatorDocumentOptions): DamageCalculatorDocument {
  const { document: current, hitTimeSec } = options;
  if (current.baseline) return current;

  const damage = clonePlain(options.damage);
  const enemy = enemySchema.parse(clonePlain(options.enemy));
  const timeline = [...current.project.timeline];
  const next: DamageCalculatorDocument = { ...current, project: { ...current.project, enemy, timeline } };
  const timeMs = Math.round(hitTimeSec * 1000);
  if (!Number.isFinite(hitTimeSec) || timeMs < 0 || timeMs > 3600000) {
    throw new Error('请填写0至3600秒内的命中时刻。');
  }

  const existingIndex = timeline.findIndex(record => record.id === next.recordId);
  const existingRecord = existingIndex >= 0 ? timeline[existingIndex] : undefined;
  const hitOwner = current.project.candidate.actors.find(entry => entry.id === (existingRecord?.actor ?? current.actorId));

  if (damage.hit.hitId) {
    damage.crit ??= 'critical';
    damage.reaction ??= 'none';
    if (existingIndex >= 0) {
      const { reactionEvent: _re, sceneHit: _sh, ...baseRecord } = timeline[existingIndex];
      timeline[existingIndex] = { ...baseRecord, timeMs, damage };
    } else {
      next.recordId = nextRecordId(next.project);
      timeline.push({
        id: next.recordId,
        actor: next.actorId,
        kind: 'damage',
        timeMs,
        order: Math.max(-1, ...timeline.map(record => record.order)) + 1,
        damage,
      });
    }
    const snapshot = findBuildHit(hitOwner?.build, damage.hit)?.hit.snapshot;
    if (damage.capture?.recordId) {
      const allowedCapture = (record: Project['timeline'][number]) => Boolean(snapshot)
        && record.actor === hitOwner?.id
        && (snapshot?.sourceKind === 'capture-only' ? record.kind === 'capture'
          : snapshot?.sourceKind === 'action-or-capture' ? record.kind === 'capture' || record.kind === 'action' : true)
        && (record.kind === 'damage' ? findBuildHit(hitOwner?.build, record.damage?.hit)?.talent?.id : record.skillId) === snapshot?.sourceSkillId;
      const currentCapture = timeline.find(record => record.id === damage.capture?.recordId);
      if (!currentCapture || !allowedCapture(currentCapture)) delete damage.capture;
      else damage.capture.phase ??= 'before';
    }
  } else if (existingRecord?.reactionEvent) {
    const standalone = existingRecord.reactionEvent;
    const editableStandaloneCrit = standalone.contributors.length === 1 && !standalone.jointCrit;
    timeline[existingIndex] = {
      ...existingRecord,
      timeMs,
      reactionEvent: {
        ...standalone,
        facts: damage.facts,
        effectApplications: damage.effectApplications,
        contributors: editableStandaloneCrit
          ? standalone.contributors.map(owner => ({ ...owner, crit: damage.crit }))
          : standalone.contributors,
      },
    };
  }
  return next;
}

/** Synchronize editable calculator state and run full schema validation (used at save/export/compare boundaries). */
export function prepareCalculatorDocument(options: PrepareCalculatorDocumentOptions): DamageCalculatorDocument {
  return damageCalculatorSchema.parse(syncCalculatorDocumentDraft(options));
}

export function createDamageCalculation(build: Build, damage: DamageRequest, enemy: Enemy): DamageCalculatorDocument {
  const project = createEmptyProject();
  project.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
  project.buffs = [];
  project.enemy = enemy;
  const actorId = addActorFromBuild(project, build);
  damage = {
    ...damage,
    ...(damage.facts ? { facts: damage.facts.map(row => row.subject.kind === 'actor' && row.subject.id === 'owner' ? { ...row, subject: { kind: 'actor', id: actorId } } : row) } : {}),
  };
  const recordId = nextRecordId(project);
  project.timeline.push({ id: recordId, actor: actorId, timeMs: 0, order: 0, kind: 'damage', damage });
  return damageCalculatorSchema.parse({ kind: 'damage-calculator', project, actorId, recordId });
}

export function calculatorSceneHits(project: Project | undefined) {
  return [...new Map((project?.sceneEffects ?? []).filter(({ definition }) => definition.hits?.length).map(({ definition }) => [definitionKey(definition), definition])).values()];
}

export function addCalculatorSceneHit(project: Project, actorId: string, scene: SceneHitRequest['scene'], timeMs: number, replaceId?: string) {
  const previous = project.timeline.find(record => record.id === replaceId);
  if (replaceId && (!previous || previous.kind !== 'damage' || previous.actor !== actorId)) throw new Error('场景冲击的计算记录已失效。');
  if (!matchingSceneHits(project.sceneEffects, scene).length) throw new Error('请先选择对应难度的场景效果。');
  const id = previous?.id ?? nextRecordId(project);
  const record: Project['timeline'][number] = {
    id, actor: actorId, timeMs, order: previous?.order ?? Math.max(-1, ...project.timeline.map(entry => entry.order)) + 1,
    kind: 'damage', sceneHit: { scene, elementLevelCo: 1, triggered: true, targetHit: true },
  };
  project.timeline = previous ? project.timeline.map(entry => entry.id === id ? record : entry) : [...project.timeline, record];
  if (!previous && project.objective.damageIds) project.objective.damageIds.push(id);
  return id;
}

export function calculatorRequest(input: DamageCalculatorDocument, taskId: number): AxisRequest {
  const document = damageCalculatorSchema.parse(input);
  for (const project of [document.project, ...(document.baseline ? [document.baseline] : [])]) {
    const prepared = prepareStructuredBuilds(project.candidate.actors.map(({ id, build, element }) => ({ id, build, element })), project.reactionRules, project.sceneEffects);
    if (!prepared.ok) throw new Error(prepared.diagnostics.map(diagnostic => diagnostic.message).join('；'));
  }
  return calculatorWorkerRequest(document, taskId);
}

export function calculatorWorkerRequest(document: DamageCalculatorDocument, taskId: number): AxisRequest {
  if (!document.baseline) return { taskId, session: 1, revision: taskId, project: withoutAutoExpand(document.project) };
  const baseline = withoutAutoExpand(document.baseline);
  for (const key of ['timeline', 'buffs', 'conditions', 'enemy', 'stateOverrides', 'sceneEffects', 'reactionRules', 'actionStates', 'objective', 'effectRevisions'] as const) {
    if (JSON.stringify(baseline[key]) !== JSON.stringify(document.project[key])) throw new Error('同轴比较须保留基准的记录、条件与定义，请先结束对照。');
  }
  if (baseline.candidate.actors.length !== document.project.candidate.actors.length) throw new Error('比较队员已变化。');
  const replacements = document.project.candidate.actors.flatMap(actor => {
    const before = baseline.candidate.actors.find(entry => entry.id === actor.id);
    if (before && !before.build && !actor.build && before.element === actor.element) return [];
    if (!before?.build || !actor.build || actor.build.character.id !== before.build.character.id) throw new Error('比较须使用同一角色的完整配装。');
    return [{ actorId: actor.id, build: actor.build }];
  });
  return { taskId, session: 1, revision: taskId, project: baseline, candidates: [{ id: 'calculator-candidate', name: '当前候选', replacements }] };
}

export function parseDamageCalculator(content: string): DamageCalculatorDocument {
  if (new TextEncoder().encode(content).byteLength > 8 * 1024 * 1024) throw new Error('计算文件超过8 MiB。');
  return readWorkbenchDocument('damage-calculator', JSON.parse(content), data => {
    if (data && typeof data === 'object' && 'project' in data) {
      const doc = data as Partial<DamageCalculatorDocument>;
      if (doc.project?.candidate?.actors && Array.isArray(doc.project.timeline)) pruneObsoleteProjectFacts(doc.project);
      if (doc.baseline?.candidate?.actors && Array.isArray(doc.baseline.timeline)) pruneObsoleteProjectFacts(doc.baseline);
    }
    const document = damageCalculatorSchema.parse(data);
    calculatorRequest(document, 0);
    return document;
  }, content);
}

export function copyProjectForCalculator(input: Project): DamageCalculatorDocument {
  const project = projectSchema.parse(withoutAutoExpand(input));
  const record = project.timeline.find(entry => entry.kind === 'damage' && (entry.damage || entry.reactionEvent || entry.sceneHit));
  const actorId = record?.actor ?? project.candidate.actors.find(actor => actor.build)?.id;
  if (!actorId) throw new Error('当前轴没有完整配装，请先准备队伍。');
  return damageCalculatorSchema.parse({ kind: 'damage-calculator', project, actorId, ...(record ? { recordId: record.id } : {}) });
}
