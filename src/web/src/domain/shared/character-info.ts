import { talentLevelBonus, type CharacterDefinition, type Talent } from '@leyline/schema';

export function talentBonus(
  character: CharacterDefinition,
  category: Talent['category'],
  constellation: number,
): number {
  return talentLevelBonus(character, category, constellation);
}

export function talentDisplayRows(character: CharacterDefinition) {
  const base = character.derivedFrom?.id ?? character.id;
  const labelMap = { normal: 'A', skill: 'E', burst: 'Q' };
  const iconIndexMap = { normal: 1, skill: 2, burst: 3 };
  return character.talents.map(talent => ({
    key: talent.category,
    name: talent.name,
    label: labelMap[talent.category],
    icon: `${base}-combat${iconIndexMap[talent.category]}`,
    constellations: character.constellations
      .filter(item => (item.talentBonuses ?? []).some(bonus => bonus.category === talent.category))
      .map(item => item.rank),
  }));
}
