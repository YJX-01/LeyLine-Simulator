import { clonePlain } from '@leyline/engine';
import type { AccountCharacter, Build, LocalAccount } from '@leyline/schema';
import { canonicalJson as fileSignature } from '@leyline/schema';
import { syncBuildBuiltinDefinitions } from '../workbench/action-states-hydration';
import { accountSlotLabels, cloneAccount, type AccountArtifact, type AccountSlot } from './account';
import { calculationArtifact, physicalArtifact, resolveBuildEquipment } from './build-snapshot';
import { matchingInventoryArtifact, orderedArtifactContent } from './showcase-inventory';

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
