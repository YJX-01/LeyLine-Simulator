import { inferActionKind, listActionCandidateHits } from '@leyline/engine';
import { findBuildHit, type EvaluationResult, type Project } from '@leyline/schema';
import { damageNumber } from '../../../../shared/lib/formula-tree';
import { actorLabel, definitionLabel, formatRecordLabel, realElementLabel } from '../../../../shared/lib/workbench-labels';
import { resolveGrantMeta } from '../../../../entities/combat';
import {
  resolveTimelineBuff,
  stripSeparatorDot,
  type TimelineRecord,
} from '../../../../entities/project/timeline';
import {
  formatStateValueText,
  listActorStateVariables,
  type ActorStateVariableOption,
} from '../projection/states';

export interface ActionGroupInspection {
  actionId: string;
  derivedHits: { id: string; timeMs: number; offsetMs: number; hitId: string; hitName: string; damageValue: number | null }[];
  derivedParticles: { id: string; timeMs: number; offsetMs: number; label: string }[];
  childBuffs: { id: string; startMs: number; endMs: number; label: string; disabled: boolean }[];
  childStates: {
    id: string;
    stateKey: string;
    startMs: number;
    endMs?: number;
    openEnded: boolean;
    label: string;
    valueText: string;
    disabled: boolean;
  }[];
  candidateHits: { skillId: string; hitId: string; name: string; category: string; defaultOffsetMs: number; isDefaultPrimary: boolean }[];
}

export function buildActionGroupInspection(
  project: Project,
  actionRecord: TimelineRecord,
  result?: EvaluationResult,
): ActionGroupInspection {
  const actor = project.candidate.actors.find(entry => entry.id === actionRecord.actor);
  const build = actor?.build;
  const pointsById = new Map((result?.points ?? []).map(point => [point.id, point]));

  const derivedHits: ActionGroupInspection['derivedHits'] = project.timeline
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

  const derivedParticles: ActionGroupInspection['derivedParticles'] = project.timeline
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

  const childBuffs: ActionGroupInspection['childBuffs'] = (project.buffs ?? [])
    .filter(buff => buff.parentId === actionRecord.id)
    .sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id))
    .map(buff => {
      const resolved = resolveTimelineBuff(project, buff);
      const buffOwner = project.candidate.actors.find(entry => entry.id === buff.actorId);
      const ownerName = buffOwner?.name ?? buffOwner?.build?.character.identity.name ?? actorLabel(project, buff.actorId);
      const primaryGrant = resolved?.grants[0];
      const meta = primaryGrant && buffOwner?.build
        ? resolveGrantMeta({ ...primaryGrant, build: buffOwner.build }, { ownerName, globalKind: resolved.globalKind })
        : undefined;
      const label = meta
        ? stripSeparatorDot(meta.alias ?? meta.name)
        : stripSeparatorDot(definitionLabel(buff.buff.id));
      return {
        id: buff.id,
        startMs: buff.startMs,
        endMs: buff.endMs,
        label,
        disabled: Boolean(resolved?.disabled ?? buff.disabled),
      };
    });

  const variablesByActor = new Map<string, Map<string, ActorStateVariableOption>>();
  const getVariable = (actorId: string, stateKey: string): ActorStateVariableOption | undefined => {
    let map = variablesByActor.get(actorId);
    if (!map) {
      map = new Map(listActorStateVariables(project, actorId).map(option => [option.key, option]));
      variablesByActor.set(actorId, map);
    }
    return map.get(stateKey);
  };

  const childStates: ActionGroupInspection['childStates'] = (project.stateOverrides ?? [])
    .filter(entry => entry.parentId === actionRecord.id)
    .sort((a, b) => a.startMs - b.startMs || a.stateKey.localeCompare(b.stateKey) || a.id.localeCompare(b.id))
    .map(entry => {
      const variable = getVariable(entry.actor, entry.stateKey);
      const valueText = variable
        ? formatStateValueText(entry.value, variable.type, variable.capacity, variable.isRatio)
        : String(entry.value.value);
      return {
        id: entry.id,
        stateKey: entry.stateKey,
        startMs: entry.startMs,
        ...(entry.endMs !== undefined ? { endMs: entry.endMs } : {}),
        openEnded: entry.endMs === undefined,
        label: variable?.label ?? entry.stateKey,
        valueText,
        disabled: entry.value.kind === 'boolean' && !entry.value.value,
      };
    });

  let candidateHits: ActionGroupInspection['candidateHits'] = [];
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
    childStates,
    candidateHits,
  };
}
