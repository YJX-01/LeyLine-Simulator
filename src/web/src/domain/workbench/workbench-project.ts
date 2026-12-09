import { APP_VERSION } from '@leyline/schema/version';
import { combatFactDeclaration } from '@leyline/schema/buffs';
import { readWorkbenchDocument } from '../shared/content-document';
import {
  DEFAULT_COMBAT_BASELINE,
  DEFAULT_PROJECT_TIMING,
  findBuildHit,
  projectSchema,
  type Build,
  type CalculationFact,
  type HitFacts,
  type Project,
  type ProjectTimingSettings,
} from '@leyline/schema';
import { evaluateTimeline } from '@leyline/engine';
import { collectCascadeDeletedRecordIds, defaultEnemy, stripDeletedRecordReferences } from './axis-input';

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
  if ([
    'targetsDamaged', 'criticalTargets', 'triggerRoll', 'stellarAttachments',
    'chrysosShieldDamage', 'recoveryOrbBaseHealing', 'recoveryOrbBaseStamina', 'frostglow',
  ].includes(key)) {
    return true;
  }
  if (talent?.inputs?.some(input => input.id === key && input.usage !== 'healing')) return true;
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
      const keep = row.subject.kind === 'event' && eventKeyDeclared
        ? eventKeyDeclared(key)
        : !removedFactKeys.has(key);
      if (keep) keptValues[key] = fact;
      else pruned.push(key);
    }
    if (Object.keys(keptValues).length > 0) nextRows.push({ subject: row.subject, values: keptValues });
  }
  return nextRows.length ? nextRows : undefined;
}

/** Remove obsolete fact keys deleted from newer built-in metadata so upgraded projects pass strict schema checks. */
export function pruneObsoleteProjectFacts(
  project: Project,
  removedFactKeys: ReadonlySet<string> = new Set(),
): string[] {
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
        const cleaned = pruneObsoleteFactsOnRows(
          record.damage.facts, trulyRemoved, pruned,
          key => isDeclaredEventFactKey(found.entity, found.talent, key, partyBuilds),
        );
        if (cleaned) record.damage.facts = cleaned;
        else delete record.damage.facts;
      }
    }
    if (record.reactionEvent?.facts && trulyRemoved.size > 0) {
      const cleaned = pruneObsoleteFactsOnRows(record.reactionEvent.facts, trulyRemoved, pruned);
      if (cleaned) record.reactionEvent.facts = cleaned;
      else delete record.reactionEvent.facts;
    }
    if (record.talentHeal?.facts && build) {
      const talent = build.character.talents.find(entry => entry.heals?.some(heal => heal.id === record.talentHeal?.healId));
      const cleaned = pruneObsoleteFactsOnRows(
        record.talentHeal.facts, trulyRemoved, pruned,
        key => isDeclaredEventFactKey(build.character, talent, key, partyBuilds),
      );
      if (cleaned) record.talentHeal.facts = cleaned;
      else delete record.talentHeal.facts;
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
    schemaVersion: APP_VERSION, rulesVersion: 'timeline-v1', id, revision: '1',
    ...(timing ? { combatBaseline: { ...DEFAULT_COMBAT_BASELINE }, buffs: [] } : {}),
    enemy: defaultEnemy(100), timing: { ...(timing ?? DEFAULT_PROJECT_TIMING), autoExpand: timing?.autoExpand ?? false },
    definitions: [], candidate: { id: `${id}-candidate`, actors: [] },
    conditions: {}, timeline: [], objective: {},
  });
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

export function validateProject(input: unknown): Project {
  const parsed = projectSchema.safeParse(input);
  if (!parsed.success) throw new Error(`项目格式无效：${parsed.error.issues.slice(0, 3).map(issue => `${issue.path.join('.')}: ${issue.message}`).join('；')}。当前项目保持不变。`);
  const result = evaluateTimeline(parsed.data);
  if (result.status === 'invalid') throw new Error(`项目引用或计算规则无效：${result.diagnostics.slice(0, 3).map(d => `${d.path}: ${d.message}`).join('；')}。当前项目保持不变。`);
  return parsed.data;
}

export { removeTimelineRecord, setDamageSelected } from './axis-input';

export function removeProjectActor(project: Project, id: string): void {
  const seedIds = project.timeline
    .filter(record =>
      record.actor === id
      || record.talentHeal?.recipientId === id
      || record.reactionEvent?.contributors.some(contributor => contributor.actorId === id),
    )
    .map(record => record.id);
  const removed = collectCascadeDeletedRecordIds(project.timeline, seedIds);

  project.timeline = project.timeline.filter(record => !removed.has(record.id));
  project.candidate.actors = project.candidate.actors.filter(actor => actor.id !== id);
  if (project.combatStates) project.combatStates = project.combatStates.filter(interval => interval.actor !== id);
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
    if (record.talentHeal?.facts) record.talentHeal.facts = record.talentHeal.facts.filter(row => row.subject.kind !== 'actor' || row.subject.id !== id);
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
