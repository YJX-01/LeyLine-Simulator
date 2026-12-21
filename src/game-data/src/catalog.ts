/// <reference path="./catalog-modules.d.ts" />
import { DATA_VERSION } from './version';
import loaders from 'virtual:leyline-catalog/loaders';
import artifactMain from '../data/tables/artifact-main.json';
import stellarSwirl from '../data/tables/stellar-swirl.json';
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

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const child = value[i];
      if (child && typeof child === 'object') deepFreeze(child);
    }
    return value;
  }
  for (const child of Object.values(value as Record<string, unknown>)) {
    if (child && typeof child === 'object') deepFreeze(child);
  }
  return value;
}

const frozenArtifactMain = deepFreeze(artifactMain as ArtifactMainTable);
const frozenBuildSources: Pick<Build, 'sources' | 'artifactMainSourceRefs'> = deepFreeze({
  sources: [{ id: 'content.artifact-main', kind: 'definition' }],
  artifactMainSourceRefs: ['content.artifact-main'],
});
let cachedCatalog: GameCatalog | undefined;
let cachedReactionBundle: CalculationBundle | undefined;
const entityCache = new Map<string, unknown>();
const actionsCache = new Map<string, CharacterActionsDefinition>();

async function loadEntity<T>(kind: 'characters' | 'weapons' | 'sets', id: string): Promise<T> {
  const cacheKey = `${kind}:${id}`;
  const cached = entityCache.get(cacheKey);
  if (cached !== undefined) return cached as T;
  const group = loaders[kind];
  if (!Object.hasOwn(group, id)) throw new Error('所选内容不存在，请重新选择。');
  const loaded = deepFreeze((await group[id]()).default) as T;
  entityCache.set(cacheKey, loaded);
  return loaded;
}

export async function loadCatalog(): Promise<GameCatalog> {
  if (cachedCatalog) return cachedCatalog;
  cachedCatalog = deepFreeze((await import('virtual:leyline-catalog/list')).default);
  return cachedCatalog;
}
export async function getCharacter(id: string): Promise<CharacterDefinition> { return loadEntity('characters', id); }
export async function getWeapon(id: string): Promise<WeaponDefinition> { return loadEntity('weapons', id); }
export async function getArtifactSet(id: string): Promise<ArtifactSetDefinition> { return loadEntity('sets', id); }
export async function getBuildSources(): Promise<Pick<Build, 'sources' | 'artifactMainSourceRefs'>> {
  return frozenBuildSources;
}
export async function getArtifactMain(): Promise<ArtifactMainTable> {
  return frozenArtifactMain;
}
export async function getReactionCalculationBundle(): Promise<CalculationBundle> {
  if (cachedReactionBundle) return cachedReactionBundle;
  cachedReactionBundle = deepFreeze((await loaders.reactionBundle()).default);
  return cachedReactionBundle;
}
/** Optional companion for the specified character definition. */
export async function getCharacterActions(character: DefinitionRef): Promise<CharacterActionsDefinition | null> {
  let definition = actionsCache.get(character.id);
  if (!definition) {
    if (!Object.hasOwn(loaders.actions, character.id)) return null;
    definition = deepFreeze((await loaders.actions[character.id]()).default as CharacterActionsDefinition);
    actionsCache.set(character.id, definition);
  }
  return definition.character.namespace === character.namespace && definition.character.id === character.id ? definition : null;
}

export async function loadBattleScenes() {
  const [{ default: definitions }, { definitionKey, sceneAttributeReferences, sceneDefinitionSchema }, reactionBundle] = await Promise.all([
    import('../data/calculation/battle-scenes.json'), import('@leyline/schema'), getReactionCalculationBundle(),
  ]);
  return definitions.map(definition => {
    const refs = sceneAttributeReferences(definition.buffs);
    if (!refs.length) return sceneDefinitionSchema.parse(definition);
    const keys = new Set(refs.map(definitionKey));
    const attributes = reactionBundle.attributes.filter(attribute => keys.has(definitionKey(attribute.identity)));
    return sceneDefinitionSchema.parse({ ...definition, dependencies: { attributes } });
  });
}
