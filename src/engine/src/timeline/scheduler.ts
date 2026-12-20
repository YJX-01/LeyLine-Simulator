import { type Project, type TimelineTimingGap } from '@leyline/schema';
import { spawnBuffsForRecords } from './buff-spawner';
import { resolveActionTiming } from './generic-timing';
import { ClockBand, createJumpingClock } from './jumping-clock';
import { createParticleState, resolveAndScheduleActionParticles } from './scheduler-particles';
import { collectDirectHitSlots, createDerivedRecordBook } from './scheduler-records';
import { collectValidSummons, createSummonController, createSummonState } from './scheduler-summons';
import {
  byTimelineOrder,
  pushGap,
  resolveActionItem,
  resolveModeVariant,
  type SpawnActionChildrenOptions,
  type SpawnActionChildrenResult,
} from './scheduler-types';

export {
  TIMELINE_MAX_MS,
  type SpawnActionChildrenOptions,
  type SpawnActionChildrenResult,
  type SummarizeScheduleOptions,
} from './scheduler-types';
export { computeTransitionDelayMs, summarizeTimelineSchedule } from './scheduler-summary';

/**
 * Pure static one-shot spawner for newly added action records.
 * Mutates `project` in place (timeline, definitions, optional buffs) without touching
 * existing records or children of actions outside `actionRecordIds`.
 */
export function spawnActionChildren(
  project: Project,
  actionRecordIds: readonly string[],
  options: SpawnActionChildrenOptions = {},
): SpawnActionChildrenResult {
  const targetIds = new Set(actionRecordIds);
  if (!targetIds.size) return { spawnedRecords: [], spawnedBuffs: [], gaps: [] };

  const actorsById = new Map(project.candidate.actors.map(actor => [actor.id, actor]));
  const actionStatesByActor = new Map((project.actionStates ?? []).map(state => [state.actorId, state.actions.actions]));
  const batchItems = project.timeline
    .filter(record => record.kind === 'action' && record.provenance !== 'derived' && targetIds.has(record.id))
    .sort(byTimelineOrder)
    .map(record => resolveActionItem(record, actorsById, actionStatesByActor));
  if (!batchItems.length) return { spawnedRecords: [], spawnedBuffs: [], gaps: [] };

  const book = createDerivedRecordBook(project.timeline);
  const gaps: TimelineTimingGap[] = [];
  const clock = createJumpingClock(0);
  const particleState = createParticleState();
  const summonState = createSummonState();
  const summons = createSummonController({
    clock,
    state: summonState,
    particleState,
    gaps,
    materializeHit: book.materializeHit,
    materializeParticle: book.materializeParticle,
  });

  for (const item of batchItems) {
    clock.schedule(item.startMs, ClockBand.ACT, () => {
      const { variant, spec } = resolveModeVariant(item, summonState.activeSummonModes);
      const timing = resolveActionTiming({
        weaponType: item.build?.character.identity.weaponType,
        kind: item.kind,
        variant,
        actionDef: item.actionDef,
        durationOverrideMs: item.record.durationOverrideMs,
        holdDurationMs: item.record.holdDurationMs,
      });
      if (timing.timingSource === 'estimated' && timing.gapReason) pushGap(gaps, item, 'timing', timing.gapReason);

      const directSlots = collectDirectHitSlots(item, variant, spec, timing, gaps);
      for (const slot of directSlots) {
        clock.schedule(slot.landTimeMs, ClockBand.LAND, () =>
          book.materializeHit(item, slot.slotKey, slot.ordinal, slot.landTimeMs, slot.hitId, slot.timingSource, item.actionDef ? item.actionId : undefined),
        );
      }

      const toggle = spec.behavior?.toggleSummonModeAfterLastHit;
      if (toggle && directSlots.length && !item.resolution.locked) {
        summons.scheduleModeToggle(item, toggle.mode, toggle.delayMs, directSlots[directSlots.length - 1].landTimeMs);
      }

      const validSummons = collectValidSummons(item, spec.summonCadences, spec.behavior?.summonSpawnOffsetMs, gaps);
      const tickParticles = resolveAndScheduleActionParticles({
        item,
        particles: spec.particles,
        hasValidSummons: validSummons.length > 0,
        clock,
        state: particleState,
        gaps,
        materializeParticle: book.materializeParticle,
      });
      summons.spawnSummons(item, validSummons, tickParticles);
    });
  }

  clock.drain();

  const spawnedRecords = book.finalizeOrder();
  project.timeline.push(...spawnedRecords);

  const spawnedBuffs = options.spawnBuffs !== false
    ? spawnBuffsForRecords(project, batchItems.map(i => i.record.id))
    : [];

  return { spawnedRecords, spawnedBuffs, gaps };
}
