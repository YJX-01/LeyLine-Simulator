import { artifactItemSchema, artifactSubstatLimits, type ArtifactItem, type StatKey } from '@leyline/schema';

export const accountSubstats: StatKey[] = ['hp', 'hpPercent', 'attack', 'attackPercent', 'defense', 'defensePercent', 'critRate', 'critDamage', 'energyRecharge', 'elementalMastery'];
const percentMain: StatKey[] = ['hpPercent', 'attackPercent', 'defensePercent', 'elementalMastery'];
export const accountMainStats: Record<ArtifactItem['slot'], StatKey[]> = {
  flower: ['hp'], plume: ['attack'], sands: [...percentMain, 'energyRecharge'],
  goblet: [...percentMain, 'physicalBonus', 'anemoBonus', 'geoBonus', 'electroBonus', 'hydroBonus', 'pyroBonus', 'cryoBonus', 'dendroBonus'],
  circlet: [...percentMain, 'critRate', 'critDamage', 'healingBonus'],
};
export function validateAccountArtifact(artifact: ArtifactItem): void {
  artifactItemSchema.parse(artifact);
  if (!accountMainStats[artifact.slot].includes(artifact.mainStat)) throw new Error('圣遗物主词条不适用于所选部位。');
  const seen = new Set<StatKey>();
  for (const sub of artifact.substats) {
    if (!accountSubstats.includes(sub.stat) || sub.stat === artifact.mainStat || seen.has(sub.stat) || !Number.isFinite(sub.value) || sub.value <= 0) throw new Error('圣遗物副词条无效，不能重复或与主词条相同。');
    const caps = artifactSubstatLimits[artifact.rarity];
    const cap = caps[sub.stat] ?? 0;
    if (sub.value > cap) throw new Error('圣遗物副词条数值越界；比例在文件中应使用小数。');
    seen.add(sub.stat);
  }
}
