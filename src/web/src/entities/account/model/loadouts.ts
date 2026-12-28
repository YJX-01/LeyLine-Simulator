import { clonePlain } from '@leyline/engine';
import { getArtifactSet } from '@leyline/game-data';
import {
  canonicalJson as fileSignature,
  type ArtifactItem,
  type Build,
  type StatKey,
} from '@leyline/schema';
import shortNames from 'virtual:leyline-display/artifact-set-short-names';
import metadata from 'virtual:leyline-display/character-effective-stats';
import { syncBuildBuiltinDefinitions } from '../../combat/project/hydration';
import {
  accountSlotLabels,
  accountSlots,
  cloneAccount,
  equipArtifact,
  parseAccount,
  physicalArtifact,
  type AccountArtifact,
  type AccountCharacter,
  type AccountSlot,
  type LocalAccount,
} from './account';
import {
  artifactValueSignature,
  averageRollCount,
  buildRollBasis,
  defaultRollBasis,
  matchingInventoryArtifact,
  orderedArtifactContent,
  type EffectiveRollBasis,
} from './artifacts';

// --- Account configurations and lifecycle ---

export interface AccountConfiguration {
  id: string;
  character: AccountCharacter;
  source: LocalAccount;
  presetId: string;
}

interface SavedConfiguration {
  id: string;
  accountId: string;
  characterId: string;
  snapshot: LocalAccount;
}

export function localConfigurationComplete(account: LocalAccount, character: AccountCharacter): boolean {
  return !!character.build?.weapon && accountSlots.every(slot => {
    const item = account.artifacts.find(item => item.id === character.equipment[slot]);
    return item?.slot === slot && !!item.real && !item.mona?.setIdentityPending;
  });
}

/** References existing local objects only; public showcase equipment is never inferred as inventory. */
export function accountConfigurations(
  account: LocalAccount,
  saved: readonly SavedConfiguration[],
  characterId?: string,
): AccountConfiguration[] {
  const characters = characterId ? account.characters.filter(character => character.id === characterId) : account.characters;
  return characters.flatMap(character => {
    const alternatives = saved.filter(item => item.accountId === account.id && item.characterId === character.id);
    const current = alternatives.length ? configurationSignature(character) : '';
    return [
      { id: `current-${character.id}`, character, source: account, presetId: '' },
      ...alternatives
        .filter(item => configurationSignature(item.snapshot.characters[0]) !== current)
        .map(item => ({ id: item.id, character: item.snapshot.characters[0], source: item.snapshot, presetId: item.id })),
    ];
  });
}

/** Validate snapshot identity against current physical inventory before adopting it. */
export function preparePreferredConfiguration(account: LocalAccount, configuration: AccountConfiguration) {
  if (!configuration.presetId || configuration.source.id !== account.id) throw new Error('请选择当前账号的备选配置。');
  const current = account.characters.find(item => item.id === configuration.character.id);
  if (!current) throw new Error('角色已不存在，请重新打开。');
  // Only the target character and newly introduced local pieces change. parseAccount detaches the result.
  const snapshot = { ...configuration.character, equipment: {}, showcase: current.showcase };
  const next = { ...account, characters: account.characters.map(item => item.id === current.id ? snapshot : item), artifacts: [...account.artifacts] };
  for (const item of configuration.source.artifacts) {
    const physical = next.artifacts.find(candidate => candidate.id === item.id);
    if (!physical && item.inventoryId === null) next.artifacts.push(item);
    else if (!physical || physical.inventoryId !== item.inventoryId || artifactValueSignature(physical) !== artifactValueSignature(item)) {
      throw new Error('方案实物已缺失或词条已变化，请核对库存。');
    }
  }
  for (const id of Object.values(configuration.character.equipment)) {
    if (id) equipArtifact(next, snapshot.id, id);
  }
  return { next: parseAccount(next), current };
}

export function hasLocalConfiguration(character: AccountCharacter): boolean {
  return !!character.build || Object.values(character.equipment).some(Boolean) || character.attack > 0 || !!character.weapon.trim();
}

/** Filter catalog character entries to those present in the account's local configurations. */
export function filterLocalConfigCatalogCharacters<T extends { id: string; name: string }>(
  catalogCharacters: readonly T[],
  account: LocalAccount,
  saved: readonly SavedConfiguration[],
): T[] {
  const localConfigs = accountConfigurations(account, saved)
    .filter(item => item.presetId || hasLocalConfiguration(item.character));
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const item of localConfigs) {
    if (item.character.build?.character.id) ids.add(item.character.build.character.id);
    if (item.character.build?.character.derivedFrom?.id) ids.add(item.character.build.character.derivedFrom.id);
    if (item.character.name) names.add(item.character.name);
  }
  return catalogCharacters.filter(entry => ids.has(entry.id) || names.has(entry.name));
}

export function hasCharacterInformation(character: AccountCharacter): boolean {
  return hasLocalConfiguration(character) || !!character.showcase;
}

/** A cleared configuration is removed; the first usable saved alternative replaces the preferred one. */
export function planClearedConfiguration(
  before: LocalAccount,
  draft: LocalAccount,
  saved: readonly SavedConfiguration[],
  characterId: string,
  presetId = '',
) {
  const edited = draft.characters.find(item => item.id === characterId);
  const original = before.characters.find(item => item.id === characterId);
  if (!edited || !original) throw new Error('角色已变化，请重新打开。');
  const belongs = saved.filter(item => item.accountId === before.id && item.characterId === characterId);
  const removedIds = belongs
    .filter(item => presetId ? item.id === presetId : configurationSignature(item.snapshot.characters[0]) === configurationSignature(original))
    .map(item => item.id);
  const base = cloneAccount(presetId ? before : draft);
  const current = base.characters.find(item => item.id === characterId)!;
  if (hasLocalConfiguration(current)) return { next: parseAccount(base), removedIds, promotedId: '', removedCharacter: false };
  const candidates = belongs.filter(item => !removedIds.includes(item.id) && hasLocalConfiguration(item.snapshot.characters[0]));
  let reason: unknown;
  for (const candidate of candidates) {
    try {
      const prepared = preparePreferredConfiguration(base, {
        id: candidate.id,
        presetId: candidate.id,
        character: candidate.snapshot.characters[0],
        source: candidate.snapshot,
      });
      return { next: prepared.next, removedIds: [...removedIds, candidate.id], promotedId: candidate.id, removedCharacter: false };
    } catch (cause) {
      reason = cause;
    }
  }
  if (candidates.length) throw reason instanceof Error ? reason : new Error('备选配置不可采用，请核对实物。');
  const removedCharacter = !hasCharacterInformation(current);
  if (removedCharacter) base.characters = base.characters.filter(item => item.id !== characterId);
  return { next: parseAccount(base), removedIds: removedCharacter ? belongs.map(item => item.id) : removedIds, promotedId: '', removedCharacter };
}

/** Removing a preset never changes equipped items; removing the preferred config may promote an alternative. */
export function planConfigurationRemoval(
  account: LocalAccount,
  saved: readonly SavedConfiguration[],
  characterId: string,
  presetId = '',
) {
  if (presetId) {
    if (!saved.some(item => item.id === presetId && item.accountId === account.id && item.characterId === characterId)) {
      throw new Error('配置已不存在，请重新打开。');
    }
    return { next: account, removedIds: [presetId], promotedId: '', removedCharacter: false, accountChanged: false };
  }
  const draft = cloneAccount(account);
  const character = draft.characters.find(item => item.id === characterId);
  if (!character || !hasLocalConfiguration(character)) throw new Error('本地配置已不存在，请重新打开。');
  delete character.build;
  character.attack = 0;
  character.weapon = '';
  character.equipment = {};
  return { ...planClearedConfiguration(account, draft, saved, characterId), accountChanged: true };
}

// --- Character loadout labels and effective stats ---

export function artifactSetName(items: readonly AccountArtifact[], sets: readonly { id: string; name: string }[]) {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (!item.real || item.mona?.setIdentityPending) continue;
    const id = item.real.setId;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const groups = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const name = (id: string) => (shortNames as Record<string, string>)[id] ?? sets.find(set => set.id === id)?.name ?? '待核对套装';
  const four = groups.find(([, count]) => count >= 4);
  if (four) return `4${name(four[0])}`;
  const pairs = groups.filter(([, count]) => count >= 2).slice(0, 2);
  if (!pairs.length) return '散件';
  return pairs.map(([id]) => `2${name(id)}`).join('+') + (pairs.length === 1 ? '+散件' : '');
}

export const effectiveStatGroups: { stat: StatKey; label: string; icon: string; members: StatKey[] }[] = [
  { stat: 'critDamage', label: '暴击伤害', icon: 'critDamage', members: ['critDamage'] },
  { stat: 'critRate', label: '暴击率', icon: 'critRate', members: ['critRate'] },
  { stat: 'elementalMastery', label: '元素精通', icon: 'elementalMastery', members: ['elementalMastery'] },
  { stat: 'attack', label: '攻击力', icon: 'attackPercent', members: ['attack', 'attackPercent'] },
  { stat: 'defense', label: '防御力', icon: 'defensePercent', members: ['defense', 'defensePercent'] },
  { stat: 'hp', label: '生命值', icon: 'hpPercent', members: ['hp', 'hpPercent'] },
  { stat: 'energyRecharge', label: '充能效率', icon: 'energyRecharge', members: ['energyRecharge'] },
];

export function defaultEffectiveStats(name: string): StatKey[] {
  const names = metadata.characters as Record<string, string[]>;
  const manekinBase = name.match(/^(奇偶·(?:男性|女性))（[风岩雷草水火冰]）$/)?.[1];
  const groups = names[name] ?? names[manekinBase ?? ''] ?? ((name.startsWith('旅行者') || /^[空荧]（[风岩雷草水火冰]）$/.test(name)) ? metadata.characters['旅行者'] : []);
  return effectiveStatGroups.filter(group => groups.includes(group.stat)).flatMap(group => group.members);
}

export const effectiveStatOptions: StatKey[] = [
  'hp',
  'hpPercent',
  'attack',
  'attackPercent',
  'defense',
  'defensePercent',
  'elementalMastery',
  'energyRecharge',
  'critRate',
  'critDamage',
];

export function effectiveRollBreakdown(items: readonly AccountArtifact[], basis: EffectiveRollBasis = defaultRollBasis()) {
  return effectiveStatGroups.map(group => {
    let value: number | undefined = 0;
    for (const item of items) {
      for (const sub of item.real?.substats ?? []) {
        if (!group.members.includes(sub.stat)) continue;
        const flat = sub.stat === 'hp' || sub.stat === 'attack' || sub.stat === 'defense';
        const count = flat
          ? averageRollCount(`${sub.stat}Percent` as StatKey, sub.value / basis[sub.stat as 'hp' | 'attack' | 'defense'], item.real!.rarity)
          : averageRollCount(sub.stat, sub.value, item.real!.rarity);
        value = value === undefined || count === undefined ? undefined : value + count;
      }
    }
    return { ...group, value };
  });
}

export function configurationSignature(character: AccountCharacter) {
  return fileSignature([
    character.attack,
    character.weapon,
    character.build ?? null,
    Object.entries(character.equipment)
      .filter(([, id]) => Boolean(id))
      .sort(([a], [b]) => a.localeCompare(b)),
  ]);
}

export function characterLoadoutName(
  character: AccountCharacter,
  account: LocalAccount,
  stats: readonly StatKey[],
  sets: readonly { id: string; name: string }[],
) {
  return `${character.name} | ${characterLoadoutLabel(character, account, stats, sets)}`;
}

export function characterLoadoutLabel(
  character: AccountCharacter,
  account: LocalAccount,
  stats: readonly StatKey[],
  sets: readonly { id: string; name: string }[],
) {
  const ids = new Set(Object.values(character.equipment));
  return equipmentConfigurationLabel(
    account.artifacts.filter(item => ids.has(item.id)),
    stats,
    sets,
    buildRollBasis(character.build),
    character.build?.weapon?.name ?? '未配武器',
  );
}

export function equipmentConfigurationLabel(
  pieces: readonly AccountArtifact[],
  stats: readonly StatKey[],
  sets: readonly { id: string; name: string }[],
  basis: EffectiveRollBasis,
  weaponName: string,
  rollTotal?: number,
) {
  const total = rollTotal ?? effectiveRollBreakdown(pieces, basis)
    .filter(group => group.members.some(stat => stats.includes(stat)))
    .reduce((sum, row) => sum + (row.value ?? 0), 0);
  const setName = pieces.length ? artifactSetName(pieces, sets) : '未配圣遗物';
  return `${stats.length ? `${total.toFixed(1)}词条` : '待选词条'}|${setName}|${weaponName}`;
}

// --- Build snapshot helpers ---

export function calculationArtifact(
  item: ArtifactItem | Build['artifacts'][number],
  accountId?: string,
): Build['artifacts'][number] {
  return {
    ...item,
    inventory: accountId ? { accountId, itemId: item.id } : 'inventory' in item ? item.inventory : null,
    sourceRefs: 'sourceRefs' in item ? [...item.sourceRefs] : [],
  };
}

export async function resolveBuildEquipment(
  artifacts: Build['artifacts'],
  build?: Pick<Build, 'sets' | 'theoreticalSetSlots'>,
) {
  const theoreticalSetSlots = build?.theoreticalSetSlots?.filter(slot => !artifacts.some(item => item.slot === slot.slot));
  const setIds = new Set([...artifacts, ...(theoreticalSetSlots ?? [])].map(item => item.setId));
  setIds.delete('none');
  const sets = await Promise.all([...setIds].map(id => build?.sets.find(set => set.id === id) ?? getArtifactSet(id)));
  return { artifacts, sets, ...(theoreticalSetSlots ? { theoreticalSetSlots } : {}) };
}

type NewBuild = Omit<Build, 'kind' | 'sources' | 'artifactMainSourceRefs' | 'artifacts'> & {
  artifacts: readonly (ArtifactItem | Build['artifacts'][number])[];
};

export function assembleBuildSnapshot(
  input: NewBuild,
  { sources, artifactMainSourceRefs }: Pick<Build, 'sources' | 'artifactMainSourceRefs'>,
): Build {
  return {
    ...input,
    sources,
    artifactMainSourceRefs,
    kind: 'calculation-build',
    artifacts: input.artifacts.map(item => calculationArtifact(item)),
  };
}

// --- Calculator snapshot source resolution ---

/** Read wearing references even when Mona supplied no cultivation/weapon build. Never borrow a showcase. */
export async function readCalculatorSource(account: LocalAccount, characterId: string, kind: 'local' | 'showcase') {
  const entry = account.characters.find(character => character.id === characterId);
  if (!entry) throw new Error('所选角色已不存在。');
  const character: AccountCharacter = clonePlain(entry);
  if (kind === 'showcase') {
    if (!character.showcase) throw new Error('所选来源没有展柜配装。');
    character.build = (await syncBuildBuiltinDefinitions(character.showcase.build)).build;
    character.equipment = {};
    return { character, equipment: undefined };
  }
  const artifacts: Build['artifacts'] = Object.entries(character.equipment).map(([slot, id]) => {
    const item = account.artifacts.find(candidate => candidate.id === id);
    if (!item?.real || item.mona?.setIdentityPending || item.slot !== slot) {
      throw new Error('本地装备的数值或套装身份待补全。');
    }
    return calculationArtifact(clonePlain(item.real), item.inventoryId === null ? undefined : account.id);
  });
  if (character.build) character.build = (await syncBuildBuiltinDefinitions(character.build)).build;
  const equipment = await resolveBuildEquipment(artifacts, character.build);
  if (character.build) Object.assign(character.build, equipment);
  return { character, equipment };
}

/** Present independent calculation snapshots in the shared character editor. */
export function calculatorSnapshotDraft(account: LocalAccount, build: Build, preferredCharacterId?: string) {
  const current = (preferredCharacterId ? account.characters.find(entry => entry.id === preferredCharacterId) : undefined)
    ?? account.characters.find(entry => {
      const definition = entry.build?.character ?? entry.showcase?.build.character;
      return definition
        ? definition.id === build.character.id && definition.namespace === build.character.namespace
        : build.character.namespace === 'builtin' && entry.name === build.character.identity.name;
    });
  const draft = cloneAccount(account);
  const character: AccountCharacter = {
    ...current,
    id: current?.id ?? crypto.randomUUID(),
    name: build.character.identity.name,
    attack: 0,
    weapon: build.weapon?.name ?? '',
    equipment: {},
    build,
  };
  for (const piece of build.artifacts) {
    const snapshot: AccountArtifact = {
      id: piece.id,
      slot: piece.slot,
      real: physicalArtifact(piece),
      attack: 0,
      name: `${build.sets.find(set => set.id === piece.setId)?.name ?? '圣遗物'} ${accountSlotLabels[piece.slot]}`,
    };
    const local = piece.inventory?.accountId === account.id
      ? draft.artifacts.find(item => item.id === piece.inventory?.itemId)
      : undefined;
    if (
      local?.real
      && local.inventoryId !== null
      && !local.mona?.setIdentityPending
      && orderedArtifactContent(local, build.artifactMain) === orderedArtifactContent(snapshot, build.artifactMain)
    ) {
      character.equipment[piece.slot] = local.id;
    } else {
      const id = crypto.randomUUID();
      draft.artifacts.push({ ...snapshot, id, real: { ...snapshot.real!, id }, inventoryId: null });
      character.equipment[piece.slot] = id;
    }
  }
  if (current) draft.characters[draft.characters.findIndex(entry => entry.id === current.id)] = character;
  else draft.characters.push(character);
  return { account: draft, character };
}

export function displaySnapshotArtifact(
  item: AccountArtifact,
  account: LocalAccount,
  main?: Build['artifactMain'],
  wornId?: string,
): AccountArtifact {
  return item.inventoryId === null && matchingInventoryArtifact(account, item, main, wornId)
    ? { ...item, inventoryId: undefined }
    : item;
}

export function relinkSnapshotInventory(
  draft: LocalAccount,
  characterId: string,
  main?: Build['artifactMain'],
  preferredEquipment?: Partial<Record<AccountSlot, string>>,
): void {
  const entry = draft.characters.find(candidate => candidate.id === characterId);
  if (!entry) return;
  const removedIds = new Set<string>();
  for (const [slot, id] of Object.entries(entry.equipment) as [AccountSlot, string][]) {
    const item = draft.artifacts.find(candidate => candidate.id === id);
    if (!item || item.inventoryId !== null) continue;
    const matched = matchingInventoryArtifact(draft, item, main, preferredEquipment?.[slot]);
    if (!matched) continue;
    entry.equipment[slot] = matched.id;
    removedIds.add(item.id);
  }
  if (!removedIds.size) return;
  const stillReferenced = new Set(draft.characters.flatMap(candidate => Object.values(candidate.equipment)));
  draft.artifacts = draft.artifacts.filter(candidate => !removedIds.has(candidate.id) || stillReferenced.has(candidate.id));
}

export async function resolveSnapshotDraftBuild(
  draft: LocalAccount,
  snapshot: LocalAccount,
  characterId: string,
  owner: LocalAccount,
): Promise<Build> {
  const { character: resolved } = await readCalculatorSource(draft, characterId, 'local');
  const build = resolved.build!;
  const before = snapshot.characters.find(entry => entry.id === characterId);
  build.artifacts = build.artifacts.map(piece => {
    const previous = before?.build?.artifacts.find(artifact => artifact.slot === piece.slot);
    const initialItem = snapshot.artifacts.find(item => item.id === before?.equipment[piece.slot]);
    const currentItem = owner.artifacts.find(item => item.id === piece.id);
    if (
      piece.id === initialItem?.id
      && previous
      && fileSignature(initialItem.real) === fileSignature(physicalArtifact(piece))
    ) {
      return previous;
    }
    return fileSignature(currentItem?.real) === fileSignature(physicalArtifact(piece))
      ? piece
      : { ...piece, inventory: null };
  });
  return build;
}
