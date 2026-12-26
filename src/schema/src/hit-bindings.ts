import type { DefinitionRef, Value } from './primitives.ts';
import type { BoundFormula, CalculationBinding } from './calculation.ts';
import { partyInfusionElements, partyInfusionFact, type PartyInfusionElement } from './buffs.ts';
import type { CharacterMetadata, StructuredCharacterDefinition } from './content.ts';

export { partyInfusionElements, partyInfusionFact, type PartyInfusionElement };

// --- Party infusion helpers ---
type TalentHit = StructuredCharacterDefinition['talents'][number]['hits'][number];
type InfusionHit = Pick<TalentHit, 'element' | 'origin' | 'damage' | 'elementBy' | 'coordinated' | 'infusion'> & { category: TalentHit['category'] | null };
type GrantingBuild = { character: StructuredCharacterDefinition; constellation: number };

const meleeWeapons: readonly string[] = ['WEAPON_SWORD_ONE_HAND', 'WEAPON_CLAYMORE', 'WEAPON_POLE'];
const weaponAttacks: readonly string[] = ['normal', 'charged', 'plunge'];

function isPartyInfusionElement(value: string): value is PartyInfusionElement {
  return (partyInfusionElements as readonly string[]).includes(value);
}

function partyInfusionHit(hit: InfusionHit, weaponType?: string): boolean {
  return weaponType !== undefined && meleeWeapons.includes(weaponType) && hit.element === 'physical' && hit.origin === 'talent'
    && hit.category !== null && weaponAttacks.includes(hit.category) && !hit.elementBy && !hit.coordinated && !!hit.damage.ordinary;
}

/** List the loadout's sources for a confirmed infusion. The user supplies its result at impact. */
export function partyInfusionOptions(
  hit: InfusionHit,
  weaponType: string | undefined,
  builds: Iterable<GrantingBuild>,
  infused?: boolean | null,
): Map<PartyInfusionElement, string[]> {
  const options = new Map<PartyInfusionElement, string[]>();
  if (!partyInfusionHit(hit, weaponType) || hit.infusion && infused !== false) return options;
  for (const { character, constellation } of builds) {
    const grants: { element: PartyInfusionElement; name: string }[] = [
      ...character.metadata.talents.flatMap(talent => talent.partyInfusion ? [{ element: talent.partyInfusion, name: talent.name }] : []),
      ...character.metadata.constellations.flatMap(entry => entry.partyInfusion && entry.rank <= constellation
        ? [{ element: entry.partyInfusion, name: entry.rank + '命' }] : []),
    ];
    for (const { element, name } of grants) {
      const source = `${character.identity.name} ${name}`;
      const sources = options.get(element) ?? [];
      if (!sources.includes(source)) options.set(element, [...sources, source]);
    }
  }
  return options;
}

export function selectedPartyInfusion(
  hit: InfusionHit,
  weaponType: string | undefined,
  builds: Iterable<GrantingBuild>,
  selected?: Value | null,
  infused?: boolean | null,
): PartyInfusionElement | undefined {
  if (selected?.kind !== 'enum' || !isPartyInfusionElement(selected.value)) return undefined;
  if (partyInfusionOptions(hit, weaponType, builds, infused).has(selected.value)) return selected.value;
  return undefined;
}

// --- Hit bindings & effective hit elements ---
type Talent = StructuredCharacterDefinition['talents'][number];
type Hit = Talent['hits'][number];
type AuthoredHit = CharacterMetadata['talents'][number]['hits'][number] & { skill?: string };
type OrdinaryReaction = 'melt' | 'vaporize' | 'aggravate' | 'spread';
export type AbsorbedElement = 'pyro' | 'hydro' | 'electro' | 'cryo';

const ref = (id: string): DefinitionRef => ({ namespace: 'builtin', id });
const current = { kind: 'current', phase: 'same' } as const;
const reactions: Record<Hit['element'], readonly OrdinaryReaction[]> = {
  physical: [],
  anemo: [],
  geo: [],
  cryo: ['melt'],
  pyro: ['melt', 'vaporize'],
  hydro: ['vaporize'],
  electro: ['aggravate'],
  dendro: ['spread'],
};
const allElements: readonly Hit['element'][] = ['physical', 'anemo', 'geo', 'cryo', 'pyro', 'hydro', 'electro', 'dendro'];

function ordinaryReactions(element?: string): readonly OrdinaryReaction[] {
  return element && Object.hasOwn(reactions, element) ? reactions[element as Hit['element']] : [];
}

/** Whether a compiled hit has an ordinary damage branch that can trigger amplifying/additive reactions. */
export function hitSupportsOrdinaryReaction(hit?: { reactions?: false; damage?: Record<string, unknown> }): boolean {
  return Boolean(hit && hit.reactions !== false && hit.damage && Object.hasOwn(hit.damage, 'ordinary'));
}

/** Ordinary reactions available for a specific hit and effective element (empty for direct reaction hits). */
export function hitOrdinaryReactions(
  hit?: { reactions?: false; damage?: Record<string, unknown> },
  element?: string,
): readonly OrdinaryReaction[] {
  return hitSupportsOrdinaryReaction(hit) ? ordinaryReactions(element) : [];
}

export const absorbedElements: AbsorbedElement[] = ['pyro', 'hydro', 'electro', 'cryo'];

function partyPriorityElement(elements: Iterable<string | undefined | null>): Hit['element'] | null {
  const present = [...elements];
  const first = absorbedElements.find(element => present.includes(element));
  return first === 'pyro' || present.every(Boolean) ? first ?? 'anemo' : null;
}

export function resolveHitElement(
  hit: Pick<Hit, 'element' | 'elementBy' | 'infusion'>,
  value?: Value | null,
  team: Iterable<string | undefined | null> = [],
  infused?: boolean | null,
  partyInfused?: PartyInfusionElement,
): { element: Hit['element']; missing?: 'strikingHand' | 'partyPriorityElement' } {
  if (hit.infusion && infused === true) return { element: hit.infusion.element };
  if (hit.elementBy === 'strikingHand' || hit.elementBy === 'partyPriorityElement') {
    if (hit.elementBy === 'strikingHand' && value?.value === 'left') return { element: hit.element };
    const right = partyPriorityElement(team);
    if (hit.elementBy === 'strikingHand' && value?.value !== 'right' && right !== hit.element) {
      return { element: hit.element, missing: 'strikingHand' };
    }
    if (right === null) return { element: hit.element, missing: 'partyPriorityElement' };
    return { element: right === 'anemo' && hit.elementBy === 'partyPriorityElement' ? hit.element : right };
  }
  const absorbed = hit.elementBy === 'absorbedElement' && value?.kind === 'enum'
    ? absorbedElements.find(element => element === value.value)
    : undefined;
  return { element: absorbed ?? partyInfused ?? hit.element };
}

export function effectiveHitElement(
  hit: Pick<Hit, 'element' | 'elementBy' | 'infusion'>,
  value?: Value | null,
  team: Iterable<string | undefined | null> = [],
  infused?: boolean | null,
  partyInfused?: PartyInfusionElement,
): Hit['element'] {
  return resolveHitElement(hit, value, team, infused, partyInfused).element;
}

export function authoredHitEntries(metadata: CharacterMetadata, skillId: string): {
  hit: AuthoredHit;
  field: string;
  unlock?: { state: 'constellation' | 'ascension'; rank: number };
}[] {
  const i = metadata.talents.findIndex(talent => talent.id === skillId);
  if (i < 0) return [];
  const rows: {
    hit: AuthoredHit;
    field: string;
    unlock?: { state: 'constellation' | 'ascension'; rank: number };
  }[] = metadata.talents[i].hits.map((hit, j) => ({
    hit,
    field: '/talents/' + i + '/hits/' + j,
    ...(hit.selection?.minConstellation ? { unlock: { state: 'constellation' as const, rank: hit.selection.minConstellation } } : {}),
  }));
  for (const [index, owner] of metadata.passives.entries()) {
    for (const [j, hit] of (owner.hits ?? []).entries()) {
      if (hit.skill !== skillId) continue;
      rows.push({ hit, field: '/passives/' + index + '/hits/' + j, unlock: { state: 'ascension', rank: owner.unlockAscension ?? 0 } });
    }
  }
  for (const [index, owner] of metadata.constellations.entries()) {
    for (const [j, hit] of (owner.hits ?? []).entries()) {
      if (hit.skill !== skillId) continue;
      rows.push({ hit, field: '/constellations/' + index + '/hits/' + j, unlock: { state: 'constellation', rank: owner.rank } });
    }
  }
  return rows;
}

export function authoredHit(metadata?: CharacterMetadata, skillId?: string, hitId?: string): AuthoredHit | undefined {
  return metadata && skillId && hitId ? authoredHitEntries(metadata, skillId).find(row => row.hit.id === hitId)?.hit : undefined;
}

export function hitInvocations(
  hit: Pick<Hit, 'base' | 'element' | 'elementBy' | 'coordinated' | 'infusion' | 'damage' | 'origin'> & Partial<Pick<Hit, 'reactions'>> & { category: Hit['category'] | null },
  weaponType?: string,
): BoundFormula[] {
  const all: BoundFormula[] = [hit.base, ...Object.values(hit.damage)];
  if (hit.infusion && hit.damage.ordinary) {
    all.push(ordinaryHitInvocation({ ...hit, element: hit.infusion.element }, hit.damage.ordinary.predicate));
  }
  if ((hit.elementBy || hit.coordinated) && hit.damage.ordinary) {
    for (const element of hit.coordinated ? allElements : absorbedElements) {
      all.push(ordinaryHitInvocation({ ...hit, element }, hit.damage.ordinary.predicate));
    }
  }
  if (partyInfusionHit(hit, weaponType)) {
    for (const element of partyInfusionElements) {
      all.push(ordinaryHitInvocation({ ...hit, element }, hit.damage.ordinary.predicate));
    }
  }
  return all;
}

/** Bind declared hit data to fixed formula inputs. */
export function combatDamageBindings(element: Hit['element'], captures: BoundFormula['captures'] = []): {
  attr: (stat: string) => CalculationBinding;
  target: (stat: string) => CalculationBinding;
  call: (formula: string, inputs: Record<string, CalculationBinding>, output?: string) => CalculationBinding;
  mode: (key: string, values: string[]) => CalculationBinding;
  critFactor: CalculationBinding;
  resistanceFactor: CalculationBinding;
} {
  const attr = (stat: string): CalculationBinding => {
    const key = ref('attribute.' + stat);
    const capture = captures.find(slot => slot.attributes.some(attribute => attribute.id === key.id));
    return { kind: 'attribute', actor: { role: 'owner' }, key, at: capture ? { kind: 'capture', slot: capture.id } : current };
  };
  const target = (stat: string): CalculationBinding => ({ kind: 'enemy', key: ref('target.' + stat), at: current });
  const call = (id: string, inputs: Record<string, CalculationBinding>, output = 'value'): CalculationBinding => (
    { kind: 'formula', formula: ref(id), inputs, output }
  );
  const mode = (key: string, values: string[]): CalculationBinding => ({ kind: 'fact', scope: 'query', key, type: { kind: 'enum', values } });
  const critFactor = call('crit-selected', {
    mode: mode('critMode', ['noncritical', 'critical', 'expected']),
    critRate: attr('critRate'),
    critDamage: attr('critDamage'),
  });
  const resistanceFactor = call('resistance', { resistance: target('resistance.' + element) });
  return { attr, call, critFactor, resistanceFactor, target, mode };
}

export function hitBindings(hit: Pick<Hit, 'element' | 'base'>): ReturnType<typeof combatDamageBindings> & { skillBase: CalculationBinding } {
  const { element, base } = hit;
  return {
    ...combatDamageBindings(element, base.captures),
    skillBase: { kind: 'formula', formula: base.formula, inputs: base.bindings, output: base.output },
  };
}

export function ordinaryHitInvocation(
  hit: Pick<Hit, 'element' | 'base'> & Partial<Pick<Hit, 'damage' | 'reactions'>>,
  predicate?: CalculationBinding,
  withElevation = Boolean(hit.damage?.ordinary?.bindings.elevationFactor),
): BoundFormula {
  const { element, base } = hit;
  const { attr, target, call, mode, skillBase, critFactor, resistanceFactor } = hitBindings(hit);
  const reaction: Record<string, CalculationBinding> = {
    mode: hit.reactions === false ? { kind: 'constant', value: { kind: 'enum', value: 'none' } } : mode('reactionMode', ['none', ...reactions[element]]),
    em: attr('elementalMastery'),
    levelMultiplier: call('reaction-level-multiplier', { level: attr('level') }),
    amplifyingBonus: attr('amplifyingReactionBonus'),
    additiveBonus: attr('additiveReactionBonus'),
  };
  const reactionId = element + '-ordinary-reaction';
  return {
    formula: ref('ordinary-hit'),
    output: 'value',
    captures: base.captures,
    ...(predicate ? { predicate } : {}),
    bindings: {
      skillBase,
      baseMultiplier: attr('baseMultiplier'),
      preReactionFlat: attr('baseDamageBonus'),
      additiveReactionBase: call(reactionId, reaction, 'added'),
      amplificationFactor: call(reactionId, reaction, 'multiplier'),
      ordinaryBonusMinusReduction: call('ordinary-bonus', {
        elementBonus: attr(element + 'Bonus'),
        hitBonus: attr('damageBonus'),
        targetReduction: target('ordinaryDamageReduction'),
      }),
      critFactor,
      defenseFactor: call('defense', {
        characterLevel: attr('level'),
        enemyLevel: target('level'),
        reduction: target('defenseReduction'),
        ignore: attr('defenseIgnore'),
      }),
      resistanceFactor,
      ...(withElevation ? { elevationFactor: attr('elevationFactor') } : {}),
    },
  };
}
