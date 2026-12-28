/**
 * Display-row projection helpers for character talent metadata.
 *
 * Maps A/E/Q talents to their icon keys (inheriting `derivedFrom` IDs for elemental variants)
 * and links each talent to the constellation ranks that upgrade it.
 */
import type { CharacterDefinition } from '@leyline/schema';

/** Build ordered UI display rows (label, icon key, and boosting constellation ranks) for a character's talents. */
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
