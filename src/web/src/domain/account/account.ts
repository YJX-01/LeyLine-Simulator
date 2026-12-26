import { clonePlain } from '@leyline/engine';
import {
  accountSchema,
  type AccountArtifact,
  type AccountCharacter,
  type AccountSlot,
  type ArtifactItem,
  type LocalAccount,
} from '@leyline/schema';
import { validateAccountArtifact } from './account-real';

export { accountSlots, type AccountSlot, type AccountArtifact, type AccountCharacter, type LocalAccount } from '@leyline/schema';
export const accountSlotLabels: Record<AccountSlot,string>={flower:'生之花',plume:'死之羽',sands:'时之沙',goblet:'空之杯',circlet:'理之冠'};
export const cloneAccount = (value: LocalAccount): LocalAccount => clonePlain(value);
export function createAccount(name = '我的本地账号'): LocalAccount {
  return { kind: 'account', id: crypto.randomUUID(), name, characters: [], artifacts: [] };
}
export function parseAccount(input:unknown):LocalAccount {
 const parsed=accountSchema.safeParse(input);
 if(!parsed.success)throw new Error('账号文件格式或装备归属无效，现有账号保持不变。');
 for(const item of parsed.data.artifacts)if(item.real)validateAccountArtifact(item.real);
 return parsed.data;
}
export function artifactOwners(account: LocalAccount, artifactId: string): AccountCharacter[] {
  return account.characters.filter(character => Object.values(character.equipment).includes(artifactId));
}
export function equipArtifact(account: LocalAccount, characterId: string, artifactId: string): void {
  const character = account.characters.find(entry => entry.id === characterId);
  const artifact = account.artifacts.find(entry => entry.id === artifactId);
  if (!character || !artifact) throw new Error('角色或圣遗物不存在。');
  character.equipment[artifact.slot] = artifactId;
}

interface DisplayArtifactOptions {
  id?: string;
  inventoryId?: null;
  rollSource?: AccountArtifact['rollSource'];
}

/** Convert an engine/projection ArtifactItem snapshot into an AccountArtifact display record without side effects. */
export function artifactItemToDisplayArtifact(
  item: ArtifactItem,
  setName?: string,
  options?: DisplayArtifactOptions,
): AccountArtifact {
  const real = clonePlain(item);
  const resolvedSetName = setName?.trim() || real.setId;
  const slotLabel = accountSlotLabels[real.slot];
  const hasRecordedRolls = real.substats.length > 0 && real.substats.every(sub => sub.rolls !== undefined);
  const rollSource = options?.rollSource ?? (hasRecordedRolls ? 'manual' : undefined);
  return {
    id: options?.id ?? `preview:${real.setId}:${real.slot}:${real.level}`,
    inventoryId: options && 'inventoryId' in options ? options.inventoryId : null,
    name: `${resolvedSetName} ${slotLabel}`,
    slot: real.slot,
    attack: 0,
    ...(rollSource ? { rollSource } : {}),
    real,
  };
}
