import { clonePlain } from '@leyline/engine';
import {
  accountSchema,
  artifactItemSchema,
  artifactSubstatLimits,
  type AccountArtifact,
  type AccountCharacter,
  type AccountSlot,
  type ArtifactItem,
  type Build,
  type LocalAccount,
  type StatKey,
} from '@leyline/schema';
import { ratioStat } from '../../../shared/lib/workbench-labels';

export { accountSlots, type AccountSlot, type AccountArtifact, type AccountCharacter, type LocalAccount } from '@leyline/schema';

export const accountSlotLabels: Record<AccountSlot, string> = {
  flower: '生之花',
  plume: '死之羽',
  sands: '时之沙',
  goblet: '空之杯',
  circlet: '理之冠',
};

export const accountSubstats: StatKey[] = [
  'hp',
  'hpPercent',
  'attack',
  'attackPercent',
  'defense',
  'defensePercent',
  'critRate',
  'critDamage',
  'energyRecharge',
  'elementalMastery',
];

const percentMain: StatKey[] = ['hpPercent', 'attackPercent', 'defensePercent', 'elementalMastery'];

export const accountMainStats: Record<ArtifactItem['slot'], StatKey[]> = {
  flower: ['hp'],
  plume: ['attack'],
  sands: [...percentMain, 'energyRecharge'],
  goblet: [...percentMain, 'physicalBonus', 'anemoBonus', 'geoBonus', 'electroBonus', 'hydroBonus', 'pyroBonus', 'cryoBonus', 'dendroBonus'],
  circlet: [...percentMain, 'critRate', 'critDamage', 'healingBonus'],
};

export function validateAccountArtifact(artifact: ArtifactItem): void {
  artifactItemSchema.parse(artifact);
  if (!accountMainStats[artifact.slot].includes(artifact.mainStat)) {
    throw new Error('圣遗物主词条不适用于所选部位。');
  }
  const seen = new Set<StatKey>();
  for (const sub of artifact.substats) {
    if (!accountSubstats.includes(sub.stat) || sub.stat === artifact.mainStat || seen.has(sub.stat) || !Number.isFinite(sub.value) || sub.value <= 0) {
      throw new Error('圣遗物副词条无效，不能重复或与主词条相同。');
    }
    const caps = artifactSubstatLimits[artifact.rarity];
    const cap = caps[sub.stat] ?? 0;
    if (sub.value > cap) {
      throw new Error('圣遗物副词条数值越界；比例在文件中应使用小数。');
    }
    seen.add(sub.stat);
  }
}

export const cloneAccount = (value: LocalAccount): LocalAccount => clonePlain(value);

export function createAccount(name = '我的本地账号'): LocalAccount {
  return { kind: 'account', id: crypto.randomUUID(), name, characters: [], artifacts: [] };
}

export function parseAccount(input: unknown): LocalAccount {
  const parsed = accountSchema.safeParse(input);
  if (!parsed.success) throw new Error('账号文件格式或装备归属无效，现有账号保持不变。');
  for (const item of parsed.data.artifacts) {
    if (item.real) validateAccountArtifact(item.real);
  }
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

export function physicalArtifact(item: Build['artifacts'][number]): ArtifactItem {
  const { inventory, sourceRefs, ...physical } = item;
  return physical;
}

export function artifactMainValue(item: AccountArtifact, main?: Build['artifactMain']): number | undefined {
  return item.real ? main?.[item.real.rarity][item.real.mainStat]?.[item.real.level] : item.attack;
}

export function formatGameStat(stat: StatKey, value: number | null | undefined, useGrouping = false): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const percent = ratioStat(stat);
  const normalized = Number((value * (percent ? 100 : 1)).toPrecision(12));
  return `${normalized.toLocaleString('zh-CN', { useGrouping, minimumFractionDigits: percent ? 1 : 0, maximumFractionDigits: percent ? 1 : 0 })}${percent ? '%' : ''}`;
}

/** Format a stat at exact stored precision (up to 4 fractional digits) with units. */
export function formatExactStatValue(stat: StatKey, value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const percent = ratioStat(stat);
  const normalized = Number((value * (percent ? 100 : 1)).toPrecision(12));
  return `${normalized.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 4 })}${percent ? '%' : ''}`;
}

/** Validate a complete detached edit before replacing anything in the inventory. */
export function applyAccountArtifact(account: LocalAccount, item: AccountArtifact, existingId?: string): void {
  const next = clonePlain(account);
  if (existingId) {
    const index = next.artifacts.findIndex(entry => entry.id === existingId);
    if (index < 0 || item.id !== existingId) throw new Error('原物品已变化，请重新打开详情。');
    next.artifacts[index] = item;
  } else {
    if (next.artifacts.some(entry => entry.id === item.id)) throw new Error('物品身份已存在，请重新录入。');
    next.artifacts.push(item);
  }
  account.artifacts = parseAccount(next).artifacts;
}
