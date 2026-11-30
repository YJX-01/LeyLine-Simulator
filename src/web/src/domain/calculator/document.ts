import {
  damageCalculatorSchema,
  findBuildHit,
  type DamageCalculatorDocument,
  type DamageRequest,
  type Enemy,
  type Project,
  type ProjectReaction,
} from '@leyline/schema';
import { nextRecordId } from '../workbench/workbench-project';
import { presetCalculatorHitInputs } from './conditions';
import { addCalculatorCapture } from './damage-calculator';

type BuildTalent = NonNullable<ReturnType<typeof findBuildHit>>['talent'];

export interface PrepareCalculatorDocumentOptions {
  document: DamageCalculatorDocument;
  damage: DamageRequest;
  enemy: Enemy;
  hitTimeSec: number;
  hitOwner?: Project['candidate']['actors'][number];
  hitInputs: NonNullable<NonNullable<BuildTalent>['inputs']>;
  selectedHit?: NonNullable<ReturnType<typeof findBuildHit>>['hit'];
  skill?: BuildTalent;
  standalone?: ProjectReaction;
  editableStandaloneCrit: boolean;
}

/** Create an empty single-hit damage request used when initializing or clearing the calculator. */
export function emptyDamageRequest(): DamageRequest {
  return {
    hit: { definition: { group: 'characters', namespace: 'builtin', id: '' }, hitId: '' },
    crit: 'critical',
    reaction: 'none',
  };
}

/** Synchronize editable calculator state onto the timeline record and validate the document schema. */
export function prepareCalculatorDocument(options: PrepareCalculatorDocumentOptions): DamageCalculatorDocument {
  const {
    document: current,
    damage,
    enemy,
    hitTimeSec,
    hitOwner,
    hitInputs,
    selectedHit,
    skill,
    standalone,
    editableStandaloneCrit,
  } = options;
  if (current.baseline) return damageCalculatorSchema.parse(current);

  const timeline = [...current.project.timeline];
  const next: DamageCalculatorDocument = {
    ...current,
    project: { ...current.project, enemy, timeline },
  };
  const timeMs = Math.round(hitTimeSec * 1000);
  if (!Number.isFinite(hitTimeSec) || timeMs < 0 || timeMs > 3600000) {
    throw new Error('请填写0至3600秒内的命中时刻。');
  }

  if (damage.hit.hitId) {
    damage.crit ??= 'critical';
    damage.reaction ??= 'none';
    const existing = timeline.find(record => record.id === next.recordId);
    presetCalculatorHitInputs(damage, hitInputs, existing?.facts);
    const index = timeline.findIndex(record => record.id === next.recordId);
    if (index >= 0) {
      timeline[index] = { ...timeline[index], reactionEvent: undefined, sceneHit: undefined, timeMs, damage };
    } else {
      next.recordId = nextRecordId(next.project);
      timeline.push({
        id: next.recordId,
        actor: next.actorId,
        kind: 'damage',
        definition: `${next.actorId}-real-damage`,
        timeMs,
        order: Math.max(-1, ...timeline.map(record => record.order)) + 1,
        damage,
      });
    }
    const snapshot = selectedHit?.snapshot;
    const allowedCapture = (record: Project['timeline'][number]) => record.actor === hitOwner?.id
      && (snapshot?.sourceKind === 'capture-only' ? record.kind === 'capture'
        : snapshot?.sourceKind === 'action-or-capture' ? record.kind === 'capture' || record.kind === 'action'
        : true)
      && (record.kind === 'damage' ? findBuildHit(hitOwner?.build, record.damage?.hit)?.talent?.id : record.skillId) === snapshot?.sourceSkillId;

    if (snapshot && damage.capture?.recordId) {
      const currentCapture = timeline.find(record => record.id === damage.capture?.recordId);
      if (!currentCapture || !allowedCapture(currentCapture)) delete damage.capture;
    }
    if (snapshot && !damage.capture?.recordId) {
      const hit = timeline.find(record => record.id === next.recordId)!;
      const source = timeline.filter(record => record.id !== hit.id && allowedCapture(record) && (record.timeMs < timeMs
        || record.timeMs === timeMs && record.order < hit.order)).sort((a, b) => b.timeMs - a.timeMs || b.order - a.order)[0];
      let recordId = source?.id;
      if (!recordId && !snapshot.sourceKind && skill?.id === snapshot.sourceSkillId) recordId = hit.id;
      recordId ??= addCalculatorCapture(next.project, hit.actor, snapshot.sourceSkillId, timeMs, hit.id);
      damage.capture = { recordId, phase: 'before' };
      next.project.timeline.find(record => record.id === hit.id)!.damage = damage;
    } else if (damage.capture) {
      damage.capture.phase ??= 'before';
    }
  } else if (standalone) {
    const i = timeline.findIndex(r => r.id === next.recordId);
    if (i >= 0) {
      timeline[i] = {
        ...timeline[i],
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
  }

  return damageCalculatorSchema.parse(next);
}
