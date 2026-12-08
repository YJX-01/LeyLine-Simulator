import { APP_VERSION } from '@leyline/schema/version';
import { readWorkbenchDocument } from '../shared/content-document';
import { DEFAULT_COMBAT_BASELINE, DEFAULT_PROJECT_TIMING, projectSchema, type ProjectTimingSettings, type Project } from '@leyline/schema';
import { evaluateTimeline } from '@leyline/engine';
import { collectCascadeDeletedRecordIds, defaultEnemy, stripDeletedRecordReferences } from './axis-input';

/** New axes supply a timing template. Generic calculation documents keep unrecorded combat facts open. */
export function createEmptyProject(id: string = crypto.randomUUID(), timing?: ProjectTimingSettings): Project {
  return projectSchema.parse({
    schemaVersion: APP_VERSION, rulesVersion: 'timeline-v1', id, revision: '1',
    ...(timing ? { combatBaseline: { ...DEFAULT_COMBAT_BASELINE } } : {}),
    enemy: defaultEnemy(100), timing: { ...(timing ?? DEFAULT_PROJECT_TIMING), autoExpand: timing?.autoExpand ?? false },
    definitions: [], candidate: { id: `${id}-candidate`, actors: [] },
    conditions: {}, timeline: [], objective: {},
  });
}

export function importProject(content: string): Project {
  let input: unknown;
  try { input = JSON.parse(content); } catch { throw new Error('文件不是有效的 JSON，当前项目保持不变。'); }
  return readWorkbenchDocument('axis', input, validateProject, content);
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

  if (project.suppressedDerivedSlots?.length) {
    const kept = project.suppressedDerivedSlots.filter(slot => !removed.has(slot.actionRecordId));
    if (kept.length) project.suppressedDerivedSlots = kept;
    else delete project.suppressedDerivedSlots;
  }
  project.timeline = project.timeline.filter(record => !removed.has(record.id));
  project.candidate.actors = project.candidate.actors.filter(actor => actor.id !== id);
  if (project.combatStates) project.combatStates = project.combatStates.filter(interval => interval.actor !== id);
  if (project.confirmedBuffs?.length) {
    const kept = project.confirmedBuffs
      .filter(interval => interval.actorId !== id)
      .map(interval => {
        if (interval.recipientId !== id) return interval;
        const { recipientId: _removed, ...rest } = interval;
        return rest;
      });
    if (kept.length) project.confirmedBuffs = kept;
    else delete project.confirmedBuffs;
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
