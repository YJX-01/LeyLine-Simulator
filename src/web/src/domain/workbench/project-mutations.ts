import {
  DEFAULT_COMBAT_BASELINE,
  DEFAULT_PROJECT_TIMING,
  buildSchema,
  calculationFactSchema,
  characterHitRef,
  combatObservationUnits,
  damageRequestSchema,
  findBuildHit,
  hitEventFactIssues,
  idSchema,
  millisecondsSchema,
  projectSchema,
  subjectFacts,
  type Build,
  type CalculationBundle,
  type CombatObservation,
  type DamageRequest,
  type HitRef,
  type Project,
  type ProjectReaction,
  type ProjectTimingSettings,
  type TransformativeFamily,
} from '@leyline/schema';
import {
  SINGLE_CONTRIBUTOR_LUNAR_ELEMENTS,
  appendAttributeCapture,
  appendSingleContributorReaction,
  clonePlain,
  evaluateTimeline,
  createDefaultEnemy,
  nextTimelineRecordId,
  pruneObsoleteProjectFacts,
  type SingleContributorReaction,
} from '@leyline/engine';
import { readWorkbenchDocument } from '../shared/content-document';

export {
  SINGLE_CONTRIBUTOR_LUNAR_ELEMENTS as singleContributorLunarElements,
  createDefaultEnemy as defaultEnemy,
  nextTimelineRecordId as nextRecordId,
};

type TimelineRecord = Project['timeline'][number];
const OBSERVED_REACTIONS = new Set(['quicken', 'freeze', 'crystallize', 'lunar-bloom', 'stellar-conduct']);
const CRYSTAL_ELEMENTS = new Set(['pyro', 'hydro', 'electro', 'cryo']);
const MAX_TIMELINE_RECORDS = 10000;

function nextOrder(project: Project): number {
  let max = -1;
  for (const entry of project.timeline) if (entry.order > max) max = entry.order;
  return max + 1;
}

function assertValidTimeMs(timeMs: number, message = '时间必须为 0 至 3600000 之间的整数毫秒。'): number {
  const parsed = millisecondsSchema.safeParse(timeMs);
  if (!parsed.success) throw new Error(message);
  return parsed.data;
}

function assertTimelineCapacity(project: Project): void {
  if (project.timeline.length >= MAX_TIMELINE_RECORDS) {
    throw new Error(`时间轴记录数量不能超过 ${MAX_TIMELINE_RECORDS} 条。`);
  }
}

function findBuildActor(project: Project, actorId: string, message: string) {
  const actor = project.candidate.actors.find(entry => entry.id === actorId);
  if (!actor?.build) throw new Error(message);
  return actor as Project['candidate']['actors'][number] & { build: Build };
}

/** New axes supply a timing template. Generic calculation documents keep unrecorded combat facts open. */
export function createEmptyProject(id: string = crypto.randomUUID(), timing?: ProjectTimingSettings): Project {
  return projectSchema.parse({
    id,
    buffs: [],
    ...(timing ? { combatBaseline: { ...DEFAULT_COMBAT_BASELINE } } : {}),
    enemy: createDefaultEnemy(100),
    timing: { ...(timing ?? DEFAULT_PROJECT_TIMING), autoExpand: timing?.autoExpand ?? false },
    candidate: { id: `${id}-candidate`, actors: [] },
    conditions: {},
    timeline: [],
    objective: {},
  });
}

export function validateProject(input: unknown): Project {
  const parsed = projectSchema.safeParse(input);
  if (!parsed.success) throw new Error(`项目格式无效：${parsed.error.issues.slice(0, 3).map(issue => `${issue.path.join('.')}: ${issue.message}`).join('；')}。当前项目保持不变。`);
  const result = evaluateTimeline(parsed.data);
  if (result.status === 'invalid') throw new Error(`项目引用或计算规则无效：${result.diagnostics.slice(0, 3).map(d => `${d.path}: ${d.message}`).join('；')}。当前项目保持不变。`);
  return parsed.data;
}

export function importProject(content: string): Project {
  let input: unknown;
  try { input = JSON.parse(content); } catch { throw new Error('文件不是有效的 JSON，当前项目保持不变。'); }
  return readWorkbenchDocument('axis', input, data => {
    if (data && typeof data === 'object' && 'candidate' in data && 'timeline' in data) {
      const candidate = data as Partial<Project>;
      if (Array.isArray(candidate.candidate?.actors) && Array.isArray(candidate.timeline)) {
        pruneObsoleteProjectFacts(candidate as Project);
      }
    }
    return validateProject(data);
  }, content);
}

export function removeProjectActor(project: Project, id: string): void {
  const seedIds = project.timeline
    .filter(record => record.actor === id || record.reactionEvent?.contributors.some(contributor => contributor.actorId === id))
    .map(record => record.id);
  const removed = collectCascadeDeletedRecordIds(project.timeline, seedIds);

  project.timeline = project.timeline.filter(record => !removed.has(record.id));
  project.candidate.actors = project.candidate.actors.filter(actor => actor.id !== id);
  if (project.stateOverrides) project.stateOverrides = project.stateOverrides.filter(entry => entry.actor !== id);
  if (project.buffs !== undefined) {
    project.buffs = project.buffs
      .filter(interval => interval.actorId !== id && (!interval.parentId || !removed.has(interval.parentId)))
      .map(interval => {
        if (interval.recipientId !== id) return interval;
        const { recipientId: _removed, ...rest } = interval;
        return rest;
      });
  }
  if (project.actionStates) project.actionStates = project.actionStates.filter(state => state.actorId !== id);
  for (const record of project.timeline) {
    if (record.reactionEvent?.triggerActorId === id) record.reactionEvent.triggerActorId = null;
    if (record.damage?.facts) record.damage.facts = record.damage.facts.filter(row => row.subject.kind !== 'actor' || row.subject.id !== id);
    if (record.captureFacts) record.captureFacts = record.captureFacts.filter(row => row.subject.kind !== 'actor' || row.subject.id !== id);
  }
  stripDeletedRecordReferences(project.timeline, removed, { pruneEmptySources: true });
  if (project.objective.damageIds) project.objective.damageIds = project.objective.damageIds.filter(record => !removed.has(record));
}

export function addActorFromBuild(project: Project, input: Build, name?: string): string {
  const build = buildSchema.parse(input);
  const id = crypto.randomUUID();
  project.candidate.actors.push({ id, name: name || build.character.identity.name, element: build.character.identity.element, inputs: {}, build });
  return id;
}

/** Reconcile a team editor draft roster into an active axis project, preserving slot order. */
export function commitTeamDraftActors(
  target: Project,
  desiredActors: readonly Project['candidate']['actors'][number][],
  desiredActionStates?: ReadonlyMap<string, NonNullable<Project['actionStates']>[number]>,
): string[] {
  const desiredIds = new Set(desiredActors.map(actor => actor.id));
  for (const existing of [...target.candidate.actors]) {
    if (!desiredIds.has(existing.id)) removeProjectActor(target, existing.id);
  }
  const stateMatches = (state: NonNullable<Project['actionStates']>[number] | undefined, build: Build | undefined): boolean =>
    Boolean(state && build && state.actions.character.namespace === build.character.namespace && state.actions.character.id === build.character.id);
  const orderedIds: string[] = [];
  for (const actor of desiredActors) {
    const existing = target.candidate.actors.find(entry => entry.id === actor.id);
    if (existing) {
      existing.name = actor.name;
      existing.build = actor.build ? clonePlain(actor.build) : undefined;
      orderedIds.push(existing.id);
      const currentState = target.actionStates?.find(entry => entry.actorId === existing.id);
      const desiredState = desiredActionStates?.get(actor.id);
      if (!stateMatches(currentState, existing.build)) {
        const remaining = (target.actionStates ?? []).filter(entry => entry.actorId !== existing.id);
        if (stateMatches(desiredState, existing.build)) {
          target.actionStates = [...remaining, { ...clonePlain(desiredState!), actorId: existing.id }];
        } else if (target.actionStates) {
          target.actionStates = remaining;
        }
      }
    } else if (actor.build) {
      const addedId = addActorFromBuild(target, clonePlain(actor.build), actor.name);
      orderedIds.push(addedId);
      const state = desiredActionStates?.get(actor.id);
      if (stateMatches(state, actor.build)) {
        target.actionStates = [...(target.actionStates ?? []).filter(entry => entry.actorId !== addedId), { ...clonePlain(state!), actorId: addedId }];
      }
    }
  }
  const byId = new Map(target.candidate.actors.map(actor => [actor.id, actor]));
  target.candidate.actors = orderedIds.flatMap(id => (byId.has(id) ? [byId.get(id)!] : []));
  return orderedIds;
}

export function addCombatObservation(
  project: Project,
  actorId: string,
  timeMs: number,
  field: CombatObservation,
  reading: number | boolean,
): string {
  findBuildActor(project, actorId, '请选择有配装的队员。');
  assertValidTimeMs(timeMs);
  assertTimelineCapacity(project);
  const unit = combatObservationUnits[field];
  if (unit === 'boolean' ? typeof reading !== 'boolean' : typeof reading !== 'number' || !Number.isFinite(reading)) {
    throw new Error('记录值与战斗事件类型不符。');
  }
  const isMs = (unit as string) === 'milliseconds';
  if (unit !== 'boolean' && (Number(reading) < 0 || (isMs && !Number.isSafeInteger(reading)))) {
    throw new Error(isMs ? '时间类战斗事件须填写非负整数毫秒。' : '数值不能为负。');
  }
  const value = unit === 'boolean'
    ? { kind: 'boolean' as const, value: Boolean(reading) }
    : { kind: 'quantity' as const, unit, value: Number(reading) };
  const fact = calculationFactSchema.parse({ value, provenance: 'explicit', sourceRefs: [] });
  const id = nextTimelineRecordId(project);
  project.timeline.push({ id, actor: actorId, timeMs, order: nextOrder(project), kind: 'state-change', facts: { [field]: fact } });
  return id;
}

export function addParticlePickup(project: Project, actorId: string, source: string, timeMs: number, effect?: string): string {
  const actor = project.candidate.actors.find(entry => entry.id === actorId);
  const sourceRecord = project.timeline.find(entry => entry.id === source);
  const order = nextOrder(project);
  if (effect !== undefined && !idSchema.safeParse(effect).success) throw new Error('微粒效果标识无效。');
  if (!actor || project.timeline.some(r => r.particleSource === source && r.particleEffect === effect)) {
    throw new Error('请选择队员和未拾取的微粒来源。');
  }
  assertValidTimeMs(timeMs);
  assertTimelineCapacity(project);
  if (
    !sourceRecord
    || (sourceRecord.kind !== 'damage' && !sourceRecord.observedReaction)
    || sourceRecord.timeMs > timeMs
    || (sourceRecord.timeMs === timeMs && sourceRecord.order >= order)
  ) {
    throw new Error('拾取微粒须引用此前的产球命中。');
  }
  const id = nextTimelineRecordId(project);
  project.timeline.push({
    id,
    actor: actorId,
    timeMs,
    order,
    kind: 'state-change',
    sourceEventIds: [source],
    particleSource: source,
    ...(effect ? { particleEffect: effect } : {}),
  });
  return id;
}

export function addReactionObservation(
  project: Project,
  actorId: string,
  timeMs: number,
  reaction: NonNullable<TimelineRecord['observedReaction']>,
  crystalElement?: TimelineRecord['crystalElement'],
): string {
  findBuildActor(project, actorId, '请选择触发反应的队员。');
  assertValidTimeMs(timeMs);
  assertTimelineCapacity(project);
  if (!OBSERVED_REACTIONS.has(reaction)) throw new Error('无效的观测反应类型。');
  if (crystalElement !== undefined && (reaction !== 'crystallize' || !CRYSTAL_ELEMENTS.has(crystalElement))) {
    throw new Error('结晶元素须与结晶反应一同记录。');
  }
  const id = nextTimelineRecordId(project);
  project.timeline.push({
    id,
    actor: actorId,
    timeMs,
    order: nextOrder(project),
    kind: 'state-change',
    observedReaction: reaction,
    ...(crystalElement ? { crystalElement } : {}),
  });
  return id;
}

export function addFieldChange(
  project: Project,
  actorId: string,
  timeMs: number,
  change: { mode?: NonNullable<TimelineRecord['fieldSwitch']>; energy?: number },
): string {
  const actor = project.candidate.actors.find(entry => entry.id === actorId);
  if (!actor || (!change.mode && change.energy === undefined)) throw new Error('请选择队员和要记录的换人或能量。');
  assertValidTimeMs(timeMs);
  assertTimelineCapacity(project);
  if (change.energy !== undefined && (!Number.isFinite(change.energy) || change.energy < 0)) {
    throw new Error('能量须为非负数值。');
  }
  let fieldSwitch: NonNullable<TimelineRecord['fieldSwitch']> | undefined;
  if (change.mode) {
    for (const key of Object.keys(change.mode)) {
      if (key !== 'crit' && key !== 'reaction') throw new Error(`换人模式包含无效字段：${key}`);
    }
    fieldSwitch = {
      ...(change.mode.crit !== undefined ? { crit: damageRequestSchema.shape.crit.parse(change.mode.crit) } : {}),
      ...(change.mode.reaction !== undefined ? { reaction: damageRequestSchema.shape.reaction.parse(change.mode.reaction) } : {}),
    };
  }
  const id = nextTimelineRecordId(project);
  project.timeline.push({
    id,
    actor: actorId,
    timeMs,
    order: nextOrder(project),
    kind: 'state-change',
    ...(fieldSwitch ? { fieldSwitch } : {}),
    ...(change.energy === undefined ? {} : {
      facts: { currentEnergy: { value: { kind: 'quantity', unit: 'energy', value: change.energy }, provenance: 'explicit', sourceRefs: [] } },
    }),
  });
  return id;
}

export function addTransformativeReaction(
  project: Project, actorId: string, family: TransformativeFamily, element: ProjectReaction['element'],
  timeMs: number, rules: CalculationBundle, replaceId?: string,
): string {
  return addSingleContributorReaction(project, actorId, family, element, timeMs, rules, replaceId);
}

export function addSingleContributorReaction(
  project: Project, actorId: string, family: SingleContributorReaction, element: ProjectReaction['element'],
  timeMs: number, rules: CalculationBundle, replaceId?: string, coefficient?: number,
): string {
  findBuildActor(project, actorId, '请选择触发反应的队员。');
  const previous = replaceId ? project.timeline.find(r => r.id === replaceId) : undefined;
  if (replaceId && (!previous || previous.kind !== 'damage' || previous.actor !== actorId)) {
    throw new Error('反应引用的伤害记录已失效。');
  }
  assertValidTimeMs(timeMs);
  if (!previous) assertTimelineCapacity(project);
  if (previous) {
    const brokenPickup = project.timeline.find(
      entry => entry.particleSource === previous.id && (timeMs > entry.timeMs || (timeMs === entry.timeMs && previous.order >= entry.order)),
    );
    if (brokenPickup) throw new Error('拾取微粒须引用此前的产球命中。');
  }
  return appendSingleContributorReaction(project, actorId, family, element, timeMs, rules, replaceId, coefficient);
}

export function addSkillAction(project: Project, actorId: string, skillId: string, timeMs: number): string {
  const build = project.candidate.actors.find(entry => entry.id === actorId)?.build;
  if (!build?.character.talents.some(entry => entry.id === skillId)) {
    throw new Error('请选择队员、技能和合法的整数毫秒时间。');
  }
  assertValidTimeMs(timeMs, '请选择队员、技能和合法的整数毫秒时间。');
  assertTimelineCapacity(project);
  const id = nextTimelineRecordId(project);
  project.timeline.push({ id, actor: actorId, kind: 'action', skillId, timeMs, order: nextOrder(project) });
  return id;
}

/** An explicitly supplied read anchor, independent of casts, hits and effect triggers. */
export function addAttributeCapture(project: Project, actorId: string, skillId: string, timeMs: number): string {
  const actor = project.candidate.actors.find(entry => entry.id === actorId);
  if (!actor?.build?.character.talents.some(skill => skill.id === skillId)) {
    throw new Error('请选择来源技能，并填写合法的捕获时刻。');
  }
  assertValidTimeMs(timeMs, '请选择来源技能，并填写合法的捕获时刻。');
  assertTimelineCapacity(project);
  return appendAttributeCapture(project, actorId, skillId, timeMs);
}

export function addSkillHit(
  project: Project, actorId: string, skillId: string, hitIndex: number, timeMs: number,
  choices: Omit<DamageRequest, 'hit'> = { crit: 'expected', reaction: 'none' },
): string {
  const actor = project.candidate.actors.find(entry => entry.id === actorId);
  const skill = actor?.build?.character.talents.find(entry => entry.id === skillId);
  if (!actor || !skill) throw new Error('请选择队员、技能和合法的整数毫秒时间。');
  assertValidTimeMs(timeMs, '请选择队员、技能和合法的整数毫秒时间。');
  const selectedHit = skill.hits[hitIndex];
  if (!Number.isInteger(hitIndex) || !selectedHit) throw new Error('请选择此技能已绑定的命中。');
  return addSelectedHit(project, actor.id, characterHitRef(actor.build!.character, selectedHit.id), timeMs, choices);
}

export function addSelectedHit(
  project: Project, actorId: string, hit: HitRef, timeMs: number,
  choices: Omit<DamageRequest, 'hit'> = { crit: 'expected', reaction: 'none' },
): string {
  const actor = project.candidate.actors.find(entry => entry.id === actorId);
  const found = findBuildHit(actor?.build, hit);
  if (!actor || !found) throw new Error('此配装未授予所选命中。');
  assertValidTimeMs(timeMs, '请选择合法的整数毫秒时间。');
  assertTimelineCapacity(project);
  const parsedDamage = damageRequestSchema.parse({ ...choices, hit });
  if (parsedDamage.hitOrdinal !== undefined && parsedDamage.hitOrdinal > (found.hit.selection?.repetitions ?? 0)) {
    throw new Error('命中序号须在所选单击的重复次数内。');
  }
  if (parsedDamage.facts?.length) {
    const actorIds = new Set(project.candidate.actors.map(entry => entry.id));
    for (const row of parsedDamage.facts) {
      if (row.subject.kind === 'actor' && !actorIds.has(row.subject.id)) {
        throw new Error('命中条件引用的队员不存在。');
      }
      if (row.subject.kind === 'target' && row.subject.id !== 'target') {
        throw new Error('命中条件的目标主体标识无效。');
      }
    }
  }
  const partyBuilds = project.candidate.actors.flatMap(entry => (entry.build ? [entry.build] : []));
  const factIssues = hitEventFactIssues(found.entity, found.talent, subjectFacts(parsedDamage.facts, { kind: 'event' }) ?? {}, actor.build!.constellation, partyBuilds);
  if (factIssues.length) throw new Error(factIssues[0]);
  const id = nextTimelineRecordId(project);
  const order = nextOrder(project);
  if (parsedDamage.capture) {
    const snapshot = found.hit.snapshot;
    if (!snapshot) throw new Error('此命中未声明属性捕获规则，不能附加捕获引用。');
    if (parsedDamage.capture.recordId !== null) {
      const source = project.timeline.find(entry => entry.id === parsedDamage.capture!.recordId);
      if (snapshot.sourceKind === 'capture-only' && source?.kind !== 'capture') {
        throw new Error('此命中的实际快照时刻必须使用单独记录的属性捕获点。');
      }
      if (snapshot.sourceKind === 'action-or-capture' && source?.kind !== 'capture' && source?.kind !== 'action') {
        throw new Error('此命中的捕获来源须是对应技能施放或单独记录的属性捕获点。');
      }
      const sourceSkillId = source?.kind === 'damage' ? findBuildHit(actor.build, source.damage?.hit)?.talent?.id : source?.skillId;
      if (!source || source.actor !== actor.id || sourceSkillId !== snapshot.sourceSkillId) {
        throw new Error('捕获来源必须是同一队员快照中指定技能的明确记录。');
      }
      if (source.timeMs > timeMs || (source.timeMs === timeMs && (source.order > order || (source.order === order && parsedDamage.capture.phase === 'after')))) {
        throw new Error('捕获来源须在命中之前；同刻依赖必须提供明确顺序。');
      }
    }
  }
  const record: TimelineRecord = { id, timeMs, order, actor: actor.id, kind: 'damage', damage: parsedDamage };
  if (parsedDamage.effectApplications?.length && evaluateTimeline({ ...project, timeline: [...project.timeline, record] }).status === 'invalid') {
    throw new Error('效果适用事实引用或作用范围无效，当前项目保持不变。');
  }
  project.timeline.push(record);
  if (project.objective.damageIds) project.objective.damageIds.push(id);
  return id;
}

export function setDamageSelected(project: Project, id: string, selected: boolean): void {
  const ids = project.objective.damageIds ?? project.timeline.filter(record => record.kind === 'damage').map(record => record.id);
  const next = new Set(ids);
  if (selected) next.add(id);
  else next.delete(id);
  project.objective.damageIds = [...next];
}

/** Collect all record IDs deleted directly or cascaded via `particleSource` / `derivedFrom`. */
export function collectCascadeDeletedRecordIds(
  timeline: readonly Project['timeline'][number][],
  seedIds: Iterable<string>,
): Set<string> {
  const removed = new Set<string>(seedIds);
  let grew = true;
  while (grew) {
    grew = false;
    for (const record of timeline) {
      if (removed.has(record.id)) continue;
      if (
        (record.particleSource && removed.has(record.particleSource))
        || (record.derivedFrom && removed.has(record.derivedFrom.actionRecordId))
      ) {
        removed.add(record.id);
        grew = true;
      }
    }
  }
  return removed;
}

/** Clean up dangling references to deleted records on surviving timeline records. */
function stripDeletedRecordReferences(
  timeline: readonly Project['timeline'][number][],
  removed: ReadonlySet<string>,
  options: { pruneEmptySources?: boolean } = {},
): void {
  for (const record of timeline) {
    if (record.sourceEventIds) {
      record.sourceEventIds = record.sourceEventIds.filter(source => !removed.has(source));
      if (options.pruneEmptySources && !record.sourceEventIds.length) delete record.sourceEventIds;
    }
    if (record.damage?.capture?.recordId && removed.has(record.damage.capture.recordId)) {
      delete record.damage.capture;
    }
  }
}

export function removeTimelineRecord(project: Project, id: string): void {
  const removed = collectCascadeDeletedRecordIds(project.timeline, [id]);

  project.timeline = project.timeline.filter(record => !removed.has(record.id));
  if (project.buffs !== undefined) {
    project.buffs = project.buffs.filter(buff => !buff.parentId || !removed.has(buff.parentId));
  }
  stripDeletedRecordReferences(project.timeline, removed);
  if (project.objective.damageIds) {
    project.objective.damageIds = project.objective.damageIds.filter(selected => !removed.has(selected));
  }
}
