import { combatFactDeclaration } from '@leyline/schema/buffs';
import {
  DEFAULT_COMBAT_BASELINE,
  DEFAULT_PROJECT_TIMING,
  auraObservationSchema,
  buildSchema,
  calculationBundleSchema,
  calculationFactSchema,
  characterHitRef,
  combatObservationUnits,
  damageRequestSchema,
  findBuildHit,
  hitEventFactIssues,
  idSchema,
  millisecondsSchema,
  projectReactionSchema,
  projectSchema,
  subjectFacts,
  type Build,
  type CalculationBundle,
  type CalculationFact,
  type CombatObservation,
  type DamageRequest,
  type HitFacts,
  type HitRef,
  type Project,
  type ProjectReaction,
  type ProjectTimingSettings,
  type TransformativeFamily,
} from '@leyline/schema';
import { evaluateTimeline } from '@leyline/engine';
import { clonePlain } from '../shared/clone';
import { readWorkbenchDocument } from '../shared/content-document';
import { collectCascadeDeletedRecordIds, defaultEnemy, removeTimelineRecord, setDamageSelected, stripDeletedRecordReferences } from './axis-input';

export { defaultEnemy, removeTimelineRecord, setDamageSelected };

type TimelineRecord = Project['timeline'][number];
const OBSERVED_REACTIONS = new Set(['quicken', 'freeze', 'crystallize', 'lunar-bloom', 'stellar-conduct']);
const CRYSTAL_ELEMENTS = new Set(['pyro', 'hydro', 'electro', 'cryo']);
const EVENT_FACT_WHITELIST = new Set([
  'targetsDamaged', 'criticalTargets', 'triggerRoll', 'stellarAttachments',
  'chrysosShieldDamage', 'recoveryOrbBaseHealing', 'recoveryOrbBaseStamina', 'frostglow',
]);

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

export function collectBuildFactKeys(build: Build): Set<string> {
  const keys = new Set<string>();
  for (const source of [build.character, build.weapon, ...build.sets]) {
    for (const key of Object.keys(source?.metadata.facts ?? {})) keys.add(key);
  }
  return keys;
}

function isDeclaredEventFactKey(
  entity: NonNullable<ReturnType<typeof findBuildHit>>['entity'],
  talent: NonNullable<ReturnType<typeof findBuildHit>>['talent'],
  key: string,
  partyBuilds: readonly Build[],
): boolean {
  if (EVENT_FACT_WHITELIST.has(key)) return true;
  if (talent?.inputs?.some(input => input.id === key)) return true;
  if ('talents' in entity.metadata && entity.metadata.talents.some(skill => skill.inputs?.some(candidate => candidate.id === key))) return true;
  if (combatFactDeclaration(entity.metadata.facts, key)?.scope === 'query') return true;
  return partyBuilds.some(build =>
    [build.character, build.weapon, ...build.sets].some(source => source?.metadata.facts?.[key]?.scope === 'query'),
  );
}

function pruneObsoleteFactsOnRows(
  rows: HitFacts | undefined,
  removedFactKeys: ReadonlySet<string>,
  pruned: string[],
  eventKeyDeclared?: (key: string) => boolean,
): HitFacts | undefined {
  if (!rows?.length) return rows;
  const nextRows: HitFacts = [];
  for (const row of rows) {
    const keptValues: Record<string, CalculationFact> = {};
    for (const [key, fact] of Object.entries(row.values)) {
      const keep = row.subject.kind === 'event' && eventKeyDeclared ? eventKeyDeclared(key) : !removedFactKeys.has(key);
      if (keep) keptValues[key] = fact;
      else pruned.push(key);
    }
    if (Object.keys(keptValues).length > 0) nextRows.push({ subject: row.subject, values: keptValues });
  }
  return nextRows.length ? nextRows : undefined;
}

/** Remove obsolete fact keys deleted from newer built-in metadata so upgraded projects pass strict schema checks. */
export function pruneObsoleteProjectFacts(project: Project, removedFactKeys: ReadonlySet<string> = new Set()): string[] {
  const pruned: string[] = [];
  const buildsByActorId = new Map<string, Build>();
  const partyBuilds: Build[] = [];
  for (const actor of project.candidate.actors) {
    if (actor.build) {
      buildsByActorId.set(actor.id, actor.build);
      partyBuilds.push(actor.build);
    }
  }
  const activePartyFactKeys = new Set<string>();
  for (const build of partyBuilds) for (const key of collectBuildFactKeys(build)) activePartyFactKeys.add(key);
  const trulyRemoved = new Set([...removedFactKeys].filter(key => !activePartyFactKeys.has(key)));

  for (const record of project.timeline) {
    const build = buildsByActorId.get(record.actor);
    if (record.damage && build) {
      const found = findBuildHit(build, record.damage.hit);
      if (found) {
        const cleaned = pruneObsoleteFactsOnRows(record.damage.facts, trulyRemoved, pruned, key => isDeclaredEventFactKey(found.entity, found.talent, key, partyBuilds));
        if (cleaned) record.damage.facts = cleaned;
        else delete record.damage.facts;
      }
    }
    if (record.reactionEvent?.facts && trulyRemoved.size > 0) {
      const cleaned = pruneObsoleteFactsOnRows(record.reactionEvent.facts, trulyRemoved, pruned);
      if (cleaned) record.reactionEvent.facts = cleaned;
      else delete record.reactionEvent.facts;
    }
    if (record.captureFacts && trulyRemoved.size > 0) {
      const cleaned = pruneObsoleteFactsOnRows(record.captureFacts, trulyRemoved, pruned);
      if (cleaned) record.captureFacts = cleaned;
      else delete record.captureFacts;
    }
  }
  return pruned;
}

/** New axes supply a timing template. Generic calculation documents keep unrecorded combat facts open. */
export function createEmptyProject(id: string = crypto.randomUUID(), timing?: ProjectTimingSettings): Project {
  return projectSchema.parse({
    id,
    buffs: [],
    ...(timing ? { combatBaseline: { ...DEFAULT_COMBAT_BASELINE } } : {}),
    enemy: defaultEnemy(100),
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

export function nextRecordId(project: Project): string {
  const used = new Set<string>(project.timeline.map(record => record.id));
  let index = used.size + 1;
  while (used.has(`record-${index}`)) index++;
  return `record-${index}`;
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
  const id = nextRecordId(project);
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
  const id = nextRecordId(project);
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
  const id = nextRecordId(project);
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

export function addAuraObservation(project: Project, actor: string, timeMs: number, aura: NonNullable<TimelineRecord['aura']>): string {
  findBuildActor(project, actor, '请选择受到元素附着的队员。');
  assertValidTimeMs(timeMs);
  assertTimelineCapacity(project);
  const parsedAura = auraObservationSchema.parse(aura);
  const id = nextRecordId(project);
  project.timeline.push({ id, actor, kind: 'state-change', timeMs, order: nextOrder(project), aura: parsedAura });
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
  const id = nextRecordId(project);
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

export const singleContributorLunarElements = { 'lunar-charged': 'electro', 'lunar-crystallize': 'geo' } as const;
export type SingleContributorReaction = ProjectReaction['family'];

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
  const id = previous?.id ?? nextRecordId(project);
  const order = previous?.order ?? nextOrder(project);
  if (previous) {
    const brokenPickup = project.timeline.find(
      entry => entry.particleSource === id && (timeMs > entry.timeMs || (timeMs === entry.timeMs && order >= entry.order)),
    );
    if (brokenPickup) throw new Error('拾取微粒须引用此前的产球命中。');
  }
  const reactionEvent = projectReactionSchema.parse({
    family, element, triggerActorId: actorId, coefficient,
    contributors: [{ actorId, qualified: true, crit: 'noncritical' }],
  });
  const checkedRules = project.reactionRules === rules ? rules : calculationBundleSchema.parse(rules);
  const record: TimelineRecord = { id, actor: actorId, timeMs, order, kind: 'damage', reactionEvent };
  project.reactionRules = checkedRules;
  if (previous) project.timeline = project.timeline.map(r => (r.id === id ? record : r));
  else {
    project.timeline.push(record);
    if (project.objective.damageIds && !project.objective.damageIds.includes(id)) project.objective.damageIds.push(id);
  }
  return id;
}

export function addSkillAction(project: Project, actorId: string, skillId: string, timeMs: number): string {
  const build = project.candidate.actors.find(entry => entry.id === actorId)?.build;
  if (!build?.character.talents.some(entry => entry.id === skillId)) {
    throw new Error('请选择队员、技能和合法的整数毫秒时间。');
  }
  assertValidTimeMs(timeMs, '请选择队员、技能和合法的整数毫秒时间。');
  assertTimelineCapacity(project);
  const id = nextRecordId(project);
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
  const id = nextRecordId(project);
  project.timeline.push({ id, actor: actorId, kind: 'capture', skillId, timeMs, order: nextOrder(project) });
  return id;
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
  const id = nextRecordId(project);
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

/** A per-hit factual assertion; source identity and applicability are checked by the shared engine. */
export function setDamageEffectApplication(project: Project, recordId: string, instanceId: string, active: boolean | null): void {
  const index = project.timeline.findIndex(record => record.id === recordId);
  const record = project.timeline[index];
  if (!record || record.kind !== 'damage' || !record.damage) throw new Error('请选择已有的技能伤害记录。');
  const effectApplications = [...(record.damage.effectApplications ?? []).filter(application => application.instanceId !== instanceId), { instanceId, active }];
  const replacement: TimelineRecord = { ...record, damage: damageRequestSchema.parse({ ...record.damage, effectApplications }) };
  const timeline = project.timeline.map((entry, entryIndex) => (entryIndex === index ? replacement : entry));
  const result = evaluateTimeline({ ...project, timeline });
  if (result.status === 'invalid' || result.diagnostics.some(diagnostic => diagnostic.code === 'stale-revision' && diagnostic.path.startsWith(`timeline.${recordId}.`))) {
    throw new Error('效果适用事实引用或作用范围无效，当前项目保持不变。');
  }
  project.timeline[index] = replacement;
}
