import type { StructuredBuild } from '../account/structured-build';
import type { StructuredCharacterDefinition } from '../content/structured-content';
import type { Value } from './values';

export const partyInfusionFact = 'partyInfusion' as const;
export const partyInfusionElements = ['pyro', 'hydro', 'cryo'] as const;
export type PartyInfusionElement = typeof partyInfusionElements[number];

type TalentHit = StructuredCharacterDefinition['talents'][number]['hits'][number];
type Hit = Pick<TalentHit, 'element' | 'origin' | 'damage' | 'elementBy' | 'coordinated' | 'infusion'> & { category: TalentHit['category'] | null };
type GrantingBuild = Pick<StructuredBuild, 'character' | 'constellation'>;

const meleeWeapons: readonly string[] = ['WEAPON_SWORD_ONE_HAND', 'WEAPON_CLAYMORE', 'WEAPON_POLE'];
const weaponAttacks: readonly string[] = ['normal', 'charged', 'plunge'];

function isPartyInfusionElement(value: string): value is PartyInfusionElement {
  return (partyInfusionElements as readonly string[]).includes(value);
}

export function partyInfusionHit(hit: Hit, weaponType?: string): boolean {
  return weaponType !== undefined && meleeWeapons.includes(weaponType) && hit.element === 'physical' && hit.origin === 'talent'
    && hit.category !== null && weaponAttacks.includes(hit.category) && !hit.elementBy && !hit.coordinated && !!hit.damage.ordinary;
}

/** List the loadout's sources for a confirmed infusion. The user supplies its result at impact. */
export function partyInfusionOptions(
  hit: Hit,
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
    for (const talent of character.metadata.talents) {
      const area = talent.castWindow?.partyInfusion;
      if (area && constellation >= area.minConstellation && !grants.some(grant => grant.element === area.element)) {
        grants.push({ element: area.element, name: talent.name });
      }
    }
    for (const { element, name } of grants) {
      const source = character.identity.name + ' · ' + name;
      const sources = options.get(element) ?? [];
      if (!sources.includes(source)) options.set(element, [...sources, source]);
    }
  }
  return options;
}

export function selectedPartyInfusion(
  hit: Hit,
  weaponType: string | undefined,
  builds: Iterable<GrantingBuild>,
  selected?: Value | null,
  infused?: boolean | null,
): PartyInfusionElement | undefined {
  if (selected?.kind !== 'enum' || !isPartyInfusionElement(selected.value)) return undefined;
  if (partyInfusionOptions(hit, weaponType, builds, infused).has(selected.value)) return selected.value;
  return undefined;
}
