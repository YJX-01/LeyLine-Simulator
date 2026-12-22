import { getArtifactMain, getBuildSources, loadCatalog } from '@leyline/game-data';
import type { Build, StatKey } from '@leyline/schema';
import type { AccountArtifact, LocalAccount } from './account';
import { clonePlain } from '../shared/clone';
import { parseAccount } from './account';
import { ratioStat } from './account-real';

type AccountGameData = { catalog: Awaited<ReturnType<typeof loadCatalog>>; main: Build['artifactMain'] } & Pick<Build, 'sources' | 'artifactMainSourceRefs'>;
let gameData: Promise<AccountGameData> | undefined;
export function loadAccountGameData(): Promise<AccountGameData> {
  gameData ??= Promise.all([loadCatalog(), getArtifactMain(), getBuildSources()]).then(([catalog, main, sources]) => ({ catalog, main, ...sources })).catch(error => { gameData = undefined; throw error; });
  return gameData;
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
/** Format an artifact stat preserving extra stored precision while keeping game display minimum decimals. */
export function formatArtifactStatValue(stat: StatKey, value: number | null | undefined, useGrouping = false): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const percent = ratioStat(stat);
  const normalized = Number((value * (percent ? 100 : 1)).toPrecision(12));
  return `${normalized.toLocaleString('zh-CN', { useGrouping, minimumFractionDigits: percent ? 1 : 0, maximumFractionDigits: 4 })}${percent ? '%' : ''}`;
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
