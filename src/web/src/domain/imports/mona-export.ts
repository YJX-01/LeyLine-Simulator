import type { ArtifactMainTable, StatKey } from '@leyline/schema';
import monaSetAliases from 'virtual:leyline-display/mona-set-aliases';
import type { AccountArtifact, AccountSlot, LocalAccount } from '../account/account';
import { ratioStat } from '../account/account-real';

type MonaPosition = 'flower' | 'feather' | 'sand' | 'cup' | 'head';

export interface MonaTag {
  name: string;
  value: number;
}

export interface MonaArtifactEntry {
  setName: string;
  position: MonaPosition;
  mainTag: MonaTag;
  normalTags: MonaTag[];
  omit: boolean;
  level: number;
  star: number;
}

export interface MonaDocument {
  version: '1';
  flower: MonaArtifactEntry[];
  feather: MonaArtifactEntry[];
  sand: MonaArtifactEntry[];
  cup: MonaArtifactEntry[];
  head: MonaArtifactEntry[];
}

export interface MonaExportResult {
  document: MonaDocument;
  exportedCount: number;
  skippedCount: number;
  unmappedCount: number;
  unmappedSetNames: string[];
}

const slotToMona: Record<AccountSlot, MonaPosition> = {
  flower: 'flower',
  plume: 'feather',
  sands: 'sand',
  goblet: 'cup',
  circlet: 'head',
};

const statToMona: Record<StatKey, string> = {
  hp: 'lifeStatic',
  hpPercent: 'lifePercentage',
  attack: 'attackStatic',
  attackPercent: 'attackPercentage',
  defense: 'defendStatic',
  defensePercent: 'defendPercentage',
  critRate: 'critical',
  critDamage: 'criticalDamage',
  energyRecharge: 'recharge',
  elementalMastery: 'elementalMastery',
  anemoBonus: 'windBonus',
  geoBonus: 'rockBonus',
  electroBonus: 'thunderBonus',
  hydroBonus: 'waterBonus',
  pyroBonus: 'fireBonus',
  cryoBonus: 'iceBonus',
  dendroBonus: 'dendroBonus',
  physicalBonus: 'physicalBonus',
  healingBonus: 'cureEffect',
};

const setAliases: Record<string, string> = monaSetAliases;
const canonicalMonaSetById = new Map<string, string>();
for (const [alias, setId] of Object.entries(setAliases)) {
  const existing = canonicalMonaSetById.get(setId);
  if (!existing || (/^[a-z]/.test(alias) && !/^[a-z]/.test(existing))) {
    canonicalMonaSetById.set(setId, alias);
  }
}

function normalizeStatValue(stat: StatKey, value: number): number {
  const factor = ratioStat(stat) ? 1000000 : 1000;
  return Math.round(value * factor) / factor;
}

function resolveMainValue(item: AccountArtifact, mainTable: ArtifactMainTable): number {
  const real = item.real!;
  const expected = mainTable[real.rarity]?.[real.mainStat]?.[real.level];
  const recorded = item.mona?.mainValue;
  if (recorded !== undefined && Number.isFinite(recorded) && Number.isFinite(expected)) {
    const tolerance = ratioStat(real.mainStat) ? 0.000500001 : 0.500000001;
    if (Math.abs(recorded - expected) <= tolerance) return recorded;
  }
  if (!Number.isFinite(expected)) {
    throw new Error(`「${item.name}」主词条与等级表不匹配，无法导出。`);
  }
  return expected;
}

function resolveMonaSetName(
  item: AccountArtifact,
  sets?: readonly { id: string; name: string }[],
): { setName: string; unmappedLabel?: string } {
  const real = item.real!;
  const recorded = item.mona?.sourceSetName;
  if (recorded && setAliases[recorded] === real.setId) {
    return { setName: recorded };
  }
  const canonical = canonicalMonaSetById.get(real.setId);
  if (canonical) return { setName: canonical };
  const label = sets?.find(entry => entry.id === real.setId)?.name ?? recorded ?? real.setId;
  return { setName: recorded || real.setId, unmappedLabel: label };
}

/** Export physical inventory artifacts to standard Mona v1 JSON, excluding detached snapshots. */
export function exportMonaArtifacts(
  account: LocalAccount,
  mainTable: ArtifactMainTable,
  sets?: readonly { id: string; name: string }[],
): MonaExportResult {
  const document: MonaDocument = { version: '1', flower: [], feather: [], sand: [], cup: [], head: [] };
  const unmappedLabels = new Set<string>();
  let exportedCount = 0;
  let skippedCount = 0;
  let unmappedCount = 0;

  for (const item of account.artifacts) {
    if (item.inventoryId === null || !item.real) {
      skippedCount++;
      continue;
    }
    const real = item.real;
    const position = slotToMona[real.slot];
    const mainName = statToMona[real.mainStat];
    if (!position || !mainName) {
      skippedCount++;
      continue;
    }
    const { setName, unmappedLabel } = resolveMonaSetName(item, sets);
    if (unmappedLabel) {
      unmappedCount++;
      unmappedLabels.add(unmappedLabel);
    }
    document[position].push({
      setName,
      position,
      mainTag: { name: mainName, value: resolveMainValue(item, mainTable) },
      normalTags: real.substats.map(sub => ({
        name: statToMona[sub.stat],
        value: normalizeStatValue(sub.stat, sub.value),
      })),
      omit: item.mona?.omit === true,
      level: real.level,
      star: real.rarity,
    });
    exportedCount++;
  }

  return {
    document,
    exportedCount,
    skippedCount,
    unmappedCount,
    unmappedSetNames: [...unmappedLabels],
  };
}
