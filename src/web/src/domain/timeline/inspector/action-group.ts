import { inferActionKind, listActionCandidateHits } from '@leyline/engine';
import { findBuildHit, type EvaluationResult, type Project } from '@leyline/schema';
import { damageNumber } from '../../shared/formula-tree';
import { actorLabel, definitionLabel, formatRecordLabel, realElementLabel } from '../../shared/workbench-labels';
import { resolveBuildBuffDisplayName } from '../actions/timeline-quick-options';
import { resolveTimelineBuff } from '../editing/buff-edit';
import { stripSeparatorDot } from '../nle/layers';
import type { TimelineRecord } from './inspector-format';

export interface ActionGroupDerivedHit {
  id: string;
  timeMs: number;
  offsetMs: number;
  hitId: string;
  hitName: string;
  damageValue: number | null;
}

export interface ActionGroupDerivedParticle {
  id: string;
  timeMs: number;
  offsetMs: number;
  label: string;
}

export interface ActionGroupChildBuff {
  id: string;
  startMs: number;
  endMs: number;
  label: string;
  disabled: boolean;
}

export interface ActionGroupCandidateHit {
  skillId: string;
  hitId: string;
  name: string;
  category: string;
  defaultOffsetMs: number;
  isDefaultPrimary: boolean;
}

export interface ActionGroupInspection {
  actionId: string;
  derivedHits: ActionGroupDerivedHit[];
  derivedParticles: ActionGroupDerivedParticle[];
  childBuffs: ActionGroupChildBuff[];
  candidateHits: ActionGroupCandidateHit[];
}

export function buildActionGroupInspection(
  project: Project,
  actionRecord: TimelineRecord,
  result?: EvaluationResult,
): ActionGroupInspection {
  const actor = project.candidate.actors.find(entry => entry.id === actionRecord.actor);
  const build = actor?.build;
  const pointsById = new Map((result?.points ?? []).map(point => [point.id, point]));

  const derivedHits: ActionGroupDerivedHit[] = project.timeline
    .filter(entry => entry.kind === 'damage' && entry.derivedFrom?.actionRecordId === actionRecord.id)
    .sort((a, b) => a.timeMs - b.timeMs || a.order - b.order || a.id.localeCompare(b.id))
    .map(entry => {
      const hitId = entry.damage?.hit.hitId ?? '';
      const found = entry.damage ? findBuildHit(build, entry.damage.hit) : undefined;
      const hitName = stripSeparatorDot(found?.hit.name ?? formatRecordLabel(project, entry));
      return {
        id: entry.id,
        timeMs: entry.timeMs,
        offsetMs: entry.timeMs - actionRecord.timeMs,
        hitId,
        hitName,
        damageValue: pointsById.get(entry.id)?.value ?? null,
      };
    });

  const derivedParticles: ActionGroupDerivedParticle[] = project.timeline
    .filter(entry =>
      entry.derivedFrom?.actionRecordId === actionRecord.id
      && Boolean(entry.derivedParticle || entry.particleSource),
    )
    .sort((a, b) => a.timeMs - b.timeMs || a.order - b.order || a.id.localeCompare(b.id))
    .map(entry => {
      let label: string;
      if (entry.derivedParticle) {
        const dp = entry.derivedParticle;
        const elem = dp.element ? `${realElementLabel(dp.element)}元素微粒` : '无元素微粒';
        const countText = dp.countMin !== dp.countMax
          ? `${dp.countMin}~${dp.countMax}（期望 ${damageNumber(dp.expectedCount)}）`
          : `×${damageNumber(dp.expectedCount)}`;
        label = `${elem} ${countText}`;
      } else {
        label = stripSeparatorDot(formatRecordLabel(project, entry));
      }
      return {
        id: entry.id,
        timeMs: entry.timeMs,
        offsetMs: entry.timeMs - actionRecord.timeMs,
        label,
      };
    });

  const childBuffs: ActionGroupChildBuff[] = (project.buffs ?? [])
    .filter(buff => buff.parentId === actionRecord.id)
    .sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id))
    .map(buff => {
      const resolved = resolveTimelineBuff(project, buff);
      const buffOwner = project.candidate.actors.find(entry => entry.id === buff.actorId);
      const ownerName = buffOwner?.name ?? buffOwner?.build?.character.identity.name ?? actorLabel(project, buff.actorId);
      const label = resolved?.grants[0]
        ? stripSeparatorDot(resolveBuildBuffDisplayName(resolved.grants[0], ownerName).label)
        : stripSeparatorDot(definitionLabel(project, buff.buff.id));
      return {
        id: buff.id,
        startMs: buff.startMs,
        endMs: buff.endMs,
        label,
        disabled: Boolean(resolved?.disabled ?? buff.disabled),
      };
    });

  let candidateHits: ActionGroupCandidateHit[] = [];
  if (build) {
    const talent = build.character.talents.find(entry => entry.id === actionRecord.skillId);
    const actionKind = inferActionKind({
      actionKind: actionRecord.actionKind,
      actionVariant: actionRecord.actionVariant,
      fieldSwitch: Boolean(actionRecord.fieldSwitch),
      talentCategory: talent?.category,
    });
    candidateHits = listActionCandidateHits(build, actionRecord.skillId, actionKind).map(item => ({
      skillId: item.skillId,
      hitId: item.hitId,
      name: stripSeparatorDot(item.name),
      category: item.category,
      defaultOffsetMs: item.defaultOffsetMs,
      isDefaultPrimary: item.isDefaultPrimary,
    }));
  }

  return {
    actionId: actionRecord.id,
    derivedHits,
    derivedParticles,
    childBuffs,
    candidateHits,
  };
}
