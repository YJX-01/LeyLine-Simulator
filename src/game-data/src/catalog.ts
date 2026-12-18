/// <reference path="./catalog-modules.d.ts" />
import { DATA_VERSION } from './version';
import loaders from 'virtual:leyline-catalog/loaders';
import artifactMain from '../data/tables/artifact-main.json';
import stellarSwirl from '../data/tables/stellar-swirl.json';
import common from '../data/calculation/common.json' with { type: 'json' };
import reactions from '../data/calculation/reactions.json' with { type: 'json' };
import { assembleCalculationLibrary } from './calculation-library';
export { DATA_VERSION };
export const stellarSwirlCoefficients = Object.freeze(stellarSwirl);
import type {
  ArtifactItem,
  ArtifactMainTable,
  Build,
  CalculationBundle,
  CharacterActionsDefinition,
  CharacterDefinition,
  DefinitionRef,
  Element,
  StatKey,
  WeaponDefinition,
  ArtifactSetDefinition,
} from '@leyline/schema';
export { getArtifactProbabilityTable, getFiveStarSubstatTiers } from './artifact-probability';
export type { CharacterDefinition, WeaponDefinition, ArtifactSetDefinition, StatKey, Element, ContentSource, Support, Modifier } from '@leyline/schema';
export interface GameCatalog {
  version: string;
  characters: { id: string; name: string; element: Element; weaponType: string }[];
  weapons: { id: string; name: string; weaponType: string; rarity: number }[];
  sets: { id: string; name: string; rarity: number; rarities: number[]; slots: ArtifactItem['slot'][] }[];
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
async function loadEntity<T>(kind: 'characters' | 'weapons' | 'sets', id: string): Promise<T> {
  const group = loaders[kind];
  if (!Object.hasOwn(group, id)) throw new Error('所选内容不存在，请重新选择。');
  return clone((await group[id]()).default) as T;
}
export async function loadCatalog(): Promise<GameCatalog> { return clone((await import('virtual:leyline-catalog/list')).default); }
export async function getCharacter(id: string): Promise<CharacterDefinition> { return loadEntity('characters', id); }
export async function getWeapon(id: string): Promise<WeaponDefinition> { return loadEntity('weapons', id); }
export async function getArtifactSet(id: string): Promise<ArtifactSetDefinition> { return loadEntity('sets', id); }
export async function getBuildSources(): Promise<Pick<Build, 'sources' | 'artifactMainSourceRefs'>> {
  return { sources: [{ id: 'content.artifact-main', kind: 'definition' }], artifactMainSourceRefs: ['content.artifact-main'] };
}
export async function getArtifactMain(): Promise<ArtifactMainTable> {
  return clone(artifactMain as ArtifactMainTable);
}
export async function getReactionCalculationBundle(): Promise<CalculationBundle> {
  return assembleCalculationLibrary(common, reactions, []);
}
/** Optional companion for the specified character definition. */
export async function getCharacterActions(character: DefinitionRef): Promise<CharacterActionsDefinition | null> {
  if (!Object.hasOwn(loaders.actions, character.id)) return null;
  const definition = (await loaders.actions[character.id]()).default as CharacterActionsDefinition;
  return definition.character.namespace === character.namespace && definition.character.id === character.id ? clone(definition) : null;
}

export async function loadBattleScenes() {
  const [{ default: definitions }, { attributeDefinitionSchema, definitionKey, sceneAttributeReferences, sceneDefinitionSchema }] = await Promise.all([
    import('../data/calculation/battle-scenes.json'), import('@leyline/schema'),
  ]);
  const parsedCommonAttributes = common.attributes.map(attribute => attributeDefinitionSchema.parse(attribute));
  return definitions.map(definition => {
    const refs = sceneAttributeReferences(definition.buffs);
    if (!refs.length) return sceneDefinitionSchema.parse(definition);
    const keys = new Set(refs.map(definitionKey));
    const attributes = parsedCommonAttributes.filter(attribute => keys.has(definitionKey(attribute.identity)));
    return sceneDefinitionSchema.parse({ ...definition, dependencies: { attributes } });
  });
}
