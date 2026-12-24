import {
  createArtifactRollAnalyzer,
  type ArtifactRollTierTuple,
  type SnapSubstatResult,
  type SubstatRollDistribution,
  type UpgradeCountRange,
} from '@leyline/engine';
import type { StatKey } from '@leyline/schema';
import table from 'virtual:leyline-display/artifact-rolls';
import { formatExactStatValue } from './account-presentation';
import type { AccountArtifact } from './account';

export type { ArtifactRollTierTuple, SnapSubstatResult, SubstatRollDistribution, UpgradeCountRange };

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
