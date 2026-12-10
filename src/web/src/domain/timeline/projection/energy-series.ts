import {
  createTalentRankReader,
  talentParameterAt,
  type Element,
  type Project,
} from '@leyline/schema';

export interface ProjectedEnergyItem {
  id: string;
  actorId: string;
  label: string;
  timeMs: number;
  sourceId?: string;
  sourceTimeMs?: number;
  element?: Element;
  isDerived?: boolean;
  hasTimeOverride?: boolean;
  order: number;
}

export interface ProjectedEnergyPoint {
  timeMs: number;
  energy: number;
  maxEnergy: number;
  ratio: number;
  warning?: string;
}

export function actorBurstCapacity(project: Project, actor: Project['candidate']['actors'][number]): number {
  const burst = actor.build?.character.talents.find(talent => talent.category === 'burst');
  if (!actor.build || !burst || burst.energyCapacity === undefined) return 60;
  if (burst.energyCapacity === 0) return 0;
  const reader = createTalentRankReader(project.candidate.actors);
  const rank = reader(actor.build, 'burst');
  const val = talentParameterAt(burst, burst.energyCapacity.parameter, rank);
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : 60;
}

export function buildActorEnergySeries(
  actorId: string,
  maxEnergy: number,
  sortedTimeline: readonly Project['timeline'][number][],
): { energyCurve: ProjectedEnergyPoint[]; energyWarnings: { timeMs: number; label: string }[] } {
  const samples: ProjectedEnergyPoint[] = [];
  const cap = Math.max(1, maxEnergy);

  for (const record of sortedTimeline) {
    if (record.actor === actorId && record.facts?.currentEnergy?.value?.kind === 'quantity') {
      const energy = record.facts.currentEnergy.value.value;
      samples.push({ timeMs: record.timeMs, energy, maxEnergy: cap, ratio: Math.max(0, Math.min(1, energy / cap)) });
    }
  }
  samples.sort((a, b) => a.timeMs - b.timeMs);
  return { energyCurve: samples, energyWarnings: [] };
}
