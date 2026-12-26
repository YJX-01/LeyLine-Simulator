import {
  clonePlain,
  createArtifactRollAnalyzer,
  type ArtifactRollTierTuple,
  type SnapSubstatResult,
  type SubstatRollDistribution,
  type UpgradeCountRange,
} from '@leyline/engine';
import type { Build, StatKey } from '@leyline/schema';
import table from 'virtual:leyline-display/artifact-rolls';
import defaults from 'virtual:leyline-display/effective-roll-basis';
import { ratioStat } from '../../../shared/lib/workbench-labels';
import {
  accountSlotLabels,
  accountSlots,
  cloneAccount,
  formatExactStatValue,
  parseAccount,
  physicalArtifact,
  type AccountArtifact,
  type AccountCharacter,
  type LocalAccount,
} from './account';

export type { ArtifactRollTierTuple, SnapSubstatResult, SubstatRollDistribution, UpgradeCountRange };

// --- Artifact roll analysis and persistence ---

export const {
  tierValues,
  exactRollValue,
  averageRollCount,
  recordedRolls,
  reconstructSubstatDistribution,
  reconstructArtifactDistributions,
  legalSubstatDisplayValues,
  snapSubstatValue,
  upgradeCounts,
  preferredUpgradeCounts,
  confirmedUpgradeCounts,
  legalUpgradeHistories,
  cycleUpgradeHistory,
} = createArtifactRollAnalyzer(table);

/** Format human-readable hover text summarizing stored/recorded substat value and tier quality without ranges. */
export function formatSubstatExactTooltip(
  stat: StatKey,
  value: number,
  rarity: number,
  distribution?: SubstatRollDistribution,
): string {
  void rarity;
  if (!distribution) return `保存值 ${formatExactStatValue(stat, value)}`;
  const rv = (distribution.tierUnits / 10).toFixed(1);
  if (distribution.source === 'recorded') {
    const tierSummary = distribution.candidates[0].tiers
      .map((count, index) => (count > 0 ? `${index + 1}档×${count}` : ''))
      .filter(Boolean)
      .join('+');
    return `精确值 ${formatExactStatValue(stat, distribution.valueRange.min)}，满档${rv}倍（${tierSummary}）`;
  }
  return `保存值 ${formatExactStatValue(stat, value)}，满档${rv}倍`;
}

/** Persist one legal history; a verified showcase history takes precedence. */
export function persistArtifactRolls(item: AccountArtifact): void {
  if (!item.real) return;
  const complete = item.real.substats.every(sub => sub.rolls !== undefined);
  if (!complete) {
    for (const sub of item.real.substats) {
      delete sub.rolls;
      delete sub.tiers;
    }
    delete item.rollSource;
  }
  const counts = preferredUpgradeCounts(item.real);
  if (counts.some(count => !count)) return;
  if (!complete) {
    item.real.substats.forEach((sub, index) => {
      sub.rolls = counts[index]!.min + 1;
    });
  }
  item.rollSource = complete
    ? (item.rollSource ?? (item.real.source?.format === 'enka-showcase' ? 'showcase' : 'inferred'))
    : 'inferred';
}

// --- Effective roll conversion basis ---

export interface ComparisonSide {
  title: string;
  items: AccountArtifact[];
  build?: Build;
  account?: LocalAccount;
  basis?: EffectiveRollBasis;
}

export interface ComparisonOption extends ComparisonSide {
  id: string;
}

export interface EffectiveRollBasis {
  hp: number;
  attack: number;
  defense: number;
  source: 'build' | 'default';
  characterId?: string;
  weaponId?: string;
  weaponName?: string;
  level?: number;
  weaponLevel?: number;
}

export function defaultRollBasis(): EffectiveRollBasis {
  return { ...defaults.defaults, source: 'default' };
}

/** White stats only: no artifact mains, bonuses, passives, teammates, or temporary buffs. */
export function buildRollBasis(
  build?: Pick<Build, 'character' | 'weapon' | 'level' | 'ascension' | 'weaponLevel' | 'weaponAscension'>,
): EffectiveRollBasis {
  if (!build) return defaultRollBasis();
  const { character, weapon } = build;
  const promotion = character.progression.promotion[build.ascension];
  if (!promotion) return defaultRollBasis();
  const hp = character.attributes.base.hp * character.progression.curves.hp[build.level] + promotion.hp;
  const weaponAttack = weapon ? weapon.baseAttack * weapon.attackCurve[build.weaponLevel] + weapon.promotion[build.weaponAscension] : 0;
  const attack = character.attributes.base.attack * character.progression.curves.attack[build.level] + promotion.attack + weaponAttack;
  const defense = character.attributes.base.defense * character.progression.curves.defense[build.level] + promotion.defense;
  if (![hp, attack, defense].every(value => Number.isFinite(value) && value > 0)) return defaultRollBasis();
  return {
    hp,
    attack,
    defense,
    source: 'build',
    characterId: character.id,
    level: build.level,
    ...(weapon ? { weaponId: weapon.id, weaponName: weapon.name, weaponLevel: build.weaponLevel } : {}),
  };
}

export function readRollBasis(value: unknown): EffectiveRollBasis {
  if (value === undefined) return defaultRollBasis();
  if (!value || typeof value !== 'object') throw new Error('组合折算基准无效。');
  const basis = value as EffectiveRollBasis;
  if (!['build', 'default'].includes(basis.source) || ![basis.hp, basis.attack, basis.defense].every(number => Number.isFinite(number) && number > 0 && number < 1e9)) {
    throw new Error('组合折算基准无效。');
  }
  for (const key of ['characterId', 'weaponId', 'weaponName'] as const) {
    if (basis[key] !== undefined && (typeof basis[key] !== 'string' || basis[key]!.length > 200)) {
      throw new Error('组合折算基准无效。');
    }
  }
  for (const key of ['level', 'weaponLevel'] as const) {
    if (basis[key] !== undefined && (!Number.isInteger(basis[key]) || basis[key]! < 1 || basis[key]! > 100)) {
      throw new Error('组合折算基准无效。');
    }
  }
  return { ...basis };
}

// --- Artifact references, copies, and detachment ---

export type ArtifactReferenceTarget =
  | { kind: 'character'; characterId: string }
  | { kind: 'configuration'; characterId: string; presetId: string }
  | { kind: 'combination'; id: string };

interface ArtifactReference {
  key: string;
  kind: 'character' | 'configuration' | 'combination';
  name: string;
  target: ArtifactReferenceTarget;
}

export function artifactReferences(
  account: LocalAccount,
  configurations: readonly { id: string; presetId: string; character: Pick<AccountCharacter, 'id' | 'name' | 'equipment'>; source?: LocalAccount }[],
  combinations: readonly { id: string; accountId: string; name?: string; referenceName: string; items: readonly Pick<AccountArtifact, 'id'>[] }[],
  itemId: string,
): ArtifactReference[] {
  const characterRefs = account.characters
    .filter(character => Object.values(character.equipment).includes(itemId))
    .map(character => ({
      key: `character-${character.id}`,
      kind: 'character' as const,
      name: character.name,
      target: { kind: 'character' as const, characterId: character.id },
    }));
  const configurationRefs = configurations
    .filter(item => Object.values(item.character.equipment).includes(itemId))
    .map(item => ({
      key: `configuration-${item.id}`,
      kind: 'configuration' as const,
      name: `${item.character.name} · ${item.presetId ? '备选' : '首选'}配置`,
      target: { kind: 'configuration' as const, characterId: item.character.id, presetId: item.presetId },
    }));
  const combinationRefs = combinations
    .filter(item => item.accountId === account.id && item.items.some(piece => piece.id === itemId))
    .map(item => ({
      key: `combination-${item.id}`,
      kind: 'combination' as const,
      name: item.name ?? `${item.referenceName}圣遗物组合`,
      target: { kind: 'combination' as const, id: item.id },
    }));
  return [...characterRefs, ...configurationRefs, ...combinationRefs];
}

export function copyArtifact(item: AccountArtifact, inventory: readonly AccountArtifact[] = []): AccountArtifact {
  const copied = clonePlain(item);
  copied.id = crypto.randomUUID();
  copied.isCopy = true;
  delete copied.mona;
  delete copied.inventoryId;
  delete copied.rollSource;
  const names = new Set(inventory.map(entry => entry.alias ?? entry.name));
  const base = (item.alias ?? item.name).slice(0, 140);
  let index = 1;
  do {
    copied.alias = `${base} · 副本${index++}`;
  } while (names.has(copied.alias));
  if (copied.real) {
    copied.real.id = copied.id;
    delete copied.real.source;
    for (const sub of copied.real.substats) {
      delete sub.rolls;
      delete sub.tiers;
    }
  }
  persistArtifactRolls(copied);
  return copied;
}

export function detachArtifact(item: AccountArtifact): AccountArtifact {
  const snapshot = clonePlain(item);
  snapshot.id = `snapshot:${crypto.randomUUID()}`;
  snapshot.inventoryId = null;
  delete snapshot.mona;
  if (snapshot.real) {
    snapshot.real.id = snapshot.id;
    delete snapshot.real.source;
  }
  return snapshot;
}

export function detachAccountArtifact(account: LocalAccount, itemId: string): LocalAccount {
  const next = cloneAccount(account);
  const item = next.artifacts.find(entry => entry.id === itemId);
  if (!item) return next;
  const snapshot = detachArtifact(item);
  next.artifacts = next.artifacts.map(entry => (entry.id === itemId ? snapshot : entry));
  for (const character of next.characters) {
    for (const slot of Object.keys(character.equipment) as (keyof typeof character.equipment)[]) {
      if (character.equipment[slot] === itemId) character.equipment[slot] = snapshot.id;
    }
  }
  return next;
}

export function removeInventoryArtifact(account: LocalAccount, itemId: string): LocalAccount {
  if (!account.artifacts.some(item => item.id === itemId)) throw new Error('圣遗物已不存在。');
  const worn = account.characters.some(character => Object.values(character.equipment).includes(itemId));
  if (worn) return detachAccountArtifact(account, itemId);
  const next = cloneAccount(account);
  next.artifacts = next.artifacts.filter(item => item.id !== itemId);
  return next;
}

// --- Artifact value matching and showcase inventory planning ---

function comparableValue(stat: StatKey, value: number) {
  const scale = ratioStat(stat) ? 1000 : 1;
  const display = Math.round(value * scale) / scale;
  // Only remove binary roundoff around the recorded decimal. Genuine extra precision stays distinct.
  return Math.abs(value - display) <= 2 * Number.EPSILON * Math.abs(value) ? display : value;
}

function displayComparableValue(stat: StatKey, value: number) {
  const scale = ratioStat(stat) ? 1000 : 1;
  return Math.round(value * scale + 1e-7) / scale;
}

function orderedSubstats(real: NonNullable<AccountArtifact['real']>, formatValue: (stat: StatKey, value: number) => number = comparableValue) {
  return real.substats.map(sub => [sub.stat, formatValue(sub.stat, sub.value)]);
}

/** Identity-independent item content; history/source metadata is not an equipment change. */
export function artifactValueSignature(item: AccountArtifact) {
  const real = item.real;
  return JSON.stringify(
    real
      ? [real.setId, real.slot, real.rarity, real.level, real.mainStat, orderedSubstats(real)]
      : [item.slot, item.attack],
  );
}

/** Exact, ordered contents shared by import confirmation and read-only inventory status. */
export function orderedArtifactContent(item: AccountArtifact, main?: Build['artifactMain']) {
  const real = item.real;
  if (!real) return '';
  const canonical = main?.[real.rarity][real.mainStat]?.[real.level];
  const observed = item.mona?.mainValue;
  const scale = ratioStat(real.mainStat) ? 1000 : 1;
  let mainValue = observed === undefined ? canonical : comparableValue(real.mainStat, observed);
  if (canonical !== undefined && mainValue === Math.round(canonical * scale) / scale) mainValue = canonical;
  return JSON.stringify([real.setId, real.slot, real.rarity, real.level, real.mainStat, mainValue, orderedSubstats(real, displayComparableValue)]);
}

export function matchingInventoryArtifact(account: LocalAccount, source: AccountArtifact, main?: Build['artifactMain'], wornId?: string) {
  const signature = orderedArtifactContent(source, main);
  if (!signature) return;
  const matches = (item: AccountArtifact) => item.slot === source.slot && item.inventoryId !== null && !item.isCopy
    && !item.mona?.setIdentityPending && !/ · 副本\d+$/.test(item.alias ?? '') && orderedArtifactContent(item, main) === signature;
  const worn = wornId ? account.artifacts.find(item => item.id === wornId) : undefined;
  return worn && matches(worn) ? worn : account.artifacts.find(matches);
}

export function mergeShowcaseRolls(item: AccountArtifact, observed: AccountArtifact): AccountArtifact {
  if (!item.real || !observed.real?.substats.every(sub => sub.rolls !== undefined)) return item;
  const substats = item.real.substats.map((sub, index) => {
    const source = observed.real!.substats[index];
    const { tiers: _, ...rest } = sub;
    return {
      ...rest,
      ...(source.tiers ? { value: source.value, tiers: [...source.tiers] as typeof source.tiers } : {}),
      rolls: source.rolls,
    };
  });
  return { ...item, rollSource: 'showcase', real: { ...item.real, substats } };
}

export function planShowcaseInventory(
  account: LocalAccount,
  characters: readonly AccountCharacter[],
  selectedSlots: readonly typeof accountSlots[number][] = accountSlots,
) {
  const next = cloneAccount(account);
  const items: Record<string, AccountArtifact[]> = {};
  let added = 0;
  let matched = 0;
  for (const character of characters) {
    if (!character.showcase) throw new Error('展柜信息已不存在，请重新打开。');
    const main = character.showcase.build.artifactMain;
    items[character.id] = [];
    for (const slot of selectedSlots) {
      const source = showcaseArtifact(character, slot);
      if (!source) continue;
      // Search inventory order on confirmed import. A later generated duplicate must not shadow its original.
      let physical = matchingInventoryArtifact(next, source, main);
      if (physical) {
        matched++;
        if (source.real?.substats.every(sub => sub.rolls !== undefined)) {
          Object.assign(physical, mergeShowcaseRolls(physical, source));
        } else {
          persistArtifactRolls(physical);
        }
      } else {
        const id = `local-showcase-${crypto.randomUUID()}`;
        physical = { ...clonePlain(source), id, ...(source.real ? { real: { ...clonePlain(source.real), id } } : {}) };
        persistArtifactRolls(physical!);
        next.artifacts.push(physical!);
        added++;
      }
      items[character.id].push(physical!);
    }
  }
  return { next: parseAccount(next), items, added, matched };
}

export function showcaseArtifact(
  character: AccountCharacter,
  slot: typeof accountSlots[number],
  inventory?: LocalAccount,
): AccountArtifact | undefined {
  const piece = character.showcase?.build.artifacts.find(item => item.slot === slot);
  if (!piece) return undefined;
  const real = physicalArtifact(piece);
  const source: AccountArtifact = {
    id: real.id,
    slot,
    attack: 0,
    real,
    rollSource: real.substats.every(sub => sub.rolls !== undefined) ? 'showcase' as const : undefined,
    name: `${character.showcase!.build.sets.find(set => set.id === real.setId)?.name ?? '展柜装备'} · ${accountSlotLabels[slot]}`,
  };
  // Display status never adopts a local ID or changes the independent showcase snapshot.
  return inventory && !matchingInventoryArtifact(inventory, source, character.showcase!.build.artifactMain)
    ? { ...source, inventoryId: null }
    : source;
}
