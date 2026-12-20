import {
  type ActionParticleDeclaration,
  type TimelineTimingGap,
} from '@leyline/schema';
import {
  particleCooldownKey,
  resolveActionParticleDeclaration,
  takeParticleTrigger,
} from '../calculation/project/action-resolution';
import { ClockBand, type JumpingClock } from './jumping-clock';
import {
  clampMs,
  pushGap,
  type MaterializeParticleFn,
  type ResolvedActionItem,
  type ResolvedTickParticle,
} from './scheduler-types';

/** Per-run particle ICD state. Always instantiated per spawnActionChildren call. */
export interface ParticleScheduleState {
  readonly icdReady: Map<string, number>;
}

export function createParticleState(): ParticleScheduleState {
  return {
    icdReady: new Map<string, number>(),
  };
}

export function resolveAndScheduleActionParticles(params: {
  item: ResolvedActionItem;
  particles: readonly ActionParticleDeclaration[];
  hasValidSummons: boolean;
  clock: JumpingClock;
  state: ParticleScheduleState;
  gaps: TimelineTimingGap[];
  materializeParticle: MaterializeParticleFn;
}): ResolvedTickParticle[] {
  const { item, particles, hasValidSummons, clock, state, gaps, materializeParticle } = params;
  const tickParticles: ResolvedTickParticle[] = [];

  particles.forEach((decl, declIndex) => {
    const resolved = resolveActionParticleDeclaration(decl);
    if (!resolved.ok) {
      pushGap(gaps, item, 'particle', resolved.reason);
      return;
    }
    if (decl.sourceKind === 'tick') {
      if (!hasValidSummons) {
        pushGap(gaps, item, 'particle', `产球声明（${decl.element}，sourceKind=tick）未找到可绑定的召唤物节拍`);
        return;
      }
      tickParticles.push({
        declIndex,
        decl,
        resolved,
        icdKey: particleCooldownKey(item.record.actor, item.skillId ?? item.actionId, 'tick', declIndex),
      });
      return;
    }
    const spawnMs = clampMs(item.startMs + resolved.spawnOffsetMs);
    const arriveMs = clampMs(spawnMs + resolved.travelMs);
    const icdKey = particleCooldownKey(item.record.actor, item.skillId ?? item.actionId, 'direct', declIndex);
    const eff = `${item.actionId ?? item.skillId ?? item.record.id}:particle:${declIndex}`;
    const fire = () => {
      if (!takeParticleTrigger(state.icdReady, icdKey, spawnMs, decl.icdMs)) return;
      clock.schedule(arriveMs, ClockBand.LAND, () =>
        materializeParticle(item, `particle:${declIndex}`, 0, spawnMs, arriveMs, decl, resolved, eff),
      );
    };
    if (spawnMs <= clock.now) fire();
    else clock.schedule(spawnMs, ClockBand.TICK, fire);
  });

  return tickParticles;
}

export function scheduleSummonTickParticles(params: {
  item: ResolvedActionItem;
  cadenceId: string;
  tickParticles: readonly ResolvedTickParticle[];
  tickTimeMs: number;
  currentOrdinal: number;
  clock: JumpingClock;
  state: ParticleScheduleState;
  materializeParticle: MaterializeParticleFn;
}): void {
  const { item, cadenceId, tickParticles, tickTimeMs, currentOrdinal, clock, state, materializeParticle } = params;
  for (const tp of tickParticles) {
    if (!takeParticleTrigger(state.icdReady, tp.icdKey, tickTimeMs, tp.decl.icdMs)) continue;
    const arriveMs = clampMs(tickTimeMs + tp.resolved.travelMs);
    const eff = `${item.actionId ?? item.skillId ?? item.record.id}:particle:${tp.declIndex}`;
    clock.schedule(arriveMs, ClockBand.LAND, () =>
      materializeParticle(
        item,
        `particle:tick:${cadenceId}:${tp.declIndex}`,
        currentOrdinal,
        tickTimeMs,
        arriveMs,
        tp.decl,
        tp.resolved,
        eff,
      ),
    );
  }
}
