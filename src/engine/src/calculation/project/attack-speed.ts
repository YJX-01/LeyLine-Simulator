import type { ActionKind, CombatContext, CombatFrame, Project } from '@leyline/schema';
import { evaluateCombatBindings } from '../runtime/context';

const SPEED_ATTR_IDS = new Set(['attribute.normalAttackSpeed', 'attribute.chargedAttackSpeed']);

export function hasPotentialAttackSpeedModifier(project: Pick<Project, 'candidate' | 'sceneEffects' | 'actionStates'>): boolean {
  for (const actor of project.candidate.actors) {
    if (actor.inputs?.normalAttackSpeed?.value || actor.inputs?.chargedAttackSpeed?.value) return true;
    const build = actor.build;
    if (!build) continue;
    const entities = [build.character, build.weapon, ...build.sets];
    for (const entity of entities) {
      if (!entity) continue;
      for (const effect of entity.calculation.bundle.effects) {
        if (effect.target.kind === 'attribute' && SPEED_ATTR_IDS.has(effect.target.attribute.id)) {
          return true;
        }
      }
    }
  }
  for (const scene of project.sceneEffects ?? []) {
    for (const buff of scene.definition.buffs) {
      for (const modifier of buff.modifiers) {
        if (SPEED_ATTR_IDS.has(modifier.target)) {
          return true;
        }
      }
    }
  }
  for (const state of project.actionStates ?? []) {
    for (const effect of state.actions.calculation.bundle.effects) {
      if (effect.target.kind === 'attribute' && SPEED_ATTR_IDS.has(effect.target.attribute.id)) {
        return true;
      }
    }
  }
  return false;
}

export function clampAttackSpeed(speed: number | undefined): number {
  if (speed === undefined || !Number.isFinite(speed) || speed <= 0) return 1;
  return Math.max(0.5, Math.min(1.6, speed));
}

export function attackSpeedFrame(actor: Project['candidate']['actors'][number] | undefined, kind?: ActionKind): CombatFrame['hit'] {
  if (!actor || kind !== 'normal' && kind !== 'charged') return null;
  const talent = actor.build?.character.talents.find(t => t.category === 'normal');
  return {
    skillId: talent?.id ?? `${actor.id}.normal`,
    hitId: talent?.hits.find(h => (h.category ?? talent.category) === kind)?.id ?? `${actor.id}.${kind}`,
    element: actor.build?.character.identity.element ?? actor.element ?? 'physical',
    category: kind, family: 'ordinary', origin: 'talent', reactionId: null,
  };
}

export function readAttackSpeedMultiplier(program: Parameters<typeof evaluateCombatBindings>[0], context: CombatContext,
  actorId: string, eventId: string, attributeId: string, hit: CombatFrame['hit']): number {
  const result = evaluateCombatBindings(program, context, {
    speed: { kind: 'attribute', actor: { role: 'owner' }, key: { namespace: 'builtin', id: attributeId },
      at: { kind: 'current', phase: 'same' } },
  }, {
    eventId, ownerId: actorId, recipientId: actorId, contributorId: null, targetId: 'target',
    phase: 'before', sourceEventId: null, facts: {}, actorFacts: {}, applications: [], captures: {}, factOverrides: [], hit,
  }).outputs.speed;
  return result?.state === 'known' && result.value.kind === 'quantity' ? clampAttackSpeed(1 + result.value.value) : 1;
}
