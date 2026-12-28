/**
 * Portable file envelope packer and unpacker for persisted workbench documents.
 *
 * Wraps account, team, axis, calculator, recovery, and loadout payloads in a `{ kind, document, content }`
 * envelope that deduplicates `characters`, `weapons`, `sets`, `mainStats`, and `curves` by `contentEntryKey`.
 * On unpack, validates envelope kind, required content tables, schema conformance, content-key integrity,
 * and `build.artifactMain === build.dataVersion`. Recording sources retain only their ID reference so
 * serialized files stay portable without embedding runtime definitions.
 */
import { canonicalJson as fileSignature } from '@leyline/schema';
import * as schemas from '@leyline/schema';
import { collectCalculationRoots } from '@leyline/engine';
import { linkCharacterFile, linkEquipmentFile } from '@leyline/game-data/character-file';

type DocumentKind = 'account' | 'account-bundle' | 'axis' | 'damage-calculator' | 'axis-recovery' | 'character-loadouts' | 'saved-teams';
type Fields = Record<string, unknown>;
const record = (value: unknown): value is Fields => !!value && typeof value === 'object' && !Array.isArray(value);
type Library = { characters: Map<string, unknown>; weapons: Map<string, unknown>; sets: Map<string, unknown>; mainStats: Map<string, unknown>; curves: Map<string, unknown> };
const library = (): Library => ({ characters: new Map(), weapons: new Map(), sets: new Map(), mainStats: new Map(), curves: new Map() });
const groups = ['characters', 'weapons', 'sets', 'mainStats', 'curves'] as const;
function portableSource(source: schemas.CalculationBundle['sources'][number]) {
  return source.kind === 'recording' ? { id: source.id, kind: source.kind, reference: source.id } : { id: source.id, kind: 'definition' as const };
}
function walk(value: unknown, build: (value: Fields) => unknown, portable = false): unknown {
  if (Array.isArray(value)) return value.map(entry => walk(entry, build, portable));
  if (!record(value)) return value;
  if (value.kind === 'calculation-build') return build(value);
  if (portable && Array.isArray(value.sources) && Array.isArray(value.formulas) && Array.isArray(value.attributes)) {
    return { ...value, sources: value.sources.map(portableSource) };
  }
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, walk(entry, build, portable)]));
}

type WeaponMetadata = NonNullable<schemas.Build['weapon']>['metadata'];
type ArtifactSetMetadata = schemas.Build['sets'][number]['metadata'];

// Bounded LRU caches and WeakMaps keyed on frozen metadata avoid repeated Zod parsing and linking across reloads.
const MAX_LINKED_CACHE = 512;
const linkedCharacterCache = new Map<string, schemas.CharacterDefinition>();
const linkedEquipmentCache = new Map<string, unknown>();
const frozenCharacterMetaCache = new WeakMap<object, { meta: schemas.CharacterMetadata; key: string }>();
const frozenWeaponMetaCache = new WeakMap<object, { meta: WeaponMetadata; key: string }>();
const frozenSetMetaCache = new WeakMap<object, { meta: ArtifactSetMetadata; key: string }>();

function lruGet<V>(cache: Map<string, V>, key: string): V | undefined {
  const hit = cache.get(key);
  if (hit === undefined) return undefined;
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

function lruSet<V>(cache: Map<string, V>, key: string, value: V): void {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  if (cache.size > MAX_LINKED_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

/** Pack a domain payload into a deduplicated, portable `{ kind, document, content }` file envelope. */
export function packDocument(kind: DocumentKind, value: unknown) {
  const content = library();
  const sigByRef = new WeakMap<object, string>();
  const characterMetaCache = new WeakMap<object, { meta: schemas.CharacterMetadata; key: string }>();
  const weaponMetaCache = new WeakMap<object, { meta: WeaponMetadata; key: string }>();
  const setMetaCache = new WeakMap<object, { meta: ArtifactSetMetadata; key: string }>();

  function signatureOf(data: unknown): string {
    if (data && typeof data === 'object') {
      const cached = sigByRef.get(data);
      if (cached !== undefined) return cached;
      const sig = fileSignature(data);
      sigByRef.set(data, sig);
      return sig;
    }
    return fileSignature(data);
  }

  function store(group: keyof Library, key: string, data: unknown) {
    const previous = content[group].get(key);
    if (previous === data) return key;
    // Reject hash/key collisions whose canonical JSON differs instead of silently overwriting definitions.
    if (previous !== undefined && signatureOf(previous) !== signatureOf(data)) throw new Error('同一内容键对应不同内容：' + key);
    content[group].set(key, data);
    return key;
  }

  function packCharacterMeta(rawMeta: schemas.CharacterMetadata) {
    const isFrozen = Object.isFrozen(rawMeta);
    const cached = (isFrozen ? frozenCharacterMetaCache.get(rawMeta) : undefined) ?? characterMetaCache.get(rawMeta);
    if (cached) return cached;
    const meta = schemas.characterMetadataSchema.parse(rawMeta);
    const entry = { meta, key: schemas.contentEntryKey(meta, meta) };
    characterMetaCache.set(rawMeta, entry);
    if (isFrozen) frozenCharacterMetaCache.set(rawMeta, entry);
    return entry;
  }

  function packWeaponMeta(rawMeta: WeaponMetadata) {
    const isFrozen = Object.isFrozen(rawMeta);
    const cached = (isFrozen ? frozenWeaponMetaCache.get(rawMeta) : undefined) ?? weaponMetaCache.get(rawMeta);
    if (cached) return cached;
    const meta = schemas.weaponMetadataSchema.parse(rawMeta);
    const entry = { meta, key: schemas.contentEntryKey(meta, meta) };
    weaponMetaCache.set(rawMeta, entry);
    if (isFrozen) frozenWeaponMetaCache.set(rawMeta, entry);
    return entry;
  }

  function packSetMeta(rawMeta: ArtifactSetMetadata) {
    const isFrozen = Object.isFrozen(rawMeta);
    const cached = (isFrozen ? frozenSetMetaCache.get(rawMeta) : undefined) ?? setMetaCache.get(rawMeta);
    if (cached) return cached;
    const meta = schemas.artifactSetMetadataSchema.parse(rawMeta);
    const entry = { meta, key: schemas.contentEntryKey(meta, meta) };
    setMetaCache.set(rawMeta, entry);
    if (isFrozen) frozenSetMetaCache.set(rawMeta, entry);
    return entry;
  }

  const document = walk(value, raw => {
    const { character, weapon, sets, artifactMain, ...rest } = raw as unknown as schemas.Build;
    const charEntry = packCharacterMeta(character.metadata);
    const weaponEntry = weapon === null ? null : packWeaponMeta(weapon.metadata);
    const setEntries = sets.map(set => packSetMeta(set.metadata));
    for (const stat of ['hp', 'attack', 'defense'] as const) {
      const key = charEntry.meta.progression.curveIds[stat];
      if (!Object.hasOwn(charEntry.meta.curves ?? {}, key)) store('curves', key, character.progression.curves[stat]);
    }
    return {
      ...rest,
      sources: rest.sources.map(portableSource),
      character: store('characters', charEntry.key, charEntry.meta),
      weapon: weaponEntry === null ? null : store('weapons', weaponEntry.key, weaponEntry.meta),
      sets: setEntries.map(entry => store('sets', entry.key, entry.meta)),
      artifactMain: store('mainStats', rest.dataVersion, artifactMain),
    };
  }, true);
  return { kind, document,
    content: Object.fromEntries(groups.map(group => [group, Object.fromEntries(content[group])])) };
}

/** Error preserving the original serialized JSON when a recognized workbench document fails unpacking or validation. */
export class DocumentReadError extends Error {
  constructor(readonly original: string, cause: unknown) {
    super(cause instanceof Error ? cause.message : '文档未通过校验。', { cause });
  }
}

/**
 * Unpack and validate a workbench document, keeping its serialized source attached on failure.
 * Only envelope-shaped mismatches for `kind` are wrapped in `DocumentReadError`; unrelated inputs rethrow directly.
 */
export function readWorkbenchDocument<T>(kind: 'axis' | 'axis-recovery' | 'damage-calculator', input: unknown,
  validate: (data: unknown) => T, original?: string): T {
  try {
    return validate(unpackDocument(kind, input));
  } catch (cause) {
    if (!record(input) || input.kind !== kind || !record(input.content) || !record(input.document)) throw cause;
    throw new DocumentReadError(original ?? JSON.stringify(input), cause);
  }
}

function matchesContentKey(raw: unknown, key: string): boolean {
  if (!record(raw) || typeof raw.id !== 'string') return false;
  const namespace = typeof raw.namespace === 'string' ? raw.namespace : 'builtin';
  return schemas.contentEntryKey({ namespace, id: raw.id }, raw) === key;
}

/** Resolve only definitions explicitly selected in this file. Domain readers validate the restored document. */
export function unpackDocument(kind: DocumentKind, value: unknown): unknown {
  if (!record(value) || value.kind !== kind || !record(value.content) || !Object.hasOwn(value, 'document')) throw new Error('不支持此文件格式或版本。');
  const content = value.content, resolved = new Map<string, schemas.CharacterDefinition>();
  for (const group of groups) if (!record(content[group])) throw new Error('文件缺少内容表：' + group);
  function get(group: keyof Library, key: unknown) {
    const table = content[group] as Fields;
    if (typeof key !== 'string' || !Object.hasOwn(table, key)) throw new Error('文件中的配装引用失效：' + group + '/' + key);
    return table[key];
  }
  const curveSigCache = new Map<string, string>();
  function curveSignature(curveKey: string, curveData: unknown): string {
    const existing = curveSigCache.get(curveKey);
    if (existing !== undefined) return existing;
    const sig = fileSignature(curveData);
    curveSigCache.set(curveKey, sig);
    return sig;
  }
  const mainStatCache = new Map<string, schemas.ArtifactMainTable>();
  function mainStatTable(versionKey: string): schemas.ArtifactMainTable {
    const cached = mainStatCache.get(versionKey);
    if (cached) return cached;
    const frozen = schemas.freezeValidatedArtifactMainTable(get('mainStats', versionKey));
    mainStatCache.set(versionKey, frozen);
    return frozen;
  }
  const equipmentCache = new Map<string, unknown>();
  return walk(value.document, build => {
    if (typeof build.dataVersion !== 'string' || typeof build.character !== 'string' || !Array.isArray(build.sets)) throw new Error('文件中的配装引用无效。');
    const localKey = JSON.stringify([build.character, build.dataVersion]);
    let character = resolved.get(localKey);
    if (!character) {
      const rawItem = get('characters', build.character);
      if (record(rawItem) && record(rawItem.progression) && record(rawItem.progression.curveIds) && matchesContentKey(rawItem, build.character)) {
        const inlineCurves = record(rawItem.curves) ? rawItem.curves : {};
        const curveIds = Object.values(rawItem.progression.curveIds).filter((key): key is string => typeof key === 'string' && !Object.hasOwn(inlineCurves, key));
        const curves: Record<string, unknown> = {};
        const sigParts: string[] = [];
        for (const curveKey of curveIds) {
          const curveData = get('curves', curveKey);
          curves[curveKey] = curveData;
          sigParts.push(`${curveKey}:${curveSignature(curveKey, curveData)}`);
        }
        const globalKey = JSON.stringify([build.character, build.dataVersion, sigParts.join('|')]);
        const cached = lruGet(linkedCharacterCache, globalKey);
        if (cached) {
          character = cached;
        } else {
          const metadata = schemas.characterMetadataSchema.parse(rawItem);
          if (schemas.contentEntryKey(metadata, metadata) !== build.character) throw new Error('角色内容与文件引用不一致。');
          character = linkCharacterFile(metadata, build.dataVersion, collectCalculationRoots, curves, true);
          if (Object.isFrozen(character.metadata)) {
            frozenCharacterMetaCache.set(character.metadata, { meta: character.metadata, key: build.character });
          }
          lruSet(linkedCharacterCache, globalKey, character);
        }
      } else {
        const metadata = schemas.characterMetadataSchema.parse(rawItem);
        if (schemas.contentEntryKey(metadata, metadata) !== build.character) throw new Error('角色内容与文件引用不一致。');
        const keys = Object.values(metadata.progression.curveIds).filter(key => !Object.hasOwn(metadata.curves ?? {}, key));
        const curves = Object.fromEntries(keys.map(key => [key, get('curves', key)]));
        const sigParts = keys.map(key => `${key}:${curveSignature(key, curves[key])}`);
        const globalKey = JSON.stringify([build.character, build.dataVersion, sigParts.join('|')]);
        character = lruGet(linkedCharacterCache, globalKey);
        if (!character) {
          character = linkCharacterFile(metadata, build.dataVersion, collectCalculationRoots, curves, true);
          if (Object.isFrozen(character.metadata)) {
            frozenCharacterMetaCache.set(character.metadata, { meta: character.metadata, key: build.character });
          }
          lruSet(linkedCharacterCache, globalKey, character);
        }
      }
      resolved.set(localKey, character);
    }
    const equipment = (group: 'sets' | 'weapons', key: unknown) => {
      const item = get(group, key);
      const cacheKey = JSON.stringify([group, key]);
      if (!equipmentCache.has(cacheKey)) {
        if (typeof key === 'string' && matchesContentKey(item, key)) {
          const cached = lruGet(linkedEquipmentCache, cacheKey);
          if (cached !== undefined) {
            equipmentCache.set(cacheKey, cached);
            return cached;
          }
        }
        const metadata = (group === 'weapons' ? schemas.weaponMetadataSchema : schemas.artifactSetMetadataSchema).parse(item);
        if (schemas.contentEntryKey(metadata, metadata) !== key) throw new Error('装备内容与文件引用不一致。');
        const linked = linkEquipmentFile(metadata, collectCalculationRoots, true);
        if (group === 'weapons' && linked && typeof linked === 'object' && 'metadata' in linked && Object.isFrozen(linked.metadata)) {
          frozenWeaponMetaCache.set(linked.metadata as object, { meta: linked.metadata as WeaponMetadata, key: key as string });
        } else if (group === 'sets' && linked && typeof linked === 'object' && 'metadata' in linked && Object.isFrozen(linked.metadata)) {
          frozenSetMetaCache.set(linked.metadata as object, { meta: linked.metadata as ArtifactSetMetadata, key: key as string });
        }
        lruSet(linkedEquipmentCache, cacheKey, linked);
        equipmentCache.set(cacheKey, linked);
      }
      return equipmentCache.get(cacheKey);
    };
    if (build.artifactMain !== build.dataVersion) throw new Error('圣遗物主词条表版本与配装不一致。');
    return { ...build, character, weapon: build.weapon === null ? null : equipment('weapons', build.weapon), sets: build.sets.map(key => equipment('sets', key)), artifactMain: mainStatTable(build.artifactMain) };
  });
}
