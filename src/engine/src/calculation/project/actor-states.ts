import {
  subjectFacts,
  type Build,
  type CalculationEvent,
  type CombatContext,
  type Project,
} from '@leyline/schema';
import { castWindowStates, rejectedCastIds, scheduleCastExits } from './cast-windows';
import { stanceResourceStates } from './stance-resources';

export { castWindowStates, rejectedCastIds, scheduleCastExits, stanceResourceStates };

type DeclarativeWorld = Pick<
  Project,
  'combatBaseline' | 'timeline' | 'candidate' | 'combatStates' | 'actionStates'
>;
type EventFrames = NonNullable<CalculationEvent['derivedStates']>;

export interface ActorDeclarativeStateOptions {
  defaultResolution?: boolean;
  builds?: ReadonlyMap<string, Build>;
}

export interface ActorDeclarativeStateResult {
  frames: Map<string, EventFrames>;
  intervals: CombatContext['factIntervals'];
  contacts: ReturnType<typeof castWindowStates>['contacts'];
  exits: ReturnType<typeof castWindowStates>['exits'];
  followUps: ReturnType<typeof castWindowStates>['followUps'];
}

/** Project cast windows, party infusions, and contact readiness onto context events. */
export function applyCastWindowStates(world: DeclarativeWorld, context: CombatContext) {
  const windows = castWindowStates(world, rejectedCastIds(context.events));
  const infusions = world.candidate.actors.flatMap(({ build }) => build?.character.talents.flatMap(({ castWindow }) =>
    castWindow?.areaFact && castWindow.partyInfusion && build.constellation >= castWindow.partyInfusion.minConstellation
      ? [{ area: castWindow.areaFact, element: castWindow.partyInfusion.element }] : []) ?? []);
  for (const event of context.events) {
    const states = windows.frames.get(event.id);
    if (states) {
      const prior = event.derivedStates;
      if (prior) {
        for (const phase of ['before', 'after'] as const) {
          for (const [actor, facts] of Object.entries(prior[phase])) {
            states[phase][actor] = { ...facts, ...states[phase][actor] };
          }
        }
      }
      event.derivedStates = states;
      if (infusions.length && event.kind === 'hit' && event.actorId && states.before[event.actorId]?.onField?.value?.value === true
        && (!event.facts.partyInfusion || event.facts.partyInfusion.provenance === 'preset')) {
        const facts = subjectFacts(event.subjectFacts, { kind: 'actor', id: event.actorId });
        const active = new Set(infusions.filter(({ area }) => {
          const marked = facts?.[area];
          return (marked && marked.provenance !== 'preset' ? marked : states.before[event.actorId!]?.[area])?.value?.value === true;
        }).map(rule => rule.element));
        if (active.size) {
          event.facts.partyInfusion = {
            value: active.size === 1 ? { kind: 'enum', value: [...active][0] } : null,
            provenance: 'derived',
            sourceRefs: [],
          };
        }
      }
    }
    const contact = windows.contacts.get(event.id);
    if (contact && (contact.ready !== true || !event.facts[contact.key] || event.facts[contact.key].provenance === 'derived')) {
      event.facts[contact.key] = {
        value: contact.ready === null ? null : { kind: 'boolean', value: contact.ready },
        provenance: 'derived',
        sourceRefs: [],
      };
    }
  }
  return windows;
}

/** Single entry point for declarative actor states (cast windows + stance resources). */
export function deriveActorDeclarativeStates(
  world: DeclarativeWorld,
  context: CombatContext,
  options: ActorDeclarativeStateOptions = {},
): ActorDeclarativeStateResult {
  const defaultResolution = options.defaultResolution ?? Boolean(context.defaultResolution);
  const windows = applyCastWindowStates(world, context);
  if (!defaultResolution) {
    const builds = options.builds ?? new Map(world.candidate.actors.flatMap(actor => actor.build ? [[actor.id, actor.build] as const] : []));
    for (const event of context.events) {
      if (!event.derivedStates) continue;
      for (const phase of ['before', 'after'] as const) {
        for (const [actorId, actorState] of Object.entries(event.derivedStates[phase])) {
          if (actorState.onField?.provenance !== 'preset') continue;
          delete actorState.onField;
          for (const set of builds.get(actorId)?.sets ?? []) {
            if (set.metadata.backstageGrace) delete actorState[set.metadata.backstageGrace.fact];
          }
        }
      }
    }
  }
  stanceResourceStates(world, context);
  const frames = new Map<string, EventFrames>();
  for (const event of context.events) {
    if (event.derivedStates) frames.set(event.id, event.derivedStates);
  }
  return {
    frames,
    intervals: context.factIntervals,
    contacts: windows.contacts,
    exits: windows.exits,
    followUps: windows.followUps,
  };
}
