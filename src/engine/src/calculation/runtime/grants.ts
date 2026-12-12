import { buildSetCounts, definitionKey, type Build, type DefinitionRef, type EffectDefinition } from '@leyline/schema';
import { effectUnlocked } from './effects';

type Entity = Build['character'] | NonNullable<Build['weapon']> | Build['sets'][number];
export interface Grant {
  entity: Entity;
  effect: EffectDefinition;
  resonance?: string;
  gleam?: string;
  field?: string;
  scene?: { id:string; name:string };
  passive?: Build['character']['passives'][number];
  constellation?: Build['character']['constellations'][number];
  talent?: Build['character']['talents'][number];
  set?: Build['sets'][number]['effects'][number];
}

type Buff = NonNullable<Build['character']['metadata']['buffs']>[number];
type Owner = Pick<Grant, 'entity' | 'passive' | 'constellation' | 'talent' | 'set'> & { refs: DefinitionRef[]; buffs?: Buff[] };
function contentOwners(build: Build, counts?: Record<string, number>) {
  const setCounts = counts ?? buildSetCounts(build);
  const owners: Owner[] = [];
  for (const entity of [build.character, build.weapon, ...build.sets]) {
    if (!entity) continue;
    owners.push({ entity, refs: entity.calculation.ruleIds, buffs: entity.metadata.buffs });
    if (entity.kind === 'character-definition') {
      for (const talent of entity.talents) owners.push({ entity, talent, refs: talent.ruleIds, buffs: entity.metadata.talents.find(t => t.id === talent.id)?.buffs });
      for (const passive of entity.passives) if (build.ascension >= (passive.unlockAscension ?? 0)) owners.push({ entity, passive, refs: passive.ruleIds, buffs: entity.metadata.passives.find(p => p.id === passive.id)?.buffs });
      for (const constellation of entity.constellations) if (build.constellation >= constellation.rank) owners.push({ entity, constellation, refs: constellation.ruleIds, buffs: entity.metadata.constellations.find(c => c.rank === constellation.rank)?.buffs });
    }
    if (entity.kind === 'artifact-set-definition') for (const set of entity.effects) {
      if ((setCounts[entity.id] ?? 0) >= set.pieces) owners.push({ entity, set, refs: set.ruleIds, buffs: entity.metadata.effects.find(e => e.pieces === set.pieces)?.buffs });
    }
  }
  return { owners, state: { ...build, identity: build.character.identity, setCounts } };
}
export function grantedBuildEffects(build: Build, counts?: Record<string, number>): Grant[] {
  const { owners, state } = contentOwners(build, counts);
  const definitions = new Map<Entity, Map<string, EffectDefinition>>();
  return owners.flatMap(({ refs, buffs, ...owner }) => {
    let effects = definitions.get(owner.entity);
    if (!effects) { effects = new Map(owner.entity.calculation.bundle.effects.map(effect => [definitionKey(effect.identity), effect])); definitions.set(owner.entity, effects); }
    return refs.flatMap(ref => {
      const effect = effects.get(definitionKey(ref));
      return effect && effectUnlocked(effect.activation, state) ? [{ ...owner, effect }] : [];
    });
  });
}
export function grantedDamageChanges(build: Build) {
  return contentOwners(build).owners.flatMap(({ entity, buffs }) => (buffs ?? []).flatMap(buff => buff.onDamage
    ? [{ entity, id: buff.id, rule: buff.onDamage }] : []));
}

export function suppliesMoonsign(build:Build) {
  return build.character.passives.some(p=>p.moonsignLevel===1 && build.ascension>=(p.unlockAscension??0));
}

export function isHexerei(build: Build) {
  return build.character.identity.hexerei === true;
}

export function buildRecipientIdentity(build: Build | undefined) {
  return build && { ...build.character.identity, suppliesMoonsign: suppliesMoonsign(build), hexerei: isHexerei(build) };
}

export function grantedGleamEffects(members:readonly {id:string;build?:Build}[]) {
  const grants=new Map<string,Grant[]>();
  if(members.filter(m=>!m.build || suppliesMoonsign(m.build)).length<2) return grants;
  for(const {id,build} of members) {
    if(!build || suppliesMoonsign(build)) continue;
    const entity=build.character, rule=entity.calculation.gleam;
    if(!rule) continue;
    const keys=new Set(rule.ruleIds.map(definitionKey));
    grants.set(id,entity.calculation.bundle.effects.filter(effect=>keys.has(definitionKey(effect.identity))).map(effect=>({entity,effect,gleam:rule.name})));
  }
  return grants;
}

const POLAR_FIELD_EFFECT_IDS = new Set([
  'reaction.stellar-conduct.physical-resistance',
  'reaction.stellar-conduct.polar-field-bonus',
  'reaction.stellar-conduct.polar-field-coefficient',
]);
const SUPERCONDUCT_SHRED_ID = 'reaction.superconduct.physical-resistance';

export function suppliesStellarConduct(build: Build): boolean {
  return build.character.calculation.bundle.effects.some(
    effect => effect.target.kind === 'attribute' && effect.target.attribute.id === 'attribute.reaction.stellar-conduct.baseBonus',
  );
}

export function grantedPolarFieldEffects(members: readonly { id: string; build?: Build; element?: string }[]) {
  const owner = members.find(actor => actor.build);
  if (!owner?.build) return;
  const entity = owner.build.character;
  if (members.some(member => Boolean(member.build && suppliesStellarConduct(member.build)))) {
    const grants: Grant[] = entity.calculation.bundle.effects
      .filter(effect => effect.identity.namespace === 'builtin' && POLAR_FIELD_EFFECT_IDS.has(effect.identity.id))
      .map(effect => ({ entity, effect, field: '极星辉域' }));
    if (grants.length) return { ownerId: owner.id, grants };
  }
  const elements = members.map(actor => actor.build?.character.identity.element ?? actor.element);
  if (elements.includes('cryo') && elements.includes('electro')) {
    const grants: Grant[] = entity.calculation.bundle.effects
      .filter(effect => effect.identity.namespace === 'builtin' && effect.identity.id === SUPERCONDUCT_SHRED_ID)
      .map(effect => ({ entity, effect, field: '超导减物抗' }));
    if (grants.length) return { ownerId: owner.id, grants };
  }
  return;
}

export function grantedResonances(members: readonly { id: string; build?: Build; element?: string }[]) {
  if (members.length !== 4) return;
  const owner = members.find(actor => actor.build);
  if (!owner?.build) return;
  const entity = owner.build.character;
  const elements = members.map(actor => actor.build?.character.identity.element ?? actor.element);
  const available = new Map(entity.calculation.bundle.effects.map(effect => [definitionKey(effect.identity), effect]));
  const grants: Grant[] = [];
  const particles: NonNullable<NonNullable<Build['character']['calculation']['resonances']>[number]['particles']>[] = [];
  for (const rule of entity.calculation.resonances ?? []) {
    const qualifies = rule.element === 'distinct' ? elements.every(element => element && element !== 'physical') && new Set(elements).size === 4
      : elements.filter(element => element === rule.element).length >= 2;
    if (!qualifies) continue;
    if (rule.particles) particles.push(rule.particles);
    for (const reference of rule.ruleIds) {
      const effect = available.get(definitionKey(reference));
      if (effect) grants.push({ entity, effect, resonance: rule.name });
    }
  }
  return { ownerId: owner.id, grants, particles };
}
