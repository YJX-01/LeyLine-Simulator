import {
  createTalentRankReader,
  talentParameterAt,
  type CombatChange,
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
  combatChanges: readonly CombatChange[],
): { energyCurve: ProjectedEnergyPoint[]; energyWarnings: { timeMs: number; label: string }[] } {
  const samples: ProjectedEnergyPoint[] = [];
  const energyWarnings: { timeMs: number; label: string }[] = [];
  const cap = Math.max(1, maxEnergy);

  for (const record of sortedTimeline) {
    if (record.actor === actorId && record.facts?.currentEnergy?.value?.kind === 'quantity') {
      const energy = record.facts.currentEnergy.value.value;
      samples.push({ timeMs: record.timeMs, energy, maxEnergy: cap, ratio: Math.max(0, Math.min(1, energy / cap)) });
    }
  }
  for (const change of combatChanges) {
    const targetActor = change.recipient ?? change.actor;
    if (targetActor !== actorId) continue;
    if (change.kind === 'burst-energy' && change.status === 'excluded') {
      energyWarnings.push({ timeMs: change.timeMs, label: '能量不足' });
    }
    if (change.energyAfter !== undefined) {
      samples.push({
        timeMs: change.timeMs,
        energy: change.energyAfter,
        maxEnergy: cap,
        ratio: Math.max(0, Math.min(1, change.energyAfter / cap)),
        warning: change.status === 'excluded' ? '能量不足' : undefined,
      });
    }
  }
  samples.sort((a, b) => a.timeMs - b.timeMs);
  return { energyCurve: samples, energyWarnings };
}
