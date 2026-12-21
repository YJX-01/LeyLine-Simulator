import {
  subjectFacts,
  type CalculationFact,
  type CombatContext,
} from '@leyline/schema';
import type { RuntimeReadFrame } from './contribution-merge';
import { own, stateFrameKey, subjectKey } from './definition-cache';

export interface FactLookupStore {
  readonly events: ReadonlyMap<string, CombatContext['events'][number]>;
  readonly intervals: ReadonlyMap<string, CombatContext['factIntervals']>;
  readonly overrides: ReadonlyMap<string, CalculationFact>;
  readonly stateFrames: ReadonlyMap<string, CalculationFact>;
  readonly initialEventId: string;
  readonly subjects: {
    readonly team: CombatContext['team'];
    readonly actors: ReadonlyMap<string, CombatContext['actors'][number]>;
    readonly targets: ReadonlyMap<string, CombatContext['targets'][number]>;
  };
}

function findIntervalFact(
  store: FactLookupStore,
  identity: string,
  key: string,
  eventId: string,
): CalculationFact | undefined {
  const entries = store.intervals.get(identity) ?? [];
  const timeMs = store.events.get(eventId)!.timeMs;
  let left = 0;
  let right = entries.length;
  while (left < right) {
    const middle = (left + right) >>> 1;
    if (entries[middle].startMs <= timeMs) left = middle + 1;
    else right = middle;
  }
  const interval = entries[left - 1];
  return interval && timeMs < interval.endMs ? interval.facts[key] : undefined;
}

export function readExplicitFact(
  store: FactLookupStore,
  subject: CombatContext['factIntervals'][number]['subject'],
  key: string,
  frame: RuntimeReadFrame,
): CalculationFact | undefined {
  const identity = subjectKey(subject, key);
  const override = frame.eventId === store.initialEventId ? store.overrides.get(identity) : undefined;
  if (override && override.provenance !== 'preset') return override;
  const recordFact = subjectFacts(store.events.get(frame.eventId)?.subjectFacts, subject)?.[key];
  return recordFact && recordFact.provenance !== 'preset' ? recordFact : undefined;
}

export function readIntervalStateFact(
  store: FactLookupStore,
  subject: CombatContext['factIntervals'][number]['subject'],
  key: string,
  frame: RuntimeReadFrame,
): CalculationFact | undefined {
  const intervalFact = findIntervalFact(store, subjectKey(subject, key), key, frame.eventId);
  return intervalFact && intervalFact.provenance !== 'preset' && intervalFact.provenance !== 'derived'
    ? intervalFact
    : undefined;
}

export function readTargetInputAt(
  events: ReadonlyMap<string, CombatContext['events'][number]>,
  target: CombatContext['targets'][number],
  key: string,
  frame: RuntimeReadFrame,
): CalculationFact | undefined {
  const intervals = target.inputIntervals;
  if (!intervals?.length) return undefined;
  const event = events.get(frame.eventId);
  if (!event) return undefined;
  const timeMs = event.timeMs;
  for (let i = 0; i < intervals.length; i++) {
    const interval = intervals[i];
    if (interval.startMs <= timeMs && timeMs < interval.endMs) {
      const hit = own(interval.inputs, key);
      if (hit) return hit;
    }
  }
  return undefined;
}

export function readScopedFact(
  store: FactLookupStore,
  subject: CombatContext['factIntervals'][number]['subject'],
  key: string,
  frame: RuntimeReadFrame,
): CalculationFact | undefined {
  const identity = subjectKey(subject, key);
  const override = frame.eventId === store.initialEventId ? store.overrides.get(identity) : undefined;
  if (override && override.provenance !== 'preset') return override;
  const recordFact = subjectFacts(store.events.get(frame.eventId)?.subjectFacts, subject)?.[key];
  if (recordFact && recordFact.provenance !== 'preset') return recordFact;
  const intervalFact = findIntervalFact(store, identity, key, frame.eventId);
  if (intervalFact && intervalFact.provenance !== 'preset' && intervalFact.provenance !== 'derived') return intervalFact;
  const eventFrame = store.stateFrames.get(stateFrameKey(subject, key, frame.eventId, frame.phase));
  if (eventFrame && (!frame.ignorePresets || eventFrame.provenance !== 'preset')) return eventFrame;
  const resource = subject.kind === 'actor' ? store.events.get(frame.eventId)?.derivedStates?.[frame.phase][subject.id]?.[key] : undefined;
  if (resource && resource.provenance !== 'preset') return resource;
  if (intervalFact && (!frame.ignorePresets || intervalFact.provenance !== 'preset')) return intervalFact;
  const baseContainer = subject.kind === 'team'
    ? store.subjects.team.facts
    : subject.kind === 'actor'
      ? store.subjects.actors.get(subject.id)?.facts
      : store.subjects.targets.get(subject.id)?.facts;
  const base = baseContainer ? own(baseContainer, key) : undefined;
  if (base && base.provenance !== 'preset') return base;
  if (frame.ignorePresets) return undefined;
  return override ?? recordFact ?? resource ?? base;
}
